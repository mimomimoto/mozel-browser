// Tokens from the agents' own session logs (shared/agent-logs.ts, main/agent-logs.ts): small synthetic logs in the
// programs' real shapes (tests/fixtures/agent-logs/, built from the keys of Claude Code's and Codex's files and T3
// Code's readers of them; no real content) in a home of the test's own, never the user's.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { claudeUsageOf, codexUsageOf, copilotUsageOf, emptyCodexCarry, emptyCopilotCarry, geminiFileUsage, geminiUsageOf, projectOfFolder, qwenUsageOf } from '../src/shared/agent-logs.ts';
import { AgentLogs } from '../src/main/agent-logs.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'agent-logs');
const NOW = Date.now();
/** A fixture's text with its times (`T-2H`, `T-30M`) made into moments before now. */
const timed = (name: string): string =>
  readFileSync(path.join(FIXTURES, name), 'utf8').replace(/T-(\d+)([HM])/g, (_all, n: string, unit: string) => new Date(NOW - Number(n) * (unit === 'H' ? 3_600_000 : 60_000)).toISOString());

function home(): { dir: string; claude: string; resumed: string; codex: string; older: string } {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-')));
  const projects = path.join(dir, '.claude', 'projects', '-work-atlas');
  const sessions = path.join(dir, '.codex', 'sessions', '2026', '11', '28');
  mkdirSync(projects, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  const files = { claude: path.join(projects, 's-1.jsonl'), resumed: path.join(projects, 's-2.jsonl'), codex: path.join(sessions, 'rollout-new.jsonl'), older: path.join(sessions, 'rollout-old.jsonl') };
  writeFileSync(files.claude, timed('claude-session.jsonl'));
  writeFileSync(files.resumed, timed('claude-resumed.jsonl'));
  writeFileSync(files.codex, timed('codex-rollout.jsonl'));
  writeFileSync(files.older, timed('codex-older.jsonl'));
  return { dir, ...files };
}

const sum = (buckets: Array<{ tokens: number }>): number => buckets.reduce((total, one) => total + one.tokens, 0);
const by = (buckets: Array<{ model: string; tokens: number }>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const one of buckets) out[one.model] = (out[one.model] ?? 0) + one.tokens;
  return out;
};

test('a line of Claude Code’s log: its usage, model, time and folder; a repeated block, a placeholder and a user’s words give nothing more', () => {
  const lines = timed('claude-session.jsonl').trim().split('\n');
  assert.deepEqual(claudeUsageOf(lines[0]!), []);
  const [a] = claudeUsageOf(lines[1]!);
  assert.deepEqual([a!.key, a!.tokens, a!.model, a!.cwd, a!.provider], ['claude:msg_A:req_1', 280, 'claude-opus-5-5', '/work/atlas', 'claude']);
  assert.deepEqual(claudeUsageOf(lines[3]!), []);
  // The advisor's call inside the message is its own, under its model; the tool input's own "usage" key is not read.
  assert.deepEqual(claudeUsageOf(lines[4]!).map((one) => [one.key, one.model, one.tokens]), [['claude:msg_B:req_2', 'claude-opus-5-5', 10], ['claude:msg_B:req_2:advisor:0', 'claude-fable-5', 7]]);
  // Only these fields leave the line: nothing of its words.
  assert.doesNotMatch(JSON.stringify(claudeUsageOf(lines[4]!)), /synthetic|echo|Bash/);
  assert.deepEqual(claudeUsageOf('not json'), []);
});

test('a line of Codex’s log: the request ledger counts once per response, its snapshot not again; an older file counts a snapshot when its total moves', () => {
  const carry = emptyCodexCarry();
  const fresh = timed('codex-rollout.jsonl').trim().split('\n').flatMap((line) => codexUsageOf(line, carry));
  assert.deepEqual(fresh.map((one) => [one.key, one.tokens, one.model, one.cwd]), [['codex:resp_1', 1_500, 'gpt-5.5-codex', '/work/atlas'], ['codex:resp_2', 500, 'gpt-5.5-codex', '/work/atlas']]);
  const old = emptyCodexCarry();
  const older = timed('codex-older.jsonl').trim().split('\n').flatMap((line) => codexUsageOf(line, old));
  assert.deepEqual(older.map((one) => [one.key, one.tokens, one.model, one.cwd]), [[null, 300, 'gpt-5-codex', '/work/harbor'], [null, 200, 'gpt-5-codex', '/work/harbor']]);
  assert.doesNotMatch(JSON.stringify(fresh), /synthetic/);
});

