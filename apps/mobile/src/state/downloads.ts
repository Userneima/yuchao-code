import { cachedVideoForSave } from "../lib/videoRanges";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as Haptics from "expo-haptics";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { downloadAttachmentForPreview, downloadFileName } from "../lib/attachmentDownload";
import { loadLocalAttachmentPreview } from "../lib/localAttachmentPreview";
import { normalizeNativeMarkdownUrl } from "../lib/markdownLinks";
import type { MediaActionsSource } from "../lib/mediaActionsSource";
import { mediaLibraryKind, saveToMediaLibrary } from "../lib/saveToMediaLibrary";
import { refreshAssetUrl } from "./assets";
import { showDownloadNotice } from "./downloadNotice";
import { beginDownload } from "./downloadHistory";
import { canReadHostMedia } from "./mediaActions";
import { runVideoSave, videoSaveKey } from "./videoSaves";

// Suppress repeated taps while the completion notice is still visible.
let lastSaved: { key: string; at: number } | undefined;
export function startDownload(
  source: MediaActionsSource,
  retryId?: string,
  feedback?: { saved: () => void; failed: (reason: string) => void },
) {
  void Haptics.selectionAsync().catch(() => {});
  const gallery = mediaLibraryKind(source.mimeType) === "video";
  const key = videoSaveKey(source);
  if (!gallery && !retryId && lastSaved?.key === key && Date.now() - lastSaved.at < 3000) {
    showDownloadNotice({ name: source.name, phase: "saved" });
    return;
  }
  if (!retryId) showDownloadNotice({ name: source.name, phase: "download" });
  const host =
    "resource" in source &&
    ["workspace-file", "media-file", "draft-workspace-file"].includes(source.resource._tag)
      ? source.environmentId
      : null;
  const check = () => {
    if (!canReadHostMedia(host))
      throw new Error(m(msg("The file could not be loaded. Reconnect and try again.")));
  };
  const name = downloadFileName(source.name.replace(/[:%?#]/g, "_"), source.mimeType);
  const receipt = beginDownload(source, gallery, name, retryId);
  let copy = false;
  void runVideoSave(
    key,
    async (signal, onProgress) => {
      check();
      if ("attachment" in source) {
        copy = true;
        return loadLocalAttachmentPreview(source.attachment, signal);
      }
      const url =
        "uri" in source
          ? normalizeNativeMarkdownUrl(source.uri)
          : await refreshAssetUrl(source.environmentId, source.resource, signal);
      if (!url || signal.aborted) return null;
      check();
      if (/^(file|content):/i.test(url)) {
        copy = true;
        return { uri: url, dispose: () => {} };
      }
      if (gallery) {
        const file = await cachedVideoForSave(url, signal, onProgress);
        if (file || signal.aborted) return file;
      }
      return downloadAttachmentForPreview({ url, attachment: source, signal, onProgress });
    },
    async (uri) => {
      check();
      if (gallery) {
        await saveToMediaLibrary(uri, source.mimeType, source.name);
        try {
          feedback?.saved();
        } catch {
          /* The system already saved the video. */
        }
      } else {
        await receipt.store(uri, copy);
        lastSaved = { key, at: Date.now() };
        showDownloadNotice({ name: source.name, phase: "saved" });
      }
    },
    (error) => {
      const reason =
        (error ? errorDisplayMessage(error, m) : null) ??
        m(msg("The file could not be loaded. Reconnect and try again."));
      if (feedback) feedback.failed(reason);
      else showDownloadNotice({ name: source.name, phase: "failed", reason });
      return reason;
    },
    receipt,
  );
}
