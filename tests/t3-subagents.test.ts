// A sub-agent of a thread of T3's: T3 lists its thread in the shell with a lineage that names its
// parent (T3's contract, `OrchestrationV2AppThreadLineage`); Mozel reads it so that the sub-agent stands under its lead,
// not as a conversation of its own. The shell's thread is the one recorded from the real T3 Code 0.1.11 (run3).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineOf, taskOfLine } from '../src/shared/t3-shell.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { parentOf, subagentHasRow } from '../src/shared/tasks.ts';
import { streamOf } from './t3-fixtures.ts';

function recordedThread(): Record<string, unknown> {
  const items = streamOf('run3', 'orchestration.subscribeShell') as Array<Record<string, unknown>>;
  return items.filter((item) => item['kind'] === 'thread.updated').at(-1)!['thread'] as Record<string, unknown>;
}

test('a thread whose lineage says subagent names its lead; its task stands under the lead and is marked a sub-agent', () => {
  const lead = recordedThread();
  const child = { ...lead, id: 'thread:subagent:2df2e552ead82f99', title: 'Run echo sub-ok', creationSource: 'provider', latestUserAuthoredMessageAt: null, lineage: { parentThreadId: lead['id'], relationshipToParent: 'subagent', rootThreadId: lead['id'] } };
  const line = lineOf(child, 'active')!;
  assert.equal(line.subagentOf, mozelThreadId(String(lead['id'])));
  const task = taskOfLine(line, null, null);
  assert.equal(parentOf(task), mozelThreadId(String(lead['id'])));
  assert.equal(task.subagent, true);
});

test('a fork and a thread without a lineage name no lead', () => {
  const lead = recordedThread();
  const fork = lineOf({ ...lead, id: 'fork-1', lineage: { parentThreadId: lead['id'], relationshipToParent: 'fork', rootThreadId: lead['id'] } }, 'active')!;
  assert.equal(fork.subagentOf, undefined);
  assert.equal(taskOfLine(fork, null, null).subagent, undefined);
  const plain = lineOf(lead, 'active')!;
  assert.equal(plain.subagentOf, undefined);
  assert.equal(parentOf(taskOfLine(plain, null, null)), null);
});

test('a sub-agent at work is read from its lead’s thread: a running `subagent` item names its child, an ended one does not', async () => {
  const { T3Thread } = await import('../src/shared/t3-thread.ts');
  const t3 = new T3Thread();
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  for (const value of values) {
    if (value['kind'] === 'snapshot') t3.snapshot(value['projection'], Number(value['snapshotSequence']));
    else t3.take(value);
  }
  assert.deepEqual(t3.subagentsAtWork(), []);
  const last = values.filter((one) => one['kind'] === 'event').at(-1) as { sequence: number; event: Record<string, unknown> };
  const item = (status: string) => ({ kind: 'event', sequence: last.sequence + (status === 'running' ? 1 : 2), event: { ...last.event, type: 'turn-item.updated', payload: { id: 'turn-item:task:t1:subagent', threadId: last.event['threadId'], runId: last.event['runId'], type: 'subagent', status, title: 'Run sleep and echo command', childThreadId: 'thread:subagent:2df2e552ead82f99', prompt: 'sleep 25; echo sub-ok', result: null, parentItemId: null } } });
  t3.take(item('running'));
  assert.deepEqual(t3.subagentsAtWork(), [{ child: 'thread:subagent:2df2e552ead82f99', title: 'Run sleep and echo command' }]);
  t3.take(item('completed'));
  assert.deepEqual(t3.subagentsAtWork(), []);
});

// Which children get a row: a helper none by default; one with a transcript of its own, or one
// that waits for the user, does; answered, it goes.
const childOf = (lead: Record<string, unknown>, shape: Record<string, unknown>): Record<string, unknown> => ({ ...lead, id: 'thread:subagent:aa11', title: 'Look into the parser', lineage: { parentThreadId: lead['id'], relationshipToParent: 'subagent', rootThreadId: lead['id'] }, latestUserAuthoredMessageAt: null, ...shape });

test('a provider’s helper is marked a sub-agent; one of T3’s delegate_task, or one the user wrote in, is a conversation of its own', () => {
  const lead = recordedThread();
  const helper = lineOf(childOf(lead, { creationSource: 'provider' }), 'active')!;
  assert.equal(helper.subagentOwn, undefined);
  assert.equal(taskOfLine(helper, null, null).subagent, true);
  for (const shape of [{ creationSource: 'mcp' }, { creationSource: 'web' }, { creationSource: 'provider', latestUserAuthoredMessageAt: '2026-11-27T10:00:00.000Z' }]) {
    const line = lineOf(childOf(lead, shape), 'active')!;
    assert.equal(line.subagentOwn, true, JSON.stringify(shape));
    const task = taskOfLine(line, null, null);
    assert.equal(task.subagent, undefined);
    assert.equal(parentOf(task), mozelThreadId(String(lead['id'])));
  }
  // Not a sub-agent at all: nothing of its own to say.
  assert.equal(lineOf({ ...lead, creationSource: 'mcp' }, 'active')!.subagentOwn, undefined);
});

test('a helper has no row by default, at work or at rest; it has one while it waits for the user, and loses it once answered', () => {
  const helper = { subagent: true as const };
  assert.equal(subagentHasRow(helper, 'working'), false);
  assert.equal(subagentHasRow(helper, 'starting'), false);
  assert.equal(subagentHasRow(helper, 'idle'), false);
  assert.equal(subagentHasRow(helper, 'failed'), false);
  assert.equal(subagentHasRow(helper, undefined), false);
  assert.equal(subagentHasRow(helper, 'waiting'), true);
  // Answered: its status is no longer waiting.
  assert.equal(subagentHasRow(helper, 'working'), false);
  // A child with a transcript of its own (not marked a helper) keeps its row in every state.
  for (const status of ['working', 'idle', 'waiting', undefined]) assert.equal(subagentHasRow({}, status), true);
});
