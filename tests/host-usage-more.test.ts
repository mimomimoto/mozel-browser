// The dashboard's usage from Orca, and one count for one conversation (shared/host-usage.ts): Orca's rate limits and
// usage analytics in the shapes of its bundled code (tests/fixtures/orca/usage.json, not taken from a live run); its
// link against its stand-in; and the rules that keep a conversation two sources read from being counted twice.
// (Paseo's cases are in archive/tests/.)
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { combineTokens, coversOfT3, modelSpansOfOrca, planOfOrca, plansOfHosts, providerKind, unreportedOfLogs, usageRecordsOfOrca } from '../src/shared/host-usage.ts';
import { agentWords } from '../src/shared/host-words.ts';
import { planRecords, usageByDay } from '../src/shared/widget-reads.ts';
import { widgetReader, type SourceDeps } from '../src/main/widget-sources.ts';
import { BUILT_IN } from '../src/shared/widgets.ts';
import { CATALOG } from '../src/shared/dash-gallery.ts';
import { OrcaLink } from '../src/main/orca/link.ts';
import { OrcaCredentialStore } from '../src/main/orca/credential.ts';
import { startFakeOrca } from '../e2e/fixtures/orca-fake.mjs';

const here = path.join(import.meta.dirname, 'fixtures');
type Rec = Record<string, unknown>;
/** A value inside parsed JSON, by its keys (undefined where one is missing). */
const dig = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Rec)[k] : undefined), value);
const ORCA = JSON.parse(readFileSync(path.join(here, 'orca', 'usage.json'), 'utf8')) as Rec;
const NOW = new Date(2026, 10, 28, 15, 0).getTime();
const filled = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (_key, v: unknown) => (v === 'NOW' ? NOW : v === 'IN_2H' ? NOW + 2 * 3_600_000 : v === 'IN_3D' ? NOW + 72 * 3_600_000 : v === 'TODAY' ? '2026-11-28' : v === 'YESTERDAY' ? '2026-11-27' : v));

test('Orca’s rate limits (its bundled code’s shape): Claude’s 5h, week and Fable week, Codex with its plan, Gemini unavailable', () => {
  const usage = planOfOrca(filled(dig(ORCA, 'accountsList', 'rateLimits')), NOW);
  assert.deepEqual(
    usage.map((one) => [one.driver, one.source?.name, one.plan, one.unavailable, one.windows.map((w) => [w.short, w.used, w.scoped])]),
    [
      ['claude', 'Claude', null, false, [['5h', 41, false], ['Week', 63, false], ['Fable', 88, true]]],
      ['codex', 'Codex', 'plus', false, [['5h', 5, false], ['Week', 9, false]]],
      ['acp', 'Gemini', null, true, []],
    ],
  );
  // Gemini, for which Orca has no figure, says so in its row (2026-12-04): not left out.
  assert.deepEqual(planRecords(usage, 'gemini', NOW).map((row) => [row['group'], row['note'], row['quiet']]), [['Gemini', 'Not reported by Orca', true]]);
  // The Fable week binds (88 %): on the meter, after the shorter windows.
  assert.deepEqual(planRecords(usage, 'claude-code', NOW).map((row) => [row['label'], row['value'], row['state']]), [['5h', 41, 'ok'], ['Week', 63, 'ok'], ['Fable', 88, 'warning']]);
  assert.deepEqual(planOfOrca(null, NOW), []);
});

test('Orca’s usage analytics: daily totals at each day’s noon in no model’s bar, Claude’s summed, Codex’s own total; models of a span', () => {
  const records = [...usageRecordsOfOrca('claude', filled(ORCA['claudeDaily'])), ...usageRecordsOfOrca('codex', filled(ORCA['codexDaily']))];
  assert.deepEqual(records.map((one) => [one.tokens, one.model, one.provider]), [[37_000, '', 'claude'], [30, '', 'claude'], [5_700, '', 'codex']]);
  assert.equal(records[0]!.at, new Date(2026, 10, 28, 12).getTime());
  assert.deepEqual(usageByDay(records, 'tokens', 2, NOW).map((row) => row['y']), [30, 42_700]);
  assert.deepEqual(modelSpansOfOrca('codex', 7, filled(ORCA['codexModels'])), [{ days: 7, provider: 'codex', model: 'gpt-5.5-codex', tokens: 5_700 }]);
});

