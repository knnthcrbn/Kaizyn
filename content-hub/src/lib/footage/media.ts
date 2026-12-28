"use client";

// Reading video in the browser with Mediabunny (WebCodecs): the file's facts,
// frames to describe, and audio for the transcript. Works on a local File while
// it uploads, or on the stored copy through /api/library/file (Range requests),
// so any teammate can process or re-process a video without downloading it.

import type { Storyboard } from "./types";

export type MediaSource = File | string;

async function open(src: MediaSource) {
  const mb = await import("mediabunny");
  const source = typeof src === "string" ? new mb.UrlSource(src) : new mb.BlobSource(src);
  return { mb, input: new mb.Input({ source, formats: mb.ALL_FORMATS }) };
}

export interface Probe {
  duration: number;
  width?: number;
  height?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  recordedAt?: number;
  location?: { lat: number; lon: number };
}

/** ISO 6709, the way phones write GPS into video: "+26.1224-080.1373+003.000/". */
export function parseISO6709(s: string) {
  const m = s.match(/([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)/);
  if (!m) return undefined;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  if (lat === 0 && lon === 0) return undefined;
  return { lat, lon };
}

/** 3GPP "loci" (ffmpeg and some Android phones): longitude then latitude as 16.16 fixed point. */
export function parseLoci(b: Uint8Array) {
  // version/flags (4) + language (2), then a null-terminated name, then a role byte.
  let o = 6;
  while (o < b.length && b[o] !== 0) o++;
  o += 2;
  if (o + 8 > b.length) return undefined;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const lon = dv.getInt32(o) / 65536;
  const lat = dv.getInt32(o + 4) / 65536;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return undefined;
  return { lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) };
}

/**
 * When an MP4/MOV was made, from its "mvhd" header (seconds since 1904, UTC).
 * Phones that write no creation-date tag still fill this in.
 */
export async function headerCreationTime(file: Blob) {
  const MB4 = 4 * 1024 * 1024;
  const chunks = [file.slice(0, MB4)];
  if (file.size > MB4) chunks.push(file.slice(Math.max(MB4, file.size - MB4)));
  for (const c of chunks) {
    const b = new Uint8Array(await c.arrayBuffer());
    for (let i = 0; i + 16 < b.length; i++) {
      if (b[i] !== 0x6d || b[i + 1] !== 0x76 || b[i + 2] !== 0x68 || b[i + 3] !== 0x64) continue; // "mvhd"
      const dv = new DataView(b.buffer, b.byteOffset + i + 4);
      const version = dv.getUint8(0);
      const secs = version === 1 ? Number(dv.getBigUint64(4)) : dv.getUint32(4);
      const ms = (secs - 2082844800) * 1000;
      // Before 2005 means unset (or a camera with no clock).
      return ms > Date.UTC(2005, 0, 1) && ms < Date.now() + 86_400_000 ? ms : undefined;
    }
  }
  return undefined;
}

const asText = (v: unknown) =>
  typeof v === "string" ? v : v instanceof Uint8Array ? new TextDecoder("latin1").decode(v) : "";

/** Filming date and GPS from the file's own tags (iPhone and most Android phones write both). */
export function readTags(tags: { date?: Date; raw?: Record<string, unknown> }) {
  let recordedAt = tags.date && !isNaN(tags.date.getTime()) ? tags.date.getTime() : undefined;
  let location: Probe["location"];
  for (const [key, value] of Object.entries(tags.raw ?? {})) {
    const k = key.toLowerCase();
    const text = asText(value);
    if (!location && (k.includes("location") || k.endsWith("xyz"))) location = parseISO6709(text);
    if (!location && k === "loci" && value instanceof Uint8Array) location = parseLoci(value);
    if (!recordedAt && k.includes("creationdate")) {
      const t = Date.parse(text.replace(/\0/g, "").trim());
      if (!isNaN(t)) recordedAt = t;
    }
  }
  return { recordedAt, location };
}

export async function probe(src: MediaSource): Promise<Probe> {
  const { input } = await open(src);
  try {
    const [duration, video, audio, tags] = await Promise.all([
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
      input.getMetadataTags().catch(() => ({})),
    ]);
    const [width, height] = video ? await Promise.all([video.getDisplayWidth(), video.getDisplayHeight()]) : [];
    const found = readTags(tags);
    if (!found.recordedAt && typeof src !== "string") found.recordedAt = await headerCreationTime(src).catch(() => undefined);
    return { duration, width, height, hasVideo: !!video, hasAudio: !!audio, ...found };
  } finally {
    input.dispose();
  }
}

