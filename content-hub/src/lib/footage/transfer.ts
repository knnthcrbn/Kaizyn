"use client";

import type { Pending, SentPart } from "./pending";

// Uploads a video in pieces that are remembered as they land, so a refresh, a
// dropped connection or a sleeping laptop costs at most the pieces in flight,
// never the whole file. In production the pieces go straight from the browser
// to Blob as a multipart upload (the hub's functions only sign it); locally
// they go to the dev route, which keeps them the same way.

/** The file on disk can't be read any more (moved, renamed, unplugged). */
export class FileGone extends Error {
  name = "FileGone";
}

/** The multipart upload was forgotten by storage; start this file again. */
class StartOver extends Error {}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const abortError = () => new DOMException("Stopped", "AbortError");
const isAbort = (e: unknown) => (e as Error)?.name === "AbortError" || /request was aborted/i.test((e as Error)?.message ?? "");

interface Backend {
  partSize: number;
  start(p: Pending, signal: AbortSignal): Promise<{ uploadId: string; key: string }>;
  part(p: Pending, n: number, body: ArrayBuffer, signal: AbortSignal, onProgress: (loaded: number) => void): Promise<SentPart>;
  complete(p: Pending, parts: SentPart[], signal: AbortSignal): Promise<void>;
}

// ---------------------------------------------------------------- Blob

// A signed token lasts an hour; a big file outlives that, so it's renewed as it goes.
const tokens = new Map<string, { value: string; at: number }>();
const TOKEN_FOR = 40 * 60 * 1000;

async function tokenFor(path: string, signal: AbortSignal) {
  const hit = tokens.get(path);
  if (hit && Date.now() - hit.at < TOKEN_FOR) return hit.value;
  const res = await fetch("/api/library/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "blob.generate-client-token", payload: { pathname: path, clientPayload: null, multipart: true } }),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as { clientToken?: string; error?: string };
  if (!res.ok || !data.clientToken) throw new HttpError(res.status, data.error ?? `Couldn't start the upload (${res.status}).`);
  tokens.set(path, { value: data.clientToken, at: Date.now() });
  return data.clientToken;
}

const blob: Backend = {
  // 16 MB: few enough requests for a 10 GB file (640), small enough that a
  // dropped connection only costs seconds.
  partSize: 16 * 1024 * 1024,
  async start(p, signal) {
    const { createMultipartUpload } = await import("@vercel/blob/client");
    return createMultipartUpload(p.path, { access: "private", token: await tokenFor(p.path, signal), contentType: p.type, abortSignal: signal });
  },
  async part(p, n, body, signal, onProgress) {
    const { uploadPart } = await import("@vercel/blob/client");
    const part = await uploadPart(p.path, body, {
      access: "private",
      token: await tokenFor(p.path, signal),
      uploadId: p.mpu!.uploadId,
      key: p.mpu!.key,
      partNumber: n,
      contentType: p.type,
      abortSignal: signal,
      onUploadProgress: ({ loaded }) => onProgress(loaded),
    });
    return { partNumber: part.partNumber, etag: part.etag };
  },
  async complete(p, parts, signal) {
    const { completeMultipartUpload } = await import("@vercel/blob/client");
    await completeMultipartUpload(p.path, parts, {
      access: "private",
      token: await tokenFor(p.path, signal),
      uploadId: p.mpu!.uploadId,
      key: p.mpu!.key,
      contentType: p.type,
      abortSignal: signal,
    });
  },
};

// ---------------------------------------------------------------- local

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new HttpError(res.status, data.error ?? `Upload failed (${res.status}).`);
  return data;
}
const devUrl = (p: Pending, extra: string) => `/api/library/dev-upload?path=${encodeURIComponent(p.path)}&${extra}`;

const local: Backend = {
  // Small, so development exercises many pieces (and resuming them) with short clips.
  partSize: 1024 * 1024,
  start: (p, signal) => call(devUrl(p, "start=1"), { method: "POST", signal }),
  async part(p, n, body, signal, onProgress) {
    const out = await call<SentPart>(devUrl(p, `upload=${p.mpu!.uploadId}&part=${n}`), { method: "PUT", body, signal });
    onProgress(body.byteLength);
    return out;
  },
  async complete(p, parts, signal) {
    await call(devUrl(p, `upload=${p.mpu!.uploadId}&complete=1`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parts }),
      signal,
    });
  },
};

