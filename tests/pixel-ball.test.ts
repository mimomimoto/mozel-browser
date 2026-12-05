// An agent's ball of pixels (renderer/lib/pixel-ball.ts) and the marks leads wear
// (renderer/lib/team-hue.ts): the brand's round ball (a circle first, pixels second), on device pixels, always whole; eight
// marks, one hue each (told apart by colour alone), given out own hue first and then in the palette's order, a mark
// worn by one lead at a time, and a ninth lead at work wears the ink. The palette's distances: tests/team-hues.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellAlpha, gridCells, gridFor, hueOfTone, maskOf, MARKS, phaseDelay, PERIOD_MS, seedOf } from '../src/renderer/lib/pixel-ball.ts';
import { allocate, HELD_MS, type Held } from '../src/renderer/lib/team-hue.ts';
import { RECENT_MS, turnBarClass } from '../src/shared/score.ts';

test('the ball is the brand’s round ball: 45 cells in rows of 5, 7, 7, 7, 7, 7, 5, the same on all four sides, lit from the upper left', () => {
  const cells = gridCells();
  assert.equal(cells.length, 45);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((row) => cells.filter((cell) => cell.row === row).length), [5, 7, 7, 7, 7, 7, 5]);
  // Symmetric across both middles (a circle, not the stepped cross of rows 2, 4, 6, 6, 4, 2).
  const key = new Set(cells.map((cell) => `${cell.col},${cell.row}`));
  for (const cell of cells) {
    assert.ok(key.has(`${6 - cell.col},${cell.row}`));
    assert.ok(key.has(`${cell.col},${6 - cell.row}`));
  }
  const at = (col: number, row: number) => cells.find((cell) => cell.col === col && cell.row === row)!.light;
  assert.ok(at(1, 1) > at(5, 5));
});

test('every ball is whole: its mask holds all 45 cells, by night and by day, at 2x and at 1x (no hollow, no checker)', () => {
  for (const day of [false, true])
    for (const closed of [false, true]) assert.equal((decodeURIComponent(maskOf(day, closed)).match(/<rect /g) ?? []).length, 45, `day ${String(day)}, 1x ${String(closed)}`);
});

test('the box keeps cells on device pixels where most balls are drawn: 16 px from 14 to 20, 12 at 13 and under, its own size above', () => {
  assert.deepEqual([10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 30].map((size) => gridFor(size).box), [12, 12, 12, 12, 16, 16, 16, 16, 16, 24, 30]);
});

test('a cell is never fainter than 0.42 by night or 0.55 by day; the mask is cut by the brand’s circle', () => {
  assert.equal(cellAlpha(0, false), 0.42);
  assert.equal(cellAlpha(1, false), 1);
  assert.equal(cellAlpha(1, true), 0.55);
  assert.equal(cellAlpha(0, true), 1);
  const mask = decodeURIComponent(maskOf(false));
  assert.match(mask, /viewBox='0 0 32 32'><clipPath id='c'><circle cx='15\.5' cy='15\.5' r='13\.5'\/><\/clipPath>/);
});

test('eight marks, a mark is its hue', () => {
  assert.equal(MARKS, 8);
  assert.deepEqual([0, 3, 4, 7].map(hueOfTone), [0, 3, 4, 7]);
});

test('one clock: a key keeps its phase whenever it is drawn; keys a letter apart are out of step', () => {
  const seed = seedOf('task-1');
  assert.ok(seed >= 0 && seed < PERIOD_MS);
  // A host's conversations are named in turn (orca-f0, orca-f1, …): their sweeps must not travel together.
  const seeds = ['orca-f0', 'orca-f1', 'orca-f2', 'orca-f3', 'orca-f4'].map(seedOf).sort((a, b) => a - b);
  assert.ok(seeds.at(-1)! - seeds[0]! > PERIOD_MS / 3, `seeds ${seeds.join(', ')}`);
  // Drawn 1 s later, the delay is 1 s further on (the same place in the period).
  const a = -parseFloat(phaseDelay('task-1', 1_000_000));
  const b = -parseFloat(phaseDelay('task-1', 1_001_000));
  assert.equal((b - a + PERIOD_MS) % PERIOD_MS, 1000);
});

const lead = (id: string, preferred: number, project = '/p') => ({ id, preferred, project });

test('each lead asks for its own hue first, then the first free hue in the palette’s order (the farthest apart first)', () => {
  const held = allocate(new Map(), [lead('a', 0), lead('b', 0), lead('c', 3), lead('d', 3)], 0);
  // a takes its hue (0); b wanted 0 and takes the first free one (1); c takes 3; d wanted 3 and takes 2.
  assert.deepEqual([...held].map(([id, one]) => [id, one.tone]), [['a', 0], ['b', 1], ['c', 3], ['d', 2]]);
  // Another project's lead that wants hue 0 takes the fifth hue: a hue is worn once, whatever the project.
  const more = allocate(held, [lead('a', 0), lead('b', 0), lead('c', 3), lead('d', 3), lead('e', 0, '/q')], 0);
  assert.equal(more.get('e')!.tone, 4);
});

