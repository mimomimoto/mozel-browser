// The dashboard's usage as the hosts say it. Since conversations run in hosts (decision 0015),
// Mozel's own engine hears no turn, no token and no plan: these read what a host tells Mozel and nothing else (the rule
// "AI only through a host"). Tokens: T3 Code's usage summary (`server.getUsageSummary`, the read its own Usage page makes:
// buckets by hour, provider and model, counted from the agents' own records by T3). Plans: the `usageLimits` T3 keeps on
// each provider (contracts' ServerProviderUsageLimits). Turns: the runs a host's thread lines named as they began, kept in
// a small ledger. Agents at work and waiting: the hosts' lines, as the right sidebar reads them.
// Orca (at the end of this file): Orca's accounts' rate limits and its usage analytics; and the rules that keep one conversation from being counted twice
// where two hosts read the same records.
//
// Pure: no Electron, no files.

import { usageWindowShort, type AgentDriverId, type AgentUsage, type ThreadSummary, type UsageWindow } from './agent.ts';

/** One record for `mozel.usage` (shared/widget-reads.ts `usageByDay`, `usageBy`): when, how many tokens, where, on what. */
export interface UsageRecord {
  at: number;
  tokens: number;
  /** The project's name; '' where the host does not say it (T3's summary has no project). */
  project: string;
  /** The model's name; '' where the host counts by day without one (Orca's daily totals): in no model's bar. */
  model: string;
  /** The provider's kind as the hosts name it ("claude", "codex", "opencode"), where the host says it. */
  provider?: string;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A day of T3's summary (`YYYY-MM-DD`, in the zone asked for) as the local noon of that day: where an hour is not said. */
function noonOf(day: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime();
}

/**
 * T3's usage summary (contracts' UsageSummary) as records: one per bucket, at its hour (`hourStart`, asked with
 * `resolution: hour`) or the noon of its day. Its tokens are T3's own total (packages/shared/src/usageMerge.ts: uncached
 * input, cache reads, cache writes and output; reasoning is inside output). A bucket of no tokens is left out.
 */
export function usageRecordsOfT3(summary: unknown): UsageRecord[] {
  const buckets = rec(summary)['buckets'];
  if (!Array.isArray(buckets)) return [];
  const out: UsageRecord[] = [];
  for (const raw of buckets) {
    const b = rec(raw);
    const totals = rec(b['totals']);
    const tokens = count(totals['uncachedInputTokens']) + count(totals['cachedInputTokens']) + count(totals['cacheCreationTokens']) + count(totals['outputTokens']);
    if (tokens === 0) continue;
    const hour = typeof b['hourStart'] === 'string' ? Date.parse(b['hourStart']) : NaN;
    const at = Number.isFinite(hour) ? hour : noonOf(str(b['day']));
    if (!Number.isFinite(at)) continue;
    const provider = str(b['provider']).slice(0, 40);
    out.push({ at, tokens, project: '', model: str(b['model']).slice(0, 80) || 'Its default model', ...(provider ? { provider } : {}) });
  }
  return out;
}

/** T3's day (`YYYY-MM-DD`) of a moment, in the machine's own zone (the zone Mozel asks T3 to bucket in). */
export function localDay(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** What Mozel asks T3's summary for: the `days` days up to today, by hour, in the machine's zone. */
export function usageAsk(days: number, now: number, timeZone: string): { sinceDay: string; untilDay: string; timeZone: string; resolution: 'hour' } {
  const since = new Date(now);
  since.setHours(12, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));
  return { sinceDay: localDay(since.getTime()), untilDay: localDay(now), timeZone, resolution: 'hour' };
}

// ----- the plans --------------------------------------------------------------------------------------------------------

const DRIVERS: Record<string, AgentDriverId> = { claudeAgent: 'claude', claude: 'claude', codex: 'codex' };

/**
 * A provider's kind from any id a host or Mozel gives it: T3 Code's instance or driver (`claudeAgent`, `codex`,
 * `opencode`), Orca's rate-limit key (`gemini`, `opencodeGo`), a source's id (`orca:gemini`): lower case, Claude's and
 * Codex's own names folded to theirs. The same kind the session logs count under (shared/agent-logs.ts).
 */
export function providerKind(id: string): string {
  const all = id.trim().toLowerCase();
  const low = all.slice(all.lastIndexOf(':') + 1);
  if (low.startsWith('claude')) return 'claude';
  if (low.startsWith('codex')) return 'codex';
  return low.replace(/[^a-z0-9-]/g, '').slice(0, 40);
}

/** The kind of a plan's usage (`provider`, else its driver, else its source's id). */
export function usageKind(usage: AgentUsage): string {
  if (usage.provider) return usage.provider;
  if (usage.driver !== 'acp') return usage.driver;
  return providerKind(usage.source?.id ?? '');
}

/** A T3 window's length where it does not say it, by its kind. */
const MINUTES: Record<string, number | null> = { session: 5 * 60, weekly: 7 * 24 * 60, monthly: null, other: null };

/**
 * T3's providers (contracts' ServerProvider) as the plans' usage the dashboard's `mozel.plan` reads (shared/widget-reads.ts
 * `planRecords`): one per enabled, installed provider. A window of one model (`modelIds`, or Claude's
 * `seven_day_<model>`) is `scoped`: the meter shows it only when it binds. A provider T3 keeps no `usageLimits` for, or
 * one it says are `unavailable` (an API key, a failed probe), says so in words (`says`): only what T3 reports is shown.
 */
export function planOfT3(providers: readonly unknown[], now: number, host = 'T3 Code'): AgentUsage[] {
  const out: AgentUsage[] = [];
  for (const raw of providers) {
    const p = rec(raw);
    if (p['enabled'] === false || p['installed'] === false) continue;
    const limits = rec(p['usageLimits']);
    const id = str(p['instanceId']);
    const driverKind = str(p['driver']) || id;
    if (!id) continue;
    const windows: UsageWindow[] = [];
    for (const one of Array.isArray(limits['windows']) ? (limits['windows'] as unknown[]) : []) {
      const w = rec(one);
      const key = str(w['id']);
      const used = typeof w['usedPercent'] === 'number' && Number.isFinite(w['usedPercent']) ? Math.min(100, Math.max(0, w['usedPercent'])) : null;
      if (!key || used === null) continue;
      const kind = str(w['kind']);
      const minutes = typeof w['windowDurationMins'] === 'number' && w['windowDurationMins'] > 0 ? w['windowDurationMins'] : (MINUTES[kind] ?? null);
      const resets = typeof w['resetsAt'] === 'string' ? Date.parse(w['resetsAt']) : NaN;
      const scoped = (Array.isArray(w['modelIds']) && w['modelIds'].length > 0) || (Array.isArray(w['providerIds']) && w['providerIds'].length > 0) || /^seven_day_./.test(key);
      const label = str(w['label']).slice(0, 60) || kind || 'Limit';
      const short = scoped ? (label.split('·').pop()?.trim() || label).slice(0, 14) : kind === 'monthly' ? 'Month' : usageWindowShort(minutes);
      windows.push({ key, name: label, short, minutes, scoped, used, resetsAt: Number.isFinite(resets) ? resets : null, state: used >= 100 ? 'reached' : used >= 80 ? 'warning' : 'ok' });
    }
    const checked = typeof limits['checkedAt'] === 'string' ? Date.parse(limits['checkedAt']) : NaN;
    const unavailable = Boolean(limits['unavailable']);
    out.push({
      driver: DRIVERS[driverKind] ?? 'acp',
      windows: windows.filter((window) => window.resetsAt === null || window.resetsAt > now),
      plan: null,
      unavailable,
      at: Number.isFinite(checked) ? checked : now,
      source: { id, name: str(p['displayName']).slice(0, 40) || id },
      provider: providerKind(driverKind),
      ...(windows.length === 0 || unavailable ? { says: `Not reported by ${host}` } : {}),
    });
  }
  return out;
}

// ----- the runs --------------------------------------------------------------------------------------------------------

/** A run a host's line named as it began: its id at the host, when, in which thread and project, on which model. */
export interface RunEntry {
  id: string;
  at: number;
  threadId: string;
  projectId: string;
  model: string;
}

/** How long a run is kept (the longest window a widget asks for is 30 days), and how many at most. */
export const RUN_KEEP_MS = 31 * 24 * 60 * 60 * 1000;
export const RUN_MAX = 20_000;

/**
 * A line's latest run added to the ledger when it is new (its id not there yet); old runs dropped. The same run named
 * again (every later change of the line, a fresh snapshot after a restart) adds nothing. Returns null when nothing changed.
 */
export function noteRun(runs: readonly RunEntry[], line: { threadId: string; projectId: string; model: string | null; latestRun?: { id: string; at: number } | null }, now: number): RunEntry[] | null {
  const run = line.latestRun;
  if (!run || !run.id || !Number.isFinite(run.at) || run.at < now - RUN_KEEP_MS) return null;
  if (runs.some((one) => one.id === run.id)) return null;
  const kept = runs.filter((one) => one.at >= now - RUN_KEEP_MS);
  kept.push({ id: run.id, at: run.at, threadId: line.threadId, projectId: line.projectId, model: line.model ?? 'Its default model' });
  return kept.length > RUN_MAX ? kept.slice(kept.length - RUN_MAX) : kept;
}

/** The ledger read back from disk: what is not a run is dropped. */
export function runsOf(raw: unknown, now: number): RunEntry[] {
  const list = rec(raw)['runs'];
  if (!Array.isArray(list)) return [];
  return list
    .map(rec)
    .filter((r) => typeof r['id'] === 'string' && typeof r['at'] === 'number' && r['at'] >= now - RUN_KEEP_MS && typeof r['threadId'] === 'string')
    .map((r) => ({ id: String(r['id']).slice(0, 200), at: r['at'] as number, threadId: String(r['threadId']), projectId: typeof r['projectId'] === 'string' ? r['projectId'] : '', model: typeof r['model'] === 'string' ? r['model'].slice(0, 80) : 'Its default model' }))
    .slice(-RUN_MAX);
}

/** The ledger's runs as records for `mozel.usage` of turns: each is one turn (no tokens), under its project's name. */
export function runRecords(runs: readonly RunEntry[], projectName: (projectId: string) => string): UsageRecord[] {
  return runs.map((run) => ({ at: run.at, tokens: 0, project: projectName(run.projectId) || 'No project', model: run.model }));
}

// ----- the agents -------------------------------------------------------------------------------------------------------

/**
 * `mozel.agents`: the hosts' conversations as the right sidebar reads them. At work: working or starting. Waiting: a
 * request of the agent's waits for the user (an approval, a question), unless the conversation is snoozed. `helpers`: the
 * sub-agents that are helpers on their lead's run (a host's line names its lead); they count with their lead.
 */
export function countAgents(summaries: readonly ThreadSummary[], what: 'at-work' | 'waiting' | 'all', now: number, helpers: ReadonlySet<string> = new Set()): number {
  const lines = summaries.filter((one) => !helpers.has(one.id));
  if (what === 'all') return lines.length;
  if (what === 'at-work') return lines.filter((one) => one.status === 'working' || one.status === 'starting').length;
  return lines.filter((one) => (one.waiting > 0 || one.ask !== null) && !(one.snooze !== null && one.snooze > now)).length;
}

// ----- Orca, and one count for one conversation ---------------------------------------------------------------

/**
 * What a host said of the tokens: its records; `covers`, the providers whose records the host read for the whole machine
 * (T3's summary and Orca's analytics read the agents' own transcripts, `~/.claude`, `~/.codex`, …, wherever the agent was
 * run from, Orca's agents too); `models`, tokens by model over a span of days where the host gives models only
 * so (Orca's breakdown); `what`, the read's name in the Activity (absent: nothing was asked).
 */
export interface HostTokens {
  records: UsageRecord[];
  covers: readonly string[];
  models?: ModelSpan[];
  what?: string;
}

/** Tokens of one model over the last `days` days, as a host sums them (Orca's `getBreakdown` by model). */
export interface ModelSpan {
  days: number;
  provider: string;
  model: string;
  tokens: number;
}

/** The providers T3's summary read for the whole machine: its sources that were read (`ok`, `partial`), and its buckets'. */
export function coversOfT3(summary: unknown): string[] {
  const out = new Set<string>();
  const sources = rec(summary)['sources'];
  for (const raw of Array.isArray(sources) ? sources : []) {
    const source = rec(raw);
    const status = str(source['status']);
    const provider = str(rec(source['fingerprint'])['provider']);
    if (provider && (status === 'ok' || status === 'partial')) out.add(provider);
  }
  const buckets = rec(summary)['buckets'];
  for (const raw of Array.isArray(buckets) ? buckets : []) {
    const provider = str(rec(raw)['provider']);
    if (provider) out.add(provider);
  }
  return [...out];
}

/**
 * The hosts' tokens as one list, a conversation counted once. The hosts come in the order they are trusted for the
 * whole machine (T3 Code, then Orca, then the rest): a host's records of a provider an earlier host covers are left out,
 * since the earlier one read the same transcripts (a Claude Code turn Orca ran is in `~/.claude`, which T3 reads). A
 * record that names no provider is kept.
 */
export function combineTokens(list: ReadonlyArray<HostTokens>): { records: UsageRecord[]; models: ModelSpan[] } {
  const covered = new Set<string>();
  const records: UsageRecord[] = [];
  const models: ModelSpan[] = [];
  for (const one of list) {
    const fresh = (provider: string | undefined): boolean => !provider || !covered.has(provider);
    records.push(...one.records.filter((record) => fresh(record.provider)));
    models.push(...(one.models ?? []).filter((span) => fresh(span.provider)));
    for (const provider of one.covers) covered.add(provider);
  }
  return { records, models };
}

/** The tokens of a host's row: its own total where it says one, else input, cache reads and writes and output. */
function tokensOfRow(row: Record<string, unknown>): number {
  if (typeof row['totalTokens'] === 'number') return count(row['totalTokens']);
  return count(row['inputTokens']) + count(row['outputTokens']) + count(row['cacheReadTokens']) + count(row['cacheWriteTokens']);
}

// ----- Orca ---------------------------------------------------------------------------------------------------------------

/** Orca's names of its providers' rate limits (`rateLimits` keys) as people read them. */
const ORCA_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencodeGo: 'OpenCode Go', kimi: 'Kimi', antigravity: 'Antigravity', minimax: 'MiniMax', grok: 'Grok', cursor: 'Cursor', zcode: 'Z Code', muse: 'Muse' };
/** Orca's windows of a provider's rate limits, by their key, and how long each is. */
const ORCA_WINDOWS: ReadonlyArray<{ key: string; minutes: number }> = [
  { key: 'session', minutes: 5 * 60 },
  { key: 'weekly', minutes: 7 * 24 * 60 },
  { key: 'monthly', minutes: 30 * 24 * 60 },
];

