import { footageClipper, tooMany } from "@/lib/clipServer";
import { expandResponse } from "@/lib/footage/expand";

// Smart search for the clipping team: the same widening as the hub's,
// slowed down if a link is hammered (it spends Claude).
export async function POST(req: Request) {
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  if (tooMany(req, 120, 10 * 60_000, "expand")) return Response.json({ error: "Too many searches at once. Give it a minute." }, { status: 429 });
  return expandResponse(req);
}
