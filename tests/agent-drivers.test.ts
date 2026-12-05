// The Codex driver and the ACP driver (main/agent/codex-driver.ts, main/agent/acp-driver.ts)
// under the same engine as Claude Code's, each against a stand-in that speaks its protocol
// (e2e/fixtures/fake-codex.mjs, e2e/fixtures/fake-acp.mjs).
//
// What these tests show, and what they do not: the stand-ins were written from the protocols'
// published schemas, not from the programs, which were not installed where this was written. A
// pass says that Mozel speaks the schema and that the engine does the same things over all
// three drivers; it does not say how the real Codex or a real ACP agent behaves.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { AgentBackgroundTask, AgentDriverId, AgentEvent, AgentThread, ToolEntry, UsageReport } from '../src/shared/agent.ts';
import { acpLetsThrough, acpOption } from '../src/shared/agent-acp.ts';
import { codexInput, codexPolicy, codexSkills } from '../src/shared/agent-codex.ts';
import { acpDriver } from '../src/main/agent/acp-driver.ts';
import { codexDriver } from '../src/main/agent/codex-driver.ts';
import { AgentEngine } from '../src/main/agent/engine.ts';
import { claudeDriver } from '../src/main/agent/claude-driver.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const FIXTURES = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures');
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

interface Rig {
  engine: AgentEngine;
  dir: string;
  project: string;
  events: AgentEvent[];
  /** What each conversation's agent reported running in the background, in order. */
  backgrounds: Array<[string, AgentBackgroundTask[]]>;
  /** What the programs reported of the plans' usage, in order. */
  usages: Array<[AgentDriverId, UsageReport]>;
  store: string;
  thread: (id: string) => AgentThread;
  until: (id: string, what: (thread: AgentThread) => boolean, why: string) => Promise<AgentThread>;
  again: (env?: Record<string, string>) => Promise<Rig>;
}

const engines: AgentEngine[] = [];
after(async () => {
  for (const engine of engines) await engine.shutdown();
});

async function rig(kind: 'codex' | 'acp', options: { dir?: string; project?: string; env?: Record<string, string>; door?: { url: string; token: string } } = {}): Promise<Rig> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), `mozel-${kind}-`)));
  const dir = options.dir ?? path.join(base, 'agents');
  const project = options.project ?? path.join(base, 'project');
  if (!options.project) {
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, 'notes.txt'), 'first line\n');
    sh(project, 'init', '--quiet', '-b', 'main');
    sh(project, 'add', '-A');
    sh(project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
  }
  const store = path.join(path.dirname(dir), 'stand-in-store');
  const events: AgentEvent[] = [];
  const backgrounds: Array<[string, AgentBackgroundTask[]]> = [];
  const usages: Rig['usages'] = [];
  const engine = new AgentEngine({
    dir,
    usage: (driver, report) => usages.push([driver, report]),
    presets: () => [{ id: 'stand-in', name: 'Stand-in', command: process.execPath, args: [path.join(FIXTURES, kind === 'codex' ? 'fake-codex.mjs' : 'fake-acp.mjs')], driver: kind }],
    drivers: { codex: codexDriver, acp: acpDriver },
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_CODEX_STORE: store, FAKE_ACP_STORE: store, FAKE_CODEX_STEP_MS: '1', FAKE_ACP_STEP_MS: '1', ...options.env }),
    find: (command) => Promise.resolve(existsSync(command) ? command : null),
    ownsFolder: () => true,
    event: (_threadId, _seq, event) => events.push(event),
    changed: () => undefined,
    background: (threadId, tasks) => backgrounds.push([threadId, tasks]),
    ...(options.door ? { door: () => options.door! } : {}),
  });
  engines.push(engine);
  await engine.load();
  const thread = (id: string): AgentThread => engine.thread(id)!;
  const until: Rig['until'] = async (id, what, why) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (what(thread(id))) return thread(id);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const now = thread(id);
    assert.fail(`${why}: still ${now.status} after 15 s; turns ${JSON.stringify(now.turns.map((t) => [t.status, t.error]))}; entries ${JSON.stringify(now.entries.map((e) => (e.kind === 'tool' ? [e.name, e.status] : [e.kind, e.text.slice(0, 60)])))}`);
  };
  return { engine, dir, project, events, backgrounds, usages, store, thread, until, again: (env) => rig(kind, { dir, project, ...(env ? { env } : {}) }) };
}

const idle = (turns: number) => (thread: AgentThread): boolean => thread.status === 'idle' && thread.turns.length === turns && thread.turns.every((turn) => turn.status !== 'running');
const said = (thread: AgentThread): string[] => thread.entries.filter((entry) => entry.kind === 'text').map((entry) => entry.text.trim());
const tools = (thread: AgentThread): ToolEntry[] => thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
const start = (r: Rig, init: Partial<Parameters<AgentEngine['create']>[0]> = {}): AgentThread => r.engine.create({ presetId: 'stand-in', cwd: r.project, title: 'A task', ...init });

// ----- Codex ------------------------------------------------------------------------------------

/** Codex's rate limits in the shape of its 0.169 schema: its own limit, and a model's limit by its id. */
const RATE_LIMITS = {
  rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 34, windowDurationMins: 300, resetsAt: 4_000_000_000 }, secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: 4_000_500_000 }, credits: null, planType: 'pro' },
  rateLimitsByLimitId: { codex_spark: { limitId: 'codex_spark', limitName: 'Spark', primary: { usedPercent: 81, windowDurationMins: 10_080, resetsAt: 4_000_500_000 }, secondary: null, credits: null, planType: 'pro' } },
  rateLimitResetCredits: null,
};

