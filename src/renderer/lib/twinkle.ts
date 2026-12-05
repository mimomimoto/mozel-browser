// The mark of an agent at work: Mozel's planet in pixels whose grains twinkle in turn. The conversation draws it while
// its agent works; the right sidebar's rows draw it too, sub-agents included, in place of the sweep through the row.
// Still under reduced motion (the stylesheet). Its colour is `--twk-c`, the agent's team colour where it has one.
import { h } from './dom.ts';

/** The planet's 21 grains in a 5 × 5 grid (the corners left out). */
export const TWINKLE = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23];

/** One blink, in ms (the stylesheet's animation). */
const PERIOD_MS = 1600;

/**
 * The grains, each started at its own point of the blink so they twinkle in turn; on the page's clock, so a redrawn
 * mark (a row redrawn, a turn redrawn) continues where it was instead of starting over.
 */
export function twinkleGrains(el: HTMLElement): HTMLElement {
  const along = (performance.now() % PERIOD_MS) / 1000;
  for (let i = 0; i < 25; i += 1) el.append(h('i', TWINKLE.includes(i) ? { style: { animationDelay: `${-(((i * 7) % 16) / 10 + along)}s` } } : { class: 'x' }));
  return el;
}

/** A row's work mark: the twinkle, labelled for assistive tech. */
export function twinkleMark(title: string): HTMLElement {
  return twinkleGrains(h('span', { class: 'twk', title, attrs: { role: 'img', 'aria-label': title } }));
}
