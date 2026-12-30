import {
  AuthFilesystemReadScope,
  EnvironmentId,
  ThreadId,
  type AuthSessionState,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  sessions: new Map<string, Pick<AuthSessionState, "authenticated" | "scopes">>(),
  refresh: vi.fn(),
  download: vi.fn(),
  downloadPreview: vi.fn(),
  saveImage: vi.fn(),
  shareLocal: vi.fn(),
  shareDraft: vi.fn(),
  navigate: vi.fn(),
  copy: vi.fn(),
  toast: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("../state/downloadHistory", () => ({
  beginDownload: () => ({ update: vi.fn() }),
  useActiveDownloadCount: () => 0,
}));
vi.mock("../components/ui/Dialog", () => ({ alert: state.alert }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Platform: { OS: "android" },
  ToastAndroid: { show: state.toast, SHORT: 0 },
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback };
});
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock("./markdownLinks", () => ({
  normalizeNativeMarkdownUrl: (uri: string) => uri,
}));
vi.mock("../state/assets", () => ({
  refreshAssetUrl: state.refresh,
  useRefreshAssetUrl: (environmentId: string, resource: unknown) => () =>
    state.refresh(environmentId, resource),
}));
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: (environmentId: string) => environmentId },
}));
vi.mock("../state/query", () => ({
  useEnvironmentQuery: (environmentId: string) => ({
    data: state.sessions.get(environmentId) ?? null,
    error: null,
  }),
}));
vi.mock("../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (environmentId: string) => {
      const session = state.sessions.get(environmentId);
      return session === undefined ? AsyncResult.initial() : AsyncResult.success(session);
    },
  },
}));
vi.mock("./attachmentDownload", () => ({
  downloadAndShareAttachment: state.download,
  downloadAttachmentForPreview: state.downloadPreview,
  shareLocalAttachment: state.shareLocal,
}));
vi.mock("./saveToMediaLibrary", () => ({
  mediaLibraryKind: (mimeType: string) =>
    mimeType === "image/png" ? "image" : mimeType === "video/mp4" ? "video" : null,
  saveToMediaLibrary: state.saveImage,
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: async () => {},
  NotificationFeedbackType: { Success: "success" },
}));
vi.mock("./copyTextWithHaptic", () => ({ copyTextWithHaptic: state.copy }));
vi.mock("./localAttachmentPreview", () => ({
  loadLocalAttachmentPreview: async () => ({ share: state.shareDraft, dispose: vi.fn() }),
}));

import { useMediaActions } from "../state/mediaActions";
import type { MediaActionsSource } from "./mediaActionsSource";

const environmentId = EnvironmentId.make("media-environment");
const otherEnvironmentId = EnvironmentId.make("other-environment");
const threadId = ThreadId.make("media-thread");
const granted: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [AuthFilesystemReadScope],
};
const denied: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [],
};

function hostSource(_tag: "workspace-file" | "media-file" = "media-file"): MediaActionsSource {
  return {
    environmentId,
    threadId,
    resource: { _tag, threadId, path: "/repo/image.png" },
    reference: { kind: "file", path: "/repo/image.png", relativePath: "image.png" },
    name: "image.png",
    mimeType: "image/png",
  };
}

let root: ReturnType<typeof createRoot>;
let current: ReturnType<typeof useMediaActions>;
function mountMedia(source: MediaActionsSource, videoMenuOnly = false) {
  function Probe() {
    current = useMediaActions(source, undefined, { videoMenuOnly });
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  return current;
}

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.sessions.clear();
  state.sessions.set(environmentId, denied);
  state.refresh.mockReset().mockResolvedValue("https://host.test/image.png");
  state.download.mockReset().mockResolvedValue(undefined);
  state.downloadPreview.mockReset();
  state.saveImage.mockReset().mockResolvedValue(undefined);
  state.shareLocal.mockReset().mockResolvedValue(undefined);
  state.shareDraft.mockReset().mockResolvedValue(undefined);
  state.navigate.mockReset();
  state.copy.mockReset();
});

it.each(["media-file"] as const)(
  "blocks denied %s sharing and file opening while preserving path copying",
  async (_tag) => {
    const media = mountMedia(hostSource(_tag));
    await media.share();
    media.actions.find(({ id }) => id === "open-file")!.run();
    media.actions.find(({ id }) => id === "copy-full-path")!.run();

    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.copy).toHaveBeenCalledWith("/repo/image.png");
    expect(media.actions.find(({ id }) => id === "save")?.disabled).toBe(true);
    expect(media.actions.find(({ id }) => id === "save-to-library")?.disabled).toBe(true);
    expect(media.actions.find(({ id }) => id === "open-file")?.disabled).toBe(true);
  },
);

