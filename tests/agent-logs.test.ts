// The folder and time of each session, from the agents' own session logs (shared/agent-logs.ts, main/agent-logs.ts):
// small synthetic logs in the programs' real formats (tests/fixtures/agent-logs/; no real content), in a temporary home
// folder, never the user's.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { copilotCwdOf, qwenCwdOf } from '../src/shared/agent-logs.ts';
import { AgentLogs } from '../src/main/agent-logs.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'agent-logs');
const NOW = Date.now();
/** A fixture's text with relative times (`T-2H`, `T-30M`) turned into timestamps before now. */
const timed = (name: string): string =>
  readFileSync(path.join(FIXTURES, name), 'utf8').replace(/T-(\d+)([HM])/g, (_all, n: string, unit: string) => new Date(NOW - Number(n) * (unit === 'H' ? 3_600_000 : 60_000)).toISOString());
const tempHome = (prefix: string): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
/** Sets a file's last change to `ago` milliseconds before now. */
const aged = (file: string, ago: number): void => utimesSync(file, new Date(NOW - ago), new Date(NOW - ago));

test('a line gives its folder and nothing else: Qwen Code’s record, Copilot CLI’s session start; other lines give nothing', () => {
  const qwen = timed('qwen-session.jsonl').trim().split('\n');
  assert.equal(qwenCwdOf(qwen[0]!), '/work/qwen-place');
  assert.equal(qwenCwdOf('not json'), '');
  assert.equal(qwenCwdOf('{"cwd":3}'), '');
  const copilot = timed('copilot-events.jsonl').trim().split('\n');
  assert.equal(copilotCwdOf(copilot[0]!), '/work/copilot-place');
  assert.deepEqual(copilot.slice(1).map((line) => copilotCwdOf(line)), copilot.slice(1).map(() => ''));
  assert.equal(copilotCwdOf('{"type":"session.start"}'), '');
});

test('Gemini CLI’s, Qwen Code’s and Copilot CLI’s sessions: each session’s folder and its file’s time, counted per folder', async () => {
  const dir = tempHome('mozel-logs-gq-');
  const gemini = path.join(dir, '.gemini');
  // A project in the current layout (a short id with its `.project_root`) and one in the older layout (the folder's hash, in the registry).
  mkdirSync(path.join(gemini, 'tmp', 'stars', 'chats'), { recursive: true });
  writeFileSync(path.join(gemini, 'tmp', 'stars', '.project_root'), '/work/stars');
  const stars = path.join(gemini, 'tmp', 'stars', 'chats', 'session-2026-12-04T10-00-3a8ed00a.jsonl');
  writeFileSync(stars, timed('gemini-session.jsonl'));
  aged(stars, 2 * 3_600_000);
  writeFileSync(path.join(gemini, 'tmp', 'stars', 'logs.json'), '[{"message":"synthetic"}]');
  const hash = createHash('sha256').update('/work/old').digest('hex');
  mkdirSync(path.join(gemini, 'tmp', hash, 'chats'), { recursive: true });
  const old = path.join(gemini, 'tmp', hash, 'chats', 'session-old.json');
  writeFileSync(old, timed('gemini-older.json'));
  aged(old, 5 * 3_600_000);
  writeFileSync(path.join(gemini, 'projects.json'), JSON.stringify({ projects: { '/work/stars': 'stars', '/work/old': 'old' } }));
  const qwenDir = path.join(dir, '.qwen', 'projects', '-work-qwen-place', 'chats');
  mkdirSync(qwenDir, { recursive: true });
  for (const [name, ago] of [['q-session-1.jsonl', 3_600_000], ['q-session-2.jsonl', 600_000]] as const) {
    writeFileSync(path.join(qwenDir, name), timed('qwen-session.jsonl'));
    aged(path.join(qwenDir, name), ago);
  }
  const copilot = path.join(dir, '.copilot', 'session-state', 'cop-session-1', 'events.jsonl');
  mkdirSync(path.dirname(copilot), { recursive: true });
  writeFileSync(copilot, timed('copilot-events.jsonl'));
  aged(copilot, 30 * 60_000);
  // A session untouched for longer than a month is not looked at.
  const stale = path.join(dir, '.copilot', 'session-state', 'cop-stale', 'events.jsonl');
  mkdirSync(path.dirname(stale), { recursive: true });
  writeFileSync(stale, timed('copilot-events.jsonl').replace('/work/copilot-place', '/work/stale'));
  aged(stale, 40 * 86_400_000);
  const logs = new AgentLogs({ home: () => dir });
  assert.deepEqual((await logs.read()).providers, ['gemini', 'qwen', 'copilot']);
  const places = await logs.workedIn(NOW - 86_400_000);
  const near = (at: number, ago: number): boolean => Math.abs(at - (NOW - ago)) < 5_000;
  assert.deepEqual(places.map((one) => [one.provider, one.cwd, one.sessions]), [
    ['qwen', '/work/qwen-place', 2],
    ['copilot', '/work/copilot-place', 1],
    ['gemini', '/work/stars', 1],
    ['gemini', '/work/old', 1],
  ]);
  assert.ok(near(places[0]!.at, 600_000) && near(places[1]!.at, 30 * 60_000) && near(places[2]!.at, 2 * 3_600_000));
  // A window that leaves the older ones out.
  assert.deepEqual((await logs.workedIn(NOW - 3 * 3_600_000)).map((one) => one.cwd), ['/work/qwen-place', '/work/copilot-place', '/work/stars']);
  // Nothing of the lines but the folder is kept: no figure, no model, no words.
  assert.doesNotMatch(JSON.stringify(places), /synthetic|qwen3|sonnet|gemini-3|token/);
});

