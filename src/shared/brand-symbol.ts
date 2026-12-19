// The brand's geometry (assets/brand/README.md): the symbol, a round ball of square cells whose lit upper left is sand
// and shaded lower right is sea, the coast between them a stepped arc from upper right to lower left; and the
// wordmark's strokes. Pure: renderer/lib/brand.ts draws these shapes. The SVG masters in assets/brand/ use the same
// numbers, and tests/icon.test.ts checks them.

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
const LIGHT = LIGHT_RAW.map((c) => c / LIGHT_LEN) as [number, number, number];

/** Lambert-ish light on the ball's surface at (nx, ny): 0.12 in the shade, up to 1 facing the light. */
function lightAt(nx: number, ny: number): number {
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  const d = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  return 0.12 + 0.88 * d ** 1.1;
}

/**
 * The coast: a cell is sand when its centre (u, v, from the ball's centre in radii) lies on the light's side of an arc
 * from upper right to lower left. With s = (u + v)/√2 along the diagonal (toward the lower right) and q = (u − v)/√2
 * across it, sand is s < offset − bend · q². On a grid of 13 the steps run 3, 2, 1, 1, 1, 1, 2, 3, a clean pixel arc.
 */
const COAST = { offset: 0.1, bend: 0.3 } as const;
export function isSand(u: number, v: number): boolean {
  const s = (u + v) / Math.SQRT2;
  const q = (u - v) / Math.SQRT2;
  return s < COAST.offset - COAST.bend * q * q;
}

/** A coloured cell's opacity over the dark disc: the ball's light, kept within the colour (0.72 in the shade to 1). */
const cellAlpha = (light: number): number => 0.72 + 0.28 * light;

/**
 * A square grid of `across` cells over the planet, each `step` wide, with `gap` (a fraction of the step) between and
 * corners of `corner` (a fraction of the cell). The circle is 0.48 of the grid's span. `round`: every cell reaching
 * into the circle is drawn and clipped by it (the full symbol); otherwise a cell is drawn whole when its centre lies
 * within half the span (the small symbol: whole pixels).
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
 * The small symbol (16 and 32 px, and `mark()` at 48 px and under): eight cells across, each 1/9 of the box. The tile
 * places the symbol at 224 + 5.76 u on 1024, so a cell is 64 canvas px: one pixel at 16 px, two at 32 px. No gap: at
 * 16 px a gap is an eighth of a pixel and only greys both colours.
 */
export const SMALL_GRID: PlanetGrid = { across: 8, step: 100 / 9, gap: 0, corner: 0, cx: 50, cy: 50, round: false };

interface PlanetCell {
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

/** How far a cell must reach into the circle to be drawn: 0.3 symbol units, as a share of the radius (scale-free). */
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
function over(top: string, alpha: number, ground: string): string {
  const a = rgb(top);
  const b = rgb(ground);
  return `#${a.map((c, k) => hex2(c * alpha + b[k]! * (1 - alpha))).join('')}`;
}
/** A cell's colour in the masters: sand or sea at the cell's light over the dark disc. */
export const cellColour = (c: PlanetCell): string => over(c.sand ? BRAND.sand : BRAND.sea, cellAlpha(c.light), BRAND.disc);

/**
 * The round ball of the agents' small figures: a square grid in a box of `box` units, one device pixel each at
 * 2x, `across` cells of `cell` with `step - cell` between; every cell reaching into the circle is drawn and the circle
 * clips the rim's cells (lib/pixel-ball.ts).
 */
interface RoundGrid {
  box: number;
  across: number;
  step: number;
  cell: number;
}
export const ROUND_GRID: RoundGrid = { box: 32, across: 7, step: 4, cell: 3 };

/**
 * A round grid's circle and its cells (top left corners on whole units), each with its light (0 to 1, from the upper
 * left, no per-cell variation: at this size it reads as noise) and whether it is sand (read at the cell's centre).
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
 * The wordmark: letters as centre lines of one stroke, 18 wide on an x-height of 100 (the l stands 48 higher), round
 * caps, tracking 8. The o is a ring of r 41 (inside 32, outside 50), its inside split on the lower-left to upper-right
 * diagonal: upper left in ink, lower right in seafoam. The app icon is this o (assets/brand/o-night/). Same numbers as
 * assets/brand/wordmark.svg.
 */
export const WORDMARK = {
  letters: 'M 11 120 V 54 A 34 34 0 0 1 79 54 V 120 M 79 54 A 34 34 0 0 1 147 54 V 120 M 281 29 H 343 L 281 111 H 343 M 369 70 H 451 A 41 41 0 1 0 440.469 97.434 M 477 120 V -28',
  o: { cx: 214, cy: 70, r: 41, stroke: 18 },
  box: { x: 0, y: -32, width: 488, height: 156 },
} as const;

/**
 * How far the ink half reaches past the diagonal, under the sea half, in wordmark units. Two halves that only meet leave
 * a line of the ground along the seam (antialiasing covers each edge pixel half, three quarters together). 8 units is
 * more than a device pixel at any drawn size (34 px high at 1x: 4.6 units a pixel).
 */
export const O_SEAM = 8;

/**
 * The o's two fills as paths, each drawn to the ring's middle radius (41) so its edge lies under the ring's stroke
 * (stopping at the inside, 32.5, would leave a dark line round the inner disc). The sea half runs clockwise from the
 * diagonal's upper right end to its lower left end; the ink half's chord lies `O_SEAM` past the diagonal.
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
 * The planet cut out of its tile, per look (`.brand-symbol` in styles/app.css). Night: the
 * brand's sand and a lighter seafoam, a cell's light mixing in up to a quarter white. Day: deeper sand and sea, a
 * cell's shade mixing in up to a quarter ink.
 */
export const PLANET_LOOK = {
  night: { sand: '#e2c79a', sea: '#93d8d8' },
  day: { sand: '#92652c', sea: '#277c7c' },
} as const;

/**
 * The wordmark's sea half per look (`wordmark.svg`'s style and `.wordmark` in styles/app.css; a test keeps them equal).
 * The day value holds 3.3:1 or more against every ground and both inks.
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
