// shared/window-size.ts: the window a first run opens with, the least a window can be, and a remembered window grown to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIDEBAR_DEFAULT } from '../src/shared/ipc.ts';
import { grownToLeast, WINDOW_LEAST, WINDOW_SIZE, withinArea } from '../src/shared/window-size.ts';

test('the first window and the least one are wider than before the right sidebar by its default width, as tall as they were', () => {
  assert.deepEqual(WINDOW_SIZE, { width: 1280 + SIDEBAR_DEFAULT, height: 820 });
  assert.deepEqual(WINDOW_SIZE, { width: 1560, height: 820 });
  assert.deepEqual(WINDOW_LEAST, { width: 1000, height: 480 });
});

test('a size is kept within the work area of its screen, and only cut where it is larger', () => {
  // A 14-inch MacBook Pro at its default scale (1512 × 982 points, less the menu bar).
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 1512, height: 949 }), { width: 1512, height: 820 });
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 2560, height: 1415 }), { width: 1560, height: 820 });
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 1280, height: 777 }), { width: 1280, height: 777 });
  assert.deepEqual(withinArea(WINDOW_LEAST, { width: 960, height: 600 }), { width: 960, height: 480 });
});

test('a remembered window is kept as it was where it is as large as the least, grown where it is smaller, and kept on its screen', () => {
  const area = { x: 0, y: 25, width: 1512, height: 949 };
  const kept = { x: 40, y: 60, width: 1100, height: 700 };
  assert.equal(grownToLeast(kept, WINDOW_LEAST, area), kept);
  // A window of 1280 × 820 from before: as large, untouched.
  assert.deepEqual(grownToLeast({ x: 116, y: 80, width: 1280, height: 820 }, WINDOW_LEAST, area), { x: 116, y: 80, width: 1280, height: 820 });
  // The least window of before (720 × 480) grows to 1000 wide where it stood.
  assert.deepEqual(grownToLeast({ x: 100, y: 100, width: 720, height: 480 }, WINDOW_LEAST, area), { x: 100, y: 100, width: 1000, height: 480 });
  // Near the right edge it moves left only as far as the growth would take it past the edge.
  assert.deepEqual(grownToLeast({ x: 700, y: 100, width: 720, height: 480 }, WINDOW_LEAST, area), { x: 512, y: 100, width: 1000, height: 480 });
  // A short one grows down, and up where the bottom of the screen is near.
  assert.deepEqual(grownToLeast({ x: 0, y: 700, width: 1200, height: 300 }, WINDOW_LEAST, area), { x: 0, y: 494, width: 1200, height: 480 });
  // On a second screen to the left of the first.
  assert.deepEqual(grownToLeast({ x: -900, y: 30, width: 800, height: 500 }, WINDOW_LEAST, { x: -1920, y: 0, width: 1920, height: 1055 }), { x: -1000, y: 30, width: 1000, height: 500 });
});
