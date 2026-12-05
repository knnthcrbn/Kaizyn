import { connection } from "next/server";
import { serveStory, writeBytes } from "@/lib/footage/store";
import { PATHS } from "@/lib/footage/types";

// A video's hover-scrub frames: one JPEG grid, made in the browser that
// processed the video. The link carries the storyboard's version, so the
// browser keeps it for good and asks again only when it's remade.
const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{6,40}$/.test(id);
const MAX = 4 * 1024 * 1024;

export async function GET(req: Request) {
  await connection();
  const id = new URL(req.url).searchParams.get("id");
  if (!validId(id)) return new Response("Bad id", { status: 400 });
  return serveStory(id);
}

export async function PUT(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!validId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  // A JPEG, and a small one: anything else isn't a storyboard.
  if (bytes.length < 4 || bytes.length > MAX || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return Response.json({ error: "Send the storyboard as a JPEG under 4 MB." }, { status: 400 });
  }
  await writeBytes(PATHS.story(id), bytes, "image/jpeg");
  return Response.json({ ok: true });
}
