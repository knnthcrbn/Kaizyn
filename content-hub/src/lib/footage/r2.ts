// Cloudflare R2, where the hub keeps everything once R2_* is set: the shared
// hub, footage records and files, Studio's fonts and music, clippers' proofs.
// Vercel Blob's free plan caps storage at 1 GB and counts every upload piece
// against 2,000 operations a month, so a single 5 GB camera file could never
// fit, and going over locks the store for 30 days. R2 has no such caps and
// charges nothing for downloads, so files go to and from the browser directly:
// the hub's functions only sign the requests.
//
// R2 speaks the S3 API; aws4fetch signs requests (and presigns links) with no
// SDK. Paths are this app's own keys, prefixed by R2_PREFIX (tests use a
// throwaway prefix in the real bucket).
import { AwsClient } from "aws4fetch";

const env = (k: string) => process.env[k]?.trim() || "";
const ACCOUNT = env("R2_ACCOUNT_ID");
const BUCKET = env("R2_BUCKET");
const PREFIX = env("R2_PREFIX");

export const r2Configured = !!(ACCOUNT && BUCKET && env("R2_ACCESS_KEY_ID") && env("R2_SECRET_ACCESS_KEY"));

let client: AwsClient | null = null;
const aws = () =>
  (client ??= new AwsClient({
    accessKeyId: env("R2_ACCESS_KEY_ID"),
    secretAccessKey: env("R2_SECRET_ACCESS_KEY"),
    service: "s3",
    region: "auto",
    // Its own retries resend the body, which a stream can't do; ours are explicit.
    retries: 0,
  }));

// Each piece of a key encoded the strict S3 way, so names like "clip (1).mp4"
// sign the same as R2 reads them.
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const bucketUrl = () => `https://${ACCOUNT}.r2.cloudflarestorage.com/${BUCKET}`;
const urlOf = (p: string, query = "") => `${bucketUrl()}/${(PREFIX + p).split("/").map(enc).join("/")}${query ? `?${query}` : ""}`;

/** Storage said something other than what was asked for. */
export class R2Error extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Read to the end rather than cancelled: Next's fetch keeps a copy of each
// response, and cancelling one that hasn't been read waits on that copy forever
// (a missing file hung its request until the client gave up). Only small
// bodies (errors, empty answers) go this way.
const drain = (res: Response) => res.arrayBuffer().then(() => undefined, () => undefined);

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];
const unxml = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function fail(res: Response, what: string): Promise<never> {
  const body = await res.text().catch(() => "");
  const code = tag(body, "Code") ?? String(res.status);
  throw new R2Error(res.status, code, `${what}: ${tag(body, "Message") ?? code}`);
}

/**
 * One signed request; network blips and 5xx are tried again a few times.
 * Bodies are always whole (bytes or text), so the length is known: R2 refuses
 * a PUT without Content-Length, which a body passed as a stream can lose.
 */
async function send(method: string, url: string, init: { headers?: Record<string, string>; body?: Uint8Array | string; retry?: boolean } = {}) {
  // Uncompressed, always: R2 gzips JSON on the way out and then marks its
  // version tag weak (W/"..."), which an If-Match save can never match.
  const headers = { "Accept-Encoding": "identity", ...init.headers };
  for (let attempt = 0; ; attempt++) {
    try {
      const body = init.body as unknown as BodyInit | undefined;
      const signed = await aws().sign(url, { method, headers, body });
      const t0 = Date.now();
      const res = await fetch(signed.url, { method, headers: signed.headers, body });
      if (process.env.R2_DEBUG) console.log(`[r2] ${method} ${new URL(url).pathname} ${res.status} ${Date.now() - t0}ms`);
      if (res.status >= 500 && init.retry !== false && attempt < 3) {
        await drain(res);
        await new Promise((r) => setTimeout(r, 200 * 3 ** attempt));
        continue;
      }
      return res;
    } catch (e) {
      if (init.retry === false || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 200 * 3 ** attempt));
    }
  }
}

// ---------------------------------------------------------------- objects

/** GET with optional Range / If-None-Match; null when there's no such file. */
export async function getObject(p: string, headers: Record<string, string> = {}) {
  const res = await send("GET", urlOf(p), { headers });
  if (res.status === 404) {
    await drain(res);
    return null;
  }
  if (!res.ok && res.status !== 304) await fail(res, `Couldn't read ${p}`);
  return res;
}

export async function headObject(p: string): Promise<{ size: number; etag: string; type: string } | null> {
  const res = await send("HEAD", urlOf(p));
  if (res.status === 404) return null;
  if (!res.ok) throw new R2Error(res.status, String(res.status), `Couldn't check ${p} (${res.status})`);
  return {
    size: Number(res.headers.get("content-length") ?? 0),
    etag: res.headers.get("etag") ?? "",
    type: res.headers.get("content-type") ?? "",
  };
}

/** The file was changed (or created) by someone else first. */
export class R2Precondition extends Error {}

/**
 * PUT a whole file. `ifMatch` writes only over that version; `ifNoneMatch: "*"`
 * only if there's no file yet. Returns the new version tag.
 */
