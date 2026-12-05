"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Check,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderInput,
  FolderPlus,
  Layers,
  ListChecks,
  LoaderCircle,
  Pencil,
  Play,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button, cx, PageHeader } from "@/components/ui";
import { Detail } from "@/components/library/Detail";
import { pickedFromDrop, pickedFromInput, pickFolder, pickVideos, type Picked } from "@/components/library/drop";
import { AboutDialog } from "@/components/library/AboutDialog";
import { Results } from "@/components/library/Results";
import { ScrubPoster } from "@/components/library/Scrub";
import { UploadPanel } from "@/components/library/UploadPanel";
import { SearchBar, useFootageSearch } from "@/components/library/SearchBar";
import { formatDate, statusOf } from "@/components/library/shared";
import {
  addFolder,
  addIncoming,
  inLineToUpload,
  allFolders,
  deleteFolder,
  deleteFootage,
  deleteMany,
  isVideoFile,
  loadLibrary,
  makeStoryboards,
  needsStory,
  renameFolder,
  resumeAll,
  resumeUploads,
  updateFootage,
  useLibrary,
  uploadNext,
  waitingHere,
  type Added,
} from "@/lib/footage/library";
import { timecode } from "@/lib/footage/search";
import type { Footage } from "@/lib/footage/types";
import { IN_CLAUDE } from "@/lib/platform";


export default function LibraryPage() {
  if (IN_CLAUDE) {
    return (
      <div>
        <PageHeader title="Footage" description="The footage library stores video for the whole team, so it runs in the hosted hub, not this claude.ai copy." />
      </div>
    );
  }
  return <Library />;
}

