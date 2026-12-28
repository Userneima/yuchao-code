import { renderToStaticMarkup } from "react-dom/server";
import { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { makeThreadShellFixture } from "../../test-fixtures";
import { useMakeThreadIndependent } from "./useMakeThreadIndependent";

const { submit, confirm } = vi.hoisted(() => ({
  submit: vi.fn(),
  confirm: vi.fn<(options: { onConfirm: () => void }) => void>(),
}));
vi.mock("../../state/thread-row-permissions-atom", () => ({ threadRowPermissionsAtom: {} }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("gt-react-native", () => ({
  useGT: () => (strings: TemplateStringsArray) => strings.join(""),
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm }));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { threadMakeIndependent: true } },
  }),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { makeIndependent: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => submit }));

it("offers detachment while running, waits for confirmation and hides it once independent", () => {
  const parent = ThreadId.make("parent");
  const thread = makeThreadShellFixture({
    lineage: { parentThreadId: parent, rootThreadId: parent, relationshipToParent: "subagent" },
    runtime: {
      status: "running",
      activeRunId: RunId.make("running-child"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-06-02T00:00:00.000Z",
    },
  });
  const report = vi.fn<(value: ReturnType<typeof useMakeThreadIndependent>) => void>();
  function Probe() {
    report(useMakeThreadIndependent(thread.environmentId));
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const actions = report.mock.calls[0]![0];
  expect(actions.actions(thread)).toMatchObject([{ id: "make-independent" }]);
  actions.convert(thread);
  expect(submit).not.toHaveBeenCalled();
  confirm.mock.calls[0]![0].onConfirm();
  expect(submit).toHaveBeenCalledWith({
    environmentId: thread.environmentId,
    input: { threadId: thread.id },
  });
  expect(
    actions.actions({
      ...thread,
      lineage: { parentThreadId: null, rootThreadId: thread.id, relationshipToParent: null },
    }),
  ).toEqual([]);
});
