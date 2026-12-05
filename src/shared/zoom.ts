// A page's zoom steps, as Chromium's browsers have them (Chrome's preset zoom levels): ⌘+ and ⌘- go to the next of
// these, so a page is always at a round size (half a zoom level added to wherever a page stands would give odd sizes
// such as 104 %).

export const ZOOM_STEPS: readonly number[] = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

/** The next step up (`in`) or down from where a page stands, in percent; a page between steps goes to the nearest one that way. */
export function nextZoom(percent: number, direction: 'in' | 'out'): number {
  if (!Number.isFinite(percent)) return 100;
  if (direction === 'in') return ZOOM_STEPS.find((step) => step > percent + 0.5) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
  return [...ZOOM_STEPS].reverse().find((step) => step < percent - 0.5) ?? ZOOM_STEPS[0]!;
}