it.each([false, true])("uses the media environment's grant (allowed: %s)", async (allowed) => {
  state.sessions.set(environmentId, allowed ? granted : denied);
  state.sessions.set(otherEnvironmentId, allowed ? denied : granted);

  const media = mountMedia(hostSource());
  await act(async () => {
    await media.share();
  });

  expect(state.refresh).toHaveBeenCalledTimes(allowed ? 1 : 0);
  expect(state.download).toHaveBeenCalledTimes(allowed ? 1 : 0);
});

it.each(["https://cdn.test/image.png", "file:///device/image.png"])(
  "shares direct media without a host grant: %s",
  async (uri) => {
    const media = mountMedia({ uri, name: "image.png", mimeType: "image/png" });
    await act(async () => {
      await media.share();
    });

    expect(state.refresh).not.toHaveBeenCalled();
    expect(uri.startsWith("file:") ? state.shareLocal : state.download).toHaveBeenCalledOnce();
  },
);

it("saves a host image from its downloaded file, then removes the file", async () => {
  state.sessions.set(environmentId, granted);
  const disposed = Promise.withResolvers<void>();
  state.downloadPreview.mockResolvedValue({
    uri: "file:///cache/image.png",
    dispose: disposed.resolve,
  });

  const media = mountMedia(hostSource());
  await act(async () => {
    media.actions.find(({ id }) => id === "save-to-library")!.run();
    await disposed.promise;
  });

  expect(state.downloadPreview).toHaveBeenCalledWith(
    expect.objectContaining({ url: "https://host.test/image.png" }),
  );
  expect(state.saveImage).toHaveBeenCalledWith("file:///cache/image.png", "image/png", "image.png");
});

it("reports byte advances, lets a stalled download be cancelled and protects the gallery handoff", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<null>();
  const library = Promise.withResolvers<void>();
  state.downloadPreview
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ uri: "file:///cache/video.mp4", dispose: vi.fn() });
  state.saveImage.mockReturnValueOnce(library.promise);
  mountMedia({ uri: "https://host.test/stall.mp4", name: "video.mp4", mimeType: "video/mp4" });
  const title = () => current.actions.find((a) => a.id === "save-to-library")?.title;
  let first: Promise<void> | undefined;
  await act(async () => {
    first = current.saveToLibrary();
  });
  expect(title()).toBe("Connecting…");
  const { onProgress, signal } = state.downloadPreview.mock.calls[0]![0];
  act(() => vi.advanceTimersByTime(15000));
  expect(title()).toBe("No progress");
  act(() => onProgress({ bytesWritten: BigInt(2), totalBytes: BigInt(-1) }));
  expect(current.transferSize).toBe("1 KB");
  expect(title()).toBe("Downloading…");
  act(() => onProgress({ bytesWritten: BigInt(42), totalBytes: BigInt(100) }));
  expect(title()).toBe("Downloading 42%");
  act(() => vi.advanceTimersByTime(14000));
  act(() => onProgress({ bytesWritten: BigInt(42), totalBytes: BigInt(100) }));
  act(() => vi.advanceTimersByTime(1000));
  expect(title()).toBe("No progress");
  act(() => onProgress({ bytesWritten: 43, totalBytes: 100 }));
  expect(title()).toBe("Downloading 43%");
  act(() => onProgress({ bytesWritten: 100, totalBytes: 100 }));
  expect(title()).toBe("Downloading 99%");
  act(() => current.cancelDownload?.());
  expect(signal.aborted).toBe(true);
  expect(title()).toBe("Retry");
  let retry: Promise<void> | undefined;
  await act(async () => {
    retry = current.saveToLibrary();
  });
  await act(async () => {
    pending.resolve(null);
    await first;
  });
  expect(title()).toBe("Saving to gallery…");
  expect(current.cancelDownload).toBeUndefined();
  await act(async () => {
    library.resolve();
    await retry;
  });
  expect(current.saved).toBe(true);
  expect(current.showSavedToast).toBe(false);
  expect(state.saveImage).toHaveBeenCalledOnce();
});

