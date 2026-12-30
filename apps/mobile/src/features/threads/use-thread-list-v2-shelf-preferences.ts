import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  isGroupedThreadLineage,
} from "@t3tools/contracts";
import {
  editNamedThreadGroups,
  namedThreadGroupForKey,
  reconcileNamedThreadGroups,
  filterNamedThreadGroupsForEnvironment,
  mergeEnvironmentNamedThreadGroups,
  replaceEnvironmentNamedThreadGroups,
  sameNamedThreadGroups,
  threadKeyEnvironmentId,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { threadListEnvironmentsAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import {
  environmentThreadShells,
  searchThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { queuedThreadKeysAtom } from "../../state/use-thread-outbox";
import {
  activeThreadGroupKeys,
  removeMovedLegacyMember,
  canApplyThreadGroupEdit,
  projectThreadGroups,
  threadGroupProjects,
} from "./thread-group-scope";

const threadGroupProjectsAtom = Atom.make((get) =>
  threadGroupProjects(get(environmentThreadShells.quietThreadShellsAtom)),
).pipe(
  Atom.withEquality((a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) => {
    if (a.size !== b.size) return false;
    for (const [key, id] of a) if (b.get(key) !== id) return false;
    return true;
  }),
);

export function useThreadListV2ShelfPreferences() {
  const gt = useGT();
  const m = useMessages();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const arrangedFolders = loaded ? preferencesResult.value.threadListArrangedProjectFolders : null;
  const arrangedProjectFolderKeys = useMemo(
    () => new Set(arrangedFolders ?? []),
    [arrangedFolders],
  );

  // fork: the folder order lives in each server's settings so desktop and phone share it.
  const { environments } = useEnvironments();
  const sharedOrderText = [
    ...new Set(
      environments.flatMap(
        (environment) => environment.serverConfig?.settings.sidebarProjectOrder ?? [],
      ),
    ),
  ].join("\n");
  const sharedOrder = useMemo(
    () => (sharedOrderText === "" ? [] : sharedOrderText.split("\n")),
    [sharedOrderText],
  );
  const byActivity = loaded && preferencesResult.value.threadListProjectFoldersByActivity === true;
  const legacyOrder = loaded ? preferencesResult.value.threadListProjectFolderOrder : undefined;
  const projectFolderOrder = !loaded
    ? null
    : sharedOrder.length > 0 || legacyOrder === undefined
      ? sharedOrder
      : legacyOrder;
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save project folder order",
  });
  const updateThreadGroupsSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save thread groups",
  });
  const setThreadParent = useAtomCommand(threadEnvironment.setLineageParent, {
    reportFailure: false,
  });
  const writableEnvironmentIds = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const serverThreadGroupsJson = JSON.stringify(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      groups: environment.serverConfig?.settings.sidebarThreadGroups,
    })),
  );
  const localThreadGroups = loaded ? preferencesResult.value.sidebarThreadGroups : undefined;
  const projects = useAtomValue(threadGroupProjectsAtom);
  const threadGroups: readonly NamedThreadGroup[] = useMemo(
    () =>
      projectThreadGroups(
        mergeEnvironmentNamedThreadGroups({
          environmentGroups: JSON.parse(serverThreadGroupsJson),
          localGroups: localThreadGroups ?? [],
        }),
        projects,
      ),
    [localThreadGroups, serverThreadGroupsJson, projects],
  );
  const collapsedThreadGroupIdsList = loaded
    ? preferencesResult.value.collapsedThreadGroupIds
    : undefined;
  const collapsedThreadGroupIds = useMemo(
    () => new Set(collapsedThreadGroupIdsList ?? []),
    [collapsedThreadGroupIdsList],
  );
  const canEditThreadGroupEnvironment = useCallback(
    (envId: string | null): boolean => {
      if (envId === null) return false;
      const env = environments.find((item) => item.environmentId === envId);
      if (!env?.serverConfig) return false;
      return writableEnvironmentIds.has(env.environmentId);
    },
    [environments, writableEnvironmentIds],
  );
  // As on web: a display parent outlives named membership, so a membership change clears it first.
  // Otherwise taking a thread out of its group would bring old nesting back.
  // Everything is checked before the first write; false means the groups did not change.
  const editThreadGroups = async (edit: NamedThreadGroupEdit): Promise<boolean> => {
    const plan = planThreadGroupEdit(edit);
    const keys = new Set(
      edit.type === "delete"
        ? plan?.prev.find((group) => group.id === edit.id)?.threadKeys
        : edit.type === "rename"
          ? []
          : edit.threadKeys,
    );
    const linked = appAtomRegistry
      .get(searchThreadShellsAtom)
      .filter(
        (shell) =>
          isGroupedThreadLineage(shell.lineage) &&
          keys.has(scopedThreadKey(shell.environmentId, shell.id)),
      );
    if (
      plan === null ||
      linked.some(
        (shell) => !readEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope),
      )
    ) {
      Dialog.alert(
        gt`Thread action unavailable`,
        gt`This connection cannot change one or more selected threads.`,
      );
      return false;
    }
    for (const shell of linked) {
      const result = await setThreadParent({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, parentThreadId: null },
      });
      if (result._tag === "Success") continue;
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(
          gt`Could not remove thread from its group`,
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Request failed`,
        );
      }
      return false;
    }
    return saveThreadGroupEdit(edit, linked.length ? planThreadGroupEdit(edit) : plan);
  };
  const readLatestGroups = () => {
    const latestPrefs = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(latestPrefs)) return null;
    const latestPresentationById = appAtomRegistry.get(environmentPresentations.presentationsAtom);
    const latestEnvs = [...latestPresentationById.entries()].map(
      ([environmentId, presentation]) => ({
        environmentId,
        serverConfig: presentation.serverConfig,
      }),
    );
    const raw = mergeEnvironmentNamedThreadGroups({
      environmentGroups: latestEnvs.map((environment) => ({
        environmentId: environment.environmentId,
        groups: environment.serverConfig?.settings.sidebarThreadGroups,
      })),
      localGroups: latestPrefs.value.sidebarThreadGroups ?? [],
    });
    return { latestPrefs, latestEnvs, raw };
  };
  /** The edit applied to the latest groups, or null when they are not loaded or may not be written. */
  const planThreadGroupEdit = (edit: NamedThreadGroupEdit) => {
    const snapshot = readLatestGroups();
    if (!snapshot) return null;
    const { latestPrefs, latestEnvs, raw } = snapshot;
    const latestProjects = appAtomRegistry.get(threadGroupProjectsAtom);
    const prev = reconcileNamedThreadGroups(raw, latestProjects);
    const { settlementEnvironmentIds, snoozeEnvironmentIds } = appAtomRegistry.get(
      threadListEnvironmentsAtom,
    );
    const activeKeys = activeThreadGroupKeys({
      threads: appAtomRegistry.get(searchThreadShellsAtom),
      now: new Date().toISOString(),
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      queuedThreadKeys: appAtomRegistry.get(queuedThreadKeysAtom),
      workingShelfEnabled:
        latestPrefs.value.workingShelfEnabled !== false &&
        latestPrefs.value.boringSidebarEnabled !== true,
    });
    if (!canApplyThreadGroupEdit(edit, threadGroups, prev, latestProjects, activeKeys)) return null;
    const next = editNamedThreadGroups(prev, edit);
    if (sameNamedThreadGroups(prev, next)) return null;
    const keys =
      edit.type === "rename" || edit.type === "delete"
        ? prev.find((group) => group.id === edit.id)?.threadKeys
        : edit.threadKeys;
    if (!keys?.length) return null;
    const changes = [];
    for (const id of new Set(keys.map(threadKeyEnvironmentId))) {
      const environment = latestEnvs.find((env) => env.environmentId === id);
      if (
        !environment?.serverConfig ||
        !readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)
      )
        return null;
      const envId = environment.environmentId;
      const prevForEnv = filterNamedThreadGroupsForEnvironment(prev, envId);
      const nextForEnv = filterNamedThreadGroupsForEnvironment(next, envId);
      if (!sameNamedThreadGroups(prevForEnv, nextForEnv))
        changes.push({ envId, prevForEnv, nextForEnv });
    }
    return changes.length ? { changes, prev } : null;
  };
  const saveThreadGroupEdit = (
    edit: NamedThreadGroupEdit,
    plan: ReturnType<typeof planThreadGroupEdit>,
  ) => {
    if (plan === null) return false;
    const { changes } = plan;
    const removedIds = new Set(
      changes.flatMap(({ prevForEnv, nextForEnv }) => {
        const validIds = new Set(nextForEnv.map((group) => group.id));
        return prevForEnv.filter((group) => !validIds.has(group.id)).map((group) => group.id);
      }),
    );
    const autoExpandId = edit.type === "create" || edit.type === "add" ? edit.id : null;
    void savePreferences({
      transform: (current) => ({
        sidebarThreadGroups: changes.reduce<readonly NamedThreadGroup[]>(
          (groups, { envId, nextForEnv }) =>
            replaceEnvironmentNamedThreadGroups(groups, envId, nextForEnv),
          current.sidebarThreadGroups ?? [],
        ),
        collapsedThreadGroupIds: (current.collapsedThreadGroupIds ?? []).filter(
          (id) => !removedIds.has(id) && id !== autoExpandId,
        ),
      }),
    });
    for (const { envId, prevForEnv, nextForEnv } of changes) {
      void updateThreadGroupsSettings({
        environmentId: envId,
        input: { patch: { sidebarThreadGroups: nextForEnv } },
      }).then((result) => {
        if (result._tag !== "Failure") return;
        const raw = appAtomRegistry.get(environmentPresentations.presentationsAtom).get(envId)
          ?.serverConfig?.settings.sidebarThreadGroups;
        const fallback =
          raw === undefined ? prevForEnv : filterNamedThreadGroupsForEnvironment(raw, envId);
        void savePreferences({
          transform: (current) => {
            const existing = current.sidebarThreadGroups ?? [];
            const currentSlice = filterNamedThreadGroupsForEnvironment(existing, envId);
            if (!sameNamedThreadGroups(currentSlice, nextForEnv)) return {};
            return {
              sidebarThreadGroups: replaceEnvironmentNamedThreadGroups(existing, envId, fallback),
            };
          },
        });
      });
    }
    return true;
  };
  const prepareLegacyMove = (key: string) => {
    const original = namedThreadGroupForKey(readLatestGroups()?.raw ?? [], key);
    if (!original || original.projectId !== undefined) return;
    return () => {
      const snapshot = readLatestGroups();
      const environment = snapshot?.latestEnvs.find(
        (env) => env.environmentId === threadKeyEnvironmentId(key),
      );
      if (
        !snapshot ||
        !environment?.serverConfig ||
        !readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)
      )
        return;
      const envId = environment.environmentId;
      const prevForEnv = filterNamedThreadGroupsForEnvironment(snapshot.raw, envId);
      const nextForEnv = removeMovedLegacyMember(prevForEnv, key, original);
      if (!nextForEnv) return;
      saveThreadGroupEdit(
        { type: "remove-threads", threadKeys: [key] },
        {
          prev: snapshot.raw,
          changes: [{ envId, prevForEnv, nextForEnv }],
        },
      );
    };
  };
  const toggleThreadGroupCollapsed = (groupId: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.collapsedThreadGroupIds ?? []);
        if (!next.delete(groupId)) next.add(groupId);
        return { collapsedThreadGroupIds: [...next] };
      },
    });
  };
  const setProjectFolderOrder = (keys: ReadonlyArray<string>) => {
    if (!loaded) return;
    if (keys.length === 0) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: true }) });
      return;
    }
    if (byActivity) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: false }) });
    }
    // Only current physical keys and this server's own saved entries may be written back.
    // Legacy phone keys can equal physical keys, so never use them as an exclusion list.
    for (const environment of environments) {
      const prefix = environment.environmentId + ":";
      const moved = keys.filter((key) => key.startsWith(prefix));
      if (moved.length === 0) continue;
      const previous = environment.serverConfig?.settings.sidebarProjectOrder ?? [];
      const own = [...new Set([...moved, ...previous.filter((key) => key.startsWith(prefix))])];
      if (own.length === previous.length && own.every((key, i) => key === previous[i])) continue;
      void updateServerSettings({
        environmentId: environment.environmentId,
        input: { patch: { sidebarProjectOrder: own } },
      });
    }
  };

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const toggleProjectFolder = (folderKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjectFolders ?? []);
        if (!next.delete(folderKey)) next.add(folderKey);
        return { threadListCollapsedProjectFolders: [...next] };
      },
    });
  };

  const setProjectFolderArranged = (folderKey: string, arranged: boolean) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListArrangedProjectFolders ?? []);
        if (arranged) next.add(folderKey);
        else next.delete(folderKey);
        return { threadListArrangedProjectFolders: [...next] };
      },
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    arrangedProjectFolderKeys,
    setProjectFolderArranged,
    projectFolderOrder,
    namedGroups: loaded ? preferencesResult.value.sidebarProjectGroups : undefined,
    threadGroups,
    collapsedThreadGroupIds,
    canEditThreadGroupEnvironment,
    editThreadGroups,
    prepareLegacyMove,
    toggleThreadGroupCollapsed,
    projectFoldersByActivity: byActivity,
    setProjectFolderOrder,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
