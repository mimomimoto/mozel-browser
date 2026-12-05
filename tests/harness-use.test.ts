// Agent setup's counts and tokens (stage 2; shared/harness-use.ts): read from Mozel's own record of a project's
// conversations, a fixture of threads here with each kind of use: a skill loaded (named by the call, or only in an
// older record's detail line), a sub-agent started (with its type, and without), an MCP server's tool called, a call
// refused, `/name` typed (and Mozel's own words that are not), turns with their tokens.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callUses, newThread, reduceThread, threadFromRecord, type AgentThread, type Entry, type ToolEntry } from '../src/shared/agent.ts';
import type { HarnessMap } from '../src/shared/harness.ts';
import { placeOf } from '../src/shared/harness-place.ts';
import { factsOf, inRange, neverUsed, partUses, tokenStats, useOf, USE_THREADS_MAX, useWords, type HarnessUse } from '../src/shared/harness-use.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

const tool = (id: string, name: string, at: number, extra: Partial<ToolEntry> = {}): ToolEntry => ({ kind: 'tool', id, turn: 't', name, tool: name === 'Task' ? 'agent' : name.startsWith('mcp__') ? 'mcp' : 'other', title: name, detail: '', status: 'done', output: '', diff: '', path: null, exitCode: null, startedAt: at, endedAt: at + 1, parent: null, ...extra });
const user = (id: string, text: string, at: number, origin?: 'goal'): Entry => ({ kind: 'user', id, turn: 't', text, images: [], at, ...(origin ? { origin } : {}) });

function thread(id: string, at: number, entries: Entry[], turns: Array<[number, number, number]> = [], context: AgentThread['context'] = null, driver: AgentThread['driver'] = 'claude'): Pick<AgentThread, 'id' | 'title' | 'driver' | 'entries' | 'turns' | 'context'> {
  return {
    id,
    title: id,
    driver,
    entries,
    context,
    turns: turns.map(([input, output, cached], index) => ({ id: `${id}-t${index}`, startedAt: at + index * 1000, endedAt: at + index * 1000 + 500, status: 'completed', error: null, usage: { input, output, cached }, cost: null, before: null, after: null, files: null, anchor: null })),
  };
}

const old = thread(
  'old',
  NOW - 30 * DAY,
  [
    user('u1', '/ship now', NOW - 30 * DAY),
    tool('k1', 'Skill', NOW - 30 * DAY, { detail: '{"skill":"ui-craft"}' }),
    tool('a1', 'Task', NOW - 30 * DAY),
    tool('m1', 'mcp__docs__search', NOW - 30 * DAY),
  ],
  [[1000, 200, 0], [3000, 400, 0]],
  { used: 40_000, window: 200_000 },
);
const recent = thread(
  'recent',
  NOW - DAY,
  [
    user('u2', 'Fix the parser', NOW - DAY),
    user('u3', '/ship', NOW - DAY, 'goal'),
    tool('k2', 'Skill', NOW - DAY, { uses: 'release-check' }),
    tool('k3', 'Skill', NOW - DAY, { uses: 'release-check' }),
    tool('a2', 'Task', NOW - DAY, { uses: 'reviewer' }),
    tool('m2', 'mcp__docs__search', NOW - DAY),
    tool('m3', 'mcp__docs__fetch', NOW - DAY, { status: 'denied' }),
    tool('r1', 'Read', NOW - DAY),
  ],
  [[5000, 600, 15_000]],
  { used: 90_000, window: 200_000 },
);