// ---------------------------------------------------------------- waiting it out

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const done = () => {
      clearTimeout(t);
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", stop);
      resolve();
    };
    const stop = () => {
      clearTimeout(t);
      window.removeEventListener("online", done);
      reject(abortError());
    };
    const t = setTimeout(done, ms);
    // Back online: try again now rather than at the end of the wait.
    window.addEventListener("online", done);
    signal.addEventListener("abort", stop, { once: true });
  });

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export type Wait = "internet" | "retrying" | null;

/**
 * Runs one step until it works. No connection: waits for it, however long.
 * Errors that won't fix themselves (wrong type, too big) stop at once;
 * anything else is tried 8 times over about 4 minutes before it counts as failed.
 */
async function persist<T>(run: () => Promise<T>, path: string, signal: AbortSignal, onWait: (w: Wait) => void): Promise<T> {
  let tries = 0;
  for (;;) {
    if (signal.aborted) throw abortError();
    try {
      const out = await run();
      onWait(null);
      return out;
    } catch (e) {
      if (signal.aborted || isAbort(e)) throw abortError();
      if (e instanceof FileGone) throw e;
      const msg = (e as Error).message ?? "";
      if (/content type mismatch|file is too large|pathname mismatch|store does not exist|store has been suspended/i.test(msg)) throw e;
      if (e instanceof HttpError && e.status >= 400 && e.status < 500 && ![401, 403, 404, 408, 409, 429].includes(e.status)) throw e;
      if (/requested blob does not exist/i.test(msg) || (e instanceof HttpError && e.status === 404)) throw new StartOver(msg);
      // A fresh token for the next try, in case this one ran out.
      tokens.delete(path);
      if (offline()) {
        onWait("internet");
        await sleep(30_000, signal);
        continue;
      }
      if (++tries >= 8) throw e;
      onWait("retrying");
      await sleep(Math.min(60_000, 1000 * 2 ** tries), signal);
    }
  }
}

// ---------------------------------------------------------------- one request at a time

/**
 * Runs one request so it can't hang: when the connection drops the browser
 * can leave a request waiting for minutes, so it's cut as soon as the
 * computer goes offline, or when it stops moving (90 s without progress, or
 * 10 minutes in all where the request can't report progress), and counts
 * as a connection problem, to be tried again.
 */
async function guarded<T>(outer: AbortSignal, run: (signal: AbortSignal, alive: () => void) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let why = "";
  const cut = (w: string) => {
    why = w;
    ac.abort();
  };
  const onOuter = () => cut("stopped");
  const onOffline = () => cut("Connection lost.");
  outer.addEventListener("abort", onOuter, { once: true });
  window.addEventListener("offline", onOffline);
  let timer = setTimeout(() => cut("The connection stalled."), 10 * 60_000);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => cut("The connection stalled."), 90_000);
  };
  try {
    return await run(ac.signal, alive);
  } catch (e) {
    if (outer.aborted) throw abortError();
    if (why) throw new Error(why);
    throw e;
  } finally {
    clearTimeout(timer);
    outer.removeEventListener("abort", onOuter);
    window.removeEventListener("offline", onOffline);
  }
}

// ---------------------------------------------------------------- the upload

/** Reads one piece of the file, telling a missing file apart from a network problem. */
async function readPiece(file: File, start: number, end: number) {
  try {
    return await file.slice(start, end).arrayBuffer();
  } catch (e) {
    throw new FileGone((e as Error).message || "Can't read the file.");
  }
}

export interface UploadHooks {
  storage: "blob" | "local";
  signal: AbortSignal;
  onProgress: (pct: number) => void;
  onWait: (w: Wait) => void;
  /** Called whenever there's progress worth keeping (a piece landed). */
  save: (p: Pending) => void;
  /**
   * How many pieces of this file may be in flight right now (default 3). Asked
   * before every piece, so a file uploading alone can use the connections a
   * second file would have had.
   */
  streams?: () => number;
  /** Bytes as they leave, for the page's speed and time-left. */
  onBytes?: (n: number) => void;
}

