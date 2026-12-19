// Where a peeking sidebar's sheet stands (main/sheet-window.ts), and whether the pointer is still with it.

/** A rectangle in screen points. */
interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SheetSide = 'left' | 'right';

/** The sheet's inset from the window's edges: none, it stands where the pinned sidebar stands. */
export const SHEET_INSET = 0;

/** The sheet's place on the screen for a chrome window's content box; `width` is the sidebar's width in points. */
export function sheetRect(content: Rectangle, side: SheetSide, width: number): Rectangle {
  const w = Math.max(1, Math.min(Math.round(width), content.width - SHEET_INSET * 2));
  const height = Math.max(1, content.height - SHEET_INSET * 2);
  const x = side === 'left' ? content.x + SHEET_INSET : content.x + content.width - SHEET_INSET - w;
  return { x, y: content.y + SHEET_INSET, width: w, height };
}

/** The sheet at `width` points (rounded, 1 to its full width), against the window's edge on its side: a step of a slide. */
export function sheetRectAt(rect: Rectangle, side: SheetSide, width: number): Rectangle {
  const w = Math.max(1, Math.min(rect.width, Math.round(width)));
  return { ...rect, x: side === 'left' ? rect.x : rect.x + rect.width - w, width: w };
}

/** The sheet's window at its narrowest, against the window's edge on its side: where it widens from and folds to. */
export function foldedRect(rect: Rectangle, side: SheetSide): Rectangle {
  return { ...rect, x: side === 'left' ? rect.x : rect.x + rect.width - 1, width: 1 };
}

/**
 * Whether the pointer is still with the sheet: over it, or between it and the window's edge on its side (the band that
 * brought it), or past that edge (flung onto the next display), within the window's height.
 */
export function pointerWithSheet(at: { x: number; y: number }, rect: Rectangle, content: Rectangle, side: SheetSide): boolean {
  if (at.y < content.y || at.y > content.y + content.height) return false;
  return side === 'left' ? at.x < rect.x + rect.width : at.x >= rect.x;
}

/** How near the chrome window's edge the pointer is on the window's resize band (points), as macOS draws it. */
const RESIZE_BAND = 6;

/**
 * Whether the pointer is on an edge of the chrome window (`frame`) that a sheet of `width` covers: its outer side, or its
 * top or bottom along the sheet. There the sheet lets the pointer through, so that the window can be resized.
 */
export function onCoveredEdge(at: { x: number; y: number }, frame: Rectangle, side: SheetSide, width: number, band = RESIZE_BAND): boolean {
  const top = frame.y;
  const bottom = frame.y + frame.height;
  const outer = side === 'left' ? frame.x : frame.x + frame.width;
  const inner = side === 'left' ? frame.x + width : frame.x + frame.width - width;
  const alongY = at.y >= top - band && at.y <= bottom + band;
  const alongX = side === 'left' ? at.x >= outer - band && at.x <= inner : at.x <= outer + band && at.x >= inner;
  const onOuter = Math.abs(at.x - outer) <= band && alongY;
  const onTopOrBottom = (Math.abs(at.y - top) <= band || Math.abs(at.y - bottom) <= band) && alongX;
  return onOuter || onTopOrBottom;
}
