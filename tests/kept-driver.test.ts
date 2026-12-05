// The engine against runs in Mozel's keeper (main/agent/kept-driver.ts, main/agent/keeper-client.ts, src/keeper/;
// docs/decisions/0012-agent-keeper.md): a real keeper process (src/keeper/main.ts run by this Node), a real socket, the
// stand-in for Claude Code (e2e/fixtures/fake-claude.mjs). Mozel "crashes" by dropping its connection without a word,
// and a second engine over the same profile takes the run up again.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { AgentCatalog, AgentEvent, AgentThread, UsageReport } from '../src/shared/agent.ts';
import { claudeDriver } from '../src/main/agent/claude-driver.ts';
import type { DriverSession } from '../src/main/agent/driver.ts';
import { AgentEngine } from '../src/main/agent/engine.ts';
import { KeeperClient, type RunListener } from '../src/main/agent/keeper-client.ts';
import { keptDriver } from '../src/main/agent/kept-driver.ts';
import { encodeFrame, FrameReader, fromKeeper, KEEPER_PROTOCOL, newNonce } from '../src/shared/keeper-wire.ts';

const FAKE = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-claude.mjs');
const KEEPER = path.resolve(import.meta.dirname, '..', 'src', 'keeper', 'main.ts');
const keepers: string[] = [];

