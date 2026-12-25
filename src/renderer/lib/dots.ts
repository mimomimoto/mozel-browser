// The chrome's dot language, drawn in the square cells of the brand's planet: the pure parts (which cells, in which
// order, how many lit) and small builders. The looks are in styles/dots.css and each part's own rules.
//
// Colour roles: motion in the accent, a quantity in the ink, near its limit the attention colour. What moves for as long
// as something goes on is a picture (styles/ambient.css, scripts/ambient.mjs), still under Reduce Motion.

import { symbol } from './brand.ts';

/** Cell indices of the 5 × 5 planet without its four corners. */
export const DISC: readonly number[] = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23];

/** Clamps a share to 0..1 (NaN gives 0). */
export function clampShare(share: number): number {
  return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
}

/** How many of `cells` are lit for `share`: rounded, at least one for any share above 0, all only when full. */
export function litCount(share: number, cells: number): number {
  const s = clampShare(share);
  if (s <= 0 || cells <= 0) return 0;
  if (s >= 1) return cells;
  return Math.min(cells - 1, Math.max(1, Math.round(s * cells)));
}

/** The disc's cells in fill order: bottom row up, each row from the left. */
export function discFillOrder(): number[] {
  const order: number[] = [];
  for (let row = 4; row >= 0; row -= 1) for (let col = 0; col < 5; col += 1) if (DISC.includes(row * 5 + col)) order.push(row * 5 + col);
  return order;
}

/** The cells round a `side` × `side` square, clockwise from the middle of the top edge (28 for 8). */
export function squareRing(side = 8): number[] {
  const half = side / 2;
  const path: number[] = [];
  for (let c = half; c < side; c += 1) path.push(c);
  for (let r = 1; r < side; r += 1) path.push(r * side + side - 1);
  for (let c = side - 2; c >= 0; c -= 1) path.push((side - 1) * side + c);
  for (let r = side - 2; r >= 0; r -= 1) path.push(r * side);
  for (let c = 1; c < half; c += 1) path.push(c);
  return path;
}

/** Orbit: one cell runs clockwise round a 3 × 3 ring from the upper left; the middle stays empty. */
export const ORBIT: readonly number[] = [0, 1, 2, 5, 8, 7, 6, 3];

/**
 * A run of `run` px that steps one cell at a time along a track `width` px wide with cells every `pitch` px, starting
 * just before the track and ending just past it. `to` is a multiple of the pitch so every step lands on a cell.
 */
export function runSteps(width: number, run = 20, pitch = 4): { steps: number; from: number; to: number } {
  const steps = Math.max(1, Math.ceil((Math.max(0, width) + run) / pitch));
  return { steps, from: -run, to: steps * pitch - run };
}

/**
 * A negative animation delay that places a looping animation on the page's clock, so a mark redrawn often continues
 * instead of restarting. `offset` shifts one cell of several.
 */
export function clockDelay(periodMs: number, offset = 0, now = performance.now()): string {
  return `${-Number(((now % periodMs) / 1000 + offset).toFixed(3))}s`;
}

// ----- the cells -----

type Cell = string | null;

/** A grid of square cells: one `i` per cell, `null` for an empty place (`.x`). The part's class `cls` sets the look. */
function cellGrid(cls: string, cells: readonly Cell[]): HTMLSpanElement {
  const grid = document.createElement('span');
  grid.className = `pxl ${cls}`;
  grid.setAttribute('aria-hidden', 'true');
  for (const cell of cells) {
    const i = document.createElement('i');
    if (cell === null) i.className = 'x';
    else if (cell) i.className = cell;
    grid.append(i);
  }
  return grid;
}

/** The disc filled from below, `on` on each lit cell (the stylesheet adds `full` near the limit). */
export function discMeter(share: number): HTMLSpanElement {
  const lit = new Set(discFillOrder().slice(0, litCount(share, DISC.length)));
  return cellGrid('pxl-disc', Array.from({ length: 25 }, (_, i) => (!DISC.includes(i) ? null : lit.has(i) ? 'on' : '')));
}

/** 28 cells round an 8 × 8 square, lit clockwise from the top middle; the number stands inside. */
export function ringMeter(share: number): HTMLSpanElement {
  const path = squareRing(8);
  const lit = new Set(path.slice(0, litCount(share, path.length)));
  return cellGrid('pxl-ring', Array.from({ length: 64 }, (_, i) => (!path.includes(i) ? null : lit.has(i) ? 'on' : '')));
}

/** Something at work: the planet whose grains twinkle in turn (5 × 5 cells), or a ring of eight for small places. */
export function twinkle(size: 3 | 5 = 5, cls = ''): HTMLSpanElement {
  const mark = document.createElement('span');
  mark.className = `grains${size === 3 ? ' small' : ''}${cls ? ` ${cls}` : ''}`;
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}

/** A terminal's state in cells: running (small twinkle), attention (a cross whose rim blinks), exited (a hollow ring), idle. */
function sessionCells(state: 'running' | 'attention' | 'exited' | 'idle'): HTMLSpanElement {
  if (state === 'running') return twinkle(3);
  if (state === 'attention') return twinkle(5, 'ripple');
  if (state === 'exited') return cellGrid('pxl-hollow', Array.from({ length: 9 }, (_, i) => (i === 4 ? null : '')));
  return cellGrid('pxl-idle', ['', '', '', '']);
}

/**
 * A terminal's state dot: `span.dot.<state>` (other parts and tests select it). `title` names it for the pointer; with
 * `label` it is also an image for assistive tech.
 */
export function sessionDot(state: 'running' | 'attention' | 'exited' | 'idle', title?: string, label?: string): HTMLSpanElement {
  const dot = document.createElement('span');
  dot.className = `dot pxd ${state}`;
  if (title) dot.title = title;
  if (label) {
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', label);
  }
  dot.append(sessionCells(state));
  return dot;
}

/** Fits a loading bar's run to its width so every step lands on a cell. */
export function fitRun(bar: HTMLElement): void {
  const { steps, from, to } = runSteps(bar.clientWidth);
  bar.style.setProperty('--run-steps', String(steps));
  bar.style.setProperty('--run-from', `${from}px`);
  bar.style.setProperty('--run-to', `${to}px`);
}

/**
 * The small planet above an empty list's words (32 px, 3 px cells with 1 px gaps, `.empty-planet`). Hidden from
 * assistive tech: the words say it.
 */
export function emptyPlanet(): SVGSVGElement {
  const planet = symbol(32);
  planet.classList.add('empty-planet');
  return planet;
}
