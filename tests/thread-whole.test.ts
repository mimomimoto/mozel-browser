// A long conversation read whole: many events at once make the thread that one by one would (shared/agent.ts
// `reduceThreadAll`), T3's older pages are told once after the last of them, and what T3 leaves out of a call (what a
// command printed, what a tool answered, what an edit changed) is kept once it was read, however often all is told again
// (shared/t3-thread.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, reduceThreadAll, threadInParts, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { streamOf } from './t3-fixtures.ts';

const NOW = 1_800_000_000_000;
const blank = (): AgentThread => newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/p', title: '', access: 'full' }, NOW);
const oneByOne = (events: AgentEvent[], from = blank()): AgentThread => events.reduce((thread, event) => reduceThread(thread, event, NOW), from);

/** `turns` turns, each a question, three calls and an answer, with now and then an event about an earlier turn. */
function story(turns: number, seed: number): AgentEvent[] {
  const events: AgentEvent[] = [];
  let r = seed;
  const roll = (n: number): number => (r = (r * 1_103_515_245 + 12_345) & 0x7fffffff) % n;
  for (let t = 0; t < turns; t += 1) {
    events.push({ type: 'turn-started', turn: `r${t}`, at: NOW + t, before: null }, { type: 'user', id: `u${t}`, text: `Question ${t}`, images: [], at: NOW + t });
    for (let k = 0; k < 3; k += 1) {
      events.push({ type: 'tool', id: `c${t}.${k}`, name: 'Command', tool: 'command', title: `step ${k}`, detail: `step ${k}`, path: null, parent: null, at: NOW });
      if (roll(4) > 0) events.push({ type: 'tool-done', id: `c${t}.${k}`, status: 'done', output: `out ${k}`, diff: null, exitCode: 0, at: NOW });
    }
    events.push({ type: 'text', id: `m${t}`, text: `Answer ${t}`, append: false, done: roll(2) === 0, parent: null });
    if (roll(12) > 0) events.push({ type: 'turn-ended', status: 'completed', error: null, usage: { input: 1, output: 2, cached: 0 }, cost: null, at: NOW + t });
    if (roll(3) === 0) events.push({ type: 'checkpoint', turn: `r${roll(t + 1)}`, after: null, files: 2 });
    if (roll(6) === 0) events.push({ type: 'tool-done', id: `c${roll(t + 1)}.1`, status: 'failed', output: 'late', diff: null, exitCode: 1, at: NOW });
    if (roll(7) === 0) events.push({ type: 'user', id: `u${roll(t + 1)}`, text: 'Said again', images: [], at: NOW, sender: 'agent' });
    if (roll(9) === 0) events.push({ type: 'notice', id: `n${t}`, level: 'info', text: 'Compacted' });
  }
  return events;
}

test('many events at once make what they make one by one, also where one is about an earlier turn', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const events = story(3 + (seed % 25), seed);
    assert.deepEqual(reduceThreadAll(blank(), events, NOW), oneByOne(events), `seed ${seed}`);
    // From the middle of a conversation too.
    const half = oneByOne(events.slice(0, events.length >> 1));
    assert.deepEqual(reduceThreadAll(half, events.slice(events.length >> 1), NOW), oneByOne(events), `seed ${seed}, from half`);
  }
});

