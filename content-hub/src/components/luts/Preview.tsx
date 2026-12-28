"use client";

// Before / after for a .cube LUT, worked out in the browser on a sample: a
// test chart, a still of your own, or a frame from the footage library (the
// useful one: a LUT for S-Log3 only looks right on S-Log3 footage). Drag
// across the picture to move the split; Strength mixes the look back towards
// the original, like the intensity setting in an editing app.
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, ImagePlus, LoaderCircle } from "lucide-react";
import { createStore, get as idbGet, set as idbSet } from "idb-keyval";
import { Modal } from "@/components/Modal";
import { Segmented, cx, selectCls } from "@/components/ui";
import { applyCube, parseCube, type Cube } from "@/lib/cube";
import { downloadUrl, fileUrl } from "@/lib/footage/api";
import { loadLibrary, useLibrary } from "@/lib/footage/library";
import { frameAt } from "@/lib/footage/media";
import { cubeLabel } from "@/lib/luts";
import type { Lut } from "@/lib/types";

type Choice = { kind: "chart" } | { kind: "still" } | { kind: "footage"; id: string; at: number };

// What to preview on is remembered in this browser, so an editor who picked a
// frame of our footage once sees every LUT on it from then on.
const CHOICE_KEY = "content-hub-lut-sample";
const store = typeof indexedDB === "undefined" ? undefined : createStore("content-hub-luts", "preview");

function remembered(): Choice {
  try {
    const c = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "") as Choice;
    if (c.kind === "chart" || c.kind === "still" || (c.kind === "footage" && typeof c.id === "string")) return c;
  } catch {
    // Nothing saved yet.
  }
  return { kind: "chart" };
}

// A LUT is read once per visit, however many times its preview opens.
const cubes = new Map<string, Promise<Cube>>();
function loadCube(path: string) {
  let p = cubes.get(path);
  if (!p) {
    p = fetch(fileUrl(path)).then(async (res) => {
      if (!res.ok) throw new Error(`Couldn't read the file (${res.status}).`);
      return parseCube(await res.text());
    });
    p.catch(() => cubes.delete(path));
    cubes.set(path, p);
  }
  return p;
}

const LONG_SIDE = 1280;

// The X-Rite ColorChecker's 24 patches in sRGB: skin tones, sky, foliage and
// a grey row, the usual things to judge a look by.
const CHECKER = [
  "#735244", "#c29682", "#627a9d", "#576c43", "#8580b1", "#67bdaa", "#d67e2c", "#505ba6", "#c15a63", "#5e3c6c", "#9dbc40", "#e0a32e",
  "#383d96", "#469449", "#af363c", "#e7c71f", "#bb5695", "#0885a1", "#f3f3f2", "#c8c8c8", "#a0a0a0", "#7a7a79", "#555555", "#343434",
];

/** Every hue fading to grey, a black-to-white ramp and the ColorChecker. */
function testChart() {
  const W = 1200;
  const H = 675;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#161616";
  ctx.fillRect(0, 0, W, H);
  const top = 290;
  const hue = ctx.createLinearGradient(0, 0, W, 0);
  for (let i = 0; i <= 12; i++) hue.addColorStop(i / 12, `hsl(${i * 30} 100% 50%)`);
  ctx.fillStyle = hue;
  ctx.fillRect(0, 0, W, top);
  const fade = ctx.createLinearGradient(0, 0, 0, top);
  fade.addColorStop(0, "rgba(128,128,128,0)");
  fade.addColorStop(1, "rgba(128,128,128,1)");
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, W, top);
  const ramp = ctx.createLinearGradient(0, 0, W, 0);
  ramp.addColorStop(0, "#000");
  ramp.addColorStop(1, "#fff");
  ctx.fillStyle = ramp;
  ctx.fillRect(0, top, W, 70);
  const gap = 10;
  const y0 = top + 70 + gap;
  const w = (W - gap * 13) / 12;
  const h = (H - y0 - gap * 2) / 2;
  CHECKER.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(gap + (i % 12) * (w + gap), y0 + Math.floor(i / 12) * (h + gap), w, h);
  });
  return c;
}

