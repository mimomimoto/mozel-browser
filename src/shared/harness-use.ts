// What a project's conversations did with their agent's harness (Agent setup, stage ②), read
// from Mozel's own record of them: the threads it keeps (main/agent/engine.ts, one file each in the profile), their
// entries and turns. Nothing of an agent's own logs. Pure: a thread's facts, a range of them, the count of each part,
// the tokens.
//
// What the record holds: a call of Claude Code's Skill tool (the skill it names), of its Task or Agent tool (the
// sub-agent's type; older records do not name it), of an MCP server's tool (`mcp__<server>__<tool>`, as
// Claude Code and Codex name them), a refused call, the user's own messages (one that begins with `/name`), and each
// turn's tokens as the program reported them. What it does not hold: a hook firing, which plugin a part came from, which
// settings file refused a call. Those are said to be "not in the record", never counted as none.

import type { AgentDriverId, AgentThread } from './agent.ts';
import type { PlaceCat, PlaceView } from './harness-place.ts';

/** The conversations read at most (the newest first), and the entries read at most across them. */
export const USE_THREADS_MAX = 200;
export const USE_ENTRIES_MAX = 60_000;

export type UseKind = 'skill' | 'agent' | 'mcp' | 'slash';

/** One use the record shows: a skill loaded, a sub-agent started (null: a call that does not name its type), an MCP server called, a `/name` typed. */
export interface UseMark {
  kind: UseKind;
  name: string | null;
  at: number;
}

/** What one conversation's record says, as far as Agent setup reads it. */
export interface ThreadFacts {
  id: string;
  title: string;
  driver: AgentDriverId;
  /** When it began and when it was last at work (epoch ms). */
  first: number;
  last: number;
  /** Each turn's tokens as its program reported them (only turns with a report). */
  turns: Array<{ at: number; input: number; output: number; cached: number }>;
  uses: UseMark[];
  /** When a call was refused. */
  denied: number[];
  /** The context as the program last reported it. */
  context: { used: number; window: number } | null;
}

export interface HarnessUse {
  /** The conversations of the project with the same agent, the newest first. */
  threads: ThreadFacts[];
  /** More conversations or entries were there than were read. */
  cut: boolean;
  now: number;
}

