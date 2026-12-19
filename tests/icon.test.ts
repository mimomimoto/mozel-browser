// The app's icon (assets/): the pictures the build uses are made from assets/icon.svg by
// `npm run icon` (scripts/icon.mjs). They must be that drawing's pictures, and clear where the
// drawing is clear, never on a white square.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { BRAND, FULL_GRID, O_SEAM, PLANET, PLANET_LOOK, ROUND_GRID, SMALL_GRID, WORD_SEA, WORDMARK, cellColour, isSand, oFill, planetCells, planetCircle, roundBall } from '../src/shared/brand-symbol.ts';

const assets = path.join(import.meta.dirname, '..', 'assets');

interface Png {
  width: number;
  height: number;
  /** 6 = red, green, blue and alpha. */
  colourType: number;
  bitDepth: number;
  text: Record<string, string>;
  /** The first pixel (the upper left corner). */
  corner: number[];
  /** Every pixel, red, green, blue, alpha, row by row (8-bit RGBA only, else empty). */
  pixels: Uint8Array;
}

/** A PNG's header, its text chunks and its pixels (unfiltered, for 8-bit RGBA). */
function readPng(file: string): Png {
  const bytes = readFileSync(file);
  assert.equal(bytes.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', `${file} is a PNG`);
  const text: Record<string, string> = {};
  const data: Buffer[] = [];
  let header: Buffer | null = null;
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.subarray(at + 4, at + 8).toString('latin1');
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body;
    if (type === 'IDAT') data.push(body);
    if (type === 'tEXt') {
      const zero = body.indexOf(0);
      text[body.subarray(0, zero).toString('latin1')] = body.subarray(zero + 1).toString('latin1');
    }
    at += 12 + length;
  }
  assert.ok(header, `${file} has a header`);
  const [width, height, bitDepth, colourType] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8]!, header[9]!];
  const raw = zlib.inflateSync(Buffer.concat(data));
  const pixels = new Uint8Array(bitDepth === 8 && colourType === 6 ? width * height * 4 : 0);
  if (pixels.length) {
    // The five filters of the PNG specification, each row against the row above (already unfiltered).
    const stride = width * 4;
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (stride + 1)]!;
      for (let x = 0; x < stride; x += 1) {
        const v = raw[y * (stride + 1) + 1 + x]!;
        const a = x >= 4 ? pixels[y * stride + x - 4]! : 0;
        const b = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
        const c = x >= 4 && y > 0 ? pixels[(y - 1) * stride + x - 4]! : 0;
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
        pixels[y * stride + x] = (v + predictor) & 0xff;
      }
    }
  }
  // The first row begins with its filter; whatever the filter, the first pixel has no neighbour to be told from.
  return { width, height, bitDepth, colourType, text, corner: [...raw.subarray(1, 5)], pixels };
}

test('the icon’s pictures are pictures of assets/icon.svg, with clear corners', () => {
  const drawing = createHash('sha256').update(readFileSync(path.join(assets, 'icon.svg'), 'utf8')).digest('hex');
  for (const size of [1024, 512]) {
    const png = readPng(path.join(assets, `icon-${size}.png`));
    assert.deepEqual([png.width, png.height, png.bitDepth, png.colourType], [size, size, 8, 6], `icon-${size}.png: its size, with transparency`);
    assert.equal(png.corner[3], 0, `icon-${size}.png: the corner is clear (it was opaque white while Quick Look drew it)`);
    assert.equal(png.text['mozel:svg-sha256'], drawing, `icon-${size}.png was made from another drawing than assets/icon.svg: run \`npm run icon\``);
  }
});

