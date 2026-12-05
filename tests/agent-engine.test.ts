// The engine of Mozel's own conversations (main/agent/engine.ts), run whole: the real Claude
// driver over a real process, which is a stand-in for Claude Code that does what its messages
// say (e2e/fixtures/fake-claude.mjs; its frames have the shapes of recorded sessions, and the
// translator itself is tested against the recordings in tests/agent-claude.test.ts). Each test
// has a profile folder and a project folder of its own.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { blocksOf, newThread, reduceThread, taskReport, threadFromRecord, type AgentAccess, type AgentDriverId, type AgentEvent, type AgentThread, type ToolEntry, type UsageReport } from '../src/shared/agent.ts';
import { claudeDriver } from '../src/main/agent/claude-driver.ts';
import { AgentEngine, sharesFolder } from '../src/main/agent/engine.ts';
import { captureCheckpoint } from '../src/main/agent/checkpoints.ts';
import { aboutLine, pageAttachment } from '../src/shared/page-chat.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const FAKE = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-claude.mjs');
/** A recording of the real Claude Code played back (tests/fixtures/claude), for what the stand-in cannot make up. */
const REPLAY = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'replay-claude.mjs');
const recording = (name: string): string => path.resolve(import.meta.dirname, 'fixtures', 'claude', `${name}.jsonl`);
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

interface Rig {
  engine: AgentEngine;
  dir: string;
  project: string;
  events: Array<{ threadId: string; seq: number; event: AgentEvent }>;
  attention: string[];
  /** What the programs reported of the plans' usage (main keeps it apart from the conversations), in order. */
  usages: Array<[AgentDriverId, UsageReport]>;
  /** The stand-in's own folder (what it is told to answer, what it notes). */
  store: string;
  /** The thread as the engine has it. */
  thread: (id: string) => AgentThread;
  /** Waits until the thread is as asked, and returns it. */
  until: (id: string, what: (thread: AgentThread) => boolean, why: string) => Promise<AgentThread>;
  /** Another engine over the same profile: the app started again. */
  again: () => Promise<Rig>;
}

const engines: AgentEngine[] = [];
after(async () => {
  for (const engine of engines) await engine.shutdown();
});

async function rig(options: { git?: boolean; dir?: string; project?: string; command?: string; args?: string[]; suggest?: boolean; goalTurns?: number; capture?: NonNullable<ConstructorParameters<typeof AgentEngine>[0]['capture']>; idleMs?: number; holds?: (threadId: string) => boolean; now?: () => number; profile?: { model?: string; access?: AgentAccess; plan?: boolean }; turnContext?: NonNullable<ConstructorParameters<typeof AgentEngine>[0]['turnContext']> } = {}): Promise<Rig> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-engine-')));
  const dir = options.dir ?? path.join(base, 'agents');
  const project = options.project ?? path.join(base, 'project');
  if (!options.project) {
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, 'notes.txt'), 'first line\n');
    if (options.git) {
      sh(project, 'init', '--quiet', '-b', 'main');
      sh(project, 'add', '-A');
      sh(project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
    }
  }
  const store = path.join(path.dirname(dir), 'fake-store');
  const events: Rig['events'] = [];
  const attention: string[] = [];
  const usages: Rig['usages'] = [];
  const engine = new AgentEngine({
    dir,
    usage: (driver, report) => usages.push([driver, report]),
    presets: () => [{ id: 'stand-in', name: 'Stand-in', command: options.command ?? process.execPath, args: options.args ?? [FAKE], driver: 'claude', ...options.profile }],
    drivers: { claude: claudeDriver },
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_CLAUDE_STORE: store, FAKE_CLAUDE_STEP_MS: '1' }),
    find: (command) => Promise.resolve(existsSync(command) ? command : null),
    ownsFolder: () => true,
    event: (threadId, seq, event) => events.push({ threadId, seq, event }),
    changed: () => undefined,
    attention: (_thread, why) => attention.push(why),
    ...(options.capture ? { capture: options.capture } : {}),
    ...(options.suggest !== undefined ? { suggest: () => options.suggest === true } : {}),
    ...(options.goalTurns !== undefined ? { goalTurns: options.goalTurns } : {}),
    ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : {}),
    ...(options.holds ? { holds: options.holds } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.turnContext ? { turnContext: options.turnContext } : {}),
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
  return { engine, dir, project, events, attention, usages, store, thread, until, again: () => rig({ dir, project }) };
}

const idle = (turns: number) => (thread: AgentThread): boolean => thread.status === 'idle' && thread.turns.length === turns && thread.turns.every((turn) => turn.status !== 'running');
const said = (thread: AgentThread): string[] => thread.entries.filter((entry) => entry.kind === 'text').map((entry) => entry.text.trim());
const tools = (thread: AgentThread): ToolEntry[] => thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
const start = (r: Rig, init: Partial<Parameters<AgentEngine['create']>[0]> = {}): AgentThread => r.engine.create({ presetId: 'stand-in', cwd: r.project, title: 'A task', ...init });

/** Waits for what is asked to be true, for at most 15 s. */
async function eventually(what: () => boolean, why: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (what()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(why);
}

/** Claude Code's own answer to get_usage, as recorded with 2.1.319 (tests/fixtures/claude/get-usage.jsonl). */
const recordedUsage = (): unknown => {
  const lines = readFileSync(recording('get-usage'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { dir: string; frame: { type: string; response?: { request_id?: string; response?: unknown } } });
  return lines.find((entry) => entry.dir === 'out' && entry.frame.type === 'control_response' && entry.frame.response?.request_id?.startsWith('mozel_get_usage'))!.frame.response!.response;
};

test('the plan’s usage is asked of Claude Code itself: once the handshake is answered, not again after a turn within minutes, again when its detail is opened; never with a scan of the transcripts', async () => {
  const r = await rig();
  mkdirSync(r.store, { recursive: true });
  writeFileSync(path.join(r.store, 'usage.json'), JSON.stringify(recordedUsage()));
  const thread = start(r);
  // No program runs yet: nothing to ask.
  assert.equal(r.engine.askUsage(thread.id, true), false);
  await r.engine.send(thread.id, { text: 'say Hello.' });
  await r.until(thread.id, idle(1), 'the first turn');
  await eventually(() => r.usages.length >= 1, 'a report of the usage');
  assert.deepEqual(r.usages[0]![0], 'claude');
  assert.deepEqual(r.usages[0]![1].windows.map((w) => [w.key, w.used]), [['seven_day', 15], ['model:Fable', 0]]);
  assert.equal(r.usages[0]![1].plan, 'max');
  // Asked once, without the scan of the week's transcripts; the turn's end did not ask again so soon.
  const asks = (): string[] => readFileSync(path.join(r.store, 'usage-asks.log'), 'utf8').split('\n').filter(Boolean);
  assert.deepEqual(asks(), ['skip']);
  // Its detail opened by the pointer a moment later: not asked again (20 s); pressed after 2 s: asked, once.
  assert.equal(r.engine.askUsage(thread.id, false), false);
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(r.engine.askUsage(thread.id, true), true);
  assert.equal(r.engine.askUsage(thread.id, true), false);
  await eventually(() => r.usages.length >= 2, 'a second report');
  assert.deepEqual(asks(), ['skip', 'skip']);
  // The account in the handshake went nowhere: not in a report, not in the thread.
  assert.ok(!JSON.stringify(r.usages).includes('example.invalid') && !JSON.stringify(r.thread(thread.id)).includes('example.invalid'));
});

test('a Claude Code that does not know get_usage: refused once, never asked again, and nothing said in the conversation', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Hello.' });
  const done = await r.until(thread.id, idle(1), 'the first turn');
  await eventually(() => existsSync(path.join(r.store, 'usage-asks.log')), 'the ask');
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(r.engine.askUsage(thread.id, true), false);
  assert.deepEqual(r.usages, []);
  assert.deepEqual(done.entries.map((entry) => entry.kind), ['user', 'text']);
  assert.equal(readFileSync(path.join(r.store, 'usage-asks.log'), 'utf8'), 'skip\n');
});

test('a message begins a turn, the answer streams in, and the conversation is there again after a restart', async () => {
  const r = await rig();
  const thread = start(r);
  assert.equal(thread.status, 'idle');
  await r.engine.send(thread.id, { text: 'say Hello there, from the stand-in.' });
  const done = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(said(done), ['Hello there, from the stand-in.']);
  assert.deepEqual(done.entries.map((entry) => entry.kind), ['user', 'text']);
  assert.equal(done.turns[0]!.status, 'completed');
  assert.match(done.sessionRef ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(done.runningModel, 'stand-in-1');
  assert.ok((done.turns[0]!.cost ?? 0) > 0);
  assert.deepEqual(r.attention, ['done']);

  // What the page was told: numbered without a gap, and applied on top of nothing it gives the same thread.
  const mine = r.events.filter((e) => e.threadId === thread.id);
  assert.deepEqual(mine.map((e) => e.seq), mine.map((_, index) => index + 1));
  assert.equal(r.engine.view(thread.id)!.seq, mine.length);
  // The words came in more than one piece, and in fewer pieces than there were words (they are sent in bursts).
  const pieces = mine.filter((e) => e.event.type === 'text' && e.event.append).length;
  assert.ok(pieces >= 1 && pieces <= 6, `pieces: ${pieces}`);

  // Kept in a file of its own; a second run of the app has it, at rest, and goes on with the same session.
  await r.engine.shutdown();
  assert.deepEqual(readdirSync(r.dir).filter((name) => name.endsWith('.json')).sort(), ['catalog.json', `${thread.id}.json`].sort());
  const second = await r.again();
  const kept = second.thread(thread.id);
  assert.deepEqual(said(kept), ['Hello there, from the stand-in.']);
  assert.equal(kept.status, 'idle');
  await second.engine.send(thread.id, { text: 'recall' });
  const more = await second.until(thread.id, idle(2), 'the turn after the restart');
  assert.deepEqual(said(more).slice(-1), ['I remember: say Hello there, from the stand-in.']);
  assert.equal(more.sessionRef, done.sessionRef);
});

test('an edit asks first: allowed it is made, refused the agent hears why; with “edits freely” it is not asked', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'write made.txt by the agent\nsay Done.' });
  const waiting = await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  assert.equal(waiting.status, 'waiting');
  const request = waiting.requests[0]!;
  assert.equal(request.kind, 'permission');
  assert.equal(request.kind === 'permission' && request.title, 'made.txt');
  assert.match(request.kind === 'permission' ? request.diff : '', /^\+by the agent$/m);
  assert.equal(existsSync(path.join(r.project, 'made.txt')), false);
  assert.deepEqual(r.attention, ['request']);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow' });
  const done = await r.until(thread.id, idle(1), 'the turn after allowing');
  assert.equal(readFileSync(path.join(r.project, 'made.txt'), 'utf8'), 'by the agent\n');
  assert.deepEqual(tools(done).map((t) => [t.name, t.status]), [['Write', 'done']]);
  assert.deepEqual(done.requests, []);
  assert.deepEqual(said(done), ['Done.']);

  // Refused, with words.
  await r.engine.send(thread.id, { text: 'write other.txt x\nsay After.' });
  const again = await r.until(thread.id, (t) => t.requests.length === 1, 'the second request');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'deny', text: 'Not this file.' });
  const refused = await r.until(thread.id, idle(2), 'the turn after refusing');
  assert.equal(existsSync(path.join(r.project, 'other.txt')), false);
  const last = tools(refused).at(-1)!;
  assert.deepEqual([last.status, last.output], ['denied', 'Not this file.']);

  // Edits freely: taken up by the running program, no question.
  r.engine.configure(thread.id, { access: 'accept-edits' });
  await r.engine.send(thread.id, { text: 'write free.txt y' });
  const free = await r.until(thread.id, idle(3), 'the turn with edits accepted');
  assert.equal(readFileSync(path.join(r.project, 'free.txt'), 'utf8'), 'y\n');
  assert.equal(free.access, 'accept-edits');
});

