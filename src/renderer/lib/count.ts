// One way for every count the chrome shows: the number alone (no pill, no ring, no filled circle), in the class
// `.count-n` (its ink, weight and tabular figures are in styles/app.css), 99+ at most. A count that stands in a place of
// its own (a host's mark, the Inbox tab) comes in softly when it goes from none to some (opacity and a 3 pt rise,
// 200 ms) and fades at none; at once when a key drove the change, under Reduce Motion, or on the first drawing.

import { keyboardDriven } from './input.ts';
import { EASE_OUT, prefersReducedMotion } from './motion.ts';

/** A count's words: the number, 99+ above 99. */
export function countWords(n: number): string {
  return n > 99 ? '99+' : String(n);
}

const shownBefore = new WeakMap<HTMLElement, number>();

/** Shows `n` in `el` (hidden at 0), coming in and going out softly as said above. */
export function showCount(el: HTMLElement, n: number): void {
  const was = shownBefore.get(el);
  shownBefore.set(el, n);
  const still = was === undefined || keyboardDriven() || prefersReducedMotion();
  if (n > 0) {
    const words = countWords(n);
    if (el.textContent !== words) el.textContent = words;
    el.dataset['n'] = String(n);
    if (!el.hidden && was !== 0) return;
    el.hidden = false;
    if (still || (was !== undefined && was > 0)) return;
    for (const one of el.getAnimations()) one.cancel();
    el.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE_OUT });
    return;
  }
  delete el.dataset['n'];
  if (el.hidden) return;
  if (still) {
    el.hidden = true;
    return;
  }
  for (const one of el.getAnimations()) one.cancel();
  el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease' }).finished.then(
    () => {
      if (el.dataset['n'] === undefined) el.hidden = true;
    },
    () => undefined,
  );
}
