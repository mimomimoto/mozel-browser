// The sea behind a new chat and the Agent desk: Mozel's planet a third under a low horizon, its colour carried to the
// front on the swell, in the brand's cells. On the glass only the dye, the planet and the horizon are drawn; everything
// else lets the glass through. The words of both screens stand in a calm upper middle, where the water keeps little
// colour. One still frame (no motion), drawn again when the surface changes size or the appearance changes.
//
// The planet is the mark's (src/shared/brand-symbol.ts, `planetCells` of a 13-cell grid: square cells cut by one
// circle), drawn pixel by pixel at the screen's own resolution: a true circle at every size, symmetric, with nothing
// dropped at random.

import { planetCells, type PlanetGrid } from '../../shared/brand-symbol.ts';

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x: number, a = 0, b = 1): number => Math.max(a, Math.min(b, x));
const sstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
function h2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = h2(xi, yi);
  const b = h2(xi + 1, yi);
  const c = h2(xi, yi + 1);
  const d = h2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x: number, y: number): number => 0.55 * vnoise(x, y) + 0.3 * vnoise(x * 2.1 + 5.2, y * 2.1 - 1.3) + 0.15 * vnoise(x * 4.3 - 2.7, y * 4.3 + 7.1);
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const dith = (i: number, j: number): number => BAYER[(j & 3) * 4 + (i & 3)]!;

interface Theme {
  k: number;
  calm: number;
  sand: Rgb;
  sea: Rgb;
  deep: Rgb;
  foam: Rgb;
  /** The waterline. By day the deep teal: white foam would not show on the cream glass. */
  line: Rgb;
  disc: Rgb;
  planetSand: Rgb;
  planetSea: Rgb;
}
const THEMES: Record<'dark' | 'light', Theme> = {
  dark: { k: 1, calm: 0.75, sand: rgb('#c9ad82'), sea: rgb('#4f9c9e'), deep: rgb('#1f5966'), foam: rgb('#9cc9c6'), line: rgb('#9cc9c6'), disc: rgb('#0d0f11'), planetSand: rgb('#e2c79a'), planetSea: rgb('#7fc8c8') },
  light: { k: 0.9, calm: 0.5, sand: rgb('#e3b47e'), sea: rgb('#8fcfcd'), deep: rgb('#5fa9ad'), foam: rgb('#ffffff'), line: rgb('#5fa9ad'), disc: rgb('#e9d2b2'), planetSand: rgb('#d9b27c'), planetSea: rgb('#5fb0b0') },
};

/** The side of a cell of water, in CSS pixels. */
const PITCH = 5;

/** The planet's grid: the mark's 13 cells across (FULL_GRID's gap and corners), of which this many rows stand above the water. */
const ACROSS = 13;
const ABOVE = 9;
/** The planet's radius against the radius a surface asks for. */
const PLANET_SCALE = 1.1;

/** A box of the surface as shares of its width and height: left, top, right, bottom. */
export type SeaBox = readonly [number, number, number, number];

/**
 * Where a surface wants its horizon and its calm: the horizon as a share of the height, the planet's radius as a share
 * of the height, and the boxes where its words stand, where the water keeps little colour. Absent: the planet a third
 * under a horizon at 84 % and a calm middle column.
 */
export interface SeaShape {
  horizon?: number;
  radius?: number;
  calm?: readonly SeaBox[];
}

/** How much of the water's colour stays at (x, y): less inside the calm, where the words stand. */
function calmAt(x: number, y: number, W: number, H: number, shape: SeaShape, T: Theme): number {
  if (!shape.calm) {
    const cx = Math.abs(x / W - 0.5);
    return 1 - (1 - sstep(0.3, 0.44, cx)) * (1 - sstep(0.56, 0.68, y / H)) * T.calm;
  }
  // Boxes of its own: soft at their edges.
  let keep = 1;
  for (const b of shape.calm) {
    const inX = sstep(b[0] - 0.04, b[0] + 0.02, x / W) * (1 - sstep(b[2] - 0.02, b[2] + 0.04, x / W));
    const inY = sstep(b[1] - 0.05, b[1] + 0.02, y / H) * (1 - sstep(b[3] - 0.02, b[3] + 0.05, y / H));
    keep *= 1 - inX * inY * T.calm;
  }
  return keep;
}