test('“from here on” lets the like through for the rest of the conversation, and nothing goes to the user’s settings', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run touch one.txt\nrun touch two.txt\nsay Both.' });
  const waiting = await r.until(thread.id, (t) => t.requests.length === 1, 'the request for the command');
  const request = waiting.requests[0]!;
  assert.deepEqual(request.kind === 'permission' && request.choices.map((c) => c.id), ['allow', 'allow-session', 'deny']);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow-session' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  // The second command was not asked about.
  assert.deepEqual(tools(done).map((t) => t.status), ['done', 'done']);
  assert.equal(existsSync(path.join(r.project, 'two.txt')), true);
  assert.equal(r.events.filter((e) => e.event.type === 'request').length, 1);
});

test('a message sent while a turn runs waits its turn; sent into the turn it is taken up there', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'wait 400\nsay first' });
  await r.until(thread.id, (t) => t.status === 'working', 'the first turn at work');
  await r.engine.send(thread.id, { text: 'say second' });
  assert.deepEqual(r.thread(thread.id).queue.map((q) => q.text), ['say second']);
  // Into the running turn: no turn of its own.
  await r.engine.send(thread.id, { text: 'say steered', steer: true });
  const done = await r.until(thread.id, (t) => idle(2)(t) && t.queue.length === 0, 'both turns');
  assert.deepEqual(said(done), ['first', 'steered', 'second']);
  assert.deepEqual(done.entries.filter((entry) => entry.kind === 'user').map((entry) => [entry.text, entry.turn === done.turns[0]!.id]), [['wait 400\nsay first', true], ['say steered', true], ['say second', false]]);
});

test('what goes with the user’s words unseen (a page’s conversation): asked as each turn of theirs begins, the line above the words, the agent given both', async () => {
  const asked: string[] = [];
  let page = 'First page';
  const r = await rig({
    turnContext: (thread) => {
      asked.push(thread.id);
      return Promise.resolve({ context: pageAttachment({ title: page, url: `https://example.invalid/${page.length}`, text: `The text of ${page}.`, selection: '' }), notice: aboutLine(page, page === 'First page' && asked.length === 1, false) });
    },
  });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Read it.' });
  const one = await r.until(thread.id, idle(1), 'the first turn');
  // In the turn: the line, then the user's own words alone, then the answer (the attachment was read as data, not said back).
  assert.deepEqual(one.entries.map((entry) => [entry.kind, entry.kind === 'tool' ? entry.name : entry.text]), [
    ['notice', 'About: First page'],
    ['user', 'say Read it.'],
    ['text', 'Read it.'],
  ]);
  const log = (): Array<{ page: string; rest: string }> => readFileSync(path.join(path.dirname(r.dir), 'fake-store', 'page-asks.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { page: string; rest: string });
  assert.deepEqual(log().map((entry) => [entry.page.includes('The text of First page.'), entry.rest]), [[true, 'say Read it.']]);
  // A message sent while a turn runs is asked for when its own turn begins, with the page as it is then.
  await r.engine.send(thread.id, { text: 'count 200' });
  await r.until(thread.id, (t) => t.status === 'working', 'the second turn runs');
  await r.engine.send(thread.id, { text: 'say Queued.' });
  page = 'Second page';
  const three = await r.until(thread.id, (t) => idle(3)(t) && t.queue.length === 0, 'the queued turn');
  assert.deepEqual(three.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['About: First page', 'Now about: First page', 'Now about: Second page']);
  assert.ok(log().at(-1)!.page.includes('The text of Second page.'));
  assert.equal(log().at(-1)!.rest, 'say Queued.');
  // Words that are not the user's own (a report of a task it started) are given nothing.
  const before = asked.length;
  r.engine.report(thread.id, 'The task “x” ended.');
  await r.until(thread.id, idle(4), 'the report');
  assert.equal(asked.length, before);
});

test('a goal: the agent is asked to go on after each turn until its answer says it is met; it pauses after its turns, when stopped, and when Mozel closes', async () => {
  const r = await rig({ goalTurns: 3 });
  const thread = start(r);
  const goalLines = (t: AgentThread): string[] => t.entries.filter((entry) => entry.kind === 'user' && entry.origin === 'goal').map((entry) => (entry.kind === 'user' ? entry.text.split('\n')[0]! : ''));
  // Met in its first turn: the stand-in ends its answer with the words.
  r.engine.setGoal(thread.id, 'say Goal met');
  const met = await r.until(thread.id, (t) => t.goal?.state === 'met' && t.status === 'idle', 'the goal met');
  assert.equal(met.turns.length, 1);
  assert.deepEqual([met.goal!.turns, met.goal!.why], [1, '']);
  assert.deepEqual(goalLines(met), ['Work towards this goal over as many turns as it takes. When it is met, end your answer with a line that says only: Goal met.']);
  assert.equal(said(met).at(-1), 'Goal met');
  // Never met: asked to go on twice more, then paused with why.
  r.engine.setGoal(thread.id, 'say Not yet');
  const paused = await r.until(thread.id, (t) => t.goal?.state === 'paused' && t.status === 'idle', 'the goal paused');
  assert.deepEqual([paused.turns.length, paused.goal!.turns, paused.goal!.why], [4, 3, '3 turns without its being met']);
  assert.deepEqual(goalLines(paused).slice(1).map((line) => line.split('.')[0]), ['Work towards this goal over as many turns as it takes', 'Go on towards the goal', 'Go on towards the goal']);
  // A message of the user's while it rests is the user's, and the goal does not take it up.
  await r.engine.send(thread.id, { text: 'say Mine.' });
  const mine = await r.until(thread.id, idle(5), 'the user’s own turn');
  assert.deepEqual([mine.goal!.state, said(mine).at(-1)], ['paused', 'Mine.']);
  // Stopped while it works: paused, "Stopped". Cleared: gone.
  r.engine.setGoal(thread.id, 'count 1500');
  await r.until(thread.id, (t) => said(t).join('').length > 60 && t.status === 'working', 'the goal at work');
  r.engine.interrupt(thread.id);
  const stopped = await r.until(thread.id, (t) => t.goal?.state === 'paused' && t.status === 'idle', 'the goal stopped');
  assert.equal(stopped.goal!.why, 'Stopped');
  r.engine.goal(thread.id, 'clear');
  assert.equal(r.thread(thread.id).goal, null);
  assert.throws(() => r.engine.goal(thread.id, 'resume'), /There is no goal here/);
  assert.throws(() => r.engine.setGoal(thread.id, '   '), /A goal needs words/);
  // At work when Mozel closes: read back paused, with why.
  r.engine.setGoal(thread.id, 'count 1500');
  await r.until(thread.id, (t) => t.status === 'working', 'the goal at work again');
  await r.engine.shutdown();
  const second = await r.again();
  assert.deepEqual([second.thread(thread.id).goal?.state, second.thread(thread.id).goal?.why], ['paused', 'Mozel was closed while it worked']);
});

test('a turn that is stopped ends as interrupted with what was said until then; what was queued stays for the user', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'count 1500' });
  await r.until(thread.id, (t) => said(t).join('').length > 20, 'some counting');
  await r.engine.send(thread.id, { text: 'say queued' });
  r.engine.interrupt(thread.id);
  const done = await r.until(thread.id, idle(1), 'the stopped turn');
  assert.equal(done.turns[0]!.status, 'interrupted');
  assert.equal(done.turns[0]!.error, null);
  assert.match(said(done)[0]!, /^1\n2\n3/);
  assert.equal(done.entries.some((entry) => (entry.kind === 'text' || entry.kind === 'thinking') && entry.streaming), false);
  // Not sent by itself after a stop; sent only on request.
  assert.deepEqual(done.queue.map((q) => q.text), ['say queued']);
  assert.deepEqual(r.attention, []);
  await r.engine.sendQueued(thread.id, done.queue[0]!.id);
  const after = await r.until(thread.id, idle(2), 'the queued message as a turn');
  assert.deepEqual(said(after).slice(-1), ['queued']);
  assert.deepEqual(after.queue, []);
});

