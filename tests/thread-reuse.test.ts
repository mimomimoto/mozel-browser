// renderer/lib/thread-reuse.ts: a thread read anew keeps the objects of what did not change, so the transcript (which
// redraws a block when its entry is another object) redraws nothing for an identical re-read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, type AgentThread } from '../src/shared/agent.ts';
import { reuseUnchanged } from '../src/renderer/lib/thread-reuse.ts';

function thread(): AgentThread {
  let t = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/tmp/x', title: 'X', access: 'full' }, 0);
  let clock = 0;
  for (let n = 1; n <= 3; n += 1) {
    t = reduceThread(t, { type: 'turn-started', turn: `turn-${n}`, at: (clock += 1), before: null }, clock);
    t = reduceThread(t, { type: 'user', id: `u-${n}`, text: `Question ${n}`, images: [], at: (clock += 1) }, clock);
    t = reduceThread(t, { type: 'text', id: `a-${n}`, text: `Answer ${n}`, append: false, done: true, parent: null }, (clock += 1));
    t = reduceThread(t, { type: 'turn-ended', status: 'completed', at: (clock += 1), error: null, usage: null, cost: null }, clock);
  }
  return t;
}

test('an identical re-read keeps every turn and entry of the copy before (what the page redraws by)', () => {
  const before = thread();
  // What arrives over IPC: equal data, other objects.
  const again = structuredClone(before);
  assert.notEqual(again.entries[0], before.entries[0]);
  const kept = reuseUnchanged(before, again);
  assert.equal(kept.entries.length, before.entries.length);
  kept.entries.forEach((entry, index) => assert.equal(entry, before.entries[index], `entry ${entry.id} is a new object`));
  kept.turns.forEach((turn, index) => assert.equal(turn, before.turns[index], `turn ${turn.id} is a new object`));
});

test('what changed, and what is new, comes from the re-read; nothing comes back from the copy before', () => {
  const before = thread();
  const again = structuredClone(before);
  const answer = again.entries.find((entry) => entry.id === 'a-2');
  if (answer?.kind === 'text') answer.text = 'Answer 2, longer now';
  again.entries.push({ kind: 'text', id: 'a-4', turn: 'turn-3', text: 'More', streaming: false, parent: null });
  again.entries = again.entries.filter((entry) => entry.id !== 'u-1');
  const kept = reuseUnchanged(before, again);
  const byId = (id: string) => kept.entries.find((entry) => entry.id === id);
  assert.notEqual(byId('a-2'), before.entries.find((entry) => entry.id === 'a-2'));
  const changed = byId('a-2');
  assert.equal(changed?.kind === 'text' ? changed.text : '', 'Answer 2, longer now');
  assert.equal(byId('a-1'), before.entries.find((entry) => entry.id === 'a-1'));
  assert.ok(byId('a-4'));
  assert.equal(byId('u-1'), undefined);
  assert.deepEqual(kept.entries.map((entry) => entry.id), again.entries.map((entry) => entry.id));
});

test('the first reading has nothing to keep', () => {
  const next = thread();
  assert.equal(reuseUnchanged(null, next), next);
});
