"use client";

// Edit requests: "make one like this" for the editor, with his versions handed
// in on the same card. Screens go through these so the status always follows
// what happened (a version added starts the work, the last one asked for
// finishes it, a note sends it back).
import { useHub } from "./store";
import type { EditRequest, Rendition, RequestStatus } from "./types";

export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: "neutral" | "good" | "warning" | "brand" | "critical" }> = {
  new: { label: "New", tone: "brand" },
  working: { label: "In progress", tone: "warning" },
  changes: { label: "Changes asked", tone: "critical" },
  done: { label: "Done", tone: "good" },
};

/** Waiting on the editor. */
export const isOpen = (r: EditRequest) => r.status !== "done";

/** A link as people read it: "instagram.com/reel/C9x…". */
export function shortLink(url: string) {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

/** Pulls the links out of whatever was pasted (one a line, or a Discord message). */
export function linksIn(text: string) {
  const found = text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  return [...new Set(found.map((u) => u.replace(/[.,;!?]+$/, "")))];
}

export const requestName = (r: EditRequest) =>
  r.title.trim() || r.brief.trim().split("\n")[0].slice(0, 80) || (r.refs[0] ? shortLink(r.refs[0]) : "Edit request");

/** Its versions, oldest first, so V1 stays V1. */
export const renditionsOf = (all: Rendition[], requestId: string) =>
  all.filter((x) => x.requestId === requestId).sort((a, b) => a.createdAt - b.createdAt);

/**
 * Open work first (sent back, then overdue and due soonest, then oldest so
 * nothing sits at the bottom forever), finished work newest first.
 */
export function sortRequests(list: EditRequest[]) {
  const rank: Record<RequestStatus, number> = { changes: 0, new: 1, working: 1, done: 2 };
  return [...list].sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
    if (a.status === "done") return b.statusAt - a.statusAt;
    if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
    if (a.due !== b.due) return a.due ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
}

const setStatus = (id: string, status: RequestStatus, extra: Partial<EditRequest> = {}) =>
  useHub
    .getState()
    .updateRecord("requests", id, (r) => (r.status === status && !Object.keys(extra).length ? {} : { status, statusAt: Date.now(), ...extra }));

export function addRequest(r: Omit<EditRequest, "id" | "createdAt" | "updatedAt" | "status" | "statusAt">) {
  return useHub.getState().addRecord("requests", { ...r, status: "new", statusAt: Date.now() });
}

export const startRequest = (id: string) => setStatus(id, "working");

/** Handed in: done, and any note asking for changes has been answered. */
export const finishRequest = (id: string) => setStatus(id, "done", { feedback: undefined });

export const reopenRequest = (id: string) => setStatus(id, "working");

/** Sent back with a note on the whole request. */
export const askChanges = (id: string, note: string) => setStatus(id, "changes", { feedback: note.trim() || undefined });

/**
 * Adds his versions (several when he pastes V1 to V5 at once). The one that
 * reaches the number asked for finishes the request, on first delivery only:
 * a fix after "changes asked" is handed in with Mark done once it's all fixed.
 * True when it finished, so the screen can say where the card went.
 */
export function addRenditions(requestId: string, urls: string[], label = "") {
  const hub = useHub.getState();
  const req = hub.requests.find((r) => r.id === requestId);
  if (!req || !urls.length) return false;
  const before = renditionsOf(hub.renditions, requestId).length;
  const ids = hub.addRecords(
    "renditions",
    urls.map((url) => ({ requestId, url: url.trim(), label: (urls.length === 1 && label.trim()) || undefined })),
  );
  // Added in the same millisecond, they'd number in any order: a millisecond
  // apart, V1 is the first link pasted on every device.
  const base = Date.now();
  useHub.setState((s) => ({
    renditions: s.renditions.map((x) => {
      const i = ids.indexOf(x.id);
      return i < 0 ? x : { ...x, createdAt: base + i, updatedAt: base + i };
    }),
  }));
  const after = before + urls.length;
  const wanted = req.versionsWanted;
  if (wanted && before < wanted && after >= wanted && (req.status === "new" || req.status === "working")) {
    finishRequest(requestId);
    return true;
  }
  if (req.status === "new") startRequest(requestId);
  return false;
}

export const updateRendition = (id: string, patch: Partial<Rendition>) => useHub.getState().updateRecord("renditions", id, patch);

/** Sends one version back: its note sits on it, and the request goes back in his queue. */
export function sendBack(rendition: Rendition, note: string) {
  updateRendition(rendition.id, { feedback: note.trim() || undefined, picked: false });
  setStatus(rendition.requestId, "changes");
}

export function deleteRequest(id: string) {
  const hub = useHub.getState();
  for (const x of hub.renditions) if (x.requestId === id) hub.deleteRecord("renditions", x.id);
  hub.deleteRecord("requests", id);
}