function Library() {
  const loaded = useLibrary((s) => s.loaded);
  const error = useLibrary((s) => s.error);
  const itemsMap = useLibrary((s) => s.items);
  const savedFolders = useLibrary((s) => s.folders);
  const jobs = useLibrary((s) => s.jobs);
  const items = useMemo(() => Object.values(itemsMap).sort((a, b) => b.createdAt - a.createdAt), [itemsMap]);
  const folders = useMemo(() => allFolders({ folders: savedFolders, items: itemsMap }), [savedFolders, itemsMap]);

  const [folder, setFolder] = useState("");
  const find = useFootageSearch(items, folder);
  const { query, terms, results } = find;
  const [open, setOpen] = useState<{ id: string; at?: number } | null>(null);
  const [teaching, setTeaching] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const [resuming, setResuming] = useState(false);
  // Picking videos to delete several at once; null when not picking.
  const [picked, setPicked] = useState<string[] | null>(null);
  const anchor = useRef<string | null>(null);
  // A selection is for the folder it was made in; another folder starts clean.
  const goFolder = (f: string) => {
    setFolder(f);
    setPicked(null);
  };

  useEffect(() => {
    // Uploads a refresh or a lost connection stopped carry on from here.
    void loadLibrary(true).then(() => resumeUploads());
    // A shared link: /library?v=<id>&t=<seconds>
    const params = new URLSearchParams(window.location.search);
    const v = params.get("v");
    // Reading the link once on arrival; there's no external system to sync with.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (v) setOpen({ id: v, at: Number(params.get("t")) || undefined });
  }, []);

  const add = useCallback(
    async (picked: Picked[]) => {
      const videos = picked.filter((p) => isVideoFile(p.file));
      if (!videos.length) return;
      // Dropped folders become folders here, under the one being viewed.
      const list = videos.map((p) => ({ ...p, folder: [folder, p.dir].filter(Boolean).join("/") }));
      for (const f of new Set(list.map((x) => x.folder))) if (f && !folders.includes(f)) await addFolder(f);
      // Saved the moment they're dropped; a file already here is left alone,
      // and one that stopped part way finishes into its old record.
      setAdded(await addIncoming(list, { skipExisting: true }));
    },
    [folder, folders],
  );

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    // A card dragged onto the page is a move, handled by the folder rows.
    if (e.dataTransfer.types.includes("text/footage-id")) return;
    await add(await pickedFromDrop(e.dataTransfer));
  };

  // "All footage" is everything, newest first; a folder shows what's directly in it.
  const inFolder = folder ? items.filter((i) => i.folder === folder) : items;
  const subfolders = folders.filter((f) => (folder ? f.startsWith(`${folder}/`) : true) && f.split("/").length === (folder ? folder.split("/").length + 1 : 1));
  const busy = Object.values(jobs).filter((j) => j.stage !== "done" && j.stage !== "error" && j.stage !== "paused").length;
  const offline = Object.values(jobs).some((j) => j.wait === "internet");
  // Uploads this browser started that stopped: Resume carries them on; a file it can't find needs dropping again.
  const waiting = waitingHere(jobs);
  const needFile = waiting.filter((o) => jobs[o.p.id]?.wait === "file").length;
  const canResume = waiting.length - needFile;
  // Started on another computer or browser (or before uploads could resume) and never finished.
  const unfinished = loaded ? items.filter((i) => !i.uploaded && !jobs[i.id]) : [];
  // Videos that can't be scrubbed on hover yet: added before previews existed, or Studio's exports.
  const noPreview = loaded ? items.filter((i) => needsStory(i) && !jobs[i.id]) : [];
  const chosen = picked ? picked.filter((id) => itemsMap[id]) : [];
  // Click picks or unpicks one; shift-click picks everything between it and the last one clicked.
  const toggle = (id: string, run: boolean) => {
    const order = inFolder.map((i) => i.id);
    const from = anchor.current ? order.indexOf(anchor.current) : -1;
    const to = order.indexOf(id);
    anchor.current = id;
    setPicked((p) => {
      const now = new Set(p ?? []);
      if (run && from >= 0 && to >= 0) for (const x of order.slice(Math.min(from, to), Math.max(from, to) + 1)) now.add(x);
      else if (now.has(id)) now.delete(id);
      else now.add(id);
      return [...now];
    });
  };

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
      className="relative"
    >
      <PageHeader
        title="Footage"
        description="Every raw video in one place, searchable by what's said and what's on screen. Drop videos or whole folders anywhere on this page."
        actions={
          <>
            <Button variant="ghost" onClick={() => setTeaching(true)} title="What Claude should know about you when it labels your footage" data-library-about>
              <Sparkles className="size-3.5" /> Teach Claude about you
            </Button>
            <Button onClick={async () => (await pickFolder().then((p) => (p ? add(p) : folderInput.current?.click())))} data-library-pick-folder>
              <FolderInput className="size-3.5" /> Upload a folder
            </Button>
            <Button variant="primary" onClick={async () => (await pickVideos().then((p) => (p ? add(p) : fileInput.current?.click())))} data-library-pick-videos>
              <Upload className="size-3.5" /> Upload videos
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept="video/*,.mov,.mp4,.m4v"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void add([...e.target.files].map((file) => ({ file, dir: "" })));
                e.target.value = "";
              }}
            />
            <input
              ref={folderInput}
              type="file"
              multiple
              className="hidden"
              {...({ webkitdirectory: "" } as Record<string, string>)}
              onChange={(e) => {
                if (e.target.files) void add(pickedFromInput(e.target.files));
                e.target.value = "";
              }}
            />
          </>
        }
      />

      <div className="flex flex-col gap-6 lg:flex-row">
        <FolderRail current={folder} folders={folders} items={items} onPick={goFolder} />

        <div className="min-w-0 flex-1">
          <SearchBar s={find} folder={folder} />

          {error && <p className="mt-4 text-[13px] text-critical-text">Couldn&apos;t load the library: {error}</p>}

          <div className="mt-5">
            {query ? (
              <Results results={results} onOpen={(id, at) => setOpen({ id, at })} />
            ) : (
              <>
                {added && (added.added > 0 || added.resumed > 0 || added.skipped > 0) && (
                  <p className="mb-3 flex flex-wrap items-center gap-x-2 text-xs text-muted" data-library-added>
                    {[
                      added.added && `Saved ${added.added} new video${added.added === 1 ? "" : "s"}`,
                      added.resumed && `finishing ${added.resumed} that stopped part way`,
                      added.skipped && `skipped ${added.skipped} already in the library`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    .
                    <button onClick={() => setAdded(null)} className="text-faint hover:text-ink">
                      OK
                    </button>
                  </p>
                )}
                <UploadPanel busy={busy} offline={offline} />
                {waiting.length > 0 && (
                  <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs text-muted" data-library-waiting>
                    <span>
                      {waiting.length} upload{waiting.length === 1 ? "" : "s"} stopped part way and will carry on from where {waiting.length === 1 ? "it" : "they"} stopped.
                      {needFile > 0 && (
                        <span className="text-faint">
                          {" "}
                          {needFile === waiting.length ? "Drop" : `For ${needFile}, drop`} the same file{needFile === 1 ? "" : "s"} (or the whole folder) here again; anything already uploaded is skipped.
                        </span>
                      )}
                    </span>
                    {canResume > 0 && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={resuming}
                        onClick={async () => {
                          setResuming(true);
                          await resumeAll().finally(() => setResuming(false));
                        }}
                        data-library-resume
                      >
                        {resuming ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} Resume {canResume}
                      </Button>
                    )}
                  </div>
                )}
                {unfinished.length > 0 && (
                  <p className="mb-3 text-xs text-faint" data-library-unfinished>
                    {unfinished.length} video{unfinished.length === 1 ? " hasn't" : "s haven't"} finished uploading (marked Not uploaded yet). Drop the
                    same files or folder here to finish {unfinished.length === 1 ? "it" : "them"}; videos already uploaded are skipped. Or delete{" "}
                    {unfinished.length === 1 ? "it" : "them"} with the ⋯ on the card. If one is still uploading on another computer, leave it there.
                  </p>
                )}
                {noPreview.length > 0 && (
                  <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-faint" data-library-previews>
                    {noPreview.length} video{noPreview.length === 1 ? " doesn't" : "s don't"} play on hover yet.
                    <button onClick={() => makeStoryboards(noPreview.map((i) => i.id))} className="text-muted underline-offset-2 hover:text-ink hover:underline" data-library-make-previews>
                      Make previews
                    </button>
                    <span className="text-ghost">Reads a few frames of each; keep this tab open.</span>
                  </p>
                )}
                {subfolders.length > 0 && (
                  <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                    {subfolders.map((f) => (
                      <button
                        key={f}
                        onClick={() => goFolder(f)}
                        className="flex h-11 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-left text-[13px] text-muted hover:border-line-strong hover:text-ink"
                      >
                        <Folder className="size-4 shrink-0 text-faint" />
                        <span className="truncate">{f.split("/").pop()}</span>
                      </button>
                    ))}
                  </div>
                )}
                {loaded && inFolder.length > 0 && picked === null && (
                  <div className="-mt-1 mb-2 flex justify-end">
                    <button
                      onClick={() => {
                        anchor.current = null;
                        setPicked([]);
                      }}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted hover:bg-surface-2 hover:text-ink"
                      data-library-select
                    >
                      <ListChecks className="size-3.5" /> Select
                    </button>
                  </div>
                )}
                {!loaded ? (
                  <p className="text-xs text-faint">Loading…</p>
                ) : inFolder.length ? (
                  <div className={cx("grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4", picked && "pb-24")}>
                    {inFolder.map((i) => (
                      <Card
                        key={i.id}
                        item={i}
                        onOpen={(at) => setOpen({ id: i.id, at })}
                        picking={picked !== null}
                        picked={chosen.includes(i.id)}
                        onPick={(run) => toggle(i.id, run)}
                      />
                    ))}
                  </div>
                ) : (
                  <button
                    onClick={() => fileInput.current?.click()}
                    className="flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-line-strong px-6 py-16 text-center hover:bg-surface"
                  >
                    <Upload className="mb-3 size-6 text-faint" />
                    <span className="text-[13px] font-medium text-ink">Drop raw videos or folders here</span>
                    <span className="mt-1 max-w-sm text-xs text-faint">
                      Each one is transcribed and described as it uploads, so you can search &quot;dog&quot;, &quot;Tesla&quot; or
                      &quot;Fort Lauderdale&quot; and land on the moment.
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-black/60 backdrop-blur-[2px]">
          <div className="rounded-2xl border border-dashed border-white/30 bg-surface/90 px-10 py-8 text-center">
            <Upload className="mx-auto mb-2 size-6 text-ink" />
            <p className="text-[14px] font-medium text-ink">Drop to add to {folder || "the library"}</p>
            <p className="mt-1 text-xs text-faint">Folders keep their structure.</p>
          </div>
        </div>
      )}

      {picked && !query && (
        <SelectionBar
          chosen={chosen}
          total={inFolder.length}
          onAll={() => setPicked(chosen.length === inFolder.length ? [] : inFolder.map((i) => i.id))}
          onLeft={(ids) => setPicked(ids)}
          onDone={() => setPicked(null)}
        />
      )}

      {teaching && <AboutDialog onClose={() => setTeaching(false)} />}

      {open && useLibrary.getState().items[open.id] && (
        <Detail
          id={open.id}
          at={open.at}
          terms={terms}
          onClose={() => {
            setOpen(null);
            const url = new URL(window.location.href);
            if (url.searchParams.has("v")) {
              url.searchParams.delete("v");
              url.searchParams.delete("t");
              window.history.replaceState(null, "", url);
            }
          }}
        />
      )}
    </div>
  );
}

function FolderRail({
  current,
  folders,
  items,
  onPick,
}: {
  current: string;
  folders: string[];
  items: Footage[];
  onPick: (f: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const count = (f: string) => items.filter((i) => i.folder === f || i.folder.startsWith(`${f}/`)).length;

  const moveHere = async (e: DragEvent, f: string) => {
    const id = e.dataTransfer.getData("text/footage-id");
    setOver(null);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    await updateFootage(id, { folder: f });
  };

  const row = (f: string, label: string, depth: number) => (
    <li key={f || "__all"} className="group relative">
      {editing === f ? (
        <input
          autoFocus
          defaultValue={label}
          onBlur={async (e) => {
            const name = e.target.value.trim();
            const parent = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "";
            setEditing(null);
            if (name && name !== label) {
              const to = parent ? `${parent}/${name}` : name;
              await renameFolder(f, to);
              if (current === f) onPick(to);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setEditing(null);
          }}
          className="h-8 w-full rounded-md border border-line-strong bg-surface-2 px-2 text-base text-ink focus:outline-none sm:text-[13px]"
        />
      ) : (
        <button
          onClick={() => onPick(f)}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("text/footage-id")) {
              e.preventDefault();
              setOver(f);
            }
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => void moveHere(e, f)}
          style={{ paddingLeft: 8 + depth * 14 }}
          className={cx(
            "flex h-8 w-full items-center gap-2 rounded-md pr-14 text-left text-[13px] transition-colors",
            current === f ? "bg-surface-3 font-medium text-ink" : "text-muted hover:bg-surface-2 hover:text-ink",
            over === f && "ring-1 ring-brand/50",
          )}
        >
          {f ? <Folder className="size-4 shrink-0 text-faint" /> : <Layers className="size-4 shrink-0 text-faint" />}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <span className="text-[11px] text-ghost group-hover:hidden">{f ? count(f) : items.length}</span>
        </button>
      )}
      {f && editing !== f && (
        <span className="absolute right-1 top-1 hidden gap-0.5 group-hover:flex">
          <button onClick={() => setEditing(f)} className="rounded p-1 text-faint hover:text-ink" title="Rename">
            <Pencil className="size-3" />
          </button>
          <button
            onClick={async () => {
              if (current === f || current.startsWith(`${f}/`)) onPick("");
              await deleteFolder(f);
            }}
            className="rounded p-1 text-faint hover:text-critical-text"
            title="Delete folder (its videos move up a level)"
          >
            <Trash2 className="size-3" />
          </button>
        </span>
      )}
    </li>
  );

  const crumbs = current ? current.split("/") : [];

  return (
    <aside className="lg:w-56 lg:shrink-0">
      {crumbs.length > 0 && (
        <nav className="mb-2 flex flex-wrap items-center gap-1 text-xs text-faint lg:hidden">
          <button onClick={() => onPick("")} className="hover:text-ink">
            All footage
          </button>
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight className="size-3" />
              <button onClick={() => onPick(crumbs.slice(0, i + 1).join("/"))} className="hover:text-ink">
                {c}
              </button>
            </span>
          ))}
        </nav>
      )}
      <ul className="hidden space-y-px lg:block">
        {row("", "All footage", 0)}
        {folders.map((f) => row(f, f.split("/").pop()!, f.split("/").length - 1))}
      </ul>
      <select
        value={current}
        onChange={(e) => onPick(e.target.value)}
        className="h-9 w-full rounded-lg border border-line-strong bg-surface-2 px-2 text-base text-ink [color-scheme:dark] sm:text-[13px] lg:hidden"
      >
        <option value="">All footage ({items.length})</option>
        {folders.map((f) => (
          <option key={f} value={f}>
            {f} ({count(f)})
          </option>
        ))}
      </select>
      {adding ? (
        <input
          autoFocus
          placeholder={current ? `New folder in ${current.split("/").pop()}` : "Folder name"}
          onBlur={async (e) => {
            setAdding(false);
            const path = await addFolder(e.target.value, current);
            if (path) onPick(path);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setAdding(false);
          }}
          className="mt-2 h-8 w-full rounded-md border border-line-strong bg-surface-2 px-2 text-base text-ink placeholder:text-ghost focus:outline-none sm:text-[13px]"
        />
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="mt-2 flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-faint hover:bg-surface-2 hover:text-ink"
        >
          <FolderPlus className="size-4" /> New folder
        </button>
      )}
    </aside>
  );
}

