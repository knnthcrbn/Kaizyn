import { abortMultipart, completeMultipart, headObject, presignPart, R2Error, startMultipart, deleteObject } from "@/lib/footage/r2";
import { STORAGE } from "@/lib/footage/store";
import { typeAllowed, uploadRule } from "@/lib/footage/uploadRules";

// Uploads to R2 go from the browser straight to Cloudflare in pieces; this
// route only starts the upload, signs a link per piece and joins them at the
// end. (A function's 4.5 MB body limit rules out sending video through here.)
// The sign-in in proxy.ts guards it.
//
// POST { action: "start", path, type }             -> { uploadId, key }
// POST { action: "sign", path, uploadId, parts }   -> { urls: { [n]: url } }
// POST { action: "complete", path, uploadId, parts: [{ partNumber, etag }] }
// POST { action: "abort", path, uploadId }

type Body = {
  action?: string;
  path?: string;
  type?: string;
  uploadId?: string;
  parts?: unknown;
};

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const MAX_PARTS = 10_000;
const SIGN_AT_ONCE = 20;
const validPart = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_PARTS;

export async function POST(req: Request) {
  if (STORAGE !== "r2") return bad("R2 isn't connected here.", 404);
  const b = (await req.json().catch(() => ({}))) as Body;
  const p = typeof b.path === "string" ? b.path : "";
  const rule = uploadRule(p);
  if (!rule) return bad("Uploads go under footage/files/ or studio/.");
  const uploadId = typeof b.uploadId === "string" && b.uploadId.length < 1024 ? b.uploadId : "";
  try {
    switch (b.action) {
      case "start": {
        const type = typeof b.type === "string" ? b.type : "";
        if (!typeAllowed(type, rule)) return bad(`Content type mismatch: ${type || "none"} can't go here.`);
        return Response.json({ uploadId: await startMultipart(p, type), key: p });
      }
      case "sign": {
        const parts = Array.isArray(b.parts) ? b.parts.filter(validPart).slice(0, SIGN_AT_ONCE) : [];
        if (!uploadId || !parts.length) return bad("Bad upload.");
        const urls: Record<number, string> = {};
        for (const n of parts) urls[n] = await presignPart(p, uploadId, n);
        return Response.json({ urls });
      }
      case "complete": {
        const parts = Array.isArray(b.parts)
          ? (b.parts as { partNumber?: unknown; etag?: unknown }[]).filter(
              (x): x is { partNumber: number; etag: string } => validPart(x?.partNumber) && typeof x.etag === "string" && x.etag.length < 200,
            )
          : [];
        if (!uploadId || !parts.length) return bad("Bad upload.");
        await completeMultipart(p, uploadId, parts);
        // The size can only be checked once it's whole.
        const head = await headObject(p);
        if (head && head.size > rule.maxBytes) {
          await deleteObject(p);
          return bad("The file is too large.", 413);
        }
        return Response.json({ ok: true });
      }
      case "abort":
        if (uploadId) await abortMultipart(p, uploadId);
        return Response.json({ ok: true });
      default:
        return bad("Bad upload.");
    }
  } catch (err) {
    // A forgotten upload (expired, or already finished) is a 404, so the browser starts this file again.
    if (err instanceof R2Error && /NoSuchUpload|InvalidPart/.test(err.code)) return bad(err.message, 404);
    return bad((err as Error).message, err instanceof R2Error && err.status < 500 ? 400 : 502);
  }
}
