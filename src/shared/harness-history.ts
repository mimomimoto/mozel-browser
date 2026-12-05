// The harness's history, on Agent setup (stage ③): the commits that changed the project's files of this agent's
// harness, read from git in main (main/harness-history.ts), each with the files it touched, the files there then and the tokens
// at start then (≈, the same estimate as now: the project's files as they stood, what lies outside the project as it is
// now). Who made a commit is said only where it can be told: an agent's trailer, or Mozel's record of an agent running
// `git commit` at that time. Pure: the paths, the log, the parts at a version, the periods between versions.

import type { AgentDriverId } from './agent.ts';
import type { PlaceCat, PlacePart, PlaceView } from './harness-place.ts';
import type { ThreadFacts } from './harness-use.ts';

/** The newest commits read at most. */
export const VERSIONS_MAX = 50;

export interface VersionFile {
  path: string;
  change: 'added' | 'modified' | 'deleted';
  /** Lines added and removed (null for a binary file). */
  plus: number | null;
  minus: number | null;
}

export type VersionWho = 'agent' | 'unknown';

export interface HarnessVersion {
  commit: string;
  short: string;
  /** The commit's time (epoch ms). */
  at: number;
  subject: string;
  author: string;
  who: VersionWho;
  /** What says who made it ("Co-authored-by: Claude …", or the conversation whose agent ran the commit); '' when unknown. */
  whyWho: string;
  files: VersionFile[];
  /** The harness's files there after this commit (relative to the project's root). */
  present: string[];
  /** Tokens at start then (≈). */
  tokens: number;
}

export interface HarnessHistory {
  root: string;
  /** Oldest first. */
  versions: HarnessVersion[];
  /** The working tree: its files of the harness, those changed and not committed, the tokens at start (the map's). */
  now: { present: string[]; changed: string[]; tokens: number };
  /** More commits touched these files than were read. */
  cut: boolean;
}

