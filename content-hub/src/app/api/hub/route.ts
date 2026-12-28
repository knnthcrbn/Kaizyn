import { after, connection } from "next/server";
import { moveIn } from "@/lib/footage/store";
import { HubBusy, loadHub, saveOps } from "@/lib/hubServer";
import { originOf, pingRequests } from "@/lib/requestsServer";
import { cleanOps, emptyDoc, normalizeDoc } from "@/lib/hubsync";

// Room for the move from Blob (below) to copy a few big files per run.
export const maxDuration = 300;

/** The shared hub. `?since=<etag>` answers { unchanged: true } when nothing moved. */
export async function GET(req: Request) {
  await connection();
  // Every open tab checks in about once a minute, so the move from Blob to R2
  // (which runs after answering, a few minutes at a time) finishes on its own.
  after(() => moveIn().catch((e) => console.error(`[move] ${(e as Error).message}`)));
  const since = new URL(req.url).searchParams.get("since");
  try {
    const { data, etag } = await loadHub();
    if (since && etag === since) return Response.json({ unchanged: true, etag });
    return Response.json({ doc: data ? normalizeDoc(data) : emptyDoc(), etag });
  } catch (err) {
    return Response.json({ error: `Couldn't read the hub: ${(err as Error).message}` }, { status: 500 });
  }
}

/**
 * One browser's changes. Read, merge, write only if nobody wrote in between,
 * else read again: two people saving at once both land. If it still can't get
 * a turn, the browser keeps the changes and tries again shortly.
 */
export async function POST(req: Request) {
  const ops = cleanOps(await req.json().catch(() => null));
  if (!ops) return Response.json({ error: "Bad request." }, { status: 400 });
  try {
    const { doc, before, etag, stale } = await saveOps(ops);
    // A new edit request, one sent back or one finished pings the content team
    // channel, after answering. Never for a reset or restore, which replace the hub.
    if (!stale && !ops.reset) after(() => pingRequests(before, doc, originOf(req)).then(() => undefined));
    return Response.json(stale ? { doc, etag, stale: true } : { doc, etag });
  } catch (err) {
    const why = err instanceof HubBusy ? "too many saves at once" : (err as Error)?.message;
    return Response.json({ error: `Couldn't save to the hub: ${why}` }, { status: 503 });
  }
}
