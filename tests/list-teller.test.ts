// What the windows are told of the conversations (main/app/list-teller.ts) and what of it a sidebar's list draws
// (renderer/lib/list-facts.ts, shared/thread-rows.ts): an agent at work changes its words several times a second, and no
// row shows them, so main gathers them and the list is not built again for them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { Task } from '../src/shared/tasks.ts';
import type { PtySessionInfo } from '../src/shared/ipc.ts';
import { ListTeller, WORDS_MS } from '../src/main/app/list-teller.ts';
import { sameThreadRows } from '../src/shared/thread-rows.ts';
import { sameList } from '../src/renderer/lib/list-facts.ts';
import { Store, type UiState } from '../src/renderer/store.ts';

const thread = (patch: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: 't3-a', title: 'A', presetId: 't3', driver: 'claude', cwd: '/p', status: 'working', statusText: '', ask: null, waiting: 0, askAt: null, failed: null, unseen: false,
  doing: 'npm test', lastSaid: 'I am', workingSince: 1, helpers: 0, queued: 0, snooze: null, settled: null, limited: null, updatedAt: 1, ...patch,
});

test('a row of a conversation at work is the same whatever it says; at rest, or when it asks, it is not', () => {
  assert.ok(sameThreadRows([thread()], [thread({ lastSaid: 'I am at it', doing: 'npm run build', updatedAt: 9 })]));
  assert.ok(!sameThreadRows([thread()], [thread({ status: 'idle' })]));
  assert.ok(!sameThreadRows([thread()], [thread({ waiting: 1, askAt: 5 })]));
  assert.ok(!sameThreadRows([thread()], [thread({ title: 'B' })]));
  // At rest its last words are what its row says.
  assert.ok(!sameThreadRows([thread({ status: 'idle' })], [thread({ status: 'idle', lastSaid: 'Done.' })]));
  assert.ok(!sameThreadRows([thread()], [thread(), thread({ id: 't3-b' })]));
});

test('the windows hear of a change of state at once, of words alone at most every 300 ms, and never the same twice', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const said: ThreadSummary[][] = [];
  const teller = new ListTeller((channel, payload) => {
    assert.equal(channel, 'agents:update');
    said.push(payload as ThreadSummary[]);
  });
  teller.threads([thread()]);
  assert.equal(said.length, 1);
  teller.threads([thread()]);
  assert.equal(said.length, 1, 'the same list is not told again');
  for (let i = 0; i < 20; i += 1) {
    teller.threads([thread({ lastSaid: `word ${i}` })]);
    t.mock.timers.tick(10);
  }
  assert.equal(said.length, 1, 'words wait');
  teller.threads([thread({ lastSaid: 'word 20', waiting: 1, askAt: 7 })]);
  assert.equal(said.length, 2, 'a question does not');
  assert.equal(said[1]![0]!.waiting, 1);
  teller.threads([thread({ lastSaid: 'word 21', waiting: 1, askAt: 7 })]);
  t.mock.timers.tick(WORDS_MS - 1);
  teller.threads([thread({ lastSaid: 'word 22', waiting: 1, askAt: 7 })]);
  assert.equal(said.length, 2);
  t.mock.timers.tick(1);
  assert.equal(said.length, 3, 'the newest words are told when their time has come');
  assert.equal(said[2]![0]!.lastSaid, 'word 22');
  t.mock.timers.tick(WORDS_MS * 3);
  assert.equal(said.length, 3, 'and nothing after them');
  // Words that came back to what was told before their time are not told at all.
  teller.threads([thread({ lastSaid: 'other', waiting: 1, askAt: 7 })]);
  teller.threads([thread({ lastSaid: 'word 22', waiting: 1, askAt: 7 })]);
  t.mock.timers.tick(WORDS_MS * 3);
  assert.equal(said.length, 3);
});

test('the tasks are told when they changed', () => {
  let told = 0;
  const teller = new ListTeller(() => (told += 1));
  const task = { id: 'a', title: 'A' } as Task;
  teller.tasks([task]);
  teller.tasks([{ ...task }]);
  assert.equal(told, 1);
  teller.tasks([{ ...task, title: 'B' }]);
  assert.equal(told, 2);
});

test('a sidebar’s list: what a row shows makes it draw again, what the window keeps for other parts does not', () => {
  const session = (patch: Partial<PtySessionInfo> = {}): PtySessionInfo => ({ id: 's', status: 'running', lastLine: 'a', tail: ['a'], lastOutputAt: 1, title: 'zsh', ...patch }) as PtySessionInfo;
  const base: UiState = { ...new Store().state, threads: [thread()], sessions: [session()] };
  const same = (patch: Partial<UiState>, reading = false): boolean => sameList(base, { ...base, ...patch }, reading);
  assert.ok(same({ hoverUrl: 'https://example.com', toast: 'Saved', downloadsOpen: true }));
  assert.ok(same({ threads: [thread({ lastSaid: 'more' })] }));
  assert.ok(same({ sessions: [session({ lastLine: 'b', tail: ['a', 'b'], lastOutputAt: 2 })] }));
  assert.ok(!same({ sessions: [session({ status: 'idle' })] }));
  assert.ok(!same({ threads: [thread({ status: 'idle' })] }));
  assert.ok(!same({ attention: ['s'] }));
  // Its own shape and the window's panels are not in it; the bot whose page covers the stage is marked in the right one.
  assert.ok(same({ projectsVisible: !base.projectsVisible, sidebarPeek: true, panel: 'settings' }));
  assert.ok(!same({ panel: 'bot', botPage: { kind: 'bot', id: 'b' } }));
  // Narrowed by words, the list reads what they say and print.
  assert.ok(!same({ threads: [thread({ lastSaid: 'more' })] }, true));
  assert.ok(!same({ sessions: [session({ lastLine: 'b' })] }, true));
});
