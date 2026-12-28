"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, Eye, LoaderCircle, Pencil, RotateCcw, Search, Trash2, Upload, X } from "lucide-react";
import { LutPreview } from "@/components/luts/Preview";
import { Modal } from "@/components/Modal";
import { FieldLabel } from "@/components/plan/bits";
import { formatBytes, formatDate } from "@/components/library/shared";
import { pickedFromDrop } from "@/components/library/drop";
import { Badge, Button, ConfirmAction, Empty, PageHeader, cx, inputCls } from "@/components/ui";
import { downloadUrl } from "@/lib/footage/api";
import {
  COMMON_PROFILES,
  addLuts,
  cubeLabel,
  deleteLut,
  dismissUpload,
  formatLabel,
  isCube,
  looksLikeLut,
  retryUpload,
  useLutUploads,
  type LutUpload,
} from "@/lib/luts";
import { IN_CLAUDE } from "@/lib/platform";
import { useHub } from "@/lib/store";
import type { Lut } from "@/lib/types";

const DESCRIPTION =
  "The team's colour LUTs, ready to download into Premiere, Resolve, Final Cut or CapCut. Drop in .cube, .3dl, .look or .xmp files, or a .zip pack, and say what footage each one is for.";

export default function LutsPage() {
  if (IN_CLAUDE) {
    return <PageHeader title="LUTs" description="The LUT library keeps files for the whole team, so it runs in the hosted hub, not this claude.ai copy." />;
  }
  return <Luts />;
}