test('what each turn changed is kept, and a turn is taken back: the files, the conversation, and what the agent remembers', async () => {
  const r = await rig({ git: true });
  const thread = start(r, { access: 'accept-edits' });
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, idle(1), 'turn one');
  await r.engine.send(thread.id, { text: 'write b.txt made in turn two\nwrite notes.txt changed in turn two' });
  const two = await r.until(thread.id, (t) => idle(2)(t) && t.turns[1]!.files !== null, 'turn two and its checkpoint');
  await r.engine.send(thread.id, { text: 'write c.txt made in turn three' });
  const three = await r.until(thread.id, (t) => idle(3)(t) && t.turns[2]!.files !== null, 'turn three and its checkpoint');

  // What a turn changed, from its two checkpoints.
  assert.deepEqual(two.turns.map((t) => t.files), [0, 2]);
  assert.deepEqual(await r.engine.turnFiles(thread.id, three.turns[1]!.id), [{ path: 'b.txt', status: 'A' }, { path: 'notes.txt', status: 'M' }]);
  assert.match(await r.engine.turnDiff(thread.id, three.turns[1]!.id, 'notes.txt'), /^-first line\n\+changed in turn two$/m);
  assert.deepEqual(await r.engine.turnFiles(thread.id, three.turns[2]!.id), [{ path: 'c.txt', status: 'A' }]);
  // The user's own index and branch were never touched by the checkpoints.
  assert.equal(sh(r.project, 'log', '--oneline').split('\n').length, 1);
  assert.equal(sh(r.project, 'diff', '--cached', '--name-only'), '');

  // Back to before turn two, files too.
  const result = await r.engine.rewind(thread.id, three.turns[1]!.id, true);
  assert.deepEqual(result, { ok: true, message: '', text: 'write b.txt made in turn two\nwrite notes.txt changed in turn two' });
  const back = r.thread(thread.id);
  assert.equal(back.turns.length, 1);
  assert.deepEqual(back.entries.map((entry) => entry.kind), ['user', 'text']);
  assert.equal(existsSync(path.join(r.project, 'b.txt')), false);
  assert.equal(existsSync(path.join(r.project, 'c.txt')), false);
  assert.equal(readFileSync(path.join(r.project, 'notes.txt'), 'utf8'), 'first line\n');
  assert.deepEqual(back.rewind, { keep: three.turns[0]!.anchor, drop: three.turns[1]!.anchor });

  // The agent itself no longer knows of the turns that were taken back, and goes on as a session of its own.
  await r.engine.send(thread.id, { text: 'recall' });
  const after = await r.until(thread.id, idle(2), 'the turn after taking back');
  assert.deepEqual(said(after).slice(-1), ['I remember: say one']);
  assert.notEqual(after.sessionRef, three.sessionRef);
  assert.equal(after.rewind, null);

  // The conversation alone: the files stay.
  await r.engine.send(thread.id, { text: 'write d.txt kept' });
  const four = await r.until(thread.id, idle(3), 'another turn');
  assert.equal((await r.engine.rewind(thread.id, four.turns[2]!.id, false)).ok, true);
  assert.equal(existsSync(path.join(r.project, 'd.txt')), true);
  assert.equal(r.thread(thread.id).turns.length, 2);
});

test('a plan is presented first; approved with a leave, it is carried out under that leave', async () => {
  const r = await rig();
  const thread = start(r, { plan: true });
  await r.engine.send(thread.id, { text: 'write planned.txt as planned\nsay Built.' });
  const waiting = await r.until(thread.id, (t) => t.requests.length === 1, 'the plan');
  const request = waiting.requests[0]!;
  assert.equal(request.kind, 'plan');
  assert.match(request.kind === 'plan' ? request.plan : '', /^# Plan\n\n- write planned.txt as planned/);
  assert.equal(existsSync(path.join(r.project, 'planned.txt')), false);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow', access: 'accept-edits' });
  const done = await r.until(thread.id, idle(1), 'the turn that builds it');
  assert.equal(readFileSync(path.join(r.project, 'planned.txt'), 'utf8'), 'as planned\n');
  assert.deepEqual([done.plan, done.access], [false, 'accept-edits']);
  // The plan stays readable in the conversation, at the call that presented it.
  const plan = tools(done).find((t) => t.tool === 'plan')!;
  assert.match(plan.detail, /write planned.txt/);
  assert.equal(r.events.filter((e) => e.event.type === 'request').length, 1);

  // A plan that is turned down: nothing is built.
  r.engine.configure(thread.id, { plan: true });
  await r.engine.send(thread.id, { text: 'write never.txt x' });
  const again = await r.until(thread.id, (t) => t.requests.length === 1, 'the second plan');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'deny', text: 'Smaller, please.' });
  const kept = await r.until(thread.id, idle(2), 'the turn that keeps planning');
  assert.equal(existsSync(path.join(r.project, 'never.txt')), false);
  assert.equal(kept.plan, true);
});

test('another model is taken up by the running program; full access starts it again with that leave', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'which' });
  const first = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(said(first), ['model=stand-in-1 effort=medium mode=default skip=false']);
  r.engine.configure(thread.id, { model: 'stand-in-large' });
  await r.engine.send(thread.id, { text: 'which' });
  const second = await r.until(thread.id, idle(2), 'the second turn');
  assert.deepEqual(said(second).slice(-1), ['model=stand-in-large effort=medium mode=default skip=false']);
  // Full access and another effort are settings of the start: the program is started again, and goes on with the same conversation.
  r.engine.configure(thread.id, { access: 'full', effort: 'high' });
  await r.engine.send(thread.id, { text: 'which\nrecall' });
  const third = await r.until(thread.id, idle(3), 'the third turn');
  assert.deepEqual(said(third).slice(-2), ['model=stand-in-large effort=high mode=bypassPermissions skip=true', 'I remember: which | which']);
  assert.equal(third.sessionRef, first.sessionRef);
});

test('a question of the agent’s, a list it keeps, a sub-agent, and a picture', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'todo read it | change it | test it\nask Which colour? | Red | Blue\nagent look around', images: [{ mediaType: 'image/png', data: Buffer.from('not really a png').toString('base64') }] });
  const waiting = await r.until(thread.id, (t) => t.requests.length === 1, 'the question');
  const request = waiting.requests[0]!;
  assert.equal(request.kind, 'question');
  assert.deepEqual(request.kind === 'question' && request.questions[0]!.options.map((o) => o.label), ['Red', 'Blue']);
  assert.deepEqual(waiting.todos, [{ text: 'read it', status: 'done' }, { text: 'change it', status: 'active' }, { text: 'test it', status: 'pending' }]);
  r.engine.answer(thread.id, { requestId: request.id, answers: { 0: ['Blue'] } });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.deepEqual(said(done).filter((text) => !text.startsWith('Sub-agent')), ['I see 1 picture.', 'You chose Blue.']);
  // What the sub-agent said stands under the call that started it.
  const task = tools(done).find((t) => t.tool === 'agent')!;
  const work = blocksOf(done.entries).find((block) => block.kind === 'work' && block.tools.includes(task));
  assert.deepEqual(work?.kind === 'work' && work.inside.get(task.id)?.map((entry) => entry.kind === 'text' && entry.text), ['Sub-agent: look around']);
  // The picture is kept with the thread and can be shown again.
  const user = done.entries.find((entry) => entry.kind === 'user')!;
  assert.equal(user.kind === 'user' && user.images.length, 1);
  const image = await r.engine.image(thread.id, user.kind === 'user' ? user.images[0]! : '');
  assert.equal(Buffer.from(image!.data, 'base64').toString(), 'not really a png');
  assert.equal(await r.engine.image(thread.id, '../../etc/passwd'), null);
});

