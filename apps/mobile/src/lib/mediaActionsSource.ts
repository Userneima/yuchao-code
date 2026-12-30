import type { MediaReference } from "@t3tools/client-runtime/media-reference";
import type { AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { FileBackedComposerAttachment } from "./composerImages";

export type AttachPreviewFile = (
  loadFile: (signal: AbortSignal) => Promise<{
    readonly uri: string;
    readonly name: string;
    readonly mimeType: string;
    readonly dispose: () => void;
  } | null>,
  /** Text placed after the attached image, such as a video frame's source and timestamp. */
  citation?: string,
) => Promise<void>;

export type MediaActionsSource = {
  readonly reference?: MediaReference;
  readonly name: string;
  readonly mimeType: string;
  readonly sourceIdentifier?: string;
} & (
  | { readonly uri: string }
  | { readonly attachment: FileBackedComposerAttachment }
  | {
      readonly environmentId: EnvironmentId;
      readonly threadId?: ThreadId;
      readonly resource: AssetResource;
    }
);

export function videoSaveKey(source: MediaActionsSource): string {
  if ("resource" in source) {
    const { resource, environmentId } = source;
    if (resource._tag === "attachment")
      return JSON.stringify([environmentId, "attachment", resource.attachmentId]);
    if ("path" in resource && "disposition" in resource) {
      return JSON.stringify([
        environmentId,
        source.threadId,
        { ...resource, disposition: undefined },
      ]);
    }
    return JSON.stringify([environmentId, source.threadId, resource]);
  }
  return JSON.stringify(["uri", "uri" in source ? source.uri : source.attachment.fileUri]);
}
