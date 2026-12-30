import {
  partitionThreadList,
  type PartitionThreadListInput,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  editNamedThreadGroups,
  namedThreadGroupForKey,
  reconcileNamedThreadGroups,
  selectableNamedThreadGroups,
  singleEnvironmentIdForThreadKeys,
  threadGroupEnvironmentId,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";
import { scopedThreadKey } from "../../lib/scopedEntities";

export function activeThreadGroupKeys(input: PartitionThreadListInput<EnvironmentThreadShell>) {
  const { activeThreads } = partitionThreadList(input);
  return new Set(activeThreads.map((t) => scopedThreadKey(t.environmentId, t.id)));
}

// Old servers omit projectId and don't remove membership on project moves.
// Work on the raw group before reconciliation could reassign it to the destination.
export function removeMovedLegacyMember(
  current: readonly NamedThreadGroup[],
  key: string,
  original: NamedThreadGroup,
) {
  const latest = namedThreadGroupForKey(current, key);
  if (
    original.projectId !== undefined ||
    !latest ||
    latest.projectId !== undefined ||
    latest.id !== original.id
  )
    return null;
  return editNamedThreadGroups(current, { type: "remove-threads", threadKeys: [key] });
}

export function threadGroupProjects(threads: readonly EnvironmentThreadShell[]) {
  return new Map(threads.map((t) => [scopedThreadKey(t.environmentId, t.id), t.projectId]));
}

/** Unresolved legacy membership stays in storage, never as an editable cross-project group. */
export function projectThreadGroups(
  groups: readonly NamedThreadGroup[],
  projects: ReadonlyMap<string, string>,
) {
  return reconcileNamedThreadGroups(groups, projects).filter(
    (group) => group.projectId !== undefined,
  );
}

export function canApplyThreadGroupEdit(
  edit: NamedThreadGroupEdit,
  before: readonly NamedThreadGroup[],
  current: readonly NamedThreadGroup[],
  projects: ReadonlyMap<string, string>,
  activeKeys: ReadonlySet<string>,
) {
  // A partially loaded legacy group is hidden, but moving a visible member out of it
  // would still silently rewrite the original membership before migration.
  if (
    "threadKeys" in edit &&
    edit.threadKeys.some((key) => {
      const group = namedThreadGroupForKey(current, key);
      return group && !group.projectId;
    })
  )
    return false;
  if (edit.type === "remove-threads") {
    return edit.threadKeys.every((key) => {
      const original = namedThreadGroupForKey(before, key);
      const latest = namedThreadGroupForKey(current, key);
      return original && latest?.id === original.id && latest.projectId === original.projectId;
    });
  }
  if (edit.type === "rename" || edit.type === "delete") {
    const original = before.find((group) => group.id === edit.id);
    const latest = current.find((group) => group.id === edit.id);
    return (
      !!original?.projectId &&
      latest?.projectId === original.projectId &&
      threadGroupEnvironmentId(latest) === threadGroupEnvironmentId(original) &&
      latest.threadKeys.some((key) => activeKeys.has(key))
    );
  }
  const environmentId = singleEnvironmentIdForThreadKeys(edit.threadKeys);
  if (
    !environmentId ||
    !edit.projectId ||
    !edit.threadKeys.every((key) => projects.get(key) === edit.projectId && activeKeys.has(key))
  )
    return false;
  if (edit.type === "create")
    return edit.name.trim().length > 0 && !current.some((group) => group.id === edit.id);
  return selectableNamedThreadGroups(current, environmentId, edit.projectId, activeKeys).some(
    (group) => group.id === edit.id,
  );
}
