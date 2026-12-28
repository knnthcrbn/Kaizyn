// Edit requests on the server: the Claude connector's door (a key in its link)
// and the Discord ping for the content team (28 Dec 2026). Requests were sent
// to the editor in Discord and got buried; the hub keeps them now, and a ping
// says one is waiting. On a phone, Claude adds them through /api/mcp/<key>,
// so a reel seen while scrolling goes in without opening the hub.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readJSON, writeJSON } from "./footage/store";
import { changeHub, readHub } from "./hubServer";
import type { HubDoc } from "./hubsync";
import { linksIn, renditionsOf, requestName, shortLink } from "./requestText";
import type { EditRequest } from "./types";

/** Never sent to a browser whole: the hub shows the webhook's last few letters only. */
export interface RequestSettings {
  /** The secret in the connector's link. The link is the password, like a clipper's. */
  key?: string;
  /** The content team channel's webhook. */
  webhook?: string;
  /** The editor's Discord user id, mentioned on new and sent-back requests. */
  mention?: string;
  updatedAt?: number;
}

const SETTINGS_PATH = "settings/requests.json";

// Read once per half minute per server copy: every connector call and every
// save with news checks it, and a key that changed lags at most that long.
let cached: { at: number; data: RequestSettings } | null = null;

export async function readSettings(fresh = false) {
  if (!fresh && cached && Date.now() - cached.at < 30_000) return cached.data;
  const data = (await readJSON<RequestSettings>(SETTINGS_PATH)) ?? {};
  cached = { at: Date.now(), data };
  return data;
}

export async function saveSettings(patch: Partial<RequestSettings>) {
  const next: RequestSettings = { ...(await readSettings(true)), ...patch, updatedAt: Date.now() };
  for (const k of Object.keys(next) as (keyof RequestSettings)[]) if (next[k] === undefined || next[k] === "") delete next[k];
  await writeJSON(SETTINGS_PATH, next);
  cached = { at: Date.now(), data: next };
  return next;
}

export const newKey = () => randomBytes(24).toString("base64url");

/** The connector's key, made the first time someone asks for the link. */
export async function connectorKey() {
  const s = await readSettings(true);
  if (s.key) return s.key;
  const key = newKey();
  await saveSettings({ key });
  return key;
}

export async function keyMatches(given: string) {
  const { key } = await readSettings();
  if (!key || !given) return false;
  const a = Buffer.from(key);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What the hub's links point at: the address this request came in on. */
export function originOf(req: Request) {
  const h = req.headers;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return new URL(req.url).origin;
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

// Discord's own webhook links only, so the hub can't be pointed at anything else.
const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;

export function cleanWebhook(url: string) {
  const u = url.trim().replace(/\?.*$/, "");
  if (WEBHOOK_RE.test(u)) return u;
  // Local tests post to a stand-in for Discord.
  if (process.env.WEBHOOK_ALLOW_LOCAL === "1" && /^http:\/\/localhost:\d+\/api\/webhooks\/\d+\/[\w-]+$/.test(u)) return u;
  return null;
}

export const cleanMention = (id: string) => (/^\d{15,22}$/.test(id.trim()) ? id.trim() : null);

/** Posts one message to the channel. True when Discord took it. */
export async function postDiscord(webhook: string, content: string, mention?: string) {
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: content.length > 1990 ? `${content.slice(0, 1985)}…` : content,
      username: "Content Hub",
      // Only the person asked for, never @everyone or a role from a pasted note.
      allowed_mentions: { parse: [], users: mention ? [mention] : [] },
    }),
  });
  // Read it either way: an unread body can hold the request open under Next's fetch.
  const text = await res.text().catch(() => "");
  if (!res.ok) console.error(`[discord] ${res.status} ${text.slice(0, 200)}`);
  return res.ok;
}

type RequestEvent = { kind: "new" | "changes" | "done"; r: EditRequest; notes: string[] };

// A hub put back from a browser after a wipe, or a restore, brings every old
// request back as if new: only what happened in the last little while is news.
const RECENT_MS = 2 * 60 * 60 * 1000;

/** What a save did to the requests that the team should hear about. */
export function requestEvents(before: HubDoc, after: HubDoc, now = Date.now()): RequestEvent[] {
  const was = new Map(before.requests.map((r) => [r.id, r]));
  const wasNote = new Map(before.renditions.map((v) => [v.id, v.feedback]));
  const out: RequestEvent[] = [];
  for (const r of after.requests) {
    const old = was.get(r.id);
    if (!old) {
      if (now - r.createdAt < RECENT_MS) out.push({ kind: "new", r, notes: [] });
      continue;
    }
    if (old.status === r.status || now - r.statusAt > RECENT_MS) continue;
    if (r.status === "changes") {
      // The notes on the versions sent back in this save, numbered as the card shows them.
      const notes = renditionsOf(after.renditions, r.id).flatMap((v, i) =>
        v.feedback && v.feedback !== wasNote.get(v.id) ? [`V${i + 1}: ${v.feedback}`] : [],
      );
      out.push({ kind: "changes", r, notes: r.feedback ? [r.feedback, ...notes] : notes });
    } else if (r.status === "done") out.push({ kind: "done", r, notes: [] });
  }
  return out;
}

