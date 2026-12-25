// The fields every task's review shares keep each task's words apart (renderer/lib/fields-of.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FieldsOf } from '../src/renderer/lib/fields-of.ts';

test('what was typed for one task is not in the fields for another, and is there again when it is shown again', () => {
  const [title, body] = [{ value: '' }, { value: '' }];
  const fields = new FieldsOf(title, body);
  const read = (): string[] => [title.value, body.value];
  fields.show('a');
  title.value = 'Title of A';
  body.value = 'Body of A';
  fields.show('a');
  assert.deepEqual(read(), ['Title of A', 'Body of A']);
  fields.show('b');
  assert.deepEqual(read(), ['', '']);
  title.value = 'Title of B';
  fields.show('a');
  assert.deepEqual(read(), ['Title of A', 'Body of A']);
  // Sent for A while B's are in the fields: only A begins anew.
  fields.show('b');
  fields.done('a');
  assert.deepEqual(read(), ['Title of B', '']);
  fields.show('a');
  assert.deepEqual(read(), ['', '']);
  fields.show('b');
  fields.done('b');
  assert.deepEqual(read(), ['', '']);
});
