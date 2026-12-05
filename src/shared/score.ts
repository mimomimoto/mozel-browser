// A project's score: one line a conversation, through time. What a turn
// was asked, how long it took, what it changed and ran, and how it ended, read from the conversation as it is kept
// (its turns and entries): counted, nothing made up. A summary written by a model, where one is kept, rides beside
// these facts and never replaces them. The renderer draws from this (components/score.ts), and so does the scale of
// time: stretches in which nobody worked are folded.

import { countDiff, titleFromPrompt, type AgentThread, type AgentTurn, type ToolEntry } from './agent.ts';

export interface ScoreFile {
  path: string;
  added: number;
  removed: number;
}

/** A command a turn ran to its end: what it was, whether it went well, and when it ended. */
export interface ScoreRun {
  command: string;
  ok: boolean;
  at: number;
  /** How it went wrong, in a word or two ("exit 1", "not allowed"); '' when it went well. */
  says: string;
}

/**
 * What a light model wrote of a turn, asked of the conversation's own agent (main/score-notes.ts): a heading of a few
 * words and one sentence of what was done. It stands beside the counted facts, with the name of the model that wrote it.
 */
export interface ScoreNote {
  title: string;
  did: string;
  by: string;
}

export interface ScoreTurn {
  id: string;
  startedAt: number;
  /** When it ended; null while it runs. */
  endedAt: number | null;
  status: AgentTurn['status'];
  /** A heading of a few words, from what was asked; '' when the turn began without words (it was gone on with). */
  title: string;
  /** What was asked, cut to a few lines. */
  you: string;
  /** Said by Mozel and not typed (a goal, a report, a review): the row is drawn quieter. */
  origin: string | null;
  /** The agent's own last words of the turn, cut; '' while it has said nothing. */
  said: string;
  files: ScoreFile[];
  runs: ScoreRun[];
  /** Tokens in and out as the provider reported them; null where it did not. */
  tokens: number | null;
  /** The files can go back to how they stood before this turn (a checkpoint was made then). */
  checkpoint: boolean;
  /** What a light model wrote of it, where it has; null until then, and where summaries are off. */
  note: ScoreNote | null;
}

/**
 * What a conversation was before it went back to an earlier turn: put aside whole, kept for a week, and brought back
 * from the score as a conversation of its own. `turns` are the ones that went (the first of them is where it went back to).
 */
export interface ScoreAside {
  id: string;
  /** When it went back. */
  at: number;
  /** Until when it is kept. */
  until: number;
  /** The files went back with it. */
  files: boolean;
  turns: ScoreTurn[];
}

/** How long what was put aside is kept. */
export const ASIDE_KEPT_MS = 7 * 24 * 60 * 60_000;

export interface ScoreLine {
  threadId: string;
  title: string;
  /** Where it works: what its files' paths are told apart from (two worktrees of one repository hold the same files). */
  cwd: string;
  createdAt: number;
  presetId: string;
  status: AgentThread['status'];
  turns: ScoreTurn[];
  /** Since when a request waits for the user; null when none does. */
  waitsSince: number | null;
  /** What waits behind the turn that runs: the first line of each queued message. */
  queued: string[];
  unseen: boolean;
  /** What it was before it went back, newest first; main fills it in (the engine keeps them). */
  asides: ScoreAside[];
}

/** What a turn was for when Mozel began it and not the user's own words, as the conversation says it. */
// ----- the commit track: commits beside the timeline, linked to it ---------------------------------------------------

/** A commit beside the score: made by the turn of the conversation named, or by nobody the score can name (null). */
export interface ScoreCommit {
  sha: string;
  at: number;
  subject: string;
  threadId: string | null;
  turnId: string | null;
}

/** Git keeps a commit's time in whole seconds: it may read up to a second before the command that made it ended. */
export const COMMIT_SLACK_MS = 1_000;
/** The longest a command that commits is taken to run: a commit more than this before its end is not its. */
export const COMMIT_COMMAND_MAX_MS = 60_000;

/** A command that makes commits (git commit, merge, cherry-pick, rebase, revert, am, pull). */
/** (Git's subcommand in its place: after `git` and git's own options, `-C dir`, `-c key=value`, `--no-pager`.) */
const COMMITS = /\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+(?:commit|merge|cherry-pick|rebase|revert|am|pull)\b/;
/** Whether a command makes commits (the same reading the commit track's owners are found by). */
export function makesCommits(command: string): boolean {
  return COMMITS.test(command);
}