test('the .icns’s smallest entries are pictures of assets/icon-small.svg (the icon’s small version), with clear corners', () => {
  const drawing = createHash('sha256').update(readFileSync(path.join(assets, 'icon-small.svg'), 'utf8')).digest('hex');
  for (const size of [32, 16]) {
    const png = readPng(path.join(assets, `icon-${size}.png`));
    assert.deepEqual([png.width, png.height, png.bitDepth, png.colourType], [size, size, 8, 6], `icon-${size}.png: its size, with transparency`);
    assert.equal(png.corner[3], 0, `icon-${size}.png: the corner is clear`);
    assert.equal(png.text['mozel:svg-sha256'], drawing, `icon-${size}.png was made from another drawing than assets/icon-small.svg: run \`npm run icon\``);
  }
  const build = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'package.mjs'), 'utf8');
  for (const size of [16, 32]) assert.match(build, new RegExp(`assets/icon-\\$\\{size\\}\\.png|assets/icon-${size}\\.png`), `the build takes the ${size} px entry from its own picture`);
});

test('the build takes the icon from those pictures, not from a renderer that fills what is clear', () => {
  const build = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'package.mjs'), 'utf8');
  assert.match(build, /assets\/icon-1024\.png/);
  assert.doesNotMatch(build, /sh\('qlmanage'/);
});

