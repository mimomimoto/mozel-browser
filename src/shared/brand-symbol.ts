// The brand's one geometry (assets/brand/README.md): the symbol, a round ball of square
// cells (a mosaic) whose lit side, the upper left, is sand and whose shaded side, the lower right, is sea (seafoam), the
// coast between them a stepped arc from the upper right to the lower left; every cell keeps the ball's light. And the
// wordmark's strokes. Pure: it describes shapes, and two writers draw them, `scripts/brand.mjs` (the SVG masters in
// assets/brand/) and `renderer/lib/brand.ts` (`mark()`, `symbol()`, `glyph()`, the app's own drawing). So a change to one
// number here is a change to every file and to the app.

/** The symbol's colours: the tile, the lockups' ground, the dark disc under the cells, sand and sea, the wordmark's ink. */
export const BRAND = {
  tile: ['#3a3d44', '#1a1b1f'],
  ground: '#1d1f23',
  disc: '#15171b',
  sand: '#e2c79a',
  sea: '#7fc8c8',
  ink: '#d9d6cf',
} as const;

/** The planet in a 100-unit box: its circle. The tile places the box at 224 + 5.76 u on 1024, so r is 221 canvas px. */
export const PLANET = { cx: 50, cy: 50, r: 38.4 } as const;

/** Where the light comes from: the upper left, a little toward the viewer (normalised below). */
const LIGHT_RAW = [-0.5, -0.62, 0.6] as const;
const LIGHT_LEN = Math.hypot(...LIGHT_RAW);
export const LIGHT = LIGHT_RAW.map((c) => c / LIGHT_LEN) as [number, number, number];

/** Lambert-ish light on the ball's surface at (nx, ny): 0.12 in the shade, up to 1 facing the light. */
export function lightAt(nx: number, ny: number): number {
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  const d = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  return 0.12 + 0.88 * d ** 1.1;
}

/**
 * The coast: a cell is sand when its centre (u, v, from the ball's centre in radii) lies on the light's side of an arc
 * across the ball from its upper right to its lower left. Along the diagonal s = (u + v)/√2 (toward the lower right) and
 * across it q = (u − v)/√2, sand is s < offset − bend · q²: the line stands `offset` past the middle toward the sea, and
 * bends round the lit side, so that the sand is a cap and the coast an arc. On a grid of 13 its steps run 3, 2, 1, 1, 1,
 * 1, 2, 3 (no step comes back shorter after a longer one: a clean pixel arc); the arc is its own mirror across the
 * diagonal, as the light is nearly.
 */
export const COAST = { offset: 0.1, bend: 0.3 } as const;
export function isSand(u: number, v: number): boolean {
  const s = (u + v) / Math.SQRT2;
  const q = (u - v) / Math.SQRT2;
  return s < COAST.offset - COAST.bend * q * q;
}

/** A coloured cell's opacity over the dark disc: the ball's light, kept within the colour (0.72 in the shade to 1). */
export const cellAlpha = (light: number): number => 0.72 + 0.28 * light;

/**
 * A square grid of `across` cells over the planet, each `step` wide with `gap` (a fraction of the step) between and
 * corners of `corner` (a fraction of the cell). The ball's circle is 0.48 of the grid's span (so the rim's cells are cut
 * by it). `round`: every cell that reaches into the circle is drawn and the circle cuts it (the full
 * symbol); otherwise a cell is drawn whole when its centre lies within half the span (the small symbol: whole pixels).
 */
export interface PlanetGrid {
  across: number;
  step: number;
  gap: number;
  corner: number;
  cx: number;
  cy: number;
  round: boolean;
}

/** The full symbol (48 px and up): 13 across, gap 12 %, corners 14 %. */
export const FULL_GRID: PlanetGrid = { across: 13, step: PLANET.r / 0.48 / 13, gap: 0.12, corner: 0.14, cx: PLANET.cx, cy: PLANET.cy, round: true };
/**
 * The small symbol (16 and 32 px, and `mark()` at 48 px and under): eight cells across, each 1/9 of the symbol's box,
 * so that the app icon's 16 px picture puts every cell on one pixel and the 32 px picture on two by two (the tile places
 * the symbol at 224 + 5.76 u on 1024: a cell of 100/9 is 64 canvas pixels, one pixel at 16). An even count centred on
 * (50, 50), canvas 512, a pixel line. No gap (at 16 px a gap is an eighth of a pixel and only greys both colours).
 */
export const SMALL_GRID: PlanetGrid = { across: 8, step: 100 / 9, gap: 0, corner: 0, cx: 50, cy: 50, round: false };

