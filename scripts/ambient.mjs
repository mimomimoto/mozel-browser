// The chrome's small marks that move for as long as something goes on (an agent at work, a sound, a tab that loads), as
// animated pictures used as masks. A CSS animation costs a frame at every refresh of the display while it runs, also
// one that steps twice a second: six agents at work took a quarter of a core that way. A picture is drawn again only
// when its next frame is due, off the page's main thread.
//
//   node scripts/ambient.mjs      writes src/renderer/styles/ambient.css (tests/ambient.test.ts reads it back)
//
// A mark takes its colour from the element's background; the picture holds only how much of it shows. Sizes are in CSS
// pixels, one picture pixel each where the mark is made of square cells (`image-rendering: pixelated` keeps them whole
// on any display).

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

/** The 5 × 5 planet without its corners. */
const DISC = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23];
const RING = [0, 1, 2, 3, 5, 6, 7, 8];

/** One frame: `width` × `height` alphas from 0 to 1, by rows. */
const frame = (width, height, alphaAt) => Array.from({ length: width * height }, (_, i) => Math.min(1, Math.max(0, alphaAt(i % width, Math.floor(i / width)))));

/** Square cells of 2 px with 1 px gaps, `across` in a row; `levelOf(cell)` is null for a place without a cell. */
const cells = (across, levelOf) =>
  frame(across * 3 - 1, across * 3 - 1, (x, y) => {
    if (x % 3 === 2 || y % 3 === 2) return 0;
    return levelOf(Math.floor(y / 3) * across + Math.floor(x / 3)) ?? 0;
  });

/** A cell's level at tenth `f` of its 1.6 s blink: full, half way, faint, half way; each cell begins at its own tenth. */
export const twinkleLevel = (cell, f) => [1, 0.61, 0.22, 0.61][Math.floor((((cell * 7) % 16) + f) % 16 / 4)];

const twinkle = (across, shown) => ({
  width: across * 3 - 1,
  height: across * 3 - 1,
  delayMs: 100,
  frames: Array.from({ length: 16 }, (_, f) => cells(across, (cell) => (shown.includes(cell) ? twinkleLevel(cell, f) : null))),
  still: cells(across, (cell) => (shown.includes(cell) ? 1 : null)),
});

/** A cross of five cells whose four rim cells blink: something waits. */
const CORE = [7, 11, 12, 13, 17];
const RIM = [2, 10, 14, 22];
const ripple = {
  width: 14,
  height: 14,
  delayMs: 800,
  frames: [cells(5, (cell) => (CORE.includes(cell) || RIM.includes(cell) ? 1 : null)), cells(5, (cell) => (CORE.includes(cell) ? 1 : null))],
  still: cells(5, (cell) => (CORE.includes(cell) ? 1 : RIM.includes(cell) ? 0.55 : null)),
};

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
/** One pixel stretched over the element, which fades to a third and back in 1.6 s. */
const breathe = {
  width: 1,
  height: 1,
  delayMs: 80,
  frames: Array.from({ length: 20 }, (_, f) => [1 - 0.7 * easeInOut(f < 10 ? f / 10 : 2 - f / 10)]),
  still: [1],
};
/** A text cursor's blink. */
const blink = { width: 1, height: 1, delayMs: 550, frames: [[1], [0]], still: [1] };

/** A thin ring that grows and fades (what waits for the user), drawn at twice its 20 px. */
const RINGS = 16;
const ringAt = (t) => {
  const eased = 1 - (1 - t) ** 3;
  const radius = 7 * (0.6 + 0.8 * eased) * 2;
  return frame(40, 40, (x, y) => {
    const off = Math.abs(Math.hypot(x + 0.5 - 20, y + 0.5 - 20) - (radius - 1));
    return Math.max(0, Math.min(1, 1.5 - off)) * 0.9 * (1 - eased);
  });
};
const ring = {
  width: 40,
  height: 40,
  delayMs: 100,
  frames: Array.from({ length: RINGS }, (_, f) => ringAt(f / RINGS)),
  still: frame(40, 40, (x, y) => Math.max(0, Math.min(1, 1.5 - Math.abs(Math.hypot(x + 0.5 - 20, y + 0.5 - 20) - 13))) * 0.6),
};