/** Draws the sea for a surface of this size into a canvas (cells with a gap, transparent where there is no colour). */
export function drawSea(width: number, height: number, scheme: 'dark' | 'light', dpr = 1, clearOf = 0, shape: SeaShape = {}): HTMLCanvasElement {
  const T = THEMES[scheme];
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));
  const cols = Math.ceil(W / PITCH);
  const rows = Math.ceil(H / PITCH);
  // Low and small, and below whatever the surface shows (`clearOf`, its words' bottom), so that suggestions never stand
  // over the planet. Where there is no room, the planet sinks further, out of the way. The horizon is a whole row of
  // water, so that its line is drawn at any height.
  const R = H * (shape.radius ?? 0.085) * PLANET_SCALE;
  const hzRow = Math.round(Math.min(H - 12, Math.max(H * (shape.horizon ?? 0.84), clearOf + R * 1.4 + 28)) / PITCH);
  const hz = hzRow * PITCH;
  const px = W * 0.5;

  // The water, one value a cell: nothing above the horizon; below it the dye on the swell, the shore's foam, the calm.
  const low = document.createElement('canvas');
  low.width = cols;
  low.height = rows;
  const lctx = low.getContext('2d')!;
  const img = lctx.createImageData(cols, rows);
  const D = img.data;
  for (let j = hzRow; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const x = (i + 0.5) * PITCH;
      const y = (j + 0.5) * PITCH;
      const t = (y - hz) / (H - hz);
      const half = R * 0.9 + t * W * 0.42;
      const warp = (fbm(x / 140, y / 70) - 0.5) * 120 * (0.3 + t);
      const dx = (x - px + warp) / half;
      const swell = 0.62 + 0.38 * Math.sin(10 / (t + 0.1));
      let a = Math.exp(-dx * dx * 2.2) * (1 - 0.35 * t) * swell * (0.55 + 0.6 * fbm(x / 90 + 3, y / 45));
      const side = clamp(0.5 + dx * 0.9);
      let col = mix(mix(T.sand, T.sea, sstep(0.3, 0.6, side + (fbm(x / 60, y / 30) - 0.5) * 0.5)), T.deep, t * 0.45);
      // The shore: the last rows keep colour in a line of foam.
      if (H - y < 14) {
        a = Math.max(a, 0.25 + 0.4 * fbm(x / 30, 2));
        col = mix(col, T.foam, 0.35);
      }
      a *= calmAt(x, y, W, H, shape, T);
      // Ordered dither on the dye's strength: a cell takes a step more colour or not.
      let alpha = a > 0 ? Math.floor(clamp(a * T.k) * 6 + dith(i, j)) / 6 : 0;
      // The waterline: the first row of the water, across the whole width.
      if (j === hzRow) {
        col = T.line;
        alpha = Math.max(alpha, 0.3 + 0.25 * h2(i, 7));
      }
      const k = (j * cols + i) * 4;
      D[k] = col[0];
      D[k + 1] = col[1];
      D[k + 2] = col[2];
      D[k + 3] = Math.round(alpha * 255);
    }
  lctx.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = Math.round(W * dpr);
  out.height = Math.round(H * dpr);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(low, 0, 0, cols * PITCH * dpr, rows * PITCH * dpr);
  // The 1 px gap between cells, cut out of the colour (the glass shows through it).
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  for (let i = 1; i <= cols; i++) ctx.fillRect(Math.round(i * PITCH * dpr) - dpr, 0, dpr, out.height);
  for (let j = 1; j <= rows; j++) ctx.fillRect(0, Math.round(j * PITCH * dpr) - dpr, out.width, dpr);
  ctx.globalCompositeOperation = 'source-over';
  drawPlanet(ctx, out.width, out.height, T, dpr, px, hz, R);
  return out;
}

/**
 * The mark's planet over the water, in device pixels: the cells of a 13-cell grid that the circle reaches, each a rounded
 * square cut by the circle, every pixel weighed by how much of it (4 × 4 samples) lies inside both. A cell's side is a
 * whole number of device pixels and the grid stands on the middle pixel line, so the planet is its own mirror. Nine rows
 * stand above the horizon, which runs along a row's edge; of the four under it every other one is drawn, fainter with
 * depth (as the dashboard banner's short row under its planet).
 */