/**
 * Orca's rate limits (`accounts.list`'s `rateLimits`, Orca 1.4.274's usage rate-limit state; read from its bundled
 * `orcad-server.js`, not seen live) as the plans' usage: one per provider whose state is there. A provider's windows are
 * `session` (5 hours), `weekly`, `monthly` and a model's week (`fableWeekly`: scoped), each `{usedPercent, windowMinutes,
 * resetsAt}` with `resetsAt` in milliseconds. `status: 'ok'` has the figures; `error` and `unavailable` say there are none;
 * `idle` and `fetching` with no window say nothing yet.
 */
export function planOfOrca(rateLimits: unknown, now: number): AgentUsage[] {
  const out: AgentUsage[] = [];
  for (const [key, raw] of Object.entries(rec(rateLimits))) {
    const state = rec(raw);
    if (typeof state['provider'] !== 'string' || typeof state['status'] !== 'string') continue;
    const status = str(state['status']);
    const windows: UsageWindow[] = [];
    const take = (name: string, minutes: number, scoped: boolean, short: string): void => {
      const w = rec(state[name]);
      if (typeof w['usedPercent'] !== 'number' || !Number.isFinite(w['usedPercent'])) return;
      const used = Math.min(100, Math.max(0, w['usedPercent']));
      const length = typeof w['windowMinutes'] === 'number' && w['windowMinutes'] > 0 ? w['windowMinutes'] : minutes;
      const resets = typeof w['resetsAt'] === 'number' && w['resetsAt'] > 0 ? w['resetsAt'] : null;
      windows.push({ key: name, name: scoped ? `the week of ${short}` : usageWindowShort(length), short, minutes: length, scoped, used, resetsAt: resets, state: used >= 100 ? 'reached' : used >= 80 ? 'warning' : 'ok' });
    };
    for (const one of ORCA_WINDOWS) take(one.key, one.minutes, false, one.key === 'monthly' ? 'Month' : usageWindowShort(one.minutes));
    for (const name of Object.keys(state)) {
      const model = /^([a-z][a-zA-Z0-9]*)Weekly$/.exec(name)?.[1];
      if (model) take(name, 7 * 24 * 60, true, `${model[0]!.toUpperCase()}${model.slice(1)}`.slice(0, 14));
    }
    const at = typeof state['updatedAt'] === 'number' ? state['updatedAt'] : now;
    const unavailable = status === 'error' || status === 'unavailable';
    // A provider Orca has no figure for says so: not yet while Orca is still asking (`idle`, `fetching`), else plainly.
    const says = windows.length === 0 || unavailable ? (unavailable ? 'Not reported by Orca' : 'Not reported by Orca yet') : null;
    out.push({
      driver: key === 'claude' ? 'claude' : key === 'codex' ? 'codex' : 'acp',
      windows: windows.filter((window) => window.resetsAt === null || window.resetsAt > now),
      plan: str(state['planType']).slice(0, 40) || null,
      unavailable,
      at,
      source: { id: `orca:${key}`.slice(0, 80), name: ORCA_NAMES[key] ?? key.slice(0, 40) },
      provider: providerKind(key),
      ...(says ? { says } : {}),
    });
  }
  return out;
}

