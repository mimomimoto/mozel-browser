import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChunkRing } from '../src/shared/ringbuffer.ts';

test('keeps whole chunks and drops the oldest when over the limit', () => {
  const ring = new ChunkRing(10);
  ring.push('aaaa');
  ring.push('bbbb');
  assert.equal(ring.snapshot(), 'aaaabbbb');
  ring.push('cccc'); // 12 > 10: drop 'aaaa'
  assert.equal(ring.snapshot(), 'bbbbcccc');
  assert.equal(ring.length, 8);
});

test('a single chunk larger than the limit is truncated from the front', () => {
  const ring = new ChunkRing(5);
  ring.push('0123456789');
  assert.equal(ring.snapshot(), '56789');
});

test('ignores empty chunks, validates the limit, clears', () => {
  const ring = new ChunkRing(3);
  ring.push('');
  assert.equal(ring.length, 0);
  ring.push('ab');
  ring.clear();
  assert.equal(ring.snapshot(), '');
  assert.throws(() => new ChunkRing(0), RangeError);
});