test('every brand file is plain SVG, the app icon’s copies are their hand-drawn masters, and the symbol has no orbit and no grain', () => {
  const root = path.join(import.meta.dirname, '..');
  const files = [
    'assets/brand/icon-small.svg', 'assets/brand/icon.svg', 'assets/brand/lockup-horizontal.svg', 'assets/brand/lockup-stacked.svg',
    'assets/brand/symbol-mono.svg', 'assets/brand/symbol-small.svg', 'assets/brand/symbol.svg', 'assets/brand/wordmark.svg',
    'assets/icon-small.svg', 'assets/icon.svg',
  ];
  for (const file of files) {
    const text = readFileSync(path.join(root, file), 'utf8');
    // No fonts, no pictures, no other file: every url() names something of the file's own.
    assert.doesNotMatch(text, /<text|<image|href=|@import|font-family/, `${file} is plain SVG`);
    for (const ref of text.match(/url\([^)]*\)/g) ?? []) assert.match(ref, /^url\(#[\w-]+\)$/, `${file}: ${ref} is the file's own`);
  }
  // The app icon's two drawings stand in three places each, the same file: the master in o-night/, its copies beside it.
  for (const name of ['icon.svg', 'icon-small.svg']) {
    const master = readFileSync(path.join(assets, 'brand', 'o-night', name), 'utf8');
    for (const copy of [path.join(assets, 'brand', name), path.join(assets, name)]) assert.equal(readFileSync(copy, 'utf8'), master, `${copy} is ${name}'s master`);
  }
  // The symbol is cells and circles only: no orbit's ellipse or arc, no grain's diamond (a path), anywhere the symbol is
  // drawn. (The app icon is the O: its own test is below.)
  for (const name of ['symbol.svg', 'symbol-small.svg', 'symbol-mono.svg']) {
    const text = readFileSync(path.join(assets, 'brand', name), 'utf8');
    assert.doesNotMatch(text, /<path|<ellipse/, `${name}: no orbit, no grain`);
  }
});

/** A grid's cells as text, one row a line: d sand, s sea, a space where no cell is. */
const art = (grid: typeof FULL_GRID): string[] => {
  const all = planetCells(grid);
  return Array.from({ length: grid.across }, (_, j) => Array.from({ length: grid.across }, (_, i) => {
    const c = all.find((one) => one.i === i && one.j === j);
    return c ? (c.sand ? 'd' : 's') : ' ';
  }).join(''));
};

test('the full symbol: a planet of 13 cells across cut by its circle, sand on the lit side, sea on the shaded, the coast an arc', () => {
  const all = planetCells(FULL_GRID);
  const { cx, cy, r } = planetCircle(FULL_GRID);
  assert.deepEqual([cx, cy, Math.round(r * 1000) / 1000], [PLANET.cx, PLANET.cy, PLANET.r]);
  assert.equal(all.length, 145);
  for (const c of all) {
    // Every cell reaches into the circle (the circle cuts the rim's); none lies outside it.
    const dx = Math.max(c.x - cx, 0, cx - (c.x + c.w));
    const dy = Math.max(c.y - cy, 0, cy - (c.y + c.w));
    assert.ok(Math.hypot(dx, dy) < r, `cell ${c.i},${c.j} reaches into the circle`);
    assert.equal(c.sand, isSand(c.u, c.v));
  }
  // The coast runs from the upper right to the lower left as a clean pixel arc: in every row the sand comes first, and the
  // rows' last sand cells step left in runs of 3, 2, 1, 1, 1, 1, 2, 3 (a mirror of itself).
  assert.deepEqual(art(FULL_GRID), [
    '   ddddddd   ',
    '  dddddddds  ',
    ' dddddddddss ',
    'dddddddddssss',
    'dddddddddssss',
    'ddddddddsssss',
    'dddddddssssss',
    'ddddddsssssss',
    'dddddssssssss',
    'dddssssssssss',
    ' sssssssssss ',
    '  sssssssss  ',
    '   sssssss   ',
  ]);
  // Each cell keeps the ball's light, within its colour: the lit side's sand brighter than the sand near the coast.
  const mean = (list: typeof all): number => list.reduce((n, c) => n + c.light, 0) / list.length;
  assert.ok(mean(all.filter((c) => c.sand && c.u + c.v < -0.8)) > mean(all.filter((c) => c.sand && c.u + c.v > -0.2)) + 0.2);
  // The master: one clip and one disc (two circles), a rect per cell in the colour the geometry gives it, warm sand and
  // cool sea, nothing else.
  const symbol = readFileSync(path.join(assets, 'brand', 'symbol.svg'), 'utf8');
  assert.equal(symbol.match(/<circle /g)?.length, 2);
  assert.match(symbol, new RegExp(`<circle cx="50" cy="50" r="38.4" fill="${BRAND.disc}"/>`));
  const fills = [...symbol.matchAll(/<rect [^>]*fill="(#[0-9a-f]{6})"/g)].map((m) => m[1]!);
  assert.deepEqual(fills, all.map((c) => cellColour(c)));
  const rgb = (hex: string): number[] => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
  for (const [k, c] of all.entries()) {
    const [red = 0, , blue = 0] = rgb(fills[k]!);
    assert.ok(c.sand ? red > blue + 30 : blue > red + 30, `cell ${c.i},${c.j} is ${c.sand ? 'sand' : 'sea'}: ${fills[k]}`);
  }
});

test('the small symbol: eight whole cells across on the 16 px icon’s pixel grid, half sand and half sea', () => {
  const all = planetCells(SMALL_GRID);
  assert.equal(all.length, 52);
  assert.deepEqual(art(SMALL_GRID), ['  dddd  ', ' ddddds ', 'ddddddss', 'dddddsss', 'ddddssss', 'dddsssss', ' ssssss ', '  ssss  ']);
  // The icon places the symbol at 224 + 5.76 u on 1024; a pixel of the 16 px picture is 64 of those.
  const at16 = (u: number): number => (224 + 5.76 * u) / 64;
  for (const c of all) {
    for (const edge of [c.x, c.x + c.w, c.y, c.y + c.w]) assert.ok(Math.abs(at16(edge) - Math.round(at16(edge))) < 1e-9, `cell ${c.i},${c.j}: an edge at ${at16(edge)} px of 16`);
  }
  assert.deepEqual([Math.min(...all.map((c) => Math.round(at16(c.x)))), Math.max(...all.map((c) => Math.round(at16(c.x + c.w))))], [4, 12], 'pixels 4 to 11 of 16');
  const small = readFileSync(path.join(assets, 'brand', 'symbol-small.svg'), 'utf8');
  assert.equal(small.match(/<rect /g)?.length, 52);
});

test('the app icon is the O on Night: a cream disc, a seafoam half on the diagonal, a near-black ground, no cells', () => {
  // The wordmark's o as the icon. The masters are drawn by hand (assets/brand/o-night/) and copied beside them.
  const root = path.join(import.meta.dirname, '..');
  for (const [name, disc, sea] of [['icon.svg', 236, 151.04], ['icon-small.svg', 256, 192]] as const) {
    const text = readFileSync(path.join(assets, 'brand', name), 'utf8');
    assert.equal(text, readFileSync(path.join(root, 'assets', 'brand', 'o-night', name), 'utf8'), `${name} is the O's master`);
    // The ground: Night, from the top to the bottom.
    assert.match(text, /<linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f1415"\/><stop offset="1" stop-color="#080b0c"\/><\/linearGradient>/);
    // One figure: the cream disc in the middle and, inside it, the seafoam half. No cell, no orbit, no star.
    assert.deepEqual(text.match(/<circle [^>]*\/>/g), [`<circle cx="512" cy="512" r="${disc}" fill="#ece5d8"/>`], `${name}: one disc`);
    assert.doesNotMatch(text, /<rect|<ellipse|<polygon/, `${name}: no cells, no orbit`);
    const half = text.match(/<path d="(M [^"]+ Z)" fill="#7fc8c8"\/>/);
    assert.ok(half, `${name}: the seafoam half`);
    // From the diagonal's upper right end clockwise round the lower right to its lower left end, on a circle of `sea`
    // about the disc's centre: the half of the o's inside that the wordmark fills with seafoam.
    const [x1, y1, r, , , large, sweep, x2, y2] = numbers(half[1]!);
    assert.deepEqual([r, large, sweep], [sea, 0, 1]);
    for (const [x, y] of [[x1!, y1!], [x2!, y2!]] as const) {
      assert.ok(Math.abs(x + y - 1024) < 0.01, `${name}: (${x}, ${y}) lies on the diagonal from the lower left to the upper right`);
      assert.ok(Math.abs(Math.hypot(x - 512, y - 512) - sea) < 0.05, `${name}: (${x}, ${y}) lies on the half's circle`);
    }
    assert.ok(x1! > 512 && y1! < 512 && x2! < 512 && y2! > 512, `${name}: from the upper right to the lower left`);
  }
  // The pictures: at 16 px the disc is cream with the seafoam in its lower right, on the ground, and the corners clear.
  const png = readPng(path.join(assets, 'icon-16.png'));
  assert.equal(png.pixels[3], 0, 'the corner of icon-16.png is transparent');
  const cream: number[][] = [];
  const seafoam: number[][] = [];
  let ground = 0;
  for (let k = 0; k < 16 * 16; k += 1) {
    const [red, green, blue, alpha] = png.pixels.subarray(k * 4, k * 4 + 4) as unknown as [number, number, number, number];
    if (alpha < 200) continue;
    if (red > 200 && green > 200 && blue > 180) cream.push([k % 16, Math.floor(k / 16)]);
    else if (blue > red + 30 && green > 150) seafoam.push([k % 16, Math.floor(k / 16)]);
    else if (Math.max(red, green, blue) < 40) ground += 1;
  }
  assert.ok(cream.length >= 20 && seafoam.length >= 10 && ground >= 60, `icon-16.png: ${cream.length} cream, ${seafoam.length} seafoam, ${ground} ground`);
  const mean = (list: number[][], at: 0 | 1): number => list.reduce((n, p) => n + p[at]!, 0) / list.length;
  assert.ok(mean(seafoam, 0) > mean(cream, 0) && mean(seafoam, 1) > mean(cream, 1), 'the seafoam lies to the lower right of the cream');
  // The 1024 px master: the ground near the tile's top is Night's, the disc's middle is the seafoam's edge.
  const master = readPng(path.join(assets, 'icon-1024.png'));
  const at = (x: number, y: number): number[] => [...master.pixels.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 4)];
  const top = at(512, 140);
  assert.ok(Math.max(...top.slice(0, 3)) <= 0x18 && top[3] === 255, `the ground under the top edge is near black: ${top.join(', ')}`);
  assert.deepEqual(at(560, 560).slice(0, 3), [0x7f, 0xc8, 0xc8], 'the seafoam half');
  assert.deepEqual(at(440, 440).slice(0, 3), [0xec, 0xe5, 0xd8], 'the cream disc');
});

