// Tasks: work given to an agent (docs/decisions/0006-ade.md). A task is a
// prompt for one of the user's agent presets in a project; it has a branch and a worktree of its
// own (or the project's checkout, by choice) and the terminal session its agent runs in. This
// file is the rules without I/O: what a task is called, where it stands, which comes first,
// which files a new worktree is given, and where a pushed branch can be proposed. Main keeps the
// list and runs Git (main/tasks.ts, main/git.ts, main/git-write.ts); the page draws it
// (renderer/components/tasks.ts).

import { agoWords, type Bead, type ThreadSummary } from './agent.ts';
import { plainLines } from './notify-words.ts';
import type { PtySessionInfo } from './ipc.ts';
import type { TaskIssue } from './task-issue.ts';

/** Where a task's agent works: a worktree and branch of its own, or the project's own checkout. */
export type TaskIsolation = 'worktree' | 'local';

/** How a task ended, when it has. */
export interface TaskOutcome {
  how: 'merged' | 'pushed' | 'discarded';
  at: number;
  /** The address where the pushed branch can be proposed (the host's own page), when the host is known. */
  url?: string | null;
}

/** Another repository a task works in, in a worktree of its own (Task.extras). */
export interface TaskExtra {
  root: string;
  folder: string;
  branch: string;
  baseCommit: string;
}

/** Repositories besides its own that a task may work in, each in a worktree. */
export const TASK_EXTRAS_MAX = 8;

export interface Task {
  id: string;
  title: string;
  prompt: string;
  /** The agent preset it was given to (Settings › Agents). */
  presetId: string;
  /** The checkout Git is asked about the project: the repository's main checkout for a task with a worktree, the checkout the folder is in otherwise (the folder itself when it is in none). */
  root: string;
  /** False when `root` is not a Git repository: such a task has no branch and nothing to review. */
  repository: boolean;
  isolation: TaskIsolation;
  /** The task's own branch (`mozel/…`), or null for a task in the project's own checkout. */
  branch: string | null;
  /** The branch the task started from, and the commit it stood at then. */
  base: string | null;
  baseCommit: string | null;
  /** Where the agent works: the task's worktree, or the folder it was made for. */
  folder: string;
  /** The terminal session of its agent; null before it started and after Mozel was closed. */
  sessionId: string | null;
  /** The conversation that is its agent, where the preset has one of Mozel's own (shared/agent.ts); null for an agent in a terminal. */
  threadId: string | null;
  /**
   * The tab of its agent's terminal. A task's agent is a tab like any other terminal: it is
   * found, renamed, moved, split and closed where the tabs are. Null before the agent started;
   * an id that names no tab any more once the user closed it (the agent runs on without one).
   */
  tabId: string | null;
  createdAt: number;
  /** Being made (the worktree, its files), or made, or not made: `error` says why. */
  phase: 'preparing' | 'ready' | 'failed';
  error: string | null;
  /** Something the user should know about how it was made, though it was (the files it asked for were too many to copy). */
  note: string | null;
  /** What was copied into the worktree from the main checkout (`.worktreeinclude`), for the record. */
  copied: number;
  outcome: TaskOutcome | null;
  /**
   * The task's pull request as the host last said it stands, when one was opened or asked about
   * from here; null otherwise. Kept, so that the review can show it without asking the host:
   * the host is asked only by a press.
   */
  pull: PullRequest | null;
  /** The conversation whose agent asked for this task (Mozel's own MCP server): it is told when the task ends a turn. */
  askedBy: string | null;
  /**
   * The conversation whose agent started it: through the door (as `askedBy`), or by running a workflow it is a phase
   * of. A task with a parent is a child: it starts no task of its own, and stands under its parent. Absent on the user's
   * own tasks, and on older tasks (`parentOf` reads `askedBy` for those).
   */
  parent?: string;
  /**
   * A helper its host made for the conversation `parent` (T3's lineage), with no transcript of its own: part of its
   * lead (its grains, its twinkle, the helper line in its conversation), with a row under it only while it waits for the
   * user (`subagentHasRow`). A sub-agent with words of its own is not marked: it is a child like any other.
   */
  subagent?: true;
  /** The colour of a lead's team (0 to 5), chosen when it is made (`teamFor`); absent on a child, which wears its lead's. */
  team?: number;
  /** A lead's: its children may talk to each other (shared/team.ts). Off, or absent, by default. */
  teamTalk?: boolean;
  /** The issue it was started from (shared/task-issue.ts): a way back to it, and closed by its pull request. */
  issue?: TaskIssue;
  /** The task it stands on (a stack): its branch began from that task's, and its pull request goes onto it; null when on its project's base. */
  stackedOn: string | null;
  /** A conversation for no project: a thread in T3 Code's "No project" (decision 0015). Absent on Mozel's own tasks (`isQuick` tells those). */
  quick?: boolean;
  /**
   * Other repositories it works in, each in a worktree of its own on a branch of the task's name:
   * the repository's main checkout, the worktree, the branch, and the commit it began from. Absent when there are none.
   */
  extras?: TaskExtra[];
  /** Put away: out of the list, its worktree removed. */
  archivedAt: number | null;
  /** The first of the ten ports kept for it (Conductor's): its agent, terminals and scripts read it as MOZEL_PORT. */
  port?: number | null;
  /**
   * Settled long enough that its worktree was let go, nothing in it being lost (decision 0010): when. Its branch
   * stays; brought back, the worktree is made again from it. Absent (or null) while the worktree is there.
   */
  cleared?: number | null;
  /** The files the user has looked at in the review, each with the content it had then: changed again, it is new. */
  viewed?: Record<string, string>;
  /** Given the same words as other tasks, each by another agent: what the tasks of one race have in common (compared in the review). */
  race?: string;
  /** When its work was handed into the project's own folder to be tried there (not committed); absent when it is not there. */
  handed?: number;
  /** Words of the user's to sort it by (Vibe Kanban's, Conductor's): shown on its row, filtered by in the sidebar. */
  labels?: string[];
  /** Where the user put it on its project's board; absent: where its state puts it (`boardStage`). */
  stage?: TaskStage;
  /** Who named it, once someone did: the user (never renamed by itself again) or its agent. */
  named?: 'you' | 'agent';
}

/** The columns of a project's board: not begun, at work, to be read, done. */
export type TaskStage = 'todo' | 'doing' | 'review' | 'done';
export const TASK_STAGES: readonly TaskStage[] = ['todo', 'doing', 'review', 'done'];
export const STAGE_NAMES: Record<TaskStage, string> = { todo: 'To do', doing: 'Doing', review: 'In review', done: 'Done' };

/**
 * Where a task stands on its project's board: where the user put it, else where its state puts it. Landed (merged,
 * pushed, its pull request merged) is done; at work, asking or stopped on an error is doing; changes to read, or a
 * pull request open, is in review; at rest with nothing to read, done. An answer not looked at yet is a turn that
 * ended: what it changed decides, not the call (it waits to be read, not to be answered). To do holds what the user
 * put there and what is kept for later.
 */
export function boardStage(task: Pick<Task, 'stage' | 'outcome' | 'pull'>, bead: 'waits' | 'failed' | 'works' | 'review' | 'quiet', more: { answered?: boolean; changed?: boolean } = {}): TaskStage {
  if (task.stage) return task.stage;
  if (task.outcome || task.pull?.state === 'merged') return 'done';
  if (bead === 'works' || bead === 'failed' || (bead === 'waits' && more.answered !== true)) return 'doing';
  if (bead === 'review' || more.changed === true || task.pull?.state === 'open') return 'review';
  return 'done';
}

