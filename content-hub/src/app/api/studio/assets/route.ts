import { connection } from "next/server";
import { listPrefix, remove } from "@/lib/footage/store";
import { isLutPath, type AssetKind } from "@/lib/studio/paths";

/** The team's uploaded fonts or music, newest first, so anyone can reuse them. */
export async function GET(req: Request) {
  await connection();
  const kind = new URL(req.url).searchParams.get("kind") as AssetKind | null;
  if (kind !== "fonts" && kind !== "audio") return Response.json({ error: "Bad kind" }, { status: 400 });
  try {
    const files = await listPrefix(`studio/${kind}/`);
    // Local storage lists one level at a time: studio/<kind>/<id>/<name>.
    const flat = (
      await Promise.all(files.map(async (f) => (/\.[\w]+$/.test(f.path) ? [f] : listPrefix(`${f.path}/`))))
    ).flat();
    return Response.json({
      files: flat
        .map((f) => ({ path: f.path, name: f.path.split("/").pop() ?? f.path, size: f.size, updatedAt: f.updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    });
  } catch (err) {
    return Response.json({ error: `Couldn't list ${kind}: ${(err as Error).message}` }, { status: 500 });
  }
}

/**
 * Removes a LUT's file once its record is deleted (/luts). Only LUTs: fonts
 * and music stay, since edits anywhere may still use them.
 */
export async function DELETE(req: Request) {
  const p = new URL(req.url).searchParams.get("path") ?? "";
  if (!isLutPath(p)) return Response.json({ error: "Only a LUT's file can be removed here." }, { status: 400 });
  try {
    await remove([p]);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: `Couldn't remove it: ${(err as Error).message}` }, { status: 502 });
  }
}
