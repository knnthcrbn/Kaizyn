// The parts of edit requests that are just about the records, with no store:
// the browser (lib/requests.ts) and the server (the Claude connector and the
// Discord ping, lib/requestsServer.ts) word and order them the same way.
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