it("releases the file after a gallery failure and allows a fresh save", async () => {
  const dispose = vi.fn();
  state.downloadPreview.mockResolvedValue({ uri: "file:///cache/video.mp4", dispose });
  state.saveImage.mockRejectedValueOnce(new Error("Permission denied"));
  mountMedia({ uri: "https://host.test/video.mp4", name: "video.mp4", mimeType: "video/mp4" });
  await act(async () => {
    await current.saveToLibrary();
  });
  expect(current.retryVideo).toBe(true);
  expect(current.saved).toBe(false);
  expect(dispose).toHaveBeenCalledOnce();
  await act(async () => {
    await current.saveToLibrary();
  });
  expect(current.retryVideo).toBe(false);
  expect(current.saved).toBe(true);
  expect(dispose).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "continues across thread switches and remembers the gallery result (success: %s)",
  async (success) => {
    const source = {
      ...hostSource(success ? "media-file" : "workspace-file"),
      name: "clip.mp4",
      mimeType: "video/mp4",
    };
    state.sessions.set(environmentId, granted);
    const transfer = Promise.withResolvers<{ uri: string; dispose: () => void }>();
    const gallery = Promise.withResolvers<void>();
    const dispose = vi.fn();
    state.downloadPreview.mockReturnValueOnce(transfer.promise);
    state.saveImage.mockReturnValueOnce(gallery.promise);
    mountMedia(source);
    let done: Promise<void> | undefined;
    await act(async () => {
      done = current.saveToLibrary();
    });
    const { signal, onProgress } = state.downloadPreview.mock.calls[0]![0];
    act(() => root.unmount());
    expect(signal.aborted).toBe(false);
    mountMedia({ ...source, environmentId: otherEnvironmentId });
    onProgress({ bytesWritten: 48000000, totalBytes: 126000000 });
    expect(current.saving).toBe(false);
    act(() => root.unmount());
    mountMedia({ ...source });
    expect(current.transferSize).toBe("48.0 MB / 126.0 MB");
    await act(async () => {
      await current.saveToLibrary();
      await current.share();
    });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.downloadPreview).toHaveBeenCalledOnce();
    act(() => root.unmount());
    await act(async () => {
      transfer.resolve({ uri: "file:///cache/clip.mp4", dispose });
    });
    mountMedia(source);
    expect(current.saving).toBe(true);
    expect(current.cancelDownload).toBeUndefined();
    expect(dispose).not.toHaveBeenCalled();
    act(() => root.unmount());
    if (success) gallery.resolve();
    else gallery.reject(new Error("No space"));
    await done;
    mountMedia(source);
    expect(current.saved).toBe(success);
    expect(current.videoFailure).toBe(success ? null : "No space");
    expect(state.saveImage).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  },
);

it("cancels URL preparation and ignores a late signed link", async () => {
  state.sessions.set(environmentId, granted);
  const url = Promise.withResolvers<string>();
  state.refresh.mockReturnValueOnce(url.promise);
  mountMedia({
    ...hostSource(),
    threadId: ThreadId.make("signing"),
    name: "signing.mp4",
    mimeType: "video/mp4",
  });
  let done: Promise<void> | undefined;
  await act(async () => {
    done = current.saveToLibrary();
  });
  act(() => current.cancelDownload?.());
  expect(state.refresh.mock.calls[0]![2].aborted).toBe(true);
  url.resolve("https://host.test/late.mp4");
  await done;
  expect(state.downloadPreview).not.toHaveBeenCalled();
  expect(current.retryVideo).toBe(true);
});

it("keeps active saves independent of cancellations and the recent result limit", async () => {
  const source = { uri: "https://host.test/active.mp4", name: "active.mp4", mimeType: "video/mp4" };
  const pending = Promise.withResolvers<null>();
  state.downloadPreview.mockReturnValueOnce(pending.promise);
  mountMedia(source);
  let done: Promise<void> | undefined;
  await act(async () => {
    done = current.saveToLibrary();
  });
  const { signal, onProgress } = state.downloadPreview.mock.calls[0]![0];
  act(() => root.unmount());
  for (let i = 0; i < 33; i++) {
    mountMedia({ ...source, uri: "file:///cache/" + i + ".mp4" });
    await act(async () => {
      await current.saveToLibrary();
    });
    expect(current.saved).toBe(true);
    act(() => root.unmount());
  }
  onProgress({ bytesWritten: 5000, totalBytes: -1 });
  mountMedia(source);
  expect(current.transferSize).toBe("5 KB");
  expect(signal.aborted).toBe(false);
  act(() => current.cancelDownload?.());
  expect(signal.aborted).toBe(true);
  pending.resolve(null);
  await done;
  expect(state.saveImage).toHaveBeenCalledTimes(33);
});

it("offers cancellation and reports a failed retry from a thumbnail menu", async () => {
  const pending = Promise.withResolvers<null>();
  state.downloadPreview
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("No space"));
  mountMedia({ uri: "https://host.test/tile.mp4", name: "tile.mp4", mimeType: "video/mp4" }, true);
  await act(async () => {
    void current.saveToLibrary();
  });
  act(() => current.actions.find((a) => a.id === "cancel-download")!.run());
  pending.resolve(null);
  expect(current.retryVideo).toBe(true);
  await act(async () => {
    await current.saveToLibrary();
  });
  expect(state.alert).toHaveBeenCalledWith("Could not save video", "No space");
  expect(current.actions.some((a) => a.id === "cancel-download")).toBe(false);
});