test('the round ball of a 16 px glyph: seven cells across on whole device pixels, round, lit from the upper left, sand and sea', () => {
  const { cx, cy, r, cells: all } = roundBall(ROUND_GRID);
  assert.deepEqual([cx, cy, r], [15.5, 15.5, 13.5]);
  assert.equal(all.length, 45);
  const rows = new Map<number, number>();
  for (const c of all) rows.set(c.y, (rows.get(c.y) ?? 0) + 1);
  assert.deepEqual([...rows.values()], [5, 7, 7, 7, 7, 7, 5], 'every cell that reaches into the circle');
  for (const c of all) {
    assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y), `cell ${c.x},${c.y} on whole units (device pixels at 2x)`);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + ROUND_GRID.cell <= ROUND_GRID.box && c.y + ROUND_GRID.cell <= ROUND_GRID.box, 'inside the box');
    assert.ok(c.light >= 0 && c.light <= 1);
  }
  // The light falls from the upper left, cell by cell, and only the place decides it (no tone of a cell's own): along
  // the diagonal from the upper left to the lower right it only falls.
  const at = (x: number, y: number): number => all.find((c) => c.x === x && c.y === y)!.light;
  const diagonal = [6, 10, 14, 18, 22].map((p) => at(p, p));
  assert.deepEqual([...diagonal].sort((m, n) => n - m), diagonal);
  assert.ok(diagonal[0]! > 0.85 && diagonal.at(-1)! < 0.2, `${diagonal.join(', ')}`);
  // The coast of the symbol: sand at the upper left, sea at the lower right, the sand first in every row.
  const grid = Array.from({ length: 7 }, (_, j) => Array.from({ length: 7 }, (_, i) => {
    const c = all.find((one) => one.x === 2 + i * 4 && one.y === 2 + j * 4);
    return c ? (c.sand ? 'd' : 's') : ' ';
  }).join(''));
  assert.deepEqual(grid, [' dddds ', 'dddddss', 'dddddss', 'ddddsss', 'dddssss', 'sssssss', ' sssss ']);
  assert.deepEqual(roundBall(ROUND_GRID), roundBall(ROUND_GRID));
});

