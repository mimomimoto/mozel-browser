import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwipeReader } from '../src/shared/swipe.ts';

/** What a flick of two fingers sends: the fingers' own steps, then momentum that dies away. */
const FLICK = [2, 6, 14, 24, 30, 28, 22];
const TAIL = [20, 18, 16, 14, 13, 11, 10, 9, 8, 7, 6, 6, 5, 4, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1];

/** Feeds steps (px sideways, or [sideways, down]) one frame apart and returns the answers that were not 0. */
function run(reader: SwipeReader, steps: Array<number | [number, number]>, clock: { t: number }, frame = 16): number[] {
  const said: number[] = [];
  for (const step of steps) {
    clock.t += frame;
    const [dx, dy] = typeof step === 'number' ? [step, 0] : step;
    const answer = reader.feed(dx, dy, clock.t);
    if (answer !== 0) said.push(answer);
  }
  return said;
}

test('a flick is one step, however long its tail', () => {
  const clock = { t: 1000 };
  assert.deepEqual(run(new SwipeReader(), [...FLICK, ...TAIL], clock), [1]);
  // The other way: fingers to the right go to the space before.
  assert.deepEqual(run(new SwipeReader(), [...FLICK, ...TAIL].map((d) => -d), { t: 1000 }), [-1]);
});

test('it answers early: at the distance, not at the end of the swipe', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  assert.deepEqual(run(reader, FLICK.slice(0, 4), clock), [], '46 px are not yet a swipe');
  assert.deepEqual(run(reader, FLICK.slice(4, 5), clock), [1], '76 px are');
});

test('a slow pan is a step too, and a short nudge is none', () => {
  assert.deepEqual(run(new SwipeReader(), Array.from({ length: 30 }, () => 4), { t: 0 }), [1]);
  assert.deepEqual(run(new SwipeReader(), [3, 8, 12, 9, 5, 2, 1], { t: 0 }), []);
});

test('a scroll up or down that drifts sideways is not a swipe', () => {
  const drift: Array<[number, number]> = [...FLICK, ...TAIL].map((d) => [Math.round(d * 0.4), d]);
  assert.deepEqual(run(new SwipeReader(), drift, { t: 0 }), []);
  // Diagonal: as far sideways as down.
  assert.deepEqual(run(new SwipeReader(), [...FLICK, ...TAIL].map((d): [number, number] => [d, d]), { t: 0 }), []);
  // Its tail may wander: a scroll that turned sideways while dying away stays a scroll.
  const wander: Array<[number, number]> = [[0, 20], [1, 30], [2, 30], [4, 20], [6, 10], [8, 6], [9, 3], [9, 2], [8, 1], [8, 1], [7, 1], [7, 0], [6, 0], [6, 0]];
  assert.deepEqual(run(new SwipeReader(), wander, { t: 0 }), []);
});

test('a second swipe over the tail of the first is a second step', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  const first = run(reader, [...FLICK, ...TAIL.slice(0, 14)], clock); // the tail is at 4 px a frame
  const second = run(reader, [...FLICK, ...TAIL], clock);
  assert.deepEqual([first, second], [[1], [1]]);
  // Fingers down again while the tail is still fast: the pace falls as they land, then picks up.
  const quick = new SwipeReader();
  const c = { t: 0 };
  assert.deepEqual(run(quick, [...FLICK, ...TAIL.slice(0, 3)], c), [1]);
  assert.deepEqual(run(quick, [...FLICK, ...TAIL], c), [1]);
});

test('turning round goes back', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  assert.deepEqual(run(reader, [...FLICK, ...TAIL.slice(0, 4)], clock), [1]);
  assert.deepEqual(run(reader, [...FLICK, ...TAIL].map((d) => -d), clock), [-1]);
});

test('a pause ends a swipe: the next one counts from nothing', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  assert.deepEqual(run(reader, [...FLICK, ...TAIL], clock), [1]);
  clock.t += 400;
  assert.deepEqual(run(reader, [...FLICK, ...TAIL], clock), [1]);
  // Two nudges with a pause between them do not add up.
  const nudges = new SwipeReader();
  const c = { t: 0 };
  assert.deepEqual(run(nudges, [10, 20, 15], c), []);
  c.t += 400;
  assert.deepEqual(run(nudges, [10, 20, 15], c), []);
});

test('uneven events do not make two steps of one swipe', () => {
  // A frame that came late carries two frames' distance; one that came early carries little.
  const reader = new SwipeReader();
  let t = 0;
  const said: number[] = [];
  const feed = (dx: number, dt: number): void => {
    t += dt;
    const answer = reader.feed(dx, 0, t);
    if (answer !== 0) said.push(answer);
  };
  for (const [dx, dt] of [[2, 16], [6, 16], [14, 16], [24, 16], [30, 16], [6, 4], [52, 28], [26, 16], [22, 16], [38, 32], [4, 4], [30, 28]] as const) feed(dx, dt);
  for (const d of TAIL) feed(d, 16);
  assert.deepEqual(said, [1]);
});

test('a wheel that tilts: one step for a run of notches, another after a rest', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  assert.deepEqual(run(reader, [100, 100, 100, 100], clock, 80), [1]);
  clock.t += 300;
  assert.deepEqual(run(reader, [-100], clock, 80), [-1]);
});

test('a swipe right after a scroll up or down is a step', () => {
  const reader = new SwipeReader();
  const clock = { t: 0 };
  assert.deepEqual(run(reader, [...FLICK, ...TAIL.slice(0, 10)].map((d): [number, number] => [0, d]), clock), []);
  assert.deepEqual(run(reader, [...FLICK, ...TAIL], clock), [1]);
});
