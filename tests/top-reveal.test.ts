// Focus mode's top row: when the pointer brings it and when it lets it go (src/shared/top-reveal.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atTopEdge, TOP_BAND, TOP_KEEP, TOP_ROW, withTopRow } from '../src/shared/top-reveal.ts';

const content = { x: 100, y: 50, width: 1200, height: 800 };

test('the row comes for the pointer at the window top edge, across its whole width, and not below the band', () => {
  assert.equal(atTopEdge({ x: 100, y: 50 }, content), true);
  assert.equal(atTopEdge({ x: 1300, y: 50 + TOP_BAND }, content), true);
  assert.equal(atTopEdge({ x: 700, y: 49 }, content), true);
  assert.equal(atTopEdge({ x: 700, y: 50 + TOP_BAND + 1 }, content), false);
  assert.equal(atTopEdge({ x: 99, y: 50 }, content), false);
  assert.equal(atTopEdge({ x: 700, y: 30 }, content), false);
});

test('the row stays while the pointer is on it or a little below, and goes beyond that or beside the window', () => {
  assert.equal(withTopRow({ x: 700, y: 50 + TOP_ROW }, content), true);
  assert.equal(withTopRow({ x: 700, y: 50 + TOP_ROW + TOP_KEEP }, content), true);
  assert.equal(withTopRow({ x: 700, y: 50 + TOP_ROW + TOP_KEEP + 1 }, content), false);
  assert.equal(withTopRow({ x: 700, y: 10 }, content), true);
  assert.equal(withTopRow({ x: 60, y: 60 }, content), false);
  assert.equal(withTopRow({ x: 1340, y: 60 }, content), false);
});
