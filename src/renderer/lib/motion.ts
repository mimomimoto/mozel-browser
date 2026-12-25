// Motion helpers: FLIP for a grid (a sidebar's list has lib/list-glide.ts), enter animations, and a reduced-motion
// switch. Only transform and opacity animate.

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

export const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
/** For a surface that travels far (--ease-sheet in tokens.css). */
export const EASE_SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const DURATION = { fast: 120, base: 200, slow: 320 } as const;

export function prefersReducedMotion(): boolean {
  return reduced.matches;
}

/** Records the top of every keyed element so that `flipTo` can animate the delta after a re-render. */
export function snapshotPositions(container: ParentNode, selector: string, key: (el: HTMLElement) => string | null): Map<string, number> {
  const positions = new Map<string, number>();
  for (const el of container.querySelectorAll<HTMLElement>(selector)) {
    const k = key(el);
    if (k) positions.set(k, el.getBoundingClientRect().top);
  }
  return positions;
}

/** Animates keyed elements from their previous top to their new position; new ones rise in. */
export function flipTo(container: ParentNode, selector: string, key: (el: HTMLElement) => string | null, previous: Map<string, number>): void {
  if (prefersReducedMotion()) return;
  const els = [...container.querySelectorAll<HTMLElement>(selector)];
  // Nothing came, went or moved (a tab switch, a title change): skip measuring, since each measure after a redraw is a
  // layout of the whole list.
  const keys = els.map(key).filter((k): k is string => k !== null);
  const before = [...previous.keys()];
  if (keys.length === before.length && keys.every((k, i) => k === before[i])) return;
  let entered = 0;
  for (const el of els) {
    const k = key(el);
    if (!k) continue;
    const before = previous.get(k);
    if (before === undefined) {
      if (previous.size > 0) enter(el, entered++ * 14);
      continue;
    }
    const delta = before - el.getBoundingClientRect().top;
    if (Math.abs(delta) < 1) continue;
    el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], { duration: DURATION.base, easing: EASE_OUT });
  }
}

/** Fade + rise for an element that just appeared; a plain short fade under reduced motion. */
export function enter(el: HTMLElement, delay = 0, distance = 6): void {
  if (prefersReducedMotion()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: 'ease-out', fill: 'backwards' });
    return;
  }
  el.animate(
    [
      { opacity: 0, transform: `translateY(${distance}px)` },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: DURATION.base, delay, easing: EASE_OUT, fill: 'backwards' },
  );
}

/** Scale-in for overlays and panels; a plain short fade under reduced motion. */
export function pop(el: HTMLElement): void {
  if (prefersReducedMotion()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: 'ease-out' });
    return;
  }
  el.animate(
    [
      { opacity: 0, transform: 'scale(0.985) translateY(4px)' },
      { opacity: 1, transform: 'scale(1) translateY(0)' },
    ],
    { duration: DURATION.base, easing: EASE_OUT },
  );
}

/**
 * Moves an indicator to a target's position inside its positioned parent. `jump` skips the transition (first paint,
 * space switch, list rebuilt, a keyboard change), for hiding as for moving.
 */
export function placeIndicator(indicator: HTMLElement, target: HTMLElement | null, jump = false): void {
  if (!target) {
    // Hidden at once when a key removed its row, as it appears at once.
    if (jump) indicator.style.transition = 'none';
    indicator.style.opacity = '0';
    // Also take it out of the scrollable area: hidden at a row's height, it would make an empty list scrollable. It
    // reappears at the next row without travelling.
    indicator.style.height = '0px';
    indicator.dataset['unplaced'] = '';
    if (jump) {
      void indicator.offsetWidth;
      indicator.style.transition = '';
    }
    return;
  }
  // Nothing is laid out (the sidebar is folded): keep the indicator as is and place it without travelling once there is
  // a place. Measured now, it would get no size at the corner and fly in from there.
  if (target.offsetParent === null) {
    indicator.dataset['unplaced'] = '';
    return;
  }
  if ('unplaced' in indicator.dataset) {
    delete indicator.dataset['unplaced'];
    jump = true;
  }
  // Sum offsets up to the positioned ancestor: layout positions, not bounding boxes, so a row that is still on its way
  // reports where it will end up.
  const base = indicator.offsetParent;
  let top = 0;
  let left = 0;
  for (let el: HTMLElement | null = target; el && el !== base; el = el.offsetParent instanceof HTMLElement ? el.offsetParent : null) {
    top += el.offsetTop;
    left += el.offsetLeft;
  }
  const height = target.offsetHeight;
  const width = target.offsetWidth;
  if (jump || prefersReducedMotion()) indicator.style.transition = 'none';
  indicator.style.opacity = '1';
  indicator.style.transform = `translate(${left}px, ${top}px)`;
  indicator.style.width = `${width}px`;
  indicator.style.height = `${height}px`;
  if (jump || prefersReducedMotion()) {
    // Force the style flush before restoring the transition.
    void indicator.offsetWidth;
    indicator.style.transition = '';
  }
}
