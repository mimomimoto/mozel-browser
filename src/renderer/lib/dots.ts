// The chrome's dot language: what moves, what fills and what waits, drawn in the square cells of the brand's planet.
// The pure parts (which cells, in which order, how many lit) are here beside the small builders that make the cells;
// the looks are in styles/dots.css and beside each part's own rules.
//
// Colour roles: what moves is in the accent, a quantity in the ink, near its limit the attention colour. Nothing here
// animates by itself: a part's stylesheet says whether its cells move, and Reduce Motion stills them.

import { symbol } from './brand.ts';

/** The planet of 5 × 5 cells without its four corners (the twinkle mark of components/conversation.ts, `TWINKLE`). */
export const DISC: readonly number[] = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23];

/** A share between 0 and 1 (anything else, NaN among it, is held to the nearer end). */
export function clampShare(share: number): number {
  return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
}

/**
 * How many of `cells` are lit for `share`: the nearest whole number, at least one for anything above nothing (a meter that
 * has begun shows it), all of them only when it is full.
 */
export function litCount(share: number, cells: number): number {
  const s = clampShare(share);
  if (s <= 0 || cells <= 0) return 0;
  if (s >= 1) return cells;
  return Math.min(cells - 1, Math.max(1, Math.round(s * cells)));
}

/** The disc's cells in the order they fill: from its lowest row up, each row from the left, as water fills a glass. */
export function discFillOrder(): number[] {
  const order: number[] = [];
  for (let row = 4; row >= 0; row -= 1) for (let col = 0; col < 5; col += 1) if (DISC.includes(row * 5 + col)) order.push(row * 5 + col);
  return order;
}

/** The cells round a square of `side` × `side`, clockwise from the middle of its top edge (28 for 8). */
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

/** Orbit: one cell runs round a 3 × 3 ring, clockwise from the upper left; the middle stays empty. */
export const ORBIT: readonly number[] = [0, 1, 2, 5, 8, 7, 6, 3];

/** What waits: a cross of five cells at the heart of 5 × 5, and the four cells of its rim on the axes, which blink. */
export function rippleCell(i: number): 'core' | 'edge' | 'none' {
  const x = (i % 5) - 2;
  const y = Math.floor(i / 5) - 2;
  const ring = Math.max(Math.abs(x), Math.abs(y));
  if (ring === 0 || (ring === 1 && (x === 0 || y === 0))) return 'core';
  if (ring === 2 && (Math.abs(x) + Math.abs(y)) % 2 === 0 && !(Math.abs(x) === 2 && Math.abs(y) === 2)) return 'edge';
  return 'none';
}

/** The twinkle's own offset for a cell (the same as `TWINKLE`'s): seconds before its period begins. */
export const twinkleOffset = (i: number): number => ((i * 7) % 16) / 10;

/** The twinkle's period (styles: `steps(2)` over it). */
export const TWINKLE_MS = 1600;

/**
 * A run of lit cells that steps a cell at a time along a track of cells: for a track `width` px wide with cells every
 * `pitch` px, a run `run` px long that starts just before the track and ends just past it, in whole steps. `steps` is the
 * number of steps; `to` where the run ends (a multiple of the pitch, so that every step lands on the track's cells).
 */
export function runSteps(width: number, run = 20, pitch = 4): { steps: number; from: number; to: number } {
  const steps = Math.max(1, Math.ceil((Math.max(0, width) + run) / pitch));
  return { steps, from: -run, to: steps * pitch - run };
}

/** How many cells of `cell` px with `gap` px between fit in `width` px. */
export function cellsThatFit(width: number, cell = 3, gap = 1): number {
  return Math.max(0, Math.floor((Math.max(0, width) + gap) / (cell + gap)));
}

/**
 * A delay that puts a looping animation where the page's clock has it (negative: already under way), so that a mark made
 * anew at every redraw (an answer that streams is drawn again at each word) goes on where the last one was instead of
 * beginning again; `offset` seconds before that, for one cell of several.
 */
export function clockDelay(periodMs: number, offset = 0, now = performance.now()): string {
  return `${-Number(((now % periodMs) / 1000 + offset).toFixed(3))}s`;
}

// ----- the cells -----

type Cell = string | null;

/** A grid of square cells: one `i` per cell, `null` an empty place (`.x`). The grid's look is the part's (`cls`). */
export function cellGrid(cls: string, cells: readonly Cell[]): HTMLSpanElement {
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

/** The disc filled from below, `on` for each lit cell (the stylesheet colours them; `full` near the limit). */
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

/** A row of `cells` cells, the first ones lit. */
export function rowMeter(share: number, cells = 7): HTMLSpanElement {
  const lit = litCount(share, cells);
  return cellGrid('pxl-row', Array.from({ length: cells }, (_, i) => (i < lit ? 'on' : '')));
}

/**
 * The twinkle: the 5 × 5 disc, or a 3 × 3 ring for a small place, each cell on its own offset, every one placed on the
 * page's clock (`clockDelay`).
 */
export function twinkle(size: 3 | 5 = 5, cls = ''): HTMLSpanElement {
  const cells: Cell[] = size === 5 ? Array.from({ length: 25 }, (_, i) => (DISC.includes(i) ? '' : null)) : Array.from({ length: 9 }, (_, i) => (i === 4 ? null : ''));
  const grid = cellGrid(`pxl-twinkle${size === 3 ? ' small' : ''}${cls ? ` ${cls}` : ''}`, cells);
  const now = performance.now();
  [...grid.children].forEach((cell, i) => {
    if (!cell.classList.contains('x')) (cell as HTMLElement).style.animationDelay = clockDelay(TWINKLE_MS, twinkleOffset(i), now);
  });
  return grid;
}

/** A terminal's three states: at work (a small twinkle in the ink), waiting (the ripple), ended (a hollow ring), idle. */
export function sessionCells(state: 'running' | 'attention' | 'exited' | 'idle'): HTMLSpanElement {
  if (state === 'running') return twinkle(3);
  if (state === 'attention') return cellGrid('pxl-ripple', Array.from({ length: 25 }, (_, i) => { const kind = rippleCell(i); return kind === 'none' ? '' : kind; }));
  if (state === 'exited') return cellGrid('pxl-hollow', Array.from({ length: 9 }, (_, i) => (i === 4 ? null : '')));
  return cellGrid('pxl-idle', ['', '', '', '']);
}

/**
 * A terminal's state as its dot: `span.dot.<state>` (the classes other parts and tests ask for), drawn in cells.
 * `title` names it for the pointer; with `label`, it is an image for assistive tech too.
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

/** Fits a loading bar's run to its width (`runSteps`), so that each step lands on the track's cells. */
export function fitRun(bar: HTMLElement): void {
  const { steps, from, to } = runSteps(bar.clientWidth);
  bar.style.setProperty('--run-steps', String(steps));
  bar.style.setProperty('--run-from', `${from}px`);
  bar.style.setProperty('--run-to', `${to}px`);
}

/**
 * The small planet over an empty list's words (the symbol's eight cells across, at 32 px: 3 px cells with 1 px
 * between, `.empty-planet`). A still picture, hidden from assistive tech: the words say it.
 */
export function emptyPlanet(): SVGSVGElement {
  const planet = symbol(32, { ink: true });
  planet.classList.add('empty-planet');
  return planet;
}