function Card({
  item,
  onOpen,
  picking,
  picked,
  onPick,
}: {
  item: Footage;
  onOpen: (at?: number) => void;
  picking: boolean;
  picked: boolean;
  onPick: (run: boolean) => void;
}) {
  const job = useLibrary((s) => s.jobs[item.id]);
  const status = statusOf(item, job);
  const portrait = (item.height ?? 0) > (item.width ?? 1);
  // Clicking while scrubbing opens the video at that moment.
  const scrubAt = useRef<number | null>(null);
  return (
    // The menu sits beside the card's button, not in it: a button can't hold
    // another, and the card clips its corners, which would cut the menu off.
    // self-start: as a grid item the wrapper would stretch to the row's tallest
    // (portrait) card and leave the ⋯ floating below a shorter one.
    <div className="group/card relative self-start" data-library-card={item.name} data-picked={picked || undefined}>
      <button
        onClick={(e) => (picking ? onPick(e.shiftKey) : onOpen(scrubAt.current ?? undefined))}
        aria-pressed={picking ? picked : undefined}
        draggable={!picking}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/footage-id", item.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        className={cx(
          "group block w-full overflow-hidden rounded-xl border bg-surface text-left transition-colors",
          picked ? "border-white ring-1 ring-white" : "border-line hover:border-line-strong",
        )}
      >
        <ScrubPoster item={item} className={cx("w-full", portrait ? "aspect-[4/5]" : "aspect-video")} onScrub={(t) => (scrubAt.current = t)}>
          {item.duration ? (
            <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {timecode(item.duration)}
            </span>
          ) : null}
          {status.tone !== "ready" && (
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-2 pb-1.5 pt-6">
              <div
                className={cx(
                  "flex items-center gap-1.5 text-[11px]",
                  status.tone === "error" ? "text-critical-text" : "text-white/85",
                )}
              >
                {status.tone === "busy" && <LoaderCircle className="size-3 animate-spin" />}
                {status.label}
                {status.pct != null && ` ${Math.round(status.pct)}%`}
              </div>
              {status.pct != null && (
                <div className="mt-1 h-0.5 overflow-hidden rounded-full bg-white/15">
                  <div className="h-full bg-white/80 transition-[width]" style={{ width: `${status.pct}%` }} />
                </div>
              )}
            </div>
          )}
        </ScrubPoster>
        <div className="py-2 pl-2.5 pr-9">
          <div className="truncate text-[13px] font-medium text-ink">{item.name}</div>
          <div className="mt-0.5 truncate text-[11px] text-faint">
            {[formatDate(item.recordedAt), item.location?.place].filter(Boolean).join(" · ") || " "}
          </div>
        </div>
      </button>
      {/* The tick: on hover to start picking (shift-click for a run), always there while picking.
          Hidden on touch screens until Select is on, where an invisible one would catch taps. */}
      <button
        onClick={(e) => onPick(e.shiftKey)}
        aria-label={picked ? `Unselect ${item.name}` : `Select ${item.name}`}
        aria-pressed={picked}
        className={cx(
          "absolute right-2 top-2 z-10 grid size-6 place-items-center rounded-full border transition-opacity",
          picked ? "border-white bg-white text-black" : "border-white/80 bg-black/45 text-transparent hover:text-white/80",
          picking ? "opacity-100" : "opacity-0 focus-visible:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:hidden",
        )}
        data-library-card-tick
      >
        <Check className="size-3.5" strokeWidth={3} />
      </button>
      {!picking && <CardMenu item={item} />}
    </div>
  );
}

