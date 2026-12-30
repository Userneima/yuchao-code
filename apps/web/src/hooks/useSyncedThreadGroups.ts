import { AuthSettingsWriteScope, EnvironmentId } from "@t3tools/contracts";
import {
  filterNamedThreadGroupsForEnvironment,
  replaceEnvironmentNamedThreadGroups,
  sameNamedThreadGroups,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
  threadGroupEnvironmentId,
  threadKeyEnvironmentId,
} from "@t3tools/shared/threadGrouping";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironments } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { applyThreadGroupEdit, useUiStateStore } from "../uiStateStore";

/**
 * fork: each server stores only its own sidebar thread groups so desktop, local web,
 * hosted web, and mobile share them without leaking groups across hosts.
 */
export function useSyncedThreadGroups(): {
  readonly planEdit: (
    edit: NamedThreadGroupEdit,
    groups: readonly NamedThreadGroup[],
  ) => (() => void) | null;
  readonly canEditThreadGroupEnvironment: (envId: string | null) => boolean;
} {
  const { environments } = useEnvironments();
  const writableEnvIds = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const localGroups = useUiStateStore((store) => store.threadGroups);
  const setThreadGroups = useUiStateStore((store) => store.setThreadGroups);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save thread groups",
  });
  const lastServerByEnvRef = useRef(new Map<string, readonly NamedThreadGroup[]>());
  const seededEnvIdsRef = useRef(new Set<string>());

  const persistForEnv = (
    envId: EnvironmentId,
    prevForEnv: readonly NamedThreadGroup[],
    nextForEnv: readonly NamedThreadGroup[],
  ) => {
    void updateSettings({
      environmentId: envId,
      input: { patch: { sidebarThreadGroups: [...nextForEnv] } },
    }).then((result) => {
      if (result._tag !== "Failure") return;
      const latestServerRaw = appAtomRegistry
        .get(environmentPresentations.presentationsAtom)
        .get(envId)?.serverConfig?.settings.sidebarThreadGroups;
      if (latestServerRaw === undefined) {
        seededEnvIdsRef.current.delete(envId);
      }
      const fallback =
        latestServerRaw !== undefined
          ? filterNamedThreadGroupsForEnvironment(latestServerRaw, envId)
          : prevForEnv;
      const current = useUiStateStore.getState().threadGroups;
      if (
        !sameNamedThreadGroups(filterNamedThreadGroupsForEnvironment(current, envId), nextForEnv)
      ) {
        return;
      }
      setThreadGroups(replaceEnvironmentNamedThreadGroups(current, envId, fallback));
    });
  };

  const canEditThreadGroupEnvironment = (envId: string | null) =>
    !!envId && writableEnvIds.has(EnvironmentId.make(envId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors each connected server's sidebar thread groups into local uiStateStore
  useEffect(() => {
    const activeEnvIds = new Set<string>();
    for (const env of environments) {
      if (env.serverConfig !== null) activeEnvIds.add(env.environmentId);
    }
    for (const envId of lastServerByEnvRef.current.keys()) {
      if (!activeEnvIds.has(envId)) lastServerByEnvRef.current.delete(envId);
    }
    for (const envId of seededEnvIdsRef.current) {
      if (!activeEnvIds.has(envId)) seededEnvIdsRef.current.delete(envId);
    }

    let mergedLocal = localGroups;
    let localChanged = false;
    for (const env of environments) {
      if (env.serverConfig === null) continue;
      const envId = env.environmentId;
      const raw = env.serverConfig.settings.sidebarThreadGroups;
      const serverGroups =
        raw === undefined ? undefined : filterNamedThreadGroupsForEnvironment(raw, envId);
      const canWrite = writableEnvIds.has(envId);
      if (serverGroups === undefined) {
        const localForEnv = filterNamedThreadGroupsForEnvironment(localGroups, envId);
        if (!seededEnvIdsRef.current.has(envId) && canWrite && localForEnv.length > 0) {
          seededEnvIdsRef.current.add(envId);
          persistForEnv(envId, [], localForEnv);
        }
        continue;
      }

      seededEnvIdsRef.current.add(envId);
      const lastSeen = lastServerByEnvRef.current.get(envId);
      if (lastSeen !== undefined && sameNamedThreadGroups(lastSeen, serverGroups)) continue;
      lastServerByEnvRef.current.set(envId, serverGroups);
      const nextMerged = replaceEnvironmentNamedThreadGroups(mergedLocal, envId, serverGroups);
      if (!sameNamedThreadGroups(nextMerged, mergedLocal)) {
        mergedLocal = nextMerged;
        localChanged = true;
      }
    }
    if (localChanged) {
      setThreadGroups(mergedLocal);
    }
  });

  const planEdit = (edit: NamedThreadGroupEdit, groups: readonly NamedThreadGroup[]) => {
    const current = useUiStateStore.getState();
    if (current.threadGroups !== localGroups) return null;
    const owner = "threadKeys" in edit ? null : groups.find((group) => group.id === edit.id);
    const affected = new Set(
      "threadKeys" in edit
        ? edit.threadKeys.map(threadKeyEnvironmentId)
        : [owner ? threadGroupEnvironmentId(owner) : null],
    );
    const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
    const environmentsToWrite: EnvironmentId[] = [];
    let baseline = localGroups;
    for (const id of affected) {
      if (!id || !canEditThreadGroupEnvironment(id)) return null;
      const envId = EnvironmentId.make(id);
      if (!readEnvironmentScope(envId, AuthSettingsWriteScope)) return null;
      const raw = presentations.get(envId)?.serverConfig?.settings.sidebarThreadGroups;
      // A server update can arrive while a native menu or rename dialog is open.
      if (
        raw !== undefined &&
        !sameNamedThreadGroups(
          filterNamedThreadGroupsForEnvironment(raw, envId),
          lastServerByEnvRef.current.get(envId) ??
            filterNamedThreadGroupsForEnvironment(localGroups, envId),
        )
      )
        return null;
      environmentsToWrite.push(envId);
      baseline = replaceEnvironmentNamedThreadGroups(baseline, envId, groups);
    }
    const next = applyThreadGroupEdit({ ...current, threadGroups: baseline }, edit);
    if (sameNamedThreadGroups(baseline, next.threadGroups)) return null;
    return () => {
      useUiStateStore.setState({
        threadGroups: next.threadGroups,
        collapsedThreadGroupIds: next.collapsedThreadGroupIds,
      });
      for (const envId of environmentsToWrite) {
        if (!presentations.get(envId)?.serverConfig) continue;
        const prevForEnv = filterNamedThreadGroupsForEnvironment(localGroups, envId);
        const nextForEnv = filterNamedThreadGroupsForEnvironment(next.threadGroups, envId);
        if (sameNamedThreadGroups(prevForEnv, nextForEnv)) continue;
        seededEnvIdsRef.current.add(envId);
        persistForEnv(envId, prevForEnv, nextForEnv);
      }
    };
  };

  return { planEdit, canEditThreadGroupEnvironment };
}
