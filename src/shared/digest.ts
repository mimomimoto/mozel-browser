// A project's day across its conversations (as in Jules, Devin and Factory): what was done since midnight,
// counted from the conversations as the score reads them (shared/score.ts), one line a conversation; and what an agent
// suggests doing next, asked on a press, as tasks the user may start or keep for later. Pure: main gathers the lines
// and asks the agent (main/app.ts), the project's page draws both (components/project.ts).

import type { ScoreLine } from './score.ts';

export interface DigestRow {
  threadId: string;
  title: string;
  /** Turns of today. */
  turns: number;
  /** Files it changed today. */
  files: number;
  /** Commands of today that did not go well. */
  failed: number;
  /** What it did last today: a summary where one was written, else its own last words, else what it was asked. */
  said: string;
  /** When it last did something today. */
  at: number;
  waits: boolean;
  working: boolean;
}

export interface ProjectDigest {
  /** Since when: the midnight before now, local time. */
  since: number;
  conversations: number;
  turns: number;
  files: number;
  added: number;
  removed: number;
  ran: number;
  failed: number;
  /** The conversations that did something today, the one that did so last first. */
  rows: DigestRow[];
}

/** The midnight before `now`, in the machine's own time. */
export function dayStart(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** What a project's conversations did since `since`: every turn that began or ended from then on counts. */
export function projectDigest(lines: readonly ScoreLine[], since: number, now: number): ProjectDigest {
  const rows: DigestRow[] = [];
  const paths = new Set<string>();
  let turns = 0;
  let added = 0;
  let removed = 0;
  let ran = 0;
  let failed = 0;
  for (const line of lines) {
    const root = line.cwd.endsWith('/') ? line.cwd : `${line.cwd}/`;
    const today = line.turns.filter((turn) => (turn.endedAt ?? now) >= since);
    if (today.length === 0) continue;
    const own = new Set<string>();
    let bad = 0;
    for (const turn of today) {
      // A file is counted once a line of it has changed: an edit still waiting for the user's leave has changed nothing.
      for (const file of turn.files.filter((one) => one.added + one.removed > 0)) {
        // From the conversation's own folder: two worktrees of one repository changed the same file once.
        const path = file.path.startsWith(root) ? file.path.slice(root.length) : file.path;
        own.add(path);
        paths.add(path);
        added += file.added;
        removed += file.removed;
      }
      ran += turn.runs.length;
      bad += turn.runs.filter((run) => !run.ok).length;
    }
    failed += bad;
    turns += today.length;
    const last = today[today.length - 1]!;
    rows.push({
      threadId: line.threadId,
      title: line.title,
      turns: today.length,
      files: own.size,
      failed: bad,
      said: last.note?.did || last.said || last.you,
      at: last.endedAt ?? now,
      waits: line.waitsSince !== null,
      working: last.endedAt === null,
    });
  }
  rows.sort((a, b) => b.at - a.at);
  return { since, conversations: rows.length, turns, files: paths.size, added, removed, ran, failed, rows };
}

const many = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`;

/** The day in a line: "3 conversations · 7 turns · 5 files +120 −14 · 9 commands, 1 failed". '' when nothing was done. */
export function digestWords(digest: ProjectDigest): string {
  if (digest.turns === 0) return '';
  return [
    many(digest.conversations, 'conversation', 'conversations'),
    many(digest.turns, 'turn', 'turns'),
    ...(digest.files > 0 ? [`${many(digest.files, 'file', 'files')} +${digest.added} −${digest.removed}`] : []),
    ...(digest.ran > 0 ? [`${many(digest.ran, 'command', 'commands')}${digest.failed > 0 ? `, ${digest.failed} failed` : ''}`] : []),
  ].join(' · ');
}

// ----- what to do next ------------------------------------------------------------------------------------------------

export interface Suggestion {
  title: string;
  why: string;
  /** What an agent would be told, in full. */
  prompt: string;
}

export const SUGGESTIONS_MAX = 5;
const TITLE_MAX = 80;
const WHY_MAX = 240;
const PROMPT_MAX = 2000;

/** The shape the agent answers in (JSON Schema). */
export const SUGGEST_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'why', 'prompt'],
        properties: { title: { type: 'string' }, why: { type: 'string' }, prompt: { type: 'string' } },
      },
    },
  },
} as const;

/**
 * What the agent is asked: to read the project (it may read and search files, nothing else) and what was done there
 * today, and to name up to five tasks worth doing next, each with a reason it found in the project itself.
 */
export function suggestPrompt(project: string, digest: ProjectDigest): string {
  const done = digest.rows.map((row) => `- “${row.title}”: ${row.said === '' ? '(nothing said)' : row.said}${row.failed > 0 ? ` (${many(row.failed, 'command', 'commands')} failed)` : ''}`).join('\n');
  return [
    `Suggest what to do next in the project “${project}”, whose folder you are in.`,
    'Read what you need of it (its README, its notes on what is open, TODO and FIXME marks, failing or missing tests); read and search only, change nothing and run nothing.',
    `Name at most ${SUGGESTIONS_MAX} tasks, the most useful first. For each: a "title" of at most eight words; a "why" of one sentence that names what in the project shows the need (a file, a mark, a gap); and a "prompt" that tells a coding agent what to do, in full, so that it could start without asking.`,
    'Suggest nothing that was already done today, and nothing you cannot point to a reason for. Fewer good ones are better than five weak ones. Write in the language the project’s own notes are written in.',
    '',
    digest.rows.length === 0 ? 'Nothing was done here today.' : `Done here today (${digestWords(digest)}):\n${done}`,
    '',
    'Answer with {"tasks": [{"title": "…", "why": "…", "prompt": "…"}]}.',
  ].join('\n');
}

const flat = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
};

/** The agent's answer as suggestions: each with a title and a prompt, cut to its room. A string says why there are none. */
export function suggestionsFrom(value: unknown): Suggestion[] | string {
  const list = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)['tasks'] : null;
  if (!Array.isArray(list)) return 'The agent gave no suggestions in their shape.';
  const found: Suggestion[] = [];
  for (const one of list) {
    if (!one || typeof one !== 'object') continue;
    const record = one as Record<string, unknown>;
    const title = typeof record['title'] === 'string' ? flat(record['title'], TITLE_MAX) : '';
    const prompt = typeof record['prompt'] === 'string' ? record['prompt'].trim().slice(0, PROMPT_MAX) : '';
    if (title === '' || prompt === '' || found.some((other) => other.title === title)) continue;
    found.push({ title, why: typeof record['why'] === 'string' ? flat(record['why'], WHY_MAX) : '', prompt });
    if (found.length === SUGGESTIONS_MAX) break;
  }
  return found;
}
