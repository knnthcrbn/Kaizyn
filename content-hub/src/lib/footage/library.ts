"use client";

import { create } from "zustand";
import { createStore, get as idbGet, set as idbSet } from "idb-keyval";
import { uid } from "../store";
import { api, clipperMode, fileUrl } from "./api";
import { audioWindows, frameInterval, probe, quickLook, sampleFrames, sampleStoryboard, type Frame, type MediaSource, type StoryResult } from "./media";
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
  /** Its file is going up right now (not just in line), whatever else is happening to it. */
  sending?: boolean;
  /** Moved to the front of the line by the person ("Upload this next"). */
  next?: boolean;
  /**
   * What an upload is waiting for: the internet, another try, permission to
   * read the file again (Resume), the file itself (drop it again), the person
   * (stopped), or another tab that's already uploading it.
   */
  wait?: "internet" | "retrying" | "permission" | "file" | "stopped" | "tab";
}

/** This browser's uploads as one batch: how much is left, how fast it's going. */
export interface Transfer {
  /** Videos in the batch, and how many of them are still to finish uploading. */
  files: number;
  filesLeft: number;
  /** Bytes in the batch, and bytes still to send. */
  total: number;
  left: number;
  /** Bytes a second, smoothed over the last half minute or so; 0 until measured. */
  speed: number;
  /** Videos still to be read (transcribed and described) after or beside their upload. */
  reading: number;
  /** The screen is being kept awake so the computer doesn't sleep mid-batch. */
  awake: boolean;
}

interface LibraryState {
  loaded: boolean;
  error?: string;
  /** Known once the catalog has loaded. */
  storage: Storage | null;
  items: Record<string, Footage>;
  folders: string[];
  jobs: Record<string, Job>;
  transfer?: Transfer;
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

// Changes to one record go to the server one after another. The server merges
// a change by reading the record, then writing it back, so two changes sent
// at once (an upload finishing while a transcript window saves) could each
// read the old copy and the second write would undo the first: a video fully
// uploaded could go back to "Not uploaded yet". In line, each change builds
// on the one before.
const patchLine = new Map<string, Promise<unknown>>();

export async function updateFootage(id: string, patch: FootagePatch) {
  const current = useLibrary.getState().items[id];
  if (current) {
    const { errors: _e, ...rest } = patch;
    void _e;
    setItem({ ...current, ...rest, steps: { ...current.steps, ...patch.steps } });
  }
  const turn = (patchLine.get(id) ?? Promise.resolve()).then(
    () => api.patch(id, patch),
    () => api.patch(id, patch),
  );
  const tail = turn.catch(() => {});
  patchLine.set(id, tail);
  void tail.then(() => patchLine.get(id) === tail && patchLine.delete(id));
  const { item } = await turn;
  // Gone meanwhile (deleted while this was on its way): don't put it back.
  if (useLibrary.getState().items[id]) setItem(item);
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

/**
 * One lane of work: runs `limit` jobs at a time, the lightest waiting job
 * first (in the order they came where weights tie). Smallest first matters
 * for uploads: a card of camera files is mostly short clips and a few huge
 * ones, and the total time is set by the connection either way, so sending
 * the short ones first puts most of the videos in the library within the
 * first stretch instead of behind a 40 GB file that happened to come first.
 */
function lane(limit: number) {
  const q: { job: () => Promise<void>; weight: () => number }[] = [];
  let running = 0;
  let asked = false;
  const pump = () => {
    asked = false;
    while (running < limit && q.length) {
      let best = 0;
      let least = q[0].weight();
      for (let i = 1; i < q.length; i++) {
        const w = q[i].weight();
        if (w < least) {
          best = i;
          least = w;
        }
      }
      const { job } = q.splice(best, 1)[0];
      running++;
      job()
        .catch(() => {})
        .finally(() => {
          running--;
          pump();
        });
    }
  };
  return (job: () => Promise<void>, weight: () => number = () => 0) => {
    q.push({ job, weight });
    // After the current turn, so a whole drop is in line before the first is picked.
    if (!asked) {
      asked = true;
      queueMicrotask(pump);
    }
  };
}
// Two at a time each: enough to keep a fast connection busy without starving the decoder.
const uploadLane = lane(2);
const processLane = lane(2);
// A first still and the length for each card, as soon as it's dropped.
const lookLane = lane(2);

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

// ---------------------------------------------------------------- the batch as a whole
//
// What the page shows above the grid while videos go up: how much is left,
// how fast it's going and roughly how long that leaves. A batch is every
// upload this tab has taken on since it was last idle.

const batch = new Map<string, number>();
let sentBytes = 0;
let ticker: ReturnType<typeof setInterval> | undefined;
let lastTick = 0;
let lastSent = 0;
let speed = 0;
let baseTitle: string | undefined;
let lock: { release: () => Promise<void> } | null = null;
let locking = false;

/** Bytes of a video still to send, from the pieces it remembers. */
function leftToSend(id: string) {
  const o = owed.get(id);
  if (!o || o.p.uploaded) return 0;
  const pct = useLibrary.getState().jobs[id]?.upload ?? sentPct(o.p) ?? 0;
  return Math.max(0, o.p.size * (1 - pct / 100));
}

function joinBatch(id: string) {
  const o = owed.get(id);
  if (o) batch.set(id, o.p.size);
  watch();
}

const working = () => upQueued.size + upActive.size + prQueued.size + prActive.size > 0;

/** Keeps the screen on while there's work, so the computer doesn't sleep through a long batch. */
function stayAwake(on: boolean) {
  const wl = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void>; addEventListener: (e: "release", f: () => void) => void }> } }).wakeLock;
  if (!on) {
    void lock?.release().catch(() => {});
    lock = null;
    return;
  }
  // Browsers only allow it on a visible tab, and drop it when the tab is hidden: asked again each tick.
  if (lock || locking || !wl || document.visibilityState !== "visible") return;
  locking = true;
  wl.request("screen")
    .then((l) => {
      lock = l;
      l.addEventListener("release", () => {
        if (lock === l) lock = null;
      });
    })
    .catch(() => {})
    .finally(() => (locking = false));
}