/** A task kept for later: its words, its agent and its project, nothing started (a backlog's card). */
export interface TaskDraft {
  id: string;
  prompt: string;
  presetId: string;
  /** The project's folder it stands in. */
  folder: string;
  createdAt: number;
  /** Why its agent was chosen, in the home field's words (shared/quick-tasks.ts); absent when the user chose in the desk. */
  why?: string;
  /** Why it could not be started by itself; null or absent while nothing went wrong. Not tried again until pressed. */
  error?: string | null;
  /** Being started now (its worktree, its agent): never kept on disk. */
  starting?: boolean;
}

export const DRAFTS_MAX = 200;
export const DRAFT_WHY_MAX = 120;
export const DRAFT_ERROR_MAX = 300;

/** A kept draft, read back: each part of its kind, or none. */
export function draftFromRecord(raw: unknown): TaskDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r['id'] === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(r['id']) ? r['id'] : null;
  const prompt = typeof r['prompt'] === 'string' && r['prompt'].trim() !== '' ? r['prompt'].slice(0, TASK_PROMPT_MAX) : null;
  const presetId = typeof r['presetId'] === 'string' && r['presetId'].length <= 64 && r['presetId'] !== '' ? r['presetId'] : null;
  const folder = typeof r['folder'] === 'string' && r['folder'].startsWith('/') && r['folder'].length <= 4096 ? r['folder'] : null;
  if (!id || !prompt || !presetId || !folder) return null;
  const why = typeof r['why'] === 'string' && r['why'].trim() !== '' ? r['why'].slice(0, DRAFT_WHY_MAX) : null;
  const error = typeof r['error'] === 'string' && r['error'].trim() !== '' ? r['error'].slice(0, DRAFT_ERROR_MAX) : null;
  return { id, prompt, presetId, folder, createdAt: typeof r['createdAt'] === 'number' && Number.isFinite(r['createdAt']) ? r['createdAt'] : 0, ...(why ? { why } : {}), ...(error ? { error } : {}) };
}

/** A label: a word or a few, as the user writes it. */
export const TASK_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,23}$/u;
export const TASK_LABELS_MAX = 5;

/** Labels as the user writes them ("bug, ui"): each a label, the same one once (in any case), five at most. */
export function labelsFrom(words: string): string[] {
  const out: string[] = [];
  for (const part of words.split(',')) {
    const label = part.replace(/\s+/g, ' ').trim();
    if (TASK_LABEL.test(label) && !out.some((one) => one.toLowerCase() === label.toLowerCase())) out.push(label);
  }
  return out.slice(0, TASK_LABELS_MAX);
}

/** What names a race of tasks. */
export const RACE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The conversation that started a task (its parent), or null for one the user started. */
export function parentOf(task: Pick<Task, 'parent' | 'askedBy'>): string | null {
  return task.parent ?? task.askedBy ?? null;
}

/**
 * Whether a child stands as a row under its lead. A helper (`subagent`: no transcript of its own)
 * has none by default: it shows as part of its lead. It gets one only while it waits for the user (an approval or a
 * question of its own), and loses it once answered. Any other child (one with words of its own, a task the lead started)
 * keeps its row.
 */
export function subagentHasRow(task: Pick<Task, 'subagent'>, status: string | undefined): boolean {
  return task.subagent !== true || status === 'waiting';
}

/** How many team colours leads are given (each lead asks for its own first; renderer/lib/team-hue.ts folds them onto the first four hues). */
export const TEAM_COUNT = 6;

export type FigureLevel = 'lead' | 'child';

/**
 * The colour a new lead of a project is given: the first that no other lead there wears, else the one the fewest wear
 * (the first of those). Kept on the task for its whole life, so that it never changes under the user's eyes.
 */
export function teamFor(tasks: ReadonlyArray<Pick<Task, 'root' | 'archivedAt' | 'team' | 'parent' | 'askedBy'>>, root: string): number {
  const worn = new Array<number>(TEAM_COUNT).fill(0);
  for (const task of tasks) if (task.root === root && task.archivedAt === null && parentOf(task) === null && task.team !== undefined) worn[task.team] = (worn[task.team] ?? 0) + 1;
  let best = 0;
  for (let index = 1; index < TEAM_COUNT; index += 1) if (worn[index]! < worn[best]!) best = index;
  return best;
}

/** A colour from an id, the same each time: for a lead kept without a colour, or a child whose lead is gone. */
function teamOfId(id: string): number {
  let hash = 7;
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  return hash % TEAM_COUNT;
}

/** What an agent's figure is: a lead (started by the user) or a child, and the colour of its lead's team. */
export function figureOf(task: Pick<Task, 'id' | 'parent' | 'askedBy' | 'team'>, tasks: ReadonlyArray<Pick<Task, 'id' | 'threadId' | 'parent' | 'askedBy' | 'team' | 'createdAt'>>): { level: FigureLevel; team: number; face: number } {
  // A child's face: its place among the children of its own parent, in the order they were made.
  const mine = parentOf(task);
  const face =
    mine === null
      ? 0
      : tasks
          .filter((one) => parentOf(one) === mine)
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
          .findIndex((one) => one.id === task.id);
  let top = task;
  for (let step = 0; step < 8; step += 1) {
    const parent = parentOf(top);
    if (parent === null) break;
    const up = tasks.find((one) => one.threadId === parent);
    // Its lead is put away: still a child, in a colour of its own that does not change.
    if (!up) return { level: 'child', team: teamOfId(parent), face: Math.max(0, face) };
    top = up;
  }
  return { level: top === task ? 'lead' : 'child', team: top.team ?? teamOfId(top.id), face: top === task ? 0 : Math.max(0, face) };
}

/** What a task changed, read from Git. */
export interface TaskChanges {
  /** Commits on the task's branch that its base does not have. */
  ahead: number;
  /** Files with changes that are not committed (tracked or new). */
  dirty: number;
  /** Lines added and taken out against where it started, committed or not (new files whole): the size of the change. */
  added: number;
  removed: number;
  /** Every file that differs from where the task started, committed or not. */
  files: TaskFile[];
  /** The commit the diff is read against (where the task's branch left its base). */
  against: string | null;
  /** The base branch has commits the task does not: a merge will not be a fast-forward. */
  behind: number;
  /** Where it has: the files that bringing it in would leave in conflict (the task's commits only); absent when none. */
  conflicts?: string[];
  /**
   * Where the branch stands against its remote copy, as the host of the conversation says it (T3 Code's git status for a
   * thread; docs/decisions/0015-engine-to-t3.md): the upstream's name, `git branch -vv`'s ahead and behind, and whether
   * the repository has a remote at all. Absent on Mozel's own tasks.
   */
  remote?: { upstream: string | null; ahead: number; behind: number; hasRemote: boolean };
}

export interface TaskFile {
  path: string;
  /** One letter, as Git says it: A added, M modified, D deleted, R renamed; "?" for a new file not yet added. */
  status: string;
  untracked: boolean;
  /** What the file holds now, as a short hash ("gone" for one that was removed): the review knows by it what was looked at. */
  hash?: string;
}