test('a folder’s project: the longest root that holds it (a worktree inside is the project’s), else the folder’s own name', () => {
  const roots = [{ root: '/work/atlas', name: 'Atlas' }, { root: '/work', name: 'All work' }];
  assert.equal(projectOfFolder('/work/atlas/.claude/worktrees/side', roots), 'Atlas');
  assert.equal(projectOfFolder('/work/atlas', roots), 'Atlas');
  assert.equal(projectOfFolder('/work/atlasx', roots), 'All work');
  assert.equal(projectOfFolder('/elsewhere/harbor/', roots), 'harbor');
  assert.equal(projectOfFolder('/elsewhere/harbor/.claude/worktrees/side/src', roots), 'harbor');
  assert.equal(projectOfFolder('', roots), '');
});

test('the logs read whole: every request once across files (a resume’s copy is not counted again), by model and folder', async () => {
  const h = home();
  const logs = new AgentLogs({ home: () => h.dir, file: path.join(h.dir, 'state', 'agent-logs.json') });
  const read = await logs.read();
  assert.deepEqual(read.providers, ['claude', 'codex']);
  assert.equal(read.behind, false);
  const buckets = await logs.since(NOW - 86_400_000);
  assert.deepEqual(by(buckets), { 'claude-opus-5-5': 290, 'claude-fable-5': 7, 'claude-sonnet-5': 1_000, 'gpt-5.5-codex': 2_000, 'gpt-5-codex': 500 });
  assert.equal(sum(buckets), 3_797);
  assert.deepEqual([...new Set(buckets.map((one) => projectOfFolder(one.cwd, [{ root: '/work/atlas', name: 'Atlas' }])))].sort(), ['Atlas', 'harbor']);
  // Read again with nothing new: nothing is read, nothing changes.
  assert.equal((await logs.read()).bytes, 0);
  assert.equal(sum(await logs.since(NOW - 86_400_000)), 3_797);
  await logs.flush();
  // What is kept holds counts, places and hashes: none of the logs' words, folders' names aside.
  const kept = readFileSync(path.join(h.dir, 'state', 'agent-logs.json'), 'utf8');
  assert.doesNotMatch(kept, /synthetic|msg_A|req_1|resp_1|echo/);
});

test('the logs read as they grow: only the new bytes, a line not yet ended waits, a restart goes on from the kept places', async () => {
  const h = home();
  const file = path.join(h.dir, 'state', 'agent-logs.json');
  const logs = new AgentLogs({ home: () => h.dir, file });
  await logs.read();
  const line = timed('claude-resumed.jsonl').split('\n')[1]!.replace('msg_C', 'msg_D').replace('req_3', 'req_4');
  // Half a line (Claude Code still writing it): not read.
  appendFileSync(h.claude, line.slice(0, 40));
  assert.equal((await logs.read()).bytes, 0);
  appendFileSync(h.claude, `${line.slice(40)}\n`);
  const grew = await logs.read();
  assert.equal(grew.bytes, Buffer.byteLength(`${line}\n`));
  assert.equal(sum(await logs.since(NOW - 86_400_000)), 3_797 + 1_000);
  await logs.flush();
  // A new reader of the same profile reads nothing again and has the same counts.
  const again = new AgentLogs({ home: () => h.dir, file });
  assert.equal((await again.read()).bytes, 0);
  assert.equal(sum(await again.since(NOW - 86_400_000)), 4_797);
});

test('a read takes at most its budget and says older logs wait; the next reads catch up to the same counts', async () => {
  const h = home();
  const logs = new AgentLogs({ home: () => h.dir, file: path.join(h.dir, 'state', 'agent-logs.json'), budget: 1_200 });
  let reads = 0;
  let last = await logs.read();
  assert.equal(last.behind, true);
  while (last.behind && reads < 50) {
    last = await logs.read();
    reads += 1;
  }
  assert.equal(last.behind, false);
  assert.equal(sum(await logs.since(NOW - 86_400_000)), 3_797);
});

