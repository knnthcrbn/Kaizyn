import { after, connection } from "next/server";
import { readHub } from "@/lib/hubServer";
import { addRequestOnServer, describeRequests, keyMatches, originOf, pingRequests } from "@/lib/requestsServer";
import { requestName } from "@/lib/requestText";

// The Content Hub connector for claude.ai (28 Dec 2026): Claude in the phone
// app adds an edit request from a reel seen while scrolling, without opening
// the hub. MCP over plain HTTP POST, answered as JSON, no stream, the same
// shape as the Lead Lab Discord connector that already works in claude.ai.
// The key in the link is the password (no OAuth: leave it blank there); the
// hub's own sign-in lets /api/mcp/ through for this route to check it.

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Content Hub edit requests: videos and edits for the editor to copy. When the person shares a link to a video or an edit " +
  "(Instagram, TikTok, YouTube, anything) and wants it made, call add_edit_request at once with every link and what they said " +
  "to copy, in their words; don't ask questions first and don't try to open the link (it's usually behind a login). " +
  "list_edit_requests says what's waiting and what the editor finished, with links to his versions.";

const TOOLS = [
  {
    name: "add_edit_request",
    title: "Add an edit request",
    description:
      "Adds a request for the editor to the Content Hub: the link(s) to a video or edit to copy and what to copy from it. " +
      "The editor sees it in the hub (and Discord, if set up) within a minute. Use it as soon as a link is shared to be made; " +
      "pass the person's own words as the brief.",
    inputSchema: {
      type: "object",
      properties: {
        links: { type: "array", items: { type: "string" }, description: "Every link to copy (a whole pasted message also works: the links are picked out)." },
        brief: { type: "string", description: "What to copy from it, in the person's words: the cuts, captions, pacing, hook… Empty if they said nothing." },
        title: { type: "string", description: "A short name, only if they gave one. The hub uses the brief's first line otherwise." },
        due: { type: "string", description: "Due date as YYYY-MM-DD, only if they said when." },
        versions_wanted: { type: "integer", minimum: 1, maximum: 20, description: "How many versions to make, only if they said." },
      },
    },
    annotations: { title: "Add an edit request", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "list_edit_requests",
    title: "List edit requests",
    description: "What's in Edit requests: each request's status, due date, the links being copied and the editor's versions (V1, V2… with their links).",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["open", "done", "all"], description: "open (default): still with the editor. done: finished." } },
    },
    annotations: { title: "List edit requests", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

async function callTool(name: string, args: Record<string, unknown>, origin: string) {
  if (name === "add_edit_request") {
    const links = Array.isArray(args.links) ? args.links.filter((l): l is string => typeof l === "string") : typeof args.links === "string" ? [args.links] : [];
    const out = await addRequestOnServer({
      links,
      brief: typeof args.brief === "string" ? args.brief : "",
      title: typeof args.title === "string" ? args.title : "",
      due: typeof args.due === "string" ? args.due : undefined,
      versionsWanted: typeof args.versions_wanted === "number" ? args.versions_wanted : Number(args.versions_wanted) || undefined,
    });
    if ("error" in out) return text(out.error ?? "Couldn't add it.", true);
    const r = out.request;
    if (out.repeat) return text(`Already in Edit requests (added a moment ago): "${requestName(r)}". Nothing new added.\n${origin}/requests`);
    // After answering, so a slow Discord never holds up the reply.
    if (out.before && out.doc) {
      const { before, doc } = out;
      after(() => pingRequests(before, doc, origin).then(() => undefined));
    }
    const bits = [
      `${r.refs.length} link${r.refs.length === 1 ? "" : "s"}`,
      r.versionsWanted ? `${r.versionsWanted} version${r.versionsWanted === 1 ? "" : "s"} wanted` : "",
      r.due ? `due ${r.due}` : "",
    ].filter(Boolean);
    return text(
      `Added "${requestName(r)}" to Edit requests (${bits.join(", ")}). The editor sees it within a minute.` +
        (out.dueIgnored ? " The due date wasn't YYYY-MM-DD, so none was set." : "") +
        `\n${origin}/requests`,
    );
  }
  if (name === "list_edit_requests") {
    const which = args.status === "done" || args.status === "all" ? args.status : "open";
    return text(describeRequests(await readHub(true), which, origin));
  }
  return text(`Unknown tool ${name}.`, true);
}

async function handle(msg: Rpc, origin: string) {
  if (!msg || typeof msg !== "object" || msg.id === undefined || msg.id === null) return null; // a notification: nothing to answer
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const params = msg.params ?? {};
  switch (msg.method) {
    case "initialize": {
      const want = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOLS[0];
      return ok({
        protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "content-hub", title: "Content Hub", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call":
      try {
        return ok(await callTool(String(params.name ?? ""), (params.arguments as Record<string, unknown>) ?? {}, origin));
      } catch (err) {
        return ok(text(`The hub couldn't do that just now: ${(err as Error).message}. Try again in a minute.`, true));
      }
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `No method ${msg.method}` } };
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const notFound = () => json({ error: "Not found." }, 404);

export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  if (!(await keyMatches((await ctx.params).key))) return notFound();
  const body = await req.json().catch(() => undefined);
  if (body === undefined) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  const origin = originOf(req);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, origin)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const res = await handle(body, origin);
  return res ? json(res) : new Response(null, { status: 202 });
}

// No server-to-client stream: every answer comes back on the POST.
export async function GET(req: Request, ctx: { params: Promise<{ key: string }> }) {
  await connection();
  if (!(await keyMatches((await ctx.params).key))) return notFound();
  return json({ error: "Use POST." }, 405);
}

export async function DELETE(req: Request, ctx: { params: Promise<{ key: string }> }) {
  if (!(await keyMatches((await ctx.params).key))) return notFound();
  return json({ ok: true });
}