test('one conversation is counted once: a provider an earlier source read for the whole machine is not taken from a later one', () => {
  const logs = { records: [{ at: NOW, tokens: 100, project: 'atlas', model: 'claude-opus-5-5', provider: 'claude' }], covers: ['claude'] };
  const t3 = { records: [{ at: NOW, tokens: 100, project: '', model: 'claude-opus-5-5', provider: 'claude' }, { at: NOW, tokens: 7, project: '', model: 'grok-4', provider: 'grok' }], covers: ['claude', 'grok'] };
  const orca = { records: [{ at: NOW, tokens: 5_700, project: '', model: '', provider: 'codex' }], covers: ['codex'], models: [{ days: 7, provider: 'codex', model: 'gpt-5.5-codex', tokens: 5_700 }, { days: 7, provider: 'claude', model: 'claude-opus-5-5', tokens: 100 }] };
  // A later host that read nothing for the whole machine: only what no earlier source covers is taken from it.
  const later = { records: [{ at: NOW, tokens: 15_919, project: 'atlas', model: 'claude-haiku-5-5', provider: 'claude' }, { at: NOW, tokens: 50, project: 'atlas', model: 'gpt-5.5', provider: 'codex' }, { at: NOW, tokens: 9, project: 'atlas', model: 'kimi', provider: 'opencode' }], covers: [] };
  const { records, models } = combineTokens([logs, t3, orca, later]);
  assert.deepEqual(records.map((one) => [one.provider, one.tokens]), [['claude', 100], ['grok', 7], ['codex', 5_700], ['opencode', 9]]);
  assert.deepEqual(models.map((one) => one.model), ['gpt-5.5-codex']);
  // Without the logs, T3 counts Claude, Orca Codex, and the later host only what neither read.
  assert.deepEqual(combineTokens([t3, orca, later]).records.map((one) => one.tokens), [100, 7, 5_700, 9]);
  // T3 covers what its summary's sources read, also a provider with no bucket in the window.
  assert.deepEqual(coversOfT3({ sources: [{ fingerprint: { provider: 'codex' }, status: 'ok' }, { fingerprint: { provider: 'cursor' }, status: 'missing' }], buckets: [{ provider: 'claude' }] }).sort(), ['claude', 'codex']);
});

test('the plans of several hosts are told apart by host; one plan two hosts read alike is one group naming both', () => {
  const at = NOW + 3_600_000;
  const window = (key: string, minutes: number, used: number) => ({ key, name: key, short: minutes === 300 ? '5h' : 'Week', minutes, scoped: false, used, resetsAt: at, state: 'ok' as const });
  const claude = (id: string, used: number) => ({ driver: 'claude' as const, windows: [window('a', 300, used)], plan: null, unavailable: false, at: NOW, source: { id, name: 'Claude' } });
  assert.deepEqual(plansOfHosts([{ host: 'T3 Code', usage: [claude('claudeAgent', 10)] }]).map((one) => one.source?.name), ['Claude']);
  const both = plansOfHosts([
    { host: 'T3 Code', usage: [claude('claudeAgent', 10)] },
    { host: 'Orca', usage: [claude('orca:claude', 10), { ...claude('orca:codex', 3), driver: 'codex', source: { id: 'orca:codex', name: 'Codex' } }] },
  ]);
  assert.deepEqual(both.map((one) => one.source?.name), ['Claude · T3 Code, Orca', 'Codex · Orca']);
  assert.equal(new Set(planRecords(both, 'all', NOW).map((row) => row['key'])).size, 2);
  const apart = plansOfHosts([
    { host: 'T3 Code', usage: [claude('claudeAgent', 10)] },
    { host: 'Orca', usage: [claude('orca:claude', 12)] },
  ]);
  assert.deepEqual(apart.map((one) => one.source?.name), ['Claude · T3 Code', 'Claude · Orca']);
});

test('a provider no host reports a plan for says so once, naming the hosts asked; one a host has figures for is not said silent', () => {
  const at = NOW + 3_600_000;
  const quiet = (id: string, name: string, host: string) => ({ driver: 'acp' as const, windows: [], plan: null, unavailable: false, at: NOW, source: { id, name }, provider: providerKind(id), says: `Not reported by ${host}` });
  const gemini = { driver: 'acp' as const, windows: [{ key: 'session', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 30, resetsAt: at, state: 'ok' as const }], plan: null, unavailable: false, at: NOW, source: { id: 'orca:gemini', name: 'Gemini' }, provider: 'gemini' };
  const plans = plansOfHosts([
    { host: 'T3 Code', usage: [quiet('opencode', 'OpenCode', 'T3 Code'), quiet('gemini', 'Gemini', 'T3 Code')] },
    { host: 'Orca', usage: [quiet('orca:opencodeGo', 'OpenCode Go', 'Orca'), gemini, quiet('orca:opencode', 'OpenCode', 'Orca')] },
  ]);
  assert.deepEqual(plans.map((one) => [one.source?.name, one.says ?? null]), [
    ['Gemini', null],
    ['OpenCode', 'Not reported by T3 Code or Orca'],
    ['OpenCode Go', 'Not reported by Orca'],
  ]);
  // The logs show Claude, Codex, OpenCode and Qwen in use: each one nobody reported says so (OpenCode was reported).
  assert.deepEqual(unreportedOfLogs(plans, ['claude', 'codex', 'opencode', 'qwen'], NOW, agentWords).map((one) => [one.source?.name, one.provider, one.says]), [
    ['Claude', 'claude', 'No host reports its plan usage'],
    ['Codex', 'codex', 'No host reports its plan usage'],
    ['Qwen', 'qwen', 'No host reports its plan usage'],
  ]);
  assert.deepEqual(['claudeAgent', 'orca:claude', 'codex', 'Gemini', 'orca:opencodeGo', 'T3 Code+Orca:grok'].map(providerKind), ['claude', 'claude', 'codex', 'gemini', 'opencodego', 'grok']);
});

