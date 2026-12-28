"use client";

// The team's LUT library (/luts): colour LUTs any editor can download. Each is
// a synced record (`luts`) plus its file in shared storage under studio/luts/,
// uploaded the way Studio uploads fonts and music. A record is only made once
// its file has landed, so nobody is ever shown a LUT they can't download.
import { create } from "zustand";
import { cubeHeader } from "./cube";
import { uploadVideo } from "./footage/api";
import { storageNow } from "./footage/library";
import { LUT_TYPE, studioPath } from "./studio/paths";
import { uid, useHub } from "./store";
import type { Lut } from "./types";

/** The extension, lower case ("cube"), or "" without one. */
export const extOf = (name: string) => (/\.([\w]+)$/.exec(name)?.[1] ?? "").toLowerCase();

export const isCube = (lut: Lut) => extOf(lut.file.name) === "cube";

/** What the card calls the file: ".cube", "Pack (.zip)". */
export function formatLabel(lut: Lut) {
  const ext = extOf(lut.file.name);
  if (ext === "zip") return "Pack (.zip)";
  return ext ? `.${ext}` : "File";
}

/** "33-point 3D". */
export const cubeLabel = (c: NonNullable<Lut["cube"]>) => `${c.size}-point ${c.dims}D`;

// Formats grading apps read, for picking the LUTs out of a dropped folder
// (which also holds read-me files and preview stills). Files dropped or picked
// one by one are all kept: "any file" is the rule.
const LUT_EXTS = new Set(["cube", "3dl", "look", "xmp", "csp", "lut", "m3d", "mga", "vlt", "ilut", "olut", "cdl", "cc", "ccc", "dat", "itx", "aml", "alut", "spi1d", "spi3d", "zip"]);
export const looksLikeLut = (name: string) => LUT_EXTS.has(extOf(name));

