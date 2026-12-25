// How the sidebar goes from one shape to another (src/shared/sidebar-motion.ts): what travels,
// what glides, and for how long; nothing for a key; a fade in and nothing out under Reduce Motion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cubicBezier, easeOut, PEEK_IN_MS, PEEK_OUT_MS, SIDEBAR_EASE, SIDEBAR_FADE_MS, SIDEBAR_IN_MS, SIDEBAR_OUT_MS, sidebarMotion, sidebarShape } from '../src/shared/sidebar-motion.ts';

const pointer = { instant: false, reduced: false };

test('the store’s two flags name three shapes', () => {
  assert.equal(sidebarShape(true, false), 'pinned');
  assert.equal(sidebarShape(true, true), 'peeking');
  assert.equal(sidebarShape(false, false), 'hidden');
  // Not visible is hidden, whatever the peek flag says.
  assert.equal(sidebarShape(false, true), 'hidden');
});

test('pinning and hiding move the stage (a glide), the sidebar sliding at its edge', () => {
  assert.deepEqual(sidebarMotion('pinned', 'hidden', pointer), { side: 'out', glide: true, ms: SIDEBAR_OUT_MS });
  assert.deepEqual(sidebarMotion('hidden', 'pinned', pointer), { side: 'in', glide: true, ms: SIDEBAR_IN_MS });
});

test('a key, or the same shape again, changes nothing over time', () => {
  const none = { side: 'none', glide: false, ms: 0 };
  for (const [from, to] of [['pinned', 'hidden'], ['hidden', 'pinned']] as const) {
    assert.deepEqual(sidebarMotion(from, to, { instant: true, reduced: false }), none, `${from} → ${to}`);
  }
  assert.deepEqual(sidebarMotion('pinned', 'pinned', pointer), none);
});

test('Reduce Motion: what comes in fades in briefly, what goes is gone at once; nothing travels', () => {
  const reduced = { instant: false, reduced: true };
  assert.deepEqual(sidebarMotion('hidden', 'pinned', reduced), { side: 'fade', glide: false, ms: SIDEBAR_FADE_MS });
  assert.deepEqual(sidebarMotion('pinned', 'hidden', reduced), { side: 'none', glide: false, ms: 0 });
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

test('a peek is quick: in within 160 ms, out sooner, both quicker than pinning', () => {
  assert.ok(PEEK_IN_MS <= 160 && PEEK_OUT_MS < PEEK_IN_MS && PEEK_IN_MS < SIDEBAR_IN_MS);
});

test('a slide follows a CSS cubic-bezier: straight for a straight line, and --ease-out goes most of the way early', () => {
  const linear = cubicBezier(0, 0, 1, 1);
  for (const t of [0.1, 0.5, 0.9]) assert.ok(Math.abs(linear(t) - t) < 1e-6);
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(Math.abs(easeOut(0.2) - 0.6819) < 1e-3);
  assert.ok(Math.abs(easeOut(0.5) - 0.966) < 1e-3);
  let last = 0;
  for (let i = 1; i <= 100; i += 1) {
    const v = easeOut(i / 100);
    assert.ok(v >= last);
    last = v;
  }
});
