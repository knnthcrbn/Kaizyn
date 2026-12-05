// Server-side storage for the footage library and the shared hub. Three kinds:
//
// - "r2": Cloudflare R2 (R2_* set), where production keeps everything since
//   5 Dec 2026. Files go between the browser and R2 directly: uploads with
//   signed piece links, playback and downloads by a redirect to a signed link,
//   so a 5 GB video never passes through (or is limited by) the hub's functions.
// - "blob": the private Vercel Blob store "content-hub-footage", used before.
//   Its free plan caps storage at 1 GB and operations at 2,000 a month, and
//   going over locks the store for 30 days, which is why everything moved.
// - "local": a folder on disk, so the app can be developed and tested
//   without touching real data.
//
// Moving in from Blob: while BLOB_READ_WRITE_TOKEN is still set alongside R2,
// anything not yet in R2 is read from Blob (and copied across on the way),
// and moveIn() copies the rest in the background, never over a newer copy in
// R2. When everything is across it leaves a marker and Blob is never asked
// again. See "moving in" below.
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { BlobPreconditionFailedError, del, get, list, put } from "@vercel/blob";
import * as r2 from "./r2";
import type { Storage } from "./types";

export const STORAGE: Storage = r2.r2Configured ? "r2" : process.env.BLOB_READ_WRITE_TOKEN ? "blob" : "local";

/** Where files may still be waiting to move into R2 from. Local only stands in for Blob in tests. */
const OLD: "blob" | "local" | null =
  STORAGE !== "r2"
    ? null
    : process.env.BLOB_READ_WRITE_TOKEN
      ? "blob"
      : process.env.R2_MOVE_FROM_LOCAL === "1"
        ? "local"
        : null;

type Listed = { path: string; updatedAt: number; size: number };
type Opened = { stream: ReadableStream<Uint8Array>; size: number; type: string };

const LOCAL_ROOT = path.join(process.cwd(), ".footage-dev");
const local = (p: string) => {
  const full = path.join(LOCAL_ROOT, p);
  if (!full.startsWith(LOCAL_ROOT + path.sep)) throw new Error("Bad path");
  return full;
};

export async function readJSON<T>(p: string): Promise<T | null> {
  if (STORAGE === "local") return localReadJSON<T>(p);
  if (STORAGE === "blob") return blobReadJSON<T>(p);
  let res = await r2.getObject(p);
  if (!res && (await copyInOne(p))) res = await r2.getObject(p);
  return res ? ((await res.json()) as T) : null;
}

async function localReadJSON<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(local(p), "utf8")) as T;
  } catch {
    return null;
  }
}

async function blobReadJSON<T>(p: string): Promise<T | null> {
  // Records change; read past the CDN cache so an edit shows up at once.
  const res = await get(p, { access: "private", useCache: false });
  if (!res || res.statusCode !== 200) return null;
  return (await new Response(res.stream).json()) as T;
}

