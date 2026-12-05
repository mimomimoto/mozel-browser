// Where a task stands on its project's board (shared/tasks.ts `boardStage`): where the user put it,
// else where its state puts it; what the user put is read back with the task.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskFromRecord } from '../src/main/tasks.ts';
import { boardStage, type Task } from '../src/shared/tasks.ts';

const at = (over: Partial<Pick<Task, 'stage' | 'outcome' | 'pull'>>): Pick<Task, 'stage' | 'outcome' | 'pull'> => ({ outcome: null, pull: null, ...over });

test('a task stands where its state puts it, unless the user put it elsewhere', () => {
  assert.equal(boardStage(at({}), 'works'), 'doing');
  assert.equal(boardStage(at({}), 'waits'), 'doing');
  assert.equal(boardStage(at({}), 'failed'), 'doing');
  assert.equal(boardStage(at({}), 'review'), 'review');
  assert.equal(boardStage(at({ pull: { state: 'open' } as Task['pull'] }), 'quiet'), 'review');
  assert.equal(boardStage(at({ pull: { state: 'merged' } as Task['pull'] }), 'review'), 'done');
  assert.equal(boardStage(at({ outcome: { how: 'pushed' } as Task['outcome'] }), 'works'), 'done');
  assert.equal(boardStage(at({}), 'quiet'), 'done');
  // An answer not looked at yet: what it changed decides; a question waits for the user, so it is still at work.
  assert.equal(boardStage(at({}), 'waits', { answered: true, changed: true }), 'review');
  assert.equal(boardStage(at({}), 'waits', { answered: true, changed: false }), 'done');
  assert.equal(boardStage(at({}), 'waits', { answered: false, changed: true }), 'doing');
  assert.equal(boardStage(at({}), 'quiet', { changed: true }), 'review');
  // Put by hand: there, whatever its state says.
  assert.equal(boardStage(at({ stage: 'todo' }), 'works'), 'todo');
  assert.equal(boardStage(at({ stage: 'review', outcome: { how: 'merged' } as Task['outcome'] }), 'quiet'), 'review');
});

test('where the user put a task is read back with it; anything else is not', () => {
  const base = { id: 'abcdef012345', title: 'T', prompt: 'p', presetId: 'claude', root: '/work', repository: false, isolation: 'local', branch: null, folder: '/work', createdAt: 1 };
  assert.equal(taskFromRecord({ ...base, stage: 'review' })?.stage, 'review');
  for (const stage of ['later', 3, null, 'Done']) assert.equal(taskFromRecord({ ...base, stage })?.stage, undefined);
});
