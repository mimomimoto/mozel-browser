// A project's score: one line per conversation over time. What each turn was asked, how long it
// took, what it changed and ran, and how it ended, counted from the stored conversation (its turns
// and entries), nothing made up. A model-written summary, when stored, appears beside these facts
// and never replaces them. The renderer draws from this (components/score.ts), including the time
// scale, which folds stretches in which nobody worked.

import { countDiff, titleFromPrompt, type AgentThread, type AgentTurn, type ToolEntry } from './agent.ts';

interface ScoreFile {
  path: string;
  added: number;
  removed: number;
}

/** A command a turn ran to completion: what it was, whether it succeeded, and when it ended. */
interface ScoreRun {
  command: string;
  ok: boolean;
  at: number;
  /** How it failed, in a word or two ("exit 1", "not allowed"); '' on success. */
  says: string;
}

/** A light model's note on a turn, asked of the conversation's own agent (main/score-notes.ts): a short heading and one sentence. Shown beside the counted facts, with the model's name. */
export interface ScoreNote {
  title: string;
  did: string;
  by: string;
}

export interface ScoreTurn {
  id: string;
  startedAt: number;
  /** When it ended; null while running. */
  endedAt: number | null;
  status: AgentTurn['status'];
  /** A short heading from what was asked; '' when the turn started without words (a continuation). */
  title: string;
  /** What was asked, truncated to a few lines. */
  you: string;
  /** Sent by Mozel, not typed (a goal, a report, a review): the row is drawn quieter. */
  origin: string | null;
  /** The agent's last words in the turn, truncated; '' while it has said nothing. */
  said: string;
  files: ScoreFile[];
  runs: ScoreRun[];
  /** Tokens in and out as the provider reported them; null when it did not. */
  tokens: number | null;
  /** The files can be restored to their state before this turn (a checkpoint was made then). */
  checkpoint: boolean;
  /** A light model's note, when there is one; null until then, and when summaries are off. */
  note: ScoreNote | null;
}

/** A conversation's state before it was rewound to an earlier turn: set aside whole, kept for a week, and restorable from the score as its own conversation. `turns` are the removed ones (the first is the rewind point). */
export interface ScoreAside {
  id: string;
  /** When it was rewound. */
  at: number;
  /** Kept until this time. */
  until: number;
  /** The files were rewound with it. */
  files: boolean;
  turns: ScoreTurn[];
}

/** How long a rewound conversation is kept. */
export const ASIDE_KEPT_MS = 7 * 24 * 60 * 60_000;

export interface ScoreLine {
  threadId: string;
  title: string;
  /** Its working folder: file paths are made relative to it (two worktrees of one repository hold the same files). */
  cwd: string;
  createdAt: number;
  presetId: string;
  status: AgentThread['status'];
  turns: ScoreTurn[];
  /** Since when a request has waited for the user; null when none does. */
  waitsSince: number | null;
  /** Messages queued behind the running turn: the first line of each. */
  queued: string[];
  unseen: boolean;
  /** Its states before rewinds, newest first; main fills this in (the engine keeps them). */
  asides: ScoreAside[];
}

// ----- the commit track: commits beside the timeline -----

/** A commit beside the score: made by the named conversation's turn, or by nobody the score can name (null). */
export interface ScoreCommit {
  sha: string;
  at: number;
  subject: string;
  threadId: string | null;
  turnId: string | null;
}

/** Git stores a commit's time in whole seconds: it may read up to a second before the command that made it ended. */
export const COMMIT_SLACK_MS = 1_000;
/** The longest a committing command is assumed to run: a commit more than this before its end is not its. */
export const COMMIT_COMMAND_MAX_MS = 60_000;

/** A command that makes commits (git commit, merge, cherry-pick, rebase, revert, am, pull), with git's subcommand after `git` and its global options (`-C dir`, `-c key=value`, `--no-pager`). */
const COMMITS = /\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+(?:commit|merge|cherry-pick|rebase|revert|am|pull)\b/;
/** Whether a command makes commits (the same test the commit track uses to find owners). */
export function makesCommits(command: string): boolean {
  return COMMITS.test(command);
}

/**
 * A commit's owner: the turn of a conversation working in the commit's folder that ran a committing
 * command at the time (ending at most a second before the commit's time, as git rounds it, and at
 * most a minute after), when exactly one did. Else nobody (the user, another program). Time alone is
 * not enough: a user committing by hand while an agent works in the same checkout is not the agent.
 * Never a guess between two.
 */
