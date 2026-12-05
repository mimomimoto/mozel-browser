// What the dashboard's sources read, as records for a widget's steps:
// the user's gh and glab (their pull and merge requests), macOS's nettop (bytes per process), Mozel's own turns and the
// plans' usage. Everything a program prints is read as data: fields checked, text cut, links only on https. Each kind's
// fields are fixed here, so that a spec's steps can name them. Pure; the reading itself is in main/widget-sources.ts.

import type { AgentUsage } from './agent.ts';
import { agentWords } from './host-words.ts';
import { usageKind } from './host-usage.ts';
import type { Row } from './widget-pipe.ts';
import type { EntityRef, Status } from './widgets.ts';

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const upper = (value: unknown): string => (typeof value === 'string' ? value.toUpperCase() : '');
const httpsOn = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};

// ----- pull requests -----------------------------------------------------------------------------------------------------

/** gh's arguments for `prs.of-projects`, in each project's folder: open (or the state asked), with checks and reviews. */
export function ghPullArgs(state: 'open' | 'closed' | 'merged' | 'all', limit: number): string[] {
  return ['pr', 'list', '--state', state, '--limit', String(limit), '--json', 'number,title,url,isDraft,updatedAt,reviewDecision,statusCheckRollup'];
}

/** How a pull request's checks stand, from gh's `statusCheckRollup` (check runs and commit statuses alike). */
function checksOf(rollup: unknown): 'passed' | 'failed' | 'running' | 'none' {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'none';
  let failed = 0;
  let running = 0;
  for (const check of rollup) {
    if (!check || typeof check !== 'object') continue;
    const c = check as Record<string, unknown>;
    const ended = upper(c['conclusion']) || upper(c['state']);
    const done = c['status'] === undefined || upper(c['status']) === 'COMPLETED';
    if (!done || ended === 'PENDING' || ended === 'EXPECTED' || ended === '') running += 1;
    else if (!['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(ended)) failed += 1;
  }
  return failed > 0 ? 'failed' : running > 0 ? 'running' : 'passed';
}

/**
 * gh's pull requests of one project, as records: `key`, `number`, `title` ("#26 feat: …"), `subtitle` and `project` (the
 * project's name), `link`, `status` (draft, failing, needs-you where changes were asked for, running, ok, or none), `time`.
 */
export function ghPullRecords(raw: unknown, project: string): Row[] {
  if (!Array.isArray(raw)) return [];
  const rows: Row[] = [];
  for (const entry of raw.slice(0, 100)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const number = typeof r['number'] === 'number' && Number.isInteger(r['number']) && r['number'] > 0 ? r['number'] : null;
    const link = httpsOn(r['url']);
    if (number === null || link === null) continue;
    const at = typeof r['updatedAt'] === 'string' && Number.isFinite(Date.parse(r['updatedAt'])) ? r['updatedAt'] : null;
    const checks = checksOf(r['statusCheckRollup']);
    const status: Status | null = r['isDraft'] === true ? 'draft' : checks === 'failed' ? 'failing' : upper(r['reviewDecision']) === 'CHANGES_REQUESTED' ? 'needs-you' : checks === 'running' ? 'running' : checks === 'passed' ? 'ok' : null;
    rows.push({ key: `${project}#${number}`, number, title: `#${number} ${text(r['title'], 200)}`, subtitle: project, project, link, ...(status ? { status } : {}), ...(at ? { time: at } : {}) });
  }
  return rows;
}

/** glab's arguments for `mrs.of-projects`: open merge requests, 30 at most, as JSON. */
export const GLAB_MR_ARGS: readonly string[] = ['mr', 'list', '--per-page', '30', '-F', 'json'];

/** glab's merge requests of one project (GitLab's API's own fields), as the same records as gh's. */
export function glabMergeRecords(raw: unknown, project: string): Row[] {
  if (!Array.isArray(raw)) return [];
  const rows: Row[] = [];
  for (const entry of raw.slice(0, 100)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const number = typeof r['iid'] === 'number' && Number.isInteger(r['iid']) && r['iid'] > 0 ? r['iid'] : null;
    const link = httpsOn(r['web_url']);
    if (number === null || link === null) continue;
    const at = typeof r['updated_at'] === 'string' && Number.isFinite(Date.parse(r['updated_at'])) ? r['updated_at'] : null;
    const draft = r['draft'] === true || r['work_in_progress'] === true;
    rows.push({ key: `${project}!${number}`, number, title: `!${number} ${text(r['title'], 200)}`, subtitle: project, project, link, ...(draft ? { status: 'draft' } : {}), ...(at ? { time: at } : {}) });
  }
  return rows;
}

/** gh's arguments for `advisories`: the newest reviewed advisories of an ecosystem, for everyone (nothing of a project in it). */
export function ghAdvisoryArgs(ecosystem: string, severity: readonly string[] | undefined): string[] {
  const query = new URLSearchParams({ type: 'reviewed', ecosystem, per_page: '100', sort: 'published', direction: 'desc' });
  if (severity && severity.length > 0) query.set('severity', severity.join(','));
  return ['api', `/advisories?${query.toString()}`];
}

// ----- bytes per process (macOS nettop) --------------------------------------------------------------------------------

/** One nettop read: every process once, whole numbers, CSV (`nettop -P -L 1 -x -J bytes_in,bytes_out`). */
export const NETTOP_ARGS: readonly string[] = ['-P', '-L', '1', '-x', '-J', 'bytes_in,bytes_out'];

/**
 * nettop's lines ("Mozel Helper.22925,25360,6406,"): each process's id and the bytes of its open connections. The name
 * before the id (cut to 15 characters by nettop) is not kept. A line of any other shape is skipped.
 */
export function parseNettop(stdout: string): Map<number, { in: number; out: number }> {
  const out = new Map<number, { in: number; out: number }>();
  for (const line of stdout.split('\n')) {
    const m = /^(.*)\.(\d+),(\d+),(\d+),?\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[2]);
    const before = out.get(pid);
    out.set(pid, { in: Number(m[3]) + (before?.in ?? 0), out: Number(m[4]) + (before?.out ?? 0) });
  }
  return out;
}

/** A group of processes a row is made of (Mozel itself, Browsing, an agent, a terminal), and what it is. */
export interface ProcessGroup {
  key: string;
  label: string;
  note?: string;
  entity: EntityRef;
  /** A tab a press brings to the front. */
  tab?: string;
  pids: number[];
  /** Resident memory of its processes, summed (bytes). */
  memory: number;
  cpu: number;
}

/**
 * `mozel.metrics` by tree, as records: `key`, `label`, `note`, `entity`, `open` (its tab), `memory` (bytes), `cpu` (% of a
 * core) and, when two nettop reads are given, `network` (bytes a second between them). A connection that closed between
 * the reads takes its bytes out of the count, so a group whose count went down is counted from nothing, never below zero:
 * the figures are of open connections only, and rough.
 */
export function metricRecords(groups: readonly ProcessGroup[], net?: { before: Map<number, { in: number; out: number }>; now: Map<number, { in: number; out: number }>; seconds: number }): Row[] {
  return groups.map((group) => {
    let network: number | undefined;
    if (net) {
      let bytes = 0;
      for (const pid of group.pids) {
        const a = net.before.get(pid);
        const b = net.now.get(pid);
        if (!b) continue;
        bytes += Math.max(0, b.in - (a?.in ?? b.in)) + Math.max(0, b.out - (a?.out ?? b.out));
      }
      network = Math.round(bytes / Math.max(0.5, net.seconds));
    }
    return { key: group.key, label: group.label, ...(group.note ? { note: group.note } : {}), entity: group.entity, ...(group.tab ? { open: { tab: group.tab } } : {}), memory: group.memory, cpu: Math.round(group.cpu * 10) / 10, ...(network !== undefined ? { network } : {}) };
  });
}

// ----- Mozel's own turns ---------------------------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayKey = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * `mozel.usage` of tokens (or turns) by day over a window, as records oldest first: `key` and `day` ("2026-11-21"), `x`
 * ("Nov 21", the last "Today"), `y`, and `untilNow`: the day's figure up to this time of day, so that today is compared with
 * yesterday until now, not with yesterday's whole day (which would make every morning look quiet).
 */
export function usageByDay(turns: ReadonlyArray<{ at: number; tokens: number }>, of: 'tokens' | 'turns', days: number, now: number): Row[] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const sinceMidnight = now - midnight.getTime();
  const rows: Row[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const start = new Date(midnight);
    start.setDate(midnight.getDate() - i);
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    let y = 0;
    let untilNow = 0;
    for (const turn of turns) {
      if (turn.at < start.getTime() || turn.at >= end.getTime()) continue;
      const amount = of === 'tokens' ? turn.tokens : 1;
      y += amount;
      if (turn.at - start.getTime() <= sinceMidnight) untilNow += amount;
    }
    const key = dayKey(start.getTime());
    rows.push({ key, day: key, x: i === 0 ? 'Today' : `${MONTHS[start.getMonth()]} ${start.getDate()}`, y, untilNow });
  }
  return rows;
}

