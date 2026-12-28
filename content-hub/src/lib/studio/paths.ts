// Where Studio keeps the files it needs besides footage: uploaded fonts (for
// faces like Druk Wide that can't ship with the app), music, and the team's
// colour LUTs (/luts). Same private storage as the footage (R2), shared by the team.

export type AssetKind = "fonts" | "audio" | "luts";

export const studioPath = (kind: AssetKind, id: string, name: string) =>
  `studio/${kind}/${id}/${name.replace(/[^\w.\-]+/g, "_").slice(-120)}`;

export const isStudioFile = (path: string) => /^studio\/(fonts|audio|luts)\/[\w-]+\/[\w.\-]+$/.test(path) && !path.includes("..");

export const kindOf = (path: string): AssetKind | null =>
  path.startsWith("studio/fonts/") ? "fonts" : path.startsWith("studio/audio/") ? "audio" : path.startsWith("studio/luts/") ? "luts" : null;

export const isLutPath = (path: string) => isStudioFile(path) && kindOf(path) === "luts";

/**
 * What a LUT is stored and served as, whatever the file. LUTs come in formats
 * no browser knows (.cube, .3dl, .look) and "accept any file" means one could
 * be HTML: as plain bytes it only ever downloads, never opens as a page.
 */
export const LUT_TYPE = "application/octet-stream";

const FONT_EXT = /\.(otf|ttf|woff2?)$/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i;
export const isFontFile = (f: { name: string }) => FONT_EXT.test(f.name);
export const isAudioFile = (f: { name: string; type?: string }) => f.type?.startsWith("audio/") || AUDIO_EXT.test(f.name);

/** A content type the browser will accept for the file, from its extension when it gives none. */
export function contentTypeFor(name: string, given?: string) {
  if (given) return given;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return (
    {
      otf: "font/otf",
      ttf: "font/ttf",
      woff: "font/woff",
      woff2: "font/woff2",
      mp3: "audio/mpeg",
      m4a: "audio/mp4",
      aac: "audio/aac",
      wav: "audio/wav",
      ogg: "audio/ogg",
      oga: "audio/ogg",
      opus: "audio/ogg",
      flac: "audio/flac",
      webm: "audio/webm",
    }[ext] ?? "application/octet-stream"
  );
}
