// The brand symbol (a planet of square cells, sand on the lit upper left, sea on the shaded lower right) and the
// wordmark, drawn as SVG from the shared geometry (shared/brand-symbol.ts; masters in assets/brand/). Drawn in code
// because the chrome page loads nothing but its own code.
import { FULL_GRID, fmt, type PlanetGrid, planetCells, planetCircle, SMALL_GRID, SMALL_MARK, WORD_SEA, WORDMARK, type Shape, wordmarkShapes } from '../../shared/brand-symbol.ts';

const NS = 'http://www.w3.org/2000/svg';
let serial = 0;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}
/** A shape of the shared geometry as an element, with its children. */
function draw(shape: Shape): SVGElement {
  const node = document.createElementNS(NS, shape.tag);
  for (const [name, value] of Object.entries(shape.attrs)) node.setAttribute(name, String(value));
  for (const child of shape.children ?? []) node.append(draw(child));
  return node;
}

/**
 * A planet cell in the appearance's sand or sea (`.planet-sand`, `.planet-sea`, held to 3:1 on the sidebar's ground).
 * Its light is `--l` (dark mode: share of white mixed in) and `--d` (light mode: share of ink mixed in), each up to
 * 25 %, so the ball faces the upper left in both appearances without a cell falling below its colour's contrast.
 */
function planetCell(attrs: Record<string, string | number>, sand: boolean, light: number): SVGRectElement {
  const cell = el('rect', { ...attrs, style: `--l: ${fmt(light * 25)}%; --d: ${fmt((1 - light) * 25)}%` });
  cell.setAttribute('class', sand ? 'planet-sand' : 'planet-sea');
  return cell;
}

/**
 * The planet without its tile, to stand among a list's icons. Eight whole cells across at 48 px and under, else 13
 * across clipped by the circle. `size` in CSS pixels.
 */
export function symbol(size: number, _options: { ink: true }): SVGSVGElement {
  const grid = size <= SMALL_MARK ? SMALL_GRID : FULL_GRID;
  const { cx, cy } = planetCircle(grid);
  const span = grid.across * grid.step;
  const svg = el('svg', { viewBox: `${fmt(cx - span / 2)} ${fmt(cy - span / 2)} ${fmt(span)} ${fmt(span)}`, width: size, height: size, 'aria-hidden': 'true', focusable: 'false' });
  svg.classList.add('brand-symbol');
  svg.append(...ball(grid, `brand-ink-${(serial += 1)}`));
  return svg;
}

/**
 * A grid's cells in sand and sea: clipped by the circle (clip `id`) on a round grid, else whole cells kept on device
 * pixels (`crispEdges`), since shared edges otherwise show seams of the ground.
 */
function ball(grid: PlanetGrid, id: string): SVGElement[] {
  const { cx, cy, r } = planetCircle(grid);
  const cells = planetCells(grid).map((c) => planetCell({ x: fmt(c.x), y: fmt(c.y), width: fmt(c.w), height: fmt(c.w), ...(grid.corner ? { rx: fmt(c.w * grid.corner) } : {}) }, c.sand, c.light));
  if (!grid.round) {
    const g = el('g', { 'shape-rendering': 'crispEdges' });
    g.append(...cells);
    return [g];
  }
  const clip = el('clipPath', { id: `${id}-c` });
  clip.append(el('circle', { cx: fmt(cx), cy: fmt(cy), r: fmt(r) }));
  const g = el('g', { 'clip-path': `url(#${id}-c)` });
  g.append(...cells);
  return [clip, g];
}

const WORD_BOX = WORDMARK.box;

/**
 * The wordmark: letters in one stroke of `currentColor`; the o is a ring whose inside is split on the diagonal, ink on
 * the upper left and seafoam on the lower right (`.wordmark-sea`). `height` in CSS pixels; the width is about 3.1 times.
 */
export function wordmark(height: number): SVGSVGElement {
  const svg = el('svg', { viewBox: `${WORD_BOX.x} ${WORD_BOX.y} ${WORD_BOX.width} ${WORD_BOX.height}`, height, width: Math.round((height * WORD_BOX.width) / WORD_BOX.height), role: 'img', 'aria-label': 'Mozel' });
  svg.classList.add('wordmark');
  for (const shape of wordmarkShapes('currentColor', WORD_SEA.night, { seaClass: 'wordmark-sea' })) svg.append(draw(shape));
  return svg;
}
