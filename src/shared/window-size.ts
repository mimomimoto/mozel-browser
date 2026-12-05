// How large a chrome window is made. The projects' sidebar at the right takes its room from the stage (in a window of
// 1280 × 820 the dashboard's board would stack into one column, and a window of 720 would leave the stage 160 pt), so
// the window a first run opens with and the least a window can be are wider by the right sidebar's own default width:
// the stage between the two sidebars is what it would be beside the left one alone. Never larger than the screen's work
// area. What a window remembered is kept, only grown to the least where it is smaller.

import { SIDEBAR_DEFAULT } from './ipc.ts';

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  x: number;
  y: number;
}

/** The window of a first run (and of a new window with nothing to cascade from), before the screen has its say: 1560 × 820. */
export const WINDOW_SIZE: Size = { width: 1280 + SIDEBAR_DEFAULT, height: 820 };
/** The least a window can be made, before the screen has its say: 1000 × 480 (the stage is 440 pt between the two sidebars). */
export const WINDOW_LEAST: Size = { width: 720 + SIDEBAR_DEFAULT, height: 480 };

/** `size` within the work area of the screen it opens on: never wider or taller than that. */
export function withinArea(size: Size, area: Size): Size {
  return { width: Math.max(1, Math.min(size.width, Math.round(area.width))), height: Math.max(1, Math.min(size.height, Math.round(area.height))) };
}

/**
 * A window brought back from the last run, at least `least` (already within its screen): what it remembered where it is
 * as large, grown where it is smaller, and moved back onto its screen's work area only as far as the growth pushed it off.
 */
export function grownToLeast(bounds: Box, least: Size, area: Box): Box {
  const width = Math.max(bounds.width, least.width);
  const height = Math.max(bounds.height, least.height);
  if (width === bounds.width && height === bounds.height) return bounds;
  const x = width > bounds.width ? Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)) : bounds.x;
  const y = height > bounds.height ? Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)) : bounds.y;
  return { x, y, width, height };
}