test('Codex: the plan’s usage is read with every limit by its id, without what a reset would credit; asked again when its detail is opened', async () => {
  const r = await rig('codex');
  mkdirSync(r.store, { recursive: true });
  writeFileSync(path.join(r.store, 'rate-limits.json'), JSON.stringify(RATE_LIMITS));
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Hello.' });
  await r.until(thread.id, idle(1), 'the turn');
  const deadline = Date.now() + 10_000;
  while (r.usages.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(r.usages[0]?.[0], 'codex');
  assert.deepEqual(r.usages[0]?.[1].windows.map((w) => [w.key, w.short, w.used, w.scoped]), [['codex:primary', '5h', 34, false], ['codex:secondary', 'Week', 12, false], ['codex:codex_spark:primary', 'Spark Week', 81, true]]);
  assert.equal(r.usages[0]?.[1].plan, 'pro');
  const asks = (): unknown[] => readFileSync(path.join(r.store, 'rate-limit-asks.log'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown);
  assert.deepEqual(asks(), [{ excludeResetCreditDetails: true }]);
  // The detail opened a moment later by the pointer: not asked again; pressed after 2 s: asked.
  assert.equal(r.engine.askUsage(thread.id, false), false);
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(r.engine.askUsage(thread.id, true), true);
  while (asks().length < 2 && Date.now() < deadline + 5_000) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(asks(), [{ excludeResetCreditDetails: true }, { excludeResetCreditDetails: true }]);
});

test('Codex: one that does not take the parameter is asked without it; one that cannot read limits (an API key) is not asked again', async () => {
  const old = await rig('codex', { env: { FAKE_CODEX_OLD_LIMITS: '1' } });
  mkdirSync(old.store, { recursive: true });
  writeFileSync(path.join(old.store, 'rate-limits.json'), JSON.stringify(RATE_LIMITS));
  const thread = start(old);
  await old.engine.send(thread.id, { text: 'say Hello.' });
  await old.until(thread.id, idle(1), 'the turn');
  const deadline = Date.now() + 10_000;
  while (old.usages.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(old.usages[0]?.[1].windows.map((w) => w.used), [34, 12, 81]);
  assert.deepEqual(readFileSync(path.join(old.store, 'rate-limit-asks.log'), 'utf8').split('\n').filter(Boolean), ['{"excludeResetCreditDetails":true}', '{}']);
  const none = await rig('codex');
  const other = start(none);
  await none.engine.send(other.id, { text: 'say Hello.' });
  await none.until(other.id, idle(1), 'the turn');
  while (!existsSync(path.join(none.store, 'rate-limit-asks.log')) && Date.now() < deadline + 5_000) await new Promise((resolve) => setTimeout(resolve, 15));
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(none.engine.askUsage(other.id, true), false);
  assert.deepEqual(none.usages, []);
});

test('Codex: what a conversation may do becomes its approval policy and its sandbox', () => {
  assert.deepEqual(codexPolicy('supervised'), { approvalPolicy: 'untrusted', sandbox: 'read-only' });
  assert.deepEqual(codexPolicy('accept-edits'), { approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
  assert.deepEqual(codexPolicy('auto'), { approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  assert.deepEqual(codexPolicy('full'), { approvalPolicy: 'never', sandbox: 'danger-full-access' });
});

test('Codex: an answer streams in, a thought and a plan are told, and the models are asked of the program', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'think The file is short.\ntodo read it | change it | test it\nsay Hello from the stand-in.\nwhich' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.deepEqual(said(done), ['Hello from the stand-in.', 'model=gpt-stand-in effort=medium approval=untrusted sandbox=read-only']);
  assert.deepEqual(done.entries.filter((entry) => entry.kind === 'thinking').map((entry) => entry.text), ['The file is short.']);
  assert.deepEqual(done.todos, [{ text: 'read it', status: 'done' }, { text: 'change it', status: 'active' }, { text: 'test it', status: 'pending' }]);
  assert.match(done.sessionRef ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(done.runningModel, 'gpt-stand-in');
  assert.deepEqual([done.turns[0]!.status, done.turns[0]!.usage, done.context], ['completed', { input: 900, output: 60, cached: 400 }, { used: 960, window: 272000 }]);
  // Its own name for the turn is kept: the conversation is taken back by it.
  assert.match(done.turns[0]!.anchor ?? '', /^turn_/);
  const catalog = await r.engine.catalog('stand-in');
  assert.deepEqual(catalog.models.map((model) => [model.id, model.name, model.efforts]), [['gpt-stand-in', 'Stand-in GPT', ['low', 'medium', 'high']], ['gpt-stand-in-mini', 'Stand-in GPT Mini', []]]);
});

test('Codex: its skills for the folder are the command menu, and a message that begins with one names it to Codex', async () => {
  const r = await rig('codex');
  const thread = start(r);
  // The first message names a skill: it waits for Codex to say its skills, and goes with the skill named.
  await r.engine.send(thread.id, { text: '/hello:greet' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.deepEqual(said(done), ['skill hello:greet at greet', 'You said: /hello:greet']);
  // In the conversation's own catalog (the folder's skills, a plugin's among them; one turned off left out), and in the one asked for the preset.
  await r.until(thread.id, () => (r.engine.view(thread.id)?.catalog.commands.length ?? 0) > 0, 'the skills');
  assert.deepEqual(r.engine.view(thread.id)!.catalog.commands, [{ name: 'hello:greet', says: 'Greets in the probe plugin', hint: '' }]);
  assert.deepEqual((await r.engine.catalog('stand-in')).commands.map((command) => command.name), ['hello:greet']);
});

test('Codex: a file change and a command ask first; allowed, refused, and allowed from there on', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'write made.txt by the agent\nrun touch ran.txt\nrun touch again.txt\nsay Done.' });
  const first = await r.until(thread.id, (t) => t.requests.length === 1, 'the request for the file');
  const fileAsk = first.requests[0]!;
  assert.equal(fileAsk.kind, 'permission');
  assert.deepEqual(fileAsk.kind === 'permission' && [fileAsk.tool, fileAsk.name, fileAsk.title, fileAsk.choices.map((c) => c.id)], ['edit', 'Edit', 'made.txt', ['allow', 'allow-session', 'deny']]);
  // A new file comes as its content: shown as all of it added, under its name.
  assert.match(fileAsk.kind === 'permission' ? fileAsk.diff : '', /^--- .*made\.txt\n@@ -1,0 \+1,1 @@\n\+by the agent$/);
  assert.equal(existsSync(path.join(r.project, 'made.txt')), false);
  r.engine.answer(thread.id, { requestId: fileAsk.id, choice: 'allow' });
  const second = await r.until(thread.id, (t) => t.requests.length === 1 && t.requests[0]!.id !== fileAsk.id, 'the request for the command');
  assert.equal(readFileSync(path.join(r.project, 'made.txt'), 'utf8'), 'by the agent\n');
  const commandAsk = second.requests[0]!;
  assert.deepEqual(commandAsk.kind === 'permission' && [commandAsk.tool, commandAsk.title], ['command', 'touch ran.txt']);
  // Refused, with words: Codex's refusal carries none, so they are sent into the turn as a message.
  r.engine.answer(thread.id, { requestId: commandAsk.id, choice: 'deny', text: 'say Not that one.' });
  const third = await r.until(thread.id, (t) => t.requests.length === 1 && t.requests[0]!.id !== commandAsk.id, 'the request for the second command');
  assert.equal(existsSync(path.join(r.project, 'ran.txt')), false);
  r.engine.answer(thread.id, { requestId: third.requests[0]!.id, choice: 'allow-session' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.equal(existsSync(path.join(r.project, 'again.txt')), true);
  assert.deepEqual(tools(done).map((t) => [t.tool, t.status]), [['edit', 'done'], ['command', 'denied'], ['command', 'done']]);
  assert.deepEqual(said(done), ['Done.', 'Not that one.']);
  assert.deepEqual(done.entries.filter((entry) => entry.kind === 'user').map((entry) => entry.text), ['write made.txt by the agent\nrun touch ran.txt\nrun touch again.txt\nsay Done.', 'say Not that one.']);

  // With edits accepted the sandbox lets the file through; commands are still asked about, until "from here on" is used again.
  r.engine.configure(thread.id, { access: 'accept-edits' });
  await r.engine.send(thread.id, { text: 'write free.txt y\nwhich' });
  const free = await r.until(thread.id, idle(2), 'the turn with edits accepted');
  assert.equal(readFileSync(path.join(r.project, 'free.txt'), 'utf8'), 'y\n');
  assert.deepEqual(said(free).slice(-1), ['model=gpt-stand-in effort=medium approval=untrusted sandbox=workspace-write']);
  // The program was started again for it, and took the same thread up.
  assert.equal(free.sessionRef, done.sessionRef);
});

test('Codex: a question, a stop, words into a running turn, and another model for the next one', async () => {
  const r = await rig('codex');
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'ask Which colour? | Red | Blue' });
  const waiting = await r.until(thread.id, (t) => t.requests.length === 1, 'the question');
  const request = waiting.requests[0]!;
  assert.deepEqual(request.kind === 'question' && [request.questions[0]!.id, request.questions[0]!.question, request.questions[0]!.options.map((o) => o.label)], ['q1', 'Which colour?', ['Red', 'Blue']]);
  r.engine.answer(thread.id, { requestId: request.id, answers: { q1: ['Blue'] } });
  assert.deepEqual(said(await r.until(thread.id, idle(1), 'the answer')), ['You chose Blue.']);

  await r.engine.send(thread.id, { text: 'wait 300\nsay first' });
  await r.until(thread.id, (t) => t.status === 'working' && t.turns.at(-1)?.anchor !== null, 'the second turn at work');
  await r.engine.send(thread.id, { text: 'say steered', steer: true });
  assert.deepEqual(said(await r.until(thread.id, idle(2), 'the second turn')).slice(-2), ['first', 'steered']);

  await r.engine.send(thread.id, { text: 'count 1500' });
  await r.until(thread.id, (t) => said(t).join('').length > 60, 'some counting');
  r.engine.interrupt(thread.id);
  const stopped = await r.until(thread.id, idle(3), 'the stopped turn');
  assert.deepEqual([stopped.turns[2]!.status, stopped.turns[2]!.error], ['interrupted', null]);

  r.engine.configure(thread.id, { model: 'gpt-stand-in-mini', effort: 'high' });
  await r.engine.send(thread.id, { text: 'which' });
  assert.deepEqual(said(await r.until(thread.id, idle(4), 'the turn with another model')).slice(-1), ['model=gpt-stand-in-mini effort=high approval=never sandbox=danger-full-access']);
});

test('Codex: after a restart the thread is taken up again; a turn is taken back in the files and in what Codex remembers', async () => {
  const r = await rig('codex');
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, idle(1), 'turn one');
  await r.engine.send(thread.id, { text: 'write b.txt made in turn two' });
  const two = await r.until(thread.id, (t) => idle(2)(t) && t.turns[1]!.files !== null, 'turn two');
  assert.equal(two.turns[1]!.files, 1);
  await r.engine.shutdown();

  const second = await r.again();
  await second.engine.send(thread.id, { text: 'recall' });
  const recalled = await second.until(thread.id, idle(3), 'the turn after the restart');
  assert.deepEqual(said(recalled).slice(-1), ['I remember: say one | write b.txt made in turn two']);
  assert.equal(recalled.sessionRef, two.sessionRef);

  // Back to before turn two, files too: Codex is told to forget from that turn on.
  const result = await second.engine.rewind(thread.id, recalled.turns[1]!.id, true);
  assert.deepEqual([result.ok, result.text], [true, 'write b.txt made in turn two']);
  assert.equal(existsSync(path.join(second.project, 'b.txt')), false);
  assert.deepEqual(second.thread(thread.id).rewind, { keep: recalled.turns[0]!.anchor, drop: recalled.turns[1]!.anchor });
  await second.engine.send(thread.id, { text: 'recall' });
  const after = await second.until(thread.id, idle(2), 'the turn after taking back');
  assert.deepEqual(said(after).slice(-1), ['I remember: say one']);
  assert.equal(after.rewind, null);
});

test('Codex: a thread the program no longer has begins anew, said once; a turn that fails says why', async () => {
  const r = await rig('codex');
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'say before\nfail The model is overloaded.' });
  const failed = await r.until(thread.id, (t) => t.status === 'failed', 'the failed turn');
  assert.deepEqual([failed.turns[0]!.status, failed.turns[0]!.error], ['failed', 'The model is overloaded.']);
  await r.engine.shutdown();
  // Another store: the stand-in has never heard of this thread.
  const second = await r.again({ FAKE_CODEX_STORE: path.join(r.dir, '..', 'another-store') });
  await second.engine.send(thread.id, { text: 'say after' });
  const next = await second.until(thread.id, idle(2), 'the turn in a new thread');
  assert.deepEqual(said(next), ['before', 'after']);
  assert.deepEqual(next.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['The agent no longer has this conversation. It goes on from here without what was said before.']);
  assert.notEqual(next.sessionRef, failed.sessionRef);
});

// ----- the Agent Client Protocol ------------------------------------------------------------------

test('Codex: a conversation that may ask for tasks is given Mozel’s own MCP server as its thread’s configuration; one that may not is given none', async () => {
  const door = { url: 'http://127.0.0.1:4567/mcp', token: '0123456789abcdef'.repeat(4) };
  const r = await rig('codex', { door });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'servers' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.deepEqual(said(done), ['servers: mozel at http://127.0.0.1:4567/mcp with a bearer token']);
  // Without the door (closed, or agents may not ask for tasks): nothing of it.
  const plain = await rig('codex');
  const other = start(plain);
  await plain.engine.send(other.id, { text: 'servers' });
  assert.deepEqual(said(await plain.until(other.id, idle(1), 'the turn')), ['servers: none']);
});

test('ACP: which requests are let through without asking, and which option says what the user chose', () => {
  assert.deepEqual(['read', 'edit', 'delete', 'search', 'execute', 'fetch', 'other', undefined].map((kind) => acpLetsThrough('supervised', kind)), [false, false, false, false, false, false, false, false]);
  assert.deepEqual(['read', 'edit', 'delete', 'search', 'execute', 'fetch', 'other', undefined].map((kind) => acpLetsThrough('accept-edits', kind)), [true, true, true, true, false, false, false, false]);
  assert.deepEqual(['execute', 'other'].map((kind) => acpLetsThrough('full', kind)), [true, true]);
  const options = [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }];
  assert.deepEqual([acpOption(options, 'allow'), acpOption(options, 'allow-session'), acpOption(options, 'deny')], ['once', 'always', 'no']);
  // An agent that offers less: the nearest of what it offers, or nothing (the request is then taken back).
  assert.deepEqual([acpOption([{ optionId: 'a', kind: 'allow_always' }], 'allow'), acpOption([{ optionId: 'o', kind: 'allow_once' }], 'allow-session'), acpOption([{ optionId: 'o', kind: 'allow_once' }], 'deny')], ['a', 'o', null]);
});

test('ACP: an answer and a thought come in chunks, a plan and the agent’s commands are told, a file is read without asking', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'think The file is short.\ntodo read it | change it\nread notes.txt\nsay Hello **there**.\nsay And more.' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  // One message until something else comes between: the two things said are one entry here, as the agent sent them.
  assert.deepEqual(said(done), ['Hello **there**.And more.']);
  assert.deepEqual(done.entries.map((entry) => entry.kind), ['user', 'thinking', 'tool', 'text']);
  assert.deepEqual(done.entries.filter((entry) => entry.kind === 'thinking').map((entry) => [entry.text, entry.streaming]), [['The file is short.', false]]);
  assert.deepEqual(done.todos, [{ text: 'read it', status: 'done' }, { text: 'change it', status: 'active' }]);
  const [read] = tools(done);
  assert.deepEqual([read!.tool, read!.title, read!.status, read!.output, read!.path], ['read', 'notes.txt', 'done', 'first line\n', path.join(r.project, 'notes.txt')]);
  assert.deepEqual(r.events.filter((event) => event.type === 'request'), []);
  assert.match(done.sessionRef ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(done.turns[0]!.usage, null);
  assert.deepEqual((await r.engine.catalog('stand-in')).commands, [{ name: 'plan', says: 'Make a plan', hint: 'what for' }, { name: 'test', says: 'Run the tests', hint: '' }]);
});

test('ACP: an edit asks with its diff; allowed, refused, and under “edits freely” let through by Mozel itself', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'write notes.txt changed\nwrite other.txt x\nsay Done.' });
  const first = await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  const request = first.requests[0]!;
  assert.deepEqual(request.kind === 'permission' && [request.tool, request.name, request.title, request.choices.map((c) => c.id)], ['edit', 'Edit', 'notes.txt', ['allow', 'allow-session', 'deny']]);
  assert.match(request.kind === 'permission' ? request.diff : '', /^--- .*notes\.txt\n@@ -1,1 \+1,1 @@\n-first line\n\+changed$/);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow' });
  const second = await r.until(thread.id, (t) => t.requests.length === 1 && t.requests[0]!.id !== request.id, 'the second request');
  assert.equal(readFileSync(path.join(r.project, 'notes.txt'), 'utf8'), 'changed\n');
  r.engine.answer(thread.id, { requestId: second.requests[0]!.id, choice: 'deny' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.equal(existsSync(path.join(r.project, 'other.txt')), false);
  assert.deepEqual(tools(done).map((t) => [t.tool, t.status]), [['edit', 'done'], ['edit', 'failed']]);
  assert.match(tools(done)[0]!.diff, /^\+changed$/m);

  // Edits freely: the agent still asks; Mozel answers for the user, and nothing is shown. A command is still asked about.
  r.engine.configure(thread.id, { access: 'accept-edits' });
  const before = r.events.filter((event) => event.type === 'request').length;
  await r.engine.send(thread.id, { text: 'write free.txt y\nrun touch ran.txt' });
  const asked = await r.until(thread.id, (t) => t.requests.length === 1, 'the request for the command');
  assert.equal(readFileSync(path.join(r.project, 'free.txt'), 'utf8'), 'y\n');
  assert.equal(r.events.filter((event) => event.type === 'request').length, before + 1);
  assert.deepEqual(asked.requests[0]!.kind === 'permission' && [asked.requests[0]!.tool, asked.requests[0]!.title, asked.requests[0]!.detail], ['command', 'touch ran.txt', 'touch ran.txt']);
  r.engine.answer(thread.id, { requestId: asked.requests[0]!.id, choice: 'allow' });
  await r.until(thread.id, idle(2), 'the second turn');
  assert.equal(existsSync(path.join(r.project, 'ran.txt')), true);
});

test('ACP: a turn is cancelled, with what it asked taken back; a message sent meanwhile waits its turn', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Before.\nrun touch never.txt\nsay Never said.' });
  await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  // The protocol has no way into a running turn: what is "steered" waits like any other message.
  await r.engine.send(thread.id, { text: 'say queued', steer: true });
  assert.deepEqual(r.thread(thread.id).queue.map((q) => q.text), ['say queued']);
  r.engine.interrupt(thread.id);
  const stopped = await r.until(thread.id, idle(1), 'the cancelled turn');
  assert.deepEqual([stopped.turns[0]!.status, stopped.requests, existsSync(path.join(r.project, 'never.txt'))], ['interrupted', [], false]);
  assert.deepEqual(said(stopped), ['Before.']);
  assert.deepEqual(stopped.queue.map((q) => q.text), ['say queued']);
  // A turn the agent ends with an error, and one it refuses.
  await r.engine.send(thread.id, { text: 'fail The quota is used up.' });
  const failed = await r.until(thread.id, (t) => t.status === 'failed', 'the failed turn');
  assert.equal(failed.turns[1]!.error, 'The quota is used up.');
  await r.engine.send(thread.id, { text: 'refuse' });
  const refused = await r.until(thread.id, (t) => t.turns.length === 3 && t.status === 'failed', 'the refused turn');
  assert.equal(refused.turns[2]!.error, 'The agent refused to go on.');
});

