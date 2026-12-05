import { footageAllows, footageClipper, forClipper, readFootage } from "@/lib/clipServer";
import type { Footage } from "@/lib/footage/types";

/** Full records for the given ids, as the clipping team sees them; `hidden` lists the ones outside their folders or not uploaded yet. */
export async function POST(req: Request) {
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  const { ids } = (await req.json().catch(() => ({}))) as { ids?: string[] };
  if (!Array.isArray(ids)) return Response.json({ error: "ids required" }, { status: 400 });
  const items: Footage[] = [];
  const hidden: string[] = [];
  for (let i = 0; i < ids.length; i += 24) {
    const batch = ids.slice(i, i + 24).filter((id) => typeof id === "string" && /^[\w-]{6,40}$/.test(id));
    const found = await Promise.all(batch.map((id) => readFootage(id).then((f) => [id, f] as const)));
    for (const [id, f] of found) {
      // A video still uploading isn't there for them yet; it changes when it lands, so they'll ask again.
      if (f && f.uploaded && footageAllows(clipper, f.folder)) items.push(forClipper(f));
      else hidden.push(id);
    }
  }
  return Response.json({ items, hidden });
}
