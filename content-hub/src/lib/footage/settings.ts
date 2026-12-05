import { readJSON } from "./store";
import { PATHS, type LibrarySettings } from "./types";

/** The library's settings, read on the server for each labelling or search call. */
export async function readSettings(): Promise<LibrarySettings> {
  const s = await readJSON<LibrarySettings>(PATHS.settings).catch(() => null);
  return { about: s?.about ?? "", updatedAt: s?.updatedAt ?? 0 };
}

/** The note as a block of a Claude prompt, or nothing. */
export const aboutBlock = (about: string) =>
  about.trim() ? `\n\nWhat the creator has told you about themselves and their content:\n<about>\n${about.trim()}\n</about>` : "";
