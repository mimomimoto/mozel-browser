// The sea behind a new chat and the Agent desk (src/renderer/lib/sea-ground.ts): the planet is a true
// circle (each row its own mirror, nothing missing from its rim), the horizon is drawn at any height (also one that falls
// on a cell's edge), by day in a colour that shows on the cream glass, and the picture is the same every time it is drawn.
// Guarded against: a rim thinned and a sunk part dropped by a hash, a halo of single cells round the planet, and no
// horizon in a quick chat 850 or 650 pt high.
//
// The canvas is a small software one (below): the sea draws with image data, a nearest-neighbour `drawImage`, `fillRect`
// with `destination-out`, and reads and writes image data again; nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class FakeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

class FakeContext {
  imageSmoothingEnabled = true;
  globalCompositeOperation = 'source-over';
  fillStyle = '#000';
  private readonly canvas: FakeCanvas;
  constructor(canvas: FakeCanvas) {
    this.canvas = canvas;
  }
  private get px(): Uint8ClampedArray {
    return this.canvas.pixels;
  }
  createImageData(w: number, h: number): FakeImageData {
    return new FakeImageData(w, h);
  }
  getImageData(x: number, y: number, w: number, h: number): FakeImageData {
    const out = new FakeImageData(w, h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const sx = x + i;
        const sy = y + j;
        if (sx < 0 || sy < 0 || sx >= this.canvas.width || sy >= this.canvas.height) continue;
        out.data.set(this.px.subarray((sy * this.canvas.width + sx) * 4, (sy * this.canvas.width + sx) * 4 + 4), (j * w + i) * 4);
      }
    return out;
  }
  putImageData(img: FakeImageData, x: number, y: number): void {
    for (let j = 0; j < img.height; j++)
      for (let i = 0; i < img.width; i++) {
        const dx = Math.trunc(x) + i;
        const dy = Math.trunc(y) + j;
        if (dx < 0 || dy < 0 || dx >= this.canvas.width || dy >= this.canvas.height) continue;
        this.px.set(img.data.subarray((j * img.width + i) * 4, (j * img.width + i) * 4 + 4), (dy * this.canvas.width + dx) * 4);
      }
  }
  drawImage(src: FakeCanvas, dx: number, dy: number, dw: number, dh: number): void {
    assert.equal(this.globalCompositeOperation, 'source-over');
    for (let y = Math.max(0, Math.round(dy)); y < Math.min(this.canvas.height, Math.round(dy + dh)); y++)
      for (let x = Math.max(0, Math.round(dx)); x < Math.min(this.canvas.width, Math.round(dx + dw)); x++) {
        const sx = Math.floor(((x + 0.5 - dx) / dw) * src.width);
        const sy = Math.floor(((y + 0.5 - dy) / dh) * src.height);
        const s = (sy * src.width + sx) * 4;
        const k = (y * this.canvas.width + x) * 4;
        const a = src.pixels[s + 3]! / 255;
        const da = this.px[k + 3]! / 255;
        const oa = a + da * (1 - a);
        for (let c = 0; c < 3; c++) this.px[k + c] = oa === 0 ? 0 : (src.pixels[s + c]! * a + this.px[k + c]! * da * (1 - a)) / oa;
        this.px[k + 3] = oa * 255;
      }
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const m = /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(this.fillStyle);
    assert.ok(m, `fill ${this.fillStyle}`);
    const a = Number(m[4]);
    for (let yy = Math.max(0, y); yy < Math.min(this.canvas.height, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(this.canvas.width, x + w); xx++) {
        const k = (yy * this.canvas.width + xx) * 4;
        if (this.globalCompositeOperation === 'destination-out') this.px[k + 3] = this.px[k + 3]! * (1 - a);
        else assert.fail(`fillRect with ${this.globalCompositeOperation}`);
      }
  }
}

class FakeCanvas {
  private w = 0;
  private h = 0;
  pixels = new Uint8ClampedArray(0);
  private readonly ctx = new FakeContext(this);
  get width(): number {
    return this.w;
  }
  set width(v: number) {
    this.w = v;
    this.pixels = new Uint8ClampedArray(this.w * this.h * 4);
  }
  get height(): number {
    return this.h;
  }
  set height(v: number) {
    this.h = v;
    this.pixels = new Uint8ClampedArray(this.w * this.h * 4);
  }
  getContext(): FakeContext {
    return this.ctx;
  }
}

(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string) => {
    assert.equal(tag, 'canvas');
    return new FakeCanvas();
  },
};

const { drawSea } = await import('../src/renderer/lib/sea-ground.ts');

type Shape = Parameters<typeof drawSea>[5];
/** The quick chat's shape (components/conversation.ts): the horizon at 80 %, the planet 7 % of the pane, calm round the field. */
const QUICK: Shape = { horizon: 0.8, radius: 0.07, calm: [[0.14, 0.2, 0.86, 0.45]] };
/** The desk's (components/tasks.ts), in a pane 852 pt high under a bar of 38. */
const DESK: Shape = { horizon: (38 + 0.8 * 814) / 852, radius: (0.07 * 814) / 852, calm: [[0.1, 0.18, 0.9, 0.72]] };

function draw(w: number, h: number, scheme: 'dark' | 'light', dpr: number, shape: Shape, clearOf = 0): FakeCanvas {
  return drawSea(w, h, scheme, dpr, clearOf, shape) as unknown as FakeCanvas;
}
const alpha = (c: FakeCanvas, x: number, y: number): number => c.pixels[(y * c.width + x) * 4 + 3]!;
const colour = (c: FakeCanvas, x: number, y: number): number[] => [...c.pixels.subarray((y * c.width + x) * 4, (y * c.width + x) * 4 + 3)];

