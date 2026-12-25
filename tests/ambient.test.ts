// The marks that move for as long as something goes on are pictures, never endless CSS animations: an animation costs a
// frame at every refresh of the display, also while nothing about it changes. scripts/ambient.mjs draws them into
// src/renderer/styles/ambient.css; here the stylesheet is read back and compared with what the script draws.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { AMBIENT, AMBIENT_FILE, png, twinkleLevel } from '../scripts/ambient.mjs';
import { pngChunks } from '../src/shared/apng.ts';

const STYLES = path.resolve(import.meta.dirname, '../src/renderer/styles');

/** A picture's size, its frames' alphas (0 to 255) and how long each stays. */
function read(bytes: Uint8Array): { width: number; height: number; delayMs: number; plays: number; frames: number[][] } {
  const chunks = pngChunks(bytes);
  assert.ok(chunks, 'it is a PNG');
  const u32 = (data: Uint8Array, at: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(at);
  const u16 = (data: Uint8Array, at: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(at);
  const width = u32(chunks[0]!.data, 0);
  const height = u32(chunks[0]!.data, 4);
  let delayMs = 0;
  let plays = -1;
  const frames: number[][] = [];
  for (const { type, data } of chunks) {
    if (type === 'acTL') plays = u32(data, 4);
    if (type === 'fcTL') delayMs = (u16(data, 20) * 1000) / u16(data, 22);
    if (type !== 'IDAT' && type !== 'fdAT') continue;
    const raw = inflateSync(type === 'IDAT' ? data : data.subarray(4));
    // Grey and alpha by rows, each row after its filter byte (none is used).
    frames.push(Array.from({ length: width * height }, (_, i) => raw[Math.floor(i / width) * (width * 2 + 1) + 1 + (i % width) * 2 + 1]!));
  }
  return { width, height, delayMs, plays, frames };
}

const alphas = (frame: readonly number[]): number[] => frame.map((alpha) => Math.round(alpha * 255));

/** The pictures of the stylesheet by their variable's name: the moving ones, then those of reduced motion. */
function kept(): { moving: Map<string, Uint8Array>; still: Map<string, Uint8Array> } {
  const css = readFileSync(AMBIENT_FILE, 'utf8');
  const [moving, still] = css.split('@media (prefers-reduced-motion: reduce)');
  const of = (text: string): Map<string, Uint8Array> => new Map([...text.matchAll(/--ambient-([a-z-]+): url\("data:image\/png;base64,([^"]+)"\)/g)].map((one) => [one[1]!, new Uint8Array(Buffer.from(one[2]!, 'base64'))]));
  return { moving: of(moving!), still: of(still!) };
}

test('the stylesheet holds what the script draws, frame by frame, and a still picture of each for reduced motion', () => {
  const { moving, still } = kept();
  assert.deepEqual([...moving.keys()].sort(), [...Object.keys(AMBIENT), 'twinkle-still'].sort());
  assert.deepEqual([...still.keys()].sort(), Object.keys(AMBIENT).sort());
  for (const [name, one] of Object.entries(AMBIENT)) {
    const picture = read(moving.get(name)!);
    assert.deepEqual([picture.width, picture.height, picture.delayMs, picture.plays], [one.width, one.height, one.delayMs, 0], name);
    assert.deepEqual(picture.frames, one.frames.map(alphas), name);
    assert.ok(one.delayMs >= 80, `${name} is drawn at most twelve times a second`);
    const rest = read(still.get(name)!);
    assert.deepEqual([rest.plays, rest.frames], [-1, [alphas(one.still)]], `${name}, still`);
  }
  assert.deepEqual(read(moving.get('twinkle-still')!).frames, [alphas(AMBIENT['twinkle']!.still)]);
});

test('the planet twinkles: 21 grains, each full, half, faint and half for 0.4 s, not all at once, whole at rest', () => {
  const picture = AMBIENT['twinkle']!;
  const grain = (frame: readonly number[], cell: number): number => frame[Math.floor(cell / 5) * 3 * picture.width + (cell % 5) * 3]!;
  for (const cell of [1, 7, 12, 23]) {
    const levels = picture.frames.map((frame) => grain(frame, cell));
    assert.deepEqual([...new Set(levels)].sort(), [0.22, 0.61, 1]);
    assert.deepEqual([1, 0.61, 0.22].map((level) => levels.filter((one) => one === level).length), [4, 8, 4]);
    assert.equal(levels[3], twinkleLevel(cell, 3));
  }
  for (const frame of picture.frames) assert.ok(new Set([1, 2, 3, 5, 6, 7].map((cell) => grain(frame, cell))).size > 1, 'the grains are out of step');
  for (const corner of [0, 4, 20, 24]) assert.ok(picture.frames.every((frame) => grain(frame, corner) === 0));
  assert.equal(picture.still.filter((alpha) => alpha === 1).length, 21 * 4);
});

test('what waits is a cross of five cells whose four rim cells blink', () => {
  const lit = AMBIENT['ripple']!.frames.map((frame) => frame.filter((alpha) => alpha === 1).length / 4);
  assert.deepEqual(lit, [9, 5]);
});

test('one frame makes a still picture', () => {
  assert.deepEqual(read(new Uint8Array(png(2, 1, [[1, 0.5]]))), { width: 2, height: 1, delayMs: 0, plays: -1, frames: [[255, 128]] });
});

test('no endless CSS animation but where nothing else will do', () => {
  // A page that loads (fitted to its bar's width, gone with the load), a bot that writes, a commit under way, the light on
  // a running turn of an open score, the caret of an agent's cursor: each short, or only while its own part is open.
  const allowed = ['agent-layer.css: ag-blink', 'app.css: load-run', 'commit-threads.css: cvt-orbit', 'orca-bots.css: obt-breathe', 'score.css: score-sweep'];
  const found = readdirSync(STYLES)
    .filter((name) => name.endsWith('.css'))
    .flatMap((name) => [...readFileSync(path.join(STYLES, name), 'utf8').matchAll(/animation:\s*([\w-]+)[^;}]*\binfinite\b/g)].map((one) => `${name}: ${one[1]!}`));
  assert.deepEqual([...new Set(found)].sort(), allowed);
});
