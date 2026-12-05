"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Folder, LoaderCircle } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { Detail } from "@/components/library/Detail";
import { Results } from "@/components/library/Results";
import { ScrubPoster } from "@/components/library/Scrub";
import { SearchBar, useFootageSearch } from "@/components/library/SearchBar";
import { formatDate } from "@/components/library/shared";
import { cx, selectCls } from "@/components/ui";
import { readClipKey } from "@/lib/clipKey";
import { setClipperMode } from "@/lib/footage/api";
import { allFolders, loadLibrary, useLibrary } from "@/lib/footage/library";
import { timecode } from "@/lib/footage/search";
import type { Footage } from "@/lib/footage/types";

// The clipping team's footage library: the folders the owner gave this
// person, searchable by what's said and shown, scrubbable on hover, watched
// and downloaded in full quality. Read-only, and it talks only to
// /api/clip/library with the key from the link.

const PAGE = 60;

export default function ClipFootage() {
  const [key] = useState(() => readClipKey());
  const [ready, setReady] = useState(false);
  const loaded = useLibrary((s) => s.loaded);
  const error = useLibrary((s) => s.error);
  const itemsMap = useLibrary((s) => s.items);
  const savedFolders = useLibrary((s) => s.folders);
  const items = useMemo(
    () => Object.values(itemsMap).sort((a, b) => (b.recordedAt ?? b.createdAt) - (a.recordedAt ?? a.createdAt)),
    [itemsMap],
  );
  const folders = useMemo(() => allFolders({ folders: savedFolders, items: itemsMap }), [savedFolders, itemsMap]);
  const [folder, setFolder] = useState("");
  const find = useFootageSearch(items, folder);
  const [open, setOpen] = useState<{ id: string; at?: number } | null>(null);
  const [shown, setShown] = useState(PAGE);

  // The server can't see the #key, so nothing depends on it until the page
  // is running here; then every library call goes through the key-checked routes.
  useEffect(() => {
    if (key) {
      setClipperMode(key);
      void loadLibrary(true);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
  }, [key]);

  const inFolder = folder ? items.filter((i) => i.folder === folder || i.folder.startsWith(`${folder}/`)) : items;
  const failed = !ready ? undefined : !key ? "This link is missing its key. Use the full link you were sent." : error;

  return (
    <div className="min-h-full bg-bg">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
        <div className="flex items-center gap-2 text-xs text-faint">
          <span className="grid size-6 place-items-center rounded-md bg-brand">
            <BrandMark className="size-4" />
          </span>
          <a href={ready && key ? `/clip#k=${encodeURIComponent(key)}` : "/clip"} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3.5" /> Clipping
          </a>
        </div>
        <header className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-ink">Footage</h1>
          <p className="text-[13px] text-muted">
            Raw footage to cut clips from. Search what&apos;s said or what&apos;s on screen, hover a video to scrub through it, and download the original.
          </p>
        </header>

        {failed ? (
          <p className="rounded-xl border border-line bg-surface px-4 py-10 text-center text-[13px] text-muted" data-footage-error>
            {failed}
          </p>
        ) : !ready || !loaded ? (
          <div className="grid min-h-[30vh] place-items-center">
            <LoaderCircle className="size-5 animate-spin text-faint" />
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <SearchBar s={find} folder={folder} placeholder='Search: "car", "wheelchair", "kitchen", "a million a month"' />
              </div>
              {folders.length > 0 && (
                <label className="flex shrink-0 items-center gap-2 text-xs text-faint">
                  <Folder className="size-4" />
                  <select
                    value={folder}
                    onChange={(e) => (setFolder(e.target.value), setShown(PAGE))}
                    className={cx(selectCls, "h-11 min-w-44")}
                    data-footage-folder
                  >
                    <option value="">All folders</option>
                    {folders.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {find.query ? (
              <Results results={find.results} onOpen={(id, at) => setOpen({ id, at })} />
            ) : inFolder.length ? (
              <>
                <p className="text-xs text-faint">
                  {inFolder.length} video{inFolder.length === 1 ? "" : "s"}
                  {folder ? ` in ${folder}` : ""}
                </p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-footage-grid>
                  {inFolder.slice(0, shown).map((i) => (
                    <ClipCard key={i.id} item={i} onOpen={(at) => setOpen({ id: i.id, at })} />
                  ))}
                </div>
                {inFolder.length > shown && (
                  <button
                    onClick={() => setShown((n) => n + PAGE)}
                    className="w-full rounded-xl border border-line py-3 text-xs text-faint hover:border-line-strong hover:text-ink"
                  >
                    Show more ({inFolder.length - shown} left)
                  </button>
                )}
              </>
            ) : (
              <p className="rounded-xl border border-line bg-surface px-4 py-10 text-center text-[13px] text-faint">No footage here yet.</p>
            )}
          </>
        )}
      </div>

      {open && itemsMap[open.id] && <Detail id={open.id} at={open.at} terms={find.terms} onClose={() => setOpen(null)} readOnly />}
    </div>
  );
}

function ClipCard({ item, onOpen }: { item: Footage; onOpen: (at?: number) => void }) {
  const portrait = (item.height ?? 0) > (item.width ?? 1);
  const scrubAt = useRef<number | null>(null);
  return (
    <button
      onClick={() => onOpen(scrubAt.current ?? undefined)}
      className="group overflow-hidden rounded-xl border border-line bg-surface text-left transition-colors hover:border-line-strong"
      data-footage-card={item.id}
    >
      <ScrubPoster item={item} className={cx("w-full", portrait ? "aspect-[4/5]" : "aspect-video")} onScrub={(t) => (scrubAt.current = t)}>
        {item.duration ? (
          <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">{timecode(item.duration)}</span>
        ) : null}
      </ScrubPoster>
      <div className="px-2.5 py-2">
        <div className="truncate text-[13px] font-medium text-ink">{item.name}</div>
        <div className="mt-0.5 truncate text-[11px] text-faint">
          {[formatDate(item.recordedAt), item.location?.place, item.folder].filter(Boolean).join(" · ") || " "}
        </div>
      </div>
    </button>
  );
}
