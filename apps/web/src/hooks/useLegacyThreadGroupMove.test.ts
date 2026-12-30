import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { NamedThreadGroup } from "@t3tools/shared/threadGrouping";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useLegacyThreadGroupMove } from "./useLegacyThreadGroupMove";

const state = vi.hoisted(() => ({
  writable: true,
  server: [] as NamedThreadGroup[],
  local: [] as NamedThreadGroup[],
  save: vi.fn(),
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () =>
      new Map([["env", { serverConfig: { settings: { sidebarThreadGroups: state.server } } }]]),
  },
}));
vi.mock("../state/presentation", () => ({ environmentPresentations: { presentationsAtom: {} } }));
vi.mock("../state/server", () => ({ serverEnvironment: { updateSettings: {} } }));
vi.mock("../state/session", () => ({ readEnvironmentScope: () => state.writable }));
vi.mock("../state/entities", () => ({ readThreadShell: () => ({ projectId: "source" }) }));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => state.save }));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: { getState: () => ({ threadGroups: state.local }) },
}));

const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("t") };
const destination = ProjectId.make("destination");
const legacy = { id: "old", name: "Old", threadKeys: ["env:t"] };
describe("moving threads on legacy hosts", () => {
  beforeEach(() => {
    state.writable = true;
    state.server = state.local = [legacy];
    state.save.mockClear();
  });

  it("removes just the moving member from the latest server snapshot", () => {
    const detach = useLegacyThreadGroupMove()(thread)!;
    const other = { id: "other", name: "Other", threadKeys: ["env:other"] };
    state.server = [{ ...legacy, name: "Renamed", threadKeys: ["env:t", "env:new"] }, other];
    detach(destination);
    expect(state.save).toHaveBeenCalledExactlyOnceWith({
      environmentId: "env",
      input: {
        patch: {
          sidebarThreadGroups: [{ ...legacy, name: "Renamed", threadKeys: ["env:new"] }, other],
        },
      },
    });
  });

  it("does not issue a second removal on project-aware hosts", () => {
    state.server = [{ ...legacy, projectId: "source" }];
    expect(useLegacyThreadGroupMove()(thread)).toBeUndefined();
  });

  it("leaves the group intact when only the workspace folder changes", () => {
    useLegacyThreadGroupMove()(thread)!(ProjectId.make("source"));
    expect(state.save).not.toHaveBeenCalled();
  });

  it.each(["server", "local"] as const)("protects a replacement %s membership", (location) => {
    const detach = useLegacyThreadGroupMove()(thread)!;
    state[location] = [{ ...legacy, id: "replacement" }];
    detach(destination);
    expect(state.save).not.toHaveBeenCalled();
  });

  it("checks settings permission again after the move", () => {
    const detach = useLegacyThreadGroupMove()(thread)!;
    state.writable = false;
    detach(destination);
    expect(state.save).not.toHaveBeenCalled();
  });
});