/** Seconds between sampled frames: dense for short clips, sparser for long recordings. */
export function frameInterval(duration: number) {
  if (duration <= 60) return 1;
  if (duration <= 600) return 2;
  if (duration <= 1800) return 3;
  return 5;
}

export interface Frame {
  t: number;
  /** ~512px JPEG, base64 without the data: prefix, for Claude. */
  jpeg: string;
  /** ~192px JPEG data URL, for thumbnails. */
  thumb: string;
}

async function canvasToBlob(c: HTMLCanvasElement | OffscreenCanvas, quality: number) {
  if ("convertToBlob" in c) return c.convertToBlob({ type: "image/jpeg", quality });
  return new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), "image/jpeg", quality));
}

const blobToBase64 = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] ?? "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });

function scaled(w: number, h: number, longSide: number) {
  const s = Math.min(1, longSide / Math.max(w, h));
  return { width: Math.max(2, Math.round((w * s) / 2) * 2), height: Math.max(2, Math.round((h * s) / 2) * 2) };
}

/**
 * Moves each sample time onto a key frame when one is close by (within
 * `within` seconds). A frame between key frames can only be decoded by
 * decoding every frame since the last key frame first: on camera files (4K,
 * a key frame every half second or so) that is most of the video, read and
 * decoded just to keep one frame in sixty. A key frame decodes by itself, so
 * sampling them is many times faster and reads a fraction of the file, which
 * matters most while the same disk is feeding an upload. Files with sparse key
 * frames (screen recordings) keep their exact times, so nothing is skipped.
 */
async function snapToKeys(
  mb: typeof import("mediabunny"),
  track: import("mediabunny").InputVideoTrack,
  times: number[],
  within: number,
) {
  try {
    const packets = new mb.EncodedPacketSink(track);
    const out: number[] = [];
    for (const t of times) {
      const key = await packets.getKeyPacket(t, { metadataOnly: true });
      const at = key && t - key.timestamp <= within ? Math.max(0, Number(key.timestamp.toFixed(3))) : t;
      // Two samples landing on one key frame are one frame.
      if (!out.length || at > out[out.length - 1]) out.push(at);
    }
    return out.length ? out : times;
  } catch {
    return times;
  }
}

/**
 * Walks the video at `every` seconds, calling onBatch with groups of frames.
 * Awaits each batch, so describing a batch overlaps nothing and memory stays flat.
 */
export async function sampleFrames(
  src: MediaSource,
  opts: { duration: number; every: number; batch: number; signal?: AbortSignal },
  onBatch: (frames: Frame[], done: number, total: number) => Promise<void>,
): Promise<StoryResult | null> {
  const { mb, input } = await open(src);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    if (!(await track.canDecode())) throw new Error("This browser can't decode this video's format.");
    const [dw, dh] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    const size = scaled(dw, dh, 512);
    const thumbSize = scaled(dw, dh, 192);
    const sink = new mb.CanvasSink(track, { ...size, fit: "contain", poolSize: 2 });
    const wanted: number[] = [];
    // Start just past zero: a first frame is often black.
    for (let t = Math.min(0.5, opts.duration / 2); t < opts.duration; t += opts.every) wanted.push(Number(t.toFixed(2)));
    const times = await snapToKeys(mb, track, wanted, opts.every / 2);

    const small = document.createElement("canvas");
    small.width = thumbSize.width;
    small.height = thumbSize.height;
    const sctx = small.getContext("2d")!;

    // The hover-scrub grid is drawn from the same decoded frames, so it costs
    // no extra reading of the file.
    const picks = spread(times.length);
    const slot = new Map(picks.map((k, i) => [k, i]));
    const sprite = picks.length >= 2 ? new Sprite(dw, dh, picks.map((k) => times[k])) : null;

    let pending: Frame[] = [];
    let done = 0;
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
      const k = done;
      const t = times[done++];
      if (!wrapped) continue;
      if (sprite && slot.has(k)) sprite.draw(slot.get(k)!, wrapped.canvas as CanvasImageSource);
      sctx.drawImage(wrapped.canvas as CanvasImageSource, 0, 0, small.width, small.height);
      pending.push({
        t,
        jpeg: await blobToBase64(await canvasToBlob(wrapped.canvas, 0.72)),
        thumb: small.toDataURL("image/jpeg", 0.6),
      });
      if (pending.length >= opts.batch) {
        await onBatch(pending, done, times.length);
        pending = [];
      }
    }
    if (pending.length) await onBatch(pending, done, times.length);
    return sprite ? await sprite.finish() : null;
  } finally {
    input.dispose();
  }
}