test('a program that is not there, one that ends in the middle, and a conversation the provider has lost', async () => {
  const missing = await rig({ command: '/nowhere/claude' });
  const none = start(missing);
  await missing.engine.send(none.id, { text: 'say hello' });
  const failed = await missing.until(none.id, (t) => t.status === 'failed', 'the failure');
  assert.match(failed.turns[0]!.error ?? '', /was not found/);
  assert.deepEqual(missing.attention, ['failed']);

  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say before\nexit 3' });
  const broken = await r.until(thread.id, (t) => t.status === 'failed', 'the turn its program left');
  assert.equal(broken.turns[0]!.status, 'failed');
  assert.deepEqual(said(broken), ['before']);
  // The next message starts it again. The stand-in never wrote that session down: it is said once, and the message goes to a new one,
  // after Mozel's note on the turn its program left (shared/cut-turn.ts; the stand-in says each line of it back).
  await r.engine.send(thread.id, { text: 'say after' });
  const next = await r.until(thread.id, idle(2), 'the turn after');
  assert.deepEqual(said(next), [
    'before',
    'You said: <mozel-note>',
    'You said: This note is from Mozel, not from the user.',
    'You said: Your last turn was cut off: your program ended while it ran.',
    'You said: It had made no tool call.',
    'You said: </mozel-note>',
    'after',
  ]);
  assert.deepEqual(next.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text), ['The agent no longer has this conversation. It goes on from here without what was said before.']);
  assert.notEqual(next.sessionRef, broken.sessionRef);
});

test('what the program offers is asked of it; nothing of the account in its answer is kept or told', async () => {
  const r = await rig();
  const catalog = await r.engine.catalog('stand-in');
  assert.deepEqual(catalog.models.map((model) => [model.id, model.efforts.length]), [['default', 3], ['stand-in-large', 4], ['stand-in-small', 0]]);
  assert.deepEqual(catalog.commands.map((command) => command.name), ['compact', 'context', 'review']);
  assert.equal(catalog.version, '0.0.0-standin');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say hi' });
  await r.until(thread.id, idle(1), 'a turn');
  await r.engine.flush();
  const everything = [JSON.stringify(r.engine.view(thread.id)), JSON.stringify(r.events), ...readdirSync(r.dir).filter((name) => name.endsWith('.json')).map((name) => readFileSync(path.join(r.dir, name), 'utf8'))].join('\n');
  for (const secret of ['someone@example.invalid', 'Stand-in Org', 'subscriptionType']) assert.equal(everything.includes(secret), false, secret);
  assert.equal(await r.engine.installed('stand-in'), true);
});

test('a conversation that is let go: its program ends, and its file, pictures and checkpoints are removed', async () => {
  const r = await rig({ git: true });
  const thread = start(r, { access: 'accept-edits' });
  await r.engine.send(thread.id, { text: 'write gone.txt x' });
  await r.until(thread.id, (t) => idle(1)(t) && t.turns[0]!.after !== null, 'the turn');
  await r.engine.flush();
  assert.equal(existsSync(path.join(r.dir, `${thread.id}.json`)), true);
  assert.notEqual(sh(r.project, 'for-each-ref', 'refs/mozel/'), '');
  await r.engine.remove(thread.id);
  assert.equal(r.engine.has(thread.id), false);
  assert.equal(existsSync(path.join(r.dir, `${thread.id}.json`)), false);
  assert.equal(sh(r.project, 'for-each-ref', 'refs/mozel/'), '');
  await assert.rejects(r.engine.send(thread.id, { text: 'say more' }), /Unknown conversation/);
});

test('the end of a turn is on disk at once, not a moment later: quitting right after it loses nothing', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Last words.' });
  await r.until(thread.id, idle(1), 'the turn');
  // Nobody flushes here. A thread is otherwise saved 400 ms after it last changed: well before that, the turn is in its file.
  const file = path.join(r.dir, `${thread.id}.json`);
  // The answer's words are written as they come and the turn's end a moment after them (two writes): wait for the end,
  // which a slow machine writes some milliseconds after the words, still well inside the 400 ms.
  const ended = (text: string): boolean => {
    try {
      return (JSON.parse(text) as { thread: AgentThread }).thread.turns[0]?.status === 'completed';
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 250;
  let kept = '';
  while (Date.now() < deadline && !ended(kept)) {
    kept = existsSync(file) ? readFileSync(file, 'utf8') : '';
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(kept.includes('Last words.'), true, 'the answer is not in the file 250 ms after the turn ended');
  assert.equal(ended(kept), true, 'the end of the turn is not in the file 250 ms after the turn ended');
});

test('a branch knows what was said before a turn and is a conversation of its own', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, idle(1), 'turn one');
  await r.engine.send(thread.id, { text: 'say two' });
  const two = await r.until(thread.id, idle(2), 'turn two');
  // Branched off before turn two: it has turn one, and has told the agent nothing yet.
  const branch = r.engine.fork(thread.id, two.turns[1]!.id);
  assert.notEqual(branch.id, thread.id);
  assert.deepEqual([branch.title, branch.turns.length, said(branch), branch.cwd, branch.sessionRef], ['Branch · A task', 1, ['one'], two.cwd, two.sessionRef]);
  assert.deepEqual(branch.rewind, { keep: two.turns[0]!.anchor, drop: two.turns[1]!.anchor, fork: true });
  await r.engine.send(branch.id, { text: 'recall' });
  const branched = await r.until(branch.id, idle(2), 'the branch’s own turn');
  assert.deepEqual(said(branched).slice(-1), ['I remember: say one']);
  assert.notEqual(branched.sessionRef, two.sessionRef);
  assert.equal(branched.rewind, null);
  // The conversation it came from is as it was, and goes on with all it knew.
  await r.engine.send(thread.id, { text: 'recall' });
  const source = await r.until(thread.id, idle(3), 'the source’s next turn');
  assert.deepEqual(said(source).slice(-1), ['I remember: say one | say two']);
  assert.equal(source.sessionRef, two.sessionRef);
  // Off the first message there is nothing to know: a conversation that begins anew, with nothing said about it.
  const empty = r.engine.fork(thread.id, two.turns[0]!.id);
  assert.deepEqual([empty.turns.length, empty.entries.length, empty.sessionRef, empty.rewind], [0, 0, null, null]);
  // Off no turn at all: a conversation on the side, which knows everything said so far.
  const side = r.engine.fork(thread.id, null, 'What was that?');
  assert.deepEqual([side.title, side.turns.length, side.rewind], ['What was that?', 3, { keep: source.turns[2]!.anchor, drop: null, fork: true }]);
  await r.engine.send(side.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(side.id, idle(4), 'the side conversation’s turn')).slice(-1), ['I remember: say one | say two | recall']);
  assert.equal(r.thread(thread.id).turns.length, 3);
});

test('a new session in the same conversation: the agent forgets, the page keeps it all, and a take-back never reaches behind it', async () => {
  const r = await rig();
  const thread = start(r);
  const notices = (): string[] => r.thread(thread.id).entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text);
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, idle(1), 'turn one');
  await r.engine.send(thread.id, { text: 'say two' });
  const two = await r.until(thread.id, idle(2), 'turn two');
  // Not while it works: there is no new session to begin under a turn that runs.
  await r.engine.send(thread.id, { text: 'count 50' });
  await r.until(thread.id, (t) => t.status === 'working', 'the turn that counts');
  assert.throws(() => r.engine.fresh(thread.id), /at work/);
  r.engine.interrupt(thread.id);
  await r.until(thread.id, idle(3), 'the stop');
  // Said once in the conversation; every turn stays, and none of them can be taken up from any more.
  r.engine.fresh(thread.id);
  assert.deepEqual([r.thread(thread.id).sessionRef, r.thread(thread.id).turns.length, r.thread(thread.id).turns.map((turn) => turn.anchor)], [null, 3, [null, null, null]]);
  assert.deepEqual(notices(), ['A new session: the agent goes on from here without what was said before.']);
  await r.engine.send(thread.id, { text: 'recall' });
  const anew = await r.until(thread.id, idle(4), 'the turn in the new session');
  assert.deepEqual(said(anew).slice(-1), ['I remember: nothing before this']);
  assert.notEqual(anew.sessionRef, two.sessionRef);
  // The first turn of the new session taken back: nothing of that session is left, and the old one is not taken up again.
  assert.equal((await r.engine.rewind(thread.id, anew.turns[3]!.id, false)).ok, true);
  assert.deepEqual([r.thread(thread.id).turns.length, r.thread(thread.id).sessionRef, r.thread(thread.id).rewind], [3, null, null]);
  await r.engine.send(thread.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(thread.id, idle(4), 'the turn after the take-back')).slice(-1), ['I remember: nothing before this']);
  // A turn from before the new session taken back: the page shows the first turn still, the agent knows nothing of it, and that is said.
  assert.equal((await r.engine.rewind(thread.id, two.turns[1]!.id, false)).ok, true);
  assert.deepEqual([r.thread(thread.id).turns.length, r.thread(thread.id).sessionRef], [1, null]);
  assert.deepEqual(notices(), ['A new session from here: what was said before goes with the next message.']);
  await r.engine.send(thread.id, { text: 'recall' });
  assert.deepEqual(said(await r.until(thread.id, idle(2), 'the turn after the second take-back')).slice(-1), ['I remember: nothing before this']);
  // A branch off a turn the agent can no longer take up says so as well.
  const branch = r.engine.fork(thread.id, r.thread(thread.id).turns[1]!.id);
  assert.deepEqual([branch.turns.length, branch.sessionRef, branch.rewind], [1, null, null]);
  assert.deepEqual(branch.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text).slice(-1), ['A branch in a new session: what was said before goes with its first message.']);
  assert.equal(branch.handoff, 'Stand-in');
});