test('no home (a test’s `none`), or no logs: no provider is found and nothing is read', async () => {
  const none = new AgentLogs({ home: () => null, file: path.join(os.tmpdir(), `mozel-logs-none-${process.pid}.json`) });
  assert.deepEqual(await none.read(), { providers: [], bytes: 0, behind: false });
  const empty = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-empty-')));
  const logs = new AgentLogs({ home: () => empty, file: path.join(empty, 'agent-logs.json') });
  assert.deepEqual((await logs.read()).providers, []);
});

// ----- Gemini CLI, Qwen Code, OpenCode (2026-12-04: every agent CLI's logs on this Mac) -----------------------------------

test('a line of Gemini CLI’s session: a message counts once, when it has tokens; its total, else its parts; nothing of its words', () => {
  const lines = timed('gemini-session.jsonl').trim().split('\n');
  const all = lines.flatMap((line) => geminiUsageOf(line, '/work/stars'));
  // g-msg-1 is written three times (without tokens, with them, with its tool calls): the reader gives each with tokens,
  // the reader of the files counts its key once.
  assert.deepEqual(all.map((one) => [one.key, one.tokens, one.model, one.cwd, one.provider]), [
    ['gemini:g-msg-1', 1_540, 'gemini-3-pro', '/work/stars', 'gemini'],
    ['gemini:g-msg-1', 1_540, 'gemini-3-pro', '/work/stars', 'gemini'],
    ['gemini:g-msg-2', 460, 'gemini-3-flash', '/work/stars', 'gemini'],
  ]);
  assert.doesNotMatch(JSON.stringify(all), /synthetic|read_file/);
  assert.deepEqual(geminiFileUsage(timed('gemini-older.json'), '/work/old').map((one) => [one.key, one.tokens, one.model]), [['gemini:g-old-1', 120, 'gemini-2.5-pro']]);
  assert.deepEqual(geminiUsageOf('{"type":"gemini","tokens":', ''), []);
  assert.deepEqual(geminiFileUsage('{"messages": 3}', ''), []);
});

test('a line of Qwen Code’s session: an assistant record’s usage metadata, its uuid the key; a user’s or the system’s gives nothing', () => {
  const all = timed('qwen-session.jsonl').trim().split('\n').flatMap((line) => qwenUsageOf(line));
  assert.deepEqual(all.map((one) => [one.key, one.tokens, one.model, one.cwd]), [
    ['qwen:q-a-1', 1_000, 'qwen3-coder-plus', '/work/qwen-place'],
    ['qwen:q-a-1', 1_000, 'qwen3-coder-plus', '/work/qwen-place'],
    ['qwen:q-a-2', 200, 'qwen3-coder-plus', '/work/qwen-place'],
  ]);
  assert.doesNotMatch(JSON.stringify(all), /synthetic/);
});

/** A database in OpenCode 2.3's shape (the columns its reader asks for, and a word of each kind it must never take). */
function openCodeDb(file: string, shape: 'v2' | 'v1' | 'other'): DatabaseSync {
  const db = new DatabaseSync(file);
  if (shape === 'v2') {
    db.exec('CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)');
    db.exec('CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)');
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('ses_1', 'p', 'slug', '/work/opencode-place', 'synthetic title', '2.3.0', NOW - 7_200_000, NOW - 3_600_000);
  } else if (shape === 'v1') {
    db.exec('CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)');
    db.exec('CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)');
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('ses_1', 'p', 'slug', '/work/opencode-old', 'synthetic title', '1.2.0', NOW - 7_200_000, NOW - 3_600_000);
  } else {
    db.exec('CREATE TABLE notes (id text PRIMARY KEY, data text NOT NULL)');
  }
  return db;
}