/**
 * Whose a commit is: the turn, of a conversation that works in the folder it was made in, that ran a command which
 * makes commits while it was made (the command ended at most a second before the commit's time, as git rounds it, and
 * at most a minute after), when exactly one did; else nobody's (the user's own,
 * another program's). Not the time alone: a user who commits by hand while an agent works in the same checkout is not
 * the agent. Never a guess between two.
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

/** A line or two of a longer text: its blank-free lines joined, cut at a word. */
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

/** One turn as the score shows it. `entries` are the turn's own, in the order they were kept. */
export function scoreTurn(turn: AgentTurn, entries: AgentThread['entries']): ScoreTurn {
  const files = new Map<string, ScoreFile>();
  const runs: ScoreRun[] = [];
  let you = '';
  let origin: string | null = null;
  let asked = false;
  let said = '';
  for (const entry of entries) {
    if (entry.kind === 'user') {
      // The first words are the turn's; what was said into it while it ran is not its heading.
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
    // What Mozel said for the user is long and always the same: its heading is what it was for.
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

/** The turns of a conversation as the score shows them, in order. */
export function scoreTurns(thread: Pick<AgentThread, 'turns' | 'entries'>): ScoreTurn[] {
  const byTurn = new Map<string, AgentThread['entries']>();
  for (const entry of thread.entries) {
    const list = byTurn.get(entry.turn);
    if (list) list.push(entry);
    else byTurn.set(entry.turn, [entry]);
  }
  return thread.turns.map((turn) => scoreTurn(turn, byTurn.get(turn.id) ?? []));
}

/** A conversation as one line of the score. */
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

// ----- ties: two conversations changed the same file ----------------------------------------------------------------------

/** A turn changed a file that a turn of another conversation had changed before it. */
export interface ScoreTie {
  /** The file, from the folder each of them works in. */
  path: string;
  /** How many files the two turns share. */
  files: number;
  from: { threadId: string; turnId: string };
  to: { threadId: string; turnId: string };
}

/** A tie is drawn between turns no further apart than this: older work on the same file is history, not a collision. */
export const TIE_WITHIN_MS = 24 * 60 * 60_000;

/**
 * The ties among a set of lines: each turn that changed files is tied to the last turn of each other conversation that
 * changed one of them before it, within a day. Paths are compared from each conversation's own folder, so that two
 * worktrees of one repository meet on the same file. A turn that is in both conversations (one is a branch of the
 * other) ties nothing: it is the same work, not a second hand on the file.
 */
export function scoreTies(lines: readonly ScoreLine[]): ScoreTie[] {
  const changes: Array<{ path: string; threadId: string; turnId: string; at: number }> = [];
  // A branch, or what was brought back, holds the turns of the conversation it came from: those are its own past.
  const own = new Map(lines.map((line) => [line.threadId, new Set(line.turns.map((turn) => turn.id))]));
  for (const line of lines) {
    const root = line.cwd.endsWith('/') ? line.cwd : `${line.cwd}/`;
    for (const turn of line.turns) for (const file of turn.files) changes.push({ path: file.path.startsWith(root) ? file.path.slice(root.length) : file.path, threadId: line.threadId, turnId: turn.id, at: turn.startedAt });
  }
  changes.sort((a, b) => a.at - b.at);
  const ties = new Map<string, ScoreTie>();
  /** The last change of each file, a conversation. */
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

/** Whether a turn has to do with what is looked for: a file's name, or a word of its heading, its summary, what was asked, said or run. */
export function turnMatches(turn: ScoreTurn, needle: string): boolean {
  const want = needle.trim().toLowerCase();
  if (want === '') return true;
  const hay = [turn.title, turn.note?.title ?? '', turn.note?.did ?? '', turn.you, turn.said, ...turn.files.map((file) => file.path), ...turn.runs.map((run) => run.command)];
  return hay.some((text) => text.toLowerCase().includes(want));
}

// ----- what a light model writes of a turn ----------------------------------------------------------------------------

/** The shape the agent answers in (JSON Schema), one entry a turn. */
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

export const NOTE_TITLE_MAX = 60;
export const NOTE_DID_MAX = 240;
/** How many turns one question covers: the newest that have none yet. */
export const NOTES_AT_ONCE = 6;

/** A turn has something to say of: it ended, and it said or did something. */
export function noteworthy(turn: ScoreTurn): boolean {
  return turn.endedAt !== null && (turn.said !== '' || turn.files.length > 0 || turn.runs.length > 0);
}

/**
 * What the agent is asked: for each turn a heading and one sentence, from what is given and nothing else. The
 * material is what the score already holds of a turn (the user's words and the agent's last, cut; the files with
 * their counts; the commands with how they ended), so nothing more of the conversation leaves than a card shows.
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

/** The agent's answer as notes by turn: only for the turns that were asked about, each cut to its room. A string says why there are none. */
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

/**
 * The lightest model an agent lists, by its name: the small tier of each maker says so in its name (Haiku, mini,
 * nano, Flash, Lite). Null where none of the list says so: the conversation's own model is asked then.
 */
export function lightModel(models: ReadonlyArray<{ id: string; name: string }>): string | null {
  // As a word of its own: "mini" is not the end of "Gemini".
  const tiers = ['haiku', 'mini', 'flash[- ]?lite', 'flash', 'nano', 'lite', 'small'].map((word) => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i'));
  for (const tier of tiers) {
    const found = models.find((model) => tier.test(model.id) || tier.test(model.name));
    if (found) return found.id;
  }
  return null;
}

// ----- the scale of time: quiet stretches folded ----------------------------------------------------------------------

/** A stretch of the scale: time in which somebody worked (`from` to `to`, drawn at one pace), with the quiet before it folded. */
export interface ScoreSpan {
  from: number;
  to: number;
  /** Where the stretch begins on the scale, in pixels. */
  x: number;
  /** How long nobody worked before it (ms); 0 for the first. */
  quietBefore: number;
}

export interface ScoreScale {
  spans: ScoreSpan[];
  /** Pixels a minute inside a stretch. */
  pace: number;
  /** The width of a fold, in pixels. */
  fold: number;
  width: number;
}

/** A stretch of quiet shorter than this is drawn as it is; a longer one is folded. */
export const QUIET_FOLDS_AFTER = 20 * 60_000;
const SPAN_PAD = 4 * 60_000;
const FOLD_WIDTH = 28;

/**
 * The scale for a set of lines: the stretches in which a turn ran (padded a little on both sides, merged where they
 * touch), up to `now`, with a room after `now` for what is to come. Quiet longer than twenty minutes between two
 * stretches is folded into a narrow mark; inside a stretch time runs at one pace, so a length is a time. It begins
 * where the work began, so a young project grows from the left edge and leaves the room after its little while to come
 * empty (no empty past before the first line, and no hours that have not come drawn as if they had); once it is wider
 * than the room, the band follows now at its right.
 */
export function scoreScale(lines: readonly ScoreLine[], now: number, pace: number, ahead = 6 * 60_000): ScoreScale {
  const busy: Array<[number, number]> = [];
  for (const line of lines) {
    for (const turn of line.turns) busy.push([turn.startedAt - SPAN_PAD, (turn.endedAt ?? now) + SPAN_PAD]);
    if (line.waitsSince !== null) busy.push([line.waitsSince - SPAN_PAD, now]);
  }
  // The last stretch always reaches now: that is where the user acts. It begins ten minutes before now, or where the
  // work began when all of it is younger than that (nothing drawn before the first line).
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

/** Where a time stands on the scale, in pixels. A time inside a fold stands at the fold's middle; one before the first stretch at 0. */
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
 * Places the bars of one line (in the order of time, each from `from` to `to` in pixels) so that none lies over
 * another: each keeps at least `least` pixels and `gap` from its neighbours. A bar that would reach into the next one
 * is cut short first; one that is already as short as it may be gives way to the left, so that the newest bar stays
 * where time puts it (that is where the user looks). Where the start of the scale stops that, bars give way to the
 * right instead.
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

/** How long a quiet stretch was, as a fold says it: "25m quiet", "4h 20m quiet", "2d quiet". */
export function quietWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m quiet`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours}h quiet` : `${hours}h ${minutes % 60}m quiet`;
  return `${Math.round(hours / 24)}d quiet`;
}

/** How long something took, in the fewest words: "9s", "12m", "1h 5m". */
/**
 * How long a turn that ended is "recent": its bar keeps its lead's mark, paler, for this
 * long; the lead's mark is held for as long (renderer/lib/team-hue.ts).
 */
export const RECENT_MS = 20 * 60_000;

/** The classes of a turn's bar: its status, and `recent` when it ended less than RECENT_MS ago. */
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
