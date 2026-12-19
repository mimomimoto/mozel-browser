// A page's zoom steps (shared/zoom.ts): round sizes as the browsers have them, from wherever a page stands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextZoom, ZOOM_STEPS } from '../src/shared/zoom.ts';

test('⌘+ and ⌘- go to the next round step, never to a size like 104 %', () => {
  assert.equal(nextZoom(100, 'in'), 110);
  assert.equal(nextZoom(100, 'out'), 90);
  assert.equal(nextZoom(90, 'in'), 100);
  // Where the old half-level steps left a page (from a default of 50 %): the next round size either way.
  assert.equal(nextZoom(104, 'out'), 100);
  assert.equal(nextZoom(104, 'in'), 110);
  assert.equal(nextZoom(95, 'in'), 100);
  assert.equal(nextZoom(66, 'in'), 67);
  assert.equal(nextZoom(50, 'in'), 67);
  // The ends hold.
  assert.equal(nextZoom(500, 'in'), 500);
  assert.equal(nextZoom(25, 'out'), 25);
  assert.equal(nextZoom(Number.NaN, 'in'), 100);
  // Every step is a whole percent, rising.
  assert.ok(ZOOM_STEPS.every((step, index) => Number.isInteger(step) && (index === 0 || step > ZOOM_STEPS[index - 1]!)));
});