function tick() {
  const now = Date.now();
  const dt = (now - lastTick) / 1000;
  if (dt >= 0.5) {
    const rate = (sentBytes - lastSent) / dt;
    // Smoothed over about half a minute: pieces land in bursts.
    speed = upActive.size ? (speed ? speed * 0.93 + rate * 0.07 : rate) : 0;
    lastTick = now;
    lastSent = sentBytes;
  }
  let total = 0;
  let left = 0;
  let filesLeft = 0;
  for (const [id, size] of batch) {
    total += size;
    if (upQueued.has(id) || upActive.has(id)) {
      left += leftToSend(id);
      filesLeft++;
    }
  }
  const busy = working();
  stayAwake(busy);
  if (typeof document !== "undefined") {
    const mark = /^(↑ \d+% · |Reading \d+ · )/;
    if (baseTitle === undefined || !mark.test(document.title)) baseTitle = document.title.replace(mark, "");
    const reading = prQueued.size + prActive.size;
    const want = filesLeft && total ? `↑ ${Math.floor(((total - left) / total) * 100)}% · ${baseTitle}` : reading ? `Reading ${reading} · ${baseTitle}` : baseTitle;
    if (document.title !== want) document.title = want;
  }
  if (!busy) {
    clearInterval(ticker);
    ticker = undefined;
    const n = batch.size;
    const bad = [...batch.keys()].filter((id) => {
      const it = useLibrary.getState().items[id];
      return it && (!it.uploaded || it.errors?.upload);
    }).length;
    batch.clear();
    speed = 0;
    useLibrary.setState({ transfer: undefined });
    if (n) announce(n, bad);
    return;
  }
  useLibrary.setState({
    transfer: { files: batch.size, filesLeft, total, left, speed, reading: prQueued.size + prActive.size, awake: !!lock },
  });
}

/** Starts the once-a-second look at the batch; it stops itself when the work runs out. */
function watch() {
  if (ticker || typeof window === "undefined") return;
  lastTick = Date.now();
  lastSent = sentBytes;
  ticker = setInterval(tick, 1000);
}

/** Whether this browser will say when a batch is done: "ask" until the person has answered. */
export function notifyState(): "on" | "ask" | "off" {
  if (typeof Notification === "undefined") return "off";
  return Notification.permission === "granted" ? "on" : Notification.permission === "denied" ? "off" : "ask";
}

/** Asks (after a click) to send one notification when the batch is done. */
export async function askNotify() {
  if (typeof Notification === "undefined") return "off" as const;
  await Notification.requestPermission().catch(() => {});
  return notifyState();
}