async function stillCanvas(blob: Blob) {
  const img = await createImageBitmap(blob);
  const s = Math.min(1, LONG_SIDE / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

export function LutPreview({ lut, onClose }: { lut: Lut; onClose: () => void }) {
  const [cube, setCube] = useState<{ path: string; cube?: Cube; error?: string } | null>(null);
  const [choice, setChoiceState] = useState<Choice>(remembered);
  // Bumped when a new still is chosen, so the same choice loads again.
  const [stillAt, setStillAt] = useState(0);
  // `hint` is for "nothing to show yet", said plainly rather than as an error.
  const [source, setSource] = useState<{ key: string; canvas?: HTMLCanvasElement; error?: string; hint?: string } | null>(null);
  const [split, setSplit] = useState(50);
  const [mix, setMix] = useState(100);
  const [at, setAt] = useState(choice.kind === "footage" ? choice.at : 0.1);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const stillInput = useRef<HTMLInputElement>(null);
  const [drawn, setDrawn] = useState("");

  const itemsMap = useLibrary((s) => s.items);
  const libraryLoaded = useLibrary((s) => s.loaded);
  const videos = useMemo(
    () =>
      Object.values(itemsMap)
        .filter((f) => f.uploaded)
        .sort((a, b) => b.createdAt - a.createdAt),
    [itemsMap],
  );
  const video = choice.kind === "footage" ? itemsMap[choice.id] : undefined;
  const videoPath = video?.file.path;
  // A remembered video that has since gone falls back to the chart.
  const waitingForLibrary = choice.kind === "footage" && !video && !libraryLoaded;
  const sourceKey =
    choice.kind === "footage" ? (video ? `footage:${video.id}:${choice.at}` : waitingForLibrary ? "" : "chart") : choice.kind === "still" ? `still:${stillAt}` : "chart";

  const setChoice = (c: Choice) => {
    setChoiceState(c);
    localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
  };

  const takeStill = async (f: File) => {
    await idbSet("still", f, store);
    setChoice({ kind: "still" });
    setStillAt(Date.now());
  };

  useEffect(() => {
    void loadLibrary();
  }, []);

  useEffect(() => {
    let live = true;
    loadCube(lut.file.path).then(
      (c) => live && setCube({ path: lut.file.path, cube: c }),
      (err: Error) => live && setCube({ path: lut.file.path, error: err.message }),
    );
    return () => {
      live = false;
    };
  }, [lut.file.path]);

  useEffect(() => {
    if (!sourceKey) return;
    let live = true;
    (async () => {
      try {
        let canvas: HTMLCanvasElement | null;
        if (sourceKey.startsWith("footage:") && videoPath) {
          canvas = await frameAt(fileUrl(videoPath), Number(sourceKey.split(":")[2]), LONG_SIDE);
          if (!canvas) throw new Error("This browser can't read that video (Chrome can't play some iPhone HEVC files; Safari can). Pick another one.");
        } else if (sourceKey.startsWith("still:")) {
          const blob = await idbGet<Blob>("still", store);
          if (!blob) {
            if (live) setSource({ key: sourceKey, hint: "Choose a still (a photo or a screenshot of a frame) to see the LUT on it." });
            return;
          }
          canvas = await stillCanvas(blob);
        } else canvas = testChart();
        if (live) setSource({ key: sourceKey, canvas });
      } catch (err) {
        if (live) setSource({ key: sourceKey, error: (err as Error).message || "Couldn't get that picture." });
      }
    })();
    return () => {
      live = false;
    };
  }, [sourceKey, videoPath]);

  const readyCube = cube?.path === lut.file.path ? cube : null;
  const readySource = source?.key === sourceKey ? source : null;

  // The look is worked out once per LUT and picture; the split and strength
  // are only CSS on top, so dragging them costs nothing.
  useEffect(() => {
    const src = readySource?.canvas;
    const c = readyCube?.cube;
    if (!readySource || !src || !c || !before.current || !after.current) return;
    const key = `${lut.file.path}|${readySource.key}`;
    const id = setTimeout(() => {
      for (const el of [before.current!, after.current!]) {
        el.width = src.width;
        el.height = src.height;
      }
      const bctx = before.current!.getContext("2d")!;
      bctx.drawImage(src, 0, 0);
      const px = bctx.getImageData(0, 0, src.width, src.height);
      px.data.set(applyCube(px.data, c));
      after.current!.getContext("2d")!.putImageData(px, 0, 0);
      setDrawn(key);
    }, 0);
    return () => clearTimeout(id);
  }, [readyCube, readySource, lut.file.path]);

  const showing = drawn === `${lut.file.path}|${readySource?.key}`;
  const error = readyCube?.error ? `This .cube file couldn't be read: ${readyCube.error}` : readySource?.error;
  const hint = !error ? readySource?.hint : undefined;
  const working = !error && !hint && !showing;

  const moveTo = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r?.width) setSplit(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  };

  return (
    <Modal title={`Preview: ${lut.name}`} onClose={onClose} className="max-w-4xl">
      <div
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
        // A picture dropped here becomes the still to preview on (the LUT page
        // ignores drops while this is open).
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("image/"));
          if (f) void takeStill(f);
        }}
        data-lut-preview
      >
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            value={choice.kind}
            onChange={(k) => {
              if (k === "footage") {
                const id = video?.id ?? videos[0]?.id;
                if (id) setChoice({ kind: "footage", id, at });
                else setChoiceState({ kind: "footage", id: "", at });
              } else if (k === "still") {
                setChoice({ kind: "still" });
              } else setChoice({ kind: "chart" });
            }}
            options={[
              { value: "chart", label: "Test chart" },
              { value: "footage", label: "Footage" },
              { value: "still", label: "Your still" },
            ]}
          />
          {choice.kind === "footage" &&
            (videos.length ? (
              <>
                <select
                  value={video?.id ?? ""}
                  onChange={(e) => setChoice({ kind: "footage", id: e.target.value, at })}
                  className={cx(selectCls, "min-w-0 max-w-full flex-1 sm:max-w-64")}
                  data-lut-video
                >
                  {!video && <option value="">Pick a video</option>}
                  {videos.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.folder ? `${f.folder} › ` : ""}
                      {f.name}
                    </option>
                  ))}
                </select>
                {video && (
                  <label className="flex items-center gap-2 text-xs text-faint">
                    Moment
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(at * 100)}
                      onChange={(e) => setAt(Number(e.target.value) / 100)}
                      // A frame is fetched when the slider is let go, not for every step of a drag.
                      onPointerUp={() => setChoice({ kind: "footage", id: video.id, at })}
                      onKeyUp={() => setChoice({ kind: "footage", id: video.id, at })}
                      className="w-28 accent-white"
                      data-lut-moment
                    />
                  </label>
                )}
              </>
            ) : (
              <span className="text-xs text-faint">{libraryLoaded ? "No videos in Footage yet." : "Loading footage…"}</span>
            ))}
          {choice.kind === "still" && (
            <>
              <button
                onClick={() => stillInput.current?.click()}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface-2 px-3 text-xs font-medium text-ink hover:bg-surface-3"
                data-lut-still
              >
                <ImagePlus className="size-3.5" /> Choose a still
              </button>
              <input
                ref={stillInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void takeStill(f);
                }}
                data-lut-still-input
              />
            </>
          )}
        </div>

        <div className="relative grid min-h-48 place-items-center overflow-hidden rounded-lg border border-line bg-black">
          <div
            ref={box}
            className={cx("relative max-w-full touch-pan-y select-none", showing ? "cursor-ew-resize" : "invisible")}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              moveTo(e.clientX);
            }}
            onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && moveTo(e.clientX)}
            data-lut-frame
          >
            <canvas ref={before} width={16} height={9} className="block h-auto max-h-[60vh] w-auto max-w-full" data-lut-before />
            <canvas
              ref={after}
              width={16}
              height={9}
              className="absolute inset-0 h-full w-full"
              style={{ clipPath: `inset(0 0 0 ${split}%)`, opacity: mix / 100 }}
              data-lut-after
            />
            <div className="pointer-events-none absolute inset-y-0 w-px bg-white/80" style={{ left: `${split}%` }} />
            <div
              role="slider"
              tabIndex={0}
              aria-label="Before and after split"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(split)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setSplit((s) => Math.max(0, s - 5));
                if (e.key === "ArrowRight") setSplit((s) => Math.min(100, s + 5));
              }}
              className="absolute top-1/2 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-black/60 text-[10px] text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              style={{ left: `${split}%` }}
            >
              ‹›
            </div>
            <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">Before</span>
            <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">After</span>
          </div>
          {(working || error || hint) && (
            <div className="absolute inset-0 grid place-items-center p-6 text-center text-xs text-muted" data-lut-status>
              {error ? (
                <span className="text-critical-text" data-lut-error>
                  {error}
                </span>
              ) : hint ? (
                <span>{hint}</span>
              ) : (
                <span className="flex items-center gap-2">
                  <LoaderCircle className="size-3.5 animate-spin" /> {readyCube?.cube ? "Getting the picture…" : "Reading the LUT…"}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-xs text-muted">
            Strength
            <input
              type="range"
              min={0}
              max={100}
              value={mix}
              onChange={(e) => setMix(Number(e.target.value))}
              className="w-36 accent-white"
              data-lut-mix
            />
            <span className="w-9 tabular-nums text-ink">{mix}%</span>
          </label>
          <a
            href={downloadUrl(lut.file.path, lut.file.name)}
            download={lut.file.name}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[13px] font-medium text-bg hover:bg-white"
          >
            <Download className="size-3.5" /> Download
          </a>
        </div>
        <p className="text-xs leading-relaxed text-faint">
          {readyCube?.cube ? `${cubeLabel(readyCube.cube)}${readyCube.cube.title ? ` · "${readyCube.cube.title}"` : ""}. ` : ""}
          A LUT made for log footage only looks right on footage shot in that profile; on a normal frame or the chart it looks too strong.
        </p>
      </div>
    </Modal>
  );
}