test('with 5 to 10 leads at work: the hues in use are always the first N of the palette, each worn once; past eight the ink', () => {
  for (let count = 5; count <= 10; count += 1) {
    const working = Array.from({ length: count }, (_, index) => lead(`l${index}`, (index * 3) % 4, `/p${index % 3}`));
    const held = allocate(new Map(), working, 0);
    const tones = [...held.values()].map((one) => one.tone).sort((a, b) => a - b);
    assert.deepEqual(tones, Array.from({ length: Math.min(count, 8) }, (_, index) => index), `${String(count)} at work`);
    // Who goes without: the leads that asked last (they wear the ink).
    assert.deepEqual(working.filter((one) => !held.has(one.id)).map((one) => one.id), working.slice(8).map((one) => one.id));
  }
  // Leads ask in the order given: the first four take their own hues, the rest go through the palette in order.
  const order = allocate(new Map(), [lead('a', 2), lead('b', 1), lead('c', 3), lead('d', 0), lead('e', 1), lead('f', 1), lead('g', 2)], 0);
  assert.deepEqual([...order].map(([id, one]) => [id, one.tone]), [['a', 2], ['b', 1], ['c', 3], ['d', 0], ['e', 4], ['f', 5], ['g', 6]]);
});

test('eight at most; a ninth wears the ink; a mark is never worn twice and stays with its lead', () => {
  const working = Array.from({ length: 10 }, (_, index) => lead(`l${index}`, index % 4, `/p${index % 3}`));
  const held = allocate(new Map(), working, 0);
  assert.equal(held.size, 8);
  assert.equal(new Set([...held.values()].map((one) => one.tone)).size, 8);
  assert.ok(!held.has('l8') && !held.has('l9'));
  // Asked again later in another order, every lead keeps what it held.
  const again = allocate(held, [...working].reverse(), 1000);
  for (const [id, one] of held) assert.equal(again.get(id)!.tone, one.tone);
});

test('a lead that stops keeps its mark for twenty minutes (its recent turns are drawn in it), unless one at work needs it; one that is gone gives it up at once', () => {
  const start = allocate(new Map(), [lead('a', 0), lead('b', 1)], 0);
  const stopped = allocate(start, [lead('b', 1)], 1000);
  assert.deepEqual(stopped.get('a'), { tone: 0, project: '/p', stopped: 1000 } satisfies Held);
  // A newcomer does not take a stopped lead's mark while another is free.
  const newcomer = allocate(stopped, [lead('b', 1), lead('c', 0)], 2000);
  assert.equal(newcomer.get('a')!.tone, 0);
  assert.notEqual(newcomer.get('c')!.tone, 0);
  // Twenty minutes after it stopped, it is free again.
  assert.equal(allocate(stopped, [lead('b', 1)], 1000 + HELD_MS).has('a'), false);
  // All eight held, two of them stopped (l0 first, then l1): a lead at work takes the hue of the one that stopped longest ago.
  const full = allocate(new Map(), Array.from({ length: 8 }, (_, index) => lead(`l${index}`, index % 4)), 0);
  const one = allocate(full, Array.from({ length: 7 }, (_, index) => lead(`l${index + 1}`, (index + 1) % 4)), 10);
  const two = allocate(one, Array.from({ length: 6 }, (_, index) => lead(`l${index + 2}`, (index + 2) % 4)), 15);
  const taken = allocate(two, [...Array.from({ length: 6 }, (_, index) => lead(`l${index + 2}`, (index + 2) % 4)), lead('x', 2)], 20);
  assert.equal(taken.get('l1')!.tone, full.get('l1')!.tone);
  assert.equal(taken.get('x')!.tone, full.get('l0')!.tone);
  assert.equal(taken.has('l0'), false);
  // Gone (put away, or the host dropped it): its mark is free at once.
  assert.equal(allocate(stopped, [lead('b', 1)], 1001, new Set(['b'])).has('a'), false);
});

test('a turn’s bar is recent for twenty minutes after it ended', () => {
  assert.equal(turnBarClass({ status: 'running', endedAt: null }, 5), 'running');
  assert.equal(turnBarClass({ status: 'completed', endedAt: 0 }, RECENT_MS - 1), 'completed recent');
  assert.equal(turnBarClass({ status: 'completed', endedAt: 0 }, RECENT_MS), 'completed');
  assert.equal(turnBarClass({ status: 'failed', endedAt: 100 }, 200), 'failed recent');
});
