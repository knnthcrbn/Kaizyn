"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, CornerUpLeft, ExternalLink, Pencil, Play, Plus, RotateCcw, Smartphone, Star, Trash2, X } from "lucide-react";
import { DueDate } from "@/components/DueDate";
import { Modal } from "@/components/Modal";
import { FieldLabel } from "@/components/plan/bits";
import { ConnectDialog } from "@/components/requests/ConnectDialog";
import { Badge, Button, ConfirmAction, Empty, PageHeader, Segmented, cx, inputCls, selectCls } from "@/components/ui";
import { loadLibrary, useLibrary } from "@/lib/footage/library";
import { IN_CLAUDE } from "@/lib/platform";
import {
  REQUEST_STATUS,
  addRenditions,
  addRequest,
  askChanges,
  deleteRequest,
  finishRequest,
  isOpen,
  linksIn,
  renditionsOf,
  reopenRequest,
  requestName,
  sendBack,
  shortLink,
  sortRequests,
  startRequest,
  updateRendition,
} from "@/lib/requests";
import { useHub } from "@/lib/store";
import type { EditRequest, Rendition } from "@/lib/types";

type View = "open" | "done" | "all";
type Moved = (to: "open" | "done") => void;

export default function RequestsPage() {
  const requests = useHub((s) => s.requests);
  const [view, setView] = useState<View>("open");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [connecting, setConnecting] = useState(false);
  // A card that just left this list (finished, or sent back) says where it went,
  // or it would look like the click did nothing.
  const [moved, setMoved] = useState<{ name: string; to: "open" | "done" } | null>(null);
  const onMoved = (r: EditRequest, to: "open" | "done") => {
    if (view !== "all" && view !== to) setMoved({ name: requestName(r), to });
  };

  useEffect(() => {
    void loadLibrary();
  }, []);

  const open = requests.filter(isOpen).length;
  const shown = sortRequests(requests.filter((r) => (view === "all" ? true : view === "open" ? isOpen(r) : !isOpen(r))));

  return (
    <div>
      <PageHeader
        title="Edit requests"
        description="Post a reel or edit to copy and say what you want from it. The editor works down the list and adds his versions to the card, so nothing gets buried in a chat."
        actions={
          <>
            {/* The claude.ai copy has no server for a connector or a ping to reach. */}
            {!IN_CLAUDE && (
              <Button onClick={() => setConnecting(true)} title="Add requests from Claude on your phone, and ping Discord" data-requests-connect>
                <Smartphone className="size-3.5" /> Connect
              </Button>
            )}
            <Button variant="primary" onClick={() => setEditing("new")} data-requests-new>
              <Plus className="size-3.5" /> New request
            </Button>
          </>
        }
      />

      <div className="mb-4">
        <Segmented
          value={view}
          onChange={(v) => {
            setView(v);
            setMoved(null);
          }}
          options={[
            { value: "open", label: `Open${open ? ` · ${open}` : ""}` },
            { value: "done", label: `Done${requests.length - open ? ` · ${requests.length - open}` : ""}` },
            { value: "all", label: "All" },
          ]}
        />
      </div>

      {moved && (
        <div className="mb-3 flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-muted" data-requests-moved>
          <span className="min-w-0 flex-1 truncate">
            <span className="text-ink">{moved.name}</span> {moved.to === "done" ? "is done and moved to Done." : "went back to Open."}
          </span>
          <button
            onClick={() => {
              setView(moved.to);
              setMoved(null);
            }}
            className="font-medium text-ink hover:underline"
          >
            Show
          </button>
          <button onClick={() => setMoved(null)} className="rounded p-0.5 text-faint hover:text-ink" aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {shown.length ? (
        <div className="space-y-3" data-requests>
          {shown.map((r) => (
            <RequestCard key={r.id} request={r} onEdit={() => setEditing(r.id)} onMoved={(to) => onMoved(r, to)} />
          ))}
        </div>
      ) : (
        <Empty>
          {requests.length === 0 ? (
            <>
              <p className="text-[13px] text-muted">No edit requests yet.</p>
              <p className="mt-1">Seen an edit you want copied? Press New request, paste the link and say what to take from it.</p>
            </>
          ) : view === "open" ? (
            <p className="text-[13px] text-muted">Nothing waiting. Every request is done.</p>
          ) : (
            <p className="text-[13px] text-muted">Nothing finished yet.</p>
          )}
        </Empty>
      )}

      {editing && <RequestDialog id={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {connecting && <ConnectDialog onClose={() => setConnecting(false)} />}
    </div>
  );
}

function RequestCard({ request: r, onEdit, onMoved }: { request: EditRequest; onEdit: () => void; onMoved: Moved }) {
  const all = useHub((s) => s.renditions);
  const cards = useHub((s) => s.items);
  const openItem = useHub((s) => s.openItem);
  const footage = useLibrary((s) => (r.footageId ? s.items[r.footageId] : undefined));
  const versions = renditionsOf(all, r.id);
  const card = r.cardId ? cards.find((c) => c.id === r.cardId) : undefined;
  const st = REQUEST_STATUS[r.status];
  const [asking, setAsking] = useState(false);

  return (
    <article className="rounded-xl border border-line bg-surface" data-request={r.id} data-status={r.status}>
      <div className="space-y-3 p-4">
        <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <Badge tone={st.tone}>{st.label}</Badge>
          {/* The basis pushes the date and count onto their own line on a phone, not the name off it. */}
          <h2 className="min-w-0 flex-1 basis-48 truncate text-[13px] font-medium text-ink">{requestName(r)}</h2>
          <span className="flex items-center gap-3">
            {r.due && isOpen(r) && <DueDate date={r.due} />}
            <span className="text-xs tabular-nums text-faint" data-request-count>
              {/* Past the number asked (fixes after changes), "5 of 3" would read like a mistake. */}
              {r.versionsWanted && versions.length <= r.versionsWanted
                ? `${versions.length} of ${r.versionsWanted} version${r.versionsWanted === 1 ? "" : "s"}`
                : `${versions.length} version${versions.length === 1 ? "" : "s"}`}
            </span>
            <button onClick={onEdit} className="rounded-md p-1 text-faint hover:bg-surface-3 hover:text-ink" aria-label="Edit request" data-request-edit>
              <Pencil className="size-3.5" />
            </button>
          </span>
        </header>

        {r.refs.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {r.refs.map((u) => (
              <li key={u} className="min-w-0 max-w-full">
                <a
                  href={u}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 py-1 text-xs text-ink hover:bg-surface-3"
                >
                  <ExternalLink className="size-3 shrink-0 text-faint" />
                  <span className="truncate">{shortLink(u)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}

        {r.brief && <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{r.brief}</p>}

        {(footage || card) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
            {footage && (
              <span className="min-w-0 truncate">
                Footage:{" "}
                <Link href={`/library?v=${footage.id}`} className="text-ink hover:underline">
                  {footage.name}
                </Link>
              </span>
            )}
            {card && (
              <span className="min-w-0 truncate">
                Card:{" "}
                <button onClick={() => openItem(card.id)} className="text-ink hover:underline">
                  {card.title}
                </button>
              </span>
            )}
          </div>
        )}

        {r.status === "changes" && r.feedback && (
          <p className="rounded-lg border border-critical/30 bg-critical/10 px-3 py-2 text-xs leading-relaxed text-critical-text" data-request-feedback>
            <span className="font-medium">Changes:</span> {r.feedback}
          </p>
        )}

        <Versions request={r} versions={versions} onMoved={onMoved} />

        <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {r.status === "new" && (
            <Button size="sm" onClick={() => startRequest(r.id)} data-request-start>
              <Play className="size-3" /> Start
            </Button>
          )}
          {r.status !== "done" && versions.length > 0 && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                finishRequest(r.id);
                onMoved("done");
              }}
              data-request-done
            >
              <Check className="size-3" /> Mark done
            </Button>
          )}
          {r.status === "done" && !asking && (
            <>
              <Button size="sm" onClick={() => setAsking(true)} data-request-ask>
                <CornerUpLeft className="size-3" /> Ask for changes
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  reopenRequest(r.id);
                  onMoved("open");
                }}
              >
                <RotateCcw className="size-3" /> Reopen
              </Button>
            </>
          )}
          {asking && (
            <NoteForm
              placeholder="What should change? (none of them, or all of them)"
              cta="Send back"
              onCancel={() => setAsking(false)}
              onSend={(note) => {
                askChanges(r.id, note);
                setAsking(false);
                onMoved("open");
              }}
            />
          )}
          {!asking && (
            <span className="ml-auto">
              <ConfirmAction
                question="Delete this request and its versions?"
                onConfirm={() => deleteRequest(r.id)}
                title="Delete request"
                className="grid size-7 place-items-center rounded-md text-ghost hover:text-critical-text"
              >
                <Trash2 className="size-3.5" />
              </ConfirmAction>
            </span>
          )}
        </footer>
      </div>
    </article>
  );
}

function Versions({ request: r, versions, onMoved }: { request: EditRequest; versions: Rendition[]; onMoved: Moved }) {
  const [link, setLink] = useState("");
  const [label, setLabel] = useState("");
  const found = useMemo(() => linksIn(link), [link]);

  const add = () => {
    // Several links pasted at once (V1 to V5 in one message) become one version each.
    const urls = found.length ? found : link.trim() ? [link.trim()] : [];
    if (addRenditions(r.id, urls, label)) onMoved("done");
    setLink("");
    setLabel("");
  };

  return (
    <div className="space-y-2">
      {versions.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line" data-versions>
          {versions.map((v, i) => (
            <VersionRow key={v.id} v={v} n={i + 1} onMoved={onMoved} />
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder={versions.length ? "Add another version: paste its link (or several)" : "Done one? Paste the link to each version (or several at once)"}
          className={cx(inputCls, "min-w-0 flex-1")}
          data-version-link
        />
        {found.length <= 1 && (
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional)" className={cx(inputCls, "sm:w-40")} data-version-label />
        )}
        <Button type="submit" disabled={!link.trim()} data-version-add>
          <Plus className="size-3.5" /> {found.length > 1 ? `Add ${found.length}` : "Add"}
        </Button>
      </form>
    </div>
  );
}

function VersionRow({ v, n, onMoved }: { v: Rendition; n: number; onMoved: Moved }) {
  const [asking, setAsking] = useState(false);
  return (
    <li className="space-y-1.5 px-3 py-2" data-version={v.id}>
      {/* On a phone the buttons go under the link, so the link keeps the width. */}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="w-6 shrink-0 text-xs font-medium tabular-nums text-faint">V{n}</span>
          <a
            href={v.url}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-ink hover:underline"
          >
            <ExternalLink className="size-3 shrink-0 text-faint" />
            <span className="truncate">{v.label ? `${v.label} · ${shortLink(v.url)}` : shortLink(v.url)}</span>
          </a>
          {v.picked && <Badge tone="good">Using this</Badge>}
        </span>
        <span className="-ml-2.5 flex items-center gap-1 pl-8 sm:ml-0 sm:pl-0">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => updateRendition(v.id, { picked: !v.picked, ...(v.picked ? {} : { feedback: undefined }) })}
            aria-pressed={!!v.picked}
            data-version-pick
          >
            <Star className={cx("size-3", v.picked && "fill-current text-warning")} /> {v.picked ? "Unpick" : "Use this"}
          </Button>
          {!asking && (
            <Button size="sm" variant="ghost" onClick={() => setAsking(true)} data-version-back>
              <CornerUpLeft className="size-3" /> Send back
            </Button>
          )}
          <ConfirmAction
            question="Remove?"
            confirmLabel="Remove"
            onConfirm={() => useHub.getState().deleteRecord("renditions", v.id)}
            title="Remove version"
            className="grid size-7 place-items-center rounded-md text-ghost hover:text-critical-text"
          >
            <Trash2 className="size-3.5" />
          </ConfirmAction>
        </span>
      </div>
      {v.feedback && !asking && <p className="pl-8 text-xs leading-relaxed text-critical-text">Change: {v.feedback}</p>}
      {asking && (
        <div className="pl-8">
          <NoteForm
            placeholder={`What should change on V${n}?`}
            cta="Send back"
            initial={v.feedback ?? ""}
            onCancel={() => setAsking(false)}
            onSend={(note) => {
              sendBack(v, note);
              setAsking(false);
              onMoved("open");
            }}
          />
        </div>
      )}
    </li>
  );
}

function NoteForm({
  placeholder,
  cta,
  initial = "",
  onSend,
  onCancel,
}: {
  placeholder: string;
  cta: string;
  initial?: string;
  onSend: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState(initial);
  return (
    <form
      className="flex w-full flex-col gap-2 sm:flex-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (note.trim()) onSend(note);
      }}
    >
      <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={placeholder} className={cx(inputCls, "min-w-0 flex-1")} data-note />
      <div className="flex gap-2">
        <Button type="submit" size="md" variant="primary" disabled={!note.trim()} data-note-send>
          {cta}
        </Button>
        <Button type="button" size="md" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RequestDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const existing = useHub((s) => (id ? s.requests.find((r) => r.id === id) : undefined));
  const cards = useHub((s) => s.items);
  const footageMap = useLibrary((s) => s.items);
  const videos = useMemo(
    () =>
      Object.values(footageMap)
        .filter((f) => f.uploaded)
        .sort((a, b) => b.createdAt - a.createdAt),
    [footageMap],
  );
  const [refs, setRefs] = useState((existing?.refs ?? []).join("\n"));
  const [brief, setBrief] = useState(existing?.brief ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [footageId, setFootageId] = useState(existing?.footageId ?? "");
  const [cardId, setCardId] = useState(existing?.cardId ?? "");
  const [due, setDue] = useState(existing?.due ?? "");
  const [wanted, setWanted] = useState(existing?.versionsWanted ? String(existing.versionsWanted) : "");
  const links = linksIn(refs);
  const canSave = links.length > 0 || brief.trim().length > 0;

  const save = () => {
    const n = Math.round(Number(wanted));
    const fields = {
      title: title.trim(),
      refs: links,
      brief: brief.trim(),
      footageId: footageId || undefined,
      cardId: cardId || undefined,
      due: due || undefined,
      versionsWanted: n >= 1 ? Math.min(n, 20) : undefined,
    };
    if (existing) useHub.getState().updateRecord("requests", existing.id, fields);
    else addRequest(fields);
    onClose();
  };

  return (
    <Modal title={existing ? "Edit request" : "New edit request"} onClose={onClose}>
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) save();
        }}
        data-request-dialog
      >
        <label className="block">
          <FieldLabel>Link to copy</FieldLabel>
          <textarea
            autoFocus
            value={refs}
            onChange={(e) => setRefs(e.target.value)}
            rows={2}
            placeholder="https://www.instagram.com/reel/… (paste one or more, even a whole message)"
            className={cx(inputCls, "resize-y")}
            data-request-refs
          />
          {refs.trim() && (
            <span className="mt-1 block text-xs text-faint">
              {links.length ? `${links.length} link${links.length === 1 ? "" : "s"} found` : "No link found yet"}
            </span>
          )}
        </label>
        <label className="block">
          <FieldLabel>What to copy</FieldLabel>
          <textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            rows={4}
            placeholder="The fast zoom cuts, the caption style, the pacing… and anything else he should know."
            className={cx(inputCls, "resize-y")}
            data-request-brief
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <FieldLabel>Name (optional)</FieldLabel>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Zoom-cut talking head" className={inputCls} data-request-title />
          </label>
          <label className="block">
            <FieldLabel>Our video to cut (optional)</FieldLabel>
            <select value={footageId} onChange={(e) => setFootageId(e.target.value)} className={cx(selectCls, "h-[38px] w-full")} data-request-footage>
              <option value="">None</option>
              {videos.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.folder ? `${f.folder} › ` : ""}
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <FieldLabel>Due (optional)</FieldLabel>
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={cx(inputCls, "[color-scheme:dark]")} data-request-due />
          </label>
          <label className="block">
            <FieldLabel>Versions wanted (optional)</FieldLabel>
            <input
              type="number"
              min={1}
              max={20}
              inputMode="numeric"
              value={wanted}
              onChange={(e) => setWanted(e.target.value)}
              placeholder="5"
              className={inputCls}
              data-request-wanted
            />
          </label>
          <label className="block sm:col-span-2">
            <FieldLabel>Card (optional)</FieldLabel>
            <select value={cardId} onChange={(e) => setCardId(e.target.value)} className={cx(selectCls, "h-[38px] w-full")}>
              <option value="">None</option>
              {cards
                .filter((c) => c.stage !== "analysed")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-faint">With a number of versions set, the request marks itself done when the last one is added.</p>
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!canSave} data-request-save>
            {existing ? "Save" : "Post request"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
