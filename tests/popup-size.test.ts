// An extension popup's size (src/shared/popup-size.ts): where it stands for a size, between Chrome's limits and inside
// the window; what of the reader's answer is taken; the reader's script is one expression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { POPUP_MAX, POPUP_MIN, popupBounds, popupSizeScript, readPopupSize, sizeKey } from '../src/shared/popup-size.ts';

const content = { width: 1280, height: 820 };
const corner = { x: 1263, y: 52 };

test('a popup takes its page’s size, its top right corner at the corner', () => {
  assert.deepEqual(popupBounds({ width: 272, height: 90 }, corner, content), { x: 991, y: 52, width: 272, height: 90 });
  assert.deepEqual(popupBounds({ width: 400, height: 300 }, corner, content), { x: 863, y: 52, width: 400, height: 300 });
});

test('between Chrome’s limits: 25 by 25 to 800 by 600', () => {
  assert.deepEqual(POPUP_MIN, { width: 25, height: 25 });
  assert.deepEqual(POPUP_MAX, { width: 800, height: 600 });
  assert.deepEqual(popupBounds({ width: 0, height: 3 }, corner, content), { x: 1238, y: 52, width: 25, height: 25 });
  assert.deepEqual(popupBounds({ width: 5000, height: 5000 }, corner, content), { x: 463, y: 52, width: 800, height: 600 });
});

test('always whole inside the window: moved left or up, and no larger than the window', () => {
  // Wider than what is left of the corner: it starts at the window's left edge.
  assert.deepEqual(popupBounds({ width: 400, height: 90 }, { x: 300, y: 52 }, content), { x: 0, y: 52, width: 400, height: 90 });
  // Taller than what is below the corner: it moves up.
  assert.deepEqual(popupBounds({ width: 272, height: 600 }, corner, { width: 1280, height: 500 }), { x: 991, y: 0, width: 272, height: 500 });
  // A window smaller than the page.
  assert.deepEqual(popupBounds({ width: 800, height: 600 }, { x: 300, y: 52 }, { width: 300, height: 200 }), { x: 0, y: 0, width: 300, height: 200 });
});

test('fractions are rounded', () => {
  assert.deepEqual(popupBounds({ width: 272.4, height: 89.6 }, { x: 1263.5, y: 52.4 }, content), { x: 992, y: 52, width: 272, height: 90 });
});

test('the reader’s answer is taken only as a size', () => {
  assert.deepEqual(readPopupSize({ width: 272, height: 90 }), { width: 272, height: 90 });
  assert.deepEqual(readPopupSize({ width: 271.2, height: 89.01 }), { width: 272, height: 90 });
  for (const raw of [null, undefined, 'x', 3, [], {}, { width: '272', height: 90 }, { width: 272 }, { width: Number.NaN, height: 1 }, { width: Number.POSITIVE_INFINITY, height: 1 }, { width: -1, height: 90 }]) {
    assert.equal(readPopupSize(raw), null, JSON.stringify(raw) ?? 'undefined');
  }
});

test('a size as the reader compares it', () => {
  assert.equal(sizeKey({ width: 272, height: 90 }), '272x90');
  assert.equal(sizeKey(null), '');
});

test('the reader’s script is one expression, and what it is told it is told as a literal', () => {
  assert.doesNotThrow(() => new vm.Script(`(${popupSizeScript('')})`));
  const script = popupSizeScript('272x90"); alert(1); ("');
  assert.doesNotThrow(() => new vm.Script(`(${script})`));
  assert.ok(script.includes(JSON.stringify('272x90"); alert(1); ("')));
});