/** One commit on a task's branch, with the files it changed (the review reads a task commit by commit). */
export interface TaskCommit {
  sha: string;
  subject: string;
  at: number;
  files: TaskFile[];
}

/** A list of files as a sentence carries it: eight at most, then how many more. */
function filesWords(files: readonly string[]): string {
  return `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`;
}

/**
 * What a lead is told, in start_task's answer, of where its child starts: from the lead's branch as
 * last committed and back into it, or, for work it called independent, from the project's base apart from its own.
 */
export function childStartWords(start: { leadBranch: string | null; base: string | null }, pending: readonly string[]): string {
  if (start.leadBranch === null) return start.base ? `It starts from ${start.base}, apart from your work.` : '';
  const left = pending.length > 0 ? ` What you have not committed is not in it (${filesWords(pending)}): commit first what it needs.` : '';
  return `It starts from your branch ${start.leadBranch} as last committed, and is merged back into it.${left}`;
}

/** What a child is told under its prompt when the task that started it had work not committed (it is not in the child's worktree). */
export function childPendingNote(leadBranch: string, pending: readonly string[]): string {
  return `(Mozel: your worktree starts from ${leadBranch} as last committed. The task that started you had changes it had not committed in ${filesWords(pending)}; they are not in your worktree.)`;
}

/** How many files a task's "viewed" record keeps. */
export const VIEWED_MAX = 500;

export const TASK_TITLE_MAX = 72;
export const TASK_PROMPT_MAX = 20_000;

/** A task's title: the first line of its prompt that says something, cut at a word. */
export function titleOf(prompt: string): string {
  const line =
    prompt
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .find((l) => l !== '') ?? '';
  if (line === '') return 'New task';
  if (line.length <= TASK_TITLE_MAX) return line;
  const cut = line.slice(0, TASK_TITLE_MAX - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > TASK_TITLE_MAX / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/**
 * The words of a title as a branch can carry them: lower-case ASCII letters and digits joined
 * by hyphens, at most 32 characters, cut at a word. A title with none (Japanese, symbols) gives
 * "task": the six characters of the id that follow keep branches apart.
 */
export function slugOf(title: string): string {
  const words = title
    .normalize('NFKD')
    // An accent is a mark of its own after that: it goes, its letter stays ("déjà" is "deja", not "de ja").
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  let slug = '';
  for (const word of words) {
    const next = slug === '' ? word : `${slug}-${word}`;
    if (next.length > 32) break;
    slug = next;
  }
  return slug === '' ? (words[0]?.slice(0, 32) ?? '') || 'task' : slug;
}

/** `mozel/<slug>-<first six of the id>`: a name Mozel made, which is the only kind it passes to Git as a new branch. */
export function branchFor(title: string, id: string, prefix = 'mozel'): string {
  return `${BRANCH_PREFIX.test(prefix) ? prefix : 'mozel'}/${slugOf(title)}-${id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`;
}

/** What a task's branch begins with: one word of lower case letters, digits and dashes; `mozel` (not a setting). */
export const BRANCH_PREFIX = /^[a-z0-9][a-z0-9-]{0,29}$/;

/** A branch name Mozel made (see `branchFor`): one word, a slash, and the task's words with its id. */
export function isTaskBranch(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,29}\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 80;
}

/**
 * A name of a branch or a commit that Git listed, safe to hand back to Git as an argument: it
 * cannot be read as an option, and has nothing a ref may not have. (Git's own rules are wider;
 * a base branch with a stranger name is refused rather than passed on.)
 */
/** Where a task's block of ports begins, and how many it has (MOZEL_PORT is the first). */
export const TASK_PORT_FIRST = 41_000;
export const TASK_PORT_BLOCK = 10;

/** The first port of the first block no other task holds. */
export function freePortBlock(taken: ReadonlyArray<number | null | undefined>): number {
  const used = new Set(taken.filter((port): port is number => typeof port === 'number'));
  for (let port = TASK_PORT_FIRST; port < 65_000; port += TASK_PORT_BLOCK) if (!used.has(port)) return port;
  return TASK_PORT_FIRST;
}

/**
 * What every program of a task is started with besides the user's own environment (Conductor's CONDUCTOR_*, Emdash's
 * EMDASH_*): which task, where its files are, its branch and base, and its block of ports.
 */
export function taskEnvironment(task: Pick<Task, 'id' | 'title' | 'root' | 'folder' | 'branch' | 'base' | 'port'>): Record<string, string> {
  return {
    MOZEL_TASK_ID: task.id,
    MOZEL_TASK_TITLE: task.title,
    MOZEL_PROJECT_ROOT: task.root,
    MOZEL_WORKTREE: task.folder,
    ...(task.branch ? { MOZEL_BRANCH: task.branch } : {}),
    ...(task.base ? { MOZEL_BASE: task.base } : {}),
    ...(typeof task.port === 'number' ? { MOZEL_PORT: String(task.port), MOZEL_PORTS: `${task.port}-${task.port + TASK_PORT_BLOCK - 1}` } : {}),
  };
}

/** A name a preset may set: a shell variable's, and none of Mozel's own (MOZEL_ is the task's). */
export const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/** A preset's lines (KEY=value) as an environment; a line that is no such pair, or names MOZEL_…, is left out. */
export function presetEnvironment(lines: readonly string[] | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of lines ?? []) {
    const match = ENV_LINE.exec(line.trim());
    if (match && !match[1]!.startsWith('MOZEL_')) env[match[1]!] = match[2]!;
  }
  return env;
}

/** What a task's agent is told when bringing its base in stopped on conflicts: the files, and to finish the merge itself. */
export function baseConflictWords(base: string, files: readonly string[]): string {
  const named = files.slice(0, 20).map((file) => `\`${file}\``).join(', ');
  return [
    `Bringing \`${base}\` into this branch stopped on conflicts in ${named}${files.length > 20 ? ` and ${files.length - 20} more` : ''}.`,
    'Put each file together so that what both sides meant is kept, check that it still builds and that its tests pass, then finish the merge with `git add` and `git commit --no-edit`. Change nothing else.',
  ].join(' ');
}

export function isPlainRef(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/+@-]{0,199}$/.test(name) && !name.includes('..') && !name.includes('@{') && !name.endsWith('/') && !name.endsWith('.lock') && !name.endsWith('.');
}

/** The folder name of a task's worktree: the last part of its branch. */
export function worktreeNameFor(branch: string): string {
  return branch.split('/').pop() ?? branch;
}

// ----- where a task stands ------------------------------------------------------------------

export type TaskStatusKind = 'preparing' | 'failed' | 'needs-you' | 'working' | 'review' | 'idle' | 'landed';

export interface TaskStatus {
  kind: TaskStatusKind;
  /** In a few words, for the row. */
  text: string;
}

type SessionFacts = Pick<PtySessionInfo, 'status' | 'agent' | 'ai' | 'exitCode'>;
/** What a task's conversation says of itself, where its agent is one of Mozel's own conversations (shared/agent.ts). */
type ThreadFacts = Pick<ThreadSummary, 'status' | 'statusText' | 'waiting' | 'unseen' | 'doing'> & Partial<Pick<ThreadSummary, 'failed'>>;

