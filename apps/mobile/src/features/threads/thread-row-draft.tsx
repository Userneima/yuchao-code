import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react-native";
import { useEffect } from "react";

import { SymbolView } from "../../components/ui/AppSymbol";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { composerDraftsAtom, ensureComposerDraftsLoaded } from "../../state/use-composer-drafts";

export function useThreadRowDraftLabel(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  selected: boolean,
  openKey?: string | null,
  preview = false,
) {
  const gt = useGT();
  const key = scopedThreadKey(thread.environmentId, thread.id);
  const hasDraft = useAtomValue(composerDraftsAtom, (drafts) => {
    const draft = drafts[key];
    return (
      !preview &&
      (!selected || (openKey != null && openKey !== key)) &&
      draft !== undefined &&
      (draft.text.trim().length > 0 ||
        draft.attachments.length > 0 ||
        (draft.context?.records.length ?? 0) > 0)
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate persisted drafts even before the first composer opens
  useEffect(() => {
    if (!preview) ensureComposerDraftsLoaded();
  }, [preview]);
  return hasDraft ? gt`Draft` : null;
}

export function ThreadRowDraftIcon() {
  return (
    <SymbolView
      name="square.and.pencil"
      size={13}
      tintColorClassName="accent-warning-foreground"
      type="monochrome"
    />
  );
}
