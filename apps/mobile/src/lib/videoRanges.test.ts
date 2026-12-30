import { beforeEach, expect, it, vi } from "vite-plus/test";
import { cachedVideoForSave, playbackUrl } from "./videoRanges";

const controls = vi.hoisted(() => ({
  openVideoRanges: vi.fn(),
  advanceVideoRanges: vi.fn(),
  closeVideoRanges: vi.fn(),
}));
vi.mock("expo", () => ({ requireNativeModule: () => controls }));
const url = "https://host.test/api/assets/token/video.mp4";
const session = { id: "one", size: "100", bytes: "60", uri: "file:///cache/clip.mp4" };

beforeEach(() => {
  vi.resetAllMocks();
  controls.closeVideoRanges.mockResolvedValue(undefined);
  controls.openVideoRanges.mockResolvedValue(session);
});

it("reports playback bytes before fetching missing blocks and pins through the gallery write", async () => {
  const progress = vi.fn();
  controls.advanceVideoRanges.mockResolvedValueOnce(80).mockResolvedValueOnce(100);
  const file = await cachedVideoForSave(url, new AbortController().signal, progress);
  expect(progress.mock.calls.map(([event]) => event.bytesWritten)).toEqual([60, 80, 100]);
  expect(file?.uri).toBe(session.uri);
  expect(controls.closeVideoRanges).not.toHaveBeenCalled();
  file?.dispose();
  file?.dispose();
  expect(controls.closeVideoRanges).toHaveBeenCalledTimes(1);
});
it("cancels a save without releasing the player and preserves media fragments", async () => {
  const player = new AbortController();
  const save = new AbortController();
  controls.openVideoRanges.mockResolvedValueOnce({ ...session, id: "player" });
  expect(await playbackUrl(url + "#t=8", player.signal)).toBe(session.uri + "#t=8");
  controls.advanceVideoRanges.mockImplementation(async () => {
    save.abort();
    return 100;
  });
  const progress = vi.fn();
  await expect(cachedVideoForSave(url, save.signal, progress)).rejects.toThrow();
  expect(progress).toHaveBeenCalledTimes(1);
  expect(controls.closeVideoRanges.mock.calls).toEqual([["one"]]);
  player.abort();
  expect(controls.closeVideoRanges.mock.calls).toEqual([["one"], ["player"]]);
});
it("never falls back to a second whole download after a version mismatch", async () => {
  controls.advanceVideoRanges.mockRejectedValue(new Error("changed"));
  await expect(cachedVideoForSave(url, new AbortController().signal, vi.fn())).rejects.toThrow(
    "changed",
  );
  expect(controls.closeVideoRanges).toHaveBeenCalledWith("one");
});
it("passes through local files and old hosts without a trusted revision", async () => {
  const { signal } = new AbortController();
  expect(await playbackUrl(session.uri, signal)).toBe(session.uri);
  expect(controls.openVideoRanges).not.toHaveBeenCalled();
  controls.openVideoRanges.mockResolvedValue(null);
  expect(await playbackUrl(url, signal)).toBe(url);
  expect(await cachedVideoForSave(url, signal, vi.fn())).toBeNull();
});