/** "SLog3_to_Rec709_Teal.cube" -> "SLog3 to Rec709 Teal". */
export const nameFromFile = (file: string) => file.replace(/\.[\w]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim() || file;

// Camera log profiles, guessed from the file name so most LUTs arrive already
// tagged. First match wins, so the log a LUT converts FROM ("SLog3 to Rec709")
// beats the Rec.709 it converts to. A single-letter prefix must not follow a
// letter, or "Cinematic_Log" would read as C-Log.
const SEP = "[\\s_.-]?";
const PROFILES: [RegExp, string][] = [
  [new RegExp(`(^|[^a-z])s${SEP}log${SEP}3`, "i"), "S-Log3"],
  [new RegExp(`(^|[^a-z])s${SEP}log${SEP}2`, "i"), "S-Log2"],
  [new RegExp(`apple${SEP}log`, "i"), "Apple Log"],
  [new RegExp(`(^|[^a-z])v${SEP}log`, "i"), "V-Log"],
  [new RegExp(`(^|[^a-z])c${SEP}log${SEP}3`, "i"), "C-Log3"],
  [new RegExp(`(^|[^a-z])c${SEP}log${SEP}2`, "i"), "C-Log2"],
  [new RegExp(`(^|[^a-z])c${SEP}log`, "i"), "C-Log"],
  [new RegExp(`(^|[^a-z])d${SEP}log${SEP}m`, "i"), "D-Log M"],
  [new RegExp(`(^|[^a-z])d${SEP}log`, "i"), "D-Log"],
  [new RegExp(`(^|[^a-z])f${SEP}log${SEP}2`, "i"), "F-Log2"],
  [new RegExp(`(^|[^a-z])f${SEP}log`, "i"), "F-Log"],
  [new RegExp(`(^|[^a-z])n${SEP}log`, "i"), "N-Log"],
  [new RegExp(`log${SEP}c${SEP}4`, "i"), "LogC4"],
  [new RegExp(`log${SEP}c(${SEP}3)?([^a-z]|$)`, "i"), "LogC3"],
  [/log3g10|red[\s_.-]?log/i, "RED Log3G10"],
  [new RegExp(`(^|[^a-z])(bmd|blackmagic${SEP}film|gen${SEP}5)`, "i"), "Blackmagic Film"],
  [/(^|[^a-z])hlg/i, "HLG"],
  [/rec[\s_.-]?709|(^|[^a-z])r709/i, "Rec.709"],
];
export const guessProfile = (file: string) => PROFILES.find(([re]) => re.test(file))?.[1];

/** Profiles for the picker: the common ones, then any the team typed. */
export const COMMON_PROFILES = ["S-Log3", "Apple Log", "V-Log", "C-Log3", "D-Log M", "F-Log2", "N-Log", "LogC3", "LogC4", "Blackmagic Film", "HLG", "Rec.709"];

// ---------------------------------------------------------------- uploads

export interface LutUpload {
  key: string;
  file: File;
  pct: number;
  error?: string;
}

/** Uploads under way in this tab, kept outside the page so moving around the hub doesn't lose them. */
export const useLutUploads = create<{ list: LutUpload[] }>(() => ({ list: [] }));

const patch = (key: string, p: Partial<LutUpload>) =>
  useLutUploads.setState((s) => ({ list: s.list.map((u) => (u.key === key ? { ...u, ...p } : u)) }));
const drop = (key: string) => useLutUploads.setState((s) => ({ list: s.list.filter((u) => u.key !== key) }));
const busy = () => useLutUploads.getState().list.some((u) => !u.error);

async function upload(u: LutUpload) {
  patch(u.key, { pct: 0, error: undefined });
  try {
    // Runs of dots would read as ".." in the path, which storage refuses.
    const path = studioPath("luts", uid(), u.file.name.replace(/\.{2,}/g, "."));
    await uploadVideo(u.file, path, await storageNow(), (pct) => patch(u.key, { pct }), undefined, LUT_TYPE);
    const cube = extOf(u.file.name) === "cube" ? cubeHeader(await u.file.slice(0, 64 * 1024).text()) : null;
    useHub.getState().addRecord("luts", {
      name: nameFromFile(u.file.name),
      file: { path, name: u.file.name, size: u.file.size },
      notes: "",
      profile: guessProfile(u.file.name),
      ...(cube ? { cube } : {}),
    });
    drop(u.key);
  } catch (err) {
    patch(u.key, { error: (err as Error).message || "Upload failed." });
  }
}

/** Three at a time: LUTs are small, and a pack of fifty shouldn't queue behind one connection. */
async function pump(batch: LutUpload[]) {
  const queue = [...batch];
  const worker = async () => {
    for (let u = queue.shift(); u; u = queue.shift()) await upload(u);
  };
  await Promise.all([worker(), worker(), worker()]);
}

/**
 * Starts uploading files; returns the ones skipped because the library (or
 * this tab's uploads) already has a file of that name and size, so dropping a
 * folder again only adds what's new.
 */
export function addLuts(files: File[]) {
  const have = new Set([
    ...useHub.getState().luts.map((l) => `${l.file.name}|${l.file.size}`),
    ...useLutUploads.getState().list.map((u) => `${u.file.name}|${u.file.size}`),
  ]);
  const skipped: File[] = [];
  const batch: LutUpload[] = [];
  for (const file of files) {
    const k = `${file.name}|${file.size}`;
    if (have.has(k)) skipped.push(file);
    else batch.push({ key: uid(), file, pct: 0 });
    have.add(k);
  }
  if (batch.length) {
    useLutUploads.setState((s) => ({ list: [...batch, ...s.list] }));
    void pump(batch);
  }
  return skipped;
}

export const retryUpload = (key: string) => {
  const u = useLutUploads.getState().list.find((x) => x.key === key);
  if (u) void upload(u);
};
export const dismissUpload = drop;

// Closing the tab mid-upload loses that file (the record is only made once it's in).
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (busy()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

/** Deletes a LUT for everyone: the record at once, then its file in storage. */
export async function deleteLut(lut: Lut) {
  useHub.getState().deleteRecord("luts", lut.id);
  // The record is what people see; a file left behind by a failed delete is only storage.
  await fetch(`/api/studio/assets?path=${encodeURIComponent(lut.file.path)}`, { method: "DELETE" }).catch(() => {});
}