/** A T3 projection of `runs` runs, each a message, a command, a tool, an edit and an answer, as T3 sends them on the wire. */
function projection(runs: number): { thread: Record<string, unknown>; runs: unknown[]; messages: unknown[]; turnItems: unknown[] } {
  const at = (n: number): string => new Date(NOW + n * 60_000).toISOString();
  const list = Array.from({ length: runs }, (_, i) => i + 1);
  const item = (n: number, k: number, fields: Record<string, unknown>): Record<string, unknown> => ({ id: `i${n}.${k}`, runId: `run${n}`, ordinal: n * 1_000_000 + k, status: 'completed', startedAt: at(n), completedAt: at(n), ...fields });
  return {
    thread: { id: 'x', title: 'Long' },
    runs: list.map((n) => ({ id: `run${n}`, ordinal: n, status: 'completed', userMessageId: `msg${n}`, requestedAt: at(n), startedAt: at(n), completedAt: at(n) })),
    messages: list.map((n) => ({ id: `msg${n}`, runId: `run${n}`, role: 'user', text: `Question ${n}`, createdAt: at(n) })),
    turnItems: list.flatMap((n) => [
      item(n, 1, { type: 'user_message', messageId: `msg${n}`, text: `Question ${n}` }),
      item(n, 2, { type: 'command_execution', input: 'npm test', exitCode: 0, outputOmitted: true }),
      item(n, 3, { type: 'dynamic_tool', toolName: 'mcp__docs__find', input: { q: 'a…' }, outputOmitted: true }),
      item(n, 4, { type: 'file_change', fileName: '/p/a.ts' }),
      item(n, 5, { type: 'assistant_message', messageId: `ans${n}`, text: `Answer ${n}` }),
    ]),
  };
}
const calls = (thread: AgentThread, turn: string) => thread.entries.flatMap((entry) => (entry.kind === 'tool' && entry.turn === turn ? [entry] : []));

test('T3 leaves what a call printed, answered or changed out: the call says so, and is whole once it was read', () => {
  const t3 = new T3Thread();
  let thread = reduceThreadAll(blank(), t3.snapshot(projection(3), 1), NOW);
  assert.deepEqual(calls(thread, 'run3').map((call) => [call.tool, call.left, call.output, call.diff]), [['command', true, '', ''], ['mcp', true, '', ''], ['edit', true, '', '']]);
  // Of the last run the commands are read by themselves; all of them for a file.
  assert.deepEqual(t3.withheldNow(), ['i3.2']);
  assert.equal(t3.withheldItems().length, 9);
  const take = (item: Record<string, unknown>): void => {
    thread = reduceThreadAll(thread, t3.whole(item), NOW);
  };
  const [command, tool, edit] = calls(thread, 'run3');
  assert.deepEqual([command, tool, edit].map((call) => t3.withheldItem(call!.id)), ['i3.2', 'i3.3', 'i3.4']);
  take({ id: 'i3.2', type: 'command_execution', status: 'completed', input: 'npm test', output: 'Listening on http://localhost:5173/', exitCode: 0 });
  take({ id: 'i3.3', type: 'dynamic_tool', status: 'completed', toolName: 'mcp__docs__find', input: { q: 'a much longer question' }, output: { found: 2 } });
  take({ id: 'i3.4', type: 'file_change', status: 'completed', fileName: '/p/a.ts', diffStr: '@@ -1 +1 @@\n-a\n+b' });
  const whole = (): unknown => calls(thread, 'run3').map((call) => [call.status, call.left, call.output.slice(0, 12), call.diff]);
  const expected = [['done', undefined, 'Listening on', ''], ['done', undefined, '{\n  "found":', ''], ['done', undefined, '', '@@ -1 +1 @@\n-a\n+b']];
  assert.deepEqual(whole(), expected);
  assert.match(calls(thread, 'run3')[1]!.detail, /a much longer question/);
  assert.equal(t3.withheldItem(command!.id), null);
  // Told again from the start (older pages came in), what was read is still there.
  thread = reduceThreadAll(blank(), t3.again(), NOW);
  assert.deepEqual(whole(), expected);
  assert.deepEqual(calls(thread, 'run1').map((call) => call.left), [true, true, true]);
});

test('an edit T3 has no diff of is not asked for twice', () => {
  const t3 = new T3Thread();
  let thread = reduceThreadAll(blank(), t3.snapshot(projection(1), 1), NOW);
  thread = reduceThreadAll(thread, t3.whole({ id: 'i1.4', type: 'file_change', status: 'completed', fileName: '/p/a.ts' }), NOW);
  assert.deepEqual([calls(thread, 'run1')[2]!.left, t3.withheldItems()], [undefined, ['i1.2', 'i1.3']]);
});