test('ACP: a question the agent takes back ($/cancel_request) is answered as cancelled and leaves the screen; another version of the protocol is refused, said', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'withdraw touch never.txt' });
  await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  // The agent takes its question back: Mozel answers it with the protocol's "cancelled" (-32800) and draws it no more.
  const done = await r.until(thread.id, idle(1), 'the turn after the question went');
  assert.deepEqual(done.requests, []);
  assert.deepEqual(said(done), ['Withdrawn: -32800.']);
  assert.equal(existsSync(path.join(r.project, 'never.txt')), false);
  // An agent that answers the handshake with a version Mozel does not speak is not talked to: the user is told why.
  const other = await rig('acp', { env: { FAKE_ACP_VERSION: '2' } });
  const refused = start(other);
  await other.engine.send(refused.id, { text: 'say Never.' });
  const failed = await other.until(refused.id, (t) => t.status === 'failed', 'the refusal');
  assert.match(failed.turns.at(-1)?.error ?? '', /version 2 of the Agent Client Protocol; Mozel speaks version 1/);
});

test('ACP: a session is loaded again after a restart, without its replay being drawn twice; an agent that cannot load starts anew and says so', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say one' });
  const one = await r.until(thread.id, idle(1), 'turn one');
  await r.engine.shutdown();
  const second = await r.again();
  await second.engine.send(thread.id, { text: 'recall' });
  const recalled = await second.until(thread.id, idle(2), 'the turn after the restart');
  // The agent said the old conversation again while loading: none of that is in the thread.
  assert.deepEqual(said(recalled), ['one', 'I remember: say one']);
  assert.equal(recalled.sessionRef, one.sessionRef);
  // (Taking a turn back is tested below, for ACP agents with and without forks: every agent can do it.)
  await second.engine.shutdown();

  const third = await r.again({ FAKE_ACP_NO_LOAD: '1' });
  await third.engine.send(thread.id, { text: 'recall' });
  const anew = await third.until(thread.id, idle(3), 'the turn in a new session');
  assert.deepEqual(said(anew).slice(-1), ['I remember: nothing before this']);
  assert.deepEqual(anew.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['This agent cannot take a conversation up again: it goes on from here without what was said before.']);
  assert.notEqual(anew.sessionRef, one.sessionRef);
});

