// Every count in the chrome: the number alone in `.count-n` (styles/app.css), 99+ at most. A count in a place of its
// own (a host's mark, the Inbox tab) fades in with a 3 pt rise over 200 ms when it goes from none to some, and fades
// out at none; it changes at once when a key drove it, under Reduce Motion, or on the first drawing.

import { keyboardDriven } from './input.ts';
import { EASE_OUT, prefersReducedMotion } from './motion.ts';

export function countWords(n: number): string {
  return n > 99 ? '99+' : String(n);
}

const shownBefore = new WeakMap<HTMLElement, number>();

/** Shows `n` in `el` (hidden at 0), animated as described above. */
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