/** A batch finished while the person was elsewhere: tell them, if they said they want that. */
function announce(n: number, bad: number) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState === "visible") return;
  const videos = (k: number) => `${k} video${k === 1 ? "" : "s"}`;
  try {
    new Notification(bad ? `Footage: ${videos(n - bad)} uploaded, ${bad} need a look` : `Footage: ${videos(n)} uploaded`, {
      body: bad ? "Open Footage to see which ones stopped." : "Everything is in the library and searchable.",
      tag: "content-hub-footage",
    });
  } catch {
    // Some browsers only allow notifications from a service worker; the page still shows it.
  }
}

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
  const dropped = new Set<string>();
  for (const x of list.filter((v) => isVideoFile(v.file))) {
    const key = `${x.file.name}|${x.file.size}`;
    const same = byKey.get(key) ?? [];
    if (same.some((i) => i.uploaded)) {
      out.skipped++;
      continue;
    }
    // A record still waiting for this file (stopped part way, here or on another computer).
    const waiting = same.find((i) => !owed.get(i.id)?.file);
    // The same file twice: already going up from this tab (dropped again
    // while the first was in line), or two copies in one drop. One is enough.
    if (opts.skipExisting && ((same.length && !waiting) || (!same.length && dropped.has(key)))) {
      out.skipped++;
      continue;
    }
    dropped.add(key);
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
  for (const o of fresh) queueLook(o);
  return out;
}

/**
 * A still and the length for a card as soon as its video is dropped, so a
 * batch of camera files (C0051, C0052, ...) can be told apart long before
 * each one's turn to upload or be read. One key frame per file.
 */
function queueLook(o: Owed) {
  const id = o.p.id;
  lookLane(async () => {
    const it = useLibrary.getState().items[id];
    if (!o.file || !o.p.created || !it || it.poster) return;
    const seen = await quickLook(o.file).catch(() => null);
    const now = useLibrary.getState().items[id];
    if (!seen || !now) return;
    await updateFootage(id, {
      ...(now.duration ? {} : { duration: seen.duration }),
      ...(now.width || !seen.width ? {} : { width: seen.width, height: seen.height }),
      ...(now.poster || !seen.poster ? {} : { poster: seen.poster }),
    }).catch(() => {});
  });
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
    // From the file on disk when it's here; read back from storage once it's
    // there. Carrying on (after a reload) keeps what was already read.
    if (o.file) queueProcess(o.p.id, o.file, false, true);
    else if (o.p.uploaded) queueProcess(o.p.id, fileUrl(o.p.path), false, true);
  }
  if (o.p.uploaded && !o.p.analyse) settle(o.p.id);
}

// Videos the person asked for first, ahead of smallest-first.
const first = new Set<string>();

/** Whether a video is in line to upload from this tab (so it can be moved up). */
export const inLineToUpload = (id: string) => upQueued.has(id);

/** Moves a waiting video to the front: it goes up as soon as one of the two uploads in flight finishes. */
export function uploadNext(id: string) {
  if (!upQueued.has(id)) return;
  first.add(id);
  setJob(id, { next: true });
}

function queueUpload(id: string) {
  if (upQueued.has(id) || upActive.has(id)) return;
  upQueued.add(id);
  if (!prActive.has(id)) setJob(id, { stage: "queued", wait: undefined, note: undefined });
  joinBatch(id);
  uploadLane(async () => {
    upQueued.delete(id);
    first.delete(id);
    if (useLibrary.getState().jobs[id]?.next) setJob(id, { next: false });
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
        setJob(id, { upload: sentPct(o.p) ?? 0, sending: true, ...(prActive.has(id) ? {} : { stage: "uploading" }) });
        await uploadResumable(o.p, file, {
          storage: await keepTrying(storageNow, ac.signal, onWait),
          signal: ac.signal,
          onProgress: (pct) => setJob(id, { upload: pct }),
          onWait,
          save: () => keepSaved(o),
          // Six connections in all: three each for two files, all six for one alone.
          streams: () => (upActive.size > 1 ? 3 : 6),
          onBytes: (n) => (sentBytes += n),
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
        if (useLibrary.getState().jobs[id]) setJob(id, { sending: false });
      }
    });
    if (!ran) setJob(id, { stage: "paused", wait: "tab" });
    settle(id);
  }, () => (first.has(id) ? -1 : leftToSend(id)));
}

