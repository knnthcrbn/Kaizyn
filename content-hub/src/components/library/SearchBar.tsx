"use client";

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle, Search, Sparkles, X } from "lucide-react";
import { api } from "@/lib/footage/api";
import { search, type HitKind } from "@/lib/footage/search";
import type { Footage } from "@/lib/footage/types";
import { cx } from "../ui";
import { KINDS } from "./Results";

/**
 * A footage search: the words typed, which kinds of match count, and
 * Claude's wider terms ("recovery" also looks for "wheelchair"), fetched a
 * moment after typing stops. Shared by the hub's Footage page and the
 * clipping team's.
 */
export function useFootageSearch(items: Footage[], folder: string) {
  const [q, setQ] = useState("");
  const [kinds, setKinds] = useState<Set<HitKind>>(new Set(["said", "shown", "place", "file"]));
  const [smart, setSmart] = useState(true);
  const [expanded, setExpanded] = useState<{ q: string; terms: string[] } | null>(null);
  const [expanding, setExpanding] = useState(false);

  const query = q.trim();
  useEffect(() => {
    if (!smart || query.length < 2 || expanded?.q === query) return;
    const timer = setTimeout(() => {
      setExpanding(true);
      api
        .expand(query)
        .then(({ terms }) => setExpanded({ q: query, terms }))
        .catch(() => setExpanded({ q: query, terms: [query] }))
        .finally(() => setExpanding(false));
    }, 500);
    return () => clearTimeout(timer);
  }, [query, smart, expanded?.q]);

  const terms = useMemo(() => {
    if (!query) return [];
    if (smart && expanded?.q === query) return [query, ...expanded.terms.filter((t) => t !== query.toLowerCase())];
    return [query];
  }, [query, smart, expanded]);

  const results = useMemo(() => (terms.length ? search(items, terms, { kinds, folder }) : []), [items, terms, kinds, folder]);
  const widened = smart && expanded?.q === query && terms.length > 1;
  return { q, setQ, query, kinds, setKinds, smart, setSmart, expanding, terms, widened, results };
}

export function SearchBar({ s, folder, placeholder }: { s: ReturnType<typeof useFootageSearch>; folder: string; placeholder?: string }) {
  return (
    <>
      <div className="flex items-center gap-2 rounded-xl border border-line-strong bg-surface px-3 transition-colors focus-within:border-white/25">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          value={s.q}
          onChange={(e) => s.setQ(e.target.value)}
          placeholder={placeholder ?? 'Search what was said or shown: "Tesla", "$1 million a month", "Fort Lauderdale"'}
          className="h-11 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ghost focus:outline-none sm:text-[14px]"
          data-footage-search
        />
        {s.expanding && <LoaderCircle className="size-4 shrink-0 animate-spin text-faint" />}
        {s.q && (
          <button onClick={() => s.setQ("")} className="rounded p-1 text-faint hover:text-ink" aria-label="Clear">
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {KINDS.map((k) => {
          const on = s.kinds.has(k.id);
          return (
            <button
              key={k.id}
              onClick={() =>
                s.setKinds((prev) => {
                  const next = new Set(prev);
                  if (on && next.size > 1) next.delete(k.id);
                  else next.add(k.id);
                  return next;
                })
              }
              className={cx(
                "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                on ? "border-line-strong bg-surface-3 text-ink" : "border-line text-faint hover:text-muted",
              )}
            >
              <k.icon className="size-3.5" /> {k.label}
            </button>
          );
        })}
        <button
          onClick={() => s.setSmart((v) => !v)}
          title="Claude widens the search: 'a million a month' also finds '$1M/month', and 'recovery' finds wheelchair shots"
          className={cx(
            "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
            s.smart ? "border-brand/30 bg-brand/10 text-brand" : "border-line text-faint hover:text-muted",
          )}
        >
          <Sparkles className="size-3.5" /> Smart search
        </button>
        {folder && s.query && <span className="text-xs text-faint">in {folder}</span>}
      </div>
      {s.widened && (
        <p className="mt-2 text-xs text-faint" data-footage-also>
          Also searching:{" "}
          {s.terms.slice(1).map((t, i) => (
            <span key={t}>
              {i > 0 && ", "}
              <span className="text-muted">{t}</span>
            </span>
          ))}
        </p>
      )}
    </>
  );
}
