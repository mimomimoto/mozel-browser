// Motion helpers: FLIP for lists, enter animations, and a reduced-motion switch.
// Only transform and opacity are animated.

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
  // Nothing came, went or changed places (a tab switch, a title that changed): no row moved, and none is measured. Each
  // measure after a redraw is a layout of the whole list, which is slow for long lists.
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

/** Fade + shrink, resolving when done, so the caller can remove the element. Exits ease out too: ease-in delays the moment the user is watching. */
export function leave(el: HTMLElement): Promise<void> {
  if (prefersReducedMotion()) return Promise.resolve();
  const animation = el.animate(
    [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'scale(0.98)' },
    ],
    { duration: DURATION.fast, easing: EASE_OUT, fill: 'forwards' },
  );
  return animation.finished.then(() => undefined, () => undefined);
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
 * Moves a single indicator element to a target's position inside its positioned parent.
 * `jump` skips the transition (first paint, space switch, list rebuilt from scratch, a key's
 * change), when it hides as when it moves.
 */
export function placeIndicator(indicator: HTMLElement, target: HTMLElement | null, jump = false): void {
  if (!target) {
    // Gone at once when a key took its row away (a split folded from the list's cursor), as it comes at once.
    if (jump) indicator.style.transition = 'none';
    indicator.style.opacity = '0';
    // Out of what can be scrolled too: hidden at a row's size it would make a list with no row in it scrollable. It comes
    // back where the next row is, without travelling.
    indicator.style.height = '0px';
    indicator.dataset['unplaced'] = '';
    if (jump) {
      void indicator.offsetWidth;
      indicator.style.transition = '';
    }
    return;
  }
  // Nothing is laid out (the sidebar is folded away): there is no place to measure. The
  // indicator keeps what it has and is put in its place, without travelling, once there is one;
  // measured now, it would be given no size at the corner and fly in from there afterwards.
  if (target.offsetParent === null) {
    indicator.dataset['unplaced'] = '';
    return;
  }
  if ('unplaced' in indicator.dataset) {
    delete indicator.dataset['unplaced'];
    jump = true;
  }
  // Sum offsets up to the indicator's positioned ancestor: layout positions, not bounding boxes,
  // so a row still gliding in from a FLIP transform reports where it will end up.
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
