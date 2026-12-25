// A page's zoom steps, Chrome's preset zoom levels: ⌘+ and ⌘- go to the next one, so a page is always at a round size
// (adding half a zoom level to the current one would give odd sizes such as 104 %).

export const ZOOM_STEPS: readonly number[] = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

/** The next step up (`in`) or down from the current zoom, in percent; a page between steps goes to the nearest one in that direction. */
export function nextZoom(percent: number, direction: 'in' | 'out'): number {
  if (!Number.isFinite(percent)) return 100;
  if (direction === 'in') return ZOOM_STEPS.find((step) => step > percent + 0.5) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
  return [...ZOOM_STEPS].reverse().find((step) => step < percent - 0.5) ?? ZOOM_STEPS[0]!;
}
