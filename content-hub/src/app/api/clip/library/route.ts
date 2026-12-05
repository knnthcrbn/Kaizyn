import { connection } from "next/server";
import { footageAllows, footageClipper, footageStamp } from "@/lib/clipServer";
import { listPrefix, readJSON, STORAGE } from "@/lib/footage/store";
import { PATHS } from "@/lib/footage/types";

// The clipping team's catalog: which records exist and when each changed
// (ids say nothing), the folders they may open, and a stamp of their access.
// Records outside their folders are left out when the records are fetched
// (/items), not here, so this stays one listing however big the library is.
export async function GET(req: Request) {
  await connection();
  const clipper = await footageClipper(req);
  if (clipper instanceof Response) return clipper;
  try {
    const [metas, folders] = await Promise.all([listPrefix("footage/meta/"), readJSON<string[]>(PATHS.folders)]);
    return Response.json({
      storage: STORAGE,
      access: footageStamp(clipper),
      folders: (folders ?? []).filter((f) => footageAllows(clipper, f)),
      items: metas
        .filter((m) => m.path.endsWith(".json"))
        .map((m) => ({ id: m.path.slice("footage/meta/".length, -".json".length), updatedAt: m.updatedAt })),
    });
  } catch (err) {
    return Response.json({ error: `Couldn't read the library: ${(err as Error).message}` }, { status: 500 });
  }
}