const v2Message = (id: string, at: number, completed: boolean, tokens: Record<string, unknown>): [string, string, string, number, number, number, string] => [
  id,
  'ses_1',
  'assistant',
  at,
  at,
  at,
  JSON.stringify({ time: { created: at, ...(completed ? { completed: at + 1_000 } : {}) }, agent: 'build', model: { id: 'iceman-free', providerID: 'opencode' }, content: [{ type: 'text', text: 'synthetic answer' }], finish: 'stop', cost: 0, tokens }),
];

test('OpenCode’s database: its finished answers’ figures by model and folder, asked of the database; an unfinished one counts when it ends', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-oc-')));
  const data = path.join(dir, '.local', 'share', 'opencode');
  mkdirSync(data, { recursive: true });
  const db = openCodeDb(path.join(data, 'opencode.db'), 'v2');
  const insert = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(...v2Message('msg_1', NOW - 3_600_000, true, { input: 7_578, output: 176, reasoning: 75, cache: { read: 0, write: 0 } }));
  insert.run(...v2Message('msg_2', NOW - 1_800_000, false, { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }));
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_u', 'ses_1', 'user', 0, NOW - 3_700_000, NOW - 3_700_000, JSON.stringify({ time: { created: NOW }, text: 'synthetic question' }));
  const logs = new AgentLogs({ home: () => dir, file: path.join(dir, 'state', 'agent-logs.json') });
  const read = await logs.read();
  assert.deepEqual(read.providers, ['opencode']);
  let buckets = await logs.since(NOW - 86_400_000);
  assert.deepEqual(buckets.map((one) => [one.provider, one.model, one.cwd, one.tokens]), [['opencode', 'iceman-free', '/work/opencode-place', 7_829]]);
  // The unfinished answer ends: its row changes, and the next read counts it once.
  const done = v2Message('msg_2', NOW - 1_800_000, true, { input: 1_000, output: 100, reasoning: 0, cache: { read: 400, write: 0 } });
  db.prepare('UPDATE session_message SET data = ?, time_updated = ? WHERE id = ?').run(done[6], NOW - 60_000, 'msg_2');
  db.close();
  await logs.read();
  await logs.read();
  buckets = await logs.since(NOW - 86_400_000);
  assert.equal(sum(buckets), 7_829 + 1_500);
  assert.deepEqual(await logs.workedIn(NOW - 86_400_000).then((list) => list.map((one) => [one.provider, one.cwd, one.sessions])), [['opencode', '/work/opencode-place', 1]]);
  await logs.flush();
  assert.doesNotMatch(readFileSync(path.join(dir, 'state', 'agent-logs.json'), 'utf8'), /synthetic|msg_1|ses_1/);
});

test('OpenCode 1.x’s database is read in its own shape; one of a shape not known counts nothing and throws nothing', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-oc1-')));
  const data = path.join(dir, '.local', 'share', 'opencode');
  mkdirSync(data, { recursive: true });
  const db = openCodeDb(path.join(data, 'opencode.db'), 'v1');
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('msg_1', 'ses_1', NOW - 3_600_000, NOW - 3_600_000, JSON.stringify({ role: 'assistant', time: { created: NOW - 3_600_000, completed: NOW - 3_590_000 }, modelID: 'big-pickle', providerID: 'opencode', path: { cwd: '/work/opencode-old/src', root: '/work/opencode-old' }, cost: 0, tokens: { input: 50, output: 25, reasoning: 0, cache: { read: 25, write: 0 } } }));
  db.close();
  openCodeDb(path.join(data, 'opencode-other.db'), 'other').close();
  writeFileSync(path.join(data, 'opencode-broken.db'), 'not a database');
  const logs = new AgentLogs({ home: () => dir, file: path.join(dir, 'state', 'agent-logs.json') });
  await logs.read();
  assert.deepEqual((await logs.since(NOW - 86_400_000)).map((one) => [one.model, one.cwd, one.tokens]), [['big-pickle', '/work/opencode-old/src', 100]]);
});

