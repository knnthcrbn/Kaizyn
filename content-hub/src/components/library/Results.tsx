"use client";

import { Eye, Layers, MapPin, MessageSquareQuote } from "lucide-react";
import { highlight, timecode, type HitKind, type search } from "@/lib/footage/search";
import { MomentThumb, Poster } from "./shared";

// Search results, shared by the hub's Footage page and the clipping team's.
export const KINDS: { id: HitKind; label: string; icon: typeof Eye }[] = [
  { id: "said", label: "Said", icon: MessageSquareQuote },
  { id: "shown", label: "Shown", icon: Eye },
  { id: "place", label: "Place", icon: MapPin },
  { id: "file", label: "Names & tags", icon: Layers },
];

export function Results({
  results,
  onOpen,
}: {
  results: ReturnType<typeof search>;
  onOpen: (id: string, at?: number) => void;
}) {
  if (!results.length) {
    return (
      <p className="rounded-xl border border-line bg-surface px-4 py-10 text-center text-[13px] text-faint">
        Nothing matches yet. Try another word, or turn on Smart search.
      </p>
    );
  }
  const moments = results.reduce((n, r) => n + r.hits.length, 0);
  return (
    <div>
      <p className="mb-3 text-xs text-faint">
        {moments} moment{moments === 1 ? "" : "s"} in {results.length} video{results.length === 1 ? "" : "s"}
      </p>
      <div className="space-y-4">
        {results.map(({ item, hits }) => (
          <section key={item.id} className="overflow-hidden rounded-xl border border-line bg-surface">
            <button onClick={() => onOpen(item.id)} className="flex w-full items-center gap-3 border-b border-line px-3 py-2 text-left hover:bg-surface-2">
              <Poster src={item.poster} className="h-9 w-14 rounded" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{item.name}</span>
                <span className="block truncate text-[11px] text-faint">
                  {[item.folder || "Top level", item.duration ? timecode(item.duration) : "", item.location?.place].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="text-[11px] text-faint">
                {hits.length} moment{hits.length === 1 ? "" : "s"}
              </span>
            </button>
            <ul className="divide-y divide-line">
              {hits.slice(0, 8).map((h, i) => {
                const K = KINDS.find((k) => k.id === h.kind)!;
                return (
                  <li key={i}>
                    <button onClick={() => onOpen(item.id, h.kind === "said" || h.kind === "shown" ? h.start : undefined)} className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-surface-2">
                      <MomentThumb item={item} at={h.start} shot={h.shot} className="h-12 w-20 rounded" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 text-[11px] text-faint">
                          <K.icon className="size-3" />
                          {K.label}
                          {(h.kind === "said" || h.kind === "shown") && <span className="font-mono text-muted">{timecode(h.start)}</span>}
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-[13px] leading-relaxed text-muted">
                          {highlight(h.text, h.terms).map((p, k) =>
                            p.hit ? (
                              <mark key={k} className="rounded bg-warning/25 px-0.5 text-ink">
                                {p.text}
                              </mark>
                            ) : (
                              <span key={k}>{p.text}</span>
                            ),
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {hits.length > 8 && (
                <li>
                  <button onClick={() => onOpen(item.id)} className="w-full px-3 py-2 text-left text-xs text-faint hover:bg-surface-2 hover:text-ink">
                    {hits.length - 8} more in this video
                  </button>
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