after(async () => {
  // No keeper is left running: each is asked to stop, and made to if it does not.
  for (const dir of keepers) {
    const pid = keeperPid(dir);
    if (pid === null) continue;
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      continue;
    }
    for (let i = 0; i < 60 && alive(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const keeperPid = (dir: string): number | null => {
  try {
    return (JSON.parse(readFileSync(path.join(dir, 'keeper.json'), 'utf8')) as { pid: number }).pid;
  } catch {
    return null;
  }
};

interface Profile {
  base: string;
  project: string;
  agents: string;
  keeper: string;
}

function profile(): Profile {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-kept-')));
  const project = path.join(base, 'project');
  mkdirSync(project, { recursive: true });
  writeFileSync(path.join(project, 'notes.txt'), 'first line\n');
  const keeper = path.join(base, 'keeper');
  keepers.push(keeper);
  return { base, project, agents: path.join(base, 'agents'), keeper };
}

/** A Mozel: a keeper client and an engine over the profile, its Claude conversations run in the keeper. */
async function mozel(p: Profile): Promise<{ engine: AgentEngine; client: KeeperClient; events: Array<{ threadId: string; event: AgentEvent }>; attention: string[]; usages: UsageReport[]; until: (id: string, what: (t: AgentThread) => boolean, why: string) => Promise<AgentThread> }> {
  const client = new KeeperClient({
    dir: p.keeper,
    agentsDir: p.agents,
    version: 'test',
    program: () => ({ file: process.execPath, args: [KEEPER], env: {} }),
    // A stand-in for the Keychain: the key is sealed as it is (the real one is safeStorage).
    seal: { available: () => true, encrypt: (text) => Buffer.from(`sealed:${text}`), decrypt: (data) => data.toString().replace(/^sealed:/, '') },
    notifier: () => null,
  });
  const events: Array<{ threadId: string; event: AgentEvent }> = [];
  const attention: string[] = [];
  const usages: UsageReport[] = [];
  const engine = new AgentEngine({
    dir: p.agents,
    presets: () => [{ id: 'stand-in', name: 'Stand-in', command: process.execPath, args: [FAKE], driver: 'claude' }],
    drivers: { claude: keptDriver(client, claudeDriver) },
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_CLAUDE_STORE: path.join(p.base, 'store'), FAKE_CLAUDE_STEP_MS: '4' }),
    find: (command) => Promise.resolve(existsSync(command) ? command : null),
    event: (threadId, _seq, event) => events.push({ threadId, event }),
    changed: () => undefined,
    attention: (_thread, why) => attention.push(why),
    usage: (_driver, report) => usages.push(report),
  });
  await engine.load();
  const until = async (id: string, what: (t: AgentThread) => boolean, why: string): Promise<AgentThread> => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const thread = engine.thread(id);
      if (thread && what(thread)) return thread;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const thread = engine.thread(id);
    assert.fail(`${why}: still ${thread?.status}; turns ${JSON.stringify(thread?.turns.map((t) => [t.status, t.error]))}`);
  };
  return { engine, client, events, attention, usages, until };
}

const journalHas = (p: Profile, what: RegExp): boolean => {
  try {
    const runs = path.join(p.keeper, 'runs');
    return readdirSync(runs).some((run) => what.test(readFileSync(path.join(runs, run, 'events.jsonl'), 'utf8')));
  } catch {
    return false;
  }
};
const waitFor = async (what: () => boolean, why: string, ms = 30_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (what()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(why);
};
/** The words a text entry was streamed in, put back together from what the engine told the page. */
const streamed = (events: Array<{ threadId: string; event: AgentEvent }>, id: string): string =>
  events
    .filter((one) => one.event.type === 'text' && one.event.id === id && one.event.append)
    .map((one) => (one.event as Extract<AgentEvent, { type: 'text' }>).text)
    .join('');

test('Mozel crashes mid-turn: the turn goes on in the keeper, and the next Mozel replays what came, each event once and in order', async () => {
  const p = profile();
  const first = await mozel(p);
  const thread = first.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Kept' });
  // (The wait keeps the turn at work after the count, so that something comes while Mozel is closed whatever the load.)
  await first.engine.send(thread.id, { text: 'say before\ncount 250\nwait 1500\nsay after' });
  // In the middle of the count.
  await first.until(thread.id, (t) => t.entries.some((e) => e.kind === 'text' && /\n40\n/.test(e.text)), 'the count under way');
  // The socket is 0600 in a 0700 folder.
  const socket = first.client.socket();
  assert.equal(statSync(socket).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(socket)).mode & 0o777, 0o700);
  // The crash: the connection goes without a word, nothing more is written by this Mozel.
  first.client.close();
  await first.engine.flush();
  const onDisk = JSON.parse(readFileSync(path.join(p.agents, `${thread.id}.json`), 'utf8')) as { kept?: { run: string; n: number }; thread: AgentThread };
  assert.ok(onDisk.kept && onDisk.kept.n > 0, 'the file says where it stands in its run');
  assert.equal(onDisk.thread.turns.at(-1)?.status, 'running');
  // The turn finishes while no Mozel is there.
  await waitFor(() => journalHas(p, /"turn-ended"/), 'the turn ended in the keeper');

  const second = await mozel(p);
  const done = await second.until(thread.id, (t) => t.turns.at(-1)?.status === 'completed' && t.status === 'idle', 'the turn ended in the second Mozel');
  const count = Array.from({ length: 250 }, (_, i) => `${i + 1}\n`).join('');
  const texts = done.entries.filter((e) => e.kind === 'text').map((e) => (e.kind === 'text' ? e.text : ''));
  assert.equal(texts.length, 3, JSON.stringify(texts.map((one) => one.slice(0, 30))));
  assert.equal(texts[0]?.trim(), 'before');
  assert.equal(texts[1], count);
  assert.equal(texts[2]?.trim(), 'after');
  // What was streamed, before the crash in one Mozel and after it in the other: every word once, in order.
  const countEntry = done.entries.find((e) => e.kind === 'text' && e.text === count)!.id;
  assert.equal(streamed(first.events, countEntry) + streamed(second.events, countEntry), count);
  // Nothing was said again for what came while Mozel was closed (the keeper says it); one line says Mozel was closed.
  assert.deepEqual(second.attention, []);
  assert.equal(done.entries.filter((e) => e.kind === 'notice' && /^Mozel was closed from \d\d:\d\d to \d\d:\d\d: the agent went on\.$/.test(e.text)).length, 1);
  // The same program goes on with the next message: it remembers the first.
  await second.engine.send(thread.id, { text: 'recall' });
  const more = await second.until(thread.id, (t) => t.turns.length === 2 && t.turns[1]!.status === 'completed' && t.status === 'idle', 'the next turn');
  assert.match(more.entries.filter((e) => e.kind === 'text').at(-1)?.kind === 'text' ? (more.entries.filter((e) => e.kind === 'text').at(-1) as { text: string }).text : '', /^I remember: say before/);
  assert.equal(second.attention.at(-1), 'done', 'a turn that ends with Mozel open is said as before');
  await second.engine.shutdown({ stopKept: true });
});

test('a request that waited while Mozel was closed is there again, is answered, and the turn ends with the file written', async () => {
  const p = profile();
  const first = await mozel(p);
  const thread = first.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Asks' });
  await first.engine.send(thread.id, { text: 'wait 600\nwrite made.txt by the agent\nsay Done.' });
  await first.until(thread.id, (t) => t.status === 'working', 'the turn at work');
  await waitFor(() => first.engine.pid(thread.id) !== null, 'the program started in the keeper');
  first.client.close();
  await first.engine.flush();
  await waitFor(() => journalHas(p, /"request"/), 'the request in the journal');

  const second = await mozel(p);
  const waiting = await second.until(thread.id, (t) => t.requests.length === 1, 'the request shown again');
  assert.equal(waiting.status, 'waiting');
  assert.deepEqual(second.attention, [], 'the keeper told the user of it already');
  second.engine.answer(thread.id, { requestId: waiting.requests[0]!.id, choice: 'allow' });
  await second.until(thread.id, (t) => t.turns.at(-1)?.status === 'completed', 'the turn ended');
  assert.equal(readFileSync(path.join(p.project, 'made.txt'), 'utf8').trim(), 'by the agent');
  await second.engine.shutdown({ stopKept: true });
});

test('the keeper killed mid-turn: the turn is cut, a new keeper is started, and Go On goes on in the same session', async () => {
  const p = profile();
  const one = await mozel(p);
  const thread = one.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Cut' });
  await one.engine.send(thread.id, { text: 'say ready' });
  await one.until(thread.id, (t) => t.turns.at(-1)?.status === 'completed', 'the first turn');
  await one.engine.send(thread.id, { text: 'wait 20000' });
  await one.until(thread.id, (t) => t.status === 'working', 'the second turn at work');
  const old = keeperPid(p.keeper)!;
  process.kill(old, 'SIGKILL');
  const cut = await one.until(thread.id, (t) => t.turns.at(-1)?.status === 'failed', 'the turn cut');
  assert.match(cut.turns.at(-1)!.error ?? '', /keeper stopped/);
  assert.equal(cut.turns.at(-1)!.cut, true);
  // A new keeper holds the next turn, in the same session (the stand-in remembers).
  await one.engine.send(thread.id, { text: 'recall' });
  const after = await one.until(thread.id, (t) => t.turns.length === 3 && t.turns[2]!.status === 'completed', 'the turn after');
  assert.notEqual(keeperPid(p.keeper), old);
  const last = after.entries.filter((e) => e.kind === 'text').at(-1);
  assert.match(last?.kind === 'text' ? last.text : '', /I remember: say ready/);
  await one.engine.shutdown({ stopKept: true });
});

test('the socket refuses a connection without the key, one with a wrong proof, and one that says nothing; a second Mozel is told busy', async () => {
  const p = profile();
  const m = await mozel(p);
  const thread = m.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Socket' });
  await m.engine.send(thread.id, { text: 'say ready' });
  await m.until(thread.id, (t) => t.turns.at(-1)?.status === 'completed', 'a turn, so a keeper runs');
  const socket = m.client.socket();
  /** Connects, sends these frames, and says what came back before the connection closed. */
  const talk = (frames: Buffer[], waitMs = 3_000): Promise<{ closed: boolean; got: string[] }> =>
    new Promise((resolve) => {
      const reader = new FrameReader();
      const got: string[] = [];
      const conn = net.connect(socket);
      const timer = setTimeout(() => {
        conn.destroy();
        resolve({ closed: false, got });
      }, waitMs);
      conn.on('connect', () => {
        for (const frame of frames) conn.write(frame);
      });
      conn.on('data', (chunk: Buffer) => {
        for (const frame of reader.push(chunk)) got.push(fromKeeper(frame)?.t ?? 'bad');
      });
      conn.on('error', () => undefined);
      conn.on('close', () => {
        clearTimeout(timer);
        resolve({ closed: true, got });
      });
    });
  // Saying nothing: closed after 2 s.
  const started = Date.now();
  const silent = await talk([], 5_000);
  assert.equal(silent.closed, true);
  assert.ok(Date.now() - started >= 1_900, `closed after ${Date.now() - started} ms`);
  // A call before the handshake: closed, told nothing.
  assert.deepEqual(await talk([encodeFrame({ t: 'runs.list', req: 1 })]), { closed: true, got: [] });
  // Hello, then a proof made with another key: told the keeper's hello (a nonce), then closed; no run is named.
  const wrong = await talk([encodeFrame({ t: 'hello', protocols: [KEEPER_PROTOCOL], version: 'x', nonce: newNonce() }), encodeFrame({ t: 'auth', mac: 'ab'.repeat(32) }), encodeFrame({ t: 'runs.list', req: 1 })]);
  assert.deepEqual(wrong, { closed: true, got: ['hello'] });
  // Three failures within a minute: for 10 s it takes nothing, not even a hello.
  assert.deepEqual(await talk([encodeFrame({ t: 'hello', protocols: [KEEPER_PROTOCOL], version: 'x', nonce: newNonce() })]), { closed: true, got: [] });
  await new Promise((resolve) => setTimeout(resolve, 10_500));
  // A frame too large: closed at its header.
  const head = Buffer.alloc(4);
  head.writeUInt32BE(4 * 1024 * 1024 + 1);
  assert.deepEqual(await talk([head]), { closed: true, got: [] });
  // A second Mozel with the key: told busy.
  const other = new KeeperClient({ dir: p.keeper, agentsDir: p.agents, version: 'test', program: () => null, seal: { available: () => true, encrypt: (text) => Buffer.from(`sealed:${text}`), decrypt: (data) => data.toString().replace(/^sealed:/, '') }, notifier: () => null });
  await assert.rejects(other.runs(), (error: unknown) => (error as { code?: string }).code === 'busy');
  // The first one goes on as before.
  assert.equal((await m.client.runs()).runs.length, 1);
  // The keeper's log holds no words of the conversation and nothing of its environment.
  const logged = readFileSync(path.join(p.keeper, 'keeper.log'), 'utf8');
  assert.ok(!logged.includes('ready') && !logged.includes(p.base) && !logged.includes('FAKE_CLAUDE'), logged);
  await m.engine.shutdown({ stopKept: true });
});

// ----- the plan's usage for a run in the keeper --------------------------------------------------

/** A keeper client for a session alone: every call answered from `replies` (or `{}`) and remembered. */
function fakeKeeper(protocol: number, replies: Record<string, unknown> = {}): { client: KeeperClient; calls: Array<Record<string, unknown>>; asks: () => number; listener: () => RunListener } {
  const calls: Array<Record<string, unknown>> = [];
  let listener: RunListener | null = null;
  const client = {
    began: Date.now(),
    keeperProtocol: protocol,
    listen: (_run: string, one: RunListener) => void (listener = one),
    forget: () => undefined,
    call: (message: Record<string, unknown>) => {
      calls.push(message);
      return Promise.resolve(replies[message['t'] as string] ?? {});
    },
    runs: () => Promise.resolve({ runs: [], mozelLeft: null }),
    restoreDoor: () => undefined,
  } as unknown as KeeperClient;
  return { client, calls, asks: () => calls.filter((call) => call['t'] === 'run.askUsage').length, listener: () => listener! };
}
const keptStart = (client: KeeperClient): DriverSession =>
  keptDriver(client, claudeDriver).start({
    program: process.execPath,
    args: [FAKE],
    cwd: os.tmpdir(),
    env: {},
    launch: { model: null, effort: null, access: 'full', plan: false, resume: null, rewind: null, suggest: false, mode: null, door: null },
    emit: () => undefined,
    catalog: () => undefined,
    exited: () => undefined,
    now: Date.now,
    thread: { id: 'thread-1', title: 'Usage', agent: 'Stand-in' },
  });
const CATALOG: AgentCatalog = { models: [], commands: [], modes: [], version: '2.1.319' };
const turnEnded = (): AgentEvent => ({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: Date.now() });
/** What the program said of its five-hour window: it begins anew at `resetsAt`. */
const usageSaid = (resetsAt: number): AgentEvent => ({ type: 'usage', usage: { whole: true, windows: [{ key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 12, resetsAt, state: 'ok' }] } });

test('a run in the keeper is asked for the plan’s usage by Mozel, by the Claude driver’s rules: at the handshake, not again after a turn within minutes, on a press, when a window resets; never once it ended', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  const k = fakeKeeper(KEEPER_PROTOCOL);
  const session = keptStart(k.client);
  // The keeper sends the run's catalog when the program's handshake is answered.
  k.listener().catalog(CATALOG);
  assert.equal(k.asks(), 1, 'asked once the handshake is answered');
  assert.deepEqual(k.calls.find((call) => call['t'] === 'run.askUsage'), { t: 'run.askUsage', run: session.kept!.run }, 'the ask names its run and nothing else');
  // A turn's end a moment later: not again (at most every 3 minutes).
  k.listener().event(1, Date.now(), turnEnded());
  assert.equal(k.asks(), 1);
  // The detail opened by the pointer: not within 20 s; pressed after 2 s: asked, once.
  assert.equal(session.askUsage?.(false) ?? false, false);
  t.mock.timers.tick(2_100);
  assert.equal(session.askUsage?.(true) ?? false, true, 'asked on a press');
  assert.equal(session.askUsage?.(true) ?? false, false);
  assert.equal(k.asks(), 2);
  // A window the program named begins anew in a minute: asked 5 s after that.
  k.listener().event(2, Date.now(), usageSaid(Date.now() + 60_000));
  t.mock.timers.tick(64_000);
  assert.equal(k.asks(), 2);
  t.mock.timers.tick(1_100);
  assert.equal(k.asks(), 3, 'asked when the window began anew');
  // A turn that ends more than 3 minutes after the last ask: asked.
  t.mock.timers.tick(3 * 60_000);
  k.listener().event(3, Date.now(), turnEnded());
  assert.equal(k.asks(), 4, 'asked after a turn, minutes later');
  // The program ends: what waited for a window's reset goes with it, and nothing is asked any more.
  k.listener().event(4, Date.now(), usageSaid(Date.now() + 60_000));
  k.listener().exited(5, null);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(session.askUsage?.(true) ?? false, false);
  assert.equal(k.asks(), 4);
});

