// The dashboard's usage as the hosts say it (shared/host-usage.ts): T3 Code's usage summary as token records, its
// providers' usage limits as the plans' meters, the runs its shell names as turns, the hosts' lines as the agents at
// work and waiting; and the link against the stand-in (e2e/fixtures/t3-fake.mjs), which sends what the real server
// sends (contracts' UsageSummary, ServerConfigStreamEvent `providerStatuses`).
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { countAgents, noteRun, planOfT3, RUN_KEEP_MS, runRecords, runsOf, usageAsk, usageRecordsOfT3, type RunEntry } from '../src/shared/host-usage.ts';
import { lineOf } from '../src/shared/t3-shell.ts';
import { planRecords, usageBy, usageByDay } from '../src/shared/widget-reads.ts';
import { widgetReader, type SourceDeps } from '../src/main/widget-sources.ts';
import { BUILT_IN } from '../src/shared/widgets.ts';
import { CATALOG } from '../src/shared/dash-gallery.ts';
import { T3Link } from '../src/main/t3/link.ts';
import { CredentialStore } from '../src/main/t3/auth.ts';
import { startFakeT3 } from '../e2e/fixtures/t3-fake.mjs';
import { streamOf } from './t3-fixtures.ts';

// Noon of a fixed local day: today's hours are all before it or after it, whatever the zone.
const NOW = new Date(2026, 10, 28, 15, 0).getTime();
const hourAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const totals = (uncached: number, cached: number, written: number, output: number) => ({ uncachedInputTokens: uncached, cachedInputTokens: cached, cacheCreationTokens: written, outputTokens: output, reasoningTokens: 0 });

// A summary as T3 answers `server.getUsageSummary` with `resolution: hour` (contracts' UsageSummary, USAGE_CONTRACT_VERSION 6).
const SUMMARY = {
  contractVersion: 6,
  readAt: new Date(NOW).toISOString(),
  timeZone: 'Asia/Tokyo',
  sinceDay: '2026-11-15',
  untilDay: '2026-11-28',
  buckets: [
    { day: '2026-11-28', hourStart: hourAgo(1), provider: 'claude', model: 'claude-opus-5-5', totals: totals(1_000, 50_000, 2_000, 3_000), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 4, unpricedRecords: 4, sessions: 1 },
    { day: '2026-11-28', hourStart: hourAgo(2), provider: 'codex', model: 'gpt-5.5-codex', totals: totals(500, 0, 0, 500), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 1, unpricedRecords: 1, sessions: 1 },
    { day: '2026-11-27', hourStart: hourAgo(26), provider: 'claude', model: 'claude-opus-5-5', totals: totals(100, 0, 0, 100), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 1, unpricedRecords: 1, sessions: 1 },
    // A day bucket with no hour (an older server, or `resolution: day`): at the noon of its day.
    { day: '2026-11-25', provider: 'claude', model: 'claude-sonnet-5', totals: totals(10, 0, 0, 10), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 1, unpricedRecords: 1, sessions: 1 },
    { day: '2026-11-25', provider: 'claude', model: 'claude-sonnet-5', totals: totals(0, 0, 0, 0), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 1, unpricedRecords: 1, sessions: 1 },
  ],
  sources: [],
  pricing: { status: 'unavailable', source: 'none', fetchedAt: null, knownModels: 0 },
  scanDurationMs: 3,
};

test('T3’s usage summary as records: T3’s own total per bucket (input, cache reads and writes, output), at its hour', () => {
  const records = usageRecordsOfT3(SUMMARY);
  assert.deepEqual(records.map((one) => [one.tokens, one.model, one.project]), [[56_000, 'claude-opus-5-5', ''], [1_000, 'gpt-5.5-codex', ''], [200, 'claude-opus-5-5', ''], [20, 'claude-sonnet-5', '']]);
  assert.equal(records[0]!.at, NOW - 3_600_000);
  assert.equal(records[3]!.at, new Date(2026, 10, 25, 12).getTime());
  const days = usageByDay(records, 'tokens', 7, NOW);
  assert.deepEqual(days.map((row) => row['y']), [0, 0, 0, 20, 0, 200, 57_000]);
  assert.equal(days.at(-1)!['x'], 'Today');
  assert.deepEqual(usageBy(records, 'tokens', 'model', NOW - 7 * 86_400_000).map((row) => [row['label'], row['value']]), [['claude-opus-5-5', 56_200], ['gpt-5.5-codex', 1_000], ['claude-sonnet-5', 20]]);
  assert.deepEqual(usageRecordsOfT3({}), []);
  assert.deepEqual(usageRecordsOfT3({ buckets: [{ day: 'x', totals: totals(1, 0, 0, 0) }] }), []);
});