export function commitOwner(at: number, lines: ReadonlyArray<Pick<ScoreLine, 'threadId' | 'turns'>>, now: number): { threadId: string; turnId: string } | null {
  const found: Array<{ threadId: string; turnId: string }> = [];
  for (const line of lines) {
    const turn = line.turns.find((one) => one.startedAt - COMMIT_SLACK_MS <= at && at <= (one.endedAt ?? now) + COMMIT_SLACK_MS && one.runs.some((run) => COMMITS.test(run.command) && run.at - COMMIT_COMMAND_MAX_MS - COMMIT_SLACK_MS <= at && at <= run.at + COMMIT_SLACK_MS));
    if (turn) found.push({ threadId: line.threadId, turnId: turn.id });
  }
  return found.length === 1 ? found[0]! : null;
}

const ORIGIN_SAYS: Record<string, string> = { parent: 'Its lead said', teammate: 'A teammate said', goal: 'On towards the goal', report: 'A task reported', review: 'A second opinion', resume: 'Going on after Mozel closed', beat: 'Came again', compact: 'Made shorter' };

const YOU_MAX = 280;
const SAID_MAX = 320;
const RUN_MAX = 80;
const FILES_MAX = 12;
const RUNS_MAX = 12;

/** A line or two of a longer text: its non-blank lines joined, cut at a word. */
function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

function runOf(entry: ToolEntry): ScoreRun | null {
  if (entry.status === 'running') return null;
  const ok = entry.status === 'done' && (entry.exitCode === null || entry.exitCode === 0);
  const says = ok ? '' : entry.status === 'denied' ? 'not allowed' : entry.exitCode !== null && entry.exitCode !== 0 ? `exit ${entry.exitCode}` : 'failed';
  return { command: cut(entry.detail.trim() !== '' ? entry.detail : entry.title, RUN_MAX), ok, at: entry.endedAt ?? entry.startedAt, says };
}

/** One turn as the score shows it. `entries` are the turn's own, in stored order. */
function scoreTurn(turn: AgentTurn, entries: AgentThread['entries']): ScoreTurn {
  const files = new Map<string, ScoreFile>();
  const runs: ScoreRun[] = [];
  let you = '';
  let origin: string | null = null;
  let asked = false;
  let said = '';
  for (const entry of entries) {
    if (entry.kind === 'user') {
      // The heading comes from the turn's first words, not from messages sent while it ran.
      if (!asked) {
        asked = true;
        you = entry.text;
        origin = entry.origin ?? null;
      }
    } else if (entry.kind === 'text') {
      if (entry.parent === null && entry.text.trim() !== '') said = entry.text;
    } else if (entry.kind === 'tool') {
      if (entry.tool === 'edit' && entry.path !== null && entry.status !== 'denied' && entry.status !== 'failed') {
        const counted = countDiff(entry.diff);
        const had = files.get(entry.path) ?? { path: entry.path, added: 0, removed: 0 };
        files.set(entry.path, { path: entry.path, added: had.added + counted.added, removed: had.removed + counted.removed });
      } else if (entry.tool === 'command') {
        const run = runOf(entry);
        if (run) runs.push(run);
      }
    }
  }
  return {
    id: turn.id,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    status: turn.status,
    // Mozel's own prompts are long and always the same: the heading is their purpose.
    title: origin !== null ? (ORIGIN_SAYS[origin] ?? 'Went on') : you.trim() === '' ? '' : titleFromPrompt(you, 40),
    you: cut(you, YOU_MAX),
    origin,
    said: cut(said, SAID_MAX),
    files: [...files.values()].slice(0, FILES_MAX),
    runs: runs.slice(-RUNS_MAX),
    tokens: turn.usage ? turn.usage.input + turn.usage.output : null,
    checkpoint: turn.before !== null,
    note: null,
  };
}

export function scoreTurns(thread: Pick<AgentThread, 'turns' | 'entries'>): ScoreTurn[] {
  const byTurn = new Map<string, AgentThread['entries']>();
  for (const entry of thread.entries) {
    const list = byTurn.get(entry.turn);
    if (list) list.push(entry);
    else byTurn.set(entry.turn, [entry]);
  }
  return thread.turns.map((turn) => scoreTurn(turn, byTurn.get(turn.id) ?? []));
}

