import { connection } from "next/server";
import { footageClipper, footageFor } from "@/lib/clipServer";
import { readJSON } from "@/lib/footage/store";
import { PATHS, type FootageThumbs } from "@/lib/footage/types";

export async function GET(req: Request) {
  await connection();
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  const f = await footageFor(clipper, new URL(req.url).searchParams.get("id"));
  if (!f) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ thumbs: (await readJSON<FootageThumbs>(PATHS.thumbs(f.id))) ?? {} });
}
