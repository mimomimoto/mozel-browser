// How the sidebar goes from one shape to another (src/shared/sidebar-motion.ts): what travels,
// what slides aside, what glides, and for how long; nothing for a key; a fade in and nothing out under Reduce Motion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PEEK_IN_MS, PEEK_OUT_MS, SIDEBAR_EASE, SIDEBAR_FADE_MS, SIDEBAR_IN_MS, SIDEBAR_OUT_MS, sidebarMotion, sidebarShape } from '../src/shared/sidebar-motion.ts';

const pointer = { instant: false, reduced: false };

test('the store’s two flags name three shapes', () => {
  assert.equal(sidebarShape(true, false), 'pinned');
  assert.equal(sidebarShape(true, true), 'peeking');
  assert.equal(sidebarShape(false, false), 'hidden');
  // Not visible is hidden, whatever the peek flag says.
  assert.equal(sidebarShape(false, true), 'hidden');
});

test('a peek brings the sheet out over the stage and nothing else moves; leaving is faster, both quicker than pinning', () => {
  assert.deepEqual(sidebarMotion('hidden', 'peeking', pointer), { side: 'peek-in', slide: 'none', glide: false, ms: PEEK_IN_MS });
  assert.deepEqual(sidebarMotion('peeking', 'hidden', pointer), { side: 'peek-out', slide: 'none', glide: false, ms: PEEK_OUT_MS });
  assert.ok(PEEK_OUT_MS < PEEK_IN_MS && PEEK_IN_MS < SIDEBAR_IN_MS && PEEK_IN_MS <= 200);
});

test('pinning and hiding move the stage (a glide); pinned from a peek the sidebar itself stays where it is', () => {
  assert.deepEqual(sidebarMotion('pinned', 'hidden', pointer), { side: 'out', slide: 'none', glide: true, ms: SIDEBAR_OUT_MS });
  assert.deepEqual(sidebarMotion('hidden', 'pinned', pointer), { side: 'in', slide: 'none', glide: true, ms: SIDEBAR_IN_MS });
  assert.deepEqual(sidebarMotion('peeking', 'pinned', pointer), { side: 'none', slide: 'none', glide: true, ms: SIDEBAR_IN_MS });
});

test('a key, or the same shape again, changes nothing over time', () => {
  const none = { side: 'none', slide: 'none', glide: false, ms: 0 };
  for (const [from, to] of [['pinned', 'hidden'], ['hidden', 'pinned'], ['hidden', 'peeking'], ['peeking', 'hidden'], ['peeking', 'pinned']] as const) {
    assert.deepEqual(sidebarMotion(from, to, { instant: true, reduced: false }), none, `${from} → ${to}`);
  }
  assert.deepEqual(sidebarMotion('pinned', 'pinned', pointer), none);
  // A peek never starts from a pinned sidebar; if it ever did, it would not travel.
  assert.deepEqual(sidebarMotion('pinned', 'peeking', pointer), none);
});

test('Reduce Motion: what comes in fades in briefly, what goes is gone at once; nothing travels', () => {
  const reduced = { instant: false, reduced: true };
  assert.deepEqual(sidebarMotion('hidden', 'peeking', reduced), { side: 'fade', slide: 'none', glide: false, ms: SIDEBAR_FADE_MS });
  assert.deepEqual(sidebarMotion('hidden', 'pinned', reduced), { side: 'fade', slide: 'none', glide: false, ms: SIDEBAR_FADE_MS });
  for (const [from, to] of [['pinned', 'hidden'], ['peeking', 'hidden'], ['peeking', 'pinned']] as const) {
    assert.deepEqual(sidebarMotion(from, to, reduced), { side: 'none', slide: 'none', glide: false, ms: 0 }, `${from} → ${to}`);
  }
});

test('the sidebar lands sooner: within a point and a half of its place 210 ms after it sets off, out faster than in', () => {
  const [x1, y1, x2, y2] = SIDEBAR_EASE.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  const sample = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  const at = (x: number): number => {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 50; k += 1) {
      const mid = (lo + hi) / 2;
      if (sample(mid, x1, x2) < x) lo = mid;
      else hi = mid;
    }
    return sample((lo + hi) / 2, y1, y2);
  };
  // The left sidebar's 272 points: at 210 ms at most 1.5 points are still to go.
  const left = 272 * (1 - at(210 / SIDEBAR_IN_MS));
  assert.ok(left <= 1.5, `${left.toFixed(2)} pt left at 210 ms`);
  assert.ok(SIDEBAR_IN_MS <= 280 && SIDEBAR_OUT_MS < SIDEBAR_IN_MS);
});