test('a command that failed says the code it left with; what it printed stays what it printed', async () => {
  const r = await rig();
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'run echo fine\nrun sh -c "echo broken >&2; exit 3"' });
  const done = await r.until(thread.id, idle(1), 'the turn with both commands');
  assert.deepEqual(tools(done).map((entry) => [entry.status, entry.exitCode, entry.output.trim()]), [['done', null, 'fine'], ['failed', 3, 'broken']]);
});

test('files are not put back under another conversation at work in the same folder', async () => {
  const r = await rig({ git: true });
  const first = start(r, { access: 'accept-edits' });
  const second = start(r, { title: 'Beside' });
  await r.engine.send(first.id, { text: 'write a.txt made by the first' });
  const one = await r.until(first.id, (t) => idle(1)(t) && t.turns[0]!.files !== null, 'the first conversation’s turn and its checkpoint');
  assert.deepEqual(r.engine.sharing(first.id).map((thread) => thread.title), ['Beside']);
  // While the other counts, the folder is not put back: said in words, and nothing is touched.
  await r.engine.send(second.id, { text: 'count 50' });
  await r.until(second.id, (t) => t.status === 'working', 'the second conversation at work');
  assert.deepEqual(await r.engine.rewind(first.id, one.turns[0]!.id, true), { ok: false, message: '“Beside” is at work in the same folder: stop it before the files go back', text: '' });
  assert.equal(existsSync(path.join(r.project, 'a.txt')), true);
  assert.equal(r.thread(first.id).turns.length, 1);
  // Its conversation alone can still be taken back; and once the other rests, the files too.
  r.engine.interrupt(second.id);
  await r.until(second.id, idle(1), 'the stop');
  assert.equal((await r.engine.rewind(first.id, one.turns[0]!.id, true)).ok, true);
  assert.equal(existsSync(path.join(r.project, 'a.txt')), false);

  // One folder is the other, lies in it, or holds it; a neighbour with a like name is neither.
  assert.deepEqual(
    [sharesFolder('/w/atlas', '/w/atlas'), sharesFolder('/w/atlas/src', '/w/atlas'), sharesFolder('/w', '/w/atlas'), sharesFolder('/w/atlas-two', '/w/atlas'), sharesFolder('/w/other', '/w/atlas')],
    [true, true, true, false, false],
  );
});

test('let go the moment a turn has ended, a conversation takes the checkpoint that is still being written with it', async () => {
  const r = await rig({ git: true });
  // Several times: the checkpoint after a turn is written while other things go on, and which ends first is a race.
  for (let round = 0; round < 6; round++) {
    const thread = start(r, { access: 'accept-edits' });
    await r.engine.send(thread.id, { text: `write gone-${round}.txt x` });
    // The turn has ended; what it changed has not been read yet (the checkpoint after it is on its way).
    await r.until(thread.id, (t) => t.turns[0]?.status === 'completed', 'the end of the turn');
    await r.engine.remove(thread.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(sh(r.project, 'for-each-ref', 'refs/mozel/'), '', `round ${round}`);
  }
});

test('a turn whose checkpoint is slow does not speak for the turn after it: what waits behind a stopped turn stays', async () => {
  // The checkpoint after the first turn takes a second and a half, as it can in a large repository.
  let slow = true;
  const r = await rig({
    git: true,
    capture: async (cwd, ref) => {
      if (slow && ref.endsWith('-a')) {
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      return captureCheckpoint(cwd, ref);
    },
  });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say one' });
  await r.until(thread.id, (t) => t.status === 'idle' && t.turns[0]?.status === 'completed', 'the end of the first turn');
  // Meanwhile the conversation goes on: a second turn, a message behind it, and a stop.
  await r.engine.send(thread.id, { text: 'count 200' });
  await r.until(thread.id, (t) => t.status === 'working' && t.turns.length === 2, 'the second turn at work');
  await r.engine.send(thread.id, { text: 'say three' });
  assert.equal(r.thread(thread.id).queue.length, 1);
  r.engine.interrupt(thread.id);
  await r.until(thread.id, (t) => t.status === 'idle' && t.turns[1]?.status === 'interrupted', 'the stop');
  // The first turn's checkpoint arrives now. It must not send what waits (the turn in front was stopped), nor call the first turn news.
  await r.until(thread.id, (t) => t.turns[0]!.files !== null, 'the first turn’s checkpoint');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual([r.thread(thread.id).turns.length, r.thread(thread.id).queue.map((queued) => queued.text), r.thread(thread.id).status], [2, ['say three'], 'idle']);
  assert.deepEqual(r.attention, []);
});

test('a model the agent’s own list does not hold can be named: used, kept with the preset, offered from then on, and taken out again', async () => {
  const r = await rig();
  const thread = start(r);
  const models = (): string[] => r.engine.view(thread.id)!.catalog.models.map((model) => model.id);
  await r.engine.send(thread.id, { text: 'which' });
  await r.until(thread.id, idle(1), 'the first turn');
  const own = models();
  assert.equal(own.includes('my/model-2.5:preview'), false);
  // Named: the program is told, and the list holds it after the agent's own, said to be the user's.
  r.engine.configure(thread.id, { model: 'my/model-2.5:preview' });
  await r.engine.send(thread.id, { text: 'which' });
  assert.deepEqual(said(await r.until(thread.id, idle(2), 'the second turn')).slice(-1), ['model=my/model-2.5:preview effort=medium mode=default skip=false']);
  assert.deepEqual(models(), [...own, 'my/model-2.5:preview']);
  assert.deepEqual(r.engine.view(thread.id)!.catalog.models.at(-1), { id: 'my/model-2.5:preview', name: 'my/model-2.5:preview', says: 'A model you named', efforts: [] });
  // One of the agent's own, chosen, is not named a second time; a name with a blank in it is no name.
  r.engine.configure(thread.id, { model: own[0]! });
  assert.deepEqual(models(), [...own, 'my/model-2.5:preview']);
  assert.throws(() => r.engine.configure(thread.id, { model: 'two words' }), /not a name/);
  assert.equal(r.thread(thread.id).model, own[0]);
  // Kept over a restart of the app, for the card of the next task too.
  await r.engine.flush();
  const again = await r.again();
  assert.deepEqual((await again.engine.catalog('stand-in')).models.map((model) => model.id).slice(-1), ['my/model-2.5:preview']);
  // Taken out again: the agent's own list is what is left.
  again.engine.forgetModel('stand-in', 'my/model-2.5:preview');
  assert.deepEqual((await again.engine.catalog('stand-in')).models.map((model) => model.id), own);
});

test('words put aside are kept with the conversation over a restart, and a branch does not take them along', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say One.' });
  await r.until(thread.id, idle(1), 'the first turn');
  r.engine.stash(thread.id, 'A thought for later');
  r.engine.draft(thread.id, 'What is being written');
  assert.equal(r.thread(thread.id).stash, 'A thought for later');
  // Neither is news: no event tells the page of them.
  const told = r.events.filter((e) => e.threadId === thread.id).length;
  r.engine.stash(thread.id, 'A thought for later');
  assert.equal(r.events.filter((e) => e.threadId === thread.id).length, told);
  const branch = r.engine.fork(thread.id, null);
  assert.deepEqual([branch.stash, branch.draft], ['', '']);
  await r.engine.shutdown();
  const second = await r.again();
  assert.deepEqual([second.thread(thread.id).stash, second.thread(thread.id).draft], ['A thought for later', 'What is being written']);
  second.engine.stash(thread.id, '');
  assert.equal(second.thread(thread.id).stash, '');
});

test('the agent’s guess at the next message: asked for in the handshake, kept until the user speaks, and not there when it is not wanted', async () => {
  const r = await rig({ suggest: true });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Done.\nsuggest Run the tests now' });
  // It comes after the turn has ended: the conversation is at rest when it arrives.
  const offered = await r.until(thread.id, (t) => idle(1)(t) && t.suggestion !== null, 'the guess');
  assert.equal(offered.suggestion, 'Run the tests now');
  assert.deepEqual(said(offered), ['Done.']);
  // A turn that offers none leaves none; the user's own message took the old one away as it was sent.
  await r.engine.send(thread.id, { text: 'say Again.' });
  assert.equal(r.thread(thread.id).suggestion, null);
  await r.until(thread.id, idle(2), 'the second turn');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(r.thread(thread.id).suggestion, null);
  // Kept over a restart, with the conversation it belongs to.
  await r.engine.send(thread.id, { text: 'say Third.\nsuggest Commit it' });
  await r.until(thread.id, (t) => idle(3)(t) && t.suggestion !== null, 'the second guess');
  await r.engine.shutdown();
  assert.equal((await r.again()).thread(thread.id).suggestion, 'Commit it');

  // Not wanted: the handshake does not ask, and the stand-in (like the program) offers nothing.
  const quiet = await rig({ suggest: false });
  const other = start(quiet);
  await quiet.engine.send(other.id, { text: 'say Done.\nsuggest Run the tests now' });
  await quiet.until(other.id, idle(1), 'the turn');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(quiet.thread(other.id).suggestion, null);
});

test('a usage limit: the turn ends, the time it resets is kept, and a message held for that time goes by itself, also after a restart', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Before.\nlimit 2' });
  const hit = await r.until(thread.id, (t) => t.turns.length === 1 && t.turns[0]!.status === 'failed', 'the limit');
  const until = hit.limit?.until ?? 0;
  assert.ok(until > Date.now() && until < Date.now() + 4000, `until ${until - Date.now()} ms from now`);
  assert.equal(hit.entries.filter((entry) => entry.kind === 'notice').length, 1);
  // Held: it waits above the field, no turn begins.
  await r.engine.send(thread.id, { text: 'say After the reset.', after: until });
  assert.deepEqual(r.thread(thread.id).queue.map((queued) => [queued.text, queued.after]), [['say After the reset.', until]]);
  assert.equal(r.thread(thread.id).turns.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(r.thread(thread.id).turns.length, 1);
  // Its time has come: sent by itself, answered, and the program's "allowed" takes the limit back.
  const done = await r.until(thread.id, (t) => t.turns.length === 2 && t.turns[1]!.status === 'completed', 'the held message');
  assert.ok(Date.now() >= until, 'not before its time');
  assert.deepEqual(said(done).slice(-1), ['After the reset.']);
  assert.deepEqual([done.queue.length, done.limit], [0, null]);

  // Held over a restart: the app that comes back sends it when it is due.
  const at = Date.now() + 1200;
  await r.engine.send(thread.id, { text: 'say Held over a restart.', after: at });
  await r.engine.shutdown();
  const second = await r.again();
  assert.deepEqual(second.thread(thread.id).queue.map((queued) => queued.after), [at]);
  const later = await second.until(thread.id, (t) => t.turns.length === 3 && t.turns[2]!.status === 'completed', 'the message held over a restart');
  assert.ok(Date.now() >= at, 'not before its time');
  assert.deepEqual(said(later).slice(-1), ['Held over a restart.']);
  // A time that has passed already holds nothing: the message is sent like any other.
  await second.engine.send(thread.id, { text: 'say At once.', after: Date.now() - 5 });
  assert.equal(second.thread(thread.id).queue.length, 0);
  await second.until(thread.id, (t) => t.turns.length === 4 && t.turns[3]!.status === 'completed', 'the message with a time that has passed');
});

test('a conversation put to sleep says nothing of itself until its time has come, and then what it would have said; the user’s own word wakes it', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say One.' });
  await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(r.attention, ['done']);
  // Asleep for a second and a half: a turn that ends meanwhile, and a request, are not told.
  const until = Date.now() + 1500;
  r.engine.snooze(thread.id, until);
  assert.equal(r.thread(thread.id).snooze, until);
  await r.engine.send(thread.id, { text: 'say Two.' });
  // (The user's own message wakes it: they are there.)
  assert.equal(r.thread(thread.id).snooze, null);
  await r.until(thread.id, idle(2), 'the second turn');
  assert.deepEqual(r.attention, ['done', 'done']);

  // Put to sleep while a turn runs that will ask: nothing is said when it asks…
  await r.engine.send(thread.id, { text: 'wait 300\nwrite notes.txt changed while asleep' });
  const later = Date.now() + 1800;
  r.engine.snooze(thread.id, later);
  const asking = await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  assert.equal(asking.snooze, later);
  assert.deepEqual(r.attention, ['done', 'done']);
  // …and when its time has come it wakes and says that it asks.
  const woken = await r.until(thread.id, (t) => t.snooze === null, 'the waking');
  assert.ok(Date.now() >= later, 'not before its time');
  assert.equal(woken.requests.length, 1);
  assert.deepEqual(r.attention, ['done', 'done', 'request']);
  r.engine.answer(thread.id, { requestId: woken.requests[0]!.id, choice: 'allow' });
  await r.until(thread.id, idle(3), 'the third turn');

  // Woken by hand; a time that has passed is no sleep; kept over a restart, a branch does not sleep with it.
  r.engine.snooze(thread.id, Date.now() + 60_000);
  r.engine.snooze(thread.id, null);
  assert.equal(r.thread(thread.id).snooze, null);
  r.engine.snooze(thread.id, Date.now() - 5);
  assert.equal(r.thread(thread.id).snooze, null);
  const kept = Date.now() + 3_600_000;
  r.engine.snooze(thread.id, kept);
  assert.equal(r.engine.fork(thread.id, null).snooze, null);
  await r.engine.shutdown();
  assert.equal((await r.again()).thread(thread.id).snooze, kept);
});

