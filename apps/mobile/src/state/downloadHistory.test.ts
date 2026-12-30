import { beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

const disk = vi.hoisted(() => ({
  receipts: new Map<string, string>(),
  files: new Map<string, number>(),
  deleted: [] as string[],
  sequence: 0,
}));

vi.mock("../lib/uuid", () => ({
  uuidv4: () => `01234567-89ab-4def-8123-${String(++disk.sequence).padStart(12, "0")}`,
}));
vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseSync: () => ({
    execSync: vi.fn(),
    getAllSync: () => Array.from(disk.receipts.values(), (receipt) => ({ receipt })).reverse(),
    runSync: (sql: string, id: string, receipt: string) => {
      if (sql.startsWith("DELETE")) disk.receipts.delete(id);
      else if (sql.startsWith("INSERT")) disk.receipts.set(id, receipt);
      else throw new Error(sql);
    },
  }),
}));
vi.mock("expo-file-system", () => {
  class Entry {
    uri: string;
    constructor(...segments: (string | Entry)[]) {
      this.uri = segments
        .map((segment) => (typeof segment === "string" ? segment : segment.uri))
        .join("/");
    }
    delete() {
      disk.deleted.push(this.uri);
      disk.files.delete(this.uri);
    }
  }
  class Directory extends Entry {
    create() {}
    get exists() {
      return true;
    }
    list() {
      return Array.from(disk.files.keys()).filter((key) => key.startsWith(this.uri + "/"));
    }
  }
  class File extends Entry {
    get exists() {
      return disk.files.has(this.uri);
    }
    get size() {
      return disk.files.get(this.uri) ?? 0;
    }
    async move(to: File) {
      await this.copy(to);
      this.delete();
      this.uri = to.uri;
    }
    async copy(to: File) {
      if (!this.exists) throw new Error("Missing source");
      disk.files.set(to.uri, this.size);
    }
    rename(name: string) {
      const next = this.uri.slice(0, this.uri.lastIndexOf("/") + 1) + name;
      disk.files.set(next, this.size);
      disk.files.delete(this.uri);
      this.uri = next;
    }
  }
  return { Paths: { document: "file:///app" }, Directory, File };
});

const source = {
  uri: "file:///original/report.pdf",
  name: "report.pdf",
  mimeType: "application/pdf",
};
const progress = {
  phase: "download" as const,
  progress: { bytesWritten: 12, totalBytes: 64 },
  stalled: false,
  cancel: vi.fn(),
};
async function restart() {
  vi.resetModules();
  return import("./downloadHistory");
}

beforeEach(() => {
  disk.receipts.clear();
  disk.deleted.length = 0;
  disk.files.clear();
  disk.files.set(source.uri, 64);
});

it("restores interrupted, uncertain and completed downloads without assuming a gallery write succeeded", async () => {
  const history = await restart();
  history.beginDownload(source, false).update(progress);
  history.beginDownload(source, true).update({ phase: "library" });
  history.beginDownload(source, true).update({ phase: "saved" });
  const task = history.beginDownload(source, false);
  task.update({ phase: "library" });
  await task.store(source.uri, true);
  const restored = await restart();
  const rows = restored.useDownloads();
  expect(rows.map((row) => row.state.phase)).toEqual([
    "saved",
    "saved",
    "unconfirmed",
    "interrupted",
  ]);
  expect(rows[0]?.bytes).toBe(64);
  expect(restored.useActiveDownloadCount()).toBe(0);
  disk.files.delete(restored.localFile(rows[0]!).uri);
  expect((await restart()).useDownloads()[0]?.state.phase).toBe("missing");
});

it("persists a retriable host reference without signed URLs, native paths or raw failure details", async () => {
  const history = await restart();
  const url = "https://example.test/report.pdf?signature=private";
  const environmentId = EnvironmentId.make("env");
  const threadId = ThreadId.make("thread");
  const host = {
    name: source.name,
    mimeType: source.mimeType,
    environmentId,
    threadId,
    resource: { _tag: "workspace-file" as const, threadId, path: "report.pdf" },
  };
  history.beginDownload(host, false).update({ phase: "failed", reason: "sensitive error" });
  history.beginDownload({ ...source, uri: url }, false).update(progress);
  history
    .beginDownload({ ...host, resource: { _tag: "github-media", url, cwd: "/private" } }, false)
    .update(progress);
  history.beginDownload(source, false).update(progress);
  expect([...disk.receipts.values()].join("")).not.toMatch(
    /signature|private|original|sensitive error/,
  );
  expect((await restart()).useDownloads().map((row) => row.source)).toEqual([
    undefined,
    undefined,
    undefined,
    host,
  ]);
});

