import { createContext } from "react";

/** Width a header's own buttons and margins take beside a custom title, which RN sizes itself. */
export const HeaderItemsWidthContext = createContext<number | null>(null);

// UIKit's bar margins and the width of a glass bar button.
export const BAR_MARGINS = 32;
export const BAR_BUTTON_WIDTH = 44;

export function shouldGroupTitleTools(columnWidth: number, fixedButtons: number, tools: number) {
  // Leave room for at least two button widths of readable title before UIKit truncates it.
  return (
    tools > 1 &&
    columnWidth - BAR_MARGINS - (fixedButtons + tools) * BAR_BUTTON_WIDTH < 2 * BAR_BUTTON_WIDTH
  );
}

export function titleButtonWidth(columnWidth: number, itemsWidth: number) {
  return Math.max(BAR_BUTTON_WIDTH, columnWidth - itemsWidth);
}
