// An agent's sign: the logo's ball of pixels, small.
//
// The ball is the brand's round ball of cells (`gridCells`: a circle first, pixels second). Colour says one thing
// only, that the agent is at work now: a lead at work wears its mark (lib/team-hue.ts: one of eight hues, the ball
// always whole, a ninth concurrent lead falls back to the ink), a child at work its lead's mark made paler; everything
// else is the ink. Any other state is said by shape: waiting for the user, a still dot at its top right; stopped on an
// error, one cell fallen out; kept for later, the ball faint. What runs below a lead (its children at work, its
// helpers) stands beside it as cells, three at most.
//
// Where it moves (a conversation's row in the right sidebar, `moves`): once a period (4.2 s) a light crosses the ball
// from its upper left and leaves it into the row's ground as a sweep (`ballSweep`), then everything rests. CSS only,
// transform only, on one clock: every part starts at the phase its key gives it, so a redrawn row carries on where it
// was. Nothing moves under reduced motion, nor while the window is in the background.

import { ROUND_GRID, roundBall } from '../../shared/brand-symbol.ts';
import type { Bead } from '../../shared/agent.ts';
import type { FigureLevel } from '../../shared/tasks.ts';

/** `wait`: a task kept for later, not started. `ready`: with changes to review. */
export type BallState = 'works' | 'still' | 'asks' | 'failed' | 'ready' | 'wait';

/** A task's mark as a ball state: at work, waiting for the user, stopped on an error, with changes to review, or at rest. */
export function ballState(bead: Bead): BallState {
  return bead === 'works' ? 'works' : bead === 'waits' ? 'asks' : bead === 'failed' ? 'failed' : bead === 'review' ? 'ready' : 'still';
}

/** The period of the light and the sweep, in ms: the light crosses the ball in its first eighth, the sweep ends by half, then rest. */
export const PERIOD_MS = 4200;

/**
 * A stable number from a key within one period (so that rows side by side are out of step). Mixed at the end: keys
 * that differ only in their last letter (a host's `orca-f0`, `orca-f1`) would otherwise land 1 ms apart and sweep
 * together.
 */
export function seedOf(key: string): number {
  let hash = 7;
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % PERIOD_MS;
}

/**
 * The animation delay that puts a part of this key where the clock is: the same for every part of one key whenever it
 * is drawn (`now` is the wall clock), so a redrawn row does not restart its sweep.
 */
export function phaseDelay(key: string, now = Date.now()): string {
  return `${-((now + seedOf(key)) % PERIOD_MS)}ms`;
}

// ----- the grid -------------------------------------------------------------------------------------------------------

// The ball is the brand's round ball (shared/brand-symbol.ts `ROUND_GRID`, `roundBall`): a circle first and pixels
// second. Seven cells across in a box of 32 units, a cell of 3 and a step of 4, every cell that reaches into the
// circle (r 13.5), the circle clipping the rim's cells: 45 cells, lit from the upper left. At 16 px a unit is half a
// pixel, so a cell is 3 device pixels on Retina with a gap of 1. The box is drawn at 16 px for every size from 14 to
// 20 (the rows' and the picker's), at 12 px below that and at its own size above, so the common sizes keep their
// cells on device pixels.

/**
 * The ball's marks (handed out by lib/team-hue.ts): one of eight team hues, told apart by colour alone. The ball is
 * always whole; a mark is its hue.
 */
export const MARKS = 8;
export const hueOfTone = (tone: number): number => ((tone % MARKS) + MARKS) % MARKS;
/** A cell of the ball: its column and row (0 to 6), its top-left corner in box units, its light, and its distance from the centre in steps. */
export interface GridCell {
  col: number;
  row: number;
  x: number;
  y: number;
  light: number;
  reach: number;
}

const BALL = roundBall(ROUND_GRID);
const X0 = Math.min(...BALL.cells.map((cell) => cell.x));

export function gridCells(): GridCell[] {
  return BALL.cells.map((cell) => ({
    col: Math.round((cell.x - X0) / ROUND_GRID.step),
    row: Math.round((cell.y - X0) / ROUND_GRID.step),
    x: cell.x,
    y: cell.y,
    light: cell.light,
    reach: Math.hypot(cell.x + ROUND_GRID.cell / 2 - BALL.cx, cell.y + ROUND_GRID.cell / 2 - BALL.cy) / ROUND_GRID.step,
  }));
}

