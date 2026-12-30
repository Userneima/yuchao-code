import { useSyncExternalStore } from "react";

type Notice = { name: string; phase: "download" | "saved" | "failed"; reason?: string };
let current: Notice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function showDownloadNotice(notice: Notice | null) {
  clearTimeout(timer);
  current = notice;
  if (notice)
    timer = setTimeout(() => showDownloadNotice(null), notice.phase === "failed" ? 6000 : 3000);
  listeners.forEach((fn) => fn());
}
export function useDownloadNotice() {
  return useSyncExternalStore(subscribe, () => current);
}
