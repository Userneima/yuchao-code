import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { makeThreadShellFixture } from "../../test-fixtures";
import { useMoveThreadToProject } from "./useMoveThreadToProject";

const state = vi.hoisted(() => ({
  move: vi.fn(),
  cleanup: vi.fn(),
  prepare: vi.fn(),
  undo: false,
}));
vi.mock("../../state/projects", () => ({ projectEnvironment: { moveThread: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.move }));
vi.mock("./use-thread-list-v2-shelf-preferences", () => ({
  useThreadListV2ShelfPreferences: () => ({ prepareLegacyMove: state.prepare }),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: (dialog: { onCancel: () => void; onConfirm: () => void }) =>
    state.undo ? dialog.onConfirm() : dialog.onCancel(),
}));
vi.mock("@t3tools/client-runtime/errors", () => ({ errorDisplayMessage: () => "Error" }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ squashAtomCommandFailure: vi.fn() }));
vi.mock("gt-react-native", () => ({ useGT: () => String.raw, useMessages: () => ({}) }));

const source = makeThreadShellFixture({
  environmentId: EnvironmentId.make("env"),
  id: ThreadId.make("moving"),
  title: "Moving",
  projectId: ProjectId.make("from"),
});
const destination = ProjectId.make("to");
const success = { _tag: "Success", value: {} };
const failure = { _tag: "Failure" };

beforeEach(() => {
  vi.clearAllMocks();
  state.prepare.mockReturnValue(state.cleanup);
  state.undo = false;
});

it.each([
  { canReturn: false, undo: false, failedMove: false, failedUndo: false, cleanup: 1 },
  { canReturn: true, undo: false, failedMove: false, failedUndo: false, cleanup: 1 },
  { canReturn: true, undo: true, failedMove: false, failedUndo: false, cleanup: 0 },
  { canReturn: true, undo: true, failedMove: false, failedUndo: true, cleanup: 1 },
  { canReturn: true, undo: false, failedMove: true, failedUndo: false, cleanup: 0 },
])(
  "cleans legacy membership only on a lasting move ($canReturn, $undo, $failedMove, $failedUndo)",
  async ({ canReturn, undo, failedMove, failedUndo, cleanup }) => {
    state.undo = undo;
    state.move.mockResolvedValueOnce(failedMove ? failure : success);
    if (undo) state.move.mockResolvedValueOnce(failedUndo ? failure : success);
    const move = useMoveThreadToProject();
    expect(await move(source, destination, canReturn)).toBe(!failedMove);
    expect(state.prepare).toHaveBeenCalledWith("env:moving");
    expect(state.prepare).toHaveBeenCalledBefore(state.move);
    expect(state.move).toHaveBeenCalledTimes(undo ? 2 : 1);
    expect(state.cleanup).toHaveBeenCalledTimes(cleanup);
    if (cleanup) expect(state.move).toHaveBeenCalledBefore(state.cleanup);
  },
);
