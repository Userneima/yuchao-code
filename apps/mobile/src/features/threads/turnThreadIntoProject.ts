import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { namedThreadGroupForKey } from "@t3tools/shared/threadGrouping";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { removeMovedLegacyMember } from "./thread-group-scope";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";

/** A No project thread that already has its own folder, on a server that can promote it. */
export function canTurnThreadIntoProject(thread: EnvironmentThreadShell): boolean {
  if (thread.worktreePath === null) return false;
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId);
  if (config?.environment.capabilities.threadProjectFromScratch !== true) return false;
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
    }),
  );
  return project?.isScratch === true;
}

// Scratch moves bypass the project picker and its undo flow.
export function prepareScratchGroupMove(thread: EnvironmentThreadShell) {
  const { environmentId } = thread;
  const key = scopedThreadKey(environmentId, thread.id);
  const read = () =>
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.settings
      .sidebarThreadGroups ?? [];
  if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
  const original = namedThreadGroupForKey(read(), key);
  if (!original || original.projectId) return;
  return (destination: string) => {
    if (
      destination === thread.projectId ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    )
      return;
    const sidebarThreadGroups = removeMovedLegacyMember(read(), key, original);
    if (sidebarThreadGroups)
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { sidebarThreadGroups } } },
        { reportFailure: true },
      );
  };
}

export async function turnThreadIntoProject(thread: EnvironmentThreadShell): Promise<void> {
  const title = m(msg("Could not turn thread into a project"));
  if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) {
    Dialog.alert(title, m(msg("This connection cannot change threads.")));
    return;
  }
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const detach = prepareScratchGroupMove(thread);
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.createFromThread,
    { environmentId: thread.environmentId, input: { threadId: thread.id } },
    { reportFailure: false },
  );
  if (result._tag === "Success") detach?.(result.value.projectId);
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(title, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
  }
}