export interface PlanetCell {
  /** Column and row, from the grid's upper left. */
  i: number;
  j: number;
  /** The cell's top left corner and its width (the step less the gap). */
  x: number;
  y: number;
  w: number;
  /** Its centre from the ball's centre, in radii. */
  u: number;
  v: number;
  sand: boolean;
  /** The light on it, 0.12 (shade) to 1 (full). */
  light: number;
}

/** A grid's circle: its centre and radius (0.48 of the span). */
export function planetCircle(grid: PlanetGrid): { cx: number; cy: number; r: number } {
  return { cx: grid.cx, cy: grid.cy, r: 0.48 * grid.across * grid.step };
}

/** How far a cell must reach into the circle to be drawn: a hair, 0.3 of the symbol's 100 units, as a share of the radius
 * (so that the same grid at another scale draws the same cells). */
const HAIR = 0.3 / PLANET.r;

/** The cells of a grid, row by row from the top. */
export function planetCells(grid: PlanetGrid): PlanetCell[] {
  const { cx, cy, r } = planetCircle(grid);
  const span = grid.across * grid.step;
  const x0 = cx - span / 2;
  const y0 = cy - span / 2;
  const w = grid.step * (1 - grid.gap);
  const out: PlanetCell[] = [];
  for (let j = 0; j < grid.across; j += 1)
    for (let i = 0; i < grid.across; i += 1) {
      const sx = x0 + i * grid.step;
      const sy = y0 + j * grid.step;
      const mx = sx + grid.step / 2;
      const my = sy + grid.step / 2;
      if (grid.round) {
        // The cell's point nearest the centre (the gap's share left out): inside the circle by more than a hair, it is drawn.
        const ix = sx + (grid.step - w) / 2;
        const iy = sy + (grid.step - w) / 2;
        const dx = Math.max(ix - cx, 0, cx - (ix + w));
        const dy = Math.max(iy - cy, 0, cy - (iy + w));
        if (Math.hypot(dx, dy) >= r - HAIR * r) continue;
      } else if (Math.hypot(mx - cx, my - cy) > span / 2) continue;
      const u = (mx - cx) / r;
      const v = (my - cy) / r;
      const clamp = (n: number): number => Math.max(-1, Math.min(1, n));
      out.push({ i, j, x: mx - w / 2, y: my - w / 2, w, u, v, sand: isSand(u, v), light: lightAt(clamp(u), clamp(v)) });
    }
  return out;
}

const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)) as [number, number, number];
/** A colour at `alpha` over another, as one opaque colour. */
export function over(top: string, alpha: number, ground: string): string {
  const a = rgb(top);
  const b = rgb(ground);
  return `#${a.map((c, k) => hex2(c * alpha + b[k]! * (1 - alpha))).join('')}`;
}
/** A cell's colour in the masters: sand or sea at the cell's light over the dark disc. */
export const cellColour = (c: PlanetCell): string => over(c.sand ? BRAND.sand : BRAND.sea, cellAlpha(c.light), BRAND.disc);

/**
 * The round ball for a glyph of 16 px (the Dashboard's row; a grid of six across reads as a stepped cross at that
 * size): a square grid in a box of `box` units, one device pixel each at 2x (32 on a 16 px glyph), `across` cells of
 * `cell` with `step - cell` between, every cell drawn that reaches into the circle, the circle cutting the rim's cells
 * (a round outline made of cells). Round first, pixels second. The agents' balls (lib/pixel-ball.ts) are drawn on it
 * too.
 */
export interface RoundGrid {
  box: number;
  across: number;
  step: number;
  cell: number;
}
export const ROUND_GRID: RoundGrid = { box: 32, across: 7, step: 4, cell: 3 };

/**
 * A round grid's circle and its cells (top left corners on whole units), each with the light on it (0 to 1, the
 * symbol's light from the upper left, no variation: at this size a cell's own tone reads as noise) and whether it is
 * sand (the coast of the symbol, read at the cell's centre).
 */
export function roundBall(grid: RoundGrid = ROUND_GRID): { cx: number; cy: number; r: number; cells: { x: number; y: number; light: number; sand: boolean }[] } {
  const span = grid.across * grid.step - (grid.step - grid.cell);
  const x0 = Math.floor((grid.box - span) / 2);
  const c = x0 + span / 2;
  const r = span / 2;
  const out: { x: number; y: number; light: number; sand: boolean }[] = [];
  for (let j = 0; j < grid.across; j += 1)
    for (let i = 0; i < grid.across; i += 1) {
      const x = x0 + i * grid.step;
      const y = x0 + j * grid.step;
      // The cell's point nearest the centre: inside the circle (by more than a hair), the cell is drawn.
      const dx = Math.max(x - c, 0, c - (x + grid.cell));
      const dy = Math.max(y - c, 0, c - (y + grid.cell));
      if (Math.hypot(dx, dy) >= r - 0.25) continue;
      const nx = Math.max(-1, Math.min(1, (x + grid.cell / 2 - c) / r));
      const ny = Math.max(-1, Math.min(1, (y + grid.cell / 2 - c) / r));
      out.push({ x, y, light: Math.min(1, lightAt(nx, ny) / 0.95), sand: isSand(nx, ny) });
    }
  return { cx: c, cy: c, r, cells: out };
}