function sampleMap(): HarnessMap {
  const part = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, origin: 'project' as const, path: id, bytes: 1, detail: id, editable: false, mark: null, ...extra });
  const agent = (name: string) => ({ id: `/p/.claude/agents/${name}.md`, name, origin: 'project' as const, path: `/p/.claude/agents/${name}.md`, bytes: 1, description: '', tools: [], skills: [], model: null, tokens: 5, rules: [], ruleTotal: 0 });
  return {
    threadId: 't',
    driver: 'claude',
    cwd: '/p',
    root: '/p',
    known: true,
    canAsk: true,
    readAt: 1,
    layers: [
      { kind: 'instructions', when: 'start', sum: '', parts: [part('/p/CLAUDE.md', 'p/CLAUDE.md', { tokens: 40 })] },
      { kind: 'skills', when: 'used', sum: '', parts: [part('s1', 'release-check', { tokens: 10 }), part('s2', 'ui-craft', { tokens: 8 }), part('s3', 'unused-skill', { tokens: 6 })] },
      { kind: 'mcp', when: 'start', sum: '', parts: [part('v1', 'docs · HTTP'), part('v2', 'Mozel · HTTP')] },
      { kind: 'hooks', when: 'event', sum: '', parts: [part('h1', 'guard.sh')] },
      { kind: 'leaves', when: 'always', sum: '', parts: [part('mozel-access', 'Ask first')] },
    ],
    commands: [part('c1', '/ship'), part('c2', '/never')],
    subagents: [agent('reviewer'), agent('tester')],
  };
}

test('a thread’s facts: skills, sub-agents, MCP calls, refusals and `/name` typed, from Mozel’s own entries', () => {
  const budget = { left: 100 };
  const facts = factsOf(recent, budget);
  assert.deepEqual(
    facts.uses.map((one) => [one.kind, one.name]),
    [
      ['skill', 'release-check'],
      ['skill', 'release-check'],
      ['agent', 'reviewer'],
      ['mcp', 'docs'],
    ],
  );
  assert.equal(budget.left, 92);
  // Mozel's own words for a goal are no `/name` typed; a refused call is a refusal, not a call.
  assert.deepEqual(facts.denied, [NOW - DAY]);
  // An older record: the skill from the call's detail line, and a Task call that names no type.
  assert.deepEqual(factsOf(old, { left: 100 }).uses.map((one) => [one.kind, one.name]), [['slash', 'ship'], ['skill', 'ui-craft'], ['agent', null], ['mcp', 'docs']]);
  // The budget stops the reading.
  assert.equal(factsOf(recent, { left: 3 }).uses.length, 1);
});

test('the newest conversations first, at most so many; a range of the last one, seven days, or all', () => {
  // A conversation that never ran a turn (its first message held) is no session: it would date Jan 1 and make every part "never used".
  assert.deepEqual(useOf([old, recent, thread('held', NOW, [user('h1', '/ship', NOW)], [])], NOW).threads.map((one) => one.id), ['recent', 'old']);
  const use = useOf([old, recent], NOW);
  assert.deepEqual(use.threads.map((one) => one.id), ['recent', 'old']);
  assert.equal(use.cut, false);
  const many = useOf(Array.from({ length: USE_THREADS_MAX + 5 }, (_, index) => thread(`t${index}`, index * 1000, [], [[1, 1, 0]])), NOW);
  assert.deepEqual([many.threads.length, many.cut, many.threads[0]!.id], [USE_THREADS_MAX, true, `t${USE_THREADS_MAX + 4}`]);
  assert.deepEqual(inRange(use, 'last').map((one) => one.id), ['recent']);
  assert.deepEqual(inRange(use, 'week').map((one) => one.id), ['recent']);
  assert.deepEqual(inRange(use, 'all').map((one) => one.id), ['recent', 'old']);
});

test('each part’s count with its verb; never used apart from not in the record; a sub-agent unknown while calls do not name theirs', () => {
  const view = placeOf(sampleMap());
  const use: HarnessUse = useOf([old, recent], NOW);
  const all = partUses(view, inRange(use, 'all'));
  const said = (id: string) => useWords(all.get(id));
  assert.equal(said('s1'), 'loaded twice · 1 session');
  assert.equal(said('s2'), 'loaded once · 1 session');
  assert.equal(said('s3'), 'never loaded');
  assert.equal(said('c1'), 'typed once · 1 session');
  assert.equal(said('c2'), 'never typed');
  assert.equal(said('v1'), 'called twice · 2 sessions');
  assert.equal(said('v2'), 'never called');
  assert.equal(said('h1'), 'not in the record');
  assert.equal(said('mozel-access'), 'not in the record');
  assert.equal(said('/p/CLAUDE.md'), '');
  assert.equal(said('agent:/p/.claude/agents/reviewer.md'), 'started once · 1 session');
  // The older thread's Task call names no type: tester may have been started there, so it is not said "never".
  assert.deepEqual(all.get('agent:/p/.claude/agents/tester.md'), { none: true, why: '1 call in the record does not name its sub-agent' });
  // In the last seven days every call names its type: tester was never started.
  const week = partUses(view, inRange(use, 'week'));
  assert.equal(useWords(week.get('agent:/p/.claude/agents/tester.md')), 'never started');
  assert.equal(useWords(week.get('s2')), 'never loaded');
  assert.deepEqual(neverUsed(week).sort(), ['agent:/p/.claude/agents/tester.md', 'c1', 'c2', 's2', 's3', 'v2'].sort());
});