function Luts() {
  const luts = useHub((s) => s.luts);
  const uploads = useLutUploads((s) => s.list);
  const [profile, setProfile] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const dialogOpen = useRef(false);
  useEffect(() => {
    dialogOpen.current = !!(editing || previewing);
  }, [editing, previewing]);

  const add = (files: File[]) => {
    if (!files.length) return;
    setSkipped(addLuts(files).map((f) => f.name));
  };

  // Drops are caught on the whole window, not just this page's box: a file let
  // go beside the cards would otherwise open in the tab (or download) instead.
  // Not while a dialog is open, so a still dropped on the preview isn't taken for a LUT.
  useEffect(() => {
    // dragenter/leave fire for every element the pointer crosses; counting them keeps the overlay from flickering.
    let depth = 0;
    const files = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => {
      if (!files(e) || dialogOpen.current) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (files(e)) e.preventDefault();
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = async (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (dialogOpen.current) return;
      const picked = await pickedFromDrop(e.dataTransfer!);
      // A dropped folder also holds read-me files and preview stills: from
      // folders only the LUT formats, files dropped loose all go in.
      const list = picked.filter((p) => !p.dir || looksLikeLut(p.file.name)).map((p) => p.file);
      if (list.length) setSkipped(addLuts(list).map((f) => f.name));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // Profiles in use, most LUTs first, for the filter.
  const profiles = useMemo(() => {
    const n = new Map<string, number>();
    for (const l of luts) if (l.profile) n.set(l.profile, (n.get(l.profile) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [luts]);
  const activeProfile = profile && profiles.some(([p]) => p === profile) ? profile : null;

  const q = query.trim().toLowerCase();
  const shown = luts
    .filter((l) => !activeProfile || l.profile === activeProfile)
    .filter((l) => !q || [l.name, l.notes, l.profile ?? "", l.file.name].some((t) => t.toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt - a.createdAt);
  const editingLut = editing ? luts.find((l) => l.id === editing) : undefined;
  const previewLut = previewing ? luts.find((l) => l.id === previewing) : undefined;

  return (
    <div data-luts-page>
      <PageHeader
        title="LUTs"
        description={DESCRIPTION}
        actions={
          <Button variant="primary" onClick={() => picker.current?.click()} data-luts-upload>
            <Upload className="size-3.5" /> Upload LUTs
          </Button>
        }
      />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
        data-luts-input
      />

      {(profiles.length > 1 || luts.length >= 6) && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {profiles.length > 1 && (
            <div className="flex flex-wrap gap-1.5" data-luts-profiles>
              <Chip on={!activeProfile} onClick={() => setProfile(null)}>
                All · {luts.length}
              </Chip>
              {profiles.map(([p, n]) => (
                <Chip key={p} on={activeProfile === p} onClick={() => setProfile(activeProfile === p ? null : p)}>
                  {p} · {n}
                </Chip>
              ))}
            </div>
          )}
          {luts.length >= 6 && (
            <label className="relative ml-auto w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ghost" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search LUTs" className={cx(inputCls, "h-8 py-1 pl-8")} data-luts-search />
            </label>
          )}
        </div>
      )}

      {skipped.length > 0 && (
        <div className="mb-3 flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-muted" data-luts-skipped>
          <span className="min-w-0 flex-1">
            Already in the library, so skipped: <span className="text-ink">{skipped.slice(0, 3).join(", ")}</span>
            {skipped.length > 3 ? ` and ${skipped.length - 3} more` : ""}.
          </span>
          <button onClick={() => setSkipped([])} className="rounded p-0.5 text-faint hover:text-ink" aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {uploads.length > 0 && (
        <ul className="mb-3 divide-y divide-line rounded-xl border border-line bg-surface" data-luts-uploads>
          {uploads.map((u) => (
            <UploadRow key={u.key} u={u} />
          ))}
        </ul>
      )}

      {shown.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-luts>
          {shown.map((l) => (
            <LutCard key={l.id} lut={l} onEdit={() => setEditing(l.id)} onPreview={() => setPreviewing(l.id)} />
          ))}
        </div>
      ) : luts.length && !uploads.length ? (
        <Empty>
          <p className="text-[13px] text-muted">No LUTs match.</p>
        </Empty>
      ) : (
        !uploads.length && (
          <button onClick={() => picker.current?.click()} className="block w-full" data-luts-empty>
            <Empty>
              <Upload className="mx-auto mb-2 size-5 text-ghost" />
              <p className="text-[13px] text-muted">No LUTs yet.</p>
              <p className="mt-1">Drop LUT files (or a folder of them) anywhere on this page, or click to pick them.</p>
            </Empty>
          </button>
        )
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-black/50 backdrop-blur-[1px]">
          <div className="rounded-xl border border-dashed border-white/40 bg-surface px-8 py-6 text-center">
            <Upload className="mx-auto mb-2 size-5 text-muted" />
            <p className="text-[13px] text-ink">Drop to add to the LUT library</p>
            <p className="mt-0.5 text-xs text-faint">Every file, or the LUTs in a folder</p>
          </div>
        </div>
      )}

      {editingLut && <EditDialog lut={editingLut} profiles={profiles.map(([p]) => p)} onClose={() => setEditing(null)} />}
      {previewLut && <LutPreview lut={previewLut} onClose={() => setPreviewing(null)} />}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={cx(
        "h-7 rounded-md border px-2.5 text-xs font-medium transition-colors",
        on ? "border-line-strong bg-surface-3 text-ink" : "border-line text-faint hover:text-muted",
      )}
    >
      {children}
    </button>
  );
}

function UploadRow({ u }: { u: LutUpload }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2.5" data-lut-upload>
      {u.error ? <X className="size-3.5 shrink-0 text-critical-text" /> : <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{u.file.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-faint">{u.error ? formatBytes(u.file.size) : `${Math.round(u.pct)}%`}</span>
        </div>
        {u.error ? (
          <p className="mt-0.5 text-xs text-critical-text">{u.error}</p>
        ) : (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full bg-muted transition-[width]" style={{ width: `${u.pct}%` }} />
          </div>
        )}
      </div>
      {u.error && (
        <span className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" onClick={() => retryUpload(u.key)}>
            <RotateCcw className="size-3" /> Try again
          </Button>
          <button onClick={() => dismissUpload(u.key)} className="grid size-7 place-items-center rounded-md text-faint hover:text-ink" aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </span>
      )}
    </li>
  );
}

function LutCard({ lut, onEdit, onPreview }: { lut: Lut; onEdit: () => void; onPreview: () => void }) {
  return (
    <article className="flex flex-col rounded-xl border border-line bg-surface" data-lut={lut.id}>
      <div className="flex-1 space-y-2.5 p-4">
        <header className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 break-words text-[13px] font-medium text-ink" data-lut-name>
            {lut.name}
          </h2>
          <button onClick={onEdit} className="-mr-1 -mt-0.5 shrink-0 rounded-md p-1 text-faint hover:bg-surface-3 hover:text-ink" aria-label="Edit LUT" data-lut-edit>
            <Pencil className="size-3.5" />
          </button>
        </header>
        <div className="flex flex-wrap items-center gap-1.5">
          {lut.profile && <Badge>{lut.profile}</Badge>}
          <span className="text-xs text-faint">
            {formatLabel(lut)}
            {lut.cube ? ` · ${cubeLabel(lut.cube)}` : ""} · {formatBytes(lut.file.size)}
          </span>
        </div>
        {lut.notes ? (
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-muted" data-lut-notes>
            {lut.notes}
          </p>
        ) : (
          <button onClick={onEdit} className="text-left text-xs text-ghost hover:text-muted">
            Add a note: what footage it&apos;s for, how strong to use it…
          </button>
        )}
        <p className="truncate text-[11px] text-ghost" title={lut.file.name}>
          {lut.file.name} · added {formatDate(lut.createdAt)}
        </p>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        <a
          href={downloadUrl(lut.file.path, lut.file.name)}
          download={lut.file.name}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-ink px-2.5 text-xs font-medium text-bg hover:bg-white"
          data-lut-download
        >
          <Download className="size-3" /> Download
        </a>
        {isCube(lut) && (
          <Button size="sm" variant="ghost" onClick={onPreview} data-lut-preview-open>
            <Eye className="size-3" /> Preview
          </Button>
        )}
        <span className="ml-auto">
          <ConfirmAction
            question="Delete for everyone?"
            onConfirm={() => void deleteLut(lut)}
            title="Delete LUT"
            className="grid size-7 place-items-center rounded-md text-ghost hover:text-critical-text"
          >
            <Trash2 className="size-3.5" />
          </ConfirmAction>
        </span>
      </footer>
    </article>
  );
}

function EditDialog({ lut, profiles, onClose }: { lut: Lut; profiles: string[]; onClose: () => void }) {
  const [name, setName] = useState(lut.name);
  const [profile, setProfile] = useState(lut.profile ?? "");
  const [notes, setNotes] = useState(lut.notes);
  const options = [...new Set([...profiles, ...COMMON_PROFILES])];

  const save = () => {
    useHub.getState().updateRecord("luts", lut.id, {
      name: name.trim() || lut.name,
      profile: profile.trim() || undefined,
      notes: notes.trim(),
    });
    onClose();
  };

  return (
    <Modal title="Edit LUT" onClose={onClose} className="max-w-lg">
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        data-lut-dialog
      >
        <label className="block">
          <FieldLabel>Name</FieldLabel>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} className={inputCls} data-lut-name-input />
        </label>
        <label className="block">
          <FieldLabel>Camera / log profile (optional)</FieldLabel>
          <input
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
            list="lut-profiles"
            placeholder="S-Log3, Apple Log, Rec.709…"
            className={inputCls}
            data-lut-profile-input
          />
          <datalist id="lut-profiles">
            {options.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </label>
        <label className="block">
          <FieldLabel>Notes (optional)</FieldLabel>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            placeholder="For S-Log3 footage shot at ISO 800. Use at 60%, after the colour-space LUT."
            className={cx(inputCls, "resize-y")}
            data-lut-notes-input
          />
        </label>
        <p className="truncate text-xs text-faint" title={lut.file.name}>
          File: {lut.file.name} · {formatBytes(lut.file.size)}
        </p>
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" data-lut-save>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