/** Four bars that rise and fall in steps, each at its own fifth of a second (what plays). */
const HEIGHTS = [0.25, 0.4375, 0.625, 0.8125, 0.8125, 0.625, 0.4375, 0.25];
const bars = (heightOf) => frame(18, 14, (x, y) => (x % 5 < 3 && y >= 14 - Math.round(14 * heightOf(Math.floor(x / 5))) ? 1 : 0));
const playing = {
  width: 18,
  height: 14,
  delayMs: 200,
  frames: Array.from({ length: 8 }, (_, f) => bars((bar) => HEIGHTS[(f + [0, 2, 3, 1][bar]) % 8])),
  still: bars(() => 0.6),
};

/** One lit grain that steps along four (a tab that loads). */
const loading = {
  width: 14,
  height: 2,
  delayMs: 300,
  frames: Array.from({ length: 4 }, (_, f) => frame(14, 2, (x) => (Math.floor(x / 4) === f && x % 4 < 2 ? 1 : 0))),
  still: frame(14, 2, (x) => (Math.floor(x / 4) === 1 && x % 4 < 2 ? 1 : 0)),
};

/** The pictures by name: `--ambient-<name>` in the stylesheet, a still one under reduced motion. */
export const AMBIENT = {
  twinkle: twinkle(5, DISC),
  'twinkle-small': twinkle(3, RING),
  ripple,
  breathe,
  blink,
  ring,
  playing,
  loading,
};

// ----- the pictures as animated PNGs (grey and alpha, 8 bit) -----

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const u32 = (...values) => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => out.writeUInt32BE(value, i * 4));
  return out;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
};
const pixels = (width, height, alphas) => deflateSync(Buffer.from(Array.from({ length: height }, (_, y) => [0, ...alphas.slice(y * width, (y + 1) * width).flatMap((alpha) => [0, Math.round(alpha * 255)])]).flat()), { level: 9 });

/** An animated PNG of the frames, looping for ever; one frame makes a still PNG. */
export function png(width, height, frames, delayMs = 0) {
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.concat([u32(width, height), Buffer.from([8, 4, 0, 0, 0])]))];
  if (frames.length > 1) parts.push(chunk('acTL', u32(frames.length, 0)));
  let sequence = 0;
  frames.forEach((alphas, index) => {
    if (frames.length > 1) {
      const timing = Buffer.alloc(6);
      timing.writeUInt16BE(delayMs, 0);
      timing.writeUInt16BE(1000, 2);
      parts.push(chunk('fcTL', Buffer.concat([u32(sequence++, width, height, 0, 0), timing])));
    }
    const data = pixels(width, height, alphas);
    parts.push(index === 0 ? chunk('IDAT', data) : chunk('fdAT', Buffer.concat([u32(sequence++), data])));
  });
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

const url = (bytes) => `url("data:image/png;base64,${bytes.toString('base64')}")`;

export function ambientCss() {
  const lines = (pictureOf) => Object.entries(AMBIENT).map(([name, one]) => `  --ambient-${name}: ${url(pictureOf(one))};`);
  const planet = AMBIENT.twinkle;
  return `/* Written by scripts/ambient.mjs: do not edit by hand. The marks that move while something goes on, as animated
pictures used as masks over an element's own background (lib/twinkle.ts, lib/dots.ts, app.css); still pictures under
reduced motion. */
:root {
${lines((one) => png(one.width, one.height, one.frames, one.delayMs)).join('\n')}
  --ambient-twinkle-still: ${url(png(planet.width, planet.height, [planet.still]))};
}
@media (prefers-reduced-motion: reduce) {
  :root {
${lines((one) => png(one.width, one.height, [one.still])).map((line) => `  ${line}`).join('\n')}
  }
}
`;
}

/** Where the stylesheet is kept. */
export const AMBIENT_FILE = path.join(import.meta.dirname, '..', 'src/renderer/styles/ambient.css');

if (import.meta.main) {
  const css = ambientCss();
  let before = '';
  try {
    before = readFileSync(AMBIENT_FILE, 'utf8');
  } catch {
    /* the first time */
  }
  if (before !== css) writeFileSync(AMBIENT_FILE, css);
  console.log(`[ambient] ${Object.keys(AMBIENT).length} pictures, ${Math.round(css.length / 1024)} KB${before === css ? ', unchanged' : ''}`);
}
