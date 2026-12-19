// A task named by its agent: what is asked, what an answer may hold, when a branch may take a new
// name (shared/task-names.ts), and when the asking happens and what it may change (main/task-names.ts).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { TaskNames } from '../src/main/task-names.ts';
import type { AgentThread } from '../src/shared/agent.ts';
import { branchKept, nameFrom, namePrompt, renamedBranch } from '../src/shared/task-names.ts';
import type { Task } from '../src/shared/tasks.ts';

const ID = '3f9a2c1e-0000-4000-8000-000000000000';

test('what the agent is asked holds the first words and the answer, cut', () => {
  const prompt = namePrompt('ログイン画面のタイムアウトを直して', 'I raised the timeout to 30 s.');
  assert.match(prompt, /^Name this conversation/);
  assert.match(prompt, /in the language the user wrote in/);
  assert.ok(prompt.includes('ログイン画面のタイムアウトを直して'));
  assert.ok(prompt.includes('I raised the timeout to 30 s.'));
  assert.ok(namePrompt('x'.repeat(9000), '').length < 4000);
});

test('an answer gives one line of title and the branch’s words, or says why it gives none', () => {
  assert.deepEqual(nameFrom({ title: '  “ログインのタイムアウト修正。” ', branch: 'Fix Login Timeout' }), { title: 'ログインのタイムアウト修正', branch: 'fix-login-timeout' });
  assert.deepEqual(nameFrom({ title: 'Rename\nthe parser.', branch: 'rename_the parser module now please ok' }), { title: 'Rename the parser', branch: 'rename-the-parser-module-now' });
  // No letters for a branch: the title alone.
  assert.deepEqual(nameFrom({ title: 'Tidy', branch: 'ブランチ' }), { title: 'Tidy', branch: null });
  assert.deepEqual(nameFrom({ title: 'Tidy', branch: '' }), { title: 'Tidy', branch: null });
  assert.equal((nameFrom({ title: 'x'.repeat(200), branch: 'a' }) as { title: string }).title.length, 80);
  for (const bad of [null, 'Tidy', [], { title: '' }, { title: '  "" ' }, { branch: 'a' }]) assert.equal(typeof nameFrom(bad), 'string');
});

test('a branch keeps its first word and the task’s six letters', () => {
  assert.equal(renamedBranch('mozel/write-notes-md-3f9a2c', 'fix-login-timeout', ID), 'mozel/fix-login-timeout-3f9a2c');
  assert.equal(renamedBranch('team/x-3f9a2c', 'a-b', ID), 'team/a-b-3f9a2c');
});

test('only a branch Mozel made for the task, never pushed, with nothing on it, takes a new name', () => {
  const task = { id: ID, isolation: 'worktree' as const, branch: 'mozel/write-notes-3f9a2c', pull: null, outcome: null, archivedAt: null };
  const none: Array<Pick<Task, 'id' | 'stackedOn' | 'base' | 'archivedAt'>> = [];
  assert.equal(branchKept(task, none, false), null);
  assert.match(branchKept(task, none, true)!, /pushed/);
  assert.match(branchKept({ ...task, isolation: 'local', branch: null }, none, false)!, /own checkout/);
  assert.match(branchKept({ ...task, branch: 'feature/login' }, none, false)!, /not one Mozel made/);
  assert.match(branchKept({ ...task, branch: 'mozel/write-notes-aaaaaa' }, none, false)!, /not one Mozel made/);
  assert.match(branchKept({ ...task, pull: { number: 1 } as Task['pull'] }, none, false)!, /pull request/);
  assert.match(branchKept({ ...task, outcome: { how: 'merged' } as Task['outcome'] }, none, false)!, /landed/);
  assert.match(branchKept(task, [{ id: 'b', stackedOn: ID, base: null, archivedAt: null }], false)!, /stands on/);
  assert.match(branchKept(task, [{ id: 'b', stackedOn: null, base: task.branch, archivedAt: null }], false)!, /stands on/);
  // One put away no longer counts.
  assert.equal(branchKept(task, [{ id: 'b', stackedOn: ID, base: null, archivedAt: 5 }], false), null);
});

// ----- the asking ---------------------------------------------------------------------------------------------------