it("protects active transfers and never removes a video from the system gallery", async () => {
  const history = await restart();
  const video = history.beginDownload({ ...source, name: "clip.mp4", mimeType: "video/mp4" }, true);
  for (const state of [progress, { phase: "library" } as const]) {
    video.update(state);
    history.removeDownload(history.useDownloads()[0]!.id);
    expect(history.useActiveDownloadCount()).toBe(1);
    expect(disk.receipts.size).toBe(1);
  }
  video.update({ phase: "saved" });
  const id = history.useDownloads()[0]!.id;
  history.renameDownload(id, "other.mp4");
  expect(history.useDownloads()[0]?.name).toBe("clip.mp4");
  history.removeDownload(id);
  expect(disk.deleted).toEqual([]);
  expect((await restart()).useDownloads()).toEqual([]);
});

it("renames and removes only the app copy inside its own folder", async () => {
  const history = await restart();
  const task = history.beginDownload(source, false);
  task.update(progress);
  await task.store(source.uri, true);
  task.update({ phase: "saved" });
  const id = history.useDownloads()[0]!.id;
  for (const invalid of [
    "",
    "..",
    "../escape",
    "x\\y",
    "%2f",
    "file:invalid",
    "a\0b",
    "文".repeat(86),
  ]) {
    expect(() => history.renameDownload(id, invalid)).toThrow();
  }
  history.renameDownload(id, "报告.pdf");
  const restored = await restart();
  const row = restored.useDownloads()[0]!;
  expect(row.name).toBe("报告.pdf");
  expect(row.state.phase).toBe("saved");
  const folder = `file:///app/t3-downloads/${id}`;
  restored.removeDownload(id);
  expect(disk.deleted).toEqual([folder + "/报告.pdf", folder]);
  expect([...disk.files.keys()]).toEqual([source.uri]);
  expect((await restart()).useDownloads()).toEqual([]);
});

it("replaces a failed receipt on retry and moves the temporary file once", async () => {
  const history = await restart();
  history.beginDownload(source, false).update({ phase: "cancelled" });
  const id = history.useDownloads()[0]!.id;
  const retry = history.beginDownload(source, false, source.name, id);
  retry.update(progress);
  expect(history.useDownloads()).toHaveLength(1);
  const temp = "file:///cache/report.pdf";
  disk.files.set(temp, 64);
  await retry.store(temp, false);
  retry.update({ phase: "saved" });
  expect(disk.files.has(temp)).toBe(false);
  expect((await restart()).useDownloads()).toMatchObject([
    { id, bytes: 64, state: { phase: "saved" } },
  ]);
});

it("reuses a cancelled inline download and protects an open file during bulk removal", async () => {
  const history = await restart();
  history.beginDownload(source, false).update({ phase: "cancelled" });
  const retry = history.beginDownload({ ...source }, false);
  retry.update(progress);
  await retry.store(source.uri, true);
  retry.update({ phase: "saved" });
  expect(history.useDownloads()).toHaveLength(1);
  const row = history.useDownloads()[0]!;
  await history.withDownloadedFile(row, async () => {
    expect(() => history.removeDownload(row.id)).toThrow();
    expect(() => history.renameDownload(row.id, "new.pdf")).toThrow();
  });
  history.removeDownload(row.id);
  expect(history.useDownloads()).toHaveLength(0);
});

it("restores interrupted receipts before retrying from chat on a cold launch", async () => {
  const host = {
    name: source.name,
    mimeType: source.mimeType,
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    resource: {
      _tag: "workspace-file" as const,
      threadId: ThreadId.make("thread"),
      path: "report.pdf",
    },
  };
  (await restart()).beginDownload(host, false).update(progress);
  const id = [...disk.receipts.keys()][0];
  const history = await restart();
  history.beginDownload(host, false).update(progress);
  expect(history.useDownloads()).toMatchObject([{ id, state: { phase: "download" } }]);
});
