// Writes the brand's SVG masters (assets/brand/, and assets/icon.svg and icon-small.svg, the same files) from the one
// geometry in src/shared/brand-symbol.ts, which the app's own drawing (`mark()`, src/renderer/lib/brand.ts) uses too.
// Run with `npm run brand` after changing a number there, then `npm run icon` for the pictures, and commit them all.
// tests/icon.test.ts fails when a master on disk is not what this writes.
import fs from 'node:fs';
import path from 'node:path';
import { BRAND, PLANET, WORD_SEA, WORDMARK, fmt, svgText, symbolShapes, wordmarkShapes } from '../src/shared/brand-symbol.ts';

const root = path.join(import.meta.dirname, '..');

const SYMBOL = {
  full: 'Mozel symbol, full colour, for 48 px and up: a planet of square cells (a mosaic of 145, 13 across, cut by its circle, over a dark disc) whose lit side, the upper left, is sand and whose shaded side, the lower right, is sea (seafoam), the coast between them a stepped arc; every cell keeps the ball’s light. Drawn for a dark ground; on paper use the tile (icon.svg) or symbol-mono.svg.',
  small: 'Mozel symbol for 16 and 32 px: the planet as eight whole cells across (52, rows 4, 6, 8, 8, 8, 8, 6, 4, on the app icon’s pixel grid at 16 and 32 px), sand and sea with the same coast and light.',
  mono: 'Mozel symbol in one colour (currentColor): the planet’s cells cut by its circle, the sea cells whole tiles and the sand cells their outlines (the lit side is less ink).',
};

const symbolFile = (kind) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <!-- ${SYMBOL[kind]} -->
  ${svgText(symbolShapes(kind))}
</svg>
`;

// The wordmark's o is W1's ring with its inside in two halves: the ink half in the letters' ink, the sea half in the
// night's seafoam as its fill and, when the viewer's look is light, the day's from the style.
const WORD_STYLE = `<style>@media (prefers-color-scheme: light) { .mozel-sea { fill: ${WORD_SEA.day}; } }</style>`;
/** The wordmark in one ink, its sea half in the night's seafoam (the lockups' graphite ground). */
const words = (ink) => svgText(wordmarkShapes(ink, WORD_SEA.night));
const box = `${WORDMARK.box.x} ${WORDMARK.box.y} ${WORDMARK.box.width} ${WORDMARK.box.height}`;

// The horizontal lockup: the word at 328 / 488 of its units in a band 110 high from 20; the planet a quarter larger
// than the x-height and centred on the o (centred on the whole word's box, it would float above the letters); the
// group, the planet's left edge to the l's right edge (2 to 486), centred across the 480.
const H = (() => {
  const s = 328 / WORDMARK.box.width;
  const top = 20 + (110 - WORDMARK.box.height * s) / 2;
  const oy = top + (WORDMARK.o.cy - WORDMARK.box.y) * s;
  const planet = 1.25 * 100 * s;
  const gap = 0.45 * planet;
  const left = (480 - (planet + gap + (486 - 2) * s)) / 2;
  const side = planet / ((2 * PLANET.r) / 100);
  return { symbol: { x: fmt(left + planet / 2 - side / 2), y: fmt(oy - side / 2), side: fmt(side) }, word: fmt(left + planet + gap - 2 * s) };
})();

const files = {
  'symbol.svg': symbolFile('full'),
  'symbol-small.svg': symbolFile('small'),
  'symbol-mono.svg': symbolFile('mono'),
  // The app icon is drawn by hand: the O on Night, the wordmark's o as a cream disc with a seafoam half on the diagonal,
  // on a near-black ground. Its masters stand in assets/brand/o-night/ and are copied as they are.
  'icon.svg': fs.readFileSync(path.join(root, 'assets/brand/o-night/icon.svg'), 'utf8'),
  'icon-small.svg': fs.readFileSync(path.join(root, 'assets/brand/o-night/icon-small.svg'), 'utf8'),
  'wordmark.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${WORDMARK.box.width}" height="${WORDMARK.box.height}">
  <!-- Mozel wordmark (W1): "mozel" in one stroke of 18 on an x-height of 100, round caps, tracking 8, in currentColor. The o is the ring (r 41, 18 wide) with its inside in two halves split on the diagonal from the lower left to the upper right: the upper left in currentColor, the lower right in seafoam (${WORD_SEA.night}; ${WORD_SEA.day} when the viewer's look is light). Both halves reach to the ring's middle, under it, and the ink half a little past the diagonal, under the sea, so that no line of the ground shows where they meet. -->
  ${WORD_STYLE}
  ${svgText(wordmarkShapes('currentColor', WORD_SEA.night, { seaClass: 'mozel-sea' }))}
</svg>
`,
  'lockup-horizontal.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 150" width="480" height="150">
  <!-- Mozel lockup, horizontal: the symbol (the planet of sand and sea), a quarter larger than the x-height and centred on the o, then the wordmark, on the graphite ground. -->
  <rect width="480" height="150" rx="20" fill="${BRAND.ground}"/>
  <svg x="${H.symbol.x}" y="${H.symbol.y}" width="${H.symbol.side}" height="${H.symbol.side}" viewBox="0 0 100 100" overflow="visible">${svgText(symbolShapes('full'))}</svg>
  <svg x="${H.word}" y="20" width="328" height="110" viewBox="${box}" preserveAspectRatio="xMinYMid meet">${words(BRAND.ink)}</svg>
</svg>
`,
  'lockup-stacked.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 276" width="360" height="276">
  <!-- Mozel lockup, stacked: the symbol (the planet of sand and sea) over the wordmark, on the graphite ground. -->
  <rect width="360" height="276" rx="20" fill="${BRAND.ground}"/>
  <svg x="120" y="20" width="120" height="120" viewBox="0 0 100 100" overflow="visible">${svgText(symbolShapes('full'))}</svg>
  <svg x="50" y="160" width="260" height="90" viewBox="${box}" preserveAspectRatio="xMidYMid meet">${words(BRAND.ink)}</svg>
</svg>
`,
};

/** What this script writes, by path from the repo's root (the test compares the files on disk with it). */
export function masters() {
  const out = {};
  for (const [name, text] of Object.entries(files)) out[`assets/brand/${name}`] = text;
  out['assets/icon.svg'] = files['icon.svg'];
  out['assets/icon-small.svg'] = files['icon-small.svg'];
  return out;
}

if (import.meta.main) {
  for (const [file, text] of Object.entries(masters())) {
    const at = path.join(root, file);
    const before = fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null;
    if (before === text) continue;
    fs.writeFileSync(at, text);
    console.log(`[brand] ${file} (${Buffer.byteLength(text)} bytes)`);
  }
}
