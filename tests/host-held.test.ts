// Work a host still runs after a run ended (a sub-agent, a background command it waits on, a monitor): every host's
// own client shows such a conversation at work, and so must Mozel. What each host's words are read as, how a sidebar
// line works from them, and how a followed thread is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldStatus } from '../src/shared/agent-hosts.ts';
import { newThread, reduceThread, type AgentThread } from '../src/shared/agent.ts';
import { orcaHeld, lineOfStatus } from '../src/shared/orca-shell.ts';
import { lineOf as t3Line, summaryOfLine, t3Held } from '../src/shared/t3-shell.ts';

test('T3: work holds the thread as T3 says (a sub-agent or a background task always, a command or monitor only when awaited)', () => {
  assert.equal(t3Held([{ kind: 'subagent', taskId: 'a' }], 'idle'), 'Waiting on a subagent');
  assert.equal(t3Held([{ kind: 'command', taskId: 'a', command: 'npm run dev' }], 'idle'), null);
  assert.equal(t3Held([{ kind: 'command', taskId: 'a', command: 'npm run release', awaited: true }], 'idle'), 'Waiting · npm run release');
  assert.equal(t3Held([{ kind: 'monitor', taskId: 'a', description: 'the build', awaited: true }], 'idle'), 'Waiting · the build');
  assert.equal(t3Held([{ kind: 'subagent', taskId: 'a' }, { kind: 'subagent', taskId: 'b' }], 'idle'), 'Waiting on 2 subagents');
  assert.equal(t3Held([{ kind: 'subagent', taskId: 'a' }, { kind: 'background_task', taskId: 'b' }], 'idle'), 'Waiting on 2 tasks');
  assert.equal(t3Held([{ kind: 'subagent', taskId: 'a' }], 'failed'), null);
  assert.equal(t3Held(undefined, 'idle'), null);
});

test('T3: a thread whose run ended works in the sidebar while T3 waits on what it left; a queued run works too', () => {
  const shell = { id: 'th1', projectId: 'p', title: 'A thread', status: 'idle', activityRunStatus: null, pendingRuntimeRequest: null, latestRunCompletedAt: '2026-11-27T01:00:00.000Z' };
  const resting = summaryOfLine(t3Line(shell, 'active')!, '/x');
  assert.equal(resting.status, 'idle');
  const held = summaryOfLine(t3Line({ ...shell, pendingBackgroundTasks: [{ kind: 'command', taskId: 't', command: 'npm run release', awaited: true }] }, 'active')!, '/x');
  assert.equal(held.status, 'working');
  assert.equal(held.statusText, 'Waiting · npm run release');
  assert.equal(held.unseen, false);
  // A command left running and not waited on (a dev server) does not hold it, as in T3.
  assert.equal(summaryOfLine(t3Line({ ...shell, pendingBackgroundTasks: [{ kind: 'command', taskId: 't', command: 'npm run dev' }] }, 'active')!, '/x').status, 'idle');
  // A blocking question still asks first.
  const asks = summaryOfLine(t3Line({ ...shell, pendingRuntimeRequest: { id: 'r', kind: 'user_input', blocking: true, createdAt: '2026-11-27T01:00:00.000Z' }, pendingBackgroundTasks: [{ kind: 'subagent', taskId: 's' }] }, 'active')!, '/x');
  assert.equal(asks.status, 'waiting');
  assert.equal(summaryOfLine(t3Line({ ...shell, status: 'queued' }, 'active')!, '/x').status, 'working');
});

test('Orca: live children (not done, not idle) after the turn keep the chat at work: sub-agents waited on, shells running', () => {
  assert.equal(orcaHeld({ children: [] }), null);
  assert.equal(orcaHeld({ children: [{ kind: 'agent', state: 'working' }] }), 'Waiting on a subagent');
  assert.equal(orcaHeld({ children: [{ kind: 'agent', state: 'working' }, { kind: 'agent', state: 'waiting' }] }), 'Waiting on 2 subagents');
  assert.equal(orcaHeld({ children: [{ kind: 'agent', state: 'done' }, { kind: 'shell', state: 'working' }] }), 'Background work running');
  assert.equal(orcaHeld({ children: [{ kind: 'agent', state: 'idle' }] }), null);
  assert.equal(orcaHeld({ children: [], backgroundTasks: { state: 'monitoring', incomplete: true } }), 'Background work running');
  const idle = lineOfStatus({ sessionId: 's1', status: 'idle', children: [{ kind: 'agent', state: 'working' }] }, new Map())!;
  assert.equal(idle.held, 'Waiting on a subagent');
  assert.equal(summaryOfLine(idle, '/x').status, 'working');
  // While its own turn works, the turn says it.
  assert.equal(lineOfStatus({ sessionId: 's1', status: 'working', children: [{ kind: 'agent', state: 'working' }] }, new Map())!.held, null);
});

const ended = (): AgentThread => {
  let thread = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/x', title: 'A thread', access: 'full' }, 0);
  thread = reduceThread(thread, { type: 'turn-started', turn: 'r1', at: 1, before: null }, 1);
  return reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 2 } as never, 2);
};

test('a followed thread is told to work while the host waits, with its words, and to rest when the wait is over', () => {
  let thread = ended();
  assert.equal(thread.status, 'idle');
  const work = heldStatus(thread, 'Waiting on a subagent', null);
  assert.deepEqual(work, { type: 'status', status: 'working', text: 'Waiting on a subagent' });
  thread = reduceThread(thread, work, 3);
  assert.equal(thread.status, 'working');
  assert.equal(thread.statusText, 'Waiting on a subagent');
  // Nothing changed: nothing to tell.
  assert.equal(heldStatus(thread, 'Waiting on a subagent', 'Waiting on a subagent'), null);
  // New words for the same wait.
  assert.deepEqual(heldStatus(thread, 'Waiting on 2 subagents', 'Waiting on a subagent'), { type: 'status', status: 'working', text: 'Waiting on 2 subagents' });
  // Over: rest again.
  assert.deepEqual(heldStatus(thread, null, 'Waiting on a subagent'), { type: 'status', status: 'idle' });
  // A working status Mozel did not set this way is left alone.
  assert.equal(heldStatus(thread, null, null), null);
});

test('nothing is told while a turn runs or the user is asked: the turn and the question say it', () => {
  let thread = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/x', title: 'A thread', access: 'full' }, 0);
  thread = reduceThread(thread, { type: 'turn-started', turn: 'r1', at: 1, before: null }, 1);
  assert.equal(heldStatus(thread, 'Waiting on a subagent', null), null);
  assert.equal(heldStatus({ ...ended(), status: 'waiting' }, 'Waiting on a subagent', null), null);
  assert.equal(heldStatus({ ...ended(), status: 'failed' }, 'Waiting on a subagent', null), null);
});