/** `mozel.usage` by project or by model over a window, as records: `key`, `label`, `value`. */
export function usageBy(turns: ReadonlyArray<{ at: number; tokens: number; project: string; model: string }>, of: 'tokens' | 'turns', by: 'project' | 'model', since: number): Row[] {
  const sums = new Map<string, number>();
  for (const turn of turns) if (turn.at >= since) sums.set(turn[by], (sums.get(turn[by]) ?? 0) + (of === 'tokens' ? turn.tokens : 1));
  return [...sums].map(([name, value]) => ({ key: name, label: name, value }));
}

// ----- the plans' usage --------------------------------------------------------------------------------------------------

const PROGRAM_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };

/** A Plan usage widget's `program` as a provider's kind: 'all' is null; `claude-code`, the old name, is Claude's. */
export const planKind = (program: string): string | null => (program === 'all' ? null : program === 'claude-code' ? 'claude' : program);

/**
 * `mozel.plan`: the plans' windows as the programs and the hosts reported them, as records: `key`, `label` ("5h",
 * "Week"), `value` (how much is used, 0 to 100), `limit` (100), `note` ("Resets 11:40 PM"), `group` (the program and its
 * plan), `state`. The shorter window first; a window of one model only when it binds. `program` is 'all' or one
 * provider's kind (`claude-code` or `claude`, `codex`, `gemini`, `opencode`, …). A provider nobody reported a figure for
 * keeps one row that says so (`quiet`, its sentence in `note`): it is never simply missing.
 */
