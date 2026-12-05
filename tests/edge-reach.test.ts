// When the pointer over a page means the window's edge (shared/edge-reach.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bandOf, cursorAtEdge, EDGE_BAND, EDGE_GAP, flungAt, type EdgeMove } from '../src/shared/edge-reach.ts';

const W = 1440;

test('the band beside each edge is the gap and a few points of the page', () => {
  assert.equal(bandOf(0, W), 'left');
  assert.equal(bandOf(EDGE_GAP + 3, W), 'left');
  assert.equal(bandOf(EDGE_BAND, W), 'left');
  assert.equal(bandOf(EDGE_BAND + 1, W), null);
  assert.equal(bandOf(W / 2, W), null);
  assert.equal(bandOf(W - EDGE_BAND - 1, W), null);
  assert.equal(bandOf(W - EDGE_BAND, W), 'right');
  assert.equal(bandOf(W - 1, W), 'right');
});

test('a pointer flung at an edge is told from one that drifts there or goes the other way', () => {
  const moves = (...xs: Array<[number, number]>): EdgeMove[] => xs.map(([t, x]) => ({ t, x }));
  // 300 → 40 in 30 ms: flung at the left edge.
  assert.equal(flungAt(moves([0, 300], [10, 200], [20, 110], [30, 40]), W), 'left');
  // The same at the right edge.
  assert.equal(flungAt(moves([0, W - 300], [10, W - 200], [20, W - 110], [30, W - 40]), W), 'right');
  // Slowly (0.2 pt per ms): drifting, not flung.
  assert.equal(flungAt(moves([0, 60], [50, 50], [100, 40]), W), null);
  // Fast, but last seen far from the edge.
  assert.equal(flungAt(moves([0, 700], [10, 500], [20, 300]), W), null);
  // Fast, near the left edge, but going right.
  assert.equal(flungAt(moves([0, 20], [10, 60], [20, 90]), W), null);
  // Only the last 80 ms count: a fast start long ago and a rest since is no fling.
  assert.equal(flungAt(moves([0, 400], [10, 60], [200, 60], [250, 58]), W), null);
  // One move alone says no speed.
  assert.equal(flungAt(moves([0, 10]), W), null);
});

test('where the pointer is after it left the page: in the gap, or past an edge that is the display’s own', () => {
  const free = { left: false, right: false };
  const both = { left: true, right: true };
  assert.equal(cursorAtEdge(3, W, free), 'left');
  assert.equal(cursorAtEdge(EDGE_GAP, W, free), 'left');
  assert.equal(cursorAtEdge(W - 3, W, free), 'right');
  // Past the window's edge onto the desktop: it left the window.
  assert.equal(cursorAtEdge(-40, W, free), null);
  assert.equal(cursorAtEdge(W + 40, W, free), null);
  // Past an edge that is the display's own (full screen, a window against it): flung on to the next display.
  assert.equal(cursorAtEdge(-40, W, both), 'left');
  assert.equal(cursorAtEdge(W + 40, W, both), 'right');
  // Over the page, not at an edge.
  assert.equal(cursorAtEdge(EDGE_GAP + 1, W, both), null);
  assert.equal(cursorAtEdge(W / 2, W, both), null);
});