test('a conversation is settled only at rest: its program ends, it is kept over a restart, and it goes on when it is brought back', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say One.' });
  await r.until(thread.id, idle(1), 'the first turn');
  // Not while it works, not while it asks, not while a message waits to be sent.
  await r.engine.send(thread.id, { text: 'wait 200\nwrite notes.txt changed before settling' });
  assert.throws(() => r.engine.settle(thread.id), /still at work/);
  const asking = await r.until(thread.id, (t) => t.requests.length === 1, 'the request');
  assert.throws(() => r.engine.settle(thread.id), /asks you something/);
  r.engine.answer(thread.id, { requestId: asking.requests[0]!.id, choice: 'allow' });
  await r.until(thread.id, idle(2), 'the second turn');
  await r.engine.send(thread.id, { text: 'say Later.', after: Date.now() + 60_000 });
  assert.throws(() => r.engine.settle(thread.id), /still waits to be sent/);
  r.engine.editQueued(thread.id, r.thread(thread.id).queue[0]!.id, null);
  assert.equal(r.thread(thread.id).settled, null);

  // At rest: settled now. What slept is awake, nothing of it is unread, and it calls for nobody.
  r.engine.snooze(thread.id, Date.now() + 60_000);
  const before = Date.now();
  r.engine.settle(thread.id);
  const settled = r.thread(thread.id);
  assert.ok(settled.settled !== null && settled.settled >= before);
  assert.deepEqual([settled.snooze, settled.unseen, settled.status], [null, false, 'idle']);
  assert.equal(r.engine.list().find((line) => line.id === thread.id)!.settled, settled.settled);
  // Kept over a restart, with everything that was said.
  await r.engine.shutdown();
  const again = await r.again();
  assert.equal(again.thread(thread.id).settled, settled.settled);
  assert.equal(said(again.thread(thread.id))[0], 'One.');
  assert.equal(again.thread(thread.id).turns.length, 2);
  // Brought back, it goes on from where it was: the agent still knows what was said.
  again.engine.unsettle(thread.id);
  assert.equal(again.thread(thread.id).settled, null);
  await again.engine.send(thread.id, { text: 'recall' });
  await again.until(thread.id, idle(3), 'the turn after it came back');
  assert.match(said(again.thread(thread.id)).at(-1) ?? '', /^I remember: say One\./);
  // A branch of a settled conversation is not settled with it.
  again.engine.settle(thread.id);
  assert.equal(again.engine.fork(thread.id, null).settled, null);
});

test('a report of a task this agent started: said at once when it rests, after the turn when it works, several as one, and kept as Mozel’s', async () => {
  const r = await rig();
  const thread = start(r);
  const reports = (t: AgentThread): string[] => t.entries.filter((entry) => entry.kind === 'user' && entry.origin === 'report').map((entry) => (entry.kind === 'user' ? entry.text.split('\n')[0]! : ''));
  // At rest: it begins a turn of its own at once.
  r.engine.report(thread.id, taskReport({ id: 'k1', title: 'Write the tests' }, 'completed', 'All six pass.', null));
  const one = await r.until(thread.id, idle(1), 'the first report');
  assert.deepEqual(reports(one), ['Mozel reports on a task you started. read_task reads more of one; message_task says something to it.']);
  assert.ok(said(one).includes('You said: > All six pass.'), JSON.stringify(said(one)));
  // At work: two reports wait for the turn to end, and go as one message.
  await r.engine.send(thread.id, { text: 'wait 600\nsay Working.' });
  await r.until(thread.id, (t) => t.status === 'working', 'the user’s turn');
  r.engine.report(thread.id, taskReport({ id: 'k2', title: 'Fix the parser' }, 'failed', '', 'The program exited'));
  r.engine.report(thread.id, taskReport({ id: 'k3', title: 'Read the docs' }, 'completed', '', null));
  const two = await r.until(thread.id, idle(3), 'the user’s turn and the reports after it');
  assert.deepEqual(reports(two).slice(-1), ['Mozel reports on 2 tasks you started. read_task reads more of one; message_task says something to it.']);
  const last = two.entries.filter((entry) => entry.kind === 'user').at(-1);
  assert.match(last?.kind === 'user' ? last.text : '', /The task “Fix the parser” \(id k2\), which you started, failed: The program exited\.\n\nThe task “Read the docs” \(id k3\), which you started, ended its turn without a word\./);
  // A settled conversation is told nothing.
  r.engine.settle(thread.id);
  r.engine.report(thread.id, taskReport({ id: 'k4', title: 'Late' }, 'completed', 'x', null));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(r.thread(thread.id).turns.length, 3);
});

