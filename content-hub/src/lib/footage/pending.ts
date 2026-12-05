"use client";

import { createStore, del, entries, set } from "idb-keyval";
import type { Storage } from "./types";

// The videos this browser still owes the library, kept in IndexedDB so a
// refresh, a crash or a closed laptop doesn't lose them. Each entry holds a
// handle to the file on disk (Chrome and Edge), so the upload can carry on
// after a reload without the file being dropped again, and the pieces
// already sent, so it carries on from where it stopped instead of from zero.
// Kept apart from the library itself so any page can check for unfinished
// uploads without loading the video code.

export interface SentPart {
  partNumber: number;
  etag: string;
}

export interface Pending {
  /** The library record this file belongs to. */
  id: string;
  /** Where the file goes in storage. */
  path: string;
  name: string;
  size: number;
  lastModified: number;
  type: string;
  folder: string;
  /** The file on disk, readable again after a reload once permission is given. */
  handle?: FileSystemFileHandle;
  /** The folder it was dropped in; one permission for it covers every file inside. */
  root?: FileSystemDirectoryHandle;
  /** Its path inside `root`, to find it again if the file handle stops working. */
  rel?: string;
  /** Whether the record exists on the server yet (not when dropped offline). */
  created: boolean;
  /** A multipart upload in progress: the parts already stored. */
  mpu?: { uploadId: string; key: string; partSize: number; parts: SentPart[]; store?: Storage };
  uploaded: boolean;
  /** Still to be transcribed and described. */
  analyse: boolean;
  addedAt: number;
}

const db = typeof indexedDB === "undefined" ? undefined : createStore("content-hub-uploads", "pending");

// Writes for one entry go one after another, so an older copy never lands last.
const writes = new Map<string, Promise<unknown>>();
function queued(id: string, run: () => Promise<unknown>) {
  const next = (writes.get(id) ?? Promise.resolve()).then(run, run).catch(() => {});
  writes.set(id, next);
  return next;
}

export const savePending = (p: Pending) => (db ? queued(p.id, () => set(p.id, p, db)) : Promise.resolve());
export const dropPending = (id: string) => (db ? queued(id, () => del(id, db)) : Promise.resolve());

export async function allPending(): Promise<Pending[]> {
  if (!db) return [];
  try {
    return (await entries<string, Pending>(db)).map(([, v]) => v);
  } catch {
    return [];
  }
}