/**
 * Where a task stands, from its session, from Git and from what was done with it. Never
 * stored: a task that says "working" after its agent has gone would be a lie that lasts.
 *
 * - An agent that waits for the user comes before everything: its hooks say so, or (without
 *   hooks) the window marked its session when it went quiet (`attention`).
 * - An agent at work: its hooks say so, or its terminal is printing.
 * - Otherwise what there is to look at decides: changes make it "to review".
 */
export function taskStatus(
  task: Pick<Task, 'phase' | 'error' | 'outcome' | 'repository'>,
  session: SessionFacts | null | undefined,
  changes: Pick<TaskChanges, 'ahead' | 'dirty' | 'files'> | null | undefined,
  attention = false,
  thread: ThreadFacts | null = null,
): TaskStatus {
  if (task.phase === 'preparing') return { kind: 'preparing', text: 'preparing' };
  if (task.phase === 'failed') return { kind: 'failed', text: task.error ?? 'could not be made' };
  if (task.outcome) return { kind: 'landed', text: task.outcome.how };
  // A conversation says exactly where it stands: it asks, it stopped on an error, it works, or it has
  // said something the user has not looked at yet.
  if (thread) {
    if (thread.waiting > 0 || thread.status === 'waiting') return { kind: 'needs-you', text: 'asks you' };
    if (thread.status === 'working' || thread.status === 'starting') return { kind: 'working', text: thread.doing || 'working' };
    // Stopped on an error: it stays failed (its own mark) until its next turn, seen or not.
    if (thread.status === 'failed') return { kind: 'failed', text: thread.failed ?? 'stopped' };
    // What it said last (an answer) waits until the user has had it before them.
    if (thread.unseen) return { kind: 'needs-you', text: 'answered' };
  }
  // An agent holds the terminal. A session that is quiet with no AI in it is the shell the agent left behind
  // (a session is asked who went quiet before it is called idle): nothing waits there, and nothing works.
  const left = session?.status === 'idle' && session.ai === null;
  const live = session && session.status !== 'exited' && !left ? session : null;
  if (live) {
    const phase = live.agent?.phase;
    if (phase === 'waiting' || (attention && phase === undefined)) return { kind: 'needs-you', text: 'waits for you' };
    if (phase === 'thinking' || phase === 'tool') return { kind: 'working', text: phase === 'tool' ? (live.agent?.tool ?? 'working') : 'thinking' };
    if (phase === undefined && live.status === 'running') return { kind: 'working', text: 'working' };
  }
  const changed = changes ? changes.files.length : 0;
  if (changes && (changes.ahead > 0 || changes.dirty > 0 || changed > 0)) {
    const parts: string[] = [];
    if (changed > 0) parts.push(`${changed} ${changed === 1 ? 'file' : 'files'}`);
    if (changes.dirty > 0) parts.push('not committed');
    return { kind: 'review', text: parts.join(' · ') || 'to review' };
  }
  if (thread) return { kind: 'idle', text: 'quiet' };
  if (!live && (left || session?.status === 'exited')) return { kind: 'idle', text: 'agent ended' };
  return { kind: 'idle', text: live ? 'idle' : 'no agent' };
}

/**
 * The mark of a task in the sidebar: four shapes, told apart without
 * colour. A full dot waits for the user, a ring works, a square has changes to read, a small
 * dot is quiet.
 */
export function beadOfStatus(kind: TaskStatusKind): Bead {
  if (kind === 'needs-you') return 'waits';
  if (kind === 'failed') return 'failed';
  if (kind === 'working' || kind === 'preparing') return 'works';
  return kind === 'review' ? 'review' : 'quiet';
}

/** How long something has waited, in a short word: "now", "3 m", "2 h", "4 d". */
export function waitedWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

type LineFacts = Pick<ThreadSummary, 'ask' | 'askAt' | 'lastSaid' | 'doing' | 'updatedAt'>;

/** What the line may say besides the conversation: the size of the change and its pull request. */
export interface LineExtras {
  changes?: Pick<TaskChanges, 'added' | 'removed'> | null | undefined;
  pull?: Pick<PullRequest, 'number' | 'state' | 'checks' | 'review'> | null | undefined;
  now?: number | undefined;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A pull request in a few words: "PR #31 · checks pass", "PR #31 merged". */
export function pullWords(pull: Pick<PullRequest, 'number' | 'state' | 'checks' | 'review'>, withReview = false): string {
  const checks = pull.checks.failed > 0 ? `${pull.checks.failed} ${pull.checks.failed === 1 ? 'check fails' : 'checks fail'}` : pull.checks.running > 0 ? 'checks running' : pull.checks.passed > 0 ? 'checks pass' : '';
  const review = withReview ? (pull.review === 'approved' ? 'approved' : pull.review === 'changes' ? 'changes asked' : '') : '';
  return [`PR #${pull.number}${pull.state === 'open' ? '' : ` ${pull.state}`}`, pull.state === 'open' ? checks : '', review].filter(Boolean).join(' · ');
}

/**
 * The line a conversation's row says under its title (the beads that speak, decision 0010):
 * what it asks and how long it has waited; why it stopped; what it answered; what it does now; the size of what it
 * changed and its pull request; when it was done. The bead beside it says the state by its shape.
 */
export function beadLine(status: TaskStatus, thread: LineFacts | null, extras: LineExtras = {}): string {
  const says = beadSays(status, thread, extras);
  return says.since !== null ? `${says.text} · waits ${waitedWords((extras.now ?? Date.now()) - says.since)}` : says.text;
}

/**
 * The line in two parts, for a row: the words, and since when it has waited (a row draws the time apart, whole beside
 * the words it may cut, and counts it on by itself). `since` is null where nothing is asked.
 */
export function beadSays(status: TaskStatus, thread: LineFacts | null, extras: LineExtras = {}): { text: string; since: number | null } {
  const say = (text: string) => ({ text, since: null });
  const pull = extras.pull ?? null;
  switch (status.kind) {
    case 'failed':
      return say(`Failed: ${status.text}`);
    case 'needs-you': {
      const ask = thread?.ask ?? null;
      if (ask) {
        // As the card in the turn asks it (Run …?, Change …?), where the request says what it is.
        const what =
          ask.kind !== 'permission'
            ? ask.title
            : ask.detail !== ''
              ? `Run ${ask.detail.split('\n')[0]!.trim()}?`
              : ask.tool === 'edit' && ask.what
                ? `Change ${ask.what}?`
                : ask.tool === 'read' && ask.what
                  ? `Read ${ask.what}?`
                  : `${ask.title}?`;
        return { text: what, since: thread!.askAt };
      }
      // What it said as words, without Markdown's marks (so that a row does not read "Answered: **Done.** I chang…").
      const said = thread ? plainLines(thread.lastSaid).join(' ').replace(/\s+/g, ' ').trim() : '';
      return say(said !== '' ? `Answered: ${said}` : thread ? 'Answered' : capital(status.text));
    }
    case 'working':
    case 'preparing':
      return say(thread?.doing || capital(status.text));
    case 'review': {
      const size = extras.changes && (extras.changes.added > 0 || extras.changes.removed > 0) ? `+${extras.changes.added} −${extras.changes.removed}` : status.text;
      return say([size, pull ? pullWords(pull) : ''].filter(Boolean).join(' · '));
    }
    case 'landed':
      return say([capital(status.text), pull ? `PR #${pull.number}` : ''].filter(Boolean).join(' · '));
    case 'idle':
      if (pull) return say(pullWords(pull));
      return say(thread ? `Done ${agoWords(thread.updatedAt, extras.now)}` : capital(status.text));
  }
}

/** The urgency order of the marks (the beads that speak): needs you, failed, to review, at work, quiet. */
export const BEAD_RANK: Record<Bead, number> = { waits: 0, failed: 1, review: 2, works: 3, quiet: 4 };

/**
 * The card a conversation's row brings up under the pointer: its line in full, and what the row has no room for (how
 * long it has worked, its pull request with what reviewers said, what waits its turn, the last thing it said).
 */
export function agentCardLines(
  status: TaskStatus,
  thread: (LineFacts & Pick<ThreadSummary, 'queued' | 'workingSince'>) | null,
  extras: LineExtras = {},
): string[] {
  const now = extras.now ?? Date.now();
  const lines = [beadLine(status, thread, extras)];
  if (status.kind === 'working' && thread?.workingSince) {
    const span = waitedWords(now - thread.workingSince);
    lines.push(span === 'now' ? 'Began just now' : `For ${span}`);
  }
  if (extras.pull) lines.push(pullWords(extras.pull, true));
  if (thread && thread.queued > 0) lines.push(`${thread.queued} ${thread.queued === 1 ? 'message waits' : 'messages wait'} its turn`);
  const said = thread ? thread.lastSaid.replace(/\s+/g, ' ').trim() : '';
  if (said !== '' && status.kind !== 'needs-you') lines.push(`Said: ${said}`);
  return [...new Set(lines)].filter((one) => one !== '').map((one) => (one.length > 140 ? `${one.slice(0, 139)}…` : one));
}

/** The order of the list: who waits first, then those at work, what there is to review, the rest; the newest first within each. */
const ORDER: Record<TaskStatusKind, number> = { 'needs-you': 0, failed: 1, working: 2, preparing: 3, review: 4, idle: 5, landed: 6 };

export function compareTasks(a: { status: TaskStatusKind; createdAt: number }, b: { status: TaskStatusKind; createdAt: number }): number {
  return ORDER[a.status] - ORDER[b.status] || b.createdAt - a.createdAt;
}

/** The groups the page shows, in order, with the states each holds. */
export const TASK_GROUPS: ReadonlyArray<{ id: 'waiting' | 'working' | 'review' | 'rest'; name: string; kinds: readonly TaskStatusKind[] }> = [
  { id: 'waiting', name: 'Waiting for you', kinds: ['needs-you', 'failed'] },
  { id: 'working', name: 'At work', kinds: ['working', 'preparing'] },
  { id: 'review', name: 'To review', kinds: ['review'] },
  { id: 'rest', name: 'Quiet', kinds: ['idle', 'landed'] },
];

// ----- .worktreeinclude ----------------------------------------------------------------------

export interface IncludeRules {
  /** Pathspecs for `git ls-files --others` (with glob magic): the files a pattern could name. */
  pathspecs: string[];
  /** Whether a path (forward slashes, relative to the repository) is asked for: the last pattern that matches decides. */
  matches: (path: string) => boolean;
}

function globToRegExp(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // `**/` is any number of folders, also none; a bare `**` is anything.
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[\\^$+.()|[\]{}]/g, '\\$&');
  }
  return out;
}