export function planRecords(usage: readonly AgentUsage[], program: string, now: number): Row[] {
  const rows: Row[] = [];
  const want = planKind(program);
  for (const one of usage) {
    if (want !== null && usageKind(one) !== want) continue;
    const name = one.source?.name ?? PROGRAM_NAMES[one.driver] ?? agentWords(usageKind(one));
    const group = one.plan ? `${name} · ${one.plan}` : name;
    if (one.says !== undefined || one.unavailable || one.windows.length === 0) {
      rows.push({ key: `${one.source?.id ?? one.driver}:none`, label: 'Plan', value: 0, limit: 100, note: one.says ?? `Not reported by ${name}`, group, quiet: true });
      continue;
    }
    const windows = one.windows.filter((window) => window.used !== null && (!window.scoped || window.state !== 'ok')).sort((a, b) => (a.minutes ?? Number.MAX_SAFE_INTEGER) - (b.minutes ?? Number.MAX_SAFE_INTEGER));
    for (const window of windows) {
      const reset = window.resetsAt;
      const note = reset === null ? '' : `Resets ${new Date(reset).toDateString() === new Date(now).toDateString() ? '' : `${new Date(reset).toLocaleDateString('en-US', { weekday: 'short' })} `}${new Date(reset).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
      rows.push({ key: `${one.source?.id ?? one.driver}:${window.key}`, label: window.short, value: window.used, limit: 100, ...(note ? { note } : {}), group, state: window.state });
    }
  }
  return rows;
}
