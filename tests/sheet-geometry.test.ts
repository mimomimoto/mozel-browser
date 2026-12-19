// Where a peeking sidebar's sheet stands and when the pointer has left it (shared/sheet-geometry.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldedRect, onCoveredEdge, pointerWithSheet, SHEET_INSET, sheetRect, sheetRectAt } from '../src/shared/sheet-geometry.ts';

const content = { x: 100, y: 50, width: 1200, height: 800 };

test('a sheet stands inset from its side of the window, as tall as the window less its insets', () => {
  assert.deepEqual(sheetRect(content, 'left', 280), { x: 100 + SHEET_INSET, y: 50 + SHEET_INSET, width: 280, height: 800 - SHEET_INSET * 2 });
  assert.deepEqual(sheetRect(content, 'right', 300), { x: 100 + 1200 - SHEET_INSET - 300, y: 50 + SHEET_INSET, width: 300, height: 800 - SHEET_INSET * 2 });
});

test('a sheet is never wider than the window less its insets', () => {
  assert.equal(sheetRect({ ...content, width: 200 }, 'left', 280).width, 200 - SHEET_INSET * 2);
});

test('folded, a sheet is one point wide against the window edge on its side', () => {
  const left = sheetRect(content, 'left', 280);
  assert.deepEqual(foldedRect(left, 'left'), { ...left, width: 1 });
  const right = sheetRect(content, 'right', 280);
  assert.deepEqual(foldedRect(right, 'right'), { ...right, x: right.x + right.width - 1, width: 1 });
});

test('the pointer is with a left sheet over it, in the gap beside it, and past the window edge; not past its far edge', () => {
  const rect = sheetRect(content, 'left', 280);
  assert.equal(pointerWithSheet({ x: rect.x + 10, y: 300 }, rect, content, 'left'), true);
  assert.equal(pointerWithSheet({ x: content.x + 2, y: 300 }, rect, content, 'left'), true);
  assert.equal(pointerWithSheet({ x: content.x - 40, y: 300 }, rect, content, 'left'), true);
  assert.equal(pointerWithSheet({ x: rect.x + rect.width, y: 300 }, rect, content, 'left'), false);
  assert.equal(pointerWithSheet({ x: rect.x + 10, y: content.y - 5 }, rect, content, 'left'), false);
});

test('the same for a right sheet, mirrored', () => {
  const rect = sheetRect(content, 'right', 280);
  assert.equal(pointerWithSheet({ x: rect.x, y: 300 }, rect, content, 'right'), true);
  assert.equal(pointerWithSheet({ x: content.x + content.width + 30, y: 300 }, rect, content, 'right'), true);
  assert.equal(pointerWithSheet({ x: rect.x - 1, y: 300 }, rect, content, 'right'), false);
});

test('a step of a slide keeps the sheet against the window edge on its side, from one point to its full width', () => {
  const left = sheetRect(content, 'left', 280);
  assert.deepEqual(sheetRectAt(left, 'left', 100.4), { ...left, width: 100 });
  const right = sheetRect(content, 'right', 280);
  assert.deepEqual(sheetRectAt(right, 'right', 100.6), { ...right, x: right.x + 280 - 101, width: 101 });
  assert.deepEqual(sheetRectAt(right, 'right', 0), foldedRect(right, 'right'));
  assert.deepEqual(sheetRectAt(left, 'left', 400), left);
});

test('the window edges a sheet covers let the pointer through for a resize: its outer side, and top and bottom along it', () => {
  const frame = { x: 100, y: 50, width: 1200, height: 800 };
  // Left sheet, 280 wide.
  assert.equal(onCoveredEdge({ x: 101, y: 400 }, frame, 'left', 280), true);
  assert.equal(onCoveredEdge({ x: 96, y: 400 }, frame, 'left', 280), true);
  assert.equal(onCoveredEdge({ x: 250, y: 52 }, frame, 'left', 280), true);
  assert.equal(onCoveredEdge({ x: 250, y: 848 }, frame, 'left', 280), true);
  assert.equal(onCoveredEdge({ x: 250, y: 400 }, frame, 'left', 280), false);
  assert.equal(onCoveredEdge({ x: 700, y: 52 }, frame, 'left', 280), false);
  // Right sheet, mirrored.
  assert.equal(onCoveredEdge({ x: 1299, y: 400 }, frame, 'right', 280), true);
  assert.equal(onCoveredEdge({ x: 1150, y: 849 }, frame, 'right', 280), true);
  assert.equal(onCoveredEdge({ x: 1150, y: 400 }, frame, 'right', 280), false);
  assert.equal(onCoveredEdge({ x: 101, y: 400 }, frame, 'right', 280), false);
});
