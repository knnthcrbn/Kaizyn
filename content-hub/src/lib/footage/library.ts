"use client";

import { create } from "zustand";
import { createStore, get as idbGet, set as idbSet } from "idb-keyval";
import { uid } from "../store";
import { api, clipperMode, fileUrl } from "./api";
import { audioWindows, frameInterval, probe, sampleFrames, sampleStoryboard, type Frame, type MediaSource, type StoryResult } from "./media";
import { transcribe, onModelDownload } from "./whisper";
import { allPending, dropPending, savePending, type Pending } from "./pending";
import { FileGone, keepTrying, uploadResumable, type Wait } from "./transfer";
import { PATHS, type Footage, type FootageLine, type FootagePatch, type FootageShot, type FootageThumbs, type Storage } from "./types";

// The shared footage library as this browser sees it, plus the videos this
// browser is uploading or processing right now. Records live on the server;
// a copy is cached in IndexedDB so the catalog opens instantly and only
// changed records are fetched.

export interface Job {
  stage: "queued" | "uploading" | "reading" | "working" | "paused" | "done" | "error";
  upload?: number;
  visuals?: number;
  transcript?: number;
  /** Speech model download, first use only. */
  model?: number;
  note?: string;
  /**
   * What an upload is waiting for: the internet, another try, permission to
   * read the file again (Resume), the file itself (drop it again), the person
   * (stopped), or another tab that's already uploading it.
   */
  wait?: "internet" | "retrying" | "permission" | "file" | "stopped" | "tab";
}

interface LibraryState {
  loaded: boolean;
  error?: string;
  /** Known once the catalog has loaded. */
  storage: Storage | null;
  items: Record<string, Footage>;
  folders: string[];
  jobs: Record<string, Job>;
}

export const useLibrary = create<LibraryState>(() => ({
  loaded: false,
  storage: null,
  items: {},
  folders: [],
  jobs: {},
}));

const cache = typeof indexedDB === "undefined" ? undefined : createStore("content-hub-footage", "cache");
// A clipper's page caches its own (narrower) copy, apart from the hub's.
const cacheKey = () => (clipperMode() ? "clip-items-v1" : "items-v1");

const setItem = (item: Footage) => useLibrary.setState((s) => ({ items: { ...s.items, [item.id]: item } }));
const setJob = (id: string, patch: Partial<Job>) =>
  useLibrary.setState((s) => ({ jobs: { ...s.jobs, [id]: { ...(s.jobs[id] ?? { stage: "queued" }), ...patch } } }));
const clearJob = (id: string) =>
  useLibrary.setState((s) => {
    const jobs = { ...s.jobs };
    delete jobs[id];
    return { jobs };
  });

function saveCache() {
  idbSet(cacheKey(), useLibrary.getState().items, cache).catch(() => {});
}

// ---------------------------------------------------------------- loading

let loading: Promise<void> | null = null;

// A clipper's page also remembers which videos are outside their folders (by
// when each last changed), so it doesn't ask about them again on every visit.
interface ClipMemo {
  access: string;
  hidden: Record<string, number>;
}
const MEMO_KEY = "clip-hidden-v1";

/** Which storage uploads go to; asks the server if the catalog hasn't loaded (or failed to). */
export async function storageNow(): Promise<Storage> {
  const known = useLibrary.getState().storage;
  if (known) return known;
  const { storage } = await api.catalog();
  useLibrary.setState({ storage });
  return storage;
}