export async function putObject(
  p: string,
  body: Uint8Array | string,
  opts: { contentType?: string; ifMatch?: string; ifNoneMatch?: "*" } = {},
): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": opts.contentType ?? "application/octet-stream" };
  if (opts.ifMatch) headers["If-Match"] = opts.ifMatch;
  if (opts.ifNoneMatch) headers["If-None-Match"] = opts.ifNoneMatch;
  const res = await send("PUT", urlOf(p), { headers, body });
  if (res.status === 412) {
    await drain(res);
    throw new R2Precondition();
  }
  if (!res.ok) await fail(res, `Couldn't save ${p}`);
  await drain(res);
  return res.headers.get("etag") ?? "";
}

export async function deleteObject(p: string) {
  const res = await send("DELETE", urlOf(p));
  await drain(res);
  if (!res.ok && res.status !== 404) throw new R2Error(res.status, String(res.status), `Couldn't delete ${p} (${res.status})`);
}

/** Everything under a prefix, with size and when each was last written. */
export async function listObjects(prefix: string): Promise<{ path: string; updatedAt: number; size: number }[]> {
  const out: { path: string; updatedAt: number; size: number }[] = [];
  let token = "";
  do {
    const q = new URLSearchParams({ "list-type": "2", prefix: PREFIX + prefix, "max-keys": "1000" });
    if (token) q.set("continuation-token", token);
    const res = await send("GET", `${bucketUrl()}?${q}`);
    if (!res.ok) await fail(res, `Couldn't list ${prefix}`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = unxml(tag(m[1], "Key") ?? "");
      out.push({
        path: key.slice(PREFIX.length),
        updatedAt: new Date(tag(m[1], "LastModified") ?? 0).getTime(),
        size: Number(tag(m[1], "Size") ?? 0),
      });
    }
    token = tag(xml, "IsTruncated") === "true" ? unxml(tag(xml, "NextContinuationToken") ?? "") : "";
  } while (token);
  return out;
}

// ---------------------------------------------------------------- links

/**
 * A link that lets whoever holds it read one file for `seconds`, straight from
 * R2. `download` makes the browser save it under that name instead of playing it.
 */
export async function presignGet(p: string, seconds: number, opts: { download?: string; contentType?: string } = {}) {
  const u = new URL(urlOf(p));
  u.searchParams.set("X-Amz-Expires", String(seconds));
  if (opts.contentType) u.searchParams.set("response-content-type", opts.contentType);
  if (opts.download) {
    const ascii = opts.download.replace(/[^\x20-\x7e]|["\\]/g, "_");
    u.searchParams.set("response-content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${enc(opts.download)}`);
  }
  const signed = await aws().sign(u.toString(), { method: "GET", aws: { signQuery: true } });
  return signed.url;
}

// ---------------------------------------------------------------- multipart

/** Starts a multipart upload (pieces go straight from the browser, see presignPart). */
export async function startMultipart(p: string, contentType: string) {
  const res = await send("POST", urlOf(p, "uploads"), { headers: { "Content-Type": contentType } });
  if (!res.ok) await fail(res, "Couldn't start the upload");
  const id = tag(await res.text(), "UploadId");
  if (!id) throw new R2Error(500, "NoUploadId", "Couldn't start the upload: storage gave no upload id.");
  return unxml(id);
}

/** A link the browser PUTs one piece to; R2 answers with the piece's ETag. */
export async function presignPart(p: string, uploadId: string, partNumber: number, seconds = 3600) {
  const u = new URL(urlOf(p));
  u.searchParams.set("partNumber", String(partNumber));
  u.searchParams.set("uploadId", uploadId);
  u.searchParams.set("X-Amz-Expires", String(seconds));
  const signed = await aws().sign(u.toString(), { method: "PUT", aws: { signQuery: true } });
  return signed.url;
}

/** Uploads one piece from the server (used when moving files in from Blob). */
export async function uploadPart(p: string, uploadId: string, partNumber: number, body: Uint8Array) {
  const q = new URLSearchParams({ partNumber: String(partNumber), uploadId });
  const res = await send("PUT", urlOf(p, q.toString()), { body });
  if (!res.ok) await fail(res, `Couldn't send piece ${partNumber}`);
  await drain(res);
  return { partNumber, etag: res.headers.get("etag") ?? "" };
}

export async function completeMultipart(p: string, uploadId: string, parts: { partNumber: number; etag: string }[]) {
  const xml =
    "<CompleteMultipartUpload>" +
    [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((x) => `<Part><PartNumber>${x.partNumber}</PartNumber><ETag>${xmlText(x.etag)}</ETag></Part>`)
      .join("") +
    "</CompleteMultipartUpload>";
  const res = await send("POST", urlOf(p, `uploadId=${enc(uploadId)}`), {
    headers: { "Content-Type": "application/xml" },
    body: xml,
  });
  // S3 can answer 200 and still put an error in the body.
  const body = await res.text();
  if (!res.ok || /<Error>/.test(body)) {
    const code = tag(body, "Code") ?? String(res.status);
    throw new R2Error(res.ok ? 400 : res.status, code, `Couldn't finish the upload: ${tag(body, "Message") ?? code}`);
  }
}

export async function abortMultipart(p: string, uploadId: string) {
  const res = await send("DELETE", urlOf(p, `uploadId=${enc(uploadId)}`));
  await drain(res);
}
