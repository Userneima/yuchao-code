import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ProjectId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadListV2ShelfPreferences } from "./use-thread-list-v2-shelf-preferences";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";

// The home undo toast is obscured by the arrangement and workspace sheets. Keep
// the result in the presenting sheet until the user accepts or reverses the move.
export function useMoveThreadToProject() {
  const { prepareLegacyMove } = useThreadListV2ShelfPreferences();
  const gt = useGT();
  const m = useMessages();
  const move = useAtomCommand(projectEnvironment.moveThread, { reportFailure: false });
  return async (thread: EnvironmentThreadShell, destination: ProjectId, canReturn: boolean) => {
    const send = (projectId: ProjectId) =>
      move({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, projectId },
      });
    const leaveLegacyGroup =
      destination !== thread.projectId
        ? prepareLegacyMove(scopedThreadKey(thread.environmentId, thread.id))
        : undefined;
    const result = await send(destination);
    if (result._tag === "Failure") {
      Dialog.alert(
        gt`Could not move thread`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not change the workspace.`,
      );
      return false;
    }
    const warning = (tasks: ReadonlyArray<{ readonly title: string }>) =>
      gt`Scheduled tasks paused: ${{ tasks: tasks.map((task) => task.title).join(", ") }}. Review the check commands in Settings before turning them back on.`;
    const paused = result.value.pausedScheduledTasks ?? [];
    const message = paused.length ? warning(paused) : undefined;
    // No project is a managed folder and cannot be targeted by a project move.
    if (!canReturn) {
      leaveLegacyGroup?.();
      if (message) Dialog.alert(gt`Thread moved`, message);
      return true;
    }
    const undo = await new Promise<boolean>((resolve) => {
      Dialog.confirm({
        title: gt`Thread moved`,
        ...(message ? { message } : {}),
        cancelText: gt`Done`,
        confirmText: gt`Undo`,
        onCancel: () => resolve(false),
        onConfirm: () => resolve(true),
      });
    });
    if (undo) {
      const reversed = await send(thread.projectId);
      if (reversed._tag === "Failure") {
        leaveLegacyGroup?.();
        Dialog.alert(
          gt`Failed to undo move`,
          errorDisplayMessage(squashAtomCommandFailure(reversed), m) ??
            gt`Could not change the workspace.`,
        );
      } else if (reversed.value.pausedScheduledTasks?.length) {
        Dialog.alert(gt`Scheduled tasks paused`, warning(reversed.value.pausedScheduledTasks));
      }
    } else {
      leaveLegacyGroup?.();
    }
    return true;
  };
}
