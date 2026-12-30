import { Directory, File, Paths } from "expo-file-system";
import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import { useSyncExternalStore } from "react";
import { prepareDownloadDirectory } from "./prepareDownloadDirectory";
import { uuidv4 } from "../lib/uuid";
import { videoSaveKey, type MediaActionsSource } from "../lib/mediaActionsSource";
import type { VideoSave } from "./videoSaves";

export type Download = {
  id: string;
  name: string;
  mimeType: string;
  gallery: boolean;
  source?: MediaActionsSource;
  state: VideoSave | { phase: "interrupted" | "missing" | "unconfirmed" };
  bytes: number;
  speed: number;
  createdAt: number;
};
let database: SQLiteDatabase | undefined;
let rows: Download[] = [];
let active = 0;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function notify() {
  active = rows.filter(isActive).length;
  listeners.forEach((fn) => fn());
}
export function isActive(row: Download) {
  return row.state.phase === "download" || row.state.phase === "library";
}
export function useActiveDownloadCount() {
  return useSyncExternalStore(subscribe, () => active);
}
function folder(id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Invalid download ID");
  return new Directory(Paths.document, "t3-downloads", id);
}
export function localFile(row: Download) {
  if (row.gallery || !validName(row.name)) throw new Error("Invalid file");
  return new File(folder(row.id), row.name);
}
export function validName(name: string) {
  return (
    !!name.trim() &&
    !/^\.+$/.test(name) &&
    !/[\\/:%?#]/.test(name) &&
    !Array.from(name).some((c) => c.charCodeAt(0) < 32) &&
    new TextEncoder().encode(name).length <= 255
  );
}
function db() {
  if (database) return database;
  const connection = openDatabaseSync("t3-downloads.db");
  connection.execSync(
    "CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, receipt TEXT NOT NULL)",
  );
  const restored: Download[] = [];
  for (const item of connection.getAllSync<{ receipt: string }>(
    "SELECT receipt FROM downloads ORDER BY rowid DESC",
  )) {
    try {
      const row = JSON.parse(item.receipt) as Download;
      if (!row.gallery && (row.state.phase === "saved" || row.state.phase === "library")) {
        const file = localFile(row);
        if (file.exists) {
          row.bytes = file.size;
          row.state = { phase: "saved" };
        } else row.state = { phase: "missing" };
      } else if (isActive(row)) {
        row.state = { phase: row.state.phase === "library" ? "unconfirmed" : "interrupted" };
      }
      restored.push(row);
    } catch {
      /* Ignore a malformed receipt without touching its file. */
    }
  }
  database = connection;
  rows = [...rows, ...restored.filter((item) => !rows.some((r) => r.id === item.id))];
  return connection;
}
export function useDownloads() {
  return useSyncExternalStore(subscribe, () => {
    try {
      db();
    } catch {
      /* Active transfers remain accessible if storage is unavailable. */
    }
    return rows;
  });
}
function persist(row: Download) {
  const source = row.source;
  // Never journal URLs, native temp paths, tokens, callbacks or error details.
  const origin =
    source && "resource" in source && !("url" in source.resource)
      ? {
          environmentId: source.environmentId,
          threadId: source.threadId,
          resource: source.resource,
          name: source.name,
          mimeType: source.mimeType,
        }
      : undefined;
  const receipt = JSON.stringify({
    ...row,
    source: origin,
    state: { phase: row.state.phase },
    speed: 0,
  });
  db().runSync(
    "INSERT INTO downloads VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET receipt=excluded.receipt",
    row.id,
    receipt,
  );
}
export function beginDownload(
  source: MediaActionsSource,
  gallery: boolean,
  name = source.name,
  retryId?: string,
) {
  // A chat can start a retry before the downloads tab has ever mounted.
  try {
    db();
  } catch {
    /* Progress still works without the journal. */
  }
  const previous = retryId
    ? rows.find(
        (r) => r.id === retryId && r.source === source && !isActive(r) && r.state.phase !== "saved",
      )
    : rows.find(
        (r) =>
          r.gallery === gallery &&
          r.source &&
          (r.state.phase === "cancelled" ||
            r.state.phase === "failed" ||
            r.state.phase === "interrupted") &&
          videoSaveKey(r.source) === videoSaveKey(source),
      );
  const createdAt = Date.now();
  let row: Download = {
    id: previous?.id ?? uuidv4(),
    name,
    source,
    gallery,
    mimeType: source.mimeType,
    bytes: 0,
    speed: 0,
    createdAt,
    state: { phase: "interrupted" },
  };
  let time = createdAt;
  let sample = 0;
  let started = false;
  return {
    async store(uri: string, copy: boolean) {
      // Do not leave an unmanaged copy if journaling is unavailable.
      persist({ ...row, state: { phase: "library" } });
      await prepareDownloadDirectory();
      const dir = folder(row.id);
      dir.create({ intermediates: true, idempotent: true });
      const target = localFile(row);
      const staging = new File(dir, row.name === ".part" ? ".partial" : ".part");
      const file = new File(uri);
      try {
        if (previous && staging.exists) staging.delete();
        if (copy) await file.copy(staging);
        else await file.move(staging);
        staging.rename(row.name);
        row = { ...row, bytes: target.size };
      } catch (error) {
        if (staging.exists && staging.uri !== target.uri) staging.delete();
        throw error;
      }
    },
    update(state: VideoSave) {
      const now = Date.now();
      const bytes = state.phase === "download" ? state.progress.bytesWritten : row.bytes;
      let speed = row.speed;
      if (now - time >= 500) {
        speed = ((bytes - sample) * 1000) / (now - time);
        time = now;
        sample = bytes;
      }
      row = { ...row, state, bytes, speed };
      if (!started || state.phase !== "download") {
        try {
          persist(row);
        } catch {
          console.warn("[downloads] Could not persist receipt");
        }
      }
      rows = started
        ? rows.map((r) => (r.id === row.id ? row : r))
        : [row, ...rows.filter((r) => r.id !== row.id)];
      started = true;
      notify();
    },
  };
}
const openFiles = new Set<string>();
export async function withDownloadedFile(row: Download, use: (uri: string) => Promise<void>) {
  if (openFiles.has(row.id)) return;
  openFiles.add(row.id);
  try {
    await use(localFile(row).uri);
  } finally {
    openFiles.delete(row.id);
  }
}

export function removeDownload(id: string) {
  if (openFiles.has(id)) throw new Error("File in use");
  const row = rows.find((r) => r.id === id);
  if (!row || isActive(row)) return;
  if (!row.gallery) {
    const file = localFile(row);
    if (file.exists) file.delete();
    const dir = folder(id);
    const partial = new File(dir, row.name === ".part" ? ".partial" : ".part");
    if (partial.exists) partial.delete();
    if (dir.exists && !dir.list().length) dir.delete();
  }
  db().runSync("DELETE FROM downloads WHERE id=?", id);
  rows = rows.filter((r) => r.id !== id);
  notify();
}
export function renameDownload(id: string, name: string) {
  if (openFiles.has(id)) throw new Error("File in use");
  const row = rows.find((r) => r.id === id);
  if (!row || row.gallery || row.state.phase !== "saved" || name === row.name) return;
  if (!validName(name)) throw new Error("Invalid name");
  const file = localFile(row);
  const next = { ...row, name };
  file.rename(name);
  try {
    persist(next);
  } catch (error) {
    file.rename(row.name);
    throw error;
  }
  rows = rows.map((r) => (r.id === id ? next : r));
  notify();
}
