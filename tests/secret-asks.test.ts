import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SecretAsks } from '../src/main/agent/secret-asks.ts';
import type { SecretAsk } from '../src/shared/agent.ts';

const rig = (options: { waitMs?: number } = {}) => {
  const dir = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-secrets-'))), 'agent-secrets');
  const told: Array<[string, SecretAsk[]]> = [];
  const asks = new SecretAsks({ dir, told: (threadId, list) => told.push([threadId, list]), ...(options.waitMs ? { waitMs: options.waitMs } : {}) });
  return { dir, told, asks };
};
const THREAD = '0f8a2c3e-1111-4222-8333-944455556666';

test('a secret given: written for its owner only, the agent told the path and never the value, the card gone', async () => {
  const { dir, told, asks } = rig();
  const reply = asks.ask(THREAD, 'DEMO_API_KEY', 'For the demo server.');
  assert.deepEqual(asks.pending(THREAD).map((ask) => [ask.name, ask.why]), [['DEMO_API_KEY', 'For the demo server.']]);
  assert.equal(told.at(-1)?.[1].length, 1);
  await asks.answer(THREAD, asks.pending(THREAD)[0]!.id, 'not-a-real-value-42');
  const said = await reply;
  const file = path.join(dir, THREAD, 'DEMO_API_KEY');
  assert.ok(said.includes(file), 'the path is told');
  assert.ok(!said.includes('not-a-real-value-42'), 'the value is not');
  assert.equal(readFileSync(file, 'utf8'), 'not-a-real-value-42');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.deepEqual(asks.pending(THREAD), []);
  assert.deepEqual(told.at(-1), [THREAD, []]);
});

test('declined, left unanswered, asked twice, badly named: told so, and nothing written', async () => {
  const { dir, asks } = rig({ waitMs: 40 });
  const declined = asks.ask(THREAD, 'ONE', 'x');
  await assert.rejects(asks.ask(THREAD, 'ONE', 'again'), /asked for already/);
  await assert.rejects(asks.ask(THREAD, 'not a name', 'x'), /capitals, digits and underscores/);
  await assert.rejects(asks.ask('../../etc', 'ONE', 'x'), /Unknown conversation/);
  await asks.answer(THREAD, asks.pending(THREAD)[0]!.id, null);
  assert.match(await declined, /declined to give ONE/);
  assert.match(await asks.ask(THREAD, 'TWO', 'x'), /did not answer within/);
  await assert.rejects(asks.answer(THREAD, 'gone', 'v'), /no longer open/);
  assert.equal(existsSync(path.join(dir, THREAD)), false);
});

test('a conversation that goes takes its open requests and its files with it; files older than a day are swept', async () => {
  const { dir, asks } = rig();
  const first = asks.ask(THREAD, 'KEPT', 'x');
  await asks.answer(THREAD, asks.pending(THREAD)[0]!.id, 'v1');
  await first;
  const open = asks.ask(THREAD, 'OPEN', 'x');
  await asks.gone(THREAD);
  assert.match(await open, /closed/);
  assert.equal(existsSync(path.join(dir, THREAD)), false);
  // The sweep: a file of two days ago goes, one of now stays.
  const other = '1f8a2c3e-1111-4222-8333-944455556666';
  mkdirSync(path.join(dir, other), { recursive: true });
  writeFileSync(path.join(dir, other, 'OLD'), 'v');
  writeFileSync(path.join(dir, other, 'NEW'), 'v');
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(path.join(dir, other, 'OLD'), twoDaysAgo, twoDaysAgo);
  await asks.sweep();
  assert.deepEqual([existsSync(path.join(dir, other, 'OLD')), existsSync(path.join(dir, other, 'NEW'))], [false, true]);
});
