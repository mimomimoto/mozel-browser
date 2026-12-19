// The size of a chrome window. The right sidebar takes its width from the stage (at 720 the stage would be 160 pt), so
// the first-run size and the minimum are wider by the right sidebar's default width: the stage keeps the width it would
// have beside the left sidebar alone. Never larger than the screen's work area. A remembered size is kept, only grown to the minimum when smaller.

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
/** The minimum window, before clamping to the screen: 1000 × 480 (a 440 pt stage between the sidebars). */
export const WINDOW_LEAST: Size = { width: 720 + SIDEBAR_DEFAULT, height: 480 };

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
