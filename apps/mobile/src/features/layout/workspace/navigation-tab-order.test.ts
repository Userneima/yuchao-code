import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  visibleNavigationTabs,
  overflowNavigationTabs,
  selectedNavigationTab,
  resolveNavigationTabOrder,
  moveNavigationTab,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("puts downloads beside chats on phones and keeps both lists reachable", () => {
    for (const saved of [
      undefined,
      ["threads", "pullRequests", "usage"],
      ["threads", "pullRequests", "issues", "usage"],
    ]) {
      const hidden = effectiveHiddenNavigationTabs([], "threads", "issues");
      expect(visibleNavigationTabs(saved, hidden)).toEqual(["threads", "downloads", "usage"]);
      expect(overflowNavigationTabs(saved, hidden)).toEqual(["pullRequests", "issues"]);
      expect(visibleNavigationTabs(saved, hidden, 5)).toEqual([
        "threads",
        "downloads",
        "usage",
        "issues",
      ]);
      expect(selectedNavigationTab(saved, "downloads", false, hidden)).toBe("downloads");
      expect(selectedNavigationTab(saved, "issues", false, hidden)).toBe("settings");
    }
  });

  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "downloads", "issues"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(overflowNavigationTabs(undefined, activeHidden, ["issues"])).toEqual(["pullRequests"]);
    expect(
      overflowNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual([]);
  });

  it("preserves custom order and allows moving downloads into Settings", () => {
    const saved = ["usage", "threads", "issues", "pullRequests"];
    const order = resolveNavigationTabOrder(saved);
    expect(order.filter((tab) => tab !== "downloads")).toEqual(saved);
    const moved = moveNavigationTab(order, "downloads", 4);
    const hidden = effectiveHiddenNavigationTabs([], "threads", "issues");
    expect(visibleNavigationTabs(moved, hidden)).toEqual(["usage", "threads", "issues"]);
    expect(overflowNavigationTabs(moved, hidden)).toEqual(["downloads"]);
  });
});