/** Loads the catalog, fetching only records that changed since this browser last saw them. */
export function loadLibrary(force = false) {
  if (loading && !force) return loading;
  loading = (async () => {
    try {
      let cached = ((await idbGet<Record<string, Footage>>(cacheKey(), cache).catch(() => undefined)) ?? {}) as Record<string, Footage>;
      if (!useLibrary.getState().loaded && Object.keys(cached).length) useLibrary.setState({ items: cached });
      const cat = await api.catalog();
      let memo: ClipMemo | undefined;
      if (clipperMode()) {
        memo = await idbGet<ClipMemo>(MEMO_KEY, cache).catch(() => undefined);
        // Their folders changed: start over, so nothing they lost stays on screen.
        if (!memo || memo.access !== (cat.access ?? "")) {
          memo = { access: cat.access ?? "", hidden: {} };
          cached = {};
          useLibrary.setState({ items: {} });
        }
      }
      const stale = cat.items
        .filter((x) => (!cached[x.id] && !(memo && memo.hidden[x.id] >= x.updatedAt)) || (cached[x.id] && cached[x.id].updatedAt < x.updatedAt - 1000))
        .map((x) => x.id);
      const got = stale.length ? await api.items(stale) : { items: [], hidden: [] };
      const fresh = got.items;
      if (memo) {
        const when = new Map(cat.items.map((x) => [x.id, x.updatedAt]));
        const hidden: Record<string, number> = {};
        for (const [id, t] of Object.entries(memo.hidden)) if (when.has(id)) hidden[id] = t;
        for (const id of got.hidden ?? []) hidden[id] = when.get(id) ?? 0;
        for (const f of fresh) delete hidden[f.id];
        await idbSet(MEMO_KEY, { access: memo.access, hidden }, cache).catch(() => {});
      }
      const items: Record<string, Footage> = {};
      for (const x of cat.items) if (cached[x.id]) items[x.id] = cached[x.id];
      for (const f of fresh) items[f.id] = f;
      // Moved out of a clipper's folders since they last looked.
      for (const id of got.hidden ?? []) delete items[id];
      // Keep anything this browser is still creating.
      for (const id of Object.keys(useLibrary.getState().jobs)) {
        const mine = useLibrary.getState().items[id];
        if (mine && !items[id]) items[id] = mine;
      }
      useLibrary.setState({ items, folders: cat.folders, storage: cat.storage, loaded: true, error: undefined });
      saveCache();
    } catch (e) {
      useLibrary.setState({ loaded: true, error: (e as Error).message });
    }
  })();
  return loading;
}

// ---------------------------------------------------------------- edits

export async function updateFootage(id: string, patch: FootagePatch) {
  const current = useLibrary.getState().items[id];
  if (current) {
    const { errors: _e, ...rest } = patch;
    void _e;
    setItem({ ...current, ...rest, steps: { ...current.steps, ...patch.steps } });
  }
  const { item } = await api.patch(id, patch);
  setItem(item);
  saveCache();
  return item;
}

/** Takes one video out for good: its upload or processing here stops, then its file, labels and record go. */
async function removeOne(id: string) {
  controllers.get(id)?.abort();
  owed.delete(id);
  void dropPending(id);
  await api.remove(id);
  useLibrary.setState((s) => {
    const items = { ...s.items };
    delete items[id];
    return { items };
  });
  clearJob(id);
}

export async function deleteFootage(id: string) {
  await removeOne(id);
  saveCache();
}

/**
 * Deletes several, four at a time (a few hundred one by one would take
 * minutes), saving this browser's copy of the library once at the end.
 * Returns the ones that couldn't be deleted, and why; the rest are gone.
 */
export async function deleteMany(ids: string[], onProgress?: (done: number) => void) {
  const failed: { id: string; error: string }[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        await removeOne(id);
      } catch (e) {
        failed.push({ id, error: (e as Error).message || "Couldn't delete it." });
      }
      onProgress?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
  saveCache();
  return failed;
}

const cleanFolder = (f: string) => f.trim().replace(/\/+/g, "/").replace(/^\/|\/$/g, "");

/** Every folder: the saved list plus any a video sits in, with their parents. */
export function allFolders(state: Pick<LibraryState, "folders" | "items"> = useLibrary.getState()) {
  const set = new Set<string>();
  const add = (f: string) => {
    const parts = cleanFolder(f).split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join("/"));
  };
  state.folders.forEach(add);
  Object.values(state.items).forEach((i) => i.folder && add(i.folder));
  return [...set].sort((a, b) => a.localeCompare(b));
}

export async function addFolder(name: string, parent = "") {
  const path = cleanFolder(parent ? `${parent}/${name}` : name);
  if (!path) return;
  const folders = [...new Set([...useLibrary.getState().folders, path])];
  useLibrary.setState({ folders });
  useLibrary.setState({ folders: (await api.saveFolders(folders)).folders });
  return path;
}

/** Renames a folder (and its subfolders), moving the videos in it. */
export async function renameFolder(from: string, to: string) {
  const target = cleanFolder(to);
  if (!target || target === from) return;
  const remap = (f: string) => (f === from ? target : f.startsWith(`${from}/`) ? target + f.slice(from.length) : f);
  const s = useLibrary.getState();
  await Promise.all(
    Object.values(s.items)
      .filter((i) => remap(i.folder) !== i.folder)
      .map((i) => updateFootage(i.id, { folder: remap(i.folder) })),
  );
  const folders = [...new Set(allFolders().map(remap))];
  useLibrary.setState({ folders: (await api.saveFolders(folders)).folders });
}