// ----- ACP, as Claude's adapter speaks it (the stand-in with FAKE_ACP_LIKE_CLAUDE=1) -------------

const LIKE_CLAUDE = { FAKE_ACP_LIKE_CLAUDE: '1' };

test('ACP like Claude’s adapter: its models and effort come from its settings; the model it runs is told, also one it took by itself; a change of effort leaves the model alone', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'models' });
  const first = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual([said(first), first.runningModel], [['model=fast effort=default'], 'fast']);
  const catalog = await r.engine.catalog('stand-in');
  assert.deepEqual(
    catalog.models.map((model) => [model.id, model.name, model.efforts]),
    [
      ['default', 'Default (recommended)', ['low', 'high']],
      ['fast', 'Fast 1', ['low', 'high']],
      ['large', 'Large 2', ['low', 'high']],
    ],
  );
  // How full its context is, as it says after every step.
  assert.deepEqual(first.context, { used: 18_120, window: 200_000 });
  // Only the effort: the model the agent runs stays (no "default" said for it).
  r.engine.configure(thread.id, { effort: 'high' });
  await r.engine.send(thread.id, { text: 'models' });
  assert.deepEqual(said(await r.until(thread.id, idle(2), 'the turn after the effort')).at(-1), 'model=fast effort=high');
  r.engine.configure(thread.id, { model: 'large' });
  await r.engine.send(thread.id, { text: 'models' });
  const larger = await r.until(thread.id, idle(3), 'the turn after the model');
  assert.deepEqual([said(larger).at(-1), larger.runningModel], ['model=large effort=high', 'large']);
  // It takes another by itself (Claude's adapter does when it plans): the thread says the one it runs.
  await r.engine.send(thread.id, { text: 'model fast\nmodels' });
  const own = await r.until(thread.id, idle(4), 'the turn in which it changed its model');
  assert.deepEqual([said(own).at(-1), own.runningModel, own.model], ['model=fast effort=high', 'fast', 'large']);
});

test('ACP like Claude’s adapter: its other settings come from their own description, a boolean among them; a choice is told to it, and again to its next program', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'options' });
  const first = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(said(first).at(-1), 'fast=off agent=default');
  // Mozel said it draws booleans, so Fast mode is offered as one; the model, effort and mode stay Mozel's own pickers.
  assert.deepEqual(
    first.options.map((option) => [option.id, option.kind, option.value, option.category, option.values.map((entry) => entry.value)]),
    [
      ['fast', 'boolean', false, 'model_config', []],
      ['agent', 'select', 'default', '', ['default', 'reviewer']],
    ],
  );
  // Told to the agent; its answer says the values back.
  r.engine.setOption(thread.id, 'fast', true);
  r.engine.setOption(thread.id, 'agent', 'reviewer');
  await r.until(thread.id, (t) => t.options.map((option) => option.value).join() === 'true,reviewer', 'the settings said back');
  await r.engine.send(thread.id, { text: 'options' });
  assert.deepEqual(said(await r.until(thread.id, idle(2), 'the turn after the choice')).at(-1), 'fast=on agent=reviewer');
  // What it does not offer is refused.
  assert.throws(() => r.engine.setOption(thread.id, 'agent', 'nobody'), /does not offer/);
  assert.throws(() => r.engine.setOption(thread.id, 'fast', 'yes'), /does not offer/);
  // Its next program starts with its own values: it is told the conversation's.
  await r.engine.shutdown();
  const second = await r.again(LIKE_CLAUDE);
  // Chosen while no program runs: kept on the conversation, and told with the others when one starts.
  second.engine.setOption(thread.id, 'fast', false);
  assert.deepEqual(second.thread(thread.id).options.map((option) => option.value), [false, 'reviewer']);
  await second.engine.send(thread.id, { text: 'options' });
  assert.deepEqual(said(await second.until(thread.id, idle(3), 'the turn after the restart')).at(-1), 'fast=off agent=reviewer');
});

test('ACP like Claude’s adapter: words go into the running turn; Mozel’s standing words go with the session; after a restart it is resumed, not loaded', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r);
  r.engine['deps'].instructions = () => 'Mozel keeps a memory for every agent.\nA second line.';
  await r.engine.send(thread.id, { text: 'say Before.\nwait 900\nsay After.' });
  await r.until(thread.id, (t) => said(t).includes('Before.'), 'the first words');
  await r.engine.send(thread.id, { text: 'say Steered.', steer: true });
  const steered = await r.until(thread.id, idle(1), 'the steered turn');
  assert.deepEqual([said(steered), steered.queue, steered.turns.length], [['Before.', 'After.', 'Steered.'], [], 1]);
  await r.engine.send(thread.id, { text: 'system\nhow' });
  const told = await r.until(thread.id, idle(2), 'the turn that says its instructions');
  assert.deepEqual(said(told).slice(-2), ['system=Mozel keeps a memory for every agent.', 'how=new']);
  await r.engine.shutdown();
  const second = await r.again(LIKE_CLAUDE);
  await second.engine.send(thread.id, { text: 'how\nrecall' });
  const resumed = await second.until(thread.id, idle(3), 'the turn after the restart');
  assert.deepEqual(said(resumed).slice(-2), ['how=resumed', 'I remember: say Before. | say Steered. | system']);
});

test('ACP like Claude’s adapter: its plan is a plan to approve with its own ways to go on; the one pressed is the one it hears; sent back, its turn ended as it chose', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r);
  // Told to plan first, through its own mode that plans (known once its first session has said its modes).
  await r.engine.send(thread.id, { text: 'say ready' });
  await r.until(thread.id, idle(1), 'the first turn');
  r.engine.configure(thread.id, { plan: true });
  await r.until(thread.id, (t) => t.plan && t.mode === 'plan', 'planning');
  await r.engine.send(thread.id, { text: 'plan Add a README | One heading' });
  const asked = await r.until(thread.id, (t) => t.requests.length === 1, 'the plan');
  const plan = asked.requests[0]!;
  assert.equal(plan.kind, 'plan');
  assert.deepEqual(plan.kind === 'plan' && [plan.plan, plan.choices?.map((choice) => [choice.id, choice.label, choice.option])], [
    'Add a README\nOne heading',
    [
      ['allow', 'Yes, manually approve edits', 'exit-plan-default'],
      ['allow-session', 'Yes, clear context (3% used) and use auto mode', 'exit-plan-clear-auto'],
      ['allow-session', 'Yes, and use auto mode', 'exit-plan-auto'],
      ['deny', 'No, keep planning', 'reject'],
    ],
  ]);
  r.engine.answer(thread.id, { requestId: plan.id, choice: 'allow-session', option: 'exit-plan-auto' });
  const built = await r.until(thread.id, idle(2), 'the turn after the plan');
  // Its way of going on was its own ("and use auto mode"): the conversation plans no more all the same.
  assert.deepEqual([said(built).at(-1), built.turns[1]!.status, built.plan, built.mode], ['chose=exit-plan-auto', 'completed', false, 'default']);
  // Sent back: the agent ends its turn as "cancelled" by itself; the user stopped nothing.
  await r.engine.send(thread.id, { text: 'plan Another' });
  const again = await r.until(thread.id, (t) => t.requests.length === 1, 'the second plan');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'deny', option: 'reject' });
  const back = await r.until(thread.id, idle(3), 'the turn whose plan was sent back');
  assert.equal(back.turns[2]!.status, 'completed');
  // A conversation with full access is offered the way that lifts every question too.
  r.engine.configure(thread.id, { access: 'full' });
  await r.engine.send(thread.id, { text: 'plan A third' });
  const third = await r.until(thread.id, (t) => t.requests.length === 1, 'the third plan');
  assert.deepEqual(third.requests[0]!.kind === 'plan' && third.requests[0]!.choices?.map((choice) => choice.option), ['exit-plan-default', 'exit-plan-clear-auto', 'exit-plan-auto', 'exit-plan-bypass', 'reject']);
  r.engine.answer(thread.id, { requestId: third.requests[0]!.id, choice: 'deny', option: 'reject' });
  await r.until(thread.id, idle(4), 'the third turn');
});