test('told again a run at a time and taken in as it comes, a thread is what it is told at once', () => {
  const t3 = new T3Thread();
  t3.snapshot(projection(12), 1);
  const at = reduceThreadAll(blank(), t3.again(), NOW);
  const pieces = threadInParts(blank());
  let count = 0;
  for (const events of t3.retold()) {
    count += 1;
    pieces.take(events, NOW);
  }
  assert.ok(count >= 12, `in ${count} pieces`);
  assert.deepEqual(pieces.whole(), at);
});

test('older pages come before what is there, whatever order they are kept in', () => {
  const all = projection(30);
  const t3 = new T3Thread();
  t3.snapshot({ ...all, runs: all.runs.slice(20), messages: all.messages.slice(20), turnItems: all.turnItems.slice(100) }, 1);
  t3.addHistory(all.turnItems.slice(50, 100).map((item, position) => ({ position, visibility: 'local', item })));
  t3.addHistory(all.turnItems.slice(0, 50).map((item, position) => ({ position, visibility: 'local', item })));
  const thread = reduceThreadAll(blank(), t3.again(), NOW);
  assert.deepEqual(thread.turns.map((turn) => turn.id), Array.from({ length: 30 }, (_, i) => `run${i + 1}`));
  assert.deepEqual(thread.entries.filter((entry) => entry.kind === 'user').map((entry) => (entry.kind === 'user' ? entry.text : '')), Array.from({ length: 30 }, (_, i) => `Question ${i + 1}`));
  assert.equal(thread.turns.every((turn) => turn.status === 'completed'), true);
});

test('an older turn, whose run T3 leaves out of its pages, lasts from its first item to its last', () => {
  const at = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();
  const item = (k: number, from: number, to: number, fields: Record<string, unknown>): Record<string, unknown> => ({ id: `i${k}`, runId: 'run1', ordinal: 1_000_000 + k, status: 'completed', startedAt: at(from), completedAt: at(to), ...fields });
  const t3 = new T3Thread();
  t3.snapshot({ thread: { id: 'x', title: 'Long' }, runs: [], messages: [], turnItems: [] }, 1);
  t3.addHistory([item(1, 0, 0, { type: 'user_message', messageId: 'm1', text: 'Build it' }), item(2, 5, 240, { type: 'command_execution', input: 'npm test', exitCode: 0 }), item(3, 241, 250, { type: 'assistant_message', messageId: 'a1', text: 'Built' })].map((one, position) => ({ position, visibility: 'local', item: one })));
  const [turn] = reduceThreadAll(blank(), t3.again(), NOW).turns;
  assert.deepEqual([turn?.startedAt, turn?.endedAt], [NOW, NOW + 250_000]);
});

test('a message that waits in the queue names its pictures', () => {
  const t3 = new T3Thread();
  const at = new Date(NOW).toISOString();
  const thread = reduceThreadAll(blank(), t3.snapshot({
    thread: { id: 'x', title: 'Busy' },
    runs: [{ id: 'run1', ordinal: 1, status: 'running', userMessageId: 'm1', requestedAt: at, startedAt: at }, { id: 'run2', ordinal: 2, status: 'queued', queuePosition: 1, userMessageId: 'm2', requestedAt: at }],
    messages: [{ id: 'm2', role: 'user', text: 'Then look at this', attachments: [{ type: 'image', id: 'pic-1', name: 'a.png' }], createdAt: at }],
    turnItems: [],
  }, 1), NOW);
  assert.deepEqual(thread.queue.map((queued) => [queued.text, queued.images]), [['Then look at this', ['pic-1']]]);
});

test('T3’s recorded conversations come out the same both ways', () => {
  for (const name of ['run-one', 'run-two', 'run3', 'question', 'plan', 'long']) {
    const t3 = new T3Thread();
    const events: AgentEvent[] = [];
    for (const value of streamOf(name, 'orchestration.subscribeThread')) {
      const item = value as Record<string, unknown>;
      if (item['kind'] === 'snapshot') events.push(...t3.snapshot(item['projection'], Number(item['snapshotSequence'] ?? 0)));
      else events.push(...t3.take(value));
    }
    assert.ok(events.length > 0, name);
    assert.deepEqual(reduceThreadAll(blank(), events, NOW), oneByOne(events), name);
  }
});