export function scoreLine(thread: AgentThread): ScoreLine {
  return {
    threadId: thread.id,
    title: thread.title,
    cwd: thread.cwd,
    createdAt: thread.createdAt,
    presetId: thread.presetId,
    status: thread.status,
    turns: scoreTurns(thread),
    waitsSince: thread.requests[0]?.at ?? null,
    queued: thread.queue.map((message) => titleFromPrompt(message.text, 40)),
    unseen: thread.unseen,
    asides: [],
  };
}

// ----- ties: two conversations changed the same file -----

/** A turn changed a file that another conversation's turn had changed before it. */
interface ScoreTie {
  /** The file, relative to each one's working folder. */
  path: string;
  /** How many files the two turns share. */
  files: number;
  from: { threadId: string; turnId: string };
  to: { threadId: string; turnId: string };
}

/** Maximum distance between tied turns: older work on the same file is history, not a collision. */
const TIE_WITHIN_MS = 24 * 60 * 60_000;

/**
 * Ties among lines: each turn that changed files is tied to the last turn of each other conversation
 * that changed one of them before it, within a day. Paths are compared relative to each working
 * folder, so two worktrees of one repository meet on the same file. A turn present in both
 * conversations (one is a branch of the other) ties nothing: it is the same work.
 */
export function scoreTies(lines: readonly ScoreLine[]): ScoreTie[] {
  const changes: Array<{ path: string; threadId: string; turnId: string; at: number }> = [];
  // A branch, or a restored conversation, holds the turns of its origin: those are its own past.
  const own = new Map(lines.map((line) => [line.threadId, new Set(line.turns.map((turn) => turn.id))]));
  for (const line of lines) {
    const root = line.cwd.endsWith('/') ? line.cwd : `${line.cwd}/`;
    for (const turn of line.turns) for (const file of turn.files) changes.push({ path: file.path.startsWith(root) ? file.path.slice(root.length) : file.path, threadId: line.threadId, turnId: turn.id, at: turn.startedAt });
  }
  changes.sort((a, b) => a.at - b.at);
  const ties = new Map<string, ScoreTie>();
  /** The last change of each file, per conversation. */
  const last = new Map<string, Map<string, { turnId: string; at: number }>>();
  for (const change of changes) {
    const others = last.get(change.path) ?? new Map<string, { turnId: string; at: number }>();
    for (const [threadId, before] of others) {
      if (threadId === change.threadId || change.at - before.at > TIE_WITHIN_MS || own.get(change.threadId)?.has(before.turnId)) continue;
      const key = `${threadId}:${before.turnId}>${change.threadId}:${change.turnId}`;
      const tie = ties.get(key);
      if (tie) tie.files += 1;
      else ties.set(key, { path: change.path, files: 1, from: { threadId, turnId: before.turnId }, to: { threadId: change.threadId, turnId: change.turnId } });
    }
    others.set(change.threadId, { turnId: change.turnId, at: change.at });
    last.set(change.path, others);
  }
  return [...ties.values()];
}

/** Whether a turn matches a search: a file name, or a word of its heading, summary, prompt, answer or commands. */
export function turnMatches(turn: ScoreTurn, needle: string): boolean {
  const want = needle.trim().toLowerCase();
  if (want === '') return true;
  const hay = [turn.title, turn.note?.title ?? '', turn.note?.did ?? '', turn.you, turn.said, ...turn.files.map((file) => file.path), ...turn.runs.map((run) => run.command)];
  return hay.some((text) => text.toLowerCase().includes(want));
}

// ----- notes a light model writes on a turn -----

/** The answer format (JSON Schema), one entry per turn. */
export const NOTES_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['turns'],
  properties: {
    turns: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'did'],
        properties: { id: { type: 'string' }, title: { type: 'string' }, did: { type: 'string' } },
      },
    },
  },
} as const;

const NOTE_TITLE_MAX = 60;
const NOTE_DID_MAX = 240;
/** How many turns one request covers: the newest without notes. */
export const NOTES_AT_ONCE = 6;

/** A turn worth a note: it ended, and it said or did something. */
export function noteworthy(turn: ScoreTurn): boolean {
  return turn.endedAt !== null && (turn.said !== '' || turn.files.length > 0 || turn.runs.length > 0);
}