/** Orca's usage analytics, one service per provider (its `usage.call` methods are `<prefix>:<verb>`). */
export const ORCA_USAGE: ReadonlyArray<{ prefix: string; provider: string }> = [
  { prefix: 'claudeUsage', provider: 'claude' },
  { prefix: 'codexUsage', provider: 'codex' },
  { prefix: 'openCodeUsage', provider: 'opencode' },
  { prefix: 'museUsage', provider: 'muse' },
];

/**
 * Orca's daily totals of a provider (`<prefix>:getDaily`, `{scope: 'all', range: '30d'}`: every session on this Mac, as
 * T3 reads them) as records at the noon of each day. Orca's day names no model: the records are in no model's bar.
 */
export function usageRecordsOfOrca(provider: string, daily: unknown): UsageRecord[] {
  const out: UsageRecord[] = [];
  for (const raw of Array.isArray(daily) ? daily : []) {
    const row = rec(raw);
    const tokens = tokensOfRow(row);
    const at = noonOf(str(row['day']));
    if (tokens === 0 || !Number.isFinite(at)) continue;
    out.push({ at, tokens, project: '', model: '', provider });
  }
  return out;
}

/** Orca's breakdown by model of a span (`<prefix>:getBreakdown`, `kind: 'model'`) as model spans. */
export function modelSpansOfOrca(provider: string, days: number, rows: unknown): ModelSpan[] {
  const out: ModelSpan[] = [];
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = rec(raw);
    const tokens = tokensOfRow(row);
    const model = (str(row['label']) || str(row['key'])).slice(0, 80);
    if (tokens > 0 && model) out.push({ days, provider, model: model === 'unknown' ? 'Its default model' : model, tokens });
  }
  return out;
}