/**
 * A first look at a video the moment it's dropped: how long it is, its size
 * on screen and one still for its card, so a grid of new uploads shows what
 * each video is instead of a black tile. Reads the file's header and a single
 * key frame, so it takes a moment even for a 40 GB file.
 */
export async function quickLook(src: MediaSource, signal?: AbortSignal): Promise<{ duration: number; width?: number; height?: number; poster?: string }> {
  const { mb, input } = await open(src);
  try {
    const [duration, track] = await Promise.all([input.computeDuration(), input.getPrimaryVideoTrack()]);
    if (!track || !(await track.canDecode())) return { duration };
    const [dw, dh] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    // A tenth of the way in, like the poster processing picks; on its key frame.
    const want = Math.min(Math.max(0.5, duration * 0.1), Math.max(0, duration - 0.1));
    const [at] = await snapToKeys(mb, track, [want], Infinity);
    const sink = new mb.CanvasSink(track, { ...scaled(dw, dh, 192), fit: "contain", poolSize: 1 });
    const wrapped = await sink.getCanvas(at);
    if (!wrapped) return { duration, width: dw, height: dh };
    const c = wrapped.canvas;
    const poster =
      "toDataURL" in c
        ? c.toDataURL("image/jpeg", 0.6)
        : await new Promise<string>((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(String(r.result));
            r.onerror = () => rej(r.error);
            void canvasToBlob(c, 0.6).then((b) => r.readAsDataURL(b), rej);
          });
    return { duration, width: dw, height: dh, poster };
  } finally {
    input.dispose();
  }
}

/**
 * One frame of a video, `at` (0 to 1) of the way in, up to `longSide` px, for
 * the LUT preview. On the nearest key frame within two seconds, so a moment in
 * a 4K camera file doesn't mean decoding everything before it. Copied onto a
 * canvas of its own, since the sink's canvas goes back to its pool.
 */
export async function frameAt(src: MediaSource, at: number, longSide = 1280): Promise<HTMLCanvasElement | null> {
  const { mb, input } = await open(src);
  try {
    const [duration, track] = await Promise.all([input.computeDuration(), input.getPrimaryVideoTrack()]);
    if (!track || !(await track.canDecode())) return null;
    const [dw, dh] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    const want = Math.min(Math.max(0, duration * at), Math.max(0, duration - 0.1));
    const [t] = await snapToKeys(mb, track, [want], 2);
    const size = scaled(dw, dh, longSide);
    const sink = new mb.CanvasSink(track, { ...size, fit: "contain", poolSize: 1 });
    const wrapped = await sink.getCanvas(t);
    if (!wrapped) return null;
    const out = document.createElement("canvas");
    out.width = size.width;
    out.height = size.height;
    out.getContext("2d")!.drawImage(wrapped.canvas, 0, 0);
    return out;
  } finally {
    input.dispose();
  }
}

// ---------------------------------------------------------------- hover-scrub storyboards

/** Frames in a storyboard: enough to scrub smoothly, still one small image. */
export const STORY_MAX = 60;
/** One frame's long side, in px: sharp on a card in a four-wide grid. */
const STORY_SIDE = 240;
const STORY_COLS = 10;

export interface StoryResult {
  blob: Blob;
  story: Storyboard;
  /** A still for the grid, for videos that have none. */
  poster?: string;
}

/** Up to `max` indices spread evenly over 0..n-1, first and last included. */
export function spread(n: number, max = STORY_MAX) {
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: max }, (_, i) => Math.round((i * (n - 1)) / (max - 1)));
}

