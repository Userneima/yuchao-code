import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthSettingsWriteScope, type ProjectId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  editNamedThreadGroups,
  filterNamedThreadGroupsForEnvironment,
  namedThreadGroupForKey,
} from "@t3tools/shared/threadGrouping";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiStateStore } from "../uiStateStore";

// Hosts that don't store projectId cannot detach a moved thread themselves.
// Capture membership before the RPC, but never replay that old settings snapshot.
export function useLegacyThreadGroupMove() {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "remove moved thread from legacy group",
  });
  return (thread: ScopedThreadRef, originalProject?: ProjectId) => {
    const source = originalProject ?? readThreadShell(thread)?.projectId;
    const { environmentId } = thread;
    if (!source || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    const key = scopedThreadKey(thread);
    const readGroups = () =>
      appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId)
        ?.serverConfig?.settings.sidebarThreadGroups ?? [];
    const original = namedThreadGroupForKey(readGroups(), key);
    if (!original || original.projectId) return;
    return (destination: ProjectId) => {
      if (
        !destination ||
        destination === source ||
        !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
      )
        return;
      const groups = filterNamedThreadGroupsForEnvironment(readGroups(), environmentId);
      const latest = namedThreadGroupForKey(groups, key);
      const local = namedThreadGroupForKey(useUiStateStore.getState().threadGroups, key);
      if (
        latest?.id !== original.id ||
        latest.projectId ||
        local?.id !== original.id ||
        local.projectId
      )
        return;
      const sidebarThreadGroups = editNamedThreadGroups(groups, {
        type: "remove-threads",
        threadKeys: [key],
      });
      void updateSettings({ environmentId, input: { patch: { sidebarThreadGroups } } });
    };
  };
}
