import { connection } from "next/server";
import { footageClipper, footageFor } from "@/lib/clipServer";
import { serveFile } from "@/lib/footage/store";
import { idOfFile } from "@/lib/footage/types";

// The original video, full quality, for the clipping team to watch (with
// Range, so it scrubs) or download. Only from the folders they were given.
export const maxDuration = 300;

export async function GET(req: Request) {
  await connection();
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  const path = new URL(req.url).searchParams.get("path") ?? "";
  const f = await footageFor(clipper, idOfFile(path));
  if (!f?.uploaded || f.file.path !== path) return new Response("Not found", { status: 404 });
  try {
    return await serveFile(f.file.path, req.headers.get("range"), f.file.type || undefined);
  } catch (err) {
    return new Response(`Couldn't read the file: ${(err as Error).message}`, { status: 502 });
  }
}