/**
 * The patterns of a `.worktreeinclude` file, in gitignore's syntax as far as such a file needs
 * it: one pattern a line, `#` for a comment, `!` to take back what an earlier line asked for,
 * a trailing `/` for a folder and all in it, a pattern without a slash at any depth, one with a
 * slash from the repository's root. (Character classes and escapes are not read: a line with
 * `[` or `\` is skipped.)
 */
export function includeRules(text: string): IncludeRules {
  const rules: Array<{ negate: boolean; test: RegExp }> = [];
  const pathspecs: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (line === '' || line.startsWith('#') || /[[\\]/.test(line)) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1).trim();
    if (line === '' || line.includes('\0')) continue;
    const folder = line.endsWith('/');
    if (folder) line = line.replace(/\/+$/, '');
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.replace(/^\/+/, '');
    if (line === '' || line.split('/').includes('..')) continue;
    const body = globToRegExp(line);
    // A name matches the file itself and, as a folder's name, everything in it.
    const test = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}${folder ? '/.*' : '(?:/.*)?'}$`);
    rules.push({ negate, test });
    if (!negate) pathspecs.push(`:(glob)${anchored ? '' : '**/'}${line}`, `:(glob)${anchored ? '' : '**/'}${line}/**`);
  }
  return {
    pathspecs,
    matches: (path) => {
      let asked = false;
      for (const rule of rules) if (rule.test.test(path)) asked = !rule.negate;
      return asked;
    },
  };
}

// ----- where a pushed branch can be proposed -------------------------------------------------

/**
 * The host's own page for proposing a branch, from the address of the remote: GitHub's
 * "compare" with the form open, GitLab's new merge request, Bitbucket's new pull request,
 * Gitea's and Forgejo's compare. Null for a remote that is not `https` or `ssh` to a host with
 * a name (a path on disk, a host Mozel has no pattern for is given GitHub's shape only when it
 * is called one of the known names).
 */
export function proposeUrl(remote: string, base: string, branch: string): string | null {
  const trimmed = remote.trim();
  let host: string;
  let path: string;
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    // With its port, if it names one: the pages are served where the repository is.
    host = url.host.toLowerCase();
    path = url.pathname;
  } else {
    // `git@host:owner/repo.git`, or `ssh://git@host:22/owner/repo.git` (whose port is ssh's, not the pages').
    const match = /^(?:ssh:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?[:/](.+)$/.exec(trimmed);
    if (!match) return null;
    host = (match[1] ?? '').toLowerCase();
    path = match[2] ?? '';
  }
  path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?$/.test(host) || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(path) || path.split('/').includes('..')) return null;
  const e = encodeURIComponent;
  const ref = (name: string): string => name.split('/').map(e).join('/');
  if (host === 'github.com' || host.startsWith('github.')) return `https://${host}/${path}/compare/${ref(base)}...${ref(branch)}?expand=1`;
  if (host.includes('gitlab')) return `https://${host}/${path}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${e(branch)}&merge_request%5Btarget_branch%5D=${e(base)}`;
  if (host === 'bitbucket.org') return `https://${host}/${path}/pull-requests/new?source=${e(branch)}&dest=${e(base)}`;
  if (host === 'codeberg.org' || host.includes('gitea') || host.includes('forgejo')) return `https://${host}/${path}/compare/${ref(base)}...${ref(branch)}`;
  return null;
}

// ----- a diff, as lines to draw --------------------------------------------------------------

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'same';

/** A unified diff as lines with what each is; the header lines of a file (`diff --git`, `index`, `---`, `+++`) are `meta`. */
export function diffLines(diff: string): Array<{ kind: DiffLineKind; text: string }> {
  const out: Array<{ kind: DiffLineKind; text: string }> = [];
  let inHunk = false;
  for (const text of diff.replace(/\n$/, '').split('\n')) {
    if (text.startsWith('@@')) {
      inHunk = true;
      out.push({ kind: 'hunk', text });
    } else if (text.startsWith('diff --git')) {
      inHunk = false;
      out.push({ kind: 'meta', text });
    } else if (!inHunk) out.push({ kind: 'meta', text });
    else if (text.startsWith('+')) out.push({ kind: 'add', text });
    else if (text.startsWith('-')) out.push({ kind: 'del', text });
    else out.push({ kind: 'same', text });
  }
  return diff === '' ? [] : out;
}

