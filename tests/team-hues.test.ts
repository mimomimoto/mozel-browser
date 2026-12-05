// The team hues of agents' marks (renderer/lib/team-hue.ts): eight, told apart by colour alone, in the order they are
// given out. Measured as a palette validator measures them: OKLab ΔE ×100 between every pair of the first N, under
// normal vision and under protanopia, deuteranopia and tritanopia simulated with Machado, Oliveira & Fernandes (2009) at
// severity 1, and WCAG contrast against the right sidebar's plain glass over a black desktop by night and a light one
// by day. The floors below are the palette's own numbers: a change that brings any first N closer fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HUES, PREFERRED_HUES } from '../src/renderer/lib/team-hue.ts';
import { MARKS } from '../src/renderer/lib/pixel-ball.ts';

const MACHADO = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
} as const;
type Sim = keyof typeof MACHADO;
const s2lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linear = (hex: string): number[] => [1, 3, 5].map((i) => s2lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
function oklab([r, g, b]: number[]): number[] {
  const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const seen = (hex: string, sim: Sim | null): number[] => {
  const c = linear(hex);
  return oklab(sim ? MACHADO[sim].map((row) => Math.max(0, Math.min(1, row[0] * c[0]! + row[1] * c[1]! + row[2] * c[2]!))) : c);
};
const deltaE = (a: string, b: string, sim: Sim | null): number => {
  const x = seen(a, sim);
  const y = seen(b, sim);
  return 100 * Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!);
};
const luminance = (hex: string): number => {
  const [r, g, b] = linear(hex);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** The closest pair of the first n by one look, under normal vision and under the worst of the three simulations. */
function closest(n: number, look: 'night' | 'day'): { normal: number; cvd: number } {
  const set = HUES.slice(0, n).map((hue) => hue[look]);
  let normal = Infinity;
  let cvd = Infinity;
  for (let i = 0; i < n; i += 1)
    for (let j = i + 1; j < n; j += 1) {
      normal = Math.min(normal, deltaE(set[i]!, set[j]!, null));
      for (const sim of ['protan', 'deutan', 'tritan'] as const) cvd = Math.min(cvd, deltaE(set[i]!, set[j]!, sim));
    }
  return { normal, cvd };
}

/** The right sidebar's plain glass at the default Shows through, over macOS's ground for a black desktop by night and a light one by day, read from the chrome page's pixels. */
const GROUND = { night: '#142125', day: '#f9e9d7' } as const;

test('eight hues, one a mark; the first four (which a lead’s own team colour folds onto) are the study’s T4, kept', () => {
  assert.equal(HUES.length, 8);
  assert.equal(MARKS, HUES.length);
  assert.equal(PREFERRED_HUES, 4);
  assert.deepEqual(HUES.slice(0, 4).map((hue) => [hue.name, hue.night, hue.day]), [
    ['Leaf', '#5aac47', '#297d0f'],
    ['Cobalt', '#3d73b6', '#3280dd'],
    ['Iris', '#ac78e3', '#733ea4'],
    ['Rose', '#bf4a7f', '#c65085'],
  ]);
  assert.equal(new Set(HUES.map((hue) => hue.name)).size, 8);
});

test('the tokens carry the same values: --team-0 to --team-7 by night, then by day', () => {
  const css = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
  const found = [...css.matchAll(/--team-(\d): (#[0-9a-f]{6});/g)].map((one) => [Number(one[1]), one[2]] as const);
  assert.deepEqual(found, [...HUES.map((hue, index) => [index, hue.night] as const), ...HUES.map((hue, index) => [index, hue.day] as const)]);
});

test('every first N is as far apart as the palette was measured, by night and by day: the first four pass every floor of the checker (normal 15, colour-blind 8)', () => {
  // [n, normal, colour-blind]: the lowest of both looks, rounded down.
  const floors: Array<[number, number, number]> = [
    [2, 26.5, 10.7],
    [3, 17.1, 8.5],
    [4, 16.2, 8.5],
    [5, 14.7, 7.2],
    [6, 13.2, 7.2],
    [7, 11.1, 6.2],
    [8, 9.9, 5.1],
  ];
  for (const [n, normal, cvd] of floors) {
    const low = { normal: Math.min(closest(n, 'night').normal, closest(n, 'day').normal), cvd: Math.min(closest(n, 'night').cvd, closest(n, 'day').cvd) };
    assert.ok(low.normal >= normal - 0.05, `first ${String(n)}: normal ${low.normal.toFixed(2)} < ${String(normal)}`);
    assert.ok(low.cvd >= cvd - 0.05, `first ${String(n)}: colour-blind ${low.cvd.toFixed(2)} < ${String(cvd)}`);
    if (n <= 4) assert.ok(low.normal >= 15 && low.cvd >= 8, `first ${String(n)} passes every floor`);
  }
  // The order gives the farthest apart first: a prefix is never closer than the longer one after it.
  for (let n = 3; n <= 8; n += 1) for (const look of ['night', 'day'] as const) assert.ok(closest(n - 1, look).normal >= closest(n, look).normal);
});

test('every hue stands at 3 : 1 or more on the glass by night and by day', () => {
  for (const hue of HUES) {
    assert.ok(contrast(hue.night, GROUND.night) >= 3, `${hue.name} by night: ${contrast(hue.night, GROUND.night).toFixed(2)}`);
    assert.ok(contrast(hue.day, GROUND.day) >= 3, `${hue.name} by day: ${contrast(hue.day, GROUND.day).toFixed(2)}`);
  }
});