test('tokens: medians per session and per turn, the cache’s share as each program reports it, the largest context, uses by verb', () => {
  const stats = tokenStats(inRange(useOf([old, recent], NOW), 'all'));
  assert.deepEqual(stats.session, { input: 4500, output: 600 });
  assert.deepEqual(stats.turn, { input: 3000, output: 400 });
  // Claude Code: what came from the cache stands beside what went in.
  assert.equal(stats.cached, 15_000 / (9000 + 15_000));
  assert.deepEqual(stats.context, { used: 90_000, window: 200_000 });
  assert.deepEqual([stats.sessions, stats.turns, stats.denied], [2, 3, 1]);
  assert.deepEqual(stats.verbs, [{ verb: 'loaded', n: 3 }, { verb: 'typed', n: 1 }, { verb: 'called', n: 2 }, { verb: 'started', n: 2 }]);
  // Codex: the cache's share is within what went in.
  const codex = tokenStats([factsOf(thread('c', NOW, [], [[10_000, 100, 4000]], null, 'codex'), { left: 10 })]);
  assert.equal(codex.cached, 0.4);
  // Nothing reported: nothing said.
  assert.deepEqual([tokenStats([]).session, tokenStats([]).cached, tokenStats([]).context], [null, null, null]);
});

test('a call names its sub-agent or skill; the name is kept through a renaming and in the record on disk', () => {
  assert.equal(callUses('Task', { subagent_type: 'Explore', description: 'x' }), 'Explore');
  assert.equal(callUses('Agent', { subagent_type: 'reviewer' }), 'reviewer');
  assert.equal(callUses('Skill', { skill: 'release-check' }), 'release-check');
  assert.equal(callUses('Skill', { command: '/pdf' }), 'pdf');
  assert.equal(callUses('Read', { file_path: '/x' }), null);
  assert.equal(callUses('Task', { subagent_type: 'two words' }), null);
  let t = newThread({ id: 'th', presetId: 'p', driver: 'claude', cwd: '/p', title: 'x', access: 'supervised' }, 1);
  t = reduceThread(t, { type: 'turn-started', turn: 'turn-1', at: 2, before: null }, 2);
  t = reduceThread(t, { type: 'tool', id: 'a', name: 'Task', tool: 'agent', title: 'Task', detail: '', path: null, parent: null, at: 3, uses: 'reviewer' }, 3);
  // Named again when its input is whole: the name stays.
  t = reduceThread(t, { type: 'tool', id: 'a', name: 'Task', tool: 'agent', title: 'Look into it', detail: 'Read it', path: null, parent: null, at: 4 }, 4);
  const entry = t.entries.find((one) => one.id === 'a') as ToolEntry;
  assert.equal(entry.uses, 'reviewer');
  const back = threadFromRecord(JSON.parse(JSON.stringify(t)), 5)!;
  assert.equal((back.entries.find((one) => one.id === 'a') as ToolEntry).uses, 'reviewer');
  const bad = threadFromRecord(JSON.parse(JSON.stringify({ ...t, entries: t.entries.map((one) => (one.id === 'a' ? { ...one, uses: 'not a name!' } : one)) })), 5)!;
  assert.equal((bad.entries.find((one) => one.id === 'a') as ToolEntry).uses, undefined);
});
