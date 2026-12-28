import { isFootageFile } from "./types";
import { isStudioFile, kindOf, LUT_TYPE } from "../studio/paths";

// What may be uploaded where, the same whichever storage takes it: footage
// videos under footage/files/, Studio's fonts, music and LUTs under studio/.
export interface UploadRule {
  types: string[];
  maxBytes: number;
}

export function uploadRule(pathname: string): UploadRule | null {
  if (isStudioFile(pathname)) {
    // Any LUT file (or a .zip pack of them), always stored as plain bytes;
    // packs with preview stills run to a few hundred MB.
    if (kindOf(pathname) === "luts") return { types: [LUT_TYPE], maxBytes: 2 * 1024 ** 3 };
    return kindOf(pathname) === "fonts"
      ? {
          types: ["font/*", "application/font-woff", "application/x-font-ttf", "application/x-font-otf", "application/vnd.ms-opentype", "application/octet-stream"],
          maxBytes: 20 * 1024 ** 2,
        }
      : { types: ["audio/*"], maxBytes: 500 * 1024 ** 2 };
  }
  if (isFootageFile(pathname)) return { types: ["video/*"], maxBytes: 50 * 1024 ** 3 };
  return null;
}

export const typeAllowed = (type: string, rule: UploadRule) =>
  rule.types.some((t) => (t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : type === t));
