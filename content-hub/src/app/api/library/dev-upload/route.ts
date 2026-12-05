import { localPartsComplete, localPartsStart, localPartWrite, STORAGE, writeStream } from "@/lib/footage/store";
import { isFootageFile } from "@/lib/footage/types";
import { isStudioFile } from "@/lib/studio/paths";

// Local development only: stands in for the browser-to-Blob upload, whole
// files (PUT ?path=) or in pieces like a Blob multipart upload
// (POST ?start=1, PUT ?upload=&part=, POST ?upload=&complete=1).

function target(req: Request) {
  if (STORAGE !== "local") return { error: Response.json({ error: "Not available here." }, { status: 404 }) };
  const url = new URL(req.url);
  const p = url.searchParams.get("path") ?? "";
  if (!(isFootageFile(p) || isStudioFile(p))) return { error: Response.json({ error: "Bad upload" }, { status: 400 }) };
  return { p, url };
}

export async function PUT(req: Request) {
  const t = target(req);
  if (t.error) return t.error;
  if (!req.body) return Response.json({ error: "Bad upload" }, { status: 400 });
  const upload = t.url.searchParams.get("upload");
  if (upload) {
    const n = Number(t.url.searchParams.get("part"));
    if (!(await localPartWrite(upload, n, req.body))) return Response.json({ error: "Unknown upload" }, { status: 404 });
    return Response.json({ partNumber: n, etag: `"${upload}-${n}"` });
  }
  await writeStream(t.p, req.body);
  return Response.json({ ok: true });
}

export async function POST(req: Request) {
  const t = target(req);
  if (t.error) return t.error;
  if (t.url.searchParams.get("start")) return Response.json({ uploadId: await localPartsStart(), key: t.p });
  const upload = t.url.searchParams.get("upload");
  if (!upload || !t.url.searchParams.get("complete")) return Response.json({ error: "Bad upload" }, { status: 400 });
  const { parts } = (await req.json().catch(() => ({}))) as { parts?: { partNumber: number }[] };
  const ok = await localPartsComplete(upload, (parts ?? []).map((x) => x.partNumber), t.p);
  return ok ? Response.json({ ok: true }) : Response.json({ error: "Unknown upload" }, { status: 404 });
}