/** A skill's name in an older record: the Skill call's input as its detail line holds it (`{"skill":"x"}`). */
function skillOfDetail(detail: string): string | null {
  try {
    const value = JSON.parse(detail) as Record<string, unknown> | null;
    const named = value && typeof value === 'object' ? (value['skill'] ?? value['command'] ?? value['name']) : null;
    return typeof named === 'string' && /^\/?[\w.:@/-]{1,128}$/.test(named.trim()) ? named.trim().replace(/^\//, '') : null;
  } catch {
    return null;
  }
}

/** A thread's facts: its uses, refusals and tokens, reading at most `budget.left` entries (the budget goes down). */
export function factsOf(thread: Pick<AgentThread, 'id' | 'title' | 'driver' | 'entries' | 'turns' | 'context'>, budget: { left: number }): ThreadFacts {
  const uses: UseMark[] = [];
  const denied: number[] = [];
  let first = Infinity;
  let last = 0;
  for (const entry of thread.entries) {
    if (budget.left <= 0) break;
    budget.left -= 1;
    if (entry.kind === 'user') {
      first = Math.min(first, entry.at || Infinity);
      // Typed by the user (Mozel's own messages for a goal, a report, a teammate are not).
      const typed = entry.origin === undefined ? /^\/([\w.:-]{1,128})(?=\s|$)/.exec(entry.text.trimStart())?.[1] : undefined;
      if (typed) uses.push({ kind: 'slash', name: typed, at: entry.at });
      continue;
    }
    if (entry.kind !== 'tool') continue;
    if (entry.status === 'denied') {
      denied.push(entry.startedAt);
      continue;
    }
    if (entry.name === 'Skill') uses.push({ kind: 'skill', name: entry.uses ?? skillOfDetail(entry.detail), at: entry.startedAt });
    else if (entry.tool === 'agent' && /^(task|agent)$/i.test(entry.name)) uses.push({ kind: 'agent', name: entry.uses ?? null, at: entry.startedAt });
    else if (entry.name.startsWith('mcp__')) uses.push({ kind: 'mcp', name: entry.name.split('__')[1] || null, at: entry.startedAt });
  }
  const turns: ThreadFacts['turns'] = [];
  for (const turn of thread.turns) {
    first = Math.min(first, turn.startedAt);
    last = Math.max(last, turn.endedAt ?? turn.startedAt);
    if (turn.usage) turns.push({ at: turn.startedAt, input: turn.usage.input, output: turn.usage.output, cached: turn.usage.cached });
  }
  return { id: thread.id, title: thread.title, driver: thread.driver, first: Number.isFinite(first) ? first : last, last: Math.max(last, Number.isFinite(first) ? first : 0), turns, uses, denied, context: thread.context };
}

/** The facts of a project's conversations: the newest `USE_THREADS_MAX`, `USE_ENTRIES_MAX` entries at most in all. */
export function useOf(threads: ReadonlyArray<Pick<AgentThread, 'id' | 'title' | 'driver' | 'entries' | 'turns' | 'context'>>, now: number): HarnessUse {
  const activity = (thread: Pick<AgentThread, 'turns'>): number => thread.turns.reduce((most, turn) => Math.max(most, turn.endedAt ?? turn.startedAt), 0);
  // A conversation that never ran a turn is no session: it has no day, and nothing in it could have used a part (one
  // with its first message held would be dated Jan 1 and make every part "never used").
  const sorted = threads.filter((thread) => thread.turns.length > 0).sort((a, b) => activity(b) - activity(a));
  const budget = { left: USE_ENTRIES_MAX };
  const read = sorted.slice(0, USE_THREADS_MAX).map((thread) => factsOf(thread, budget));
  return { threads: read, cut: sorted.length > USE_THREADS_MAX || budget.left <= 0, now };
}

// ----- a range of them --------------------------------------------------------------------------------------------

export type UseRange = 'last' | 'week' | 'all';
export const RANGE_WORDS: Record<UseRange, string> = { last: 'last session', week: '7 days', all: 'all' };
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** The conversations of a range: the last one at work, those of the last seven days (their marks and turns of those days), or all. */
export function inRange(use: HarnessUse, range: UseRange): ThreadFacts[] {
  if (range === 'all') return use.threads;
  if (range === 'last') {
    const newest = use.threads.reduce<ThreadFacts | null>((best, one) => (!best || one.last > best.last ? one : best), null);
    return newest ? [newest] : [];
  }
  const since = use.now - WEEK_MS;
  return use.threads
    .map((one) => ({ ...one, turns: one.turns.filter((turn) => turn.at >= since), uses: one.uses.filter((mark) => mark.at >= since), denied: one.denied.filter((at) => at >= since) }))
    .filter((one) => one.last >= since);
}

// ----- the count of each part -----------------------------------------------------------------------------------

/** How often a part was used in a range: a count with its verb, or "not in the record" with why. */
export type PartUse = { n: number; sessions: number; verb: string } | { none: true; why: string };

/** An MCP server's name as its tools are named (`mcp__<server>__…`): Claude Code puts `_` for what it cannot name. */
const serverKey = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');

const NOT_KEPT: Partial<Record<PlaceCat, string>> = {
  hooks: 'a hook firing is not in Mozel’s record',
  plugins: 'a plugin is counted by its parts, and the record does not say which plugin a part came from',
  permissions: 'the record does not say which settings refused a call',
};

/**
 * Each part's use in the given conversations, by its id (a sub-agent's by `agent:<id>`): skills loaded (a Skill call,
 * or `/name` typed), commands typed, MCP servers called, sub-agents started. Context files, rules and tools have no
 * count. A sub-agent with no start counted while calls without a type are in the range is "not in the record".
 */
export function partUses(view: PlaceView, threads: ReadonlyArray<ThreadFacts>): Map<string, PartUse> {
  const out = new Map<string, PartUse>();
  const marks = threads.flatMap((thread) => thread.uses.map((mark) => ({ ...mark, thread: thread.id })));
  const count = (pick: (mark: UseMark) => boolean, verb: string): PartUse => {
    const hits = marks.filter(pick);
    return { n: hits.length, sessions: new Set(hits.map((mark) => mark.thread)).size, verb };
  };
  const untyped = marks.filter((mark) => mark.kind === 'agent' && mark.name === null).length;
  const started = (name: string): PartUse => {
    const use = count((mark) => mark.kind === 'agent' && mark.name === name, 'started');
    return 'n' in use && use.n === 0 && untyped > 0 ? { none: true, why: `${untyped} ${untyped === 1 ? 'call' : 'calls'} in the record ${untyped === 1 ? 'does' : 'do'} not name ${untyped === 1 ? 'its' : 'their'} sub-agent` } : use;
  };
  for (const cluster of view.clusters) {
    for (const part of cluster.parts) {
      const kept = NOT_KEPT[cluster.id];
      if (kept) out.set(part.id, { none: true, why: kept });
      else if (cluster.id === 'skills' && view.at === 'lead') out.set(part.id, count((mark) => (mark.kind === 'skill' || mark.kind === 'slash') && mark.name === part.label, 'loaded'));
      else if (cluster.id === 'commands') out.set(part.id, count((mark) => mark.kind === 'slash' && `/${mark.name ?? ''}` === part.label, 'typed'));
      else if (cluster.id === 'servers') out.set(part.id, count((mark) => mark.kind === 'mcp' && mark.name !== null && serverKey(mark.name) === serverKey(part.label), 'called'));
      else if (cluster.id === 'prompt') out.set(part.id, started(part.label));
    }
  }
  for (const agent of view.agents) out.set(`agent:${agent.id}`, started(agent.name));
  return out;
}

/** "loaded 12× · 3 sessions", "never loaded", "not in the record". */
export function useWords(use: PartUse | undefined): string {
  if (!use) return '';
  if ('none' in use) return 'not in the record';
  if (use.n === 0) return `never ${use.verb}`;
  return `${use.verb} ${use.n === 1 ? 'once' : use.n === 2 ? 'twice' : `${use.n}×`} · ${use.sessions} ${use.sessions === 1 ? 'session' : 'sessions'}`;
}

/** The parts never used in the range (only those that can be counted), by id. */
export function neverUsed(uses: ReadonlyMap<string, PartUse>): string[] {
  return [...uses].filter(([, use]) => 'n' in use && use.n === 0).map(([id]) => id);
}

// ----- tokens -------------------------------------------------------------------------------------------------------

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

export interface TokenStats {
  sessions: number;
  turns: number;
  /** A conversation's tokens in and out (the median of their sums over its turns). */
  session: { input: number; output: number } | null;
  /** A turn's (the median). */
  turn: { input: number; output: number } | null;
  /** Of what went in, the share read from the cache (Claude Code reports it beside what went in; Codex within it). */
  cached: number | null;
  /** The largest context a conversation last reported, with its window. */
  context: { used: number; window: number } | null;
  first: number | null;
  last: number | null;
  /** Calls refused. */
  denied: number;
  /** Uses counted, by verb. */
  verbs: Array<{ verb: string; n: number }>;
}

/** The tokens and uses of the conversations of a range: only what their programs reported, nothing estimated. */
export function tokenStats(threads: ReadonlyArray<ThreadFacts>): TokenStats {
  const counted = threads.filter((one) => one.turns.length > 0);
  const turns = counted.flatMap((one) => one.turns);
  const sum = (list: ThreadFacts['turns'], key: 'input' | 'output' | 'cached'): number => list.reduce((total, turn) => total + turn[key], 0);
  const sessionIn = median(counted.map((one) => sum(one.turns, 'input')));
  const sessionOut = median(counted.map((one) => sum(one.turns, 'output')));
  const turnIn = median(turns.map((turn) => turn.input));
  const turnOut = median(turns.map((turn) => turn.output));
  // Claude Code reports what came from the cache beside what went in; Codex reports it as part of what went in.
  let cachedAll = 0;
  let inAll = 0;
  for (const one of counted) {
    const cached = sum(one.turns, 'cached');
    cachedAll += cached;
    inAll += one.driver === 'codex' ? sum(one.turns, 'input') : sum(one.turns, 'input') + cached;
  }
  const context = threads.reduce<{ used: number; window: number } | null>((best, one) => (one.context && one.context.window > 0 && (!best || one.context.used > best.used) ? one.context : best), null);
  const verbs: Record<string, number> = {};
  const VERB: Record<UseKind, string> = { skill: 'loaded', slash: 'typed', mcp: 'called', agent: 'started' };
  for (const one of threads) for (const mark of one.uses) verbs[VERB[mark.kind]] = (verbs[VERB[mark.kind]] ?? 0) + 1;
  return {
    sessions: threads.length,
    turns: turns.length,
    session: sessionIn === null || sessionOut === null ? null : { input: sessionIn, output: sessionOut },
    turn: turnIn === null || turnOut === null ? null : { input: turnIn, output: turnOut },
    cached: inAll > 0 && cachedAll > 0 ? cachedAll / inAll : null,
    context,
    first: threads.length > 0 ? Math.min(...threads.map((one) => one.first)) : null,
    last: threads.length > 0 ? Math.max(...threads.map((one) => one.last)) : null,
    denied: threads.reduce((total, one) => total + one.denied.length, 0),
    verbs: ['loaded', 'typed', 'called', 'started'].filter((verb) => (verbs[verb] ?? 0) > 0).map((verb) => ({ verb, n: verbs[verb]! })),
  };
}

/** "Nov 3", or "Nov 3–Nov 14": the days a range spans. */
export function dayWords(first: number | null, last: number | null): string {
  if (first === null || last === null) return '';
  const day = (at: number): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return day(first) === day(last) ? day(first) : `${day(first)}–${day(last)}`;
}