test('ACP like Claude’s adapter: a command is named by its line, its output shown without the fence, and its description left out', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'shell printf "one\\ntwo"' });
  const asked = await r.until(thread.id, (t) => t.requests.length === 1, 'the command’s request');
  const request = asked.requests[0]!;
  assert.deepEqual(request.kind === 'permission' && [request.title, request.choices.map((choice) => [choice.label, choice.option])], [
    'printf "one\\ntwo"',
    [
      ['Allow', 'once'],
      // The agent's own words for letting the like through.
      ['Yes, and don’t ask again for this command', 'always'],
      ['Deny', 'no'],
    ],
  ]);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow', option: 'once' });
  const done = await r.until(thread.id, idle(1), 'the command');
  assert.deepEqual(tools(done).map((tool) => [tool.tool, tool.title, tool.status, tool.output]), [['command', 'printf "one\\ntwo"', 'done', 'one\ntwo']]);
});

test('a request of Mozel’s own is asked in the conversation’s card while a turn runs: allowed, refused, and answered no when the turn ends', async () => {
  const r = await rig('acp');
  const thread = start(r);
  const upload = { kind: 'permission', entry: null, tool: 'other', name: 'Upload', title: 'notes.txt to example.com', detail: '/work/notes.txt (6 B)', diff: '' } as const;
  // Not while nothing runs: what asks is a call of a turn.
  assert.equal(await r.engine.askUser(thread.id, upload), false);
  await r.engine.send(thread.id, { text: 'say Working.\nwait 3000\nsay Done.' });
  await r.until(thread.id, (t) => said(t).includes('Working.'), 'the turn at work');
  const first = r.engine.askUser(thread.id, upload);
  const shown = await r.until(thread.id, (t) => t.requests.length === 1, 'the card');
  assert.deepEqual(
    [shown.requests[0]!.kind === 'permission' && shown.requests[0]!.title, shown.requests[0]!.kind === 'permission' && shown.requests[0]!.choices.map((choice) => choice.id)],
    ['notes.txt to example.com', ['allow', 'deny']],
  );
  r.engine.answer(thread.id, { requestId: shown.requests[0]!.id, choice: 'allow' });
  assert.equal(await first, true);
  assert.deepEqual(r.thread(thread.id).requests, []);
  const second = r.engine.askUser(thread.id, upload);
  const again = await r.until(thread.id, (t) => t.requests.length === 1, 'the second card');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'deny' });
  assert.equal(await second, false);
  // Left unanswered: the turn's end answers it no, and the card goes with it.
  const third = r.engine.askUser(thread.id, upload);
  await r.until(thread.id, (t) => t.requests.length === 1, 'the third card');
  r.engine.interrupt(thread.id);
  assert.equal(await third, false);
  await r.until(thread.id, idle(1), 'the stopped turn');
  assert.deepEqual(r.thread(thread.id).requests, []);
});

test('Codex: a branch is a thread of its own, made from the first up to the turn before; ACP has no word for one', async () => {
  const r = await rig('codex');
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, idle(1), 'turn one');
  await r.engine.send(thread.id, { text: 'say two' });
  const two = await r.until(thread.id, idle(2), 'turn two');
  const branch = r.engine.fork(thread.id, two.turns[1]!.id);
  await r.engine.send(branch.id, { text: 'recall' });
  const branched = await r.until(branch.id, idle(2), 'the branch’s own turn');
  assert.deepEqual(said(branched).slice(-1), ['I remember: say one']);
  assert.notEqual(branched.sessionRef, two.sessionRef);
  // The thread it came from was not taken back.
  await r.engine.send(thread.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(thread.id, idle(3), 'the source’s next turn')).slice(-1), ['I remember: say one | say two']);

  // ACP has no word for a branch: the branch begins in a new session, and what was said before goes with its first message.
  const acp = await rig('acp');
  const other = start(acp);
  await acp.engine.send(other.id, { text: 'say one' });
  await acp.until(other.id, idle(1), 'turn one');
  const side = acp.engine.fork(other.id, null);
  assert.deepEqual([side.turns.length, side.sessionRef, side.handoff], [1, null, 'Stand-in']);
  assert.deepEqual(side.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['A branch in a new session: what was said before goes with its first message.']);
  await acp.engine.send(side.id, { text: 'recall' });
  // (The stand-in streams its whole answer into one entry, line after line.)
  const sideSaid = said(await acp.until(side.id, idle(2), 'the branch’s first turn')).slice(1).join('');
  assert.ok(sideSaid.startsWith('You said: What was said before in this conversation, with Stand-in, oldest first.'), sideSaid);
  assert.ok(sideSaid.includes('You said: > say one'), sideSaid);
  assert.ok(sideSaid.endsWith('I remember: nothing before this'), sideSaid);
});

test('ACP like Claude’s adapter: taken back and branched in its own memory, from the message that still counts (its fork); an ACP agent without forks is taken back in a new session with what is left', async () => {
  const r = await rig('acp', { env: LIKE_CLAUDE });
  const thread = start(r, { access: 'full' });
  for (const [count, word] of [[1, 'one'], [2, 'two'], [3, 'three']] as const) {
    await r.engine.send(thread.id, { text: `say ${word}` });
    await r.until(thread.id, idle(count), `turn ${word}`);
  }
  const three = r.thread(thread.id);
  // Each turn holds its handle in the agent's memory: the id of its last message.
  assert.ok(three.turns.every((turn) => /^msg_/.test(turn.anchor ?? '')), JSON.stringify(three.turns.map((turn) => turn.anchor)));
  assert.equal(r.engine.view(thread.id)!.capabilities.rewind, true);
  // Taken back to before the third: the agent goes on in a session of its own, forked at the second's answer.
  assert.equal((await r.engine.rewind(thread.id, three.turns[2]!.id, false)).ok, true);
  await r.engine.send(thread.id, { text: 'how\nrecall' });
  const after = await r.until(thread.id, idle(3), 'the turn after taking back');
  assert.deepEqual(said(after).slice(-2), ['how=forked at a message of 2', 'I remember: say one | say two']);
  assert.notEqual(after.sessionRef, three.sessionRef);
  // A branch off the second turn: a session forked at the first's answer; the conversation stays as it is.
  const branch = r.engine.fork(thread.id, after.turns[1]!.id);
  assert.equal(branch.handoff, null);
  await r.engine.send(branch.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(branch.id, idle(2), 'the branch’s turn')).slice(-1), ['I remember: say one']);
  await r.engine.send(thread.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(thread.id, idle(4), 'the conversation’s next turn')).slice(-1), ['I remember: say one | say two | how']);

  // An ACP agent that cannot fork is taken back too: a new session from there, and what is left goes with the next message.
  const plain = await rig('acp');
  const other = start(plain);
  await plain.engine.send(other.id, { text: 'say one' });
  await plain.until(other.id, idle(1), 'turn one');
  await plain.engine.send(other.id, { text: 'say two' });
  const two = await plain.until(other.id, idle(2), 'turn two');
  assert.equal(plain.engine.view(other.id)!.capabilities.rewind, false);
  assert.equal((await plain.engine.rewind(other.id, two.turns[1]!.id, false)).ok, true);
  const taken = plain.thread(other.id);
  assert.deepEqual([taken.turns.length, taken.sessionRef, taken.handoff], [1, null, 'Stand-in']);
  assert.deepEqual(taken.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['This agent cannot be taken back itself: a new session from here, and what was said before goes with the next message.']);
  await plain.engine.send(other.id, { text: 'recall' });
  const fresh = said(await plain.until(other.id, idle(2), 'the turn after taking back')).slice(1).join('');
  assert.ok(fresh.includes('You said: > say one') && !fresh.includes('say two') && fresh.endsWith('I remember: nothing before this'), fresh);
});