/**
 * The lines of a diff with where each stands: an added or unchanged line by its number in the file as it is now, a
 * removed one by its number in the file as it was (`was`). Hunks and the lines around them carry none.
 */
export function numberedDiffLines(diff: string): Array<{ kind: DiffLineKind; text: string; line: number | null; was: boolean }> {
  let now = 0;
  let before = 0;
  return diffLines(diff).map((entry) => {
    if (entry.kind === 'hunk') {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(entry.text);
      before = at ? Number(at[1]) : 0;
      now = at ? Number(at[2]) : 0;
      return { ...entry, line: null, was: false };
    }
    if (entry.kind === 'add') return { ...entry, line: now++, was: false };
    if (entry.kind === 'del') return { ...entry, line: before++, was: true };
    if (entry.kind === 'same') {
      before += 1;
      return { ...entry, line: now++, was: false };
    }
    return { ...entry, line: null, was: false };
  });
}

/**
 * A comment on lines of a diff, as it goes into the conversation's field: where (the file, the lines as they are now,
 * or as they were for lines that were removed), the lines themselves quoted, then the comment.
 */
export function lineComment(path: string, lines: ReadonlyArray<{ text: string; line: number | null; was: boolean }>, words: string): string {
  const numbers = lines.filter((entry) => entry.line !== null).map((entry) => entry.line!);
  const was = lines.length > 0 && lines.every((entry) => entry.was);
  const first = numbers.length > 0 ? Math.min(...numbers) : null;
  const last = numbers.length > 0 ? Math.max(...numbers) : null;
  const where = first === null ? '' : first === last ? ` line ${first}` : ` lines ${first}–${last}`;
  const quoted = lines.slice(0, 40).map((entry) => `> ${entry.text}`).join('\n');
  return `On ${path}${where}${was ? ' (as it was)' : ''}:\n${quoted}${lines.length > 40 ? '\n> […]' : ''}\n${words.trim()}\n`;
}

/** A commit message for "everything this task changed", when the user writes none: the task's title, as a subject line. */
export function commitSubject(title: string): string {
  const line = title.replace(/\s+/g, ' ').replace(/…$/, '').trim();
  return (line === '' ? 'Task' : line).slice(0, TASK_TITLE_MAX);
}

// ----- a task's pull request ----------------------------------------------------------------------

/**
 * A task's pull request on its host, as the host's own program says it (GitHub's `gh`: the
 * user's program, signed in by the user; Mozel keeps no token and speaks to no host itself).
 */
export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  /** What its reviewers have decided; null where nothing is asked of them or said by them. */
  review: 'approved' | 'changes' | 'required' | null;
  /** Its checks, counted: those that passed (or were skipped), those that failed, those still under way. */
  checks: { passed: number; failed: number; running: number };
  /** Whether the host could merge it as it stands; null while the host has not worked that out. */
  mergeable: boolean | null;
  /** What reviewers wrote, the newest last. */
  reviews: Array<{ author: string; state: 'approved' | 'changes' | 'commented'; body: string }>;
  /** The checks that failed, by name, with where their details are (a check run's or a status's own address). */
  failing: Array<{ name: string; url: string | null }>;
  /** What the host says of its checks as one word, where the checks were not counted (T3 Code's snapshot of a thread's pull request). */
  checksState?: 'passing' | 'failing' | 'pending';
  /** The branch it goes into, where the host said. */
  base?: string;
}

/** A comment of a review on a line of the change, as the host's API gives it. */
export interface ReviewComment {
  author: string;
  path: string;
  line: number | null;
  body: string;
}

const webAddress = (value: unknown): string | null => (typeof value === 'string' && /^https:\/\/[^\s]+$/.test(value) ? value.slice(0, 2048) : null);

/** The comments of a pull request's reviews on lines (`gh api repos/{owner}/{repo}/pulls/<n>/comments`), read as data. */
export function reviewCommentsFrom(raw: unknown): ReviewComment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => c !== null && typeof c === 'object' && !Array.isArray(c))
    .map((c) => {
      const user = c['user'] && typeof c['user'] === 'object' ? (c['user'] as Record<string, unknown>)['login'] : '';
      const line = typeof c['line'] === 'number' ? c['line'] : typeof c['original_line'] === 'number' ? c['original_line'] : null;
      return { author: typeof user === 'string' ? user.slice(0, 100) : '', path: typeof c['path'] === 'string' ? c['path'].slice(0, 400) : '', line: line !== null && Number.isInteger(line) && line > 0 ? line : null, body: typeof c['body'] === 'string' ? c['body'].slice(0, 4000) : '' };
    })
    .filter((c) => c.body.trim() !== '')
    .slice(0, 60);
}

/** What the task's agent is asked when the user hands it the failing checks: each by name and address, then what to do. */
export function checksAsk(pr: PullRequest): string {
  const lines = pr.failing.map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ''}`);
  return `The checks of pull request #${pr.number} failed:\n${lines.join('\n') || `- ${pr.checks.failed} of them`}\n\nFind out why each failed (its details are at its address, or run it here), fix it, and say what you changed.`;
}

/** What the task's agent is asked when the user hands it the review: what each reviewer said, and each comment on a line. */
export function reviewAsk(pr: PullRequest, comments: readonly ReviewComment[]): string {
  const quote = (words: string): string => words.trim().split('\n').map((line) => `> ${line}`).join('\n');
  const said = pr.reviews
    .filter((review) => review.body.trim() !== '')
    .map((review) => `${review.author || 'A reviewer'} ${review.state === 'changes' ? 'asks for changes' : review.state === 'approved' ? 'approved' : 'wrote'}:\n${quote(review.body)}`);
  const onLines = comments.map((comment) => `On ${comment.path}${comment.line !== null ? ` line ${comment.line}` : ''}, ${comment.author || 'a reviewer'} wrote:\n${quote(comment.body)}`);
  return `Pull request #${pr.number} was reviewed. Answer each point: change what should change, and say what you changed, or why not.\n\n${[...said, ...onLines].join('\n\n') || 'Its reviewers asked for changes without words; read the pull request at its address.'}`;
}

const upper = (value: unknown): string => (typeof value === 'string' ? value.toUpperCase() : '');

/**
 * A pull request from what the host's program prints for one as JSON. The outer fields are as the
 * program prints them (number, url, title, state, isDraft, reviewDecision, mergeable, with lists
 * of checks and reviews); the insides of a check and of a review are as the program documents
 * them. Null for anything that is not a pull request
 * with a number and an address on the web.
 */
/**
 * A script of the user's own for a project (the project's ⚙, "Scripts"): offered with the terminal of that project's
 * conversations and run in one beside the conversation. It may also run by itself in a task's worktree:
 * when the worktree is made (`npm install`; the agent waits for it, as bb's setup script and T3 Code's "run on
 * worktree creation"), or when the task settles (cleaning build output). The command is the user's own line for
 * their shell, typed into it as written.
 */
export interface OwnScript {
  id: string;
  /** The project's folder, as its tasks name it. */
  root: string;
  name: string;
  command: string;
  also: OwnScriptAlso;
}

/**
 * When a script of one's own also runs by itself, besides being offered: never, when a task's worktree is made, when a
 * task settles. 'preview': it is the project's dev server, started and stopped from a conversation's bar (Preview).
 */