/** The paths git is asked about for an agent's harness in a project, relative to its root: `dirs` from the root ('') down to the working folder. */
export function harnessPathspecs(driver: AgentDriverId, program: string, dirs: readonly string[]): string[] {
  const at = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`);
  const out: string[] = [];
  const each = (...names: string[]): void => {
    for (const dir of dirs) for (const name of names) out.push(at(dir, name));
  };
  if (driver === 'claude') {
    each('CLAUDE.md', 'CLAUDE.local.md', '.claude');
    out.push('.mcp.json');
  } else if (driver === 'codex') {
    each('AGENTS.md', 'AGENTS.override.md', '.agents/skills');
    out.push('.codex');
  } else if (driver === 'acp' && program === 'gemini') {
    each('GEMINI.md', '.agents/skills');
    out.push('.gemini');
  } else if (driver === 'acp' && program === 'opencode') {
    each('AGENTS.md', 'CLAUDE.md', '.opencode', '.claude/skills', '.agents/skills');
    out.push('opencode.json', 'opencode.jsonc');
  }
  return [...new Set(out)];
}

const base = (file: string): string => file.split('/').pop() ?? file;

/** How a file of the harness counts at start: its whole text (an instruction file), its head only (a skill), or not at all. */
export function countedAs(driver: AgentDriverId, file: string): 'text' | 'head' | null {
  if (/(^|\/)(\.claude|\.agents|\.opencode|\.gemini)\/skills\/[^/]+\/SKILL\.md$/.test(file)) return 'head';
  const name = base(file);
  if (driver === 'claude') return name === 'CLAUDE.md' || name === 'CLAUDE.local.md' || /(^|\/)\.claude\/rules\/.+\.md$/.test(file) ? 'text' : null;
  if (driver === 'codex') return name === 'AGENTS.md' || name === 'AGENTS.override.md' ? 'text' : null;
  return name === 'GEMINI.md' || name === 'AGENTS.md' || name === 'CLAUDE.md' ? 'text' : null;
}

/** A SKILL.md's head: what a session reads of a skill at start. */
export function headText(text: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
}

/** One commit as `git log` printed it (the format of main/harness-history.ts, with --numstat --summary --no-renames). */
export interface LoggedCommit {
  commit: string;
  at: number;
  author: string;
  subject: string;
  trailers: string[];
  files: VersionFile[];
}

/**
 * `git log --format=%x1e%H%x1f%ct%x1f%an%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d) --numstat
 * --summary --no-renames` read into commits: the files each touched with their lines, added and deleted ones from the summary.
 */
export function logFrom(text: string): LoggedCommit[] {
  const out: LoggedCommit[] = [];
  for (const block of text.split('\x1e')) {
    if (block.trim() === '') continue;
    const newline = block.indexOf('\n');
    const head = (newline < 0 ? block : block.slice(0, newline)).split('\x1f');
    const [commit = '', ct = '', author = '', subject = '', trailers = ''] = head;
    if (!/^[0-9a-f]{40,64}$/.test(commit)) continue;
    const files = new Map<string, VersionFile>();
    const created = new Set<string>();
    const deleted = new Set<string>();
    for (const line of (newline < 0 ? '' : block.slice(newline + 1)).split('\n')) {
      const stat = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (stat) {
        files.set(stat[3]!, { path: stat[3]!, change: 'modified', plus: stat[1] === '-' ? null : Number(stat[1]), minus: stat[2] === '-' ? null : Number(stat[2]) });
        continue;
      }
      const summary = /^ (create|delete) mode \d+ (.+)$/.exec(line);
      if (summary) (summary[1] === 'create' ? created : deleted).add(summary[2]!);
    }
    for (const file of files.values()) file.change = created.has(file.path) ? 'added' : deleted.has(file.path) ? 'deleted' : 'modified';
    out.push({
      commit,
      at: Number(ct) * 1000,
      author: author.slice(0, 120),
      subject: subject.slice(0, 300),
      trailers: trailers
        .split('\x1d')
        .map((one) => one.trim())
        .filter(Boolean)
        .slice(0, 10),
      files: [...files.values()].slice(0, 200),
    });
  }
  return out;
}

const AGENT_NAMES = /\b(claude|anthropic|codex|openai|chatgpt|gemini|opencode|copilot|cursor|devin|aider)\b/i;

/** When an agent of the project ran `git commit` (Mozel's record of its commands), with the conversation's title. */
export interface CommitRun {
  from: number;
  to: number;
  title: string;
}

/** Who made a commit, where it can be told; never guessed. */
export function whoOf(trailers: readonly string[], at: number, runs: readonly CommitRun[]): { who: VersionWho; why: string } {
  const named = trailers.find((one) => AGENT_NAMES.test(one));
  if (named) return { who: 'agent', why: `Co-authored-by: ${named}` };
  // Git keeps a commit's time in whole seconds.
  const run = runs.find((one) => at >= Math.floor(one.from / 1000) * 1000 - 1000 && at <= one.to + 1000);
  if (run) return { who: 'agent', why: `an agent ran git commit in “${run.title}”` };
  return { who: 'unknown', why: '' };
}

/** Commands of Mozel's record that commit: `git commit …`, `git -C dir commit …`, among others joined with && or ;. */
export function commitsGit(command: string): boolean {
  return /(^|[;&|(]\s*)git(\s+-[Cc]\s+\S+|\s+--[\w-]+(=\S+)?)*\s+commit\b/.test(command.trim());
}

// ----- the picture at a version ------------------------------------------------------------------------------------

/** A file that was a part then and is gone now: drawn as a ghost in its cluster. */
export interface GhostPart {
  id: string;
  label: string;
  cat: PlaceCat | 'agents';
  path: string;
}

/** A part's file relative to the project's root, or null when it lies outside it. */
export function relativeTo(root: string, file: string | null): string | null {
  if (!file) return null;
  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : null;
}

/** A file of the harness as a part: its cluster and name, for a ghost (null: a file that is no part by itself, a settings file). */
export function partOfFile(file: string): { cat: PlaceCat | 'agents'; label: string } | null {
  const name = base(file);
  const skill = /(^|\/)[^/]*\/?skills\/([^/]+)\/SKILL\.md$/.exec(file);
  if (skill) return { cat: 'skills', label: skill[2]! };
  if (/(^|\/)\.(claude|opencode)\/agents\/.+\.md$/.test(file)) return { cat: 'agents', label: name.replace(/\.md$/, '') };
  if (/(^|\/)\.claude\/commands\/.+\.md$/.test(file)) return { cat: 'commands', label: `/${name.replace(/\.md$/, '')}` };
  if (/^(CLAUDE|CLAUDE\.local|AGENTS|AGENTS\.override|GEMINI)\.md$/.test(name) || /(^|\/)\.claude\/rules\/.+\.md$/.test(file)) {
    const parts = file.split('/');
    return { cat: 'context', label: parts.length > 1 ? parts.slice(-2).join('/') : name };
  }
  return null;
}

/**
 * The harness as it stood at a version: the parts whose file is in the project absent where their file was not there
 * then; the files there then and gone now as ghosts; the parts whose file that version touched, marked. A part outside
 * the project (yours, Mozel's, a plugin) stands as it is now: its history is not in the project's git.
 */
export function partsAt(view: PlaceView, history: HarnessHistory, index: number): { view: PlaceView; ghosts: GhostPart[]; changed: Set<string>; added: Set<string> } {
  const version = history.versions[index]!;
  const then = new Set(version.present);
  const now = new Set(history.now.present);
  const touched = new Map(version.files.map((file) => [file.path, file.change]));
  const there = (file: string | null): boolean => {
    const rel = relativeTo(history.root, file);
    return rel === null || then.has(rel);
  };
  const changed = new Set<string>();
  const added = new Set<string>();
  const keep = (part: PlacePart): boolean => {
    const rel = relativeTo(history.root, part.path);
    if (rel !== null && touched.has(rel)) (touched.get(rel) === 'added' ? added : changed).add(part.id);
    return there(part.path);
  };
  // A file of the project weighed what it held then, which is not read here part by part: its figure is left out (the
  // version's whole figure is the face's), and so is each cluster's.
  const clusters = view.clusters
    .map((cluster) => ({ ...cluster, tokens: null, parts: cluster.parts.filter(keep).map((part) => (relativeTo(history.root, part.path) !== null ? { ...part, tokens: null } : part)) }))
    .filter((cluster) => cluster.parts.length > 0);
  const agents = view.agents.filter((agent) => {
    const rel = relativeTo(history.root, agent.path);
    if (rel !== null && touched.has(rel)) (touched.get(rel) === 'added' ? added : changed).add(`agent:${agent.id}`);
    return there(agent.path);
  });
  const ghosts: GhostPart[] = [];
  for (const file of version.present) {
    if (now.has(file)) continue;
    const part = partOfFile(file);
    if (part) ghosts.push({ id: `ghost:${file}`, label: part.label, cat: part.cat, path: file });
  }
  return { view: { ...view, tokens: version.tokens, clusters, agents }, ghosts, changed, added };
}

/** The time a version held: from its commit to the next one (or now). */
export function periodOf(history: HarnessHistory, index: number, now: number): { from: number; to: number } {
  return { from: history.versions[index]!.at, to: history.versions[index + 1]?.at ?? now };
}

/** The conversations that began in a period (their first moment), with their marks and turns. */
export function threadsIn(threads: readonly ThreadFacts[], from: number, to: number): ThreadFacts[] {
  return threads.filter((one) => one.first >= from && one.first < to);
}

/** Sessions after a version needed for a verdict on it. */
export const VERDICT_SESSIONS = 4;

/** Two periods side by side: the version's, and the one since the newest version (the harness as it is now). */
export interface VersionCompare {
  tokens: { then: number; now: number };
  sessions: { then: number; now: number };
  /** Median tokens in per session (as the programs reported them); null without a session. */
  input: { then: number | null; now: number | null };
  /** Uses per session, by verb ("loaded", "called", "started", "typed"). */
  perSession: Array<{ verb: string; then: number | null; now: number | null }>;
  /** Said only with `VERDICT_SESSIONS` sessions or more in both: lighter, heavier or about the same per session; else few. */
  verdict: 'lighter' | 'heavier' | 'same' | 'few';
}

const medianOf = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** A version compared with now, from the sessions that began while each stood (Mozel's record). */
export function compareWithNow(history: HarnessHistory, index: number, threads: readonly ThreadFacts[], now: number): VersionCompare {
  const last = history.versions.length - 1;
  const mine = periodOf(history, index, now);
  // Now's sessions are those since the newest version; the newest version compared with now has none of its own.
  const latest = index === last ? { from: now, to: now } : periodOf(history, last, now);
  const then = threadsIn(threads, mine.from, mine.to);
  const since = threadsIn(threads, latest.from, latest.to);
  const input = (list: ThreadFacts[]): number | null => medianOf(list.filter((one) => one.turns.length > 0).map((one) => one.turns.reduce((sum, turn) => sum + turn.input, 0)));
  const VERB = { skill: 'loaded', slash: 'typed', mcp: 'called', agent: 'started' } as const;
  const per = (list: ThreadFacts[], verb: string): number | null => (list.length === 0 ? null : list.reduce((sum, one) => sum + one.uses.filter((mark) => VERB[mark.kind] === verb).length, 0) / list.length);
  const verbs = ['loaded', 'typed', 'called', 'started'].filter((verb) => [...then, ...since].some((one) => one.uses.some((mark) => VERB[mark.kind] === verb)));
  const a = input(then);
  const b = input(since);
  let verdict: VersionCompare['verdict'] = 'few';
  if (then.length >= VERDICT_SESSIONS && since.length >= VERDICT_SESSIONS && a !== null && b !== null && a > 0) verdict = b < a * 0.95 ? 'lighter' : b > a * 1.05 ? 'heavier' : 'same';
  return {
    tokens: { then: history.versions[index]!.tokens, now: history.now.tokens },
    sessions: { then: then.length, now: since.length },
    input: { then: a, now: b },
    perSession: verbs.map((verb) => ({ verb, then: per(then, verb), now: per(since, verb) })),
    verdict,
  };
}

/**
 * The time the band spans: from the first version to now (or the last session), at least a day, so that a history made
 * today still stands across the band with now at its right end (else a fresh project's one version and "now" are drawn
 * on one spot, their dates over each other).
 */
export function bandSpan(first: number, now: number, sessions: readonly number[]): { start: number; end: number } {
  const DAY = 24 * 60 * 60 * 1000;
  return { start: first, end: Math.max(now, ...sessions, first + DAY) };
}
