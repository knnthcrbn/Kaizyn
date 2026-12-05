"use client";

// Files from a drop or a picker, with the sub-folder each came from, so
// dropping "Miami trip/Day 1/*.mov" recreates Miami trip/Day 1 in the library.
// Where the browser offers it (Chrome, Edge), each file also comes with a
// handle that can be stored and read again after a reload, so an upload that
// a refresh or a lost connection stopped carries on without dropping it again.

export interface Picked {
  file: File;
  /** Sub-folder relative to where it was dropped, "" for loose files. */
  dir: string;
  handle?: FileSystemFileHandle;
  /** The dropped or picked folder it's in; reading permission for it covers the file. */
  root?: FileSystemDirectoryHandle;
  /** Its path inside `root`. */
  rel?: string;
}

type Entry = FileSystemEntry;

async function walk(entry: Entry, dir: string, out: Picked[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.push({ file, dir });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const sub = dir ? `${dir}/${entry.name}` : entry.name;
  // readEntries returns at most ~100 at a time; keep reading until it's empty.
  for (;;) {
    const batch = await new Promise<Entry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) await walk(e, sub, out);
  }
}

/** Walks a handle: a file, or a folder and everything in it (hidden files skipped). */
async function walkHandle(h: FileSystemHandle, dir: string, root: FileSystemDirectoryHandle | undefined, rel: string, out: Picked[]) {
  if (h.name.startsWith(".")) return;
  if (h.kind === "file") {
    const handle = h as FileSystemFileHandle;
    out.push({ file: await handle.getFile(), dir, handle, ...(root ? { root, rel } : {}) });
    return;
  }
  const folder = h as FileSystemDirectoryHandle;
  const sub = dir ? `${dir}/${h.name}` : h.name;
  // (Async iteration of folders isn't in this project's TypeScript libraries.)
  const children = (folder as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
  for await (const child of children) await walkHandle(child, sub, root ?? folder, root ? `${rel}/${child.name}` : child.name, out);
}

type WithHandle = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

export async function pickedFromDrop(dt: DataTransfer): Promise<Picked[]> {
  const items = [...dt.items].filter((i) => i.kind === "file");
  // Everything is asked for before the first await: the drop's items are emptied after it.
  const handles = items.map((i) => (i as WithHandle).getAsFileSystemHandle?.() ?? null);
  const entries = items.map((i) => i.webkitGetAsEntry?.() ?? null).filter((e): e is Entry => !!e);
  const files = [...dt.files];
  if (handles.length && handles.every(Boolean)) {
    try {
      const got = await Promise.all(handles);
      if (got.every(Boolean)) {
        const out: Picked[] = [];
        for (const h of got) await walkHandle(h!, "", undefined, "", out);
        return out;
      }
    } catch {
      // Fall back to the older way below.
    }
  }
  if (!entries.length) return files.map((file) => ({ file, dir: "" }));
  const out: Picked[] = [];
  for (const e of entries) await walk(e, "", out);
  return out;
}

/** From an <input webkitdirectory>: the chosen folder's name is kept as the top folder. */
export function pickedFromInput(files: FileList): Picked[] {
  return [...files].map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
    return { file, dir: rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "" };
  });
}

type Pickers = {
  showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]>;
  showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle>;
};
const pickers = () => (typeof window === "undefined" ? {} : (window as unknown as Pickers));
const cancelled = (e: unknown) => (e as Error)?.name === "AbortError";

/** Videos chosen in the browser's own picker, with handles; null where there's no such picker (use an <input>). */
export async function pickVideos(): Promise<Picked[] | null> {
  const open = pickers().showOpenFilePicker;
  if (!open) return null;
  try {
    const hs = await open({
      multiple: true,
      types: [{ description: "Videos", accept: { "video/*": [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp"] } }],
    });
    return Promise.all(hs.map(async (handle) => ({ file: await handle.getFile(), dir: "", handle })));
  } catch (e) {
    return cancelled(e) ? [] : null;
  }
}

/** A folder chosen in the browser's own picker, everything in it, with handles; null where there's no such picker. */
export async function pickFolder(): Promise<Picked[] | null> {
  const open = pickers().showDirectoryPicker;
  if (!open) return null;
  try {
    const root = await open({ mode: "read" });
    const out: Picked[] = [];
    await walkHandle(root, "", undefined, "", out);
    return out;
  } catch (e) {
    return cancelled(e) ? [] : null;
  }
}
