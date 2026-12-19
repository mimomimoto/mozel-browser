// What needs the user (shared/inbox-count.ts): the count the "needs you" filter and the Dock's badge show. Only
// conversations the right sidebar lists count, and only those that wait on an action; an unread answer needs none;
// settled, asleep and unlisted ones never count; the badge is the highest count an open window told.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { dockBadge, inboxKind, waitingOn, waitList } from '../src/shared/inbox-count.ts';
import type { OrcaBot, OrcaBotsView } from '../src/shared/orca-bots.ts';

const NOW = 1_000_000;
const thread = (id: string, over: Partial<ThreadSummary> = {}): ThreadSummary =>
  ({ id, title: id, status: 'idle', waiting: 0, unseen: false, ask: null, askAt: null, failed: null, lastSaid: '', settled: null, snooze: null, updatedAt: 1, cwd: '/x', ...over }) as unknown as ThreadSummary;

test('an approval, a question, a failure and an unread answer wait; a seen one, a working one and a quiet one do not', () => {
  assert.equal(inboxKind(thread('a', { ask: { kind: 'permission' } as ThreadSummary['ask'], waiting: 1 }), NOW), 'approval');
  assert.equal(inboxKind(thread('b', { ask: { kind: 'question' } as ThreadSummary['ask'], waiting: 1 }), NOW), 'question');
  assert.equal(inboxKind(thread('c', { failed: 'boom' as unknown as ThreadSummary['failed'] }), NOW), 'failed');
  assert.equal(inboxKind(thread('d', { unseen: true, lastSaid: 'Done.' }), NOW), 'done');
  assert.equal(inboxKind(thread('e', { unseen: false, lastSaid: 'Done.' }), NOW), null);
  assert.equal(inboxKind(thread('f', { unseen: true, lastSaid: 'Half', status: 'working' }), NOW), null);
  assert.equal(inboxKind(thread('g'), NOW), null);
});

test('settled and asleep conversations wait for nobody, whatever they hold', () => {
  assert.equal(inboxKind(thread('a', { unseen: true, lastSaid: 'Done.', settled: 5 as unknown as ThreadSummary['settled'] }), NOW), null);
  assert.equal(inboxKind(thread('b', { ask: { kind: 'permission' } as ThreadSummary['ask'], waiting: 1, snooze: NOW + 60_000 }), NOW), null);
  assert.equal(inboxKind(thread('c', { unseen: true, lastSaid: 'Done.', snooze: NOW - 1 }), NOW), 'done');
});

test('only what the right sidebar lists and needs an action counts: an unread answer, a sub-agent, a helper ask, a quick chat do not', () => {
  const threads = [
    thread('listed', { unseen: true, lastSaid: 'Hello.' }),
    thread('stopped', { failed: 'boom' as unknown as ThreadSummary['failed'] }),
    thread('asks', { ask: { kind: 'permission' } as ThreadSummary['ask'], waiting: 1 }),
    ...Array.from({ length: 158 }, (_, n) => thread(`thread:subagent:${n}`, { unseen: true, lastSaid: `Helper ${n} is done.` })),
    thread('helper', { title: 'Mozel asks: a summary', unseen: true, lastSaid: 'A summary.' }),
    thread('quick', { unseen: true, lastSaid: 'Hi.' }),
  ];
  const listed = new Set(['listed', 'stopped', 'asks']);
  // The unread answer needs no action: only the failure and the approval count.
  assert.deepEqual(waitingOn(threads, listed, NOW).map(({ thread: one }) => one.id).sort(), ['asks', 'stopped']);
  // Answered, the approval leaves; resumed, the failure does.
  threads[1] = thread('stopped');
  threads[2] = thread('asks', { status: 'working' });
  assert.equal(waitingOn(threads, listed, NOW).length, 0);
  // Before the sidebar has drawn its rows nothing is held back (the Dock is not told then); unread answers still not.
  threads[1] = thread('stopped', { failed: 'boom' as unknown as ThreadSummary['failed'] });
  assert.equal(waitingOn(threads, null, NOW).length, 1);
});

test('the Dock badge is the highest count an open window told, and nothing once none waits', () => {
  assert.equal(dockBadge([]), 0);
  assert.equal(dockBadge([0, 0]), 0);
  assert.equal(dockBadge([2, 3]), 3);
  assert.equal(dockBadge(new Map([[1, 4]]).values()), 4);
});

test('one list: Orca bots that wait are in it with what they wait on, their chats are theirs, and the count is all of it', () => {
  const bot = (id: string, needsYou: number): OrcaBot =>
    ({ id, name: id, avatar: { kind: 'mascot', id: 'O1', letter: id[0]!, colour: '#b3dbf4' }, paused: false, homeSessionId: `home-${id}`, needsYou, chats: [], firstRun: false }) as unknown as OrcaBot;
  const view: OrcaBotsView = { on: true, enabled: true, bots: [bot('scout', 1), bot('critic', 0), bot('scribe', 2)], groups: [] };
  const threads = [
    thread('listed', { ask: { kind: 'question' } as ThreadSummary['ask'], waiting: 1 }),
    // The Home Chat of Scout asks: it is Scout's wait, not a conversation of its own.
    thread('orca-home-scout', { ask: { kind: 'permission', title: 'Write', detail: '', choices: [] } as unknown as ThreadSummary['ask'], waiting: 1 }),
  ];
  const listed = new Set(['listed', 'orca-home-scout']);
  const list = waitList(threads, listed, view, NOW);
  assert.deepEqual(list.conversations.map(({ thread: one }) => one.id), ['listed']);
  assert.deepEqual(list.bots.map(({ bot: one, now }) => [one.id, now.waits]), [['scout', 2], ['scribe', 2]]);
  assert.equal(list.count, 5);
  // Bots off (Orca unlinked or its switch off): none of them, and the chat is nobody's.
  assert.equal(waitList(threads, listed, { ...view, on: false }, NOW).count, 2);
});
