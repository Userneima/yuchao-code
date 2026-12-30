import type { DownloadProgress } from "expo-file-system";

type Lease = { id: string; uri: string; bytes: string; size: string };
type Controls = {
  openVideoRanges?: (uri: string, save: boolean) => Promise<Lease | null>;
  advanceVideoRanges: (id: string) => Promise<number>;
  closeVideoRanges: (id: string) => Promise<void>;
};

// A newly signed host URL is still required. No reuse by filename, bearer token or path alone.
async function acquire(uri: string, signal: AbortSignal, save: boolean) {
  if (signal.aborted || !/^https?:\/\/[^/]+\/.*?api\/assets\//i.test(uri)) return null;
  const { requireNativeModule } = await import("expo");
  const controls = requireNativeModule<Controls>("T3NativeControls");
  const lease = await controls.openVideoRanges?.(uri, save).catch(() => null);
  if (!lease) return null;
  let closed = false;
  const dispose = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", dispose);
    void controls.closeVideoRanges(lease.id).catch(() => {});
  };
  if (signal.aborted) {
    dispose();
    return null;
  }
  signal.addEventListener("abort", dispose, { once: true });
  return { ...lease, dispose, advance: () => controls.advanceVideoRanges(lease.id) };
}

export async function playbackUrl(uri: string, signal: AbortSignal) {
  const lease = await acquire(uri, signal, false);
  if (!lease) return uri;
  const fragment = uri.indexOf("#");
  return fragment < 0 ? lease.uri : lease.uri + uri.slice(fragment);
}

export async function cachedVideoForSave(
  uri: string,
  signal: AbortSignal,
  onProgress: (progress: DownloadProgress) => void,
) {
  const lease = await acquire(uri, signal, true);
  if (!lease) return null;
  try {
    const totalBytes = Number(lease.size);
    let bytesWritten = Number(lease.bytes);
    onProgress({ bytesWritten, totalBytes });
    while (bytesWritten < totalBytes) {
      signal.throwIfAborted();
      const next = Number(await lease.advance());
      signal.throwIfAborted();
      if (next <= bytesWritten || next > totalBytes || !Number.isSafeInteger(next)) {
        throw new Error("Invalid cached video range");
      }
      bytesWritten = next;
      onProgress({ bytesWritten, totalBytes });
    }
    signal.throwIfAborted();
    return { uri: lease.uri, dispose: lease.dispose };
  } catch (error) {
    lease.dispose();
    throw error;
  }
}
