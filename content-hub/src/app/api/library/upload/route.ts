import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { STORAGE } from "@/lib/footage/store";
import { uploadRule } from "@/lib/footage/uploadRules";

// Raw footage goes from the browser straight into the private Blob store; this
// route only signs the upload. (A function's 4.5 MB body limit would rule out
// sending video through here.) The sign-in in proxy.ts guards it.
export async function POST(req: Request) {
  // A page opened before the move to R2 still thinks it's Blob; a reload fixes it.
  if (STORAGE === "r2") return Response.json({ error: "The hub's storage has moved: reload the page and your uploads carry on." }, { status: 410 });
  if (STORAGE !== "blob") return Response.json({ error: "Blob storage isn't connected here." }, { status: 400 });
  const body = (await req.json()) as HandleUploadBody;
  try {
    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        // Footage, and Studio's fonts and music, each with their own types and size.
        const rule = uploadRule(pathname);
        if (!rule) throw new Error("Uploads go under footage/files/ or studio/.");
        return { allowedContentTypes: rule.types, maximumSizeInBytes: rule.maxBytes, addRandomSuffix: false, allowOverwrite: true };
      },
    });
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