/** A JPEG grid of frames, filled slot by slot as frames are decoded. */
class Sprite {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private size: { width: number; height: number };
  private cols: number;
  constructor(
    dw: number,
    dh: number,
    private times: number[],
  ) {
    this.size = scaled(dw, dh, STORY_SIDE);
    this.cols = Math.min(times.length, STORY_COLS);
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.cols * this.size.width;
    this.canvas.height = Math.ceil(times.length / this.cols) * this.size.height;
    this.ctx = this.canvas.getContext("2d")!;
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }
  draw(slot: number, image: CanvasImageSource) {
    const { width, height } = this.size;
    this.ctx.drawImage(image, (slot % this.cols) * width, Math.floor(slot / this.cols) * height, width, height);
  }
  /** One slot as a small JPEG data URL. */
  still(slot: number) {
    const { width, height } = this.size;
    const c = document.createElement("canvas");
    const s = scaled(width, height, 192);
    c.width = s.width;
    c.height = s.height;
    const x = (slot % this.cols) * width;
    const y = Math.floor(slot / this.cols) * height;
    c.getContext("2d")!.drawImage(this.canvas, x, y, width, height, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.6);
  }
  async finish(): Promise<StoryResult> {
    return {
      blob: await canvasToBlob(this.canvas, 0.7),
      story: {
        count: this.times.length,
        cols: this.cols,
        w: this.size.width,
        h: this.size.height,
        times: this.times.map((t) => Number(t.toFixed(2))),
        v: Date.now(),
      },
    };
  }
}

/**
 * A storyboard on its own, for videos added before storyboards existed or
 * never described (Studio's exports). Decodes only the frames it keeps.
 */
export async function sampleStoryboard(src: MediaSource, duration: number, signal?: AbortSignal): Promise<StoryResult | null> {
  const { mb, input } = await open(src);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    if (!(await track.canDecode())) throw new Error("This browser can't decode this video's format.");
    const [dw, dh] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    // At most two frames a second, so a short clip doesn't repeat itself.
    const n = Math.min(STORY_MAX, Math.max(2, Math.floor(duration * 2)));
    const first = Math.min(0.5, duration / 4);
    const last = Math.max(first, duration - 0.25);
    const wanted = Array.from({ length: n }, (_, i) => Number((first + ((last - first) * i) / (n - 1)).toFixed(2)));
    const times = await snapToKeys(mb, track, wanted, (last - first) / (n - 1) / 2);
    const sprite = new Sprite(dw, dh, times);
    const size = scaled(dw, dh, STORY_SIDE);
    const sink = new mb.CanvasSink(track, { ...size, fit: "contain", poolSize: 2 });
    let i = 0;
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      if (wrapped) sprite.draw(i, wrapped.canvas as CanvasImageSource);
      i++;
    }
    return { ...(await sprite.finish()), poster: sprite.still(Math.floor(times.length * 0.1)) };
  } finally {
    input.dispose();
  }
}

/** Mono 16 kHz, what Whisper expects. OfflineAudioContext does the filtering properly. */
async function to16k(mono: Float32Array, rate: number) {
  if (rate === 16000) return mono;
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil((mono.length * 16000) / rate)), 16000);
  const buf = ctx.createBuffer(1, mono.length, rate);
  buf.copyToChannel(mono as Float32Array<ArrayBuffer>, 0);
  const node = ctx.createBufferSource();
  node.buffer = buf;
  node.connect(ctx.destination);
  node.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/**
 * The audio track in windows of `windowSec` seconds, each as mono 16 kHz
 * samples with its start time, so a long recording never sits in memory whole.
 */
export async function* audioWindows(src: MediaSource, windowSec: number, signal?: AbortSignal) {
  const { mb, input } = await open(src);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return;
    if (!(await track.canDecode())) throw new Error("This browser can't decode this video's audio.");
    const sink = new mb.AudioBufferSink(track);
    let parts: Float32Array[] = [];
    let partLen = 0;
    let rate = 0;
    let windowStart = 0;

    const flush = async () => {
      const mono = new Float32Array(partLen);
      let o = 0;
      for (const p of parts) {
        mono.set(p, o);
        o += p.length;
      }
      const out = { start: windowStart, samples: await to16k(mono, rate) };
      windowStart += partLen / rate;
      parts = [];
      partLen = 0;
      return out;
    };

    for await (const { buffer } of sink.buffers()) {
      if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      rate ||= buffer.sampleRate;
      const n = buffer.length;
      const mono = new Float32Array(n);
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < n; i++) mono[i] += data[i] / buffer.numberOfChannels;
      }
      parts.push(mono);
      partLen += n;
      if (partLen >= windowSec * rate) yield await flush();
    }
    if (partLen) yield await flush();
  } finally {
    input.dispose();
  }
}
