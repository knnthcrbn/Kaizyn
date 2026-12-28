import { connection } from "next/server";
import { serveFile } from "@/lib/footage/store";
import { isFootageFile } from "@/lib/footage/types";
import { isProofPath } from "@/lib/clipServer";
import { isLutPath, isStudioFile, LUT_TYPE } from "@/lib/studio/paths";

// A stored video for the signed-in browser: a redirect to a signed R2 link
// (or, on Blob and locally, the file itself with Range). The store is
// private, so this is the only way to watch or process a file. Studio's fonts,
// music and LUTs come through here too. ?download=<name> saves it under that name.
export const maxDuration = 300;

export async function GET(req: Request) {
  await connection();
  const q = new URL(req.url).searchParams;
  const p = q.get("path") ?? "";
  const download = q.get("download")?.slice(0, 200) || undefined;
  // Clippers' proof screenshots come through here too, for the review screen.
  if (!isFootageFile(p) && !isStudioFile(p) && !isProofPath(p)) return new Response("Bad path", { status: 400 });
  try {
    // A LUT is always plain bytes, even one named .html (see LUT_TYPE).
    return await serveFile(p, req.headers.get("range"), { download, ...(isLutPath(p) ? { contentType: LUT_TYPE } : {}) });
  } catch (err) {
    return new Response(`Couldn't read the file: ${(err as Error).message}`, { status: 502 });
  }
}