/** The rows (device pixels) where nearly every column holds colour, away from the shore at the foot. */
function lineRows(c: FakeCanvas, dpr: number): number[] {
  const out: number[] = [];
  for (let y = 0; y < c.height - 20 * dpr; y++) {
    let lit = 0;
    for (let x = 0; x < c.width; x += dpr) if (alpha(c, x, y) > 0) lit++;
    if (lit >= 0.95 * (c.width / dpr)) out.push(y);
  }
  return out;
}

/** The planet above the water: the pixels that hold its colour at full strength (nothing else above the line is opaque). */
function planetAbove(c: FakeCanvas, horizon: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let y = 0; y < horizon; y++) for (let x = 0; x < c.width; x++) if (alpha(c, x, y) >= 128) out.push([x, y]);
  return out;
}

const CASES: Array<{ name: string; w: number; h: number; dpr: number; shape: Shape; clearOf?: number }> = [
  { name: 'quick chat 880 × 850', w: 880, h: 850, dpr: 1, shape: QUICK },
  { name: 'quick chat 440 × 650', w: 440, h: 650, dpr: 1, shape: QUICK },
  { name: 'desk 880 × 852 at 2×', w: 880, h: 852, dpr: 2, shape: DESK, clearOf: 432 },
  { name: 'desk 440 × 652', w: 440, h: 652, dpr: 1, shape: DESK, clearOf: 480 },
];

for (const one of CASES)
  test(`the waterline is drawn across the whole width: ${one.name}`, () => {
    for (const scheme of ['dark', 'light'] as const) {
      const c = draw(one.w, one.h, scheme, one.dpr, one.shape, one.clearOf);
      assert.ok(lineRows(c, one.dpr).length > 0, `${scheme}: no row across the width above the shore`);
    }
  });

test('the waterline is drawn at heights that fall on a cell edge and between two', () => {
  // 850 × 0.8 = 680 and 650 × 0.8 = 520 lie on a 5 pt cell's edge; 853 × 0.8 = 682.4 inside a cell.
  for (const h of [650, 700, 850, 853, 900]) {
    const c = draw(600, h, 'dark', 1, QUICK);
    const rows = lineRows(c, 1);
    assert.ok(rows.length > 0, `${h}: no waterline`);
    assert.ok(Math.abs(rows[0]! - h * 0.8) <= 5, `${h}: the line at ${rows[0]}, the horizon at ${h * 0.8}`);
  }
});

test('by day the waterline is the deep teal, not white on the cream glass', () => {
  // The desk's shape, at a height where the line is drawn: its colour is not white.
  const c = draw(880, 852, 'light', 1, DESK, 432);
  const y = lineRows(c, 1)[0]!;
  // Away from the planet, on the left: the line's own colour.
  const [r, g, b] = colour(c, 40, y + 1);
  assert.ok(r! < 200 && g! < 230 && b! < 230, `the line by day is ${JSON.stringify([r, g, b])}`);
});

for (const one of CASES)
  test(`the planet is a true circle, each row its own mirror (no cell missing from one side): ${one.name}`, () => {
    for (const scheme of ['dark', 'light'] as const) {
      const c = draw(one.w, one.h, scheme, one.dpr, one.shape, one.clearOf);
      const horizon = lineRows(c, one.dpr)[0] ?? Math.round(one.h * (one.shape?.horizon ?? 0.84) * one.dpr);
      const cells = planetAbove(c, horizon);
      assert.ok(cells.length > 200 * one.dpr * one.dpr, `${scheme}: only ${cells.length} pixels of planet`);
      // Each row reaches as far to the left of the middle as to its right (one device pixel of slack for the water's own
      // 1 px gaps, which stand on the right of each 5 pt cell): a cell missing from the rim takes a whole cell from one side.
      const mid = Math.round((one.w / 2) * one.dpr);
      const byRow = new Map<number, [number, number]>();
      for (const [x, y] of cells) {
        const was = byRow.get(y) ?? [x, x];
        byRow.set(y, [Math.min(was[0], x), Math.max(was[1], x)]);
      }
      const lopsided = [...byRow].map(([y, [l, r]]) => ({ y, left: mid - l, right: r + 1 - mid })).filter((row) => Math.abs(row.left - row.right) > 1);
      assert.equal(lopsided.length, 0, `${scheme}: ${lopsided.length} of ${byRow.size} rows reach further to one side, first ${JSON.stringify(lopsided.slice(0, 3))}`);
    }
  });

test('nothing stands round the planet above the water: no halo of single cells', () => {
  const c = draw(880, 850, 'dark', 1, QUICK);
  const horizon = lineRows(c, 1)[0] ?? 850 * 0.8;
  let speck = 0;
  for (let y = 0; y < horizon; y++) for (let x = 0; x < c.width; x++) if (alpha(c, x, y) > 0 && alpha(c, x, y) < 128 && Math.abs(x - 440) > 90) speck++;
  assert.equal(speck, 0);
});

test('the same surface draws the same picture every time', () => {
  for (const scheme of ['dark', 'light'] as const) {
    const a = draw(880, 852, scheme, 2, DESK, 432);
    const b = draw(880, 852, scheme, 2, DESK, 432);
    assert.deepEqual(a.pixels, b.pixels);
  }
});
