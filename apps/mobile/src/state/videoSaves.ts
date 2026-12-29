import type { DownloadProgress } from "expo-file-system";
import { useSyncExternalStore } from "react";
import type { MediaActionsSource } from "../lib/mediaActionsSource";

type VideoSave =
  | { phase: "download"; progress: DownloadProgress; stalled: boolean; cancel: () => void }
  | { phase: "library" | "saved" | "cancelled" }
  | { phase: "failed"; reason: string };

const saves = new Map<string, VideoSave>();
const listeners = new Map<string, Set<() => void>>();
const recent = new Set<string>();

export function videoSaveKey(source: MediaActionsSource): string {
  return JSON.stringify(
    "resource" in source
      ? [source.environmentId, source.threadId, source.resource]
      : "uri" in source
        ? ["uri", source.uri]
        : ["uri", source.attachment.fileUri],
  );
}

function publish(key: string, state: VideoSave) {
  saves.set(key, state);
  recent.delete(key);
  if (state.phase !== "download" && state.phase !== "library") {
    recent.add(key);
    // Bound in-memory receipts without evicting a running transfer.
    if (recent.size > 32) {
      const oldest = recent.values().next().value;
      if (oldest !== undefined) {
        recent.delete(oldest);
        saves.delete(oldest);
        listeners.get(oldest)?.forEach((notify) => notify());
      }
    }
  }
  listeners.get(key)?.forEach((notify) => notify());
}

export function useVideoSave(key: string | null) {
  return useSyncExternalStore(
    (notify) => {
      if (!key) return () => {};
      const group = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, group);
      group.add(notify);
      return () => {
        group.delete(notify);
        if (!group.size) listeners.delete(key);
      };
    },
    () => (key ? saves.get(key) : undefined),
  );
}

export async function runVideoSave(
  key: string,
  load: (
    signal: AbortSignal,
    progress: (data: DownloadProgress) => void,
  ) => Promise<{ uri: string; dispose: () => void } | null>,
  write: (uri: string) => Promise<void>,
  failure: (error: unknown) => string,
) {
  const existing = saves.get(key);
  if (existing?.phase === "download" || existing?.phase === "library") return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let downloading = true;
  let written = -1;
  const cancel = () => {
    if (!downloading) return;
    downloading = false;
    clearTimeout(timer);
    controller.abort();
    publish(key, { phase: "cancelled" });
  };
  const advance = (event: DownloadProgress) => {
    // Expo can bridge native Int64 counts as BigInt despite the number types.
    const progress = {
      bytesWritten: Number(event.bytesWritten),
      totalBytes: Number(event.totalBytes),
    };
    if (!downloading || progress.bytesWritten <= written) return;
    written = progress.bytesWritten;
    clearTimeout(timer);
    publish(key, { phase: "download", progress, stalled: false, cancel });
    timer = setTimeout(() => {
      if (downloading) publish(key, { phase: "download", progress, stalled: true, cancel });
    }, 15_000);
  };
  advance({ bytesWritten: 0, totalBytes: -1 });
  try {
    const file = await load(signal, advance);
    downloading = false;
    clearTimeout(timer);
    if (!file) {
      if (!signal.aborted) publish(key, { phase: "failed", reason: failure(null) });
      return;
    }
    try {
      if (signal.aborted) return;
      publish(key, { phase: "library" });
      await write(file.uri);
      publish(key, { phase: "saved" });
    } finally {
      file.dispose();
    }
  } catch (error) {
    if (!signal.aborted) publish(key, { phase: "failed", reason: failure(error) });
  } finally {
    downloading = false;
    clearTimeout(timer);
  }
}