test('Gemini CLI’s and Qwen Code’s sessions read as they lie: each message once, the project’s folder from Gemini’s own registry', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-gq-')));
  const gemini = path.join(dir, '.gemini');
  // A project of today's layout (a short id with its `.project_root`), one of the older (the folder's hash, in the registry).
  mkdirSync(path.join(gemini, 'tmp', 'stars', 'chats'), { recursive: true });
  writeFileSync(path.join(gemini, 'tmp', 'stars', '.project_root'), '/work/stars');
  writeFileSync(path.join(gemini, 'tmp', 'stars', 'chats', 'session-2026-12-04T10-00-3a8ed00a.jsonl'), timed('gemini-session.jsonl'));
  writeFileSync(path.join(gemini, 'tmp', 'stars', 'logs.json'), '[{"message":"synthetic"}]');
  const hash = createHash('sha256').update('/work/old').digest('hex');
  mkdirSync(path.join(gemini, 'tmp', hash, 'chats'), { recursive: true });
  writeFileSync(path.join(gemini, 'tmp', hash, 'chats', 'session-old.json'), timed('gemini-older.json'));
  writeFileSync(path.join(gemini, 'projects.json'), JSON.stringify({ projects: { '/work/stars': 'stars', '/work/old': 'old' } }));
  mkdirSync(path.join(dir, '.qwen', 'projects', '-work-qwen-place', 'chats'), { recursive: true });
  writeFileSync(path.join(dir, '.qwen', 'projects', '-work-qwen-place', 'chats', 'q-session-1.jsonl'), timed('qwen-session.jsonl'));
  const logs = new AgentLogs({ home: () => dir, file: path.join(dir, 'state', 'agent-logs.json') });
  const read = await logs.read();
  assert.deepEqual(read.providers, ['gemini', 'qwen']);
  const buckets = await logs.since(NOW - 86_400_000);
  assert.deepEqual(by(buckets), { 'gemini-3-pro': 1_540, 'gemini-3-flash': 460, 'gemini-2.5-pro': 120, 'qwen3-coder-plus': 1_200 });
  assert.deepEqual([...new Set(buckets.map((one) => one.cwd))].sort(), ['/work/old', '/work/qwen-place', '/work/stars']);
  const places = await logs.workedIn(NOW - 86_400_000);
  assert.deepEqual(places.map((one) => [one.provider, one.cwd, one.sessions]).sort(), [['gemini', '/work/old', 1], ['gemini', '/work/stars', 1], ['qwen', '/work/qwen-place', 1]]);
  // Read again: nothing new.
  assert.equal((await logs.read()).bytes, 0);
  assert.equal(sum(await logs.since(NOW - 86_400_000)), 3_320);
});

test('GitHub Copilot CLI’s session: its totals by model at shutdown, a later shutdown only for what grew; the folder from its start', async () => {
  const carry = emptyCopilotCarry();
  const all = timed('copilot-events.jsonl').trim().split('\n').flatMap((line) => copilotUsageOf(line, carry, 'cop-session-1'));
  assert.deepEqual(all.map((one) => [one.model, one.tokens, one.cwd, one.provider]), [
    ['claude-sonnet-5', 3_400, '/work/copilot-place', 'copilot'],
    ['gpt-5.5-mini', 120, '/work/copilot-place', 'copilot'],
    ['claude-sonnet-5', 600, '/work/copilot-place', 'copilot'],
  ]);
  assert.doesNotMatch(JSON.stringify(all), /synthetic/);
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-logs-cop-')));
  mkdirSync(path.join(dir, '.copilot', 'session-state', 'cop-session-1'), { recursive: true });
  writeFileSync(path.join(dir, '.copilot', 'session-state', 'cop-session-1', 'events.jsonl'), timed('copilot-events.jsonl'));
  const logs = new AgentLogs({ home: () => dir, file: path.join(dir, 'state', 'agent-logs.json') });
  assert.deepEqual((await logs.read()).providers, ['copilot']);
  assert.deepEqual(by(await logs.since(NOW - 86_400_000)), { 'claude-sonnet-5': 4_000, 'gpt-5.5-mini': 120 });
  await logs.flush();
  // A reader of the same profile goes on from the kept place and its carry: nothing is counted twice.
  const again = new AgentLogs({ home: () => dir, file: path.join(dir, 'state', 'agent-logs.json') });
  assert.equal((await again.read()).bytes, 0);
  assert.equal(sum(await again.since(NOW - 86_400_000)), 4_120);
});