export type OwnScriptAlso = null | 'worktree' | 'settle' | 'preview';

/** A conversation's dev server, as its bar shows it: the script's name; not running, starting, or serving at an address. */
export interface PreviewState {
  name: string;
  status: 'off' | 'starting' | 'serving';
  url: string | null;
  /** What the check after the last turn found on its page (main/page-check.ts), while it serves; none before the first. */
  check?: { at: number; problems: string[] } | null;
  /** A check is under way. */
  checking?: boolean;
}

export const OWN_SCRIPTS_MAX = 40;

/** Scripts of one's own read back from the settings file: each of the right kinds and sizes, or left out. */
export function ownScriptsFrom(raw: unknown): OwnScript[] {
  if (!Array.isArray(raw)) return [];
  const out: OwnScript[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const id = typeof r['id'] === 'string' && /^[\w-]{1,64}$/.test(r['id']) ? r['id'] : null;
    const root = typeof r['root'] === 'string' && r['root'].length <= 4096 && /^(\/|[A-Za-z]:[\\/])/.test(r['root']) ? r['root'] : null;
    const name = typeof r['name'] === 'string' ? r['name'].replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    const command = typeof r['command'] === 'string' ? r['command'].replace(/[\r\n]+/g, ' ').trim().slice(0, 2000) : '';
    if (!id || !root || name === '' || command === '' || out.some((had) => had.id === id)) continue;
    out.push({ id, root, name, command, also: r['also'] === 'worktree' || r['also'] === 'settle' || r['also'] === 'preview' ? r['also'] : null });
    if (out.length >= OWN_SCRIPTS_MAX) break;
  }
  return out;
}

/** A way of landing a pull request on the host: its commits as one, kept with a merge commit, or put on top of the base. */
export type MergeWay = 'squash' | 'merge' | 'rebase';
export const MERGE_WAYS: readonly MergeWay[] = ['squash', 'merge', 'rebase'];

/**
 * The ways the host allows for a repository, from what GitHub's program prints for `repo view --json
 * squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed`. What cannot be read is one way: as one commit, as before.
 */
export function mergeWaysFrom(raw: unknown): MergeWay[] {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const ways = MERGE_WAYS.filter((way) => r[way === 'squash' ? 'squashMergeAllowed' : way === 'merge' ? 'mergeCommitAllowed' : 'rebaseMergeAllowed'] === true);
  return ways.length > 0 ? ways : ['squash'];
}

/** A pull request as a line of the list a conversation's `#` offers: enough to name it to an agent. */
export interface PullRequestLine {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  head: string;
  base: string;
  url: string;
  /** Who opened it, and what its reviews decided, where the host said (its list of open ones). */
  author?: string;
  review?: 'approved' | 'changes' | 'required' | null;
}

/** An open pull request of the project's inbox: whether its review is asked of the user. */
export interface InboxLine extends PullRequestLine {
  askedOfMe: boolean;
}

/** The inbox's order: those asking the user's review first, then the newest. */
export function inboxOrder(lines: InboxLine[]): InboxLine[] {
  return [...lines].sort((a, b) => (a.askedOfMe !== b.askedOfMe ? (a.askedOfMe ? -1 : 1) : b.number - a.number));
}

/** What an agent is asked to do with another's pull request: read it against its base and say what is wrong with it. */
export function reviewPullPrompt(pull: PullRequestLine): string {
  return `Review pull request ${pullRequestRef(pull)}\n\nYou are on its branch. Read what it changes against ${pull.base || 'its base'} (git diff ${pull.base ? `origin/${pull.base}` : 'its base'}...HEAD), run what checks it the project has, and say what is wrong with it, most important first, each with the file and line. Change nothing.`;
}

/** What the host's program printed for its list of pull requests, read as data: each line of the right kinds, or left out. */
export function pullRequestLines(raw: unknown): PullRequestLine[] {
  if (!Array.isArray(raw)) return [];
  const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const lines: PullRequestLine[] = [];
  for (const entry of raw.slice(0, 100)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const number = typeof r['number'] === 'number' && Number.isInteger(r['number']) && r['number'] > 0 ? r['number'] : null;
    const url = typeof r['url'] === 'string' && /^https:\/\/[^\s]+$/.test(r['url']) ? r['url'].slice(0, 2048) : null;
    if (number === null || url === null) continue;
    const state = typeof r['state'] === 'string' ? r['state'].toUpperCase() : '';
    const author = r['author'] && typeof r['author'] === 'object' ? text((r['author'] as Record<string, unknown>)['login'], 80) : '';
    const decision = typeof r['reviewDecision'] === 'string' ? r['reviewDecision'] : '';
    const review = decision === 'APPROVED' ? 'approved' : decision === 'CHANGES_REQUESTED' ? 'changes' : decision === 'REVIEW_REQUIRED' ? 'required' : null;
    lines.push({ ...(author ? { author } : {}), ...('reviewDecision' in r ? { review } : {}), number, title: text(r['title'], 200), state: state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open', draft: r['isDraft'] === true, head: text(r['headRefName'], 200), base: text(r['baseRefName'], 200), url });
  }
  return lines;
}

/** A pull request named to an agent: its number, title, where it stands, its branches and its address. */
export function pullRequestRef(pull: PullRequestLine): string {
  const stands = pull.state === 'open' ? (pull.draft ? 'draft' : 'open') : pull.state;
  const branches = pull.head !== '' ? ` · ${pull.head}${pull.base !== '' ? ` into ${pull.base}` : ''}` : '';
  return `#${pull.number} “${pull.title.replace(/[“”]/g, '"')}” · ${stands}${branches} · ${pull.url}`;
}

/**
 * The message as the agent gets it when pull requests were named in it with `#`: the words, then what each pull
 * request is, for those whose number still stands in the words (one that was named and deleted again is not told).
 */
export function withPullRequests(text: string, named: ReadonlyArray<{ number: number; ref: string }>, typed: string): string {
  const used = named.filter((pull) => new RegExp(`(^|[^\\w#])#${pull.number}(?!\\d)`).test(typed));
  if (used.length === 0) return text;
  return `${text.trimEnd()}\n\nPull requests named above, as the repository’s host lists them:\n${used.map((pull) => `- ${pull.ref}`).join('\n')}`;
}

export function pullRequestFrom(raw: unknown): PullRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const number = typeof r['number'] === 'number' && Number.isInteger(r['number']) && r['number'] > 0 ? r['number'] : null;
  const url = typeof r['url'] === 'string' && /^https:\/\/[^\s]+$/.test(r['url']) ? r['url'].slice(0, 2048) : null;
  if (number === null || url === null) return null;
  const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)) : []);
  const checks = { passed: 0, failed: 0, running: 0 };
  for (const check of list(r['statusCheckRollup'])) {
    // A check run says whether it is done and how it ended; a commit status only how it stands.
    const ended = upper(check['conclusion']) || upper(check['state']);
    const done = check['status'] === undefined || upper(check['status']) === 'COMPLETED';
    if (!done || ended === 'PENDING' || ended === 'EXPECTED' || ended === '') checks.running += 1;
    else if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(ended)) checks.passed += 1;
    else checks.failed += 1;
  }
  const failing: Array<{ name: string; url: string | null }> = [];
  for (const check of list(r['statusCheckRollup'])) {
    const ended = upper(check['conclusion']) || upper(check['state']);
    const done = check['status'] === undefined || upper(check['status']) === 'COMPLETED';
    if (!done || ['PENDING', 'EXPECTED', '', 'SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(ended)) continue;
    const name = typeof check['name'] === 'string' ? check['name'] : typeof check['context'] === 'string' ? check['context'] : 'A check';
    failing.push({ name: name.slice(0, 200), url: webAddress(check['detailsUrl']) ?? webAddress(check['targetUrl']) });
  }
  const decision = upper(r['reviewDecision']);
  const state = upper(r['state']);
  const mergeable = upper(r['mergeable']);
  return {
    number,
    url,
    title: typeof r['title'] === 'string' ? r['title'].slice(0, 400) : '',
    state: state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open',
    draft: r['isDraft'] === true,
    review: decision === 'APPROVED' ? 'approved' : decision === 'CHANGES_REQUESTED' ? 'changes' : decision === 'REVIEW_REQUIRED' ? 'required' : null,
    checks,
    mergeable: mergeable === 'MERGEABLE' ? true : mergeable === 'CONFLICTING' ? false : null,
    reviews: list(r['reviews'])
      .map((review) => {
        const said = upper(review['state']);
        const author = review['author'] && typeof review['author'] === 'object' ? (review['author'] as Record<string, unknown>)['login'] : '';
        return {
          author: typeof author === 'string' ? author.slice(0, 100) : '',
          state: said === 'APPROVED' ? ('approved' as const) : said === 'CHANGES_REQUESTED' ? ('changes' as const) : ('commented' as const),
          body: typeof review['body'] === 'string' ? review['body'].slice(0, 4000) : '',
        };
      })
      .filter((review) => review.body.trim() !== '' || review.state !== 'commented')
      .slice(-20),
    failing: failing.slice(0, 20),
  };
}

/** A pull request as Mozel itself kept it (a task's record): read back as data, like anything from a file. */
export function pullRequestKept(raw: unknown): PullRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10_000 ? value : 0);
  const checks = r['checks'] && typeof r['checks'] === 'object' ? (r['checks'] as Record<string, unknown>) : {};
  const from = pullRequestFrom({ number: r['number'], url: r['url'], title: r['title'] });
  if (!from) return null;
  return {
    ...from,
    state: r['state'] === 'merged' || r['state'] === 'closed' ? r['state'] : 'open',
    draft: r['draft'] === true,
    review: r['review'] === 'approved' || r['review'] === 'changes' || r['review'] === 'required' ? r['review'] : null,
    checks: { passed: count(checks['passed']), failed: count(checks['failed']), running: count(checks['running']) },
    mergeable: typeof r['mergeable'] === 'boolean' ? r['mergeable'] : null,
    reviews: (Array.isArray(r['reviews']) ? r['reviews'] : [])
      .filter((review): review is Record<string, unknown> => review !== null && typeof review === 'object' && !Array.isArray(review))
      .map((review) => ({
        author: typeof review['author'] === 'string' ? review['author'].slice(0, 100) : '',
        state: review['state'] === 'approved' ? ('approved' as const) : review['state'] === 'changes' ? ('changes' as const) : ('commented' as const),
        body: typeof review['body'] === 'string' ? review['body'].slice(0, 4000) : '',
      }))
      .slice(-20),
    failing: (Array.isArray(r['failing']) ? (r['failing'] as unknown[]) : [])
      .filter((check): check is Record<string, unknown> => check !== null && typeof check === 'object' && !Array.isArray(check))
      .filter((check) => typeof check['name'] === 'string')
      .map((check) => ({ name: String(check['name']).slice(0, 200), url: webAddress(check['url']) }))
      .slice(0, 20),
  };
}

