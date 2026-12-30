import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vite-plus/test";
import { useThreadRowDraftLabel } from "./thread-row-draft";
import { MOBILE_THEME_IDS } from "@t3tools/shared/themePalettes";
import {
  flattenThemeColor,
  getMobileThemeVariables,
  themeColorContrastRatio,
  themeColorWithAlpha,
} from "../../lib/mobileTheme";

const drafts = Atom.make<Record<string, { text: string; attachments: readonly string[] }>>({});
vi.mock("../../state/use-composer-drafts", () => ({
  get composerDraftsAtom() {
    return drafts;
  },
  ensureComposerDraftsLoaded: vi.fn(),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("gt-react-native", () => ({ useGT: () => () => "Draft" }));
it("shows an unsent parent draft when visiting a child, but not on the editor itself or after clearing", () => {
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const thread = { environmentId: EnvironmentId.make("e"), id: ThreadId.make("parent") };
  function Row({ route }: { route: string }) {
    return useThreadRowDraftLabel(thread, true, route);
  }
  const show = (route: string) =>
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <Row route={route} />
        </RegistryContext>,
      ),
    );
  show("e:parent");
  act(() => registry.set(drafts, { "e:parent": { text: "unfinished", attachments: [] } }));
  expect(container.textContent).toBe("");
  show("e:child");
  expect(container.textContent).toBe("Draft");
  act(() =>
    registry.set(drafts, {
      "e:parent": { text: "  ", attachments: [] },
      "other:parent": { text: "text", attachments: [] },
    }),
  );
  expect(container.textContent).toBe("");
  act(() => registry.set(drafts, { "e:parent": { text: "", attachments: ["attachment"] } }));
  expect(container.textContent).toBe("Draft");
  act(() => registry.set(drafts, {}));
  expect(container.textContent).toBe("");
  act(() => root.unmount());
  registry.dispose();
});
it.each(MOBILE_THEME_IDS)(
  "keeps draft text legible on the screen and in the drawer for %s",
  (id) => {
    for (const appearance of ["light", "dark"] as const) {
      const theme = getMobileThemeVariables(id, appearance);
      for (const drawer of [true, false]) {
        const surface = flattenThemeColor(
          themeColorWithAlpha(theme["--color-warning-foreground"], 0.04),
          theme[drawer ? "--color-drawer" : "--color-screen"],
        );
        expect(
          themeColorContrastRatio(
            theme[drawer ? "--color-drawer-foreground" : "--color-foreground"],
            surface,
          ),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);