/**
 * The prompt: for each turn a heading and one sentence, from the given material only. The material
 * is what the score already holds (the user's words and the agent's last, truncated; files with
 * counts; commands with outcomes), so no more of the conversation leaves than a card shows.
 */
export function notesPrompt(turns: readonly ScoreTurn[]): string {
  const parts = turns.map((turn) => {
    const files = turn.files.map((file) => `  - ${file.path} (+${file.added} −${file.removed})`).join('\n');
    const runs = turn.runs.map((run) => `  - ${run.command}: ${run.ok ? 'went well' : run.says}`).join('\n');
    return [
      `=== turn ${turn.id}`,
      `ended: ${turn.status}`,
      `the user asked: ${turn.you === '' ? '(nothing in words: the agent went on)' : turn.you}`,
      `the agent said last: ${turn.said === '' ? '(nothing)' : turn.said}`,
      `files changed:${files === '' ? ' none' : `\n${files}`}`,
      `commands run:${runs === '' ? ' none' : `\n${runs}`}`,
    ].join('\n');
  });
  return [
    'Below are turns of a conversation between a person and a coding agent, each as a short record.',
    'For every turn write two things, from the record alone:',
    '- "title": what the turn was for, in at most six words, as a heading (no full stop, no quotes).',
    '- "did": one sentence of at most 24 words on what the agent did and how it ended. Facts only: name what failed where something did, and claim nothing the record does not show.',
    'Write in the language the person wrote in. Read no files and run nothing: the records are all there is.',
    'Answer with {"turns": [{"id": "<the turn’s id as given>", "title": "…", "did": "…"}]}, one entry for every turn below.',
    '',
    ...parts,
  ].join('\n');
}

/** The agent's answer as notes by turn: only for the turns asked about, each truncated. A string says why there are none. */
export function notesFrom(value: unknown, asked: ReadonlySet<string>): Map<string, { title: string; did: string }> | string {
  const list = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)['turns'] : null;
  if (!Array.isArray(list)) return 'The agent gave no summaries in their shape.';
  const notes = new Map<string, { title: string; did: string }>();
  for (const one of list) {
    if (!one || typeof one !== 'object') continue;
    const record = one as Record<string, unknown>;
    const id = record['id'];
    const title = typeof record['title'] === 'string' ? cut(record['title'], NOTE_TITLE_MAX).replace(/[.。]$/, '') : '';
    const did = typeof record['did'] === 'string' ? cut(record['did'], NOTE_DID_MAX) : '';
    if (typeof id !== 'string' || !asked.has(id) || notes.has(id) || title === '' || did === '') continue;
    notes.set(id, { title, did });
  }
  return notes.size === 0 ? 'The agent summarised none of the turns it was asked about.' : notes;
}