/** A number as the masters write it: at most three decimals. */
export const fmt = (n: number): string => String(Math.round(n * 1000) / 1000);

/** One element of a drawing: its tag, its attributes in the order they are written, what it holds. */
export interface Shape {
  tag: string;
  attrs: Record<string, string | number>;
  children?: Shape[];
}

/**
 * One ink's sand (symbol-mono): a sand cell is the outline of its tile, a stroke this much of the cell's width, drawn
 * inside it; a sea cell is the whole tile. So the lit side is less ink, the circle and the grid stay whole, and the coast
 * is a clean edge between empty and full tiles (dots of a halftone would let the circle fray on the lit side).
 */
export const MONO_LINE = 0.16;

function cellRect(c: PlanetCell, grid: PlanetGrid, fill: string): Shape {
  const attrs: Record<string, string | number> = { x: fmt(c.x), y: fmt(c.y), width: fmt(c.w), height: fmt(c.w) };
  if (grid.corner) attrs['rx'] = fmt(c.w * grid.corner);
  attrs['fill'] = fill;
  return { tag: 'rect', attrs };
}
/** A tile's outline in one ink, the stroke inside the tile's edge. */
function cellOutline(c: PlanetCell, grid: PlanetGrid): Shape {
  const s = c.w * MONO_LINE;
  return { tag: 'rect', attrs: { x: fmt(c.x + s / 2), y: fmt(c.y + s / 2), width: fmt(c.w - s), height: fmt(c.w - s), rx: fmt(c.w * grid.corner), fill: 'none', stroke: 'currentColor', 'stroke-width': fmt(s) } };
}

/**
 * The symbol in a 100-unit box, in drawing order. `full` (48 px and up): the circle as a clip, the dark disc, the 13
 * across cells cut by it, sand and sea at their light. `small` (16 and 32 px, `mark()` at 48 and under): the eight across
 * whole cells, nothing under them (they meet). `mono` (one ink, `currentColor`): the full grid, the sea cells whole and
 * the sand cells as their outlines (the lit side is less ink), no disc (it would fill the gaps). `id` names
 * the clip (a page holding several drawings needs one each).
 */
export function symbolShapes(kind: 'full' | 'small' | 'mono', id = `planet-${kind}`, grid: PlanetGrid = kind === 'small' ? SMALL_GRID : FULL_GRID): Shape[] {
  const all = planetCells(grid);
  if (kind === 'small') return all.map((c) => cellRect(c, grid, cellColour(c)));
  const { cx, cy, r } = planetCircle(grid);
  const clip: Shape = { tag: 'clipPath', attrs: { id }, children: [{ tag: 'circle', attrs: { cx: fmt(cx), cy: fmt(cy), r: fmt(r) } }] };
  if (kind === 'mono') {
    return [clip, { tag: 'g', attrs: { 'clip-path': `url(#${id})`, fill: 'currentColor' }, children: all.map((c) => (c.sand ? cellOutline(c, grid) : cellRect(c, grid, 'currentColor'))) }];
  }
  return [
    clip,
    { tag: 'g', attrs: { 'clip-path': `url(#${id})` }, children: [{ tag: 'circle', attrs: { cx: fmt(cx), cy: fmt(cy), r: fmt(r), fill: BRAND.disc } }, ...all.map((c) => cellRect(c, grid, cellColour(c)))] },
  ];
}

/** A drawing as SVG text, every element on one line in order (the masters' form). */
export function svgText(shapes: Shape[]): string {
  return shapes
    .map((s) => {
      const attrs = Object.entries(s.attrs)
        .map(([k, v]) => ` ${k}="${typeof v === 'number' ? fmt(v) : v}"`)
        .join('');
      return s.children?.length ? `<${s.tag}${attrs}>${svgText(s.children)}</${s.tag}>` : `<${s.tag}${attrs}/>`;
    })
    .join('');
}