test('a run in the keeper whose program refused get_usage is not asked again; a keeper of protocol 1 is never sent the ask; a stop, or Mozel letting go of the keeper, ends what waited for a reset', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  // Refused ("Unknown request"): the keeper says so when it is next asked, and from then on nothing is sent.
  const refused = fakeKeeper(KEEPER_PROTOCOL, { 'run.askUsage': { ok: false } });
  const one = keptStart(refused.client);
  refused.listener().catalog(CATALOG);
  assert.equal(refused.asks(), 1, 'asked once the handshake is answered');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2_100);
  assert.equal(one.askUsage?.(true) ?? false, false, 'not asked again after a refusal');
  t.mock.timers.tick(3 * 60_000);
  refused.listener().event(1, Date.now(), turnEnded());
  assert.equal(refused.asks(), 1);
  // A keeper of protocol 1 does not know the message (an unknown type closes its connection): it is never sent there.
  const old = fakeKeeper(1);
  const two = keptStart(old.client);
  old.listener().catalog(CATALOG);
  t.mock.timers.tick(2_100);
  assert.equal(two.askUsage?.(true) ?? false, false);
  assert.equal(old.asks(), 0);
  // Stopped: the reset it waited for asks nothing.
  const stopped = fakeKeeper(KEEPER_PROTOCOL);
  const three = keptStart(stopped.client);
  stopped.listener().catalog(CATALOG);
  stopped.listener().event(1, Date.now(), usageSaid(Date.now() + 10_000));
  three.stop();
  t.mock.timers.tick(60_000);
  assert.equal(stopped.asks(), 1);
  // Mozel lets go of the keeper (it quits; the run goes on there): the same.
  const left = fakeKeeper(KEEPER_PROTOCOL);
  const four = keptStart(left.client);
  left.listener().catalog(CATALOG);
  left.listener().event(1, Date.now(), usageSaid(Date.now() + 10_000));
  left.listener().detached();
  t.mock.timers.tick(60_000);
  assert.equal(four.askUsage?.(true) ?? false, false);
  assert.equal(left.asks(), 1);
});