function queueProcess(id: string, src: MediaSource, visualsOnly = false, resume = false) {
  if (prQueued.has(id) || prActive.has(id)) return;
  prQueued.add(id);
  watch();
  if (!upActive.has(id)) setJob(id, { stage: "queued" });
  processLane(async () => {
    prQueued.delete(id);
    await oneTab(`footage-process-${id}`, async () => {
      prActive.add(id);
      const ac = begin(id);
      try {
        await processVideo(id, src, ac.signal, visualsOnly, resume);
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
  }, () => useLibrary.getState().items[id]?.file.size ?? 0);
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

/**
 * `resume`: carrying on after a reload rather than starting over on request.
 * A step that had already finished isn't done again, and a transcript picks
 * up after the last stretch it saved.
 */
async function processVideo(id: string, src: MediaSource, signal: AbortSignal, visualsOnly = false, resume = false) {
  setJob(id, { stage: "reading" });
  const p = await probe(src);
  const item = useLibrary.getState().items[id];
  const keepVisuals = resume && item?.steps.visuals === "done";
  const keepTranscript = visualsOnly || (resume && item?.steps.transcript === "done");
  const heard = resume && !keepTranscript ? (item?.transcript ?? []) : [];
  await updateFootage(id, {
    duration: p.duration,
    width: p.width,
    height: p.height,
    ...(p.recordedAt ? { recordedAt: p.recordedAt } : {}),
    ...(p.location ? { location: p.location } : {}),
    steps: {
      ...(keepVisuals ? {} : { visuals: p.hasVideo ? ("running" as const) : ("skipped" as const) }),
      ...(keepTranscript ? {} : { transcript: p.hasAudio ? ("running" as const) : ("skipped" as const) }),
    },
  });
  if (p.location && !item?.location?.place) {
    api
      .place(p.location.lat, p.location.lon)
      .then(({ place }) => updateFootage(id, { location: { ...p.location!, place } }))
      .catch(() => {});
  }
  setJob(id, { stage: "working", ...(keepVisuals ? {} : { visuals: 0 }), ...(keepTranscript ? {} : { transcript: 0 }) });
  await Promise.allSettled([
    p.hasVideo && !keepVisuals ? runVisuals(id, src, p.duration, signal) : Promise.resolve(),
    p.hasAudio && !keepTranscript ? runTranscript(id, src, p.duration, signal, heard) : Promise.resolve(),
  ]);
}

const BATCH = 12;

/** A request to Claude, tried up to four times with a growing pause: one busy moment shouldn't sink an hour of footage. */
async function patiently<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let tries = 0; ; tries++) {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    try {
      return await run();
    } catch (e) {
      if (tries >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * 3 ** tries));
    }
  }
}

async function runVisuals(id: string, src: MediaSource, duration: number, signal: AbortSignal) {
  const every = frameInterval(duration);
  const name = useLibrary.getState().items[id]?.name ?? "";
  const shots: FootageShot[] = [];
  const thumbs: FootageThumbs = {};
  let poster: string | undefined;
  // Frames are decoded faster than Claude describes them, so up to three
  // groups are with Claude at once; their shots are put back in order as
  // they return.
  const found: { shot: FootageShot; thumb: string }[][] = [];
  const asking = new Set<Promise<void>>();
  let merged = 0;
  let described = 0;
  let sent = 0;
  let failed: unknown;
  try {
    const sprite = await sampleFrames(src, { duration, every, batch: BATCH, signal }, async (frames: Frame[], _done, total) => {
      if (failed) throw failed;
      if (!poster) poster = frames.find((f) => f.t >= duration * 0.1)?.thumb;
      const k = sent++;
      const task = (async () => {
        const got = await patiently(() => api.describe(frames.map((f) => ({ t: f.t, data: f.jpeg })), every, name), signal);
        found[k] = got.shots.map((shot) => ({
          shot,
          thumb: frames.reduce((a, b) => (Math.abs(b.t - shot.start) < Math.abs(a.t - shot.start) ? b : a)).thumb,
        }));
        described += frames.length;
        setJob(id, { visuals: Math.min(99, (described / total) * 100) });
        const before = merged;
        while (found[merged]) {
          for (const f of found[merged]) {
            thumbs[shots.length] = f.thumb;
            shots.push(f.shot);
          }
          merged++;
        }
        // Save as it goes, so a long video is searchable before it's finished.
        if (Math.floor(merged / 5) > Math.floor(before / 5)) await updateFootage(id, { shots: [...shots], frameEvery: every });
      })()
        .catch((e) => {
          failed ??= e;
        })
        .finally(() => asking.delete(task));
      asking.add(task);
      if (asking.size >= 3) await Promise.race(asking);
    });
    await Promise.all(asking);
    if (failed) throw failed;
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

async function runTranscript(id: string, src: MediaSource, duration: number, signal: AbortSignal, heard: FootageLine[] = []) {
  // Lines are saved a whole window at a time, so the window holding the last
  // saved line, and every one before it, is finished: carry on after it.
  const lines: FootageLine[] = [...heard];
  const upTo = heard.length ? heard[heard.length - 1].start : -1;
  const off = onModelDownload((loaded, total) => total && setJob(id, { model: (loaded / total) * 100 }));
  try {
    for await (const w of audioWindows(src, WINDOW, signal)) {
      if (w.start <= upTo) {
        setJob(id, { transcript: Math.min(100, ((w.start + w.samples.length / 16000) / Math.max(duration, 1)) * 100) });
        continue;
      }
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