/** Where a pull request stands, in a few words: what it is, its checks, its reviewers. */
export function pullRequestWords(pr: PullRequest): string {
  const all = pr.checks.passed + pr.checks.failed + pr.checks.running;
  // Checks the host summed up in a word (a thread's pull request as T3 Code keeps it), where none were counted.
  const summed = all === 0 && pr.checksState ? (pr.checksState === 'failing' ? 'checks failing' : pr.checksState === 'pending' ? 'checks pending' : 'checks pass') : '';
  const parts = [
    pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open',
    all === 0 ? summed : pr.checks.failed > 0 ? `${pr.checks.failed} of ${all} checks failed` : pr.checks.running > 0 ? `${pr.checks.passed} of ${all} checks passed so far` : `${all === 1 ? 'Its check' : `All ${all} checks`} passed`,
    pr.state !== 'open' ? '' : pr.review === 'approved' ? 'approved' : pr.review === 'changes' ? 'changes asked for' : pr.review === 'required' ? 'waits for a review' : '',
    pr.state === 'open' && pr.mergeable === false ? 'does not merge as it stands' : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

// ----- a project's scripts ------------------------------------------------------------------------

/** One of the commands a project names for itself (a script of its `package.json`). */
export interface ProjectScript {
  name: string;
  /** What the project wrote for it, as text to read; never run from here. */
  says: string;
}
export interface ProjectScripts {
  /** The program that runs them, told by which lock file the project keeps. */
  runner: 'npm' | 'pnpm' | 'yarn' | 'bun';
  scripts: ProjectScript[];
}

/** A script's name as it may be typed into a shell without a quote: letters, digits and the few signs such names use. */
export const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,79}$/;
/** Scripts with a key of their own, at most. */
export const SCRIPT_KEYS_MAX = 12;

/** Script keys as kept: a plain script name and a key each, a name once, a few at most; anything else is dropped. */
export function scriptKeysFrom(raw: unknown): Array<{ name: string; key: string }> {
  if (!Array.isArray(raw)) return [];
  const kept: Array<{ name: string; key: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { name, key } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !SCRIPT_NAME.test(name) || typeof key !== 'string' || key.trim() === '' || key.length > 60) continue;
    if (kept.some((one) => one.name === name)) continue;
    kept.push({ name, key: key.trim() });
  }
  return kept.slice(0, SCRIPT_KEYS_MAX);
}

/**
 * The scripts a project names, from the text of its `package.json` and the names of the files
 * beside it. What a script would run is the project's own text and is only shown; a name that
 * could be more than a name to a shell is left out.
 */
export function scriptsFrom(packageJson: string, beside: readonly string[]): ProjectScripts {
  const runner = beside.includes('pnpm-lock.yaml') ? 'pnpm' : beside.includes('yarn.lock') ? 'yarn' : beside.includes('bun.lock') || beside.includes('bun.lockb') ? 'bun' : 'npm';
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch {
    return { runner, scripts: [] };
  }
  const found = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>)['scripts'] : null;
  if (!found || typeof found !== 'object' || Array.isArray(found)) return { runner, scripts: [] };
  const scripts = Object.entries(found as Record<string, unknown>)
    .filter(([name, says]) => SCRIPT_NAME.test(name) && typeof says === 'string')
    .slice(0, 40)
    .map(([name, says]) => ({ name, says: String(says).replace(/\s+/g, ' ').trim().slice(0, 160) }));
  return { runner, scripts };
}

/** What is typed into the terminal to run one of them. Null for a name that is not one of the project's. */
export function scriptCommand(scripts: ProjectScripts, name: string): string | null {
  return SCRIPT_NAME.test(name) && scripts.scripts.some((script) => script.name === name) ? `${scripts.runner} run ${name}` : null;
}