test('a session whose folder is not written yet waits; once its line ends, the folder is found', async () => {
  const dir = tempHome('mozel-logs-grow-');
  const qwenDir = path.join(dir, '.qwen', 'projects', '-work-late', 'chats');
  mkdirSync(qwenDir, { recursive: true });
  const file = path.join(qwenDir, 'q-late.jsonl');
  const line = timed('qwen-session.jsonl').split('\n')[0]!.replace('/work/qwen-place', '/work/late');
  writeFileSync(file, line.slice(0, 40));
  const logs = new AgentLogs({ home: () => dir });
  await logs.read();
  assert.deepEqual(await logs.workedIn(NOW - 86_400_000), []);
  appendFileSync(file, `${line.slice(40)}\n`);
  await logs.read();
  assert.deepEqual((await logs.workedIn(NOW - 86_400_000)).map((one) => [one.provider, one.cwd, one.sessions]), [['qwen', '/work/late', 1]]);
});

test('no home (a test’s `none`), or no logs: no provider is found and no folder offered', async () => {
  const none = new AgentLogs({ home: () => null });
  assert.deepEqual(await none.read(), { providers: [] });
  const logs = new AgentLogs({ home: () => tempHome('mozel-logs-empty-') });
  assert.deepEqual((await logs.read()).providers, []);
  assert.deepEqual(await logs.workedIn(0), []);
});

/** A database in OpenCode's format (the columns its reader queries, plus a value of each kind it must never take). */
function openCodeDb(file: string, shape: 'v2' | 'v1' | 'other'): DatabaseSync {
  const db = new DatabaseSync(file);
  if (shape === 'v2') {
    db.exec('CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)');
    db.exec('CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)');
  } else if (shape === 'v1') {
    db.exec('CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)');
    db.exec('CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)');
  } else {
    db.exec('CREATE TABLE notes (id text PRIMARY KEY, data text NOT NULL)');
  }
  return db;
}

test('OpenCode’s database: each session’s folder and its last update (its newest message’s), asked of the session table alone', async () => {
  const dir = tempHome('mozel-logs-oc-');
  const data = path.join(dir, '.local', 'share', 'opencode');
  mkdirSync(data, { recursive: true });
  const db = openCodeDb(path.join(data, 'opencode.db'), 'v2');
  const session = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  session.run('ses_1', 'p', 'slug', '/work/opencode-place', 'synthetic title', '2.3.0', NOW - 7_200_000, NOW - 7_200_000);
  session.run('ses_2', 'p', 'slug', '/work/opencode-place', 'synthetic title', '2.3.0', NOW - 9_000_000, NOW - 9_000_000);
  session.run('ses_old', 'p', 'slug', '/work/opencode-gone', 'synthetic title', '2.3.0', NOW - 40 * 86_400_000, NOW - 40 * 86_400_000);
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_1', 'ses_1', 'assistant', 1, NOW - 600_000, NOW - 600_000, JSON.stringify({ text: 'synthetic answer', tokens: { input: 10 } }));
  db.close();
  const logs = new AgentLogs({ home: () => dir });
  assert.deepEqual((await logs.read()).providers, ['opencode']);
  const places = await logs.workedIn(NOW - 86_400_000);
  assert.deepEqual(places.map((one) => [one.provider, one.cwd, one.sessions, one.at]), [['opencode', '/work/opencode-place', 2, NOW - 600_000]]);
  assert.doesNotMatch(JSON.stringify(places), /synthetic|ses_|msg_|token/);
});

test('OpenCode 1.x’s database is read in its own shape; one of a shape not known gives nothing and throws nothing', async () => {
  const dir = tempHome('mozel-logs-oc1-');
  const data = path.join(dir, '.local', 'share', 'opencode');
  mkdirSync(data, { recursive: true });
  const db = openCodeDb(path.join(data, 'opencode.db'), 'v1');
  db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('ses_1', 'p', 'slug', '/work/opencode-old', 'synthetic title', '1.2.0', NOW - 7_200_000, NOW - 3_600_000);
  db.close();
  openCodeDb(path.join(data, 'opencode-other.db'), 'other').close();
  writeFileSync(path.join(data, 'opencode-broken.db'), 'not a database');
  const logs = new AgentLogs({ home: () => dir });
  await logs.read();
  assert.deepEqual((await logs.workedIn(NOW - 86_400_000)).map((one) => [one.cwd, one.at]), [['/work/opencode-old', NOW - 3_600_000]]);
});