export async function writeJSON(p: string, data: unknown) {
  const body = JSON.stringify(data);
  if (STORAGE === "r2") {
    await r2.putObject(p, body, { contentType: "application/json" });
    return;
  }
  if (STORAGE === "local") {
    await fs.mkdir(path.dirname(local(p)), { recursive: true });
    // Write then rename: two saves of one record at once (an upload finishing
    // while its labels land) otherwise interleave into broken JSON on disk.
    const tmp = `${local(p)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, body);
    await fs.rename(tmp, local(p));
    return;
  }
  await put(p, body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

/** Saves a small file (a screenshot) privately. */
export async function writeBytes(p: string, bytes: Uint8Array, contentType: string) {
  if (STORAGE === "r2") {
    await r2.putObject(p, bytes, { contentType });
    return;
  }
  if (STORAGE === "local") {
    await fs.mkdir(path.dirname(local(p)), { recursive: true });
    await fs.writeFile(local(p), bytes);
    return;
  }
  await put(p, Buffer.from(bytes), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType });
}

/** Someone else wrote the file between our read and our write. */
export class WriteConflict extends Error {}

const hash = (body: string) => `"${createHash("sha1").update(body).digest("hex")}"`;

/**
 * Reads a JSON file with its version tag. Passing the tag already held skips
 * the download when nothing changed (`unchanged`), which keeps polling cheap.
 */
export async function readTagged<T>(
  p: string,
  since?: string,
): Promise<{ data: T | null; etag: string | null; unchanged?: true }> {
  if (STORAGE === "r2") {
    const headers: Record<string, string> = since ? { "If-None-Match": since } : {};
    let res = await r2.getObject(p, headers);
    // The hub's own file moves across the first time it's read, so its
    // version tags (which writeTagged checks) are R2's from then on.
    if (!res && (await copyInOne(p))) res = await r2.getObject(p, headers);
    if (!res) return { data: null, etag: null };
    // Strong tags only: a weak one (W/"...") never satisfies the If-Match in writeTagged.
    const etag = res.headers.get("etag")?.replace(/^W\//, "") ?? null;
    if (res.status === 304) return { data: null, etag: etag ?? since ?? null, unchanged: true };
    return { data: (await res.json()) as T, etag };
  }
  if (STORAGE === "local") {
    let body: string;
    try {
      body = await fs.readFile(local(p), "utf8");
    } catch {
      return { data: null, etag: null };
    }
    const etag = hash(body);
    return etag === since ? { data: null, etag, unchanged: true } : { data: JSON.parse(body) as T, etag };
  }
  const res = await get(p, { access: "private", useCache: false, ...(since ? { ifNoneMatch: since } : {}) }).catch(
    (e: Error) => (e.name === "BlobNotFoundError" ? null : Promise.reject(e)),
  );
  if (!res) return { data: null, etag: null };
  if (res.statusCode === 304) return { data: null, etag: res.blob.etag, unchanged: true };
  return { data: (await new Response(res.stream).json()) as T, etag: res.blob.etag };
}

/**
 * Writes a JSON file only if it is still at version `etag` (or, with null,
 * only if it doesn't exist yet), so two saves can't silently overwrite each
 * other. Throws WriteConflict when it lost the race; read again and retry.
 */
export async function writeTagged(p: string, data: unknown, etag: string | null): Promise<string> {
  const body = JSON.stringify(data);
  if (STORAGE === "r2") {
    try {
      return await r2.putObject(p, body, {
        contentType: "application/json",
        ...(etag ? { ifMatch: etag } : { ifNoneMatch: "*" as const }),
      });
    } catch (e) {
      if (e instanceof r2.R2Precondition) throw new WriteConflict();
      throw e;
    }
  }
  if (STORAGE === "local") {
    // One process in development, so a queue makes check-then-write atomic.
    const run = localWrites.then(async () => {
      const current = await fs.readFile(local(p), "utf8").then(hash, () => null);
      if (current !== etag) throw new WriteConflict();
      await fs.mkdir(path.dirname(local(p)), { recursive: true });
      await fs.writeFile(local(p), body);
      return hash(body);
    });
    localWrites = run.catch(() => {});
    return run;
  }
  try {
    const res = await put(p, body, {
      access: "private",
      addRandomSuffix: false,
      contentType: "application/json",
      cacheControlMaxAge: 60,
      ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
    });
    return res.etag;
  } catch (e) {
    if (e instanceof BlobPreconditionFailedError) throw new WriteConflict();
    // Creating a file that appeared meanwhile fails with a generic error;
    // the caller re-reads and finds it there.
    if (!etag) throw new WriteConflict((e as Error).message);
    throw e;
  }
}
let localWrites: Promise<unknown> = Promise.resolve();

/** Everything under a prefix, with when each was last written. */
export async function listPrefix(prefix: string): Promise<Listed[]> {
  if (STORAGE === "local") return localList(prefix);
  if (STORAGE === "blob") return blobList(prefix);
  const found = await r2.listObjects(prefix);
  if (!(await oldStillHolds())) return found;
  // Until the move is done, what's only in Blob counts too (R2's copy wins).
  const seen = new Set(found.map((x) => x.path));
  for (const o of await oldListCached(prefix)) if (!seen.has(o.path)) found.push(o);
  return found;
}

async function localList(prefix: string): Promise<Listed[]> {
  const dir = local(prefix.replace(/\/$/, ""));
  try {
    // Half-written files (see writeJSON) aren't records yet.
    const names = (await fs.readdir(dir)).filter((n) => !n.endsWith(".tmp"));
    const found = await Promise.all(
      names.map(async (n) => {
        const st = await fs.stat(path.join(dir, n)).catch(() => null);
        return st && { path: `${prefix.replace(/\/$/, "")}/${n}`, updatedAt: st.mtimeMs, size: st.size };
      }),
    );
    return found.filter((x) => x !== null);
  } catch {
    return [];
  }
}

/** Everything under a local folder, however deep (moving in: the local stand-in for a Blob listing). */
async function localListDeep(prefix: string): Promise<Listed[]> {
  const out: Listed[] = [];
  const walk = async (rel: string) => {
    const entries = await fs.readdir(rel ? local(rel) : LOCAL_ROOT, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.name.startsWith(".") || e.name.endsWith(".tmp")) continue;
      if (e.isDirectory()) await walk(p);
      else if (p.startsWith(prefix)) {
        const st = await fs.stat(local(p));
        out.push({ path: p, updatedAt: st.mtimeMs, size: st.size });
      }
    }
  };
  await walk("");
  return out;
}

async function blobList(prefix: string): Promise<Listed[]> {
  const out: Listed[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    for (const b of page.blobs) out.push({ path: b.pathname, updatedAt: new Date(b.uploadedAt).getTime(), size: b.size });
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function remove(paths: string[]) {
  if (!paths.length) return;
  if (STORAGE === "local") return localRemove(paths);
  if (STORAGE === "blob") {
    // Blob deletes by URL or pathname; one call takes many.
    await del(paths);
    return;
  }
  for (let i = 0; i < paths.length; i += 10) await Promise.all(paths.slice(i, i + 10).map((p) => r2.deleteObject(p)));
  // Gone from the old store too, or the move would bring it back.
  if (await oldStillHolds()) {
    oldLists.clear();
    await (OLD === "blob" ? del(paths) : localRemove(paths));
  }
}

async function localRemove(paths: string[]) {
  await Promise.all(paths.map((p) => fs.rm(local(p), { force: true })));
}

/** Saves a request body as a file (local storage only; production uploads go straight to storage). */
export async function writeStream(p: string, body: ReadableStream<Uint8Array>) {
  const full = local(p);
  await fs.mkdir(path.dirname(full), { recursive: true });
  const handle = await fs.open(full, "w");
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) await handle.write(chunk);
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------- serving files

// A player asks for "bytes=N-" (everything from N). Answering in pieces keeps
// each function call short, well inside its time limit, however long the
// video; players and downloads ask again for the next piece by themselves.
const PIECE = 8 * 1024 * 1024;

function clampOpenRange(range: string | null) {
  const m = range?.match(/^bytes=(\d+)-$/);
  return m ? `bytes=${m[1]}-${Number(m[1]) + PIECE - 1}` : range;
}

// A signed R2 link lasts this long. A player keeps using the link it was sent
// to, so it has to outlast a long pause; the redirect to it is only cached
// for a fraction of that, so a cached one never points at a dead link.
const LINK_FOR = 12 * 60 * 60;
const REDIRECT_CACHE = 30 * 60;

export interface ServeOptions {
  contentType?: string;
  /** Save it under this name instead of playing it. */
  download?: string;
  /** For clippers: a shorter link, so taking access away also ends what they had open soon after. */
  short?: boolean;
}

// A clipper's link: long enough to watch or download a long video, short
// enough that one whose access was taken away is cut off within the hour or two.
const CLIPPER_LINK_FOR = 2 * 60 * 60;
const CLIPPER_REDIRECT_CACHE = 60;

const disposition = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/**
 * Serves a stored file, honouring Range so a video can be scrubbed and the
 * browser-side processing can read just the parts it needs. On R2 it's a
 * redirect to a signed link, so the bytes come straight from Cloudflare.
 */
export async function serveFile(p: string, requested: string | null, opts: ServeOptions = {}) {
  if (STORAGE === "r2") {
    if ((await oldStillHolds()) && !(await r2.headObject(p))) {
      // Not moved across yet: from where it still is, as before.
      return OLD === "blob" ? blobServe(p, requested, opts) : localServe(p, requested, opts);
    }
    const url = await r2.presignGet(p, opts.short ? CLIPPER_LINK_FOR : LINK_FOR, opts);
    const keep = opts.short ? CLIPPER_REDIRECT_CACHE : REDIRECT_CACHE;
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": `private, max-age=${keep}`, "X-Content-Type-Options": "nosniff" },
    });
  }
  return STORAGE === "local" ? localServe(p, requested, opts) : blobServe(p, requested, opts);
}

const baseHeaders = (opts: ServeOptions): Record<string, string> => ({
  "Accept-Ranges": "bytes",
  "Cache-Control": "private, max-age=3600",
  "X-Content-Type-Options": "nosniff",
  ...(opts.download ? { "Content-Disposition": disposition(opts.download) } : {}),
});

async function localServe(p: string, requested: string | null, opts: ServeOptions) {
  const range = clampOpenRange(requested);
  const headers = baseHeaders(opts);
  let size: number;
  try {
    size = (await fs.stat(local(p))).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }
  headers["Content-Type"] = opts.contentType ?? guessType(p);
  const r = parseRange(range, size);
  if (r === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const [start, end] = r ?? [0, size - 1];
  const stream = Readable.toWeb(createReadStream(local(p), { start, end })) as ReadableStream<Uint8Array>;
  headers["Content-Length"] = String(end - start + 1);
  if (r) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(stream, { status: r ? 206 : 200, headers });
}

async function blobServe(p: string, requested: string | null, opts: ServeOptions) {
  const range = clampOpenRange(requested);
  const headers = baseHeaders(opts);
  const res = await get(p, { access: "private", ...(range ? { headers: { range } } : {}) });
  if (!res || res.statusCode !== 200) return new Response("Not found", { status: 404 });
  headers["Content-Type"] = opts.contentType ?? res.blob.contentType ?? guessType(p);
  const contentRange = res.headers.get("content-range");
  const length = res.headers.get("content-length");
  if (length) headers["Content-Length"] = length;
  if (contentRange) headers["Content-Range"] = contentRange;
  return new Response(res.stream, { status: contentRange ? 206 : 200, headers });
}

/** A video's storyboard; its link carries a version, so the browser may keep it for good. */
export async function serveStory(id: string) {
  try {
    const res = await serveFile(`footage/story/${id}.jpg`, null, { contentType: "image/jpeg" });
    // Only the image itself: a redirect points at a link that runs out.
    if (res.status === 200) res.headers.set("Cache-Control", "private, max-age=31536000, immutable");
    return res;
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

function parseRange(range: string | null, size: number): [number, number] | null | "invalid" {
  if (!range) return null;
  const m = range.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return "invalid";
  let start: number;
  let end: number;
  if (!m[1]) {
    // "bytes=-500": the last 500 bytes.
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return "invalid";
  return [start, end];
}

function guessType(p: string) {
  const ext = p.split(".").pop()?.toLowerCase();
  return (
    {
      mp4: "video/mp4",
      m4v: "video/mp4",
      mov: "video/quicktime",
      webm: "video/webm",
      json: "application/json",
      jpg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      otf: "font/otf",
      ttf: "font/ttf",
      woff: "font/woff",
      woff2: "font/woff2",
      mp3: "audio/mpeg",
      m4a: "audio/mp4",
      aac: "audio/aac",
      wav: "audio/wav",
      ogg: "audio/ogg",
      opus: "audio/ogg",
      flac: "audio/flac",
    }[ext ?? ""] ?? "application/octet-stream"
  );
}

// ---------------------------------------------------------------- moving in

// Written once everything from Blob is in R2; from then on Blob is never asked.
const MOVED = "_storage/moved-from-blob.json";
let movedKnown = false;
let movedCheckedAt = 0;

/** Whether some files may still be only in the old store (Blob) rather than R2. */
async function oldStillHolds(): Promise<boolean> {
  if (!OLD || movedKnown) return false;
  // Asked at most once a minute per server; a move finished elsewhere shows up within that.
  if (Date.now() - movedCheckedAt < 60_000) return true;
  movedCheckedAt = Date.now();
  if (await r2.headObject(MOVED)) movedKnown = true;
  return !movedKnown;
}

// The old store's listings, kept a minute so the catalog isn't a Blob
// operation every time it's opened during the move.
const oldLists = new Map<string, { at: number; items: Listed[] }>();
async function oldListCached(prefix: string) {
  const hit = oldLists.get(prefix);
  if (hit && Date.now() - hit.at < 60_000) return hit.items;
  const items = OLD === "blob" ? await blobList(prefix) : await localListDeep(prefix);
  oldLists.set(prefix, { at: Date.now(), items });
  return items;
}

async function oldOpen(p: string): Promise<Opened | null> {
  if (OLD === "local") {
    const st = await fs.stat(local(p)).catch(() => null);
    if (!st?.isFile()) return null;
    return { stream: Readable.toWeb(createReadStream(local(p))) as ReadableStream<Uint8Array>, size: st.size, type: guessType(p) };
  }
  const res = await get(p, { access: "private", useCache: false }).catch((e: Error) =>
    e.name === "BlobNotFoundError" ? null : Promise.reject(e),
  );
  if (!res || res.statusCode !== 200) return null;
  return { stream: res.stream, size: res.blob.size, type: res.blob.contentType ?? guessType(p) };
}

const SMALL = 64 * 1024 * 1024;
const MOVE_PIECE = 32 * 1024 * 1024;

/**
 * Copies one file from the old store into R2, unless R2 already has it (a
 * newer copy written since the switch is never overwritten). False when the
 * old store doesn't have it either.
 */
async function copyIn(p: string): Promise<boolean> {
  // Checked before opening the old copy, which then never has to be abandoned half-read.
  if (await r2.headObject(p)) return true;
  const src = await oldOpen(p);
  if (!src) return false;
  if (src.size <= SMALL) {
    let bytes = new Uint8Array(await new Response(src.stream).arrayBuffer());
    // A record's copy is newer in R2 than its own updatedAt says, and browsers
    // refetch any record whose stored time is ahead of theirs (api/library), so
    // without this every look at the library would fetch every record again.
    if (/^footage\/meta\/[^/]+\.json$/.test(p)) {
      const rec = JSON.parse(new TextDecoder().decode(bytes)) as { updatedAt?: number };
      bytes = new TextEncoder().encode(JSON.stringify({ ...rec, updatedAt: Date.now() }));
    }
    try {
      await r2.putObject(p, bytes, { contentType: src.type, ifNoneMatch: "*" });
    } catch (e) {
      if (!(e instanceof r2.R2Precondition)) throw e;
    }
    return true;
  }
  // A big video: in pieces read off the one download, never all in memory.
  const id = await r2.startMultipart(p, src.type);
  try {
    const parts: { partNumber: number; etag: string }[] = [];
    let buf = new Uint8Array(MOVE_PIECE);
    let fill = 0;
    const flush = async () => {
      parts.push(await r2.uploadPart(p, id, parts.length + 1, buf.slice(0, fill)));
      fill = 0;
    };
    for await (const chunk of src.stream as unknown as AsyncIterable<Uint8Array>) {
      let at = 0;
      while (at < chunk.length) {
        const n = Math.min(chunk.length - at, MOVE_PIECE - fill);
        buf.set(chunk.subarray(at, at + n), fill);
        fill += n;
        at += n;
        if (fill === MOVE_PIECE) await flush();
      }
    }
    if (fill || !parts.length) await flush();
    buf = new Uint8Array(0);
    await r2.completeMultipart(p, id, parts);
    return true;
  } catch (e) {
    await r2.abortMultipart(p, id).catch(() => {});
    throw e;
  }
}

/** Reading something R2 doesn't have yet: copy it across if the old store has it. */
async function copyInOne(p: string) {
  if (!(await oldStillHolds())) return false;
  return copyIn(p).catch((e) => {
    console.error(`[move] couldn't copy ${p}: ${(e as Error).message}`);
    return false;
  });
}

