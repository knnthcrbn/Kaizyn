import { connection } from "next/server";
import { readSettings } from "@/lib/footage/settings";
import { writeJSON } from "@/lib/footage/store";
import { PATHS, type LibrarySettings } from "@/lib/footage/types";

// What the creator tells Claude once ("I use a wheelchair after an accident"),
// read whenever footage is labelled or a search is widened. Hub only: a
// clipper's page never sees it.
export async function GET() {
  await connection();
  return Response.json({ settings: await readSettings() });
}

export async function PUT(req: Request) {
  const { about } = (await req.json().catch(() => ({}))) as { about?: unknown };
  if (typeof about !== "string") return Response.json({ error: "Send the note as text." }, { status: 400 });
  const settings: LibrarySettings = { about: about.trim().slice(0, 4000), updatedAt: Date.now() };
  await writeJSON(PATHS.settings, settings);
  return Response.json({ settings });
}