/** Claude Code's answer to get_usage in 2.1.319's shape (docs/PROTOCOLS.md): five hours and the week, their resets far off. */
const usageAnswer = (five: number, week: number): unknown => ({
  session: { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 1, total_lines_added: 0, total_lines_removed: 0, model_usage: {} },
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: five, resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString() },
    seven_day: { utilization: week, resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: null,
    model_scoped: [],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null },
  },
  behaviors: null,
});

test('with a real keeper: the plan’s usage reaches the engine; nothing is asked while Mozel is closed, not even when a window resets; the run taken up again is asked at once, and on a press', async () => {
  const p = profile();
  const store = path.join(p.base, 'store');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'usage.json'), JSON.stringify(usageAnswer(12, 34)));
  const asks = (): string[] => (existsSync(path.join(store, 'usage-asks.log')) ? readFileSync(path.join(store, 'usage-asks.log'), 'utf8').split('\n').filter(Boolean) : []);
  const first = await mozel(p);
  const thread = first.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Usage' });
  await first.engine.send(thread.id, { text: 'say Hello.' });
  await first.until(thread.id, (t) => t.status === 'idle' && t.turns.length === 1, 'the first turn');
  await waitFor(() => first.usages.length >= 1, 'the handshake’s report');
  assert.deepEqual(first.usages[0]!.windows.map((w) => [w.key, w.used]), [['five_hour', 12], ['seven_day', 34]]);
  assert.deepEqual(asks(), ['skip']);
  // The program says the five-hour limit is reached until 4 s from now (a `rate_limit_event`); then Mozel closes.
  await first.engine.send(thread.id, { text: 'limit 4' });
  await first.until(thread.id, (t) => t.turns.length === 2 && t.turns[1]!.status === 'failed', 'the turn the limit ended');
  const resets = first.usages.at(-1)!.windows.find((w) => w.key === 'five_hour')?.resetsAt ?? 0;
  assert.ok(resets > Date.now(), 'the window was still to begin anew when Mozel closed');
  first.client.close();
  await first.engine.flush();
  // Its time comes, and 5 s more: the keeper asked nothing by itself.
  await new Promise((resolve) => setTimeout(resolve, resets - Date.now() + 5_000 + 2_000));
  assert.deepEqual(asks(), ['skip'], 'nothing is asked while Mozel is closed');

  // Mozel opened again: the run it takes up is asked at once.
  writeFileSync(path.join(store, 'usage.json'), JSON.stringify(usageAnswer(2, 35)));
  const second = await mozel(p);
  await waitFor(() => asks().length >= 2, 'the run taken up again is asked');
  assert.deepEqual(asks(), ['skip', 'skip']);
  await waitFor(() => second.usages.some((u) => u.whole && u.windows.some((w) => w.key === 'five_hour' && w.used === 2)), 'the adopted run’s report');
  // Pressed 2 s later: asked through the keeper, once.
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(second.engine.askUsage(thread.id, true), true);
  assert.equal(second.engine.askUsage(thread.id, true), false);
  await waitFor(() => asks().length === 3, 'the ask on a press');
  await second.engine.shutdown({ stopKept: true });
});