test('the one-colour symbol: sea cells as whole tiles, sand cells as their outlines, in one ink', () => {
  const mono = readFileSync(path.join(assets, 'brand', 'symbol-mono.svg'), 'utf8');
  const all = planetCells(FULL_GRID);
  const body = mono.replace(/<clipPath[\s\S]*?<\/clipPath>/g, '');
  assert.equal(body.match(/<rect [^>]*fill="currentColor"/g)?.length, all.filter((c) => !c.sand).length, 'the sea’s tiles');
  assert.equal(body.match(/<rect [^>]*fill="none" stroke="currentColor"/g)?.length, all.filter((c) => c.sand).length, 'the sand’s outlines');
  assert.doesNotMatch(body, /(fill|stroke)="(?!currentColor|none)/, 'one ink outside the clip');
  assert.doesNotMatch(mono, /<circle [^>]*fill="#/, 'no disc (it would fill the gaps)');
});

/** WCAG's contrast of two opaque colours. */
const contrast = (a: string, b: string): number => {
  const lum = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map((k) => {
      const c = parseInt(hex.slice(k, k + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** A path's numbers, in order. */
const numbers = (d: string): number[] => (d.match(/-?[\d.]+/g) ?? []).map(Number);

test('the wordmark: the letters in one ink, the o a ring half ink and half sea, no ring arc and no planet', () => {
  const text = readFileSync(path.join(assets, 'brand', 'wordmark.svg'), 'utf8');
  // No ring through the o (no arc of rx 72, ry 15), no ellipse, and no planet: no cells, no clip.
  assert.doesNotMatch(text, /<ellipse|A 72 15|<rect|<clipPath|clip-path/);
  // In drawing order: the letters, the ink half, the sea half, the ring over both.
  const { cx, cy, r, stroke } = WORDMARK.o;
  assert.deepEqual([cx, cy, r, stroke], [214, 70, 41, 18]);
  const shapes = [...text.matchAll(/<(path|circle) ([^>]*)\/>/g)].map((m) => `<${m[1]} ${m[2]}/>`);
  assert.deepEqual(shapes, [
    `<path d="${WORDMARK.letters}" fill="none" stroke="currentColor" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<path d="${oFill('ink')}" fill="currentColor"/>`,
    `<path class="mozel-sea" d="${oFill('sea')}" fill="${WORD_SEA.night}"/>`,
    '<circle cx="214" cy="70" r="41" fill="none" stroke="currentColor" stroke-width="18"/>',
  ]);
  // The letters' path holds no o (no arc of 41 at the o's place): the o is the ring.
  assert.doesNotMatch(WORDMARK.letters, /a 41 41|M 173 70/);
  // The sea half: from the diagonal's upper right end, clockwise (through the lower right), to its lower left end, on the
  // ring's middle radius (its edge under the stroke, not beside it, where a dark line would show).
  const k = r / Math.SQRT2;
  const [sx1, sy1, sr, , , large, sweep, sx2, sy2] = numbers(oFill('sea'));
  assert.deepEqual([sr, large, sweep], [41, 0, 1]);
  assert.ok(Math.abs(sx1! - (cx + k)) < 0.001 && Math.abs(sy1! - (cy - k)) < 0.001, 'the upper right end of the diagonal');
  assert.ok(Math.abs(sx2! - (cx - k)) < 0.001 && Math.abs(sy2! - (cy + k)) < 0.001, 'the lower left end of the diagonal');
  // The ink half: the upper left, on the same radius, its chord O_SEAM past the diagonal toward the sea (under the sea's edge).
  const [ix1, iy1, ir, , , ilarge, isweep, ix2, iy2] = numbers(oFill('ink'));
  assert.deepEqual([ir, ilarge, isweep], [41, 1, 1]);
  for (const [x, y] of [[ix1!, iy1!], [ix2!, iy2!]] as const) assert.ok(Math.abs(Math.hypot(x - cx, y - cy) - r) < 0.002, 'the chord ends on the ring’s middle');
  const past = ((ix1! + ix2!) / 2 - cx + ((iy1! + iy2!) / 2 - cy)) / Math.SQRT2;
  assert.ok(O_SEAM >= 4 && Math.abs(past - O_SEAM) < 0.002, `the ink reaches ${past} past the diagonal, toward the sea`);
  assert.ok(ix1! < ix2! && iy1! > iy2!, 'from the lower left round the upper left to the upper right');
  // The sea per look: the brand's seafoam by night, a deeper one by day (the style, when the viewer's look is light).
  assert.equal(WORD_SEA.night, BRAND.sea);
  assert.match(text, new RegExp(`<style>@media \\(prefers-color-scheme: light\\) \\{ \\.mozel-sea \\{ fill: ${WORD_SEA.day}; \\} \\}</style>`));
  // 3 : 1 or more against the ground each look draws it on (night the stage #001b25 and the lockup's graphite; day paper
  // white) and, by day, against the ink half beside it (the strong ink #091f27 in About, the empty tab's quiet #d9d4cb);
  // by night the ink is the cream of the letters, and the halves read apart by hue.
  for (const [sea, ground] of [[WORD_SEA.night, '#001b25'], [WORD_SEA.night, BRAND.ground], [WORD_SEA.day, '#ffffff'], [WORD_SEA.day, '#091f27'], [WORD_SEA.day, '#d9d4cb']] as const) {
    assert.ok(contrast(sea, ground) >= 3, `${sea} on ${ground}: ${contrast(sea, ground).toFixed(2)}`);
  }
  // The app's stylesheet: the wordmark's sea per look, the planet's looks for the symbol only.
  const css = readFileSync(path.join(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'app.css'), 'utf8');
  assert.ok(css.includes(`.wordmark { --wordmark-sea: ${WORD_SEA.night}; }`));
  assert.ok(css.includes(`.wordmark .wordmark-sea { fill: var(--wordmark-sea); }`));
  assert.match(css, new RegExp(`@media \\(prefers-color-scheme: light\\) \\{\\s*\\.wordmark \\{ --wordmark-sea: ${WORD_SEA.day}; \\}`));
  assert.ok(css.includes(`.brand-symbol { --planet-sand: ${PLANET_LOOK.night.sand}; --planet-sea: ${PLANET_LOOK.night.sea}; }`));
  assert.ok(css.includes(`.brand-symbol { --planet-sand: ${PLANET_LOOK.day.sand}; --planet-sea: ${PLANET_LOOK.day.sea}; }`));
  assert.doesNotMatch(css, /:is\([^)]*\.wordmark[^)]*\) \{ --planet/, 'no planet in the word');
});

test('the lockups: the planet beside the wordmark, centred on its o, and over it', () => {
  // The word has no planet, so the symbol stands beside it (horizontal) and over it (stacked).
  const s = 328 / WORDMARK.box.width;
  for (const name of ['lockup-horizontal.svg', 'lockup-stacked.svg']) {
    const lockup = readFileSync(path.join(assets, 'brand', name), 'utf8');
    const [symbolPart, wordPart] = lockup.split(/(?=<svg x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" viewBox="0 -32)/) as [string, string];
    assert.ok(wordPart, `${name}: a wordmark`);
    // The planet once: the ground and the symbol's 145 cells, its clip and its disc; in the word no cell and no clip.
    assert.equal(symbolPart.match(/<rect /g)?.length, 1 + 145, `${name}: the ground and the planet’s cells`);
    assert.equal(wordPart.match(/<rect |<clipPath/g), null, `${name}: no planet in the word`);
    assert.equal(wordPart.match(/<path /g)?.length, 3, `${name}: the letters and the o's two halves`);
    assert.match(wordPart, new RegExp(`<path d="${oFill('sea')}" fill="${WORD_SEA.night}"/><circle cx="214" cy="70" r="41" fill="none" stroke="${BRAND.ink}" stroke-width="18"/>`));
  }
  // The horizontal one: the planet a quarter larger than the x-height (100 units), its middle on the o's.
  const horizontal = readFileSync(path.join(assets, 'brand', 'lockup-horizontal.svg'), 'utf8');
  const [x, y, side] = numbers(horizontal.match(/<svg x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="[\d.]+" viewBox="0 0 100 100"/)!.slice(1).join(' '));
  const planet = (side! * 2 * PLANET.r) / 100;
  assert.ok(Math.abs(planet - 1.25 * 100 * s) < 0.01, `the planet ${planet} across`);
  const oy = 20 + (110 - WORDMARK.box.height * s) / 2 + (WORDMARK.o.cy - WORDMARK.box.y) * s;
  assert.ok(Math.abs(y! + side! / 2 - oy) < 0.01, `the planet's middle ${y! + side! / 2}, the o's ${oy}`);
  const left = x! + side! / 2 - planet / 2;
  const wordX = numbers(horizontal.match(/<svg x="([\d.]+)" y="20" width="328"/)![1]!)[0]!;
  const right = wordX + 486 * s;
  assert.ok(Math.abs(left - (480 - right)) < 0.01, `the group centred: ${left} and ${480 - right}`);
});
