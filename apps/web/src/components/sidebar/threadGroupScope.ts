import {
  namedThreadGroupForKey,
  selectableNamedThreadGroups,
  singleEnvironmentIdForThreadKeys,
  threadGroupEnvironmentId,
  threadKeyEnvironmentId,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";

export function sidebarThreadGroupScope(
  groups: readonly NamedThreadGroup[],
  projectByKey: ReadonlyMap<string, string | null>,
  activeKeys: ReadonlySet<string>,
  canEdit: (environmentId: string | null) => boolean,
) {
  // Reassigning even a known member would silently edit a partially loaded legacy group.
  const unresolvedKeys = new Set(
    groups.flatMap((group) => (group.projectId ? [] : group.threadKeys)),
  );
  const targets = (keys: readonly string[]) => {
    const environmentId = singleEnvironmentIdForThreadKeys(keys);
    const projectId = keys[0] ? projectByKey.get(keys[0]) : null;
    if (
      !environmentId ||
      !projectId ||
      !canEdit(environmentId) ||
      !keys.every(
        (key) =>
          !unresolvedKeys.has(key) && activeKeys.has(key) && projectByKey.get(key) === projectId,
      )
    )
      return null;
    return {
      projectId,
      groups: selectableNamedThreadGroups(groups, environmentId, projectId, activeKeys),
    };
  };

  const prepare = (edit: NamedThreadGroupEdit) => {
    if (edit.type === "create" || edit.type === "add") {
      const selection = targets(edit.threadKeys);
      if (!selection || (edit.projectId && selection.projectId !== edit.projectId)) return null;
      if (edit.type === "add" && !selection.groups.some((group) => group.id === edit.id))
        return null;
      return { edit: { ...edit, projectId: selection.projectId }, keys: edit.threadKeys };
    }
    if (edit.type === "remove-threads") {
      if (
        !edit.threadKeys.length ||
        !edit.threadKeys.every(
          (key) =>
            canEdit(threadKeyEnvironmentId(key)) && namedThreadGroupForKey(groups, key)?.projectId,
        )
      )
        return null;
      return { edit, keys: edit.threadKeys };
    }
    const group = groups.find((group) => group.id === edit.id);
    if (
      !group?.projectId ||
      !canEdit(threadGroupEnvironmentId(group)) ||
      !group.threadKeys.some((key) => activeKeys.has(key))
    )
      return null;
    return { edit, keys: edit.type === "delete" ? group.threadKeys : [] };
  };
  return { targets, prepare };
}