test('the reader for Tokens by model adds a host’s models of the span; a day total with no model is in no bar', async () => {
  const deps: SourceDeps = {
    mainPid: 1,
    electron: () => [],
    tabs: () => [],
    agents: () => [],
    terminals: () => [],
    turns: () => Promise.resolve({ records: [{ at: NOW - 1_000, tokens: 10, project: 'atlas', model: 'claude-opus-5-5' }, { at: NOW - 1_000, tokens: 5_700, project: '', model: '' }], models: [{ model: 'gpt-5.5-codex', tokens: 5_700 }, { model: 'claude-opus-5-5', tokens: 5 }] }),
    agentCount: () => 0,
    usage: () => [],
    hostOf: () => Promise.resolve('other'),
    program: () => Promise.resolve(null),
    environment: () => Promise.resolve({}),
    fetch: () => Promise.reject(new Error('no network here')),
    now: () => NOW,
  };
  const reader = widgetReader(deps);
  const spec = (id: string) => [...BUILT_IN, ...CATALOG.map((one) => one.spec)].find((one) => one.id === id)!;
  const read = async (id: string) => (await reader(spec(id).sources[0]!, spec(id), { projects: [], memo: {} })).read!;
  assert.deepEqual((await read('w-t-tokens-models')).rows.map((row) => [row['label'], row['value']]), [['claude-opus-5-5', 15], ['gpt-5.5-codex', 5_700]]);
  assert.equal((await read('w-tokens-today')).rows.at(-1)!['y'], 5_710);
});

// ----- the links, against their stand-ins ------------------------------------------------------------------------------

const sealer = { available: () => true, seal: (plain: string) => Buffer.from(plain).toString('base64'), open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8') };
const until = async (what: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

test('the Orca link: Plan usage from accounts.list (refreshUsage false), tokens from its analytics only where they are on and not covered', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-usage-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: 5, analytics: ['codexUsage'] });
  const link = new OrcaLink({ dataDir: () => path.join(dir, 'orca'), credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer), socket: (url) => new WebSocket(url), label: 'Mozel', version: '0', stateChanged: () => undefined, listChanged: () => undefined, event: () => undefined, retryMs: 100 });
  try {
    link.setEnabled(true);
    await until(() => link.state().kind === 'needs-pairing');
    await link.pairWith(fake.accessLink());
    await until(() => link.state().kind === 'connected');
    await until(() => link.planUsage().length > 0);
    assert.deepEqual(link.planUsage().map((one) => [one.source?.name, one.windows.map((w) => w.used)]), [['Claude', [41, 63, 88]], ['Codex', [5, 9]], ['Gemini', []]]);
    assert.deepEqual(fake.commands.find((one) => one.method === 'accounts.list')!.params, { refreshUsage: false });
    const tokens = await link.tokenUsage(30);
    assert.deepEqual(tokens.covers, ['codex']);
    assert.deepEqual(tokens.records.map((one) => [one.provider, one.tokens]), [['codex', 5_700]]);
    assert.deepEqual(tokens.models?.map((one) => [one.days, one.model]), [[7, 'gpt-5.5-codex'], [30, 'gpt-5.5-codex']]);
    // Codex already counted by an earlier source: Orca is not asked for it.
    const before = fake.commands.filter((one) => one.method === 'usage.call').length;
    const skipped = await link.tokenUsage(30, Date.now(), new Set(['codex', 'claude']));
    assert.deepEqual(skipped.records, []);
    assert.equal(fake.commands.filter((one) => one.method === 'usage.call').length - before, 2);
  } finally {
    link.shutdown();
    await fake.stop();
  }
});
