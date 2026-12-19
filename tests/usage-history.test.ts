// The model each turn ran on, and the words of tokens.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, overLimit, parseTokens, reduceThread, threadFromRecord, tokensUsed, tokenWords, type AgentTurn } from '../src/shared/agent.ts';

const at = (day: number, hour = 12): number => new Date(2026, 10, day, hour, 0, 0, 0).getTime();
const turn = (startedAt: number, input: number, output: number, cost: number | null): AgentTurn => ({ id: `t${startedAt}${input}`, startedAt, endedAt: startedAt, status: 'completed', error: null, usage: { input, output, cached: 0 }, cost, before: null, after: null, files: null, anchor: null });

test('tokens said and read: 1.2M, 12.3k; a limit of 2M or 500k; used and over its limit', () => {
  assert.deepEqual([tokenWords(1_234_567), tokenWords(12_345), tokenWords(2_000_000), tokenWords(999)], ['1.2M', '12.3k', '2M', '999']);
  assert.deepEqual(['2M', '500k', '1.5m', '750,000', '12', 'lots', ''].map(parseTokens), [2_000_000, 500_000, 1_500_000, 750_000, null, null, null]);
  const thread = { turns: [turn(at(18), 600, 400, null)], tokenLimit: 1000 };
  assert.equal(tokensUsed(thread), 1000);
  assert.equal(overLimit(thread), true);
  assert.equal(overLimit({ ...thread, tokenLimit: null }), false);
  assert.equal(overLimit({ ...thread, tokenLimit: 1001 }), false);
});

test('each turn keeps the model it ran on, also after the model changed', () => {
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
  const back = threadFromRecord(JSON.parse(JSON.stringify(thread)), at(18, 21));
  assert.deepEqual(back?.turns.map((one) => one.model), ['claude-sonnet', 'opus']);
});