/** Removes a folder; its videos move up to the parent folder. */
export async function deleteFolder(path: string) {
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const inside = (f: string) => f === path || f.startsWith(`${path}/`);
  const s = useLibrary.getState();
  await Promise.all(Object.values(s.items).filter((i) => inside(i.folder)).map((i) => updateFootage(i.id, { folder: parent })));
  const folders = allFolders().filter((f) => !inside(f));
  useLibrary.setState({ folders: (await api.saveFolders(folders)).folders });
}

// ---------------------------------------------------------------- adding & processing

// ---------------------------------------------------------------- uploading and processing
//
// Every video dropped is saved at once: a record on the server for the whole
// team, and an entry in this browser (pending.ts) holding a handle to the file
// and the pieces already sent. Uploads then run two at a time, in pieces
// (transfer.ts), and processing (transcribe, describe) two at a time beside
// them. A refresh, a crash or a lost connection only pauses them: on the next
// visit they carry on from the last piece, by themselves where the browser
// still has permission to read the file, or after one "Resume" click.

/** One lane of work: runs `limit` jobs at a time, in order. */
function lane(limit: number) {
  const q: (() => Promise<void>)[] = [];
  let running = 0;
  const pump = () => {
    while (running < limit && q.length) {
      const job = q.shift()!;
      running++;
      job()
        .catch(() => {})
        .finally(() => {
          running--;
          pump();
        });
    }
  };
  return (job: () => Promise<void>) => {
    q.push(job);
    pump();
  };
}
// Two at a time each: enough to keep a fast connection busy without starving the decoder.
const uploadLane = lane(2);
const processLane = lane(2);

// One stop switch per video, shared by its upload and its processing.
const controllers = new Map<string, AbortController>();
const runs = new Map<string, number>();
function begin(id: string) {
  let ac = controllers.get(id);
  if (!ac || ac.signal.aborted) controllers.set(id, (ac = new AbortController()));
  runs.set(id, (runs.get(id) ?? 0) + 1);
  return ac;
}
function end(id: string) {
  const n = (runs.get(id) ?? 1) - 1;
  if (n > 0) runs.set(id, n);
  else {
    runs.delete(id);
    controllers.delete(id);
  }
}

/** Only one tab works on a video at a time; another open tab leaves it alone. */
async function oneTab(name: string, run: () => Promise<void>) {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return run().then(() => true);
  return locks.request(name, { ifAvailable: true }, async (lock) => (lock ? run().then(() => true) : false));
}

/** What this browser owes each video: its saved entry and, once it can be read, the file. */
interface Owed {
  p: Pending;
  file?: File;
  /** Kept in IndexedDB (dropped videos), or only for this visit (Studio's exports). */
  keep: boolean;
}
const owed = new Map<string, Owed>();
const upQueued = new Set<string>();
const upActive = new Set<string>();
const prQueued = new Set<string>();
const prActive = new Set<string>();

