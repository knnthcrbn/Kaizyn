// The footage library's records, shared by the server routes and the browser.

/** A stretch of what was said, from the transcript. */
export interface FootageLine {
  start: number;
  end: number;
  text: string;
}

/** A stretch of what was on screen, described by Claude from sampled frames. */
export interface FootageShot {
  start: number;
  end: number;
  description: string;
  /** Lowercase nouns for search: "dog", "tesla model 3", "beach". */
  tags: string[];
  /** Words visible on screen (signs, captions, logos). */
  onScreenText?: string;
  /**
   * What the moment could be used for, read with what the creator told Claude
   * about themselves: a wheelchair shot can be "recovery", a kitchen "home".
   */
  themes?: string[];
}

/**
 * Small frames from across a video in one JPEG grid, for scrubbing a card by
 * hovering it. One image per video keeps a 5 TB library cheap to browse:
 * nothing streams until a video is opened.
 */
export interface Storyboard {
  count: number;
  cols: number;
  /** One frame's size in the grid, in px. */
  w: number;
  h: number;
  /** Where in the video each frame is, in seconds. */
  times: number[];
  /** When it was made, so a remade one isn't served from cache. */
  v: number;
}

/** What the creator tells Claude once, used whenever footage is labelled or searched. */
export interface LibrarySettings {
  about: string;
  updatedAt: number;
}

export type StepStatus = "pending" | "running" | "done" | "error" | "skipped";

export interface Footage {
  id: string;
  /** Shown title; starts as the file name. */
  name: string;
  /** "" for the top level, "Lifestyle/Miami" for nested folders. */
  folder: string;
  file: { path: string; name: string; size: number; type: string };
  createdAt: number;
  updatedAt: number;
  duration?: number;
  width?: number;
  height?: number;
  /** When it was filmed, from the file's own metadata. */
  recordedAt?: number;
  /** Where it was filmed, from the phone's GPS tag. */
  location?: { lat: number; lon: number; place?: string };
  /** A small frame for the grid, as a data URL. */
  poster?: string;
  tags: string[];
  notes?: string;
  uploaded: boolean;
  steps: { transcript: StepStatus; visuals: StepStatus };
  /** What went wrong in the last processing run, per step. */
  errors?: { transcript?: string; visuals?: string; upload?: string };
  transcript?: FootageLine[];
  shots?: FootageShot[];
  /** Interval between sampled frames, in seconds; shot thumbnails key off it. */
  frameEvery?: number;
  /** The hover-scrub frames, stored at PATHS.story. */
  story?: Storyboard;
}

/**
 * A change to a record. Steps merge one by one on the server, and an error set
 * to null is cleared, so two steps finishing at once can't undo each other.
 */
export type FootagePatch = Omit<Partial<Footage>, "steps" | "errors"> & {
  steps?: Partial<Footage["steps"]>;
  errors?: { [K in keyof NonNullable<Footage["errors"]>]?: string | null };
};

/** Per-shot thumbnails, kept apart from the record so the catalog stays light. */
export type FootageThumbs = Record<number, string>;

/** Where the hub keeps files: Cloudflare R2, Vercel Blob (before 5 Dec 2026), or a folder on disk in development. */
export type Storage = "r2" | "blob" | "local";

export const PATHS = {
  file: (id: string, name: string) => `footage/files/${id}/${name.replace(/[^\w.\-]+/g, "_").slice(-120)}`,
  meta: (id: string) => `footage/meta/${id}.json`,
  thumbs: (id: string) => `footage/thumbs/${id}.json`,
  story: (id: string) => `footage/story/${id}.jpg`,
  folders: "footage/folders.json",
  settings: "footage/settings.json",
};

/** The id in a stored video's path (footage/files/<id>/<name>). */
export const idOfFile = (path: string) => (isFootageFile(path) ? path.split("/")[2] : null);

export const isFootageFile = (path: string) => /^footage\/files\/[\w-]+\/[\w.\-]+$/.test(path);
export const isFootageAsset = (path: string) => /^footage\/(files|meta|thumbs|story)\/[\w./-]+$/.test(path) && !path.includes("..");
