import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { fileChipMenu, fileChipShareSource, resolveFileChipTarget } from "./fileChipMenu";

describe("resolveFileChipTarget", () => {
  it("resolves a workspace-relative link to both paths", () => {
    expect(resolveFileChipTarget("src/app.ts:12", "/repo")).toEqual({
      fullPath: "/repo/src/app.ts",
      relativePath: "src/app.ts",
    });
  });
});

describe("file chip downloads", () => {
  const threadId = ThreadId.make("thread-1");

  it("offers downloads alongside sharing without requiring a previewable extension", () => {
    const target = resolveFileChipTarget("data/model.bin", "/repo")!;
    expect(fileChipMenu(target).actions.map((action) => action.id)).toEqual(
      expect.arrayContaining(["download", "save"]),
    );
    expect(
      fileChipMenu(target, undefined, undefined, false).actions.map((action) => action.id),
    ).toEqual(["copy-full-path", "copy-relative-path", "open-file"]);
    expect(fileChipShareSource(target, threadId)).toEqual({
      name: "model.bin",
      mimeType: "application/octet-stream",
      resource: {
        _tag: "media-file",
        threadId,
        path: "/repo/data/model.bin",
        disposition: "attachment",
      },
    });
  });

  it.each([
    [
      "/tmp/maria-counter/maria-counter-final.mp4",
      "/tmp/maria-counter/maria-counter-final.mp4",
      "video/mp4",
    ],
  ])("offers a host download for %s", (href, path, mimeType) => {
    const target = resolveFileChipTarget(href, "/repo")!;
    expect(fileChipMenu(target).actions).toContainEqual({
      id: "save",
      title: "Save or share",
    });
    const actions = fileChipMenu(target, undefined, () => "video").actions;
    expect(actions.some((action) => action.id === "download")).toBe(false);
    expect(actions).toEqual(
      expect.arrayContaining([
        { id: "save-to-library", title: "Save video" },
        { id: "save", title: "Share" },
      ]),
    );
    expect(fileChipShareSource(target, threadId)).toEqual({
      name: path.split("/").at(-1),
      mimeType,
      resource: { _tag: "media-file", threadId, path },
    });
  });
});