/**
 * Along the bottom while picking: how many, all or none, and Delete, asked
 * once more in place. Deletes four at a time with a count; any that fail stay
 * picked with the reason, so Delete can be pressed again.
 */
function SelectionBar({
  chosen,
  total,
  onAll,
  onLeft,
  onDone,
}: {
  chosen: string[];
  total: number;
  onAll: () => void;
  onLeft: (ids: string[]) => void;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState("");
  const deleting = done !== null;
  const n = chosen.length;
  const videos = (k: number) => `${k} video${k === 1 ? "" : "s"}`;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !deleting && onDone();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [deleting, onDone]);
  const run = async () => {
    const ids = chosen;
    setAsking(false);
    setError("");
    setDone(0);
    const failed = await deleteMany(ids, setDone);
    setDone(null);
    if (!failed.length) return onDone();
    onLeft(failed.map((f) => f.id));
    setError(`Couldn't delete ${videos(failed.length)}: ${failed[0].error}`);
  };
  return (
    <div
      className="fixed inset-x-4 bottom-4 z-30 mx-auto flex max-w-xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-line-strong bg-surface-2/95 px-3 py-2 shadow-2xl shadow-black/50 backdrop-blur"
      role="toolbar"
      aria-label="Selected videos"
      data-library-selection
    >
      {deleting ? (
        <p className="flex h-8 items-center gap-2 text-xs text-muted" data-library-selection-progress>
          <LoaderCircle className="size-3.5 animate-spin" /> Deleting {done} of {n}…
        </p>
      ) : asking ? (
        <>
          <p className="text-xs text-muted">Delete {videos(n)} for everyone? Their files and labels go too.</p>
          <div className="ml-auto flex gap-1.5">
            <button
              onClick={run}
              className="h-8 rounded-md bg-critical/15 px-3 text-xs font-medium text-critical-text hover:bg-critical/25"
              data-library-selection-confirm
            >
              Delete {n}
            </button>
            <button onClick={() => setAsking(false)} className="h-8 rounded-md px-2.5 text-xs text-faint hover:bg-surface-3 hover:text-ink">
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <span className="text-xs font-medium text-ink" data-library-selection-count>
            {n} selected
          </span>
          <button onClick={onAll} className="h-8 rounded-md px-2 text-xs text-muted hover:bg-surface-3 hover:text-ink" data-library-select-all>
            {n === total ? "Select none" : `Select all ${total}`}
          </button>
          <div className="ml-auto flex gap-1.5">
            <button
              onClick={() => setAsking(true)}
              disabled={!n}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-critical-text hover:bg-critical/10 disabled:opacity-40 disabled:hover:bg-transparent"
              data-library-selection-delete
            >
              <Trash2 className="size-3.5" /> Delete
            </button>
            <button
              onClick={onDone}
              aria-label="Stop selecting"
              className="grid size-8 place-items-center rounded-md text-faint hover:bg-surface-3 hover:text-ink"
              data-library-selection-done
            >
              <X className="size-4" />
            </button>
          </div>
        </>
      )}
      {error && !deleting && (
        <p className="w-full text-[11px] text-critical-text" data-library-selection-error>
          {error}
        </p>
      )}
    </div>
  );
}

