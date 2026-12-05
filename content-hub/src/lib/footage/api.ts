"use client";

import type { Footage, FootagePatch, FootageShot, FootageThumbs, LibrarySettings, Storage } from "./types";

async function json<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data;
}

const send = (url: string, method: string, body: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// The library is read through the hub's own routes, or, on a clipper's page,
// through read-only copies of them that check the key in their link and only
// show the folders they were given (/api/clip/library).
let mode: { base: string; key?: string } = { base: "/api/library" };

/** Switches this page to a clipper's read-only view of the library. */
export function setClipperMode(key: string) {
  mode = { base: "/api/clip/library", key };
}
export const clipperMode = () => !!mode.key;

const route = (path: string) => {
  const url = `${mode.base}${path}`;
  // In the link, not a header: a <video> or <img> can't send headers.
  return mode.key ? `${url}${url.includes("?") ? "&" : "?"}k=${encodeURIComponent(mode.key)}` : url;
};

export const fileUrl = (path: string) => route(`/file?path=${encodeURIComponent(path)}`);
/** The same file, saved under `name` rather than played (a plain link to storage can't be told to download). */
export const downloadUrl = (path: string, name: string) => `${fileUrl(path)}&download=${encodeURIComponent(name)}`;
/** A video's hover-scrub frames; `v` changes when they're remade, so the browser can keep them. */
export const storyUrl = (id: string, v: number) => route(`/story?id=${id}&v=${v}`);

export const api = {
  catalog: () =>
    fetch(route(""), { cache: "no-store" }).then((r) =>
      json<{ storage: Storage; folders: string[]; items: { id: string; updatedAt: number }[]; access?: string }>(r),
    ),
  items: (ids: string[]) => send(route("/items"), "POST", { ids }).then((r) => json<{ items: Footage[]; hidden?: string[] }>(r)),
  create: (item: Footage) => send("/api/library/item", "POST", item).then((r) => json<{ item: Footage }>(r)),
  createMany: (items: Footage[]) => send("/api/library/item", "POST", { items }).then((r) => json<{ items: Footage[] }>(r)),
  patch: (id: string, patch: FootagePatch) =>
    send("/api/library/item", "PATCH", { id, patch }).then((r) => json<{ item: Footage }>(r)),
  remove: (id: string) => fetch(`/api/library/item?id=${id}`, { method: "DELETE" }).then((r) => json<{ ok: true }>(r)),
  thumbs: (id: string) => fetch(route(`/thumbs?id=${id}`)).then((r) => json<{ thumbs: FootageThumbs }>(r)),
  saveStory: (id: string, jpeg: Blob) =>
    fetch(`/api/library/story?id=${id}`, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: jpeg }).then((r) => json<{ ok: true }>(r)),
  settings: () => fetch("/api/library/settings", { cache: "no-store" }).then((r) => json<{ settings: LibrarySettings }>(r)),
  saveSettings: (about: string) => send("/api/library/settings", "PUT", { about }).then((r) => json<{ settings: LibrarySettings }>(r)),
  saveThumbs: (id: string, thumbs: FootageThumbs) =>
    send(`/api/library/thumbs?id=${id}`, "PUT", thumbs).then((r) => json<{ ok: true }>(r)),
  saveFolders: (folders: string[]) => send("/api/library/folders", "PUT", { folders }).then((r) => json<{ folders: string[] }>(r)),
  describe: (frames: { t: number; data: string }[], every: number, name: string) =>
    send("/api/library/describe", "POST", { frames, every, name }).then((r) => json<{ shots: FootageShot[] }>(r)),
  expand: (q: string) => send(route("/expand"), "POST", { q }).then((r) => json<{ terms: string[] }>(r)),
  place: (lat: number, lon: number) => fetch(`/api/library/place?lat=${lat}&lon=${lon}`).then((r) => json<{ place: string }>(r)),
};

/** Puts a file into storage: straight to R2 (or Blob) in production, through the dev route locally. */
export async function uploadVideo(
  file: File,
  path: string,
  storage: Storage,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
  type?: string,
) {
  // Studio's fonts and music come through here too, with their own type.
  const contentType = type || file.type || (/\.mov$/i.test(file.name) ? "video/quicktime" : "video/mp4");
  if (storage === "r2") {
    // The same pieces as a library upload, kept for this visit only.
    const { uploadResumable } = await import("./transfer");
    await uploadResumable(
      { id: "", path, name: file.name, size: file.size, lastModified: file.lastModified, type: contentType, folder: "", created: true, uploaded: false, analyse: false, addedAt: Date.now() },
      file,
      { storage, signal: signal ?? new AbortController().signal, onProgress, onWait: () => {}, save: () => {} },
    );
    return;
  }
  if (storage === "blob") {
    const { upload } = await import("@vercel/blob/client");
    await upload(path, file, {
      access: "private",
      handleUploadUrl: "/api/library/upload",
      multipart: true,
      contentType,
      abortSignal: signal,
      onUploadProgress: ({ percentage }) => onProgress(percentage),
    });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/library/dev-upload?path=${encodeURIComponent(path)}`);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress((e.loaded / e.total) * 100);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status}).`)));
    xhr.onerror = () => reject(new Error("Upload failed."));
    signal?.addEventListener("abort", () => {
      xhr.abort();
      reject(new DOMException("Stopped", "AbortError"));
    });
    xhr.send(file);
  });
}

/**
 * Downloads a stored video in 32 MB pieces straight to disk (Chrome and Edge
 * ask where to save it), so a multi-GB original never has to fit in one
 * request. Returns false where the browser can't, to fall back to a plain link.
 */
export async function downloadInPieces(path: string, name: string, size: number, onProgress: (pct: number) => void) {
  const picker = (window as unknown as { showSaveFilePicker?: (o: { suggestedName: string }) => Promise<FileSystemFileHandle> })
    .showSaveFilePicker;
  if (!picker) return false;
  const handle = await picker({ suggestedName: name });
  const out = await handle.createWritable();
  const PIECE = 32 * 1024 * 1024;
  try {
    for (let start = 0; start < size; start += PIECE) {
      const end = Math.min(size, start + PIECE) - 1;
      const res = await fetch(fileUrl(path), { headers: { Range: `bytes=${start}-${end}` } });
      if (!res.ok) throw new Error(`Download failed (${res.status}).`);
      await out.write(new Uint8Array(await res.arrayBuffer()));
      onProgress(((end + 1) / size) * 100);
    }
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
  return true;
}