/** The lightest model an agent lists, by name: each maker's small tier says so in its name (Haiku, mini, nano, Flash, Lite). Null when none does; the conversation's own model is used then. */
export function lightModel(models: ReadonlyArray<{ id: string; name: string }>): string | null {
  // Whole words only: "mini" is not the end of "Gemini".
  const tiers = ['haiku', 'mini', 'flash[- ]?lite', 'flash', 'nano', 'lite', 'small'].map((word) => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i'));
  for (const tier of tiers) {
    const found = models.find((model) => tier.test(model.id) || tier.test(model.name));
    if (found) return found.id;
  }
  return null;
}

// ----- the time scale: quiet stretches folded -----

/** A stretch of the scale: time with work (`from` to `to`, at one pace), with the quiet before it folded. */
interface ScoreSpan {
  from: number;
  to: number;
  /** Where the stretch begins on the scale, in pixels. */
  x: number;
  /** Quiet time before it (ms); 0 for the first. */
  quietBefore: number;
}

export interface ScoreScale {
  spans: ScoreSpan[];
  /** Pixels per minute inside a stretch. */
  pace: number;
  /** Width of a fold, in pixels. */
  fold: number;
  width: number;
}

/** Quiet shorter than this is drawn as is; longer quiet is folded. */
const QUIET_FOLDS_AFTER = 20 * 60_000;
const SPAN_PAD = 4 * 60_000;
const FOLD_WIDTH = 28;

/**
 * The scale for a set of lines: the stretches in which a turn ran (padded a little, merged where they
 * touch), up to `now`, with room after `now`. Quiet longer than twenty minutes between stretches
 * folds into a narrow mark; inside a stretch time runs at one pace, so a length is a duration. It
 * starts where the work started, so a young project grows from the left edge and nothing is drawn
 * before the first line or past now. Once wider than the room, the band follows now at its right.
 */
export function scoreScale(lines: readonly ScoreLine[], now: number, pace: number, ahead = 6 * 60_000): ScoreScale {
  const busy: Array<[number, number]> = [];
  for (const line of lines) {
    for (const turn of line.turns) busy.push([turn.startedAt - SPAN_PAD, (turn.endedAt ?? now) + SPAN_PAD]);
    if (line.waitsSince !== null) busy.push([line.waitsSince - SPAN_PAD, now]);
  }
  // The last stretch always reaches now, where the user acts. It starts ten minutes before now, or
  // where the work started when all of it is younger (nothing is drawn before the first line).
  const earliest = busy.reduce((first, [from]) => Math.min(first, from), now - SPAN_PAD);
  busy.push([Math.max(now - 10 * 60_000, earliest), now + ahead]);
  busy.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [from, to] of busy) {
    const last = merged[merged.length - 1];
    if (last && from - last[1] <= QUIET_FOLDS_AFTER) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const final = merged[merged.length - 1]!;
  final[1] = Math.max(final[1], now + ahead);
  const spans: ScoreSpan[] = [];
  let x = 0;
  merged.forEach(([from, to], index) => {
    const quietBefore = index === 0 ? 0 : from - merged[index - 1]![1];
    if (index > 0) x += FOLD_WIDTH;
    spans.push({ from, to, x, quietBefore });
    x += ((to - from) / 60_000) * pace;
  });
  return { spans, pace, fold: FOLD_WIDTH, width: Math.ceil(x) };
}

/** A time's position on the scale, in pixels. A time inside a fold sits at the fold's middle; one before the first stretch at 0. */
export function scoreX(scale: ScoreScale, time: number): number {
  let before: ScoreSpan | null = null;
  for (const span of scale.spans) {
    if (time < span.from) return before ? span.x - scale.fold / 2 : 0;
    if (time <= span.to) return span.x + ((time - span.from) / 60_000) * scale.pace;
    before = span;
  }
  return scale.width;
}

/**
 * Places one line's bars (in time order, each from `from` to `to` in pixels) so none overlap: each
 * keeps at least `least` pixels and `gap` from its neighbours. A bar that would reach into the next
 * is shortened first; one already at minimum length shifts left, so the newest bar stays at its true
 * time. Where the scale's start blocks that, bars shift right instead.
 */
export function scorePlaces(bars: ReadonlyArray<{ from: number; to: number }>, least = 6, gap = 2): Array<{ left: number; width: number }> {
  const places = bars.map((bar) => ({ left: Math.min(bar.from, bar.to), width: Math.max(least, bar.to - bar.from) }));
  for (let at = places.length - 2; at >= 0; at -= 1) {
    const place = places[at]!;
    const edge = places[at + 1]!.left - gap;
    if (place.left + place.width <= edge) continue;
    place.width = Math.max(least, edge - place.left);
    if (place.left + place.width > edge) place.left = edge - place.width;
  }
  places.forEach((place, at) => {
    const least0 = at === 0 ? 0 : places[at - 1]!.left + places[at - 1]!.width + gap;
    if (place.left < least0) place.left = least0;
  });
  return places;
}

/** A fold's label for a quiet stretch: "25m quiet", "4h 20m quiet", "2d quiet". */
export function quietWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m quiet`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours}h quiet` : `${hours}h ${minutes % 60}m quiet`;
  return `${Math.round(hours / 24)}d quiet`;
}

/** How long an ended turn counts as recent: its bar keeps its lead's mark, paler, this long; the lead's mark is held as long (renderer/lib/team-hue.ts). */
export const RECENT_MS = 20 * 60_000;

/** A turn bar's classes: its status, and `recent` when it ended less than RECENT_MS ago. */
export function turnBarClass(turn: Pick<ScoreTurn, 'status' | 'endedAt'>, now: number): string {
  const recent = turn.endedAt !== null && now - turn.endedAt >= 0 && now - turn.endedAt < RECENT_MS;
  return `${turn.status}${recent ? ' recent' : ''}`;
}

export function tookWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 === 0 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
