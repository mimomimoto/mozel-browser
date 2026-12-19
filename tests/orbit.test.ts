// What turns round an agent's figure (renderer/store.ts orbitIn, shared/agent.ts summaryOf's
// helpers): what it asked for that runs now, one level below it. Its children at work, in the tint of their place among
// its children, and the helpers its own turn runs; a child's children and helpers turn round the child, never its lead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { helpersBehind, newThread, reduceThread, summaryOf, type AgentEvent, type AgentThread, type ThreadSummary } from '../src/shared/agent.ts';
import type { Task } from '../src/shared/tasks.ts';
import { orbitIn, type UiState } from '../src/renderer/store.ts';

function turnWith(events: AgentEvent[]): AgentThread {
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  let clock = 10;
  for (const event of [{ type: 'turn-started', turn: 'turn-1', at: 11, before: 'aaa' } as AgentEvent, { type: 'user', id: 'u1', text: 'Go', images: [], at: 12 } as AgentEvent, ...events]) {
    clock += 1;
    thread = reduceThread(thread, event, clock);
  }
  return thread;
}
const helper = (id: string, parent: string | null = null): AgentEvent => ({ type: 'tool', id, name: 'Task', tool: 'agent', title: `Look ${id}`, detail: '', path: null, parent, at: 20 });

test('a conversation counts the helpers its turn runs now: its own, not theirs, not the ones done, none once it rests', () => {
  const thread = turnWith([
    helper('h1'),
    helper('h2'),
    // A helper's own helper is the helper's.
    helper('h3', 'h1'),
    helper('h4'),
    { type: 'tool-done', id: 'h4', status: 'done', output: 'found it', diff: null, exitCode: null, at: 25 },
    // A command is not a helper.
    { type: 'tool', id: 'c1', name: 'Bash', tool: 'command', title: 'ls', detail: 'ls', path: null, parent: null, at: 26 },
  ]);
  assert.equal(summaryOf(thread).helpers, 2);
  const rested = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 40 }, 41);
  assert.equal(summaryOf(rested).helpers, 0);
});

test('a helper Claude Code keeps at work in the background counts until its task ends, through the end of the turn', () => {
  // The call answers "launched" at once and the turn ends; the task's start made the call stoppable, its end will not.
  const thread = turnWith([
    helper('bg1'),
    { type: 'tool-stoppable', id: 'bg1', stoppable: true },
    { type: 'tool-done', id: 'bg1', status: 'done', output: 'Async agent launched successfully.', diff: null, exitCode: null, at: 22 },
  ]);
  assert.equal(summaryOf(thread).helpers, 1);
  const rested = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 30 }, 31);
  assert.equal(summaryOf(rested).helpers, 1, 'the turn rested, the helper still works');
  assert.equal(helpersBehind(rested), 1);
  const ended = reduceThread(rested, { type: 'tool-stoppable', id: 'bg1', stoppable: false }, 50);
  assert.equal(summaryOf(ended).helpers, 0);
  assert.equal(helpersBehind(ended), 0);
});

let made = 0;
const task = (id: string, parent: string | null): Task => ({ id, threadId: `t-${id}`, parent, askedBy: null, createdAt: (made += 1), archivedAt: null, phase: 'ready', error: null, outcome: null, repository: true, sessionId: null }) as unknown as Task;
const line = (id: string, status: ThreadSummary['status'], helpers = 0): ThreadSummary => ({ id: `t-${id}`, status, helpers, waiting: 0, unseen: false, failed: null, doing: '' }) as unknown as ThreadSummary;
const state = (tasks: Task[], threads: ThreadSummary[]): Pick<UiState, 'sessions' | 'threads' | 'attention' | 'taskChanges' | 'tasks'> => ({ sessions: [], threads, attention: [], taskChanges: {}, tasks });

test('round a figure turn its children at work, each in the tint of its place among them, then its own helpers', () => {
  const lead = task('lead', null);
  const first = task('a', 't-lead');
  const second = task('b', 't-lead');
  const third = task('c', 't-lead');
  const grandchild = task('g', 't-a');
  const now = state(
    [lead, first, second, third, grandchild],
    [line('lead', 'working', 2), line('a', 'working', 1), line('b', 'idle'), line('c', 'working'), line('g', 'working')],
  );
  // The first and the third child work (places 0 and 2); the second rests. The lead's two helpers follow.
  assert.deepEqual(orbitIn(now, lead), [{ kind: 'maker', kid: 0 }, { kind: 'maker', kid: 2 }, { kind: 'finder' }, { kind: 'finder' }]);
  // The first child's own child and helper turn round it, not round the lead.
  assert.deepEqual(orbitIn(now, first), [{ kind: 'maker', kid: 0 }, { kind: 'finder' }]);
  // A child put away does not turn; a task without a conversation has nothing round it.
  const archived = state([lead, { ...first, archivedAt: 5 }], [line('lead', 'idle'), line('a', 'working')]);
  assert.deepEqual(orbitIn(archived, lead), []);
  assert.deepEqual(orbitIn(now, { ...lead, threadId: null }), []);
});

test('three cells stand beside a lead\'s ball at most; the rest are counted, makers kept first', async () => {
  const { orbitShown } = await import('../src/renderer/lib/pixel-ball.ts');
  const marks = (makers: number, finders: number) => [...Array.from({ length: finders }, () => ({ kind: 'finder' as const })), ...Array.from({ length: makers }, (_, kid) => ({ kind: 'maker' as const, kid }))];
  const kinds = (result: ReturnType<typeof orbitShown>) => [result.shown.map((mark) => mark.kind[0]).join(''), result.more];
  assert.deepEqual(kinds(orbitShown(marks(1, 2))), ['mff', 0]);
  assert.deepEqual(kinds(orbitShown(marks(2, 4))), ['mmf', 3]);
  assert.deepEqual(kinds(orbitShown(marks(7, 0))), ['mmm', 4]);
  assert.deepEqual(kinds(orbitShown([])), ['', 0]);
});