function thread(turns: Array<'completed' | 'failed' | 'running'>): AgentThread {
  return {
    id: 'th1',
    turns: turns.map((status, i) => ({ id: `t${i}`, status })),
    entries: [
      { kind: 'user', id: 'u0', turn: 't0', text: 'Fix the login timeout', at: 1 },
      { kind: 'text', id: 'a0', turn: 't0', parent: null, text: 'Raised it to 30 s.' },
    ],
  } as unknown as AgentThread;
}

function rig(over: { task?: Partial<Task>; turns?: Array<'completed' | 'failed' | 'running'>; answer?: unknown; on?: boolean; rebranch?: boolean } = {}) {
  const task = { id: ID, threadId: 'th1', title: 'Fix the login timeout', named: undefined, askedBy: null, archivedAt: null, branch: 'mozel/fix-the-login-timeout-3f9a2c', ...over.task } as Task;
  const asked: string[] = [];
  const retitled: string[] = [];
  const rebranched: string[] = [];
  // Asked through the host of Mozel's own AI (`via`), never a program of this Mac.
  const via = (ask: { prompt: string }): Promise<unknown> => {
    asked.push(ask.prompt);
    return Promise.resolve('answer' in over ? over.answer : { title: 'ログインのタイムアウト', branch: 'login-timeout' });
  };
  const names = new TaskNames({
    dir: mkdtempSync(path.join(os.tmpdir(), 'mozel-names-')),
    on: () => over.on ?? true,
    task: () => task,
    thread: () => thread(over.turns ?? ['completed']),
    agent: () => Promise.resolve({ driver: 'claude', model: 'haiku', via }),
    retitle: (_id, title) => {
      retitled.push(title);
      task.title = title;
      task.named = 'agent';
    },
    rebranch: (_id, to) => {
      rebranched.push(to);
      return Promise.resolve(over.rebranch ?? true);
    },
  });
  return { names, task, asked, retitled, rebranched };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test('after its first turn a task is named by its agent, its branch too', async () => {
  const { names, asked, retitled, rebranched } = rig();
  names.turnEnded(ID);
  await settle();
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes('Fix the login timeout') && asked[0]!.includes('Raised it to 30 s.'));
  assert.deepEqual(retitled, ['ログインのタイムアウト']);
  assert.deepEqual(rebranched, ['mozel/login-timeout-3f9a2c']);
  // Once: the next turn asks nothing.
  names.turnEnded(ID);
  await settle();
  assert.equal(asked.length, 1);
});

test('nothing is asked for a task the user named, a lead gave, Settings turned off, or after the first turn', async () => {
  for (const over of [{ task: { named: 'you' as const } }, { task: { askedBy: 'lead' } }, { on: false }, { turns: ['completed', 'completed'] as Array<'completed'> }, { turns: ['failed'] as Array<'failed'> }, { task: { threadId: null } }]) {
    const { names, asked } = rig(over);
    names.turnEnded(ID);
    await settle();
    assert.equal(asked.length, 0, JSON.stringify(over));
  }
});

test('asked again from the menu, over a name of the user’s; an answer without a name changes nothing', async () => {
  const mine = rig({ task: { named: 'you' }, turns: ['completed', 'completed'] });
  assert.deepEqual(await mine.names.again(ID), { title: 'ログインのタイムアウト', branch: 'mozel/login-timeout-3f9a2c' });
  assert.deepEqual(mine.retitled, ['ログインのタイムアウト']);
  // A branch that may no longer move keeps its name, and the answer says so.
  const kept = rig({ rebranch: false });
  assert.deepEqual(await kept.names.again(ID), { title: 'ログインのタイムアウト', branch: null });
  const empty = rig({ answer: { title: '', branch: 'x' } });
  await assert.rejects(empty.names.again(ID), /no title/);
  assert.deepEqual(empty.retitled, []);
});

test('a name the user gave while the agent was asked stays', async () => {
  const { names, task, retitled } = rig();
  names.turnEnded(ID);
  task.named = 'you';
  task.title = 'Mine';
  await settle();
  assert.deepEqual(retitled, []);
  assert.equal(task.title, 'Mine');
});
