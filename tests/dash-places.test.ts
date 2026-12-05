// Where the dashboard's parts stand (shared/dash-places.ts): places in units of a board 48 wide; what is in the way of
// a part moves down only as far as it must, worked out from the layout a drag began with; nothing packs by itself;
// Tidy Up closes vertical gaps; a narrow board stacks in reading order; an old board is laid out as CSS grid's dense
// flow laid it out, then scaled.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bottomOf, changedIds, clampPlace, firstFree, fromFlow, nearestFree, noOverlap, overlaps, readingOrder, settle, stacked, tidy, UNITS, wholePlaces, type Places } from '../src/shared/dash-places.ts';

const p = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

test('two places overlap when they share any of the board; touching edges do not', () => {
  assert.equal(overlaps(p(0, 0, 12, 8), p(11, 7, 4, 4)), true);
  assert.equal(overlaps(p(0, 0, 12, 8), p(12, 0, 12, 8)), false);
  assert.equal(overlaps(p(0, 0, 12, 8), p(0, 8, 12, 8)), false);
});

test('a place is kept within the board and its part’s range, in whole units', () => {
  assert.deepEqual(clampPlace(p(40, -3, 20, 2), { w: 6, h: 5 }), p(28, 0, 20, 5));
  assert.deepEqual(clampPlace(p(-4, 10.4, 3.6, 70), { w: 6, h: 5 }), p(0, 10, 6, 48));
  assert.deepEqual(clampPlace(p(0, 0, 60, 8), { w: 6, h: 5 }), p(0, 0, UNITS, 8));
});

test('a part moved onto others pushes them down only as far as it must, and they come back when it moves on', () => {
  // A and B side by side, C under A; a gap under B.
  const base: Places = { a: p(0, 0, 24, 8), b: p(24, 0, 24, 8), c: p(0, 8, 24, 8), m: p(0, 30, 12, 6) };
  // M dropped over the top of A: A goes under M, C under A; B is not in the way and stays; the gap under B stays.
  const onA = settle(base, 'm', p(0, 2, 12, 6));
  assert.deepEqual(onA, { m: p(0, 2, 12, 6), a: p(0, 8, 24, 8), b: p(24, 0, 24, 8), c: p(0, 16, 24, 8) });
  assert.equal(noOverlap(onA), true);
  // Moved on from the same beginning, into the gap under B: nothing is in its way, A and C are back where they were.
  const inGap = settle(base, 'm', p(30, 8, 12, 6));
  assert.deepEqual(inGap, { m: p(30, 8, 12, 6), a: p(0, 0, 24, 8), b: p(24, 0, 24, 8), c: p(0, 8, 24, 8) });
  // A part pushed into another pushes that one too (a chain, in reading order), and no more than it must.
  const chain = settle({ a: p(0, 0, 12, 8), b: p(0, 8, 12, 8), c: p(0, 20, 12, 8), m: p(30, 0, 12, 8) }, 'm', p(0, 4, 12, 8));
  assert.deepEqual(chain, { m: p(0, 4, 12, 8), a: p(0, 12, 12, 8), b: p(0, 20, 12, 8), c: p(0, 28, 12, 8) });
});

test('the first free place is found from the top, each row from the left; the nearest free one to a spot', () => {
  const places: Places = { a: p(0, 0, 24, 8), b: p(36, 0, 12, 8), c: p(0, 8, 48, 8) };
  assert.deepEqual(firstFree(places, 12, 8), { x: 24, y: 0 });
  assert.deepEqual(firstFree(places, 24, 8), { x: 0, y: 16 });
  // Wider than the board: as wide as it.
  assert.deepEqual(firstFree({}, 60, 8), { x: 0, y: 0 });
  // At a spot that is free it lands there; on a part, at the free place nearest to the spot.
  assert.deepEqual(nearestFree(places, 12, 8, { x: 24, y: 0 }), { x: 24, y: 0 });
  assert.deepEqual(nearestFree(places, 12, 6, { x: 30, y: 3 }), { x: 24, y: 2 });
  assert.deepEqual(nearestFree(places, 12, 8, { x: 4, y: 10 }), { x: 4, y: 16 });
  // A spot past the right end is moved in so that the part fits.
  assert.deepEqual(nearestFree({}, 12, 8, { x: 44, y: 3 }), { x: 36, y: 3 });
});

test('Tidy Up closes vertical gaps and nothing else; a narrow board stacks the parts in reading order, heights kept', () => {
  const places: Places = { a: p(0, 0, 24, 8), b: p(24, 12, 24, 8), c: p(0, 30, 12, 6), d: p(12, 40, 12, 4) };
  const tidied = tidy(places);
  assert.deepEqual(tidied, { a: p(0, 0, 24, 8), b: p(24, 0, 24, 8), c: p(0, 8, 12, 6), d: p(12, 8, 12, 4) });
  assert.deepEqual(changedIds(places, tidied).sort(), ['b', 'c', 'd']);
  assert.deepEqual(tidy(tidied), tidied);
  assert.deepEqual(readingOrder({ b: p(24, 0, 1, 1), a: p(0, 0, 1, 1), c: p(0, 3, 1, 1) }), ['a', 'b', 'c']);
  assert.deepEqual(stacked(places), { a: p(0, 0, UNITS, 8), b: p(0, 8, UNITS, 8), c: p(0, 16, UNITS, 6), d: p(0, 22, UNITS, 4) });
  assert.equal(bottomOf(stacked(places)), 26);
});

test('an old board is laid out as the dense flow of four columns laid it out (a hole filled by a later small part), then scaled', () => {
  // Mozel's own board as a profile began it: the pull requests at L, the Launcher beside them, two figures under it …
  const spans = { prs: { cols: 2, rows: 2 }, launcher: { cols: 2, rows: 1 }, tokens: { cols: 1, rows: 1 }, plan: { cols: 1, rows: 1 }, daily: { cols: 2, rows: 1 }, memory: { cols: 2, rows: 1 } };
  assert.deepEqual(fromFlow(['prs', 'launcher', 'tokens', 'plan', 'daily', 'memory'], spans), {
    prs: p(0, 0, 24, 16),
    launcher: p(24, 0, 24, 8),
    tokens: p(24, 8, 12, 8),
    plan: p(36, 8, 12, 8),
    daily: p(0, 16, 24, 8),
    memory: p(24, 16, 24, 8),
  });
  // Three columns, then two that do not fit beside them, then one that does: the dense flow puts it in the hole.
  assert.deepEqual(fromFlow(['a', 'b', 'c'], { a: { cols: 3, rows: 1 }, b: { cols: 2, rows: 1 }, c: { cols: 1, rows: 1 } }), { a: p(0, 0, 36, 8), b: p(0, 8, 24, 8), c: p(36, 0, 12, 8) });
});

test('places made whole: one of a part not there dropped, each kept in range, two that overlap settled, one missing put first free', () => {
  const least = () => ({ w: 8, h: 5 });
  const wanted = (id: string) => (id === 'new' ? { w: 24, h: 8 } : { w: 12, h: 8 });
  const whole = wholePlaces({ a: p(0, 0, 4, 8), b: p(2, 4, 12, 8), gone: p(0, 0, 12, 8) }, ['a', 'b', 'new'], least, wanted);
  assert.deepEqual(whole, { a: p(0, 0, 8, 8), b: p(2, 8, 12, 8), new: p(8, 0, 24, 8) });
  assert.equal(noOverlap(whole), true);
});