test('what Mozel asks T3’s summary for: the days up to today, by hour, in the machine’s zone', () => {
  assert.deepEqual(usageAsk(7, NOW, 'Asia/Tokyo'), { sinceDay: '2026-11-22', untilDay: '2026-11-28', timeZone: 'Asia/Tokyo', resolution: 'hour' });
  assert.deepEqual(usageAsk(1, NOW, 'UTC').sinceDay, '2026-11-28');
});

// Providers as T3 lists them (contracts' ServerProvider, cut to what is read), their windows as T3's probes write them
// (apps/server/src/provider/claudeUsageLimits.ts: `five_hour` Session, `seven_day` Weekly, `seven_day_<model>` scoped;
// codexUsageLimits.ts: by length).
const resets = (hours: number): string => new Date(NOW + hours * 3_600_000).toISOString();
const PROVIDERS = [
  { instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Claude', enabled: true, usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [
    { id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 41, resetsAt: resets(50), windowDurationMins: 10_080 },
    { id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 12.5, resetsAt: resets(2), windowDurationMins: 300 },
    { id: 'seven_day_opus', kind: 'weekly', label: 'Weekly · Opus', usedPercent: 20, resetsAt: resets(50), windowDurationMins: 10_080 },
    { id: 'seven_day_fable', kind: 'weekly', label: 'Weekly · Fable', usedPercent: 91, resetsAt: resets(50), windowDurationMins: 10_080 },
    { id: 'old', kind: 'session', label: 'Session', usedPercent: 99, resetsAt: resets(-1) },
  ] } },
  { instanceId: 'codex', driver: 'codex', displayName: 'Codex', enabled: true, usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [{ id: 'primary', kind: 'session', label: 'Session', usedPercent: 100, resetsAt: resets(1), windowDurationMins: 300 }] } },
  { instanceId: 'grok', driver: 'grok', displayName: 'Grok', enabled: true, usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [], unavailable: { reason: 'unsupported' } } },
  { instanceId: 'cursor', driver: 'cursor', displayName: 'Cursor', enabled: false, usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [{ id: 'x', kind: 'monthly', label: 'Monthly', usedPercent: 5 }] } },
  { instanceId: 'opencode', driver: 'opencode', displayName: 'OpenCode', enabled: true },
];

test('T3’s providers’ usage limits as the Plan usage meter: shorter first, a model’s week only when it binds; a provider T3 reports nothing for says so', () => {
  const usage = planOfT3(PROVIDERS, NOW);
  assert.deepEqual(usage.map((one) => [one.source?.id, one.driver, one.unavailable, one.provider, one.says ?? null]), [
    ['claudeAgent', 'claude', false, 'claude', null],
    ['codex', 'codex', false, 'codex', null],
    ['grok', 'acp', true, 'grok', 'Not reported by T3 Code'],
    ['opencode', 'acp', false, 'opencode', 'Not reported by T3 Code'],
  ]);
  const rows = planRecords(usage, 'all', NOW);
  assert.deepEqual(rows.map((row) => [row['key'], row['group'], row['label'], row['value'], row['state'] ?? row['note']]), [
    ['claudeAgent:five_hour', 'Claude', '5h', 12.5, 'ok'],
    ['claudeAgent:seven_day', 'Claude', 'Week', 41, 'ok'],
    ['claudeAgent:seven_day_fable', 'Claude', 'Fable', 91, 'warning'],
    ['codex:primary', 'Codex', '5h', 100, 'reached'],
    ['grok:none', 'Grok', 'Plan', 0, 'Not reported by T3 Code'],
    ['opencode:none', 'OpenCode', 'Plan', 0, 'Not reported by T3 Code'],
  ]);
  assert.match(String(rows[0]!['note']), /^Resets /);
  assert.deepEqual(planRecords(usage, 'codex', NOW).map((row) => row['key']), ['codex:primary']);
  // One provider of every kind can be asked for by its id, not only Claude Code and Codex.
  assert.deepEqual(planRecords(usage, 'opencode', NOW).map((row) => [row['key'], row['quiet']]), [['opencode:none', true]]);
  assert.deepEqual(planRecords(usage, 'claude-code', NOW).length, 3);
  // A provider T3 lists but has not installed is not one of the user's.
  assert.deepEqual(planOfT3([{ instanceId: 'kiro', driver: 'kiro', enabled: true, installed: false }], NOW), []);
  assert.deepEqual(planOfT3([], NOW), []);
});