let moving: Promise<void> | null = null;

/**
 * Copies whatever is still only in the old store into R2, for up to
 * `budgetMs`, then writes the marker if nothing is left. Runs after hub and
 * library requests until it's done (see their routes); one run at a time per
 * server, and two servers at once only copy the same file twice.
 */
export function moveIn(budgetMs = 150_000): Promise<void> {
  if (!OLD || movedKnown) return Promise.resolve();
  return (moving ??= runMove(budgetMs).finally(() => (moving = null)));
}

async function runMove(budgetMs: number) {
  if (!(await oldStillHolds())) return;
  const deadline = Date.now() + budgetMs;
  const old = OLD === "blob" ? await blobList("") : await localListDeep("");
  const have = new Set((await r2.listObjects("")).map((o) => o.path));
  // The hub first (everything reads it), then records, then files, small to big.
  const rank = (p: string) => (p.startsWith("hub/") ? 0 : p.endsWith(".json") ? 1 : 2);
  const todo = old.filter((o) => !have.has(o.path)).sort((a, b) => rank(a.path) - rank(b.path) || a.size - b.size);
  let copied = 0;
  let failed = 0;
  for (const o of todo) {
    if (Date.now() > deadline) break;
    try {
      await copyIn(o.path);
      copied++;
      console.log(`[move] ${o.path} (${o.size} bytes)`);
    } catch (e) {
      failed++;
      console.error(`[move] couldn't copy ${o.path}: ${(e as Error).message}`);
    }
  }
  const left = todo.length - copied;
  console.log(`[move] ${copied} copied this run, ${left} left (${failed} failed), ${old.length} in the old store`);
  if (left) return;
  try {
    await r2.putObject(MOVED, JSON.stringify({ at: Date.now(), from: OLD, files: old.length }), {
      contentType: "application/json",
      ifNoneMatch: "*",
    });
  } catch (e) {
    if (!(e instanceof r2.R2Precondition)) throw e;
  }
  movedKnown = true;
  oldLists.clear();
  console.log("[move] everything is in R2");
}