// ----- the plans of several hosts ---------------------------------------------------------------------------------------

/**
 * The plans' usage of every host, told apart where more than one host says some: each group then names its host
 * ("Claude · Orca"). Two hosts that read the same plan the same way (one driver, the same windows at the same figures and
 * resets to ten minutes) are one group naming both ("Claude · T3 Code, Orca"): one plan, not two. One host alone keeps
 * its names as they are.
 */
export function plansOfHosts(list: ReadonlyArray<{ host: string; usage: readonly AgentUsage[] }>): AgentUsage[] {
  // A provider no host has figures for says so once, naming every host that was asked ("Not reported by T3 Code or
  // Orca"); where one host has figures, the others' silence is not shown.
  const figured = new Set(list.flatMap((one) => one.usage.filter((usage) => usage.says === undefined).map(usageKind)));
  const silent = new Map<string, { usage: AgentUsage; hosts: string[] }>();
  for (const { host, usage } of list) {
    for (const one of usage) {
      if (one.says === undefined || figured.has(usageKind(one))) continue;
      const kept = silent.get(usageKind(one));
      if (kept) {
        if (!kept.hosts.includes(host)) kept.hosts.push(host);
      } else silent.set(usageKind(one), { usage: one, hosts: [host] });
    }
  }
  const quiet = [...silent.values()].map(({ usage, hosts }) => (hosts.length > 1 ? { ...usage, says: `Not reported by ${hosts.join(' or ')}` } : usage));
  const speaking = list.map((one) => ({ host: one.host, usage: one.usage.filter((usage) => usage.says === undefined) })).filter((one) => one.usage.length > 0);
  if (speaking.length <= 1) return [...speaking.flatMap((one) => [...one.usage]), ...quiet];
  const signature = (usage: AgentUsage): string =>
    usage.unavailable
      ? ''
      : usage.windows
          .filter((w) => !w.scoped && w.used !== null)
          .map((w) => `${w.minutes ?? '-'}:${Math.round(w.used!)}:${w.resetsAt === null ? '-' : Math.round(w.resetsAt / 600_000)}`)
          .sort()
          .join('|');
  const out: Array<{ usage: AgentUsage; hosts: string[]; sig: string }> = [];
  for (const { host, usage } of speaking) {
    for (const one of usage) {
      const sig = signature(one);
      const same = sig !== '' ? out.find((kept) => kept.sig === sig && kept.usage.driver === one.driver && (kept.usage.source?.name ?? '') === (one.source?.name ?? '') && !kept.hosts.includes(host)) : undefined;
      if (same) same.hosts.push(host);
      else out.push({ usage: one, hosts: [host], sig });
    }
  }
  return [
    ...out.map(({ usage, hosts }) => {
      const name = usage.source?.name ?? usage.driver;
      return { ...usage, provider: usageKind(usage), source: { id: `${hosts.join('+')}:${usage.source?.id ?? usage.driver}`.slice(0, 240), name: `${name} · ${hosts.join(', ')}`.slice(0, 80) } };
    }),
    ...quiet,
  ];
}

/**
 * The providers whose logs on this Mac show they are used (shared/agent-logs.ts) and that no host and no program
 * reported a plan for: each says so, so that a provider in use is never simply missing from Plan usage.
 */
export function unreportedOfLogs(usage: readonly AgentUsage[], logged: readonly string[], now: number, name: (kind: string) => string): AgentUsage[] {
  const known = new Set(usage.map(usageKind));
  return logged
    .filter((kind) => !known.has(kind))
    .map((kind) => ({ driver: 'acp' as const, windows: [], plan: null, unavailable: false, at: now, source: { id: `logs:${kind}`, name: name(kind) }, provider: kind, says: 'No host reports its plan usage' }));
}
