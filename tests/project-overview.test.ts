import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bead, ThreadSummary } from '../src/shared/agent.ts';
import type { WaitKind } from '../src/shared/needs-you.ts';
import { glanceLine, overviewOf, type OverviewFact } from '../src/shared/project-overview.ts';
import type { Task } from '../src/shared/tasks.ts';

/** A conversation of the project as the overview is given it; `wait`: what it waits on. */
function fact(id: string, shape: { bead?: Bead; parent?: string; title?: string; quick?: boolean; wait?: WaitKind | null; at?: number; text?: string } = {}): OverviewFact & { wait: WaitKind | null } {
  const task = { id, title: shape.title ?? id, threadId: id, createdAt: shape.at ?? 0, parent: shape.parent, askedBy: null, quick: shape.quick, tabId: null, pull: null } as unknown as Task;
  const thread = { id, title: shape.title ?? id, updatedAt: shape.at ?? 0, askAt: null, lastSaid: '', doing: '' } as unknown as ThreadSummary;
  return { task, bead: shape.bead ?? 'quiet', status: { kind: 'idle', text: shape.text ?? 'quiet' }, thread, wait: shape.wait ?? null };
}

const run = (facts: Array<ReturnType<typeof fact>>, listed?: (id: string) => boolean) => {
  const kinds = new Map(facts.map((one) => [one.task.id, one.wait]));
  return overviewOf(facts, { kindOf: (thread) => kinds.get(thread.id) ?? null, ...(listed ? { listed } : {}) });
};
const ids = (rows: Array<{ fact: OverviewFact }>) => rows.map((row) => row.fact.task.id);

test('what waits is an approval, a question, a plan or a failure; an unread answer is among the latest, counted apart', () => {
  const view = run([fact('ask', { bead: 'waits', wait: 'approval', at: 3 }), fact('fail', { bead: 'failed', wait: 'failed', at: 2 }), fact('plan', { bead: 'waits', wait: 'plan', at: 1 }), fact('read-me', { bead: 'waits', wait: 'done', at: 4 }), fact('old', { at: 0 })]);
  assert.deepEqual(ids(view.waiting), ['ask', 'fail', 'plan']);
  assert.deepEqual(ids(view.recent), ['read-me', 'old']);
  assert.equal(view.recent[0]!.unread, true);
  assert.equal(view.recent[1]!.unread, false);
  assert.equal(view.unread, 1);
});

test('Mozel’s helper asks and quick chats stand nowhere, and are not counted', () => {
  const view = run([fact('h', { title: 'Mozel asks: リリースの準備', wait: 'done' }), fact('q', { quick: true, wait: 'done' }), fact('mine', { wait: 'done' })]);
  assert.deepEqual(ids(view.recent), ['mine']);
  assert.equal(view.unread, 1);
});

test('a lead and its sub-agents are one row with their count; a sub-agent that asks is a row of its own under Waiting', () => {
  const view = run([fact('lead', { bead: 'works', at: 5 }), fact('k1', { parent: 'lead', bead: 'works' }), fact('k2', { parent: 'k1', bead: 'quiet', wait: 'done' }), fact('k3', { parent: 'lead', bead: 'waits', wait: 'question', title: 'Child asks' })]);
  assert.deepEqual(ids(view.working), ['lead']);
  assert.equal(view.working[0]!.kids, 3);
  assert.equal(view.working[0]!.kidsAtWork, 1);
  assert.equal(view.working[0]!.unread, true);
  assert.deepEqual(ids(view.waiting), ['k3']);
  assert.equal(view.waiting[0]!.lead?.id, 'lead');
  assert.deepEqual(ids(view.recent), []);
});

test('a lead at rest whose sub-agent works is at work; a waiting lead stays under Waiting with its count', () => {
  const view = run([fact('rest', { at: 2 }), fact('busy', { parent: 'rest', bead: 'works' }), fact('asks', { bead: 'waits', wait: 'approval', at: 1 }), fact('kid', { parent: 'asks', bead: 'works' })]);
  assert.deepEqual(ids(view.working), ['rest']);
  assert.deepEqual(ids(view.waiting), ['asks']);
  assert.equal(view.waiting[0]!.kids, 1);
});

test('only what the right sidebar lists stands here: a hidden sub-agent still counts under its lead', () => {
  const view = run([fact('lead', { bead: 'works' }), fact('helper', { parent: 'lead', bead: 'works' }), fact('settled', { wait: 'done' })], (id) => id !== 'helper' && id !== 'settled');
  assert.deepEqual(ids(view.working), ['lead']);
  assert.equal(view.working[0]!.kids, 1);
  assert.deepEqual(ids(view.recent), []);
  assert.equal(view.unread, 0);
});

test('a terminal’s agent without a conversation: a quiet answer is not a wait', () => {
  const answered = { ...fact('t', { bead: 'waits', text: 'answered' }), thread: null };
  const asks = { ...fact('u', { bead: 'waits', text: 'waits for you' }), thread: null };
  const view = overviewOf([answered, asks], { kindOf: () => null });
  assert.deepEqual(ids(view.waiting), ['u']);
  assert.deepEqual(ids(view.recent), ['t']);
});

test('a row’s line is plain: no Markdown marks, a path cut to its last part, one line', () => {
  const said = '**Done.** I changed `src/renderer/app.ts` and `/Users/someone/work/mozel/src/main/app.ts`.\n\n## Not tried\n- the real T3 Code';
  assert.equal(glanceLine(said), 'Done. I changed src/renderer/app.ts and app.ts.');
  assert.equal(glanceLine(said, true), 'the real T3 Code');
  assert.equal(glanceLine('Run ~/work/mozel/scripts/x.sh?'), 'Run x.sh?');
  assert.equal(glanceLine('```\ncode\n```'), '');
  assert.ok(glanceLine('a '.repeat(80)).endsWith('…'));
  assert.ok(glanceLine('a '.repeat(80)).length <= 90);
});