const dueLabel = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function message(e: RequestEvent, doc: HubDoc, origin: string, mention?: string) {
  const name = `**${requestName(e.r)}**`;
  const open = `<${origin}/requests>`;
  const at = mention ? `<@${mention}> ` : "";
  if (e.kind === "new") {
    const bits = [
      e.r.versionsWanted ? `${e.r.versionsWanted} version${e.r.versionsWanted === 1 ? "" : "s"}` : "",
      e.r.due ? `due ${dueLabel(e.r.due)}` : "",
    ].filter(Boolean);
    return [
      `${at}📝 New edit request: ${name}${bits.length ? ` (${bits.join(", ")})` : ""}`,
      e.r.brief && e.r.brief !== requestName(e.r) ? e.r.brief.slice(0, 600) : "",
      // Left bare so Discord shows the reel to copy.
      ...e.r.refs.slice(0, 5),
      `Open: ${open}`,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (e.kind === "changes") {
    return [`${at}↩️ Changes asked on ${name}`, ...e.notes.map((n) => `• ${n.slice(0, 300)}`), `Open: ${open}`].join("\n");
  }
  const versions = renditionsOf(doc.renditions, e.r.id);
  return [
    `✅ ${name} is done: ${versions.length} version${versions.length === 1 ? "" : "s"}`,
    ...versions.slice(0, 10).map((v, i) => `V${i + 1}${v.label ? ` (${v.label})` : ""}: <${v.url}>`),
    `Open: ${open}`,
  ].join("\n");
}

/** Tells the content team channel what a save changed. Never throws: a ping is never worth a failed save. */
export async function pingRequests(before: HubDoc, after: HubDoc, origin: string) {
  try {
    const events = requestEvents(before, after);
    if (!events.length) return 0;
    const { webhook, mention } = await readSettings();
    if (!webhook) return 0;
    if (events.length > 5) {
      await postDiscord(webhook, `📝 ${events.length} edit requests changed. Open: <${origin}/requests>`);
      return 1;
    }
    let sent = 0;
    for (const e of events) {
      if (await postDiscord(webhook, message(e, after, origin, e.kind === "done" ? undefined : mention), e.kind === "done" ? undefined : mention)) sent++;
    }
    return sent;
  } catch (err) {
    console.error(`[discord] ${(err as Error).message}`);
    return 0;
  }
}

/** Same id shape as the browser's (store.ts uid). */
const recordId = () => randomBytes(5).toString("hex").slice(0, 8) + Date.now().toString(36).slice(-4);

export interface NewRequestInput {
  links?: string[];
  brief?: string;
  title?: string;
  due?: string;
  versionsWanted?: number;
}

/** Adds a request the way New request does in the hub. A repeat of one added minutes ago comes back as that one. */
export async function addRequestOnServer(input: NewRequestInput) {
  const brief = (input.brief ?? "").trim().slice(0, 4000);
  const links = [...new Set([...(input.links ?? []).flatMap((l) => linksIn(l)), ...linksIn(brief)])].slice(0, 20);
  if (!links.length && !brief) return { error: "Send at least a link or what to copy." } as const;
  const due = input.due && /^\d{4}-\d{2}-\d{2}$/.test(input.due) ? input.due : undefined;
  const n = Math.round(Number(input.versionsWanted));
  const wanted = n >= 1 ? Math.min(n, 20) : undefined;

  // Claude on a phone can send the same thing twice (a retry, a resend).
  const now = Date.now();
  const same = (r: EditRequest) => now - r.createdAt < 10 * 60_000 && r.refs.join() === links.join() && r.brief === brief;
  const existing = (await readHub(true)).requests.find(same);
  if (existing) return { request: existing, repeat: true } as const;

  const request: EditRequest = {
    id: recordId(),
    title: (input.title ?? "").trim().slice(0, 120),
    refs: links,
    brief,
    due,
    versionsWanted: wanted,
    status: "new",
    statusAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const out = await changeHub((doc) => {
    const dup = doc.requests.find(same);
    if (dup) return null;
    return { ops: { upserts: { requests: [request] } }, result: request };
  });
  const got = out.result ?? out.doc.requests.find(same) ?? request;
  return { request: got, repeat: !out.result, before: out.before, doc: out.doc, dueIgnored: !!input.due && !due } as const;
}

/** One line per request for Claude to read back: name, status, due, versions. */
export function describeRequests(doc: HubDoc, which: "open" | "done" | "all", origin: string) {
  const status = { new: "New", working: "In progress", changes: "Changes asked", done: "Done" } as const;
  const list = doc.requests
    .filter((r) => (which === "all" ? true : which === "open" ? r.status !== "done" : r.status === "done"))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 30);
  if (!list.length) return which === "open" ? "Nothing waiting: every request is done." : "No requests yet.";
  return [
    ...list.map((r) => {
      const versions = renditionsOf(doc.renditions, r.id);
      const head = `• ${requestName(r)} [${status[r.status]}]${r.due && r.status !== "done" ? ` due ${dueLabel(r.due)}` : ""}`;
      const refs = r.refs.length ? `\n  copying: ${r.refs.map(shortLink).join(", ")}` : "";
      const vs = versions.length
        ? `\n  versions: ${versions.map((v, i) => `V${i + 1}${v.picked ? " (using)" : ""} ${v.url}`).join(" | ")}`
        : r.versionsWanted
          ? `\n  versions: 0 of ${r.versionsWanted}`
          : "";
      const fb = r.status === "changes" && r.feedback ? `\n  changes asked: ${r.feedback}` : "";
      return head + refs + vs + fb;
    }),
    `Open the hub: ${origin}/requests`,
  ].join("\n");
}
