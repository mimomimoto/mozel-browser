// The size of a chrome window, and what it has room for. The first window is wide enough for both sidebars with a stage
// between them. It can be made as small as a phone: a sidebar that would leave the stage less than a phone's width folds
// by itself (`sidesWithRoom`) and comes back with the room. Never larger than the screen's work area. A remembered size
// is kept, only grown to the minimum when smaller.

import { SIDEBAR_DEFAULT } from './ipc.ts';

interface Size {
  width: number;
  height: number;
}
interface Box extends Size {
  x: number;
  y: number;
}

/** The first-run window (and a new window with nothing to cascade from), before clamping to the screen: 1560 × 820. */
export const WINDOW_SIZE: Size = { width: 1280 + SIDEBAR_DEFAULT, height: 820 };
/** The minimum window, before clamping to the screen: a page and its bar. */
export const WINDOW_LEAST: Size = { width: 400, height: 300 };
/** The stage beside a sidebar is never narrower: the width of a phone, which pages are made for. */
export const STAGE_LEAST = 360;

/**
 * Which of the wanted sidebars a window has room for beside the stage. `left` and `right`: the width of each, null for
 * one that is not wanted. The left one, with the tabs, goes before the right one.
 */
export function sidesWithRoom(width: number, { left, right }: { left: number | null; right: number | null }): { left: boolean; right: boolean } {
  const first = left !== null && width - left >= STAGE_LEAST;
  return { left: first, right: right !== null && (left === null || first) && width - (left ?? 0) - right >= STAGE_LEAST };
}

/** `size` clamped to the work area of its screen. */
export function withinArea(size: Size, area: Size): Size {
  return { width: Math.max(1, Math.min(size.width, Math.round(area.width))), height: Math.max(1, Math.min(size.height, Math.round(area.height))) };
}

/**
 * A restored window, at least `least` (already within its screen): the remembered size, grown where smaller, and moved
 * back onto the work area only as far as the growth pushed it off.
 */
export function grownToLeast(bounds: Box, least: Size, area: Box): Box {
  const width = Math.max(bounds.width, least.width);
  const height = Math.max(bounds.height, least.height);
  if (width === bounds.width && height === bounds.height) return bounds;
  const x = width > bounds.width ? Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)) : bounds.x;
  const y = height > bounds.height ? Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)) : bounds.y;
  return { x, y, width, height };
}
