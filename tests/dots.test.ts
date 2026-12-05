// The chrome's dot language (renderer/lib/dots.ts): which cells a part draws, in which order they fill, how many are
// lit for a share, and where a run that steps along a row lands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellsThatFit, clampShare, clockDelay, DISC, discFillOrder, litCount, ORBIT, rippleCell, runSteps, squareRing, twinkleOffset } from '../src/renderer/lib/dots.ts';

test('the disc is the twinkle’s planet: 5 × 5 without its corners, filled from its lowest row up', () => {
  assert.equal(DISC.length, 21);
  for (const corner of [0, 4, 20, 24]) assert.ok(!DISC.includes(corner));
  const order = discFillOrder();
  assert.deepEqual([...order].sort((a, b) => a - b), [...DISC]);
  assert.deepEqual(order.slice(0, 3), [21, 22, 23]);
  assert.deepEqual(order.slice(-3), [1, 2, 3]);
  // Never a cell of a higher row before every cell of the row under it.
  const row = (i: number): number => Math.floor(i / 5);
  for (let k = 1; k < order.length; k += 1) assert.ok(row(order[k]!) <= row(order[k - 1]!));
});

test('a share lights the nearest number of cells, one for anything begun, all only when full', () => {
  assert.equal(litCount(0, 21), 0);
  assert.equal(litCount(-1, 21), 0);
  assert.equal(litCount(Number.NaN, 21), 0);
  assert.equal(litCount(0.001, 21), 1);
  assert.equal(litCount(0.09122, 21), 2);
  assert.equal(litCount(0.5, 7), 4);
  assert.equal(litCount(0.12, 7), 1);
  assert.equal(litCount(0.37, 28), 10);
  assert.equal(litCount(0.99, 21), 20);
  assert.equal(litCount(1, 21), 21);
  assert.equal(litCount(3, 7), 7);
  assert.equal(clampShare(2), 1);
});

test('the week’s ring: 28 cells round a square of eight, clockwise from the top middle, each once', () => {
  const ring = squareRing(8);
  assert.equal(ring.length, 28);
  assert.equal(new Set(ring).size, 28);
  assert.deepEqual(ring.slice(0, 5), [4, 5, 6, 7, 15]);
  assert.equal(ring.at(-1), 3);
  for (const cell of ring) {
    const r = Math.floor(cell / 8);
    const c = cell % 8;
    assert.ok(r === 0 || r === 7 || c === 0 || c === 7, `${cell} is on the edge`);
  }
  // Each step goes to a cell beside the last one.
  for (let k = 1; k < ring.length; k += 1) {
    const [a, b] = [ring[k - 1]!, ring[k]!];
    assert.equal(Math.abs(Math.floor(a / 8) - Math.floor(b / 8)) + Math.abs((a % 8) - (b % 8)), 1);
  }
});

test('orbit runs round the ring of eight, clockwise, a neighbour at each step, the middle never lit', () => {
  assert.equal(ORBIT.length, 8);
  assert.ok(!ORBIT.includes(4));
  for (let k = 0; k < 8; k += 1) {
    const [a, b] = [ORBIT[k]!, ORBIT[(k + 1) % 8]!];
    assert.equal(Math.abs(Math.floor(a / 3) - Math.floor(b / 3)) + Math.abs((a % 3) - (b % 3)), 1);
  }
});

test('what waits is a cross of five with four cells of its rim, on its axes, that blink; the rim’s corners empty', () => {
  const kinds = Array.from({ length: 25 }, (_, i) => rippleCell(i));
  assert.deepEqual([7, 11, 12, 13, 17].map(rippleCell), ['core', 'core', 'core', 'core', 'core']);
  assert.equal(kinds.filter((kind) => kind === 'core').length, 5);
  assert.equal(kinds.filter((kind) => kind === 'edge').length, 4);
  assert.deepEqual([0, 4, 20, 24].map(rippleCell), ['none', 'none', 'none', 'none']);
  assert.deepEqual([2, 10, 14, 22].map(rippleCell), ['edge', 'edge', 'edge', 'edge']);
});

test('a loading run steps a whole cell at a time and ends past the track; cells that fit', () => {
  for (const width of [0, 1, 157, 300, 640.5]) {
    const { steps, from, to } = runSteps(width);
    assert.equal(from, -20);
    assert.equal((to - from) / steps, 4, `${width}: each step is one cell`);
    assert.ok(to >= width, `${width}: it ends past the track`);
    assert.ok(to - 4 < width, `${width}: not a step more than it needs`);
    assert.equal(to % 4, 0);
  }
  assert.equal(cellsThatFit(27), 7);
  assert.equal(cellsThatFit(26), 6);
  assert.equal(cellsThatFit(71), 18);
  assert.equal(cellsThatFit(-3), 0);
});

test('a mark made anew goes on where the page’s clock is; the twinkle keeps its offsets', () => {
  assert.equal(clockDelay(1600, 0, 0), '0s');
  assert.equal(clockDelay(1600, 0, 400), '-0.4s');
  assert.equal(clockDelay(1600, 0.7, 2000), '-1.1s');
  assert.equal(clockDelay(960, 0.84, 960), '-0.84s');
  assert.deepEqual([0, 1, 2, 3].map(twinkleOffset), [0, 0.7, 1.4, 0.5]);
});