test('runs a host’s lines name: each once, as they began, kept 31 days; read back from disk with what is not a run dropped', () => {
  const line = (id: string, at: number) => ({ threadId: 't3-a', projectId: 'p1', model: 'claude-opus-5-5', latestRun: { id, at } });
  let runs: RunEntry[] = [];
  runs = noteRun(runs, line('run:a:1', NOW - 3_600_000), NOW)!;
  assert.equal(noteRun(runs, line('run:a:1', NOW - 3_600_000), NOW), null);
  runs = noteRun(runs, line('run:a:2', NOW - 60_000), NOW)!;
  assert.equal(noteRun(runs, line('run:old', NOW - RUN_KEEP_MS - 1), NOW), null);
  assert.equal(noteRun(runs, { threadId: 't3-b', projectId: 'p1', model: null, latestRun: null }, NOW), null);
  assert.deepEqual(runs.map((one) => one.id), ['run:a:1', 'run:a:2']);
  // A run kept on disk that has grown old goes at the next run noted.
  const later = noteRun(runs, line('run:a:3', NOW + RUN_KEEP_MS - 30 * 60_000), NOW + RUN_KEEP_MS - 30 * 60_000)!;
  assert.deepEqual(later.map((one) => one.id), ['run:a:2', 'run:a:3']);
  assert.deepEqual(runsOf({ version: 1, runs: [...runs, { id: 3 }, { id: 'x', at: NOW - RUN_KEEP_MS - 1, threadId: 't' }] }, NOW).map((one) => one.id), ['run:a:1', 'run:a:2']);
  const records = runRecords(runs, (projectId) => (projectId === 'p1' ? 'atlas' : ''));
  assert.deepEqual(usageBy(records, 'turns', 'project', NOW - 7 * 86_400_000), [{ key: 'atlas', label: 'atlas', value: 2 }]);
});

test('a line of the real T3’s shell names its latest run and when it began (the recording frames-long)', () => {
  const shells = streamOf('long', 'orchestration.subscribeShell').flatMap((value) => {
    const v = value as Record<string, unknown>;
    const thread = v['thread'] as Record<string, unknown> | undefined;
    return v['kind'] === 'thread.updated' && typeof thread?.['latestRunId'] === 'string' ? [thread] : [];
  });
  assert.ok(shells.length > 0);
  const line = lineOf(shells.at(-1), 'active')!;
  assert.match(line.latestRun!.id, /^run:thread:.+:ordinal:\d+$/);
  assert.ok(line.latestRun!.at > Date.parse('2026-11-23T00:00:00Z'));
  assert.equal(lineOf({ id: 'x', projectId: 'p' }, 'active')!.latestRun, null);
});

const summary = (id: string, over: Partial<ThreadSummary>): ThreadSummary => ({ id, status: 'idle', waiting: 0, ask: null, snooze: null, ...over }) as unknown as ThreadSummary;

test('agents at work and waiting, as the hosts’ lines say: a helper counts with its lead, a snoozed request does not wait', () => {
  const lines = [summary('a', { status: 'working' }), summary('b', { status: 'starting' }), summary('c', { status: 'working' }), summary('d', { waiting: 1 }), summary('e', { waiting: 1, snooze: NOW + 60_000 }), summary('f', {})];
  const helpers = new Set(['c']);
  assert.equal(countAgents(lines, 'at-work', NOW, helpers), 2);
  assert.equal(countAgents(lines, 'waiting', NOW, helpers), 1);
  assert.equal(countAgents(lines, 'all', NOW, helpers), 5);
});