// ---------------------------------------------------------------- local pieces
// Development's stand-in for a multipart upload: pieces are kept on disk
// under an upload id and joined in order at the end, so resuming an upload
// can be tried without real storage.

const PARTS = ".parts";
const validUpload = (id: string) => /^[a-z0-9]{8,40}$/.test(id);

export async function localPartsStart() {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  await fs.mkdir(local(`${PARTS}/${id}`), { recursive: true });
  return id;
}

/** Saves piece `n`; false if the upload id isn't known (never started, or already joined). */
export async function localPartWrite(id: string, n: number, body: ReadableStream<Uint8Array>) {
  if (!validUpload(id) || !Number.isInteger(n) || n < 1 || n > 10_000) return false;
  const dir = local(`${PARTS}/${id}`);
  if (!(await fs.stat(dir).catch(() => null))) return false;
  await writeStream(`${PARTS}/${id}/${n}.tmp`, body);
  await fs.rename(local(`${PARTS}/${id}/${n}.tmp`), local(`${PARTS}/${id}/${n}`));
  return true;
}

/** Joins the pieces into `dest`; false if any is missing. */
export async function localPartsComplete(id: string, numbers: number[], dest: string) {
  if (!validUpload(id) || !numbers.length) return false;
  const sorted = [...numbers].sort((a, b) => a - b);
  for (const n of sorted) if (!(await fs.stat(local(`${PARTS}/${id}/${n}`)).catch(() => null))) return false;
  await fs.mkdir(path.dirname(local(dest)), { recursive: true });
  const out = await fs.open(local(dest), "w");
  try {
    for (const n of sorted) await out.write(await fs.readFile(local(`${PARTS}/${id}/${n}`)));
  } finally {
    await out.close();
  }
  await fs.rm(local(`${PARTS}/${id}`), { recursive: true, force: true });
  return true;
}
