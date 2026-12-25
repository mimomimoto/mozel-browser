// shared/window-size.ts: the window a first run opens with, the least a window can be, and a remembered window grown to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIDEBAR_DEFAULT } from '../src/shared/ipc.ts';
import { grownToLeast, sidesWithRoom, STAGE_LEAST, WINDOW_LEAST, WINDOW_SIZE, withinArea } from '../src/shared/window-size.ts';

test('the first window has room for both sidebars; the least one is a page and its bar', () => {
  assert.deepEqual(WINDOW_SIZE, { width: 1280 + SIDEBAR_DEFAULT, height: 820 });
  assert.deepEqual(WINDOW_SIZE, { width: 1560, height: 820 });
  assert.deepEqual(WINDOW_LEAST, { width: 400, height: 300 });
  assert.ok(WINDOW_LEAST.width >= STAGE_LEAST, 'the stage has its least width in the least window, both sidebars folded');
});

test('a sidebar stands beside the stage where that keeps a phone’s width; the right one gives way first', () => {
  const both = { left: 280, right: 280 };
  assert.deepEqual(sidesWithRoom(1560, both), { left: true, right: true });
  assert.deepEqual(sidesWithRoom(1000, both), { left: true, right: true }, 'the least window of before is as it was');
  assert.deepEqual(sidesWithRoom(920, both), { left: true, right: true });
  assert.deepEqual(sidesWithRoom(919, both), { left: true, right: false });
  assert.deepEqual(sidesWithRoom(640, both), { left: true, right: false });
  assert.deepEqual(sidesWithRoom(639, both), { left: false, right: false });
  assert.deepEqual(sidesWithRoom(400, both), { left: false, right: false });
  // One that is not wanted takes no room, and is not brought by it.
  assert.deepEqual(sidesWithRoom(700, { left: null, right: 280 }), { left: false, right: true });
  assert.deepEqual(sidesWithRoom(600, { left: null, right: 280 }), { left: false, right: false });
  assert.deepEqual(sidesWithRoom(2000, { left: null, right: null }), { left: false, right: false });
  // The projects never stand where the tabs had to go.
  assert.deepEqual(sidesWithRoom(700, { left: 420, right: 220 }), { left: false, right: false });
});

test('a size is kept within the work area of its screen, and only cut where it is larger', () => {
  // A 14-inch MacBook Pro at its default scale (1512 × 982 points, less the menu bar).
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 1512, height: 949 }), { width: 1512, height: 820 });
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 2560, height: 1415 }), { width: 1560, height: 820 });
  assert.deepEqual(withinArea(WINDOW_SIZE, { width: 1280, height: 777 }), { width: 1280, height: 777 });
  assert.deepEqual(withinArea(WINDOW_LEAST, { width: 380, height: 600 }), { width: 380, height: 300 });
});

test('a remembered window is kept as it was where it is as large as the least, grown where it is smaller, and kept on its screen', () => {
  const area = { x: 0, y: 25, width: 1512, height: 949 };
  const kept = { x: 40, y: 60, width: 1100, height: 700 };
  assert.equal(grownToLeast(kept, WINDOW_LEAST, area), kept);
  // One larger than the least is untouched.
  assert.deepEqual(grownToLeast({ x: 116, y: 80, width: 1280, height: 820 }, WINDOW_LEAST, area), { x: 116, y: 80, width: 1280, height: 820 });
  const least = { width: 1000, height: 480 };
  // One narrower than the least grows where it stood.
  assert.deepEqual(grownToLeast({ x: 100, y: 100, width: 720, height: 480 }, least, area), { x: 100, y: 100, width: 1000, height: 480 });
  // Near the right edge it moves left only as far as the growth would take it past the edge.
  assert.deepEqual(grownToLeast({ x: 700, y: 100, width: 720, height: 480 }, least, area), { x: 512, y: 100, width: 1000, height: 480 });
  // A short one grows down, and up where the bottom of the screen is near.
  assert.deepEqual(grownToLeast({ x: 0, y: 700, width: 1200, height: 300 }, least, area), { x: 0, y: 494, width: 1200, height: 480 });
  // On a second screen to the left of the first.
  assert.deepEqual(grownToLeast({ x: -900, y: 30, width: 800, height: 500 }, least, { x: -1920, y: 0, width: 1920, height: 1055 }), { x: -1000, y: 30, width: 1000, height: 500 });
});
