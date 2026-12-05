import { connection } from "next/server";
import { footageClipper, footageFor } from "@/lib/clipServer";
import { serveStory } from "@/lib/footage/store";

// A video's hover-scrub frames, for the clipping team.
export async function GET(req: Request) {
  await connection();
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  const f = await footageFor(clipper, new URL(req.url).searchParams.get("id"));
  if (!f?.story) return new Response("Not found", { status: 404 });
  return serveStory(f.id);
}