test('a program that left something running is not put to rest; once nothing runs behind it, it is', async () => {
  let holding = true;
  const r = await rig({ idleMs: 80, holds: () => holding });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say Started.' });
  await r.until(thread.id, idle(1), 'the turn');
  const pid = r.engine.pid(thread.id);
  assert.ok(pid !== null && pid > 1, 'the program runs, with a process');
  // Several rests go by: it stays, since something it started still runs.
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(r.engine.pid(thread.id), pid);
  holding = false;
  const deadline = Date.now() + 5_000;
  while (r.engine.pid(thread.id) !== null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(r.engine.pid(thread.id), null, 'put to rest once nothing runs behind it');
});

test('a preset that is a profile: a conversation starts with its model, access and plan unless the caller chose', async () => {
  const r = await rig({ profile: { model: 'stand-in-large', access: 'accept-edits', plan: true } });
  const plain = start(r);
  assert.deepEqual([plain.model, plain.access, plain.plan], ['stand-in-large', 'accept-edits', true]);
  // What the caller gives stands, also "the program's own model" (null) and "no plan".
  const chosen = start(r, { model: null, access: 'supervised', plan: false });
  assert.deepEqual([chosen.model, chosen.access, chosen.plan], [null, 'supervised', false]);
});

test('what goes with a question’s answer is kept in the conversation’s own folder; a copy from anywhere else is not named', async () => {
  const r = await rig();
  const thread = start(r);
  const own = path.join(r.engine.filesDir(thread.id), 'answers');
  const kept = await r.engine.keepAnswerFiles(thread.id, [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }, { mediaType: 'text/html', data: 'PGI+' }], ['/etc/hosts', path.join(own, 'abcd1234-plan.txt')]);
  assert.equal(kept.length, 2);
  assert.match(kept[0]!, /\/answers\/[0-9a-f]{8}-picture-1\.png$/);
  assert.equal(path.dirname(kept[0]!), own);
  assert.equal(existsSync(kept[0]!), true);
  assert.equal(kept[1], path.join(own, 'abcd1234-plan.txt'));
  assert.deepEqual(await r.engine.keepAnswerFiles('no-such-thread', [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }], []), []);
});

test('what goes when a conversation goes back is put aside whole, is there after a restart, and comes back as a conversation of its own', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say One.' });
  await r.until(thread.id, idle(1), 'the first turn');
  await r.engine.send(thread.id, { text: 'say Two.' });
  await r.until(thread.id, idle(2), 'the second turn');
  await r.engine.send(thread.id, { text: 'say Three.' });
  const three = await r.until(thread.id, idle(3), 'the third turn');
  assert.deepEqual(r.engine.asidesOf(thread.id), []);
  // Back to before the second turn: the conversation keeps one; all three are put aside, the second named as the first that went.
  assert.equal((await r.engine.rewind(thread.id, three.turns[1]!.id, false)).ok, true);
  assert.equal(r.thread(thread.id).turns.length, 1);
  const [aside] = r.engine.asidesOf(thread.id);
  assert.ok(aside);
  assert.deepEqual([aside.of, aside.first, aside.files, aside.thread.turns.length], [thread.id, three.turns[1]!.id, false, 3]);
  assert.deepEqual(said(aside.thread), ['One.', 'Two.', 'Three.']);
  // In a session of nobody's: brought back, what it shows goes with its first message.
  assert.deepEqual([aside.thread.sessionRef, aside.thread.rewind, aside.thread.handoff], [null, null, 'Stand-in']);
  // While it lies there it is no conversation: no list names it.
  assert.equal(r.engine.list().some((line) => line.id === aside.id), false);
  assert.equal(r.engine.has(aside.id), false);
  // Going back a second time puts aside what it was then, the newest first.
  await r.engine.send(thread.id, { text: 'say Two, again.' });
  const again = await r.until(thread.id, idle(2), 'the turn after going back');
  assert.equal((await r.engine.rewind(thread.id, again.turns[1]!.id, false)).ok, true);
  assert.deepEqual(r.engine.asidesOf(thread.id).map((one) => one.thread.turns.length), [2, 3]);

  // After a restart both are still there, and the conversation that went back is as it was.
  await r.engine.shutdown();
  const next = await r.again();
  assert.equal(next.thread(thread.id).turns.length, 1);
  assert.deepEqual(next.engine.asidesOf(thread.id).map((one) => [one.id === aside.id, one.thread.turns.length]), [[false, 2], [true, 3]]);
  // Brought back: a conversation of its own, named for what it is first, with everything it held; the other stays put aside.
  const back = next.engine.bringAsideBack(aside.id);
  assert.ok(back);
  assert.deepEqual([back.id, back.title, back.turns.length, back.status], [aside.id, 'Kept · A task', 3, 'idle']);
  assert.equal(next.engine.has(aside.id), true);
  assert.deepEqual(back.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text).slice(-1), ['Brought back as it was before it went back: a new session, and what was said before goes with its first message.']);
  assert.deepEqual(next.engine.asidesOf(thread.id).map((one) => one.thread.turns.length), [2]);
  assert.equal(next.engine.bringAsideBack(aside.id), null);
  // It goes on in a session of its own, knowing nothing but what goes with its first message.
  await next.engine.send(back.id, { text: 'say Four.' });
  const four = await next.until(back.id, idle(4), 'the turn of what was brought back');
  assert.deepEqual(said(four).slice(-1), ['Four.']);
  assert.equal(existsSync(path.join(next.dir, 'aside', `${aside.id}.json`)), false);
  // The conversation is let go: what was put aside of it goes with it.
  await next.engine.remove(thread.id);
  assert.deepEqual(next.engine.asidesOf(thread.id), []);
});

test('what was put aside is kept for a week and no longer', async () => {
  let now = Date.UTC(2026, 10, 18, 9, 0, 0);
  const r = await rig({ now: () => now });
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'say One.' });
  await r.until(thread.id, idle(1), 'the first turn');
  await r.engine.send(thread.id, { text: 'say Two.' });
  const two = await r.until(thread.id, idle(2), 'the second turn');
  assert.equal((await r.engine.rewind(thread.id, two.turns[1]!.id, false)).ok, true);
  now += 6 * 24 * 60 * 60_000;
  assert.equal(r.engine.asidesOf(thread.id).length, 1);
  now += 2 * 24 * 60 * 60_000;
  assert.deepEqual(r.engine.asidesOf(thread.id), []);
});

test('another agent’s words keep who said them: waiting behind a turn, read back from disk, and when their turn comes; only the user’s own waiting words are rewritten', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'wait 400\nsay first' });
  await r.until(thread.id, (t) => t.status === 'working', 'the first turn at work');
  await r.engine.send(thread.id, { text: 'say from a teammate', origin: 'teammate', from: 'thread-a' });
  await r.engine.send(thread.id, { text: 'say from the user' });
  const waiting = r.thread(thread.id).queue;
  assert.deepEqual(waiting.map((q) => [q.text, q.origin ?? null, q.from ?? null]), [['say from a teammate', 'teammate', 'thread-a'], ['say from the user', null, null]]);
  // The queue as kept is read back with its sender.
  const kept = threadFromRecord(JSON.parse(JSON.stringify(r.thread(thread.id))), Date.now());
  assert.deepEqual(kept?.queue.map((q) => [q.origin ?? null, q.from ?? null]), [['teammate', 'thread-a'], [null, null]]);
  // Another agent's words are not changed; they may be taken out. The user's own may be changed.
  assert.throws(() => r.engine.editQueued(thread.id, waiting[0]!.id, 'say changed'), /Another agent’s words are not changed/);
  r.engine.editQueued(thread.id, waiting[1]!.id, 'say from the user, changed');
  const done = await r.until(thread.id, (t) => idle(3)(t) && t.queue.length === 0, 'the two waiting messages as turns');
  const users = done.entries.filter((entry) => entry.kind === 'user');
  assert.deepEqual(users.map((entry) => [entry.text, entry.origin ?? null, entry.from ?? null]), [
    ['wait 400\nsay first', null, null],
    ['say from a teammate', 'teammate', 'thread-a'],
    ['say from the user, changed', null, null],
  ]);
  // And a conversation as kept is read back with them.
  const back = threadFromRecord(JSON.parse(JSON.stringify(done)), Date.now());
  assert.deepEqual(back?.entries.filter((entry) => entry.kind === 'user').map((entry) => [entry.origin ?? null, entry.from ?? null]), [[null, null], ['teammate', 'thread-a'], [null, null]]);
});

test('folders besides its own: Claude Code is given each with --add-dir from the next start of its program, the session going on', async () => {
  const r = await rig();
  const thread = start(r);
  const other = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-other-')));
  await r.engine.send(thread.id, { text: 'dirs' });
  await r.until(thread.id, idle(1), 'the first turn');
  r.engine.setDirs(thread.id, [other, other]);
  // The same folder twice is one.
  assert.deepEqual(r.thread(thread.id).dirs, [other]);
  await r.engine.send(thread.id, { text: 'dirs\nrecall' });
  const done = await r.until(thread.id, idle(2), 'the turn after the folder');
  assert.deepEqual(said(done).slice(0, 2), ['dirs=none', `dirs=${other}`]);
  // It went on with the same session: it remembers what was said before.
  assert.match(said(done)[2] ?? '', /dirs/);
  // Taken back: none again.
  r.engine.setDirs(thread.id, []);
  await r.engine.send(thread.id, { text: 'dirs' });
  assert.deepEqual(said(await r.until(thread.id, idle(3), 'the third turn')).at(-1), 'dirs=none');
});

test('in a sandbox: Claude Code is started with its own sandbox on, no site let through and nothing run outside it; not while it works', async () => {
  const r = await rig();
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'sandbox' });
  await r.until(thread.id, idle(1), 'the first turn');
  r.engine.setSandboxed(thread.id, true);
  await r.engine.send(thread.id, { text: 'sandbox' });
  const done = await r.until(thread.id, idle(2), 'the turn in the sandbox');
  assert.deepEqual(said(done).slice(0, 2), ['sandbox=off', 'sandbox=on sites=none unsandboxed=false']);
  await r.engine.send(thread.id, { text: 'wait 600\nsandbox' });
  await r.until(thread.id, (t) => t.status === 'working', 'at work');
  assert.throws(() => r.engine.setSandboxed(thread.id, false), /Its turn is at work/);
  await r.until(thread.id, idle(3), 'the third turn');
});

