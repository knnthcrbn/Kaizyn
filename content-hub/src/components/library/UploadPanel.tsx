"use client";

import { useEffect, useState } from "react";
import { BellRing, LoaderCircle, WifiOff } from "lucide-react";
import { askNotify, notifyState, useLibrary } from "@/lib/footage/library";
import { formatBytes } from "./shared";

// The batch as a whole, above the grid while this browser has videos going
// up or being read: how much is left, how fast it's going, how long that
// leaves, and what the wait is made of. Big camera files take hours on a home
// connection; this is where the page says so, instead of leaving a wall of
// cards that only say "Waiting".

/** "about 1 hr 20 min left", from seconds. */
export function timeLeft(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 50) return "under a minute left";
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `about ${mins} min left`;
  const h = Math.floor(mins / 60);
  // To the nearest five minutes: a guess this far out isn't better than that.
  const m = Math.round((mins - h * 60) / 5) * 5;
  if (m === 60) return `about ${h + 1} hr left`;
  return `about ${h} hr${m ? ` ${m} min` : ""} left`;
}

export function UploadPanel({ busy, offline }: { busy: number; offline: boolean }) {
  const t = useLibrary((s) => s.transfer);
  const [notify, setNotify] = useState<"on" | "ask" | "off">("off");
  // Read once the page is in the browser: there's no permission to read on the server.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setNotify(notifyState()), []);

  if (!t && busy <= 0) return null;
  const uploading = !!t && t.filesLeft > 0;
  const sent = t ? t.total - t.left : 0;
  const pct = t && t.total ? Math.min(100, (sent / t.total) * 100) : 0;
  const eta = uploading && t.speed > 0 ? timeLeft(t.left / t.speed) : "";
  const done = t ? t.files - t.filesLeft : 0;
  const reading = t?.reading ?? 0;
  const videos = (n: number) => `${n} video${n === 1 ? "" : "s"}`;

  return (
    <div className="mb-4 rounded-lg border border-line bg-surface px-3.5 py-3" data-library-busy>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
        <span className="flex items-center gap-2 text-ink">
          {offline ? <WifiOff className="size-3.5 shrink-0 self-center text-warning" /> : <LoaderCircle className="size-3.5 shrink-0 animate-spin self-center text-muted" />}
          {offline ? (
            "No internet. Uploads carry on by themselves when it's back."
          ) : uploading ? (
            <span data-library-batch>
              Uploading {videos(t.files)}: {done} done, {formatBytes(sent)} of {formatBytes(t.total)}
            </span>
          ) : reading > 0 ? (
            <span data-library-batch>
              {t && t.files > 0 ? "All uploaded. " : ""}Reading {videos(reading)} so {reading === 1 ? "it's" : "they're"} searchable
            </span>
          ) : (
            `Working on ${videos(busy)}`
          )}
        </span>
        {!offline && uploading && (
          <span className="text-muted" data-library-eta>
            {eta || "Working out how long…"}
          </span>
        )}
      </div>

      {uploading && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-white/80 transition-[width] duration-1000" style={{ width: `${pct}%` }} />
        </div>
      )}

      <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-faint">
        {uploading && t.speed > 0 && (
          <span data-library-speed>
            {formatBytes(t.speed)} a second ({Math.round((t.speed * 8) / 1e6)} Mbps), smallest videos first.
          </span>
        )}
        {uploading && t.speed > 0 && t.left / t.speed > 20 * 60 && (
          <span>The time is set by this internet connection&apos;s upload speed: 4K camera video is around 0.4 GB a minute.</span>
        )}
        <span>
          Keep this tab open{t?.awake ? " (the screen is being kept awake)" : ""}; if it closes, everything picks up where it stopped next time you open
          Footage.
        </span>
        {uploading && reading > 0 && <span>Videos are searchable as soon as they&apos;re read, often before they finish uploading.</span>}
        {notify === "ask" && (
          <button onClick={async () => setNotify(await askNotify())} className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline" data-library-notify>
            <BellRing className="size-3" /> Tell me when it&apos;s done
          </button>
        )}
        {notify === "on" && <span className="text-ghost">You&apos;ll get a notification when it&apos;s done.</span>}
      </p>
    </div>
  );
}
