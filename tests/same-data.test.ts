// Comparing state as JSON would write it, without writing it (src/shared/same-data.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameData } from '../src/shared/same-data.ts';

test('the same data in different objects is the same; any difference at any depth is not', () => {
  const a = { items: { x: { title: 'A', tags: [1, 2, { k: 'v' }] } }, spaces: [{ id: 's', activeItemId: 'x' }] };
  const b = structuredClone(a);
  assert.equal(sameData(a, b), true);
  b.items.x.tags[2] = { k: 'w' };
  assert.equal(sameData(a, b), false);
  assert.equal(sameData([1, 2], [1, 2, 3]), false);
  assert.equal(sameData({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(sameData({ a: 1, b: 2 }, { a: 1 }), false);
  assert.equal(sameData({ a: '1' }, { a: 1 }), false);
  assert.equal(sameData(null, {}), false);
});

test('as in JSON: an undefined key is absent, key order does not count, numbers JSON cannot write are null', () => {
  assert.equal(sameData({ a: 1, b: undefined }, { a: 1 }), true);
  assert.equal(sameData({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(sameData({ n: NaN }, { n: Infinity }), true);
  assert.equal(sameData({ n: NaN }, { n: 0 }), false);
});

test('a skipped key is left out at any depth', () => {
  const a = { spaces: [{ id: 's', activeItemId: 'x' }], lastActive: { x: 1 } };
  const b = { spaces: [{ id: 's', activeItemId: 'y' }], lastActive: { x: 2 } };
  assert.equal(sameData(a, b), false);
  assert.equal(sameData(a, b, (key) => key === 'activeItemId' || key === 'lastActive'), true);
  assert.equal(sameData(a, b, (key) => key === 'activeItemId'), false);
});

test('what is not a plain object or array is compared as JSON writes it', () => {
  assert.equal(sameData({ at: new Date(5) }, { at: new Date(5) }), true);
  assert.equal(sameData({ at: new Date(5) }, { at: new Date(6) }), false);
});