/** The box a size draws its ball in, in px: 16 for 14 to 20 (cells on device pixels), 12 at 13 and below, its own size above. */
export function gridFor(size: number): { box: number } {
  return { box: size <= 13 ? 12 : size <= 20 ? 16 : size };
}

/**
 * A cell's opacity in the mask. In dark mode its light (the lit side strongest, never under 0.42); in light mode its
 * shade, where print puts ink (never under 0.55, or a hue fades to a pale ghost), so that the ball faces the upper left
 * in both appearances.
 */
export function cellAlpha(light: number, day: boolean): number {
  return Math.round((day ? 0.55 + 0.45 * (1 - light) : 0.42 + 0.58 * light) * 100) / 100;
}

/**
 * The ball as an SVG mask clipped by its circle (a data URL: the chrome page's CSP allows `data:` images), in box units.
 * `closed`: each cell as wide as its step, for a 1x screen, where a half-pixel gap only blurs (the brand's glyph does
 * the same): the ball reads as a shaded disc there.
 */
export function maskOf(day: boolean, closed = false): string {
  const side = closed ? ROUND_GRID.step : ROUND_GRID.cell;
  const rects = gridCells()
    .map((cell) => `<rect x='${cell.x}' y='${cell.y}' width='${side}' height='${side}' fill-opacity='${cellAlpha(cell.light, day)}'/>`)
    .join('');
  const box = ROUND_GRID.box;
  return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${box} ${box}'><clipPath id='c'><circle cx='${BALL.cx}' cy='${BALL.cy}' r='${BALL.r}'/></clipPath><g clip-path='url(#c)'>${rects}</g></svg>`)}")`;
}
/** Where the circle's right edge and its middle sit in the box, as fractions of the box (for the cells beside it). */
export const BALL_EDGE = (BALL.cx + BALL.r) / ROUND_GRID.box;
export const BALL_MIDDLE = BALL.cy / ROUND_GRID.box;
/** A cell's side as a fraction of the box. */
export const CELL_SHARE = ROUND_GRID.cell / ROUND_GRID.box;

/** The masks are written once, as class properties, into a stylesheet of the page's own. */
let written = false;
function maskClass(): string {
  const name = 'pbm-whole';
  if (written) return name;
  written = true;
  const sheet = document.createElement('style');
  sheet.dataset['of'] = 'pixel-ball';
  document.head.append(sheet);
  sheet.append(`.pball.${name} { --pb-mask-night: ${maskOf(false)}; --pb-mask-day: ${maskOf(true)}; --pb-mask-night-1x: ${maskOf(false, true)}; --pb-mask-day-1x: ${maskOf(true, true)}; }\n`);
  return name;
}

// ----- what runs below ------------------------------------------------------------------------------------------------

/** One thing that runs below a lead: a child at work that makes something, a helper that reads, or a check. */
export interface OrbitMark {
  kind: 'maker' | 'finder' | 'checker';
  kid?: number;
}
/** At most three cells stand beside a lead; the rest are counted ("+4"). Makers come first. */
export const BELOW_SHOWN = 3;
export function orbitShown(marks: ReadonlyArray<OrbitMark>): { shown: OrbitMark[]; more: number } {
  const order = { maker: 0, checker: 1, finder: 2 } as const;
  const sorted = [...marks].sort((a, b) => order[a.kind] - order[b.kind]);
  const shown = sorted.slice(0, BELOW_SHOWN);
  return { shown, more: sorted.length - shown.length };
}
/** What runs below, in words, for the ball's label: "2 children at work, 1 helper". */
export function orbitWords(marks: ReadonlyArray<OrbitMark>): string {
  const makers = marks.filter((mark) => mark.kind === 'maker').length;
  const finders = marks.filter((mark) => mark.kind === 'finder').length;
  const checkers = marks.filter((mark) => mark.kind === 'checker').length;
  return [makers ? `${makers} ${makers === 1 ? 'child' : 'children'} at work` : '', finders ? `${finders} ${finders === 1 ? 'helper' : 'helpers'}` : '', checkers ? `${checkers} ${checkers === 1 ? 'check' : 'checks'}` : '']
    .filter(Boolean)
    .join(', ');
}

// ----- drawing --------------------------------------------------------------------------------------------------------

export interface BallOptions {
  level: FigureLevel;
  /** Its lead's mark (0 to 7, lib/team-hue.ts: one of the eight team hues), or null for the ink. Shown only while it works. */
  tone: number | null;
  state: BallState;
  size: number;
  /** Keeps its phase in the period from one drawing to the next (its task's id). */
  key: string;
  /** The light crosses it once a period (a row of the right sidebar, with its sweep). */
  moves?: boolean;
  /**
   * Wears its agent's colour whatever its state (the default: an agent at rest keeps its colour and only stops moving);
   * `false` for a figure that must stay grey.
   */
  toned?: boolean;
  /** Tooltip and screen-reader label; without it the ball is decoration beside text that says the same. */
  says?: string;
  /** The task's own mark (waits, works, review, quiet, finished, failed, asleep, limited), kept on the element for tests. */
  mark?: string;
  /** What runs below it (a lead's): a cell each, three at most. */
  below?: ReadonlyArray<OrbitMark>;
}

export function agentBall(options: BallOptions): HTMLElement {
  const grid = gridFor(options.size);
  const wrap = document.createElement('span');
  const toned = options.toned !== false;
  const coloured = (options.state === 'works' || toned) && options.tone !== null;
  const hue = coloured ? hueOfTone(options.tone!) : null;
  wrap.className = `pball pb-${options.level} s-${options.state} ${maskClass()}${hue !== null ? ` pb-h${String(hue)}` : ''}${options.moves && options.state === 'works' ? ' moves' : ''}`;
  if (toned && coloured) wrap.classList.add('toned');
  if (hue !== null) {
    wrap.dataset['hue'] = String(hue);
    wrap.dataset['tone'] = String(options.tone);
  }
  if (options.mark) wrap.dataset['bead'] = options.mark;
  if (options.says) {
    wrap.title = options.says;
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', options.says);
  } else wrap.setAttribute('aria-hidden', 'true');
  const offset = Math.round(((options.size - grid.box) / 2) * 2) / 2;
  // The box, where it stands in the element, a cell's side, and where the circle's right edge and middle are (for the
  // cells beside it), all in px.
  const px = (n: number): string => `${String(Math.round(n * 100) / 100)}px`;
  wrap.style.cssText = `width:${px(options.size)};height:${px(options.size)};--pb-box:${px(grid.box)};--pb-at:${px(offset)};--pb-cell:${px(grid.box * CELL_SHARE)};--pb-edge:${px(offset + grid.box * BALL_EDGE)};--pb-mid:${px(offset + grid.box * BALL_MIDDLE)}`;
  if (options.moves && options.state === 'works') wrap.style.setProperty('--pb-ph', phaseDelay(options.key));
  const cellsEl = document.createElement('span');
  cellsEl.className = 'pb-cells';
  cellsEl.append(document.createElement('i'));
  wrap.append(cellsEl);
  if (options.state === 'asks') wrap.append(Object.assign(document.createElement('i'), { className: 'pb-asks' }));
  if (options.state === 'failed') wrap.append(Object.assign(document.createElement('i'), { className: 'pb-fell' }));
  const below = options.level === 'lead' ? orbitShown(options.below ?? []) : { shown: [], more: 0 };
  if (below.shown.length > 0 || below.more > 0) wrap.dataset['orbit'] = `${below.shown.map((mark) => mark.kind[0]).join('')}${below.more > 0 ? `+${String(below.more)}` : ''}`;
  below.shown.forEach((_mark, index) => wrap.append(Object.assign(document.createElement('i'), { className: `pb-sat s${String(index)}` })));
  if (below.more > 0) wrap.append(Object.assign(document.createElement('span'), { className: 'pb-more', textContent: `+${String(below.more)}` }));
  return wrap;
}

/**
 * The sweep a moving ball sends into its row's ground: a tinted band through a mosaic of 3 px cells, from the ball's
 * middle to the row's end, on the ball's clock. The row places it (`.pb-sweep` in pixel-ball.css); a child's is paler.
 */
export function ballSweep(key: string, tone: number | null, level: FigureLevel): HTMLElement {
  const el = document.createElement('span');
  el.className = `pb-sweep pb-${level}${tone !== null ? ` pb-h${String(hueOfTone(tone))}` : ''}`;
  el.setAttribute('aria-hidden', 'true');
  el.style.setProperty('--pb-ph', phaseDelay(key));
  el.append(document.createElement('i'));
  return el;
}