function drawPlanet(ctx: CanvasRenderingContext2D, width: number, height: number, T: Theme, dpr: number, px: number, hz: number, R: number): void {
  const step = Math.max(1, Math.round(((2 * R) / 0.96 / ACROSS) * dpr));
  const span = ACROSS * step;
  const cx = Math.round(px * dpr);
  const top = Math.round(hz * dpr) - ABOVE * step;
  const grid: PlanetGrid = { across: ACROSS, step, gap: 0.12, corner: 0.14, cx, cy: top + span / 2, round: true };
  const r = 0.48 * ACROSS * step;
  const x0 = Math.max(0, Math.floor(cx - span / 2));
  const y0 = Math.max(0, top);
  const x1 = Math.min(width, Math.ceil(cx + span / 2));
  const y1 = Math.min(height, top + span);
  if (x1 <= x0 || y1 <= y0) return;
  const box = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  const P = box.data;
  const S = 4;
  for (const cell of planetCells(grid)) {
    const under = cell.j - ABOVE;
    if (under > 0 && under % 2 === 1) continue;
    const strength = under < 0 ? 1 : clamp(0.6 - 0.12 * under);
    if (strength <= 0) continue;
    const base = mix(T.disc, cell.sand ? T.planetSand : T.planetSea, 0.72 + 0.28 * cell.light);
    const colour = under < 0 ? base : mix(base, T.deep, 0.45);
    const rad = cell.w * 0.14;
    const inCell = (x: number, y: number): boolean => {
      const qx = Math.max(cell.x + rad - x, 0, x - (cell.x + cell.w - rad));
      const qy = Math.max(cell.y + rad - y, 0, y - (cell.y + cell.w - rad));
      return x >= cell.x && x <= cell.x + cell.w && y >= cell.y && y <= cell.y + cell.w && qx * qx + qy * qy <= rad * rad;
    };
    for (let y = Math.max(y0, Math.floor(cell.y)); y < Math.min(y1, Math.ceil(cell.y + cell.w)); y++)
      for (let x = Math.max(x0, Math.floor(cell.x)); x < Math.min(x1, Math.ceil(cell.x + cell.w)); x++) {
        let hits = 0;
        for (let sy = 0; sy < S; sy++)
          for (let sx = 0; sx < S; sx++) {
            const qx = x + (sx + 0.5) / S;
            const qy = y + (sy + 0.5) / S;
            if (inCell(qx, qy) && (qx - grid.cx) ** 2 + (qy - grid.cy) ** 2 <= r * r) hits++;
          }
        if (hits === 0) continue;
        const a = (hits / (S * S)) * strength;
        const k = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
        const da = P[k + 3]! / 255;
        const oa = a + da * (1 - a);
        for (let c = 0; c < 3; c++) P[k + c] = Math.round((colour[c]! * a + P[k + c]! * da * (1 - a)) / oa);
        P[k + 3] = Math.round(oa * 255);
      }
  }
  ctx.putImageData(box, x0, y0);
}

/**
 * Lays the sea under an element as its own background (it stays put while the element scrolls), drawn again when the
 * element changes size (after it settles) or the appearance changes. Returns what stops it.
 */
export function seaGround(el: HTMLElement, clearOf: () => number = () => 0, shapeOf: () => SeaShape = () => ({})): () => void {
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  let timer = 0;
  let drawn = '';
  const paint = (): void => {
    timer = 0;
    const { width, height } = el.getBoundingClientRect();
    if (width < 40 || height < 40) return;
    const scheme = dark.matches ? 'dark' : 'light';
    const below = Math.round(clearOf() / 8) * 8;
    // The calm boxes in steps of 2 %, so that a field one pixel taller draws nothing anew.
    const shape = shapeOf();
    const calm = shape.calm?.map((box) => box.map((v) => Math.round(v * 50) / 50) as unknown as SeaBox);
    const key = `${Math.round(width)}x${Math.round(height)}:${scheme}:${below}:${shape.horizon ?? ''}:${shape.radius ?? ''}:${JSON.stringify(calm ?? null)}`;
    if (key === drawn) return;
    drawn = key;
    const canvas = drawSea(width, height, scheme, Math.min(2, window.devicePixelRatio || 1), below, { ...shape, ...(calm ? { calm } : {}) });
    el.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;
    el.style.backgroundSize = '100% 100%';
    el.style.backgroundRepeat = 'no-repeat';
    el.dataset['sea'] = scheme;
  };
  // A size that is still changing (a sidebar gliding) is drawn once it has settled.
  const soon = (): void => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(paint, 160);
  };
  const resize = new ResizeObserver(soon);
  resize.observe(el);
  // What it shows growing or shrinking (a notice, a list) moves the horizon too.
  for (const child of el.children) resize.observe(child);
  dark.addEventListener('change', soon);
  soon();
  return () => {
    resize.disconnect();
    dark.removeEventListener('change', soon);
    if (timer) window.clearTimeout(timer);
  };
}
