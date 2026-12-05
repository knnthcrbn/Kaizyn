"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { storyUrl } from "@/lib/footage/api";
import { loadThumbs } from "@/lib/footage/library";
import { timecode } from "@/lib/footage/search";
import type { Footage, FootageThumbs } from "@/lib/footage/types";
import { cx } from "../ui";
import { Poster } from "./shared";

// Sprites already fetched this visit, so moving back over a card is instant.
const loaded = new Set<string>();

/**
 * A card's picture that plays through the video as the pointer moves across
 * it (or a finger drags along it): the storyboard if the video has one, else
 * its shot thumbnails. Shows the time and what's on screen there. Nothing
 * streams: one small image per video, fetched on first hover.
 */
export function ScrubPoster({
  item,
  className,
  onScrub,
  children,
}: {
  item: Footage;
  className?: string;
  /** The moment under the pointer, or null when it leaves, so a click can open there. */
  onScrub?: (at: number | null) => void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [frac, setFrac] = useState(0);
  const [rect, setRect] = useState<{ w: number; h: number } | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<FootageThumbs | null>(null);
  const story = item.story;
  const shots = item.shots ?? [];
  const src = story ? storyUrl(item.id, story.v) : null;
  const canScrub = !!story || shots.length > 1;

  // The storyboard loads on first hover; the shot thumbnails are the fallback.
  useEffect(() => {
    if (!active || !canScrub) return;
    if (src) {
      if (loaded.has(src)) return;
      const img = new Image();
      img.onload = () => {
        loaded.add(src);
        setLoadedSrc(src);
      };
      img.src = src;
      return () => {
        img.onload = null;
      };
    }
    let live = true;
    loadThumbs(item.id)
      .then((t) => live && setThumbs(t))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [active, canScrub, src, item.id]);

  const ready = !!src && (loadedSrc === src || loaded.has(src));
  const times = story ? story.times : shots.map((s) => s.start);
  const index = Math.min(times.length - 1, Math.max(0, Math.floor(frac * times.length)));
  const at = times.length ? times[index] : 0;
  const shot = shots.reduce<number>((k, s, i) => (s.start <= at + 0.01 ? i : k), 0);

  const move = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    const f = Math.min(0.9999, Math.max(0, (clientX - r.left) / r.width));
    setRect({ w: r.width, h: r.height });
    setFrac(f);
    const i = Math.min(times.length - 1, Math.floor(f * times.length));
    onScrub?.(times.length ? times[i] : null);
  };
  const stop = () => {
    setActive(false);
    onScrub?.(null);
  };

  let frame: ReactNode = null;
  if (active && story && ready && rect) {
    // The frame fitted inside the card (contain), cut from the grid in px.
    const scale = Math.min(rect.w / story.w, rect.h / story.h);
    const w = story.w * scale;
    const h = story.h * scale;
    const col = index % story.cols;
    const row = Math.floor(index / story.cols);
    frame = (
      <div
        className="absolute"
        style={{
          left: (rect.w - w) / 2,
          top: (rect.h - h) / 2,
          width: w,
          height: h,
          backgroundImage: `url("${src}")`,
          backgroundSize: `${story.cols * w}px ${Math.ceil(story.count / story.cols) * h}px`,
          backgroundPosition: `${-col * w}px ${-row * h}px`,
        }}
        data-scrub-frame={index}
      />
    );
  } else if (active && !story && thumbs?.[index]) {
    // eslint-disable-next-line @next/next/no-img-element
    frame = <img src={thumbs[index]} alt="" className="absolute inset-0 h-full w-full bg-black object-contain" data-scrub-frame={index} />;
  }

  return (
    <div
      ref={box}
      className={cx("relative overflow-hidden", canScrub && "touch-pan-y", className)}
      onPointerEnter={(e) => {
        if (!canScrub || e.pointerType === "touch") return;
        setActive(true);
        move(e.clientX);
      }}
      onPointerDown={(e) => {
        if (!canScrub || e.pointerType !== "touch") return;
        setActive(true);
        move(e.clientX);
      }}
      onPointerMove={(e) => active && move(e.clientX)}
      onPointerLeave={stop}
      onPointerCancel={stop}
      data-scrub={canScrub ? (story ? "story" : "shots") : undefined}
    >
      <Poster src={item.poster} className="h-full w-full" />
      {frame}
      {active && canScrub ? (
        <>
          <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white" data-scrub-time>
            {timecode(at)}
          </span>
          {shots[shot]?.description && (
            <span className="absolute inset-x-0 bottom-1 line-clamp-2 px-2 pb-1 text-[10px] leading-snug text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.9)]" data-scrub-caption>
              {shots[shot].description}
            </span>
          )}
          <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white/15">
            <span className="block h-full bg-white/85" style={{ width: `${((index + 1) / Math.max(1, times.length)) * 100}%` }} />
          </span>
        </>
      ) : (
        children
      )}
    </div>
  );
}
