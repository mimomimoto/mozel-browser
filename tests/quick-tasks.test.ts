// Quick tasks (shared/quick-tasks.ts): a kept task's second line.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftLine } from '../src/shared/quick-tasks.ts';

test('a kept task’s second line: waiting for a press, starting, or why it could not start', () => {
  assert.equal(draftLine({}, 'Fixer'), 'Waiting for you · Fixer');
  assert.equal(draftLine({ starting: true }, 'Fixer'), 'Starting · Fixer · own worktree');
  assert.equal(draftLine({ error: 'That folder is not there' }, 'Fixer'), 'Could not start · That folder is not there');
});
