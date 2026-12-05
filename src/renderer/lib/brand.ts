// The brand (masters in assets/brand/): the symbol, a planet of square cells whose lit side (upper left) is sand and
// whose shaded side (lower right) is sea, every cell keeping the ball's light, on its graphite tile; and the wordmark,
// "mozel" in one thin stroke in the surface's ink (`currentColor`), its o a ring whose inside is half ink, half
// seafoam. Drawn here, not loaded: the chrome page loads nothing but its own code. The shapes come from the single
// geometry the masters are generated from (shared/brand-symbol.ts, `npm run brand`).
import { BRAND, FULL_GRID, fmt, type PlanetGrid, planetCells, planetCircle, ROUND_GRID, roundBall, SMALL_GRID, SMALL_MARK, WORD_SEA, WORDMARK, type Shape, symbolShapes, wordmarkShapes } from '../../shared/brand-symbol.ts';

const NS = 'http://www.w3.org/2000/svg';
let serial = 0;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}
/** A shape of the shared geometry as an element (with what it holds). */
function draw(shape: Shape): SVGElement {
  const node = document.createElementNS(NS, shape.tag);
  for (const [name, value] of Object.entries(shape.attrs)) node.setAttribute(name, String(value));
  for (const child of shape.children ?? []) node.append(draw(child));
  return node;
}

/**
 * The symbol on its tile: the macOS squircle in graphite (lighter at the top, a rim of light inside its edge), the
 * planet on it. `size` in CSS pixels; at 48 px and under, the small-size symbol (eight whole cells across). The tile is
 * the brand's own dark ground, so sand and sea read the same in light and dark mode. No surface draws it now, and it
 * is not the app icon (assets/brand/icon.svg).
 */
export function mark(size: number): SVGSVGElement {
  const small = size <= SMALL_MARK;
  const id = `brand-${(serial += 1)}`;
  const svg = el('svg', { viewBox: '0 0 100 100', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' });
  svg.classList.add('brand-mark');
  const defs = el('defs', {});
  const ground = el('linearGradient', { id: `${id}-g`, x1: 0, y1: 0, x2: 0, y2: 1 });
  ground.append(el('stop', { offset: 0, 'stop-color': BRAND.tile[0] }), el('stop', { offset: 1, 'stop-color': BRAND.tile[1] }));
  const rim = el('linearGradient', { id: `${id}-r`, x1: 0, y1: 0, x2: 0, y2: 1 });
  rim.append(el('stop', { offset: 0, 'stop-color': '#fff', 'stop-opacity': 0.55 }), el('stop', { offset: 0.5, 'stop-color': '#fff', 'stop-opacity': 0.16 }), el('stop', { offset: 1, 'stop-color': '#fff', 'stop-opacity': 0.08 }));
  defs.append(ground, rim);
  // The 1024 grid in 100 units: the tile 824 at 100 (rx 186), the rim 808 at 108 (rx 178, 16 wide), the symbol 576 at 224.
  const tile = el('rect', { x: 9.766, y: 9.766, width: 80.469, height: 80.469, rx: 18.164, fill: `url(#${id}-g)` });
  const edge = el('rect', { x: 10.547, y: 10.547, width: 78.906, height: 78.906, rx: 17.383, fill: 'none', stroke: `url(#${id}-r)`, 'stroke-width': 1.563 });
  const symbol = el('g', { transform: 'translate(21.875 21.875) scale(0.5625)' });
  // The planet: 145 cells cut by its circle over a dark disc, or 52 whole cells (eight across) at 48 px and under.
  for (const shape of symbolShapes(small ? 'small' : 'full', `${id}-p`)) symbol.append(draw(shape));
  svg.append(defs, tile, edge, symbol);
  return svg;
}

/**
 * A planet cell in the appearance's sand or sea (`.planet-sand`, `.planet-sea`: the stylesheet gives each appearance its
 * values, held to 3 : 1 on the sidebar's ground), with its light as `--l` (in dark mode the share of white mixed in, so
 * the lit side brightens) and `--d` (in light mode the share of ink mixed in, so the shade darkens), each up to a
 * quarter: the ball faces the upper left in both appearances and no cell falls below its colour's contrast.
 */
function planetCell(attrs: Record<string, string | number>, sand: boolean, light: number, extra = ''): SVGRectElement {
  const cell = el('rect', { ...attrs, style: `--l: ${fmt(light * 25)}%; --d: ${fmt((1 - light) * 25)}%` });
  cell.setAttribute('class', `${extra ? `${extra} ` : ''}${sand ? 'planet-sand' : 'planet-sea'}`);
  return cell;
}

/**
 * The planet alone, without its tile, in the appearance's sand and sea, to stand among a list's icons: its cells as the
 * masters draw them (eight whole cells across at 48 px and under, else 13 across clipped by the circle), no disc.
 * `size` in CSS pixels.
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
 * A grid's cells in the appearance's sand and sea: clipped by the circle (a clip named `id`) on a round grid, else whole
 * touching cells kept on whole device pixels (`crispEdges`: otherwise their shared edges show seams of the ground).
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

/**
 * The planet as a row glyph (the Dashboard's row): the round grid (`ROUND_GRID`: seven cells across in a box of 32
 * units, one device pixel each at 2x on a 16 px glyph, every cell that reaches into the circle, the circle clipping the
 * rim's), each cell sand or sea by the symbol's coast and lit from the upper left with no variation of its own
 * (`.g-cell`, `.planet-sand`, `.planet-sea`). No orbit, no grain. At 1x a stylesheet closes the gaps (`.g-cell`),
 * which would fall on half pixels. `size` in CSS pixels (16: the rows' icons).
 */
export function glyph(size = 16): SVGSVGElement {
  const id = `brand-glyph-${(serial += 1)}`;
  const svg = el('svg', { viewBox: `0 0 ${ROUND_GRID.box} ${ROUND_GRID.box}`, width: size, height: size, 'aria-hidden': 'true', focusable: 'false' });
  svg.classList.add('brand-glyph');
  const round = roundBall(ROUND_GRID);
  // The circle clips the rim's cells: the outline is round, made of cells.
  const disc = el('clipPath', { id: `${id}-disc` });
  disc.append(el('circle', { cx: round.cx, cy: round.cy, r: round.r }));
  const clipped = el('g', { 'clip-path': `url(#${id}-disc)` });
  clipped.append(...round.cells.map((c) => planetCell({ x: c.x, y: c.y, width: ROUND_GRID.cell, height: ROUND_GRID.cell }, c.sand, c.light, 'g-cell')));
  svg.append(disc, clipped);
  return svg;
}

const WORD_BOX = WORDMARK.box;

/**
 * The wordmark: the letters in one stroke of the surface's ink (`currentColor`); the o a ring whose inside is split on
 * the diagonal from lower left to upper right, the upper left in the same ink, the lower right in the appearance's
 * seafoam (`.wordmark-sea`, `styles/app.css`). `height` in CSS pixels, the box from above the l to below the letters;
 * the width follows (about 3.1 times). The same shapes at every size: no cells to switch.
 */
export function wordmark(height: number): SVGSVGElement {
  const svg = el('svg', { viewBox: `${WORD_BOX.x} ${WORD_BOX.y} ${WORD_BOX.width} ${WORD_BOX.height}`, height, width: Math.round((height * WORD_BOX.width) / WORD_BOX.height), role: 'img', 'aria-label': 'Mozel' });
  svg.classList.add('wordmark');
  for (const shape of wordmarkShapes('currentColor', WORD_SEA.night, { seaClass: 'wordmark-sea' })) svg.append(draw(shape));
  return svg;
}