/**
 * The wordmark: the letters as centre lines of one stroke, 18 wide on an x-height of 100 (the l stands 48 higher),
 * round caps, tracking 8. The o is the stroke's ring, r 41 on the stroke's middle (its inside r 32, its outside 50), its
 * inside in two halves split on the diagonal from the lower left to the upper right: the upper left in the letters' ink,
 * the lower right in seafoam. No ring through it, no planet in the word. The app icon is this o (a cream disc with a
 * seafoam half, on Night; drawn by hand in assets/brand/o-night/). The same numbers as assets/brand/wordmark.svg.
 */
export const WORDMARK = {
  letters: 'M 11 120 V 54 A 34 34 0 0 1 79 54 V 120 M 79 54 A 34 34 0 0 1 147 54 V 120 M 281 29 H 343 L 281 111 H 343 M 369 70 H 451 A 41 41 0 1 0 440.469 97.434 M 477 120 V -28',
  o: { cx: 214, cy: 70, r: 41, stroke: 18 },
  box: { x: 0, y: -32, width: 488, height: 156 },
} as const;

/**
 * How far the ink half reaches past the diagonal, under the sea half, in the wordmark's units. Two halves that only meet
 * leave a line of the ground along their seam (each edge is half covered where it crosses a pixel, and the two halves
 * together cover three quarters of it); with the ink under the sea's edge the seam is the sea's one edge over ink. Hidden
 * whatever its width: 8 is more than a device pixel at any size the wordmark is drawn (34 px high at 1x: 4.6 units a pixel).
 */
export const O_SEAM = 8;

/**
 * The o's two fills as paths, each drawn to the ring's middle radius (41) so that its round edge lies under the ring's
 * stroke (drawn only to the inside, 32.5, the two edges side by side would leave a dark line round the inner disc):
 * the sea half, the lower right, from the diagonal's upper right end clockwise to its lower left end; and the ink half, the
 * upper left, its chord `O_SEAM` past the diagonal toward the sea (a little more than half the disc).
 */
export function oFill(side: 'ink' | 'sea'): string {
  const { cx, cy, r } = WORDMARK.o;
  const d = side === 'sea' ? 0 : O_SEAM;
  const h = Math.sqrt(r * r - d * d);
  // n points to the sea (the lower right), t along the diagonal toward its upper right end.
  const [nx, ny] = [Math.SQRT1_2, Math.SQRT1_2];
  const [tx, ty] = [Math.SQRT1_2, -Math.SQRT1_2];
  const mx = cx + d * nx;
  const my = cy + d * ny;
  const upper = `${fmt(mx + h * tx)} ${fmt(my + h * ty)}`;
  const lower = `${fmt(mx - h * tx)} ${fmt(my - h * ty)}`;
  return side === 'sea' ? `M ${upper} A ${r} ${r} 0 0 1 ${lower} Z` : `M ${lower} A ${r} ${r} 0 1 1 ${upper} Z`;
}

/** `mark()` draws the small symbol at this size and under. */
export const SMALL_MARK = 48;

/**
 * The planet cut out of its tile, in each look (the Dashboard row's glyph; `styles/app.css`, `.brand-glyph`): by
 * night the brand's sand and a seafoam a step lighter, a cell's light mixing in up to a quarter
 * white; by day a deeper sand and sea, a cell's shade mixing in up to a quarter of the ink.
 */
export const PLANET_LOOK = {
  night: { sand: '#e2c79a', sea: '#93d8d8' },
  day: { sand: '#92652c', sea: '#277c7c' },
} as const;

/**
 * The wordmark's sea half in each look (`wordmark.svg`'s style, `.wordmark` in `styles/app.css`; a test holds them
 * equal): by night the brand's seafoam, by day the planet glyph's deeper sea (it holds 3.3 : 1 or more against every
 * ground and both inks it meets).
 */
export const WORD_SEA = { night: BRAND.sea, day: PLANET_LOOK.day.sea } as const;

/**
 * The wordmark in drawing order: the letters (one stroke of `ink`), the o's ink half (`ink`), its sea half (`sea`, with
 * `seaClass` when given, for a style that gives each look its value), then the ring over both (a stroke of `ink`).
 */
export function wordmarkShapes(ink: string, sea: string, options: { seaClass?: string } = {}): Shape[] {
  const { cx, cy, r, stroke } = WORDMARK.o;
  return [
    { tag: 'path', attrs: { d: WORDMARK.letters, fill: 'none', stroke: ink, 'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
    { tag: 'path', attrs: { d: oFill('ink'), fill: ink } },
    { tag: 'path', attrs: { ...(options.seaClass ? { class: options.seaClass } : {}), d: oFill('sea'), fill: sea } },
    { tag: 'circle', attrs: { cx, cy, r, fill: 'none', stroke: ink, 'stroke-width': stroke } },
  ];
}