test('a conversation handed from Claude Code to Codex: the next message starts Codex with what was said, and the page shows the message only', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-handover-')));
  const project = path.join(base, 'project');
  mkdirSync(project, { recursive: true });
  const store = path.join(base, 'stand-in-store');
  const engine = new AgentEngine({
    dir: path.join(base, 'agents'),
    presets: () => [
      { id: 'claude-stand-in', name: 'Stand-in Claude', command: process.execPath, args: [path.join(FIXTURES, 'fake-claude.mjs')], driver: 'claude' },
      { id: 'codex-stand-in', name: 'Stand-in Codex', command: process.execPath, args: [path.join(FIXTURES, 'fake-codex.mjs')], driver: 'codex' },
    ],
    drivers: { claude: claudeDriver, codex: codexDriver },
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_CLAUDE_STORE: store, FAKE_CODEX_STORE: store, FAKE_CLAUDE_STEP_MS: '1', FAKE_CODEX_STEP_MS: '1' }),
    find: (command) => Promise.resolve(existsSync(command) ? command : null),
    ownsFolder: () => true,
    event: () => undefined,
    changed: () => undefined,
  });
  engines.push(engine);
  await engine.load();
  const until = async (id: string, what: (thread: AgentThread) => boolean, why: string): Promise<AgentThread> => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (what(engine.thread(id)!)) return engine.thread(id)!;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return assert.fail(`${why}: still ${engine.thread(id)!.status}`);
  };
  const thread = engine.create({ presetId: 'claude-stand-in', cwd: project, title: 'A task' });
  await engine.send(thread.id, { text: 'say Hello from Claude.' });
  const first = await until(thread.id, idle(1), 'the turn with Claude');
  // Handed over at rest: Codex now, with its own model, and the page says so.
  engine.handOver(thread.id, 'codex-stand-in');
  const handed = engine.thread(thread.id)!;
  assert.deepEqual([handed.presetId, handed.driver, handed.model, handed.sessionRef, handed.handoff], ['codex-stand-in', 'codex', null, null, 'Stand-in Claude']);
  assert.deepEqual(handed.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['Handed from Stand-in Claude to Stand-in Codex: what was said here goes with the next message.']);
  // The next message: Codex is started, and given what was said (the stand-in says each line it does not know back).
  await engine.send(thread.id, { text: 'recall' });
  const next = await until(thread.id, idle(2), 'the turn with Codex');
  const answer = said(next).slice(said(first).length);
  assert.equal(answer[0], 'You said: What was said before in this conversation, with Stand-in Claude, oldest first. You did not see it; it is handed to you as it was said.');
  assert.ok(answer.includes('You said: > say Hello from Claude.'), JSON.stringify(answer));
  assert.ok(answer.includes('You said: > Hello from Claude.'), JSON.stringify(answer));
  assert.equal(answer.at(-1), 'I remember: nothing before this');
  // The page shows the message as it was typed, and the words went with that one message only.
  assert.deepEqual(next.entries.filter((entry) => entry.kind === 'user').map((entry) => (entry.kind === 'user' ? entry.text : '')), ['say Hello from Claude.', 'recall']);
  assert.equal(next.handoff, null);
  await engine.send(thread.id, { text: 'say Again.' });
  const third = await until(thread.id, idle(3), 'the second turn with Codex');
  assert.deepEqual(said(third).slice(-1), ['Again.']);
  // Not while it works; not to an agent that runs in a terminal or is not there.
  assert.throws(() => engine.handOver(thread.id, 'no-such-agent'), /no conversation of Mozel/);
});

test('ACP: the agent’s own modes are offered and chosen; “Plan” is its mode that plans; its own change of mode is followed, also over a restart', async () => {
  const r = await rig('acp');
  const thread = start(r);
  // Nothing is known of its modes before a session has told them: no plan, nothing to choose.
  assert.deepEqual([r.engine.view(thread.id)!.capabilities.plan, r.engine.view(thread.id)!.catalog.modes], [false, []]);
  await r.engine.send(thread.id, { text: 'which' });
  const first = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(said(first), ['mode=default']);
  assert.equal(first.mode, 'default');
  const view = r.engine.view(thread.id)!;
  assert.deepEqual(view.catalog.modes, [
    { id: 'default', name: 'Default', says: 'Asks before it changes anything' },
    { id: 'plan', name: 'Plan', says: 'Plans, and changes nothing' },
    { id: 'yolo', name: 'YOLO', says: 'Asks nothing' },
  ]);
  // It has a mode that plans: so it can be told to plan first, though the protocol has no word for that.
  assert.equal(view.capabilities.plan, true);
  // The commands it told in the session are still there beside the modes.
  assert.deepEqual(view.catalog.commands.map((command) => command.name), ['plan', 'test']);

  // One of its modes is chosen: the agent is told, and works that way.
  r.engine.configure(thread.id, { mode: 'yolo' });
  await r.until(thread.id, (t) => t.mode === 'yolo', 'the chosen mode');
  await r.engine.send(thread.id, { text: 'which\nwrite free.txt asked nothing' });
  const second = await r.until(thread.id, idle(2), 'the second turn');
  assert.deepEqual(said(second).slice(-1), ['mode=yolo']);
  assert.equal(readFileSync(path.join(r.project, 'free.txt'), 'utf8'), 'asked nothing\n');
  assert.deepEqual(r.events.filter((event) => event.type === 'request'), []);
  // A mode it has not named is not taken.
  r.engine.configure(thread.id, { mode: 'nonsense' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(r.thread(thread.id).mode, 'yolo');

  // "Plan" enters the mode that plans; taken off, the agent is back in the mode it was in.
  r.engine.configure(thread.id, { plan: true });
  const planning = await r.until(thread.id, (t) => t.mode === 'plan', 'the mode that plans');
  assert.equal(planning.plan, true);
  await r.engine.send(thread.id, { text: 'write planned.txt never' });
  const third = await r.until(thread.id, idle(3), 'the third turn');
  assert.deepEqual(said(third).slice(-1), ['Planned: write planned.txt.']);
  assert.equal(existsSync(path.join(r.project, 'planned.txt')), false);
  r.engine.configure(thread.id, { plan: false });
  const back = await r.until(thread.id, (t) => t.mode === 'yolo', 'the mode before');
  assert.equal(back.plan, false);

  // The agent changes its mode itself and says so: the conversation follows, "Plan" with it.
  await r.engine.send(thread.id, { text: 'mode plan\nsay Now I plan.' });
  const own = await r.until(thread.id, idle(4), 'the fourth turn');
  assert.deepEqual([own.mode, own.plan], ['plan', true]);

  // After a restart the new session is put into the mode the conversation was in.
  await r.engine.shutdown();
  const again = await r.again();
  assert.equal(again.thread(thread.id).mode, 'plan');
  await again.engine.send(thread.id, { text: 'which' });
  const later = await again.until(thread.id, idle(5), 'the turn after the restart');
  assert.deepEqual(said(later).slice(-1), ['mode=plan']);

  // An agent without modes: nothing to choose, and no "Plan".
  const plain = await rig('acp', { env: { FAKE_ACP_NO_MODES: '1' } });
  const other = start(plain);
  await plain.engine.send(other.id, { text: 'which' });
  const quiet = await plain.until(other.id, idle(1), 'the turn of an agent without modes');
  assert.deepEqual([quiet.mode, plain.engine.view(other.id)!.catalog.modes, plain.engine.view(other.id)!.capabilities.plan], [null, [], false]);
});

test('Codex: to plan first is its plan mode; the plan it proposes is put before the user, and approved it is built in the next turn', async () => {
  const r = await rig('codex');
  const thread = start(r, { plan: true, access: 'accept-edits' });
  assert.equal(r.engine.view(thread.id)!.capabilities.plan, true);
  await r.engine.send(thread.id, { text: 'mode\nwrite planned.txt built at last\nsay That is what I would do.' });
  const asked = (turns: number) => (t: AgentThread): boolean => t.turns.length === turns && t.turns.every((turn) => turn.status !== 'running') && t.requests.length === 1;
  const planned = await r.until(thread.id, asked(1), 'the plan');
  // Nothing was changed; the plan is said in the conversation and asked about, with no turn waiting on the answer.
  assert.equal(existsSync(path.join(r.project, 'planned.txt')), false);
  assert.deepEqual(said(planned), ['mode=plan', 'That is what I would do.', '# Plan\n\n- write planned.txt built at last']);
  const request = planned.requests[0]!;
  assert.deepEqual([request.kind, request.kind === 'plan' ? request.plan : ''], ['plan', '# Plan\n\n- write planned.txt built at last']);
  // It waits for the user, though no turn runs.
  assert.deepEqual([planned.mode, planned.plan, planned.status], ['plan', true, 'waiting']);

  // Approved: the plan mode is left, and the building is asked for in the words Codex's own terminal uses.
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow' });
  const built = await r.until(thread.id, idle(2), 'the building');
  assert.deepEqual(built.entries.filter((entry) => entry.kind === 'user').map((entry) => entry.text).slice(-1), ['Implement the plan.']);
  assert.deepEqual([built.requests.length, built.plan, built.mode], [0, false, 'default']);
  await r.engine.send(thread.id, { text: 'mode\nwrite planned.txt built at last' });
  const after = await r.until(thread.id, idle(3), 'a turn after the plan');
  assert.deepEqual(said(after).slice(-1), ['mode=default']);
  assert.equal(readFileSync(path.join(r.project, 'planned.txt'), 'utf8'), 'built at last\n');

  // Told to plan again, then to plan on with other words: the plan that waited is not asked about any more.
  r.engine.configure(thread.id, { plan: true });
  await r.engine.send(thread.id, { text: 'write second.txt later' });
  const again = await r.until(thread.id, asked(4), 'the second plan');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'deny', text: 'mode\nsay Planning on.' });
  const on = await r.until(thread.id, idle(5), 'planning on');
  assert.deepEqual(said(on).slice(-2), ['mode=plan', 'Planning on.']);
  assert.deepEqual([on.requests.length, on.plan, existsSync(path.join(r.project, 'second.txt'))], [0, true, false]);

  // Plan taken off before a restart: the program that comes back still tells Codex, whose thread kept the mode.
  r.engine.configure(thread.id, { plan: false });
  await r.engine.shutdown();
  const second = await r.again();
  await second.engine.send(thread.id, { text: 'mode' });
  const later = await second.until(thread.id, idle(6), 'the turn after the restart');
  assert.deepEqual(said(later).slice(-1), ['mode=default']);
});

