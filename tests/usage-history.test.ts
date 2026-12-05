// What every conversation used, by day, model and project (shared/agent.ts `usageHistory`), and the words of tokens.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, overLimit, parseTokens, reduceThread, threadFromRecord, tokensUsed, tokenWords, usageHistory, type AgentTurn } from '../src/shared/agent.ts';

const at = (day: number, hour = 12): number => new Date(2026, 10, day, hour, 0, 0, 0).getTime();
const turn = (startedAt: number, input: number, output: number, cost: number | null): AgentTurn => ({ id: `t${startedAt}${input}`, startedAt, endedAt: startedAt, status: 'completed', error: null, usage: { input, output, cached: 0 }, cost, before: null, after: null, files: null, anchor: null });

test('the turns of every conversation add up by day (the last fourteen, oldest first), and by model and by project over the same days, cost only where it was said', () => {
  const history = usageHistory(
    [
      { model: 'opus', runningModel: null, cwd: '/work/atlas', turns: [turn(at(18), 1000, 200, 0.5), turn(at(17), 300, 100, 0.25)] },
      { model: null, runningModel: 'gpt-5', cwd: '/work/wt/atlas-x', project: '/work/atlas', turns: [turn(at(18), 2000, 0, null), { ...turn(at(18), 0, 0, null), usage: null }] },
      { model: 'opus', runningModel: null, cwd: '/work/beta', turns: [turn(at(1), 50, 50, 0.1)] },
    ],
    at(18, 20),
  );
  assert.equal(history.days.length, 14);
  assert.deepEqual(history.days.at(-1), { day: '2026-11-18', tokens: 3200, cost: 0.5, turns: 2 });
  assert.deepEqual(history.days.at(-2), { day: '2026-11-17', tokens: 400, cost: 0.25, turns: 1 });
  assert.equal(history.days[0]!.day, '2026-11-05');
  // (The turn of the 1st is before the fourteen days: in no table either.)
  assert.deepEqual(history.models, [
    { name: 'gpt-5', tokens: 2000, cost: null, turns: 1 },
    { name: 'opus', tokens: 1600, cost: 0.75, turns: 2 },
  ]);
  assert.deepEqual(history.projects.map((row) => [row.name, row.tokens]), [['atlas', 3600]]);
});

test('tokens said and read: 1.2M, 12.3k; a limit of 2M or 500k; used and over its limit', () => {
  assert.deepEqual([tokenWords(1_234_567), tokenWords(12_345), tokenWords(2_000_000), tokenWords(999)], ['1.2M', '12.3k', '2M', '999']);
  assert.deepEqual(['2M', '500k', '1.5m', '750,000', '12', 'lots', ''].map(parseTokens), [2_000_000, 500_000, 1_500_000, 750_000, null, null, null]);
  const thread = { turns: [turn(at(18), 600, 400, null)], tokenLimit: 1000 };
  assert.equal(tokensUsed(thread), 1000);
  assert.equal(overLimit(thread), true);
  assert.equal(overLimit({ ...thread, tokenLimit: null }), false);
  assert.equal(overLimit({ ...thread, tokenLimit: 1001 }), false);
});

test('each turn keeps the model it ran on, and is counted under it after the model changed', () => {
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work/atlas', title: 'A task', access: 'supervised' }, 1);
  // The first turn begins before the agent has said its model: it takes the one the session says.
  thread = reduceThread(thread, { type: 'turn-started', turn: 'a', at: 10, before: null }, 10);
  assert.equal(thread.turns[0]!.model, undefined);
  thread = reduceThread(thread, { type: 'session', sessionRef: 's', model: 'claude-sonnet' }, 11);
  assert.equal(thread.turns[0]!.model, 'claude-sonnet');
  thread = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: { input: 100, output: 0, cached: 0 }, cost: null, at: 12 }, 12);
  // The user picks another: the next turn runs on it; the first keeps its own.
  thread = { ...thread, model: 'opus' };
  thread = reduceThread(thread, { type: 'turn-started', turn: 'b', at: at(18), before: null }, at(18));
  thread = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: { input: 40, output: 0, cached: 0 }, cost: null, at: at(18) }, at(18));
  assert.deepEqual(thread.turns.map((one) => one.model), ['claude-sonnet', 'opus']);
  const first = { ...thread.turns[0]!, startedAt: at(17) };
  const history = usageHistory([{ ...thread, turns: [first, thread.turns[1]!] }], at(18, 20));
  assert.deepEqual(history.models.map((row) => [row.name, row.tokens]), [['claude-sonnet', 100], ['opus', 40]]);
  // Read back from the saved conversation.
  const back = threadFromRecord(JSON.parse(JSON.stringify(thread)), at(18, 21));
  assert.deepEqual(back?.turns.map((one) => one.model), ['claude-sonnet', 'opus']);
});