/** The ⋯ under a video's thumbnail: Delete, asked once more before it goes (file, labels and all, for everyone). */
function CardMenu({ item }: { item: Footage }) {
  const job = useLibrary((s) => s.jobs[item.id]);
  // Waiting its turn to upload from this tab: it can be moved to the front.
  const canGoNext = !item.uploaded && job?.stage === "queued" && !job.next && inLineToUpload(item.id);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="absolute bottom-2 right-1.5">
      <button
        onClick={() => {
          setError("");
          setAsking(false);
          setOpen((o) => !o);
        }}
        aria-label={`More for ${item.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx(
          "grid size-7 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-ink",
          open && "bg-surface-3 text-ink",
        )}
        data-library-card-menu
      >
        <Ellipsis className="size-4" />
      </button>
      {open && (
        // Opens upward, over the card itself, so the last row never runs off the page.
        <div
          role="menu"
          className="absolute bottom-full right-0 z-20 mb-1 w-max rounded-lg border border-line-strong bg-surface-2 p-1 shadow-xl shadow-black/40"
        >
          {asking ? (
            // Asked in place (no browser dialog: the claude.ai copy can't show one),
            // stacked so it fits a phone's narrow card.
            <div className="w-40 px-1.5 pb-1 pt-1.5">
              <p className="text-xs text-muted">Delete this video for everyone?</p>
              <div className="mt-2 flex gap-1.5">
                <button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await deleteFootage(item.id);
                    } catch (e) {
                      setError((e as Error).message || "Couldn't delete it.");
                      setBusy(false);
                    }
                  }}
                  className="h-7 flex-1 rounded-md bg-critical/15 px-2 text-xs font-medium text-critical-text hover:bg-critical/25 disabled:opacity-50"
                  data-library-card-delete-confirm
                >
                  {busy ? "Deleting…" : "Delete"}
                </button>
                <button onClick={() => setAsking(false)} className="h-7 flex-1 rounded-md px-2 text-xs text-faint hover:bg-surface-3 hover:text-ink">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              {canGoNext && (
                // Smallest go first, which leaves a long, important video for last unless it's moved up.
                <button
                  role="menuitem"
                  onClick={() => {
                    uploadNext(item.id);
                    setOpen(false);
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-xs font-medium text-muted hover:bg-surface-3 hover:text-ink"
                  data-library-card-next
                >
                  <Upload className="size-3.5" /> Upload this next
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => setAsking(true)}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-xs font-medium text-critical-text hover:bg-critical/10"
                data-library-card-delete
              >
                <Trash2 className="size-3.5" /> Delete
              </button>
            </>
          )}
          {error && <p className="px-2.5 pb-1.5 pt-1 text-[11px] text-critical-text">{error}</p>}
        </div>
      )}
    </div>
  );
}