const AT_ONCE = 3;
/** The most pieces one file ever sends at once. */
const MOST_AT_ONCE = 6;

/**
 * Uploads `file` for the pending entry `p`, carrying on from the pieces it
 * already sent. Mutates `p.mpu` as pieces land and hands it to `save`.
 */
export async function uploadResumable(p: Pending, file: File, h: UploadHooks): Promise<void> {
  const be = h.storage === "blob" ? blob : local;
  for (let attempt = 0; ; attempt++) {
    try {
      await upload(p, file, be, h);
      return;
    } catch (e) {
      // Storage forgot the half-done upload (or never had it): once from scratch.
      if (e instanceof StartOver && attempt === 0) {
        p.mpu = undefined;
        h.save(p);
        continue;
      }
      throw e instanceof StartOver ? new Error(`Upload failed: ${e.message}`) : e;
    }
  }
}

async function upload(p: Pending, file: File, be: Backend, h: UploadHooks) {
  const { signal } = h;
  if (!p.mpu || p.mpu.partSize !== be.partSize) {
    const started = await persist(() => guarded(signal, (s) => be.start(p, s)), p.path, signal, h.onWait);
    p.mpu = { ...started, partSize: be.partSize, parts: [] };
    h.save(p);
  }
  const mpu = p.mpu;
  const size = file.size;
  const count = Math.max(1, Math.ceil(size / mpu.partSize));
  const bytesOf = (n: number) => Math.min(size, n * mpu.partSize) - (n - 1) * mpu.partSize;
  const sent = new Set(mpu.parts.map((x) => x.partNumber));
  const todo = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !sent.has(n));
  let done = mpu.parts.reduce((a, x) => a + (x.partNumber <= count ? bytesOf(x.partNumber) : 0), 0);
  const inFlight = new Map<number, number>();
  const allowed = () => Math.max(1, Math.min(MOST_AT_ONCE, h.streams?.() ?? AT_ONCE));
  let busy = 0;
  const report = () => {
    let moving = 0;
    for (const v of inFlight.values()) moving += v;
    h.onProgress(size ? Math.min(99.9, ((done + moving) / size) * 100) : 0);
  };
  report();

  let next = 0;
  // A failed worker stops the others at their next piece.
  let halted = false;
  const worker = async () => {
    while (next < todo.length && !halted) {
      if (signal.aborted) throw abortError();
      // More workers than pieces allowed right now: the extra ones wait their turn.
      if (busy >= allowed()) {
        await sleep(400, signal);
        continue;
      }
      busy++;
      try {
        const n = todo[next++];
        const start = (n - 1) * mpu.partSize;
        const body = await readPiece(file, start, Math.min(size, start + mpu.partSize));
        // The most of this piece ever sent: a piece sent again after a failure isn't counted as speed twice.
        let counted = 0;
        const part = await persist(
          () => {
            inFlight.set(n, 0);
            return guarded(signal, (s, alive) =>
              be.part(p, n, body, s, (loaded) => {
                alive();
                const now = Math.min(loaded, body.byteLength);
                if (now > counted) {
                  h.onBytes?.(now - counted);
                  counted = now;
                }
                inFlight.set(n, now);
                report();
              }),
            );
          },
          p.path,
          signal,
          h.onWait,
        ).finally(() => inFlight.delete(n));
        mpu.parts.push(part);
        done += body.byteLength;
        report();
        h.save(p);
      } finally {
        busy--;
      }
    }
  };
  const runners = Array.from({ length: Math.min(MOST_AT_ONCE, todo.length) }, () =>
    worker().catch((e) => {
      halted = true;
      throw e;
    }),
  );
  const results = await Promise.allSettled(runners);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason;

  const parts = [...mpu.parts].sort((a, b) => a.partNumber - b.partNumber);
  await persist(() => guarded(signal, (s) => be.complete(p, parts, s)), p.path, signal, h.onWait);
  h.onProgress(100);
}

/** Any other step of an upload (saving its record), tried the same patient way. */
export const keepTrying = <T>(run: () => Promise<T>, signal: AbortSignal, onWait: (w: Wait) => void) => persist(run, "", signal, onWait);