test('the dashboard’s sources read the hosts: tokens today, the week by day and by model, turns by project, the plan', async () => {
  const tokens = usageRecordsOfT3(SUMMARY);
  const asked: Array<[string, number]> = [];
  const deps: SourceDeps = {
    mainPid: 1,
    electron: () => [],
    tabs: () => [],
    agents: () => [],
    terminals: () => [],
    turns: (of, days) => {
      asked.push([of, days]);
      return Promise.resolve({ records: of === 'tokens' ? tokens : runRecords([{ id: 'r', at: NOW - 1_000, threadId: 't', projectId: 'p', model: 'm' }], () => 'atlas') });
    },
    agentCount: (what) => (what === 'at-work' ? 3 : 1),
    usage: () => planOfT3(PROVIDERS, NOW),
    hostOf: () => Promise.resolve('other'),
    program: () => Promise.resolve(null),
    environment: () => Promise.resolve({}),
    fetch: () => Promise.reject(new Error('no network here')),
    now: () => NOW,
  };
  const reader = widgetReader(deps);
  const spec = (id: string) => [...BUILT_IN, ...CATALOG.map((one) => one.spec)].find((one) => one.id === id)!;
  const read = async (id: string) => (await reader(spec(id).sources[0]!, spec(id), { projects: [], memo: {} })).read!;
  assert.equal((await read('w-tokens-today')).rows.at(-1)!['y'], 57_000);
  assert.equal((await read('w-tokens-daily')).rows.length, 14);
  const week = await read('w-t-tokens-week');
  assert.deepEqual(week.rows.map((row) => row['y']), [0, 0, 0, 20, 0, 200, 57_000]);
  assert.deepEqual((await read('w-t-tokens-models')).rows.map((row) => row['label']), ['claude-opus-5-5', 'gpt-5.5-codex', 'claude-sonnet-5']);
  assert.deepEqual((await read('w-t-turns')).rows, [{ key: 'atlas', label: 'atlas', value: 1 }]);
  // Four windows, and Grok and OpenCode, which T3 reports nothing for, each saying so.
  assert.equal((await read('w-plan')).rows.length, 6);
  assert.deepEqual((await read('w-t-agents')).rows, [{ value: 3 }]);
  assert.deepEqual(asked, [['tokens', 14], ['tokens', 14], ['tokens', 7], ['tokens', 7], ['turns', 7]]);
});

// ----- the link, against the stand-in ---------------------------------------------------------------------------------

const until = async (what: () => boolean, ms = 5_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

test('the link: Plan usage from T3’s providers, renewed when T3 says them again; tokens from its summary, asked by hour', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-usage-'));
  const fake = await startFakeT3({
    home: path.join(dir, 'home'),
    delayMs: 2,
    usageLimits: [{ id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 10, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
    usage: { buckets: [{ day: '2026-11-28', hourStart: new Date(Date.now() - 60_000).toISOString(), provider: 'claude', model: 'claude-opus-5-5', totals: totals(10, 20, 30, 40), costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 1, unpricedRecords: 1, sessions: 1 }] },
  });
  let heard = 0;
  const link = new T3Link({
    home: () => path.join(dir, 'home'),
    credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => Buffer.from(plain).toString('base64'), open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8') }),
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel test',
    version: '0.0.0',
    stateChanged: () => undefined,
    listChanged: () => undefined,
    event: () => undefined,
    providersChanged: () => (heard += 1),
    retryMs: 50,
  });
  try {
    assert.deepEqual(link.planUsage(), []);
    link.setEnabled(true);
    await until(() => link.state().kind === 'needs-pairing');
    await link.pairWith(fake.pairingLink());
    await until(() => link.state().kind === 'connected');
    await until(() => link.planUsage().some((one) => one.windows.length > 0));
    assert.deepEqual(link.planUsage().flatMap((one) => one.windows.map((w) => [one.source?.name, w.short, w.used])), [['Claude', '5h', 10]]);
    // T3 reads the limits again (its probe): Mozel hears `providerStatuses` and the meter follows.
    fake.limitsElsewhere([{ id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 64, resetsAt: new Date(Date.now() + 3_600_000).toISOString(), windowDurationMins: 300 }]);
    await until(() => link.planUsage().some((one) => one.windows[0]?.used === 64));
    assert.ok(heard >= 2);
    const records = (await link.tokenUsage(14)).records;
    assert.deepEqual(records.map((one) => [one.tokens, one.model]), [[100, 'claude-opus-5-5']]);
    const ask = fake.commands.find((one) => one['type'] === 'server.getUsageSummary')!;
    assert.equal(ask['resolution'], 'hour');
    assert.equal(ask['provisional'], true);
    assert.match(String(ask['sinceDay']), /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    link.shutdown();
    await fake.stop();
  }
});