test('with a real keeper: a Claude Code that does not know get_usage is asked once; the keeper says so at the next ask, and nothing is asked again', async () => {
  const p = profile();
  const store = path.join(p.base, 'store');
  const asks = (): string[] => (existsSync(path.join(store, 'usage-asks.log')) ? readFileSync(path.join(store, 'usage-asks.log'), 'utf8').split('\n').filter(Boolean) : []);
  const m = await mozel(p);
  const thread = m.engine.create({ presetId: 'stand-in', cwd: p.project, title: 'Refused' });
  await m.engine.send(thread.id, { text: 'say Hello.' });
  const done = await m.until(thread.id, (t) => t.status === 'idle' && t.turns.length === 1, 'the first turn');
  await waitFor(() => asks().length === 1, 'the handshake’s ask');
  // Pressed: the ask goes to the keeper, whose program refused the first; it says so, and the program is not asked.
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(m.engine.askUsage(thread.id, true), true, 'the keeper is asked');
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(m.engine.askUsage(thread.id, true), false, 'not asked again after the keeper said no');
  assert.deepEqual(asks(), ['skip']);
  assert.deepEqual(m.usages, []);
  assert.deepEqual(done.entries.map((entry) => entry.kind), ['user', 'text'], 'nothing said in the conversation');
  await m.engine.shutdown({ stopKept: true });
});
