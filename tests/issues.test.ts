// Issues as gh prints them (shared/issues.ts), read into the shape every host's are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issuesFrom } from '../src/shared/issues.ts';

test('the issues gh printed: each with a number and its words; what is not one is left out', () => {
  assert.deepEqual(issuesFrom([{ number: 3, title: 'T', body: null, url: 'u' }, { number: 'x' }, null]), [{ number: 3, title: 'T', body: '', url: 'u' }]);
  assert.deepEqual(issuesFrom({ not: 'a list' }), []);
});