test('Codex: a command still open after its turn runs behind: reported with what it prints, and ended by Codex where it can be asked', async () => {
  const r = await rig('codex');
  const poll = async <T>(read: () => T | Promise<T>, ok: (value: T) => boolean, why: string): Promise<T> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const value = await read();
      if (ok(value)) return value;
      if (Date.now() > deadline) assert.fail(`${why}: ${JSON.stringify(value)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const latest = (threadId: string): AgentBackgroundTask[] | undefined => r.backgrounds.filter(([id]) => id === threadId).at(-1)?.[1];
  // A conversation that plans speaks the experimental part of Codex's interface, where a command can be ended by Codex.
  const thread = start(r, { plan: true, access: 'full' });
  await r.engine.send(thread.id, { text: "behind printf 'ready on 5173\\n'; sleep 30\nsay Started." });
  await r.until(thread.id, idle(1), 'the turn');
  const [task] = await poll(() => latest(thread.id) ?? [], (tasks) => tasks.length === 1, 'the report');
  assert.deepEqual({ ...task!, id: '' }, { id: '', command: "/bin/zsh -lc 'printf '\\''ready on 5173\\n'\\''; sleep 30'", description: '', output: true });
  // What it printed, as Codex sent it while it ran.
  await poll(() => r.engine.taskOutput(thread.id, task!.id), (tail) => tail?.text.includes('ready on 5173') === true, 'its output');
  // Ended by Codex: asked, then the command's item completes and the report is empty.
  assert.equal(r.engine.stopTask(thread.id, task!.id), true);
  await poll(() => latest(thread.id), (tasks) => tasks?.length === 0, 'the report after the stop');
  assert.equal(readFileSync(path.join(r.store, 'terminated.log'), 'utf8').trim().split('\n').length, 1);
  assert.equal(await r.engine.taskOutput(thread.id, task!.id), null);

  // A conversation that never planned does not speak that part: Codex cannot be asked, and Mozel ends the command itself.
  const plain = start(r, { access: 'full' });
  await r.engine.send(plain.id, { text: 'behind sleep 2' });
  await r.until(plain.id, idle(1), 'the plain turn');
  const [other] = await poll(() => latest(plain.id) ?? [], (tasks) => tasks.length === 1, 'the plain report');
  assert.equal(r.engine.stopTask(plain.id, other!.id), false);
});

test('Codex: a conversation that never planned speaks to Codex as before: no experimental handshake, no mode in a turn', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'mode\nwrite plain.txt as ever' });
  const done = await r.until(thread.id, (t) => t.status === 'waiting' || idle(1)(t), 'the turn');
  // (It asks before it writes under this leave, as it did.)
  for (const request of done.requests) r.engine.answer(thread.id, { requestId: request.id, choice: 'allow' });
  const ended = await r.until(thread.id, idle(1), 'the end of the turn');
  assert.deepEqual(said(ended), ['mode=default']);
  assert.equal(ended.mode, null);
  // Turned on in a program that did not ask for it: the program is started again, and the next turn plans.
  r.engine.configure(thread.id, { plan: true });
  await r.engine.send(thread.id, { text: 'mode\nwrite never.txt x' });
  const planning = await r.until(thread.id, (t) => t.turns.length === 2 && t.turns.every((turn) => turn.status !== 'running') && t.requests.length === 1, 'the plan after the switch');
  assert.deepEqual(said(planning).slice(-2), ['mode=plan', '# Plan\n\n- write never.txt x']);
  assert.equal(existsSync(path.join(r.project, 'never.txt')), false);
});

// ----- making the context shorter (docs/decisions/0007-agent-ui.md) ------------------------------

test('Codex: making it shorter is Codex’s own compaction, a turn of its own that ends with its notice, in the same session', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Something to shorten.' });
  const first = await r.until(thread.id, idle(1), 'the first turn');
  const session = first.sessionRef;
  assert.equal(await r.engine.compact(thread.id), 'agent');
  const done = await r.until(thread.id, idle(2), 'the compaction');
  assert.equal(done.turns[1]!.status, 'completed');
  const turnEntries = done.entries.filter((entry) => entry.turn === done.turns[1]!.id);
  assert.deepEqual(turnEntries.map((entry) => (entry.kind === 'user' ? `user:${entry.origin}` : entry.kind === 'notice' ? `notice:${entry.text}` : entry.kind)), ['user:compact', 'notice:The conversation was made shorter to fit: earlier parts are kept as a summary.']);
  assert.equal(done.sessionRef, session);
  assert.equal(done.handoff, null);
});

test('ACP without a compact command: making it shorter gives the next message a fresh session with the newest of what was said', async () => {
  const r = await rig('acp');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Words to carry on.' });
  await r.until(thread.id, idle(1), 'the first turn');
  assert.equal(await r.engine.compact(thread.id), 'fresh');
  const now = r.thread(thread.id);
  assert.deepEqual([now.sessionRef, now.handoff, now.turns.length], [null, 'Stand-in', 1]);
  const last = now.entries.at(-1);
  assert.match(last?.kind === 'notice' ? last.text : '', /^Stand-in cannot make its context shorter itself: the next message begins a fresh session/);
  // Asked again before the next message: it already begins anew.
  await assert.rejects(r.engine.compact(thread.id), /begins a fresh session already/);
});

// ----- a conversation's limit of tokens ----------------------------------------------------------

test('a conversation at its limit of tokens begins no new turn: a message is refused with why, what waits stays, the limit taken off lets it go on', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say First.' });
  await r.until(thread.id, idle(1), 'the first turn');
  // The stand-in reports 960 tokens a turn: a limit of 1 000 is not reached yet, and the second turn reaches it.
  r.engine.setTokenLimit(thread.id, 1_000);
  await r.engine.send(thread.id, { text: 'say Second.' });
  const second = await r.until(thread.id, idle(2), 'the second turn');
  assert.equal(second.tokenLimit, 1_000);
  // Said once the turn's end is through (after its checkpoint).
  const told = await r.until(thread.id, (now) => now.entries.at(-1)?.kind === 'notice', 'the notice of the limit');
  const notice = told.entries.at(-1);
  assert.equal(notice?.kind === 'notice' ? notice.text : '', 'It has used 1.9k of its limit of 1k tokens: it begins no new turn until the limit is raised or taken off (its menu).');
  await assert.rejects(r.engine.send(thread.id, { text: 'say Third.' }), /It has used 1\.9k of its limit of 1k tokens: raise the limit in its menu, or take it off/);
  assert.equal(r.thread(thread.id).turns.length, 2);
  // Taken off: it goes on.
  r.engine.setTokenLimit(thread.id, null);
  await r.engine.send(thread.id, { text: 'say Third.' });
  await r.until(thread.id, idle(3), 'the third turn');
});

test('a session of the program’s own history is adopted by a new conversation: what was said, turn by turn, and its session to go on in', async () => {
  const r = await rig('codex');
  const thread = start(r, { title: 'Add a health check' });
  r.engine.adopt(thread.id, '019a0000-1111-4222-8333-444455556666', [
    { role: 'user', text: 'Add a health check', at: 1000 },
    { role: 'agent', text: 'Added /healthz.', at: 2000 },
    { role: 'agent', text: 'Tests pass.', at: 2500 },
    { role: 'user', text: 'And a readiness check?', at: 3000 },
  ], 'Codex');
  const now = r.thread(thread.id);
  assert.equal(now.sessionRef, '019a0000-1111-4222-8333-444455556666');
  assert.deepEqual(now.turns.map((turn) => [turn.status, turn.startedAt]), [['completed', 1000], ['completed', 3000]]);
  assert.deepEqual(now.entries.map((entry) => [entry.kind, entry.kind === 'notice' || entry.kind === 'text' || entry.kind === 'user' ? entry.text : '']), [
    ['user', 'Add a health check'],
    ['text', 'Added /healthz.'],
    ['text', 'Tests pass.'],
    ['user', 'And a readiness check?'],
    ['notice', 'Brought in from Codex\'s own history: the next message goes on in the same session.'],
  ]);
  assert.equal(now.status, 'idle');
  assert.throws(() => r.engine.adopt(thread.id, 'x', [], 'Codex'), /Only a new conversation/);
});

test('Codex: a plan edited as a document is built as edited, and a planning model of its own is left for the building one', async () => {
  const r = await rig('codex');
  const thread = start(r, { plan: true, access: 'accept-edits', model: 'gpt-builder' });
  r.engine.setPlanModel(thread.id, 'gpt-planner');
  assert.equal(r.thread(thread.id).planModel, 'gpt-planner');
  await r.engine.send(thread.id, { text: 'which\nwrite planned.txt the agent’s own\nsay That is what I would do.' });
  const asked = (turns: number) => (t: AgentThread): boolean => t.turns.length === turns && t.turns.every((turn) => turn.status !== 'running') && t.requests.length === 1;
  const planned = await r.until(thread.id, asked(1), 'the plan');
  // Planned with the planning model.
  assert.match(said(planned)[0] ?? '', /^model=gpt-planner /);
  const request = planned.requests[0]!;
  await r.engine.buildEditedPlan(thread.id, request.id, 'which\nwrite edited.txt as the user wants', 'accept-edits');
  const built = await r.until(thread.id, idle(2), 'the building');
  // The edited words began the building, which ran with the building model and wrote the edited file only.
  assert.equal(built.entries.filter((entry) => entry.kind === 'user').at(-1)?.text, 'The user edited your plan before approving it. Build this version; it supersedes the one you proposed:\n\nwhich\nwrite edited.txt as the user wants');
  assert.deepEqual([built.plan, built.requests.length], [false, 0]);
  assert.match(said(built).find((line) => line.startsWith('model=') && said(built).indexOf(line) > 0) ?? '', /^model=gpt-builder /);
  assert.equal(readFileSync(path.join(r.project, 'edited.txt'), 'utf8'), 'as the user wants\n');
  assert.equal(existsSync(path.join(r.project, 'planned.txt')), false);
  await assert.rejects(r.engine.buildEditedPlan(thread.id, request.id, 'x', undefined), /no longer waiting/);
});

// ----- folders besides its own -------------------------------------------------------------------

test('folders besides its own: Codex is told them as writable roots, an ACP agent that takes them as additionalDirectories, one that does not is told nothing and the user is', async () => {
  const other = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-other-')));
  // Codex: the writable roots of its sandbox, from the next start of its program (the session goes on).
  const codex = await rig('codex');
  const a = start(codex);
  await codex.engine.send(a.id, { text: 'roots' });
  await codex.until(a.id, idle(1), 'the first turn');
  codex.engine.setDirs(a.id, [other]);
  assert.deepEqual(codex.thread(a.id).dirs, [other]);
  await codex.engine.send(a.id, { text: 'roots' });
  const done = await codex.until(a.id, idle(2), 'the turn after the folder');
  assert.deepEqual(said(done), ['roots=none', `roots=${other}`]);
  // An ACP agent that says it takes other folders.
  const acp = await rig('acp', { env: { FAKE_ACP_DIRS: '1' } });
  const b = start(acp);
  acp.engine.setDirs(b.id, [other]);
  await acp.engine.send(b.id, { text: 'dirs' });
  assert.deepEqual(said(await acp.until(b.id, idle(1), 'the turn')), [`dirs=${other}`]);
  // One that does not: it is told nothing, and the conversation says so.
  const plain = await rig('acp');
  const c = start(plain);
  plain.engine.setDirs(c.id, [other]);
  await plain.engine.send(c.id, { text: 'dirs' });
  const told = await plain.until(c.id, idle(1), 'the turn');
  assert.deepEqual(said(told), ['dirs=none']);
  assert.ok(told.entries.some((entry) => entry.kind === 'notice' && entry.text.startsWith('This agent does not say it can work in other folders')));
  // Not while its turn works; and the folders are kept with the conversation.
  await plain.engine.send(c.id, { text: 'wait 600\ndirs' });
  await plain.until(c.id, (t) => t.status === 'working', 'at work');
  assert.throws(() => plain.engine.setDirs(c.id, []), /Its turn is at work/);
  await plain.until(c.id, idle(2), 'the second turn');
  const again = await plain.again();
  assert.deepEqual(again.thread(c.id).dirs, [other]);
});

// ----- its agent's own sandbox -------------------------------------------------------------------

test('in a sandbox: Codex never gets full access and its workspace no network; an ACP agent has none, and the user is told', async () => {
  const codex = await rig('codex');
  const a = start(codex, { access: 'full' });
  await codex.engine.send(a.id, { text: 'network' });
  await codex.until(a.id, idle(1), 'the first turn');
  codex.engine.setSandboxed(a.id, true);
  assert.equal(codex.thread(a.id).sandboxed, true);
  await codex.engine.send(a.id, { text: 'network' });
  assert.deepEqual(said(await codex.until(a.id, idle(2), 'the turn in the sandbox')), ['network=default sandbox=danger-full-access', 'network=false sandbox=workspace-write']);
  // Out again: as its access says.
  codex.engine.setSandboxed(a.id, false);
  await codex.engine.send(a.id, { text: 'network' });
  assert.deepEqual(said(await codex.until(a.id, idle(3), 'the turn out of it')).at(-1), 'network=default sandbox=danger-full-access');
  const acp = await rig('acp');
  const b = start(acp);
  acp.engine.setSandboxed(b.id, true);
  await acp.engine.send(b.id, { text: 'hello' });
  const told = await acp.until(b.id, idle(1), 'the turn');
  assert.ok(told.entries.some((entry) => entry.kind === 'notice' && entry.text === 'This agent has no sandbox Mozel can turn on: it runs as its access says.'));
  // Kept with the conversation.
  const again = await acp.again();
  assert.equal(again.thread(b.id).sandboxed, true);
});

test('Codex’s skills are its command menu, a plugin’s among them; a message that begins with one names it as a skill', () => {
  // As Codex 0.169 answered `skills/list` on this Mac with a plugin installed (the paths shortened).
  const answer = {
    data: [
      {
        cwd: '/work',
        skills: [
          { name: 'hello:greet', description: 'Greets in the probe plugin', path: '/h/plugins/cache/probe-market/hello/0.1.0/skills/greet/SKILL.md', scope: 'user', enabled: true, pluginId: 'hello@probe-market' },
          { name: 'hello:source-command-hello-probe', description: 'Say hello\nfrom the probe plugin', path: '/h/plugins/cache/probe-market/hello/0.1.0/commands/hello-probe.md', scope: 'user', enabled: true, pluginId: 'hello@probe-market' },
          { name: 'quiet', description: 'Off', path: '/h/skills/quiet/SKILL.md', scope: 'user', enabled: false, pluginId: null },
          { name: 'hello:greet', description: 'Twice', path: '/other/SKILL.md', scope: 'system', enabled: true, pluginId: null },
          { name: 'no path', description: '', path: '', scope: 'user', enabled: true, pluginId: null },
        ],
        errors: [],
      },
    ],
  };
  const skills = codexSkills(answer);
  assert.deepEqual(
    skills.map((skill) => [skill.name, skill.says]),
    [
      ['hello:greet', 'Greets in the probe plugin'],
      ['hello:source-command-hello-probe', 'Say hello from the probe plugin'],
    ],
  );
  assert.deepEqual(codexSkills(null), []);
  assert.deepEqual(codexInput('/hello:greet say hi', [], skills), [
    { type: 'skill', name: 'hello:greet', path: '/h/plugins/cache/probe-market/hello/0.1.0/skills/greet/SKILL.md' },
    { type: 'text', text: '/hello:greet say hi' },
  ]);
  // Not a skill: a command it does not offer, a slash later in the words, a skill turned off.
  for (const text of ['/compact', 'use /hello:greet', '/quiet', '/hello:greeting'])
    assert.deepEqual(codexInput(text, [], skills), [{ type: 'text', text }], text);
  assert.deepEqual(codexInput('look', [{ path: '/p/a.png' }], skills), [{ type: 'localImage', path: '/p/a.png' }, { type: 'text', text: 'look' }]);
});