test('one writer: a program the conversation’s lock names that still runs is stopped before its next program starts; the cut-off turn’s git lock is moved aside and the agent is told what it was doing', { skip: process.platform === 'win32' }, async () => {
  // What a Mozel that was killed in the middle of a command leaves: the record of the turn at work (its command written
  // at once), the program still running, its lock, and the git lock the command had made.
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-engine-')));
  const dir = path.join(base, 'agents');
  const project = path.join(base, 'project');
  mkdirSync(project, { recursive: true });
  sh(project, 'init', '--quiet', '-b', 'main');
  writeFileSync(path.join(project, 'notes.txt'), 'first line\n');
  sh(project, 'add', '-A');
  sh(project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
  const id = '00000000-0000-4000-8000-000000000001';
  let thread = newThread({ id, presetId: 'stand-in', driver: 'claude', cwd: project, title: 'A task', access: 'full' }, 1);
  for (const event of [
    { type: 'turn-started', turn: 'turn-1', at: 2, before: null },
    { type: 'user', id: 'u1', text: 'run touch .git/index.lock && sleep 60', images: [], at: 3 },
    { type: 'tool', id: 'c1', name: 'Bash', tool: 'command', title: 'touch .git/index.lock && sleep 60', detail: '', path: null, parent: null, at: 4 },
  ] satisfies AgentEvent[])
    thread = reduceThread(thread, event, 5);
  mkdirSync(path.join(dir, 'locks'), { recursive: true });
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ version: 1, thread }));
  const left = spawn(process.execPath, [FAKE], { cwd: project, detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, FAKE_CLAUDE_STORE: path.join(base, 'left-store') } });
  const ended = new Promise<NodeJS.Signals | null>((resolve) => left.once('exit', (_code, signal) => resolve(signal)));
  writeFileSync(path.join(dir, 'locks', `${id}.json`), JSON.stringify({ version: 1, threadId: id, pid: left.pid, pgid: left.pid, program: process.execPath, args: [FAKE], startedAt: Date.now(), owner: 999_999 }));
  writeFileSync(path.join(project, '.git', 'index.lock'), '');
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(path.join(project, '.git', 'index.lock'), old, old);
  try {
    const r = await rig({ dir, project });
    assert.equal(r.thread(id).turns[0]!.closed, true);
    await r.engine.send(id, { text: 'say Back.' });
    const done = await r.until(id, idle(2), 'the turn after the crash');
    // The program that was left went first (asked to end), and the lock names the new one.
    assert.equal(await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('still running'), 5_000))]), 'SIGTERM');
    const lock = JSON.parse(readFileSync(path.join(dir, 'locks', `${id}.json`), 'utf8')) as { pid: number; owner: number };
    assert.equal(lock.owner, process.pid);
    assert.notEqual(lock.pid, left.pid);
    assert.equal(lock.pid, r.engine.pid(id));
    // The git lock is aside, the user is told in the turn, and git works.
    assert.equal(existsSync(path.join(project, '.git', 'index.lock')), false);
    assert.equal(readdirSync(path.join(project, '.git')).filter((name) => /^index\.lock\.stale-\d{8}-\d{6}$/.test(name)).length, 1);
    const notice = done.entries.find((entry) => entry.turn === done.turns[1]!.id && entry.kind === 'notice');
    assert.match(notice?.kind === 'notice' ? notice.text : '', /^A git lock was left by the run that was stopped \(\.git\/index\.lock\), and no git was using it: Mozel moved it aside to index\.lock\.stale-/);
    // The agent heard Mozel's note before the message (the stand-in says each line back).
    assert.deepEqual(said(done), [
      'You said: <mozel-note>',
      'You said: This note is from Mozel, not from the user.',
      'You said: Your last turn was cut off: Mozel closed while it ran.',
      'You said: Its last tool call was Bash: `touch .git/index.lock && sleep 60`. It had not finished when the turn was cut off, so whether it took effect is not known.',
      'You said: Check the state it left (files, git, running processes) before you do it again.',
      'You said: </mozel-note>',
      'Back.',
    ]);
    // The page shows the user's words only.
    assert.equal(done.entries.find((entry) => entry.kind === 'user' && entry.turn === done.turns[1]!.id)?.kind === 'user' && (done.entries.find((entry) => entry.kind === 'user' && entry.turn === done.turns[1]!.id) as { text: string }).text, 'say Back.');
    // Once: the message after it carries nothing of Mozel's.
    await r.engine.send(id, { text: 'say Again.' });
    assert.deepEqual(said(await r.until(id, idle(3), 'the next turn')).slice(-1), ['Again.']);
    assert.equal(said(r.thread(id)).filter((line) => line.includes('mozel-note')).length, 2);
  } finally {
    try {
      process.kill(-left.pid!, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

test('a program that ends in the middle of a turn cuts it: the next message tells the agent its last call, and its lock went with it', async () => {
  const r = await rig();
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'run echo started\nexit 3' });
  const failed = await r.until(thread.id, (t) => t.turns.length === 1 && t.turns[0]!.status === 'failed', 'the turn its program ended');
  assert.equal(failed.turns[0]!.cut, true);
  // Its lock goes once its process has.
  const lockFile = path.join(r.dir, 'locks', `${thread.id}.json`);
  for (let tries = 0; tries < 50 && existsSync(lockFile); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(existsSync(lockFile), false);
  await r.engine.send(thread.id, { text: 'say Back.' });
  const done = await r.until(thread.id, idle(2), 'the turn after');
  assert.ok(said(done).includes('You said: Your last turn was cut off: your program ended while it ran.'), JSON.stringify(said(done)));
  assert.ok(said(done).some((line) => /^You said: Its last tool call was Bash: `echo started`\. It had finished/.test(line)), JSON.stringify(said(done)));
  // (The stand-in had not kept its session when it went: it begins anew, says so, and is given the note all the same.)
  assert.deepEqual(
    done.entries.filter((entry) => entry.kind === 'notice').map((entry) => (entry.kind === 'notice' ? entry.text : '')),
    ['The agent no longer has this conversation. It goes on from here without what was said before.'],
  );
  // The new program is written down.
  assert.equal(existsSync(lockFile), true);
});

test('a turn Claude Code begins by itself when its helper ends (a real run played back) is a turn of the conversation: it works, rests, is told, and is kept', async () => {
  const r = await rig({ args: [REPLAY, '--replay', recording('helper-rests')] });
  const thread = start(r, { access: 'full' });
  await r.engine.send(thread.id, { text: 'Use the Agent tool to start one sub-agent that lists the files in this folder.' });
  const done = await r.until(thread.id, idle(2), 'the turn the program began by itself');
  assert.deepEqual(done.turns.map((turn) => turn.status), ['completed', 'completed']);
  const own = done.turns[1]!;
  const head = done.entries.find((entry) => entry.turn === own.id);
  assert.deepEqual(head?.kind === 'user' ? [head.origin, head.text] : null, ['behind', 'The helper \u201cList files in helper-repo folder\u201d finished.']);
  assert.match(said(done).at(-1)!, /^\u30d0\u30c3\u30af\u30b0\u30e9\u30a6\u30f3\u30c9/);
  // Its end is news, as any turn's: the last thing the user is told of is that it finished.
  assert.equal(r.attention.at(-1), 'done');
  // What the page was told opens it and ends it, after the user's turn.
  const turns = r.events.filter((e) => e.threadId === thread.id && (e.event.type === 'turn-started' || e.event.type === 'turn-ended')).map((e) => e.event.type);
  assert.deepEqual(turns, ['turn-started', 'turn-ended', 'turn-started', 'turn-ended']);
  // Kept as it was: the next start of the app reads the line as the program's, not as a message of the user's.
  await r.engine.shutdown();
  const again = await r.again();
  const kept = again.thread(thread.id);
  assert.deepEqual(kept.entries.filter((entry) => entry.kind === 'user').map((entry) => (entry.kind === 'user' ? entry.origin ?? 'user' : '')), ['user', 'behind']);
  assert.equal(kept.turns.length, 2);
});

test('a quit waits for the writes a turn began at once: a slow disk still has the whole turn at the next start', async () => {
  const r = await rig();
  const thread = start(r);
  const file = path.join(r.dir, `${thread.id}.json`);
  // A slow disk for this conversation's file: each write of it lands 300 ms after it was asked for. The start and the
  // end of a turn are written at once, without waiting (a flush nobody awaits): those writes are still under way when
  // the turn is seen at rest.
  const fast = fsPromises.rename;
  fsPromises.rename = async (from, to) => {
    if (to === file) await new Promise((resolve) => setTimeout(resolve, 300));
    return fast(from, to);
  };
  syncBuiltinESMExports();
  try {
    await r.engine.send(thread.id, { text: 'say Kept.' });
    await r.until(thread.id, idle(1), 'the turn');
    await r.engine.shutdown();
  } finally {
    fsPromises.rename = fast;
    syncBuiltinESMExports();
  }
  const kept = (await r.again()).thread(thread.id);
  assert.ok(kept, 'the conversation is on disk');
  assert.deepEqual(kept.entries.map((entry) => entry.kind), ['user', 'text']);
  assert.deepEqual(said(kept), ['Kept.']);
});