const keepSaved = (o: Owed) => o.keep && void savePending(o.p);

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i;
export const isVideoFile = (f: File) => f.type.startsWith("video/") || VIDEO_EXT.test(f.name);
const TYPES: Record<string, string> = { mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo", "3gp": "video/3gpp" };
const typeOf = (f: File) => (f.type.startsWith("video/") ? f.type : TYPES[f.name.split(".").pop()?.toLowerCase() ?? ""] ?? "video/mp4");

/** The library record for a dropped file, before anything has uploaded. */
function itemOf(p: Pending): Footage {
  return {
    id: p.id,
    name: p.name.replace(/\.[^.]+$/, ""),
    folder: p.folder,
    file: { path: p.path, name: p.name, size: p.size, type: p.type },
    createdAt: p.addedAt,
    updatedAt: p.addedAt,
    tags: [],
    uploaded: false,
    steps: p.analyse ? { transcript: "pending", visuals: "pending" } : { transcript: "skipped", visuals: "skipped" },
    ...(p.lastModified ? { recordedAt: p.lastModified } : {}),
  };
}

/** A video handed to the library, with where it came from on disk when the browser says. */
export interface Incoming {
  file: File;
  folder: string;
  handle?: FileSystemFileHandle;
  root?: FileSystemDirectoryHandle;
  rel?: string;
}

export interface Added {
  ids: string[];
  /** New videos. */
  added: number;
  /** Files that finished an upload that had stopped. */
  resumed: number;
  /** Files already in the library, left alone. */
  skipped: number;
}

/**
 * Adds videos to the library. Each is saved straight away (a record for the
 * team, an entry in this browser), then uploads and gets processed here.
 * `process: false` skips transcribing and describing (Studio's exports: five
 * versions of one video differ only in a line of text). `keep: false` keeps
 * nothing in this browser (a file made in memory can't be read again after a
 * reload anyway). `skipExisting`: a file already in the library (same name
 * and size) is left alone, and one that stopped part way finishes into its
 * old record, so dropping a folder again only sends what's missing.
 */
export async function addIncoming(list: Incoming[], opts: { process?: boolean; keep?: boolean; skipExisting?: boolean } = {}): Promise<Added> {
  const analyse = opts.process ?? true;
  const keep = opts.keep ?? true;
  const out: Added = { ids: [], added: 0, resumed: 0, skipped: 0 };
  const byKey = new Map<string, Footage[]>();
  if (opts.skipExisting)
    for (const it of Object.values(useLibrary.getState().items)) {
      const k = `${it.file.name}|${it.file.size}`;
      byKey.set(k, [...(byKey.get(k) ?? []), it]);
    }

  const fresh: Owed[] = [];
  for (const x of list.filter((v) => isVideoFile(v.file))) {
    const same = byKey.get(`${x.file.name}|${x.file.size}`) ?? [];
    if (same.some((i) => i.uploaded)) {
      out.skipped++;
      continue;
    }
    // A record still waiting for this file (stopped part way, here or on another computer).
    const waiting = same.find((i) => !owed.get(i.id)?.file);
    if (waiting) {
      byKey.set(`${x.file.name}|${x.file.size}`, same.filter((i) => i !== waiting));
      const prev = owed.get(waiting.id)?.p;
      const p: Pending = prev ?? {
        id: waiting.id,
        path: waiting.file.path,
        name: waiting.file.name,
        size: waiting.file.size,
        lastModified: x.file.lastModified,
        type: waiting.file.type,
        folder: waiting.folder,
        created: true,
        uploaded: false,
        analyse: analyse && [waiting.steps.visuals, waiting.steps.transcript].some((s) => s === "pending" || s === "running"),
        addedAt: waiting.createdAt,
      };
      // Pieces sent from a different copy of the file can't be joined to this one.
      if (p.mpu && p.lastModified !== x.file.lastModified) p.mpu = undefined;
      p.lastModified = x.file.lastModified;
      if (x.handle) Object.assign(p, { handle: x.handle, root: x.root, rel: x.rel });
      const o: Owed = { p, file: x.file, keep };
      keepSaved(o);
      start(o);
      out.ids.push(p.id);
      out.resumed++;
      continue;
    }
    const id = uid();
    const p: Pending = {
      id,
      path: PATHS.file(id, x.file.name),
      name: x.file.name,
      size: x.file.size,
      lastModified: x.file.lastModified,
      type: typeOf(x.file),
      folder: x.folder,
      ...(x.handle ? { handle: x.handle, root: x.root, rel: x.rel } : {}),
      created: false,
      uploaded: false,
      analyse,
      addedAt: Date.now(),
    };
    fresh.push({ p, file: x.file, keep });
    out.ids.push(id);
    out.added++;
  }

  // Saved before anything uploads: on screen, in this browser, then on the server.
  for (const o of fresh) {
    setItem(itemOf(o.p));
    setJob(o.p.id, { stage: "queued" });
  }
  if (keep) await Promise.all(fresh.map((o) => savePending(o.p)));
  for (let i = 0; i < fresh.length; i += 100) {
    const batch = fresh.slice(i, i + 100);
    try {
      await api.createMany(batch.map((o) => itemOf(o.p)));
      for (const o of batch) {
        o.p.created = true;
        keepSaved(o);
      }
    } catch {
      // Offline: each upload makes its record first, once it can.
    }
  }
  saveCache();
  for (const o of fresh) start(o);
  return out;
}

/** Studio's way in: files made in the browser, uploaded for this visit. Returns their ids. */
export async function addVideos(files: File[], folder: string, opts: { process?: boolean } = {}) {
  const { ids } = await addIncoming(
    files.map((file) => ({ file, folder })),
    { process: opts.process, keep: false },
  );
  return ids;
}

/** How much of a file had landed before its upload stopped, from the pieces it remembers. */
const sentPct = (p: Pending) => (p.mpu && p.size ? Math.min(99, ((p.mpu.parts.length * p.mpu.partSize) / p.size) * 100) : undefined);

/** Puts a video's work in line: its upload, its processing, or a pause until the file can be read. */
function start(o: Owed) {
  owed.set(o.p.id, o);
  if (!o.p.uploaded) {
    if (o.file) queueUpload(o.p.id);
    else setJob(o.p.id, { stage: "paused", wait: o.p.handle || o.p.root ? "permission" : "file", upload: sentPct(o.p) });
  }
  if (o.p.analyse) {
    // From the file on disk when it's here; read back from storage once it's there.
    if (o.file) queueProcess(o.p.id, o.file);
    else if (o.p.uploaded) queueProcess(o.p.id, fileUrl(o.p.path));
  }
  if (o.p.uploaded && !o.p.analyse) settle(o.p.id);
}

function queueUpload(id: string) {
  if (upQueued.has(id) || upActive.has(id)) return;
  upQueued.add(id);
  if (!prActive.has(id)) setJob(id, { stage: "queued", wait: undefined, note: undefined });
  uploadLane(async () => {
    upQueued.delete(id);
    const o = owed.get(id);
    if (!o?.file || o.p.uploaded) return settle(id);
    const file = o.file;
    const ran = await oneTab(`footage-upload-${id}`, async () => {
      upActive.add(id);
      const ac = begin(id);
      const onWait = (w: Wait) => setJob(id, { wait: w ?? undefined });
      try {
        if (!o.p.created) {
          await keepTrying(() => api.create(itemOf(o.p)), ac.signal, onWait);
          o.p.created = true;
          keepSaved(o);
        }
        setJob(id, { upload: sentPct(o.p) ?? 0, ...(prActive.has(id) ? {} : { stage: "uploading" }) });
        await uploadResumable(o.p, file, {
          storage: await keepTrying(storageNow, ac.signal, onWait),
          signal: ac.signal,
          onProgress: (pct) => setJob(id, { upload: pct }),
          onWait,
          save: () => keepSaved(o),
        });
        await keepTrying(() => updateFootage(id, { uploaded: true, errors: { upload: null } }), ac.signal, onWait);
        o.p.uploaded = true;
        o.p.mpu = undefined;
        keepSaved(o);
        setJob(id, { upload: 100, wait: undefined });
      } catch (e) {
        if ((e as Error).name === "AbortError") setJob(id, { stage: "paused", wait: "stopped" });
        else if (e instanceof FileGone) {
          o.file = undefined;
          setJob(id, { stage: "paused", wait: "file" });
        } else {
          const msg = (e as Error).message;
          await updateFootage(id, { errors: { upload: msg } }).catch(() => {});
          setJob(id, { stage: "error", note: msg, wait: undefined });
        }
      } finally {
        upActive.delete(id);
        end(id);
      }
    });
    if (!ran) setJob(id, { stage: "paused", wait: "tab" });
    settle(id);
  });
}

function queueProcess(id: string, src: MediaSource, visualsOnly = false) {
  if (prQueued.has(id) || prActive.has(id)) return;
  prQueued.add(id);
  if (!upActive.has(id)) setJob(id, { stage: "queued" });
  processLane(async () => {
    prQueued.delete(id);
    await oneTab(`footage-process-${id}`, async () => {
      prActive.add(id);
      const ac = begin(id);
      try {
        await processVideo(id, src, ac.signal, visualsOnly);
      } catch {
        // The record carries the error ("Needs a retry").
      } finally {
        prActive.delete(id);
        end(id);
        // Done, failed or stopped: never started again by itself (a reload
        // kills the page before this runs, which is what leaves it owed).
        const o = owed.get(id);
        if (o) {
          o.p.analyse = false;
          keepSaved(o);
        }
      }
    });
    settle(id);
  });
}

/** After a video's upload or processing ends: what it shows now, and whether it's still owed. */
function settle(id: string) {
  if (prQueued.has(id) || prActive.has(id)) return;
  if (upQueued.has(id) || upActive.has(id)) {
    setJob(id, { stage: upActive.has(id) ? "uploading" : "queued" });
    return;
  }
  const o = owed.get(id);
  // Not uploaded: the upload's own outcome (paused or failed) stays on screen.
  if (o && !o.p.uploaded) return;
  if (o && !o.p.analyse) {
    owed.delete(id);
    if (o.keep) void dropPending(id);
  }
  const it = useLibrary.getState().items[id];
  const bad = it?.errors?.upload || it?.errors?.visuals || it?.errors?.transcript;
  setJob(id, { stage: bad ? "error" : "done", wait: undefined });
  if (!bad) setTimeout(() => useLibrary.getState().jobs[id]?.stage === "done" && clearJob(id), 4000);
}

// ---------------------------------------------------------------- after a reload

const asked = (h: FileSystemHandle) =>
  h as unknown as {
    queryPermission?: (o: { mode: "read" }) => Promise<PermissionState>;
    requestPermission?: (o: { mode: "read" }) => Promise<PermissionState>;
  };

/** Whether this page may read the handle, asking the person only when `ask` (it needs their click). */
async function mayRead(h: FileSystemHandle, ask: boolean): Promise<"yes" | "no" | "later"> {
  const x = asked(h);
  try {
    if (!x.queryPermission || (await x.queryPermission({ mode: "read" })) === "granted") return "yes";
    if (!ask || !x.requestPermission) return "later";
    return (await x.requestPermission({ mode: "read" })) === "granted" ? "yes" : "no";
  } catch {
    // Asked without a click (or the click was used up by an earlier question): ask again later.
    return "later";
  }
}

async function fileAt(root: FileSystemDirectoryHandle, rel: string) {
  const parts = rel.split("/").filter(Boolean);
  let dir = root;
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return dir.getFileHandle(parts[parts.length - 1]);
}

/** The file again, if it's still where it was, the same size, and this page may read it. */
async function reopen(p: Pending, ask: boolean): Promise<{ file?: File; wait?: "permission" | "file" }> {
  const same = (f: File) => f.size === p.size;
  let blocked = false;
  // The folder first: one yes covers every file in it.
  if (p.root && p.rel) {
    const may = await mayRead(p.root, ask);
    if (may === "yes") {
      const f = await fileAt(p.root, p.rel)
        .then(async (h) => ({ h, f: await h.getFile() }))
        .catch(() => null);
      if (f && same(f.f)) {
        p.handle = f.h;
        return { file: f.f };
      }
    } else if (may === "later") blocked = true;
  }
  if (p.handle) {
    const may = await mayRead(p.handle, ask);
    if (may === "yes") {
      const f = await p.handle.getFile().catch(() => null);
      if (f && same(f)) return { file: f };
    } else if (may === "later") blocked = true;
  }
  return { wait: blocked ? "permission" : "file" };
}

let resuming: Promise<void> | null = null;

/**
 * Picks up what this browser still owes the library after a reload: uploads
 * carry on from their last piece wherever the file can still be read without
 * asking; the rest wait for Resume (or for the files to be dropped again).
 */
export function resumeUploads() {
  if (clipperMode()) return Promise.resolve();
  resuming ??= (async () => {
    await loadLibrary();
    const items = useLibrary.getState().items;
    for (const p of await allPending()) {
      if (owed.has(p.id)) continue;
      const it = items[p.id];
      // Deleted meanwhile.
      if (p.created && !it) {
        void dropPending(p.id);
        continue;
      }
      if (it?.uploaded) p.uploaded = true;
      if (it && !(it.steps.visuals === "pending" || it.steps.visuals === "running" || it.steps.transcript === "pending" || it.steps.transcript === "running"))
        p.analyse = false;
      if (p.uploaded && !p.analyse) {
        void dropPending(p.id);
        continue;
      }
      // Dropped while offline: on screen here until its record is made.
      if (!it) setItem(itemOf(p));
      const { file, wait } = await reopen(p, false);
      start({ p, file, keep: true });
      if (!file && !p.uploaded) setJob(p.id, { stage: "paused", wait });
    }
  })();
  return resuming;
}

/** Videos waiting on the person: for permission to read the file again, or a failed upload to retry. */
export const waitingHere = (jobs: Record<string, Job>) =>
  [...owed.values()].filter((o) => !o.p.uploaded && (jobs[o.p.id]?.stage === "paused" || jobs[o.p.id]?.stage === "error") && jobs[o.p.id]?.wait !== "tab");

/**
 * Resume, after a click: asks once for permission to read the files again
 * (Chrome: "Allow on every visit" makes it automatic from then on), then
 * carries on with every upload that stopped or failed.
 */
export async function resumeAll() {
  const jobs = useLibrary.getState().jobs;
  for (const o of waitingHere(jobs)) {
    if (!o.file) {
      const { file, wait } = await reopen(o.p, true);
      if (!file) {
        setJob(o.p.id, { stage: "paused", wait });
        continue;
      }
      o.file = file;
      keepSaved(o);
    }
    await updateFootage(o.p.id, { errors: { upload: null } }).catch(() => {});
    start(o);
  }
}

// Leaving mid-upload loses nothing now, but it does stop the uploads until the next visit.
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (upQueued.size || upActive.size || prQueued.size || prActive.size) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

/**
 * Runs (or re-runs) processing on a stored video, reading it from storage.
 * `visualsOnly` re-labels what's on screen (after the About-you note changes)
 * and leaves the transcript alone, which is the slow part.
 */
export function reprocess(id: string, opts: { visualsOnly?: boolean } = {}) {
  const item = useLibrary.getState().items[id];
  if (!item || controllers.has(id)) return;
  queueProcess(id, fileUrl(item.file.path), opts.visualsOnly);
}

/** Saves a storyboard; a failed save only costs the hover preview, never the labels. */
async function saveStory(id: string, sprite: StoryResult | null) {
  if (!sprite) return undefined;
  try {
    await api.saveStory(id, sprite.blob);
    return sprite.story;
  } catch {
    return undefined;
  }
}

/** Videos that can be scrubbed on hover once a storyboard is made for them. */
export const needsStory = (f: Footage) => f.uploaded && !f.story && !f.errors?.upload;

/**
 * Makes hover previews for videos that don't have one: those added before
 * storyboards existed, and Studio's exports (never described). Reads only the
 * frames it keeps from the stored file; Claude isn't asked anything.
 */
export function makeStoryboards(ids: string[]) {
  for (const id of ids) {
    const item = useLibrary.getState().items[id];
    if (!item || !needsStory(item) || controllers.has(id)) continue;
    setJob(id, { stage: "queued" });
    processLane(async () => {
      const ac = begin(id);
      try {
        setJob(id, { stage: "reading", note: "Making the hover preview" });
        const src = fileUrl(item.file.path);
        const duration = item.duration ?? (await probe(src)).duration;
        const made = await sampleStoryboard(src, duration, ac.signal);
        const story = await saveStory(id, made);
        if (story) await updateFootage(id, { story, ...(item.duration ? {} : { duration }), ...(!item.poster && made?.poster ? { poster: made.poster } : {}) });
        setJob(id, { stage: story ? "done" : "error", note: story ? undefined : "Couldn't make the preview." });
      } catch (e) {
        setJob(id, { stage: "error", note: (e as Error).message });
      } finally {
        end(id);
        setTimeout(() => useLibrary.getState().jobs[id]?.stage === "done" && clearJob(id), 4000);
      }
    });
  }
}

export const stopProcessing = (id: string) => controllers.get(id)?.abort();
export const isProcessingHere = (id: string) => controllers.has(id);

async function processVideo(id: string, src: MediaSource, signal: AbortSignal, visualsOnly = false) {
  setJob(id, { stage: "reading" });
  const p = await probe(src);
  const item = useLibrary.getState().items[id];
  await updateFootage(id, {
    duration: p.duration,
    width: p.width,
    height: p.height,
    ...(p.recordedAt ? { recordedAt: p.recordedAt } : {}),
    ...(p.location ? { location: p.location } : {}),
    steps: visualsOnly
      ? { visuals: p.hasVideo ? "running" : "skipped" }
      : { visuals: p.hasVideo ? "running" : "skipped", transcript: p.hasAudio ? "running" : "skipped" },
  });
  if (p.location && !item?.location?.place) {
    api
      .place(p.location.lat, p.location.lon)
      .then(({ place }) => updateFootage(id, { location: { ...p.location!, place } }))
      .catch(() => {});
  }
  setJob(id, { stage: "working", visuals: 0, ...(visualsOnly ? {} : { transcript: 0 }) });
  await Promise.allSettled([
    p.hasVideo ? runVisuals(id, src, p.duration, signal) : Promise.resolve(),
    p.hasAudio && !visualsOnly ? runTranscript(id, src, p.duration, signal) : Promise.resolve(),
  ]);
}

const BATCH = 12;

async function runVisuals(id: string, src: MediaSource, duration: number, signal: AbortSignal) {
  const every = frameInterval(duration);
  const name = useLibrary.getState().items[id]?.name ?? "";
  const shots: FootageShot[] = [];
  const thumbs: FootageThumbs = {};
  let poster: string | undefined;
  let batches = 0;
  try {
    const sprite = await sampleFrames(src, { duration, every, batch: BATCH, signal }, async (frames: Frame[], done, total) => {
      if (!poster) poster = frames.find((f) => f.t >= duration * 0.1)?.thumb;
      const send = () => api.describe(frames.map((f) => ({ t: f.t, data: f.jpeg })), every, name);
      // One retry: a single flaky request shouldn't sink an hour of footage.
      const { shots: found } = await send().catch(() => send());
      for (const s of found) {
        const frame = frames.reduce((a, b) => (Math.abs(b.t - s.start) < Math.abs(a.t - s.start) ? b : a));
        thumbs[shots.length] = frame.thumb;
        shots.push(s);
      }
      setJob(id, { visuals: (done / total) * 100 });
      // Save as it goes, so a long video is searchable before it's finished.
      if (++batches % 5 === 0) await updateFootage(id, { shots: [...shots], frameEvery: every });
    });
    poster ??= thumbs[0];
    await api.saveThumbs(id, thumbs);
    thumbCache.set(id, thumbs);
    const story = await saveStory(id, sprite);
    await updateFootage(id, {
      shots,
      frameEvery: every,
      ...(poster ? { poster } : {}),
      ...(story ? { story } : {}),
      steps: { visuals: "done" },
      errors: { visuals: null },
    });
  } catch (e) {
    const stopped = (e as Error).name === "AbortError";
    if (shots.length) await api.saveThumbs(id, thumbs).catch(() => {});
    await updateFootage(id, {
      shots,
      frameEvery: every,
      ...(poster ? { poster } : {}),
      steps: { visuals: "error" },
      errors: { visuals: stopped ? "Stopped before it finished." : (e as Error).message },
    }).catch(() => {});
    throw e;
  }
}

/** Whisper windows: 5 minutes of audio at a time keeps memory flat on long recordings. */
const WINDOW = 300;

async function runTranscript(id: string, src: MediaSource, duration: number, signal: AbortSignal) {
  const lines: FootageLine[] = [];
  const off = onModelDownload((loaded, total) => total && setJob(id, { model: (loaded / total) * 100 }));
  try {
    for await (const w of audioWindows(src, WINDOW, signal)) {
      const chunks = await transcribe(w.samples);
      const windowEnd = w.start + w.samples.length / 16000;
      chunks.forEach((c, i) => {
        const text = c.text.trim();
        if (!text) return;
        const start = w.start + (c.timestamp[0] ?? 0);
        const end = w.start + (c.timestamp[1] ?? chunks[i + 1]?.timestamp[0] ?? windowEnd - w.start);
        lines.push({ start: Number(start.toFixed(2)), end: Number(Math.max(end, start).toFixed(2)), text });
      });
      setJob(id, { transcript: Math.min(100, (windowEnd / Math.max(duration, 1)) * 100), model: undefined });
      await updateFootage(id, { transcript: [...lines] });
    }
    await updateFootage(id, {
      transcript: lines,
      steps: { transcript: "done" },
      errors: { transcript: null },
    });
  } catch (e) {
    const stopped = (e as Error).name === "AbortError";
    await updateFootage(id, {
      transcript: lines,
      steps: { transcript: "error" },
      errors: { transcript: stopped ? "Stopped before it finished." : (e as Error).message },
    }).catch(() => {});
    throw e;
  } finally {
    off();
  }
}

// ---------------------------------------------------------------- thumbnails

const thumbCache = new Map<string, FootageThumbs>();
const thumbLoads = new Map<string, Promise<FootageThumbs>>();

/** Shot thumbnails for one video, fetched once per visit. */
export function loadThumbs(id: string) {
  const hit = thumbCache.get(id);
  if (hit) return Promise.resolve(hit);
  let p = thumbLoads.get(id);
  if (!p) {
    p = api
      .thumbs(id)
      .then(({ thumbs }) => {
        thumbCache.set(id, thumbs);
        return thumbs;
      })
      .finally(() => thumbLoads.delete(id));
    thumbLoads.set(id, p);
  }
  return p;
}
