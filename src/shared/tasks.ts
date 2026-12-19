// Tasks: work given to an agent. A task is a prompt for one of the user's agent presets in a
// project, with its own branch and worktree (or the project's checkout, by choice) and the terminal
// session its agent runs in. The rules without I/O live here: naming, status, ordering, which files
// a new worktree gets, and where a pushed branch can be proposed. Main keeps the list and runs Git
// (main/tasks.ts, main/git.ts, main/git-write.ts); the page draws it (renderer/components/tasks.ts).

import { agoWords, type Bead, type ThreadSummary } from './agent.ts';
import { plainLines } from './notify-words.ts';
import type { PtySessionInfo } from './ipc.ts';
import type { TaskIssue } from './task-issue.ts';

/** Where a task's agent works: its own worktree and branch, or the project's checkout. */
export type TaskIsolation = 'worktree' | 'local';

/** How a task ended, if it has. */
export interface TaskOutcome {
  how: 'merged' | 'pushed' | 'discarded';
  at: number;
  /** The host page where the pushed branch can be proposed, when the host is known. */
  url?: string | null;
}

/** Another repository a task works in, in its own worktree (Task.extras). */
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
  /** The checkout Git is asked about: the repository's main checkout for a task with a worktree, otherwise the checkout containing the folder (the folder itself when there is none). */
  root: string;
  /** False when `root` is not a Git repository: such a task has no branch and nothing to review. */
  repository: boolean;
  isolation: TaskIsolation;
  /** The task's own branch (`mozel/…`), or null for a task in the project's checkout. */
  branch: string | null;
  /** The branch the task started from, and its commit at that time. */
  base: string | null;
  baseCommit: string | null;
  /** Where the agent works: the task's worktree, or the folder it was made for. */
  folder: string;
  /** Its agent's terminal session; null before it started and after Mozel closed. */
  sessionId: string | null;
  /** Its agent's conversation, when the preset uses one of Mozel's own (shared/agent.ts); null for an agent in a terminal. */
  threadId: string | null;
  /** Its agent's terminal tab, which behaves like any terminal tab (found, renamed, moved, split, closed with the tabs). Null before the agent started; an id of a closed tab once the user closed it (the agent keeps running). */
  tabId: string | null;
  createdAt: number;
  /** Creation state (the worktree, its files): in progress, done, or failed with `error`. */
  phase: 'preparing' | 'ready' | 'failed';
  error: string | null;
  /** A notice about how it was made, though it succeeded (the requested files were too many to copy). */
  note: string | null;
  /** What was copied into the worktree from the main checkout (`.worktreeinclude`), for the record. */
  copied: number;
  outcome: TaskOutcome | null;
  /** The task's pull request as the host last reported it, when one was opened or checked from here; null otherwise. Stored so the review can show it without asking the host: the host is asked only on a press. */
  pull: PullRequest | null;
  /** The conversation whose agent requested this task (Mozel's MCP server): it is notified when the task ends a turn. */
  askedBy: string | null;
  /** The conversation whose agent started it: through the door (as `askedBy`), or by running a workflow it is a phase of. A task with a parent is a child: it starts no tasks and appears under its parent. Absent on the user's own tasks and on older tasks (`parentOf` reads `askedBy` for those). */
  parent?: string;
  /** A helper its host made for the conversation `parent` (T3's lineage), with no transcript of its own: shown as part of its lead, with its own row only while it waits for the user (`subagentHasRow`). A sub-agent with its own transcript is not marked: it is a normal child. */
  subagent?: true;
  /** A lead's team colour (0 to 5), chosen at creation (`teamFor`); absent on a child, which uses its lead's. */
  team?: number;
  /** On a lead: its children may talk to each other (shared/team.ts). Off by default. */
  teamTalk?: boolean;
  /** The issue it was started from (shared/task-issue.ts): linked, and closed by its pull request. */
  issue?: TaskIssue;
  /** The task it is stacked on: its branch started from that task's, and its pull request targets it; null when on the project's base. */
  stackedOn: string | null;
  /** A conversation without a project: a thread in T3 Code's "No project". Absent on Mozel's own tasks (`isQuick` identifies those). */
  quick?: boolean;
  /** Other repositories it works in, each in its own worktree on a branch named after the task: the main checkout, the worktree, the branch, and the start commit. Absent when none. */
  extras?: TaskExtra[];
  /** Archived: out of the list, its worktree removed. */
  archivedAt: number | null;
  /** The first of its ten reserved ports: its agent, terminals and scripts read it as MOZEL_PORT. */
  port?: number | null;
  /** When its worktree was released after it settled, with nothing lost. Its branch stays; restoring recreates the worktree from it. Absent (or null) while the worktree exists. */
  cleared?: number | null;
  /** Files the user has viewed in the review, each with its content hash at the time: changed again, it is new. */
  viewed?: Record<string, string>;
  /** Set on tasks given the same prompt, each with a different agent: the race they belong to (compared in the review). */
  race?: string;
  /** When its work was applied to the project's folder to try (not committed); absent when it is not there. */
  handed?: number;
  /** The user's labels: shown on its row, filterable in the sidebar. */
  labels?: string[];
  /** Where the user put it on its project's board; absent: where its state puts it (`boardStage`). */
  stage?: TaskStage;
  /** Who named it, once someone did: the user (never auto-renamed again) or its agent. */
  named?: 'you' | 'agent';
}

/** A project board's columns: to do, doing, in review, done. */
export type TaskStage = 'todo' | 'doing' | 'review' | 'done';
export const TASK_STAGES: readonly TaskStage[] = ['todo', 'doing', 'review', 'done'];
export const STAGE_NAMES: Record<TaskStage, string> = { todo: 'To do', doing: 'Doing', review: 'In review', done: 'Done' };

/**
 * A task's board column: where the user put it, else where its state puts it. Landed (merged, pushed,
 * its pull request merged) is done; working, asking or stopped on an error is doing; changes to read,
 * or an open pull request, is in review; idle with nothing to read is done. An unseen answer is an
 * ended turn: what it changed decides, not the call. To do holds what the user put there and saved
 * drafts.
 */
export function boardStage(task: Pick<Task, 'stage' | 'outcome' | 'pull'>, bead: 'waits' | 'failed' | 'works' | 'review' | 'quiet', more: { answered?: boolean; changed?: boolean } = {}): TaskStage {
  if (task.stage) return task.stage;
  if (task.outcome || task.pull?.state === 'merged') return 'done';
  if (bead === 'works' || bead === 'failed' || (bead === 'waits' && more.answered !== true)) return 'doing';
  if (bead === 'review' || more.changed === true || task.pull?.state === 'open') return 'review';
  return 'done';
}

/** A task saved for later: its prompt, agent and project, nothing started (a backlog card). */
export interface TaskDraft {
  id: string;
  prompt: string;
  presetId: string;
  /** Its project's folder. */
  folder: string;
  createdAt: number;
  /** Why its agent was chosen, in the home field's words (shared/quick-tasks.ts); absent when the user chose in the desk. */
  why?: string;
  /** Why it could not be started automatically; null or absent when nothing failed. Not retried until pressed. */
  error?: string | null;
  /** Being started now (its worktree, its agent): never stored on disk. */
  starting?: boolean;
}

export const DRAFTS_MAX = 200;
export const DRAFT_WHY_MAX = 120;
export const DRAFT_ERROR_MAX = 300;

/** A stored draft, validated: each field of the right type, or null. */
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
const TASK_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,23}$/u;
const TASK_LABELS_MAX = 5;

/** Labels from the user's input ("bug, ui"): each once (case-insensitive), at most five. */
export function labelsFrom(words: string): string[] {
  const out: string[] = [];
  for (const part of words.split(',')) {
    const label = part.replace(/\s+/g, ' ').trim();
    if (TASK_LABEL.test(label) && !out.some((one) => one.toLowerCase() === label.toLowerCase())) out.push(label);
  }
  return out.slice(0, TASK_LABELS_MAX);
}

/** Identifies a race of tasks. */
export const RACE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The conversation that started a task (its parent), or null for one the user started. */
export function parentOf(task: Pick<Task, 'parent' | 'askedBy'>): string | null {
  return task.parent ?? task.askedBy ?? null;
}

/** Whether a child gets its own row under its lead. A helper (`subagent`, no transcript) has none by default and shows as part of its lead; it gets one only while it waits for the user (an approval or question of its own). Any other child (with its own transcript, or a task the lead started) keeps its row. */
export function subagentHasRow(task: Pick<Task, 'subagent'>, status: string | undefined): boolean {
  return task.subagent !== true || status === 'waiting';
}

/** Number of team colours for leads (renderer/lib/team-hue.ts folds them onto the first four hues). */
export const TEAM_COUNT = 6;

export type FigureLevel = 'lead' | 'child';

/** A new lead's colour in a project: the first no other lead there uses, else the least used (the first of those). Stored on the task for its whole life, so it never changes. */
export function teamFor(tasks: ReadonlyArray<Pick<Task, 'root' | 'archivedAt' | 'team' | 'parent' | 'askedBy'>>, root: string): number {
  const worn = new Array<number>(TEAM_COUNT).fill(0);
  for (const task of tasks) if (task.root === root && task.archivedAt === null && parentOf(task) === null && task.team !== undefined) worn[task.team] = (worn[task.team] ?? 0) + 1;
  let best = 0;
  for (let index = 1; index < TEAM_COUNT; index += 1) if (worn[index]! < worn[best]!) best = index;
  return best;
}

/** A stable colour from an id: for a lead stored without a colour, or a child whose lead is gone. */
function teamOfId(id: string): number {
  let hash = 7;
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  return hash % TEAM_COUNT;
}

/** An agent figure: a lead (started by the user) or a child, and its lead's team colour. */
export function figureOf(task: Pick<Task, 'id' | 'parent' | 'askedBy' | 'team'>, tasks: ReadonlyArray<Pick<Task, 'id' | 'threadId' | 'parent' | 'askedBy' | 'team' | 'createdAt'>>): { level: FigureLevel; team: number; face: number } {
  // A child's face: its index among its parent's children, in creation order.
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
    // Its lead is archived: still a child, with a stable colour of its own.
    if (!up) return { level: 'child', team: teamOfId(parent), face: Math.max(0, face) };
    top = up;
  }
  return { level: top === task ? 'lead' : 'child', team: top.team ?? teamOfId(top.id), face: top === task ? 0 : Math.max(0, face) };
}

/** What a task changed, read from Git. */
export interface TaskChanges {
  /** Commits on the task's branch that its base does not have. */
  ahead: number;
  /** Files with uncommitted changes (tracked or new). */
  dirty: number;
  /** Lines added and removed since the start, committed or not (new files in full): the change's size. */
  added: number;
  removed: number;
  /** Every file that differs from the start, committed or not. */
  files: TaskFile[];
  /** The commit the diff is read against (where the task's branch left its base). */
  against: string | null;
  /** The base branch has commits the task lacks: a merge will not be a fast-forward. */
  behind: number;
  /** When it has: the files that merging the base would leave in conflict (the task's commits only); absent when none. */
  conflicts?: string[];
  /** The branch against its remote, as the conversation's host reports it (T3 Code's git status for a thread): the upstream's name, `git branch -vv`'s ahead and behind, and whether the repository has a remote. Absent on Mozel's own tasks. */
  remote?: { upstream: string | null; ahead: number; behind: number; hasRemote: boolean };
}

export interface TaskFile {
  path: string;
  /** Git's status letter: A added, M modified, D deleted, R renamed; "?" for an untracked file. */
  status: string;
  untracked: boolean;
  /** A short hash of the file's current content ("gone" for a removed file): the review uses it to know what was viewed. */
  hash?: string;
}

/** One commit on a task's branch, with its changed files (the review reads a task commit by commit). */
export interface TaskCommit {
  sha: string;
  subject: string;
  at: number;
  files: TaskFile[];
}

/** A list of files for a sentence: at most eight, then how many more. */
function filesWords(files: readonly string[]): string {
  return `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`;
}

/** What start_task's answer tells a lead about where its child starts: from the lead's branch as last committed and back into it, or, for independent work, from the project's base. */
export function childStartWords(start: { leadBranch: string | null; base: string | null }, pending: readonly string[]): string {
  if (start.leadBranch === null) return start.base ? `It starts from ${start.base}, apart from your work.` : '';
  const left = pending.length > 0 ? ` What you have not committed is not in it (${filesWords(pending)}): commit first what it needs.` : '';
  return `It starts from your branch ${start.leadBranch} as last committed, and is merged back into it.${left}`;
}

/** Added under a child's prompt when its parent task had uncommitted work (which is not in the child's worktree). */
export function childPendingNote(leadBranch: string, pending: readonly string[]): string {
  return `(Mozel: your worktree starts from ${leadBranch} as last committed. The task that started you had changes it had not committed in ${filesWords(pending)}; they are not in your worktree.)`;
}

/** Maximum files in a task's "viewed" record. */
export const VIEWED_MAX = 500;

const TASK_TITLE_MAX = 72;
export const TASK_PROMPT_MAX = 20_000;

/** A task's title: the first meaningful line of its prompt, cut at a word. */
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

/** A title as branch words: lower-case ASCII letters and digits joined by hyphens, at most 32 characters, cut at a word. A title with none (Japanese, symbols) gives "task": the id's six characters that follow keep branches distinct. */
export function slugOf(title: string): string {
  const words = title
    .normalize('NFKD')
    // After normalising, an accent is its own mark: it is dropped and its letter stays ("déjà" is "deja", not "de ja").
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

/** `mozel/<slug>-<first six of the id>`: the only kind of new branch name Mozel passes to Git. */
export function branchFor(title: string, id: string, prefix = 'mozel'): string {
  return `${BRANCH_PREFIX.test(prefix) ? prefix : 'mozel'}/${slugOf(title)}-${id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`;
}

/** The prefix of a task's branch: one word of lower-case letters, digits and dashes; `mozel` (not a setting). */
const BRANCH_PREFIX = /^[a-z0-9][a-z0-9-]{0,29}$/;

/** A branch name Mozel made (see `branchFor`): one word, a slash, and the task's words with its id. */
export function isTaskBranch(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,29}\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 80;
}

/** Where a task's block of ports starts, and its size (MOZEL_PORT is the first). */
export const TASK_PORT_FIRST = 41_000;
export const TASK_PORT_BLOCK = 10;

/** The first port of the first block no other task holds. */
export function freePortBlock(taken: ReadonlyArray<number | null | undefined>): number {
  const used = new Set(taken.filter((port): port is number => typeof port === 'number'));
  for (let port = TASK_PORT_FIRST; port < 65_000; port += TASK_PORT_BLOCK) if (!used.has(port)) return port;
  return TASK_PORT_FIRST;
}

/** The environment every program of a task gets besides the user's own: which task, where its files are, its branch and base, and its port block. */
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

/** A name a preset may set: a valid shell variable name not starting with MOZEL_ (reserved for the task). */
export const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/** A preset's KEY=value lines as an environment; invalid lines and MOZEL_… names are dropped. */
export function presetEnvironment(lines: readonly string[] | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of lines ?? []) {
    const match = ENV_LINE.exec(line.trim());
    if (match && !match[1]!.startsWith('MOZEL_')) env[match[1]!] = match[2]!;
  }
  return env;
}

/** What a task's agent is told when merging its base stopped on conflicts: the files, and to finish the merge itself. */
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

/** The folder name of a task's worktree: the last segment of its branch. */
export function worktreeNameFor(branch: string): string {
  return branch.split('/').pop() ?? branch;
}

// ----- task status -----

type TaskStatusKind = 'preparing' | 'failed' | 'needs-you' | 'working' | 'review' | 'idle' | 'landed';

export interface TaskStatus {
  kind: TaskStatusKind;
  /** In a few words, for the row. */
  text: string;
}

type SessionFacts = Pick<PtySessionInfo, 'status' | 'agent' | 'ai' | 'exitCode'>;
/** The task's conversation state, when its agent is one of Mozel's own conversations (shared/agent.ts). */
type ThreadFacts = Pick<ThreadSummary, 'status' | 'statusText' | 'waiting' | 'unseen' | 'doing'> & Partial<Pick<ThreadSummary, 'failed'>>;

/**
 * A task's status, from its session, from Git and from what was done with it. Never stored: a
 * "working" that outlived its agent would be a lasting lie.
 *
 * - An agent waiting for the user comes first: its hooks say so, or (without hooks) the window marked
 *   its session when it went quiet (`attention`).
 * - An agent at work: its hooks say so, or its terminal is printing.
 * - Otherwise changes make it "to review".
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
  // A conversation states its status exactly: it asks, it failed, it works, or it said something the
  // user has not seen yet.
  if (thread) {
    if (thread.waiting > 0 || thread.status === 'waiting') return { kind: 'needs-you', text: 'asks you' };
    if (thread.status === 'working' || thread.status === 'starting') return { kind: 'working', text: thread.doing || 'working' };
    // Failed: it stays failed (its own mark) until its next turn, seen or not.
    if (thread.status === 'failed') return { kind: 'failed', text: thread.failed ?? 'stopped' };
    // Its last answer waits until the user has seen it.
    if (thread.unseen) return { kind: 'needs-you', text: 'answered' };
  }
  // An agent holds the terminal. A quiet session with no AI in it is the shell the agent left behind
  // (a session is checked for who went quiet before it counts as idle): nothing waits and nothing works.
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

/** A task's sidebar mark: four shapes, distinguishable without colour. A full dot waits for the user, a ring works, a square has changes to read, a small dot is quiet. */
export function beadOfStatus(kind: TaskStatusKind): Bead {
  if (kind === 'needs-you') return 'waits';
  if (kind === 'failed') return 'failed';
  if (kind === 'working' || kind === 'preparing') return 'works';
  return kind === 'review' ? 'review' : 'quiet';
}

/** How long something has waited, briefly: "now", "3 m", "2 h", "4 d". */
export function waitedWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

type LineFacts = Pick<ThreadSummary, 'ask' | 'askAt' | 'lastSaid' | 'doing' | 'updatedAt'>;

/** What the line may add besides the conversation: the change's size and its pull request. */
interface LineExtras {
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

/** The line under a conversation's row title: what it asks and how long it has waited; why it stopped; what it answered; what it is doing; the change's size and its pull request; when it finished. The bead beside it shows the state by its shape. */
export function beadLine(status: TaskStatus, thread: LineFacts | null, extras: LineExtras = {}): string {
  const says = beadSays(status, thread, extras);
  return says.since !== null ? `${says.text} · waits ${waitedWords((extras.now ?? Date.now()) - says.since)}` : says.text;
}

/** The line in two parts for a row: the text, and since when it has waited (the row draws the time separately, whole beside text it may cut, and keeps it ticking). `since` is null when nothing is asked. */
export function beadSays(status: TaskStatus, thread: LineFacts | null, extras: LineExtras = {}): { text: string; since: number | null } {
  const say = (text: string) => ({ text, since: null });
  const pull = extras.pull ?? null;
  switch (status.kind) {
    case 'failed':
      return say(`Failed: ${status.text}`);
    case 'needs-you': {
      const ask = thread?.ask ?? null;
      if (ask) {
        // Phrased as the turn's card asks (Run …?, Change …?), when the request says what it is.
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
      // Its text without Markdown marks (so a row does not read "Answered: **Done.** I chang…").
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

/** Urgency order of the marks: needs you, failed, to review, working, quiet. */
export const BEAD_RANK: Record<Bead, number> = { waits: 0, failed: 1, review: 2, works: 3, quiet: 4 };

/** The hover card for a conversation's row: its full line and what the row has no room for (time working, its pull request with reviewer comments, queued messages, its last words). */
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

// ----- .worktreeinclude -----

interface IncludeRules {
  /** Pathspecs for `git ls-files --others` (with glob magic): the files a pattern could name. */
  pathspecs: string[];
  /** Whether a path (forward slashes, relative to the repository) is requested: the last matching pattern decides. */
  matches: (path: string) => boolean;
}

function globToRegExp(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // `**/` is any number of folders, including none; a bare `**` is anything.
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
 * The patterns of a `.worktreeinclude` file, in the subset of gitignore syntax such a file needs: one
 * pattern per line, `#` for a comment, `!` to negate an earlier line, a trailing `/` for a folder and
 * its contents, a pattern without a slash at any depth, one with a slash from the repository root.
 * Character classes and escapes are not supported: a line with `[` or `\` is skipped.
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
    // A name matches the file itself and, as a folder name, everything in it.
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

// ----- where a pushed branch can be proposed -----

/**
 * The host's page for proposing a branch, from the remote's URL: GitHub's "compare" with the form
 * open, GitLab's new merge request, Bitbucket's new pull request, Gitea's and Forgejo's compare. Null
 * for a remote that is not `https` or `ssh` to a named host (a path on disk). An unknown host gets
 * GitHub's shape only when its name is one of the known ones.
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
    // With its port, if any: the pages are served where the repository is.
    host = url.host.toLowerCase();
    path = url.pathname;
  } else {
    // `git@host:owner/repo.git`, or `ssh://git@host:22/owner/repo.git` (whose port is ssh's, not the web pages').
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

// ----- a diff, as lines to draw -----

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'same';

/** A unified diff as typed lines; a file's header lines (`diff --git`, `index`, `---`, `+++`) are `meta`. */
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

/** A diff's lines with their positions: an added or unchanged line by its number in the new file, a removed one by its number in the old file (`was`). Hunk headers and file headers have none. */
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

/** A comment on diff lines as it goes into the conversation's field: the location (file, new line numbers, or old ones for removed lines), the quoted lines, then the comment. */
export function lineComment(path: string, lines: ReadonlyArray<{ text: string; line: number | null; was: boolean }>, words: string): string {
  const numbers = lines.filter((entry) => entry.line !== null).map((entry) => entry.line!);
  const was = lines.length > 0 && lines.every((entry) => entry.was);
  const first = numbers.length > 0 ? Math.min(...numbers) : null;
  const last = numbers.length > 0 ? Math.max(...numbers) : null;
  const where = first === null ? '' : first === last ? ` line ${first}` : ` lines ${first}–${last}`;
  const quoted = lines.slice(0, 40).map((entry) => `> ${entry.text}`).join('\n');
  return `On ${path}${where}${was ? ' (as it was)' : ''}:\n${quoted}${lines.length > 40 ? '\n> […]' : ''}\n${words.trim()}\n`;
}

/** A commit message for "everything this task changed" when the user writes none: the task's title as the subject. */
export function commitSubject(title: string): string {
  const line = title.replace(/\s+/g, ' ').replace(/…$/, '').trim();
  return (line === '' ? 'Task' : line).slice(0, TASK_TITLE_MAX);
}

// ----- a task's pull request -----

/** A task's pull request on its host, as the host's CLI reports it (GitHub's `gh`, signed in by the user; Mozel keeps no token and talks to no host itself). */
export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  /** The reviewers' decision; null when no review was requested or given. */
  review: 'approved' | 'changes' | 'required' | null;
  /** Its checks, counted: passed (or skipped), failed, pending. */
  checks: { passed: number; failed: number; running: number };
  /** Whether the host could merge it as is; null while the host has not computed that. */
  mergeable: boolean | null;
  /** Reviewer comments, newest last. */
  reviews: Array<{ author: string; state: 'approved' | 'changes' | 'commented'; body: string }>;
  /** Failed checks by name, with their details URL (a check run's or a status's own). */
  failing: Array<{ name: string; url: string | null }>;
  /** The host's one-word check summary, when checks were not counted (T3 Code's snapshot of a thread's pull request). */
  checksState?: 'passing' | 'failing' | 'pending';
  /** The target branch, when the host said. */
  base?: string;
}

/** A review comment on a line of the change, as the host's API returns it. */
export interface ReviewComment {
  author: string;
  path: string;
  line: number | null;
  body: string;
}

const webAddress = (value: unknown): string | null => (typeof value === 'string' && /^https:\/\/[^\s]+$/.test(value) ? value.slice(0, 2048) : null);

/** Line comments of a pull request's reviews (`gh api repos/{owner}/{repo}/pulls/<n>/comments`), read as untrusted data. */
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

/** The prompt when the user hands the failing checks to the task's agent: each by name and URL, then what to do. */
export function checksAsk(pr: PullRequest): string {
  const lines = pr.failing.map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ''}`);
  return `The checks of pull request #${pr.number} failed:\n${lines.join('\n') || `- ${pr.checks.failed} of them`}\n\nFind out why each failed (its details are at its address, or run it here), fix it, and say what you changed.`;
}

/** The prompt when the user hands the review to the task's agent: what each reviewer said, and each line comment. */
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
 * A user script for a project (the project's ⚙, "Scripts"): offered with the terminal of the
 * project's conversations and run in one beside the conversation. It may also run automatically in a
 * task's worktree: when the worktree is created (`npm install`; the agent waits for it) or when the
 * task settles (cleaning build output). The command is the user's own shell line, typed as written.
 */
export interface OwnScript {
  id: string;
  /** The project's folder, as its tasks name it. */
  root: string;
  name: string;
  command: string;
  also: OwnScriptAlso;
}

/** When a user script also runs automatically: never, on worktree creation, or when a task settles. 'preview': it is the project's dev server, started and stopped from a conversation's bar (Preview). */
type OwnScriptAlso = null | 'worktree' | 'settle' | 'preview';

/** A conversation's dev server, as its bar shows it: the script's name; stopped, starting, or serving at a URL. */
export interface PreviewState {
  name: string;
  status: 'off' | 'starting' | 'serving';
  url: string | null;
  /** What the check after the last turn found on its page (main/page-check.ts), while it serves; none before the first. */
  check?: { at: number; problems: string[] } | null;
  /** A check is running. */
  checking?: boolean;
}

const OWN_SCRIPTS_MAX = 40;

/** User scripts read back from the settings file: each of the right types and sizes, or dropped. */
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

/** A merge method on the host: squash, merge commit, or rebase. */
export type MergeWay = 'squash' | 'merge' | 'rebase';
const MERGE_WAYS: readonly MergeWay[] = ['squash', 'merge', 'rebase'];

/** The methods the host allows for a repository, from `gh repo view --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed`. If unreadable: squash only. */
export function mergeWaysFrom(raw: unknown): MergeWay[] {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const ways = MERGE_WAYS.filter((way) => r[way === 'squash' ? 'squashMergeAllowed' : way === 'merge' ? 'mergeCommitAllowed' : 'rebaseMergeAllowed'] === true);
  return ways.length > 0 ? ways : ['squash'];
}

/** A pull request as an item of a conversation's `#` list: enough to name it to an agent. */
export interface PullRequestLine {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  head: string;
  base: string;
  url: string;
  /** Its author and review decision, when the host said (its list of open ones). */
  author?: string;
  review?: 'approved' | 'changes' | 'required' | null;
}

/** An open pull request in the project's inbox: whether the user's review is requested. */
export interface InboxLine extends PullRequestLine {
  askedOfMe: boolean;
}

/** The inbox's order: review requests to the user first, then newest. */
export function inboxOrder(lines: InboxLine[]): InboxLine[] {
  return [...lines].sort((a, b) => (a.askedOfMe !== b.askedOfMe ? (a.askedOfMe ? -1 : 1) : b.number - a.number));
}

/** The prompt for reviewing someone else's pull request: read it against its base and say what is wrong. */
export function reviewPullPrompt(pull: PullRequestLine): string {
  return `Review pull request ${pullRequestRef(pull)}\n\nYou are on its branch. Read what it changes against ${pull.base || 'its base'} (git diff ${pull.base ? `origin/${pull.base}` : 'its base'}...HEAD), run what checks it the project has, and say what is wrong with it, most important first, each with the file and line. Change nothing.`;
}

/** The host CLI's pull request list, read as untrusted data: each row of the right types, or dropped. */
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

/** A pull request named to an agent: number, title, state, branches and URL. */
export function pullRequestRef(pull: PullRequestLine): string {
  const stands = pull.state === 'open' ? (pull.draft ? 'draft' : 'open') : pull.state;
  const branches = pull.head !== '' ? ` · ${pull.head}${pull.base !== '' ? ` into ${pull.base}` : ''}` : '';
  return `#${pull.number} “${pull.title.replace(/[“”]/g, '"')}” · ${stands}${branches} · ${pull.url}`;
}

/** The message with pull requests named by `#`: the text, then each pull request whose number is still in the text (one named and deleted again is left out). */
export function withPullRequests(text: string, named: ReadonlyArray<{ number: number; ref: string }>, typed: string): string {
  const used = named.filter((pull) => new RegExp(`(^|[^\\w#])#${pull.number}(?!\\d)`).test(typed));
  if (used.length === 0) return text;
  return `${text.trimEnd()}\n\nPull requests named above, as the repository’s host lists them:\n${used.map((pull) => `- ${pull.ref}`).join('\n')}`;
}

/** A pull request from the host program's JSON (`gh pr view --json`): null unless it has a number and an https URL. */
export function pullRequestFrom(raw: unknown): PullRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const number = typeof r['number'] === 'number' && Number.isInteger(r['number']) && r['number'] > 0 ? r['number'] : null;
  const url = typeof r['url'] === 'string' && /^https:\/\/[^\s]+$/.test(r['url']) ? r['url'].slice(0, 2048) : null;
  if (number === null || url === null) return null;
  const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)) : []);
  const checks = { passed: 0, failed: 0, running: 0 };
  for (const check of list(r['statusCheckRollup'])) {
    // A check run says whether it is done and how it ended; a commit status only its state.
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

/** A pull request from a task's stored record, validated like any file contents. */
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

/** A pull request's state in a few words: what it is, its checks, its reviewers. */
export function pullRequestWords(pr: PullRequest): string {
  const all = pr.checks.passed + pr.checks.failed + pr.checks.running;
  // Checks the host summed up in a word (a thread's pull request as T3 Code stores it), when none were counted.
  const summed = all === 0 && pr.checksState ? (pr.checksState === 'failing' ? 'checks failing' : pr.checksState === 'pending' ? 'checks pending' : 'checks pass') : '';
  const parts = [
    pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open',
    all === 0 ? summed : pr.checks.failed > 0 ? `${pr.checks.failed} of ${all} checks failed` : pr.checks.running > 0 ? `${pr.checks.passed} of ${all} checks passed so far` : `${all === 1 ? 'Its check' : `All ${all} checks`} passed`,
    pr.state !== 'open' ? '' : pr.review === 'approved' ? 'approved' : pr.review === 'changes' ? 'changes asked for' : pr.review === 'required' ? 'waits for a review' : '',
    pr.state === 'open' && pr.mergeable === false ? 'does not merge as it stands' : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

// ----- a project's scripts -----

/** One of the commands a project names for itself (a script in its `package.json`). */
interface ProjectScript {
  name: string;
  /** The project's script text, for display only; never run from here. */
  says: string;
}
export interface ProjectScripts {
  /** The package manager that runs them, from the lock file the project has. */
  runner: 'npm' | 'pnpm' | 'yarn' | 'bun';
  scripts: ProjectScript[];
}

/** A script name that can be typed into a shell without quoting: letters, digits and the few signs such names use. */
export const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,79}$/;
/** Maximum scripts with their own key binding. */
export const SCRIPT_KEYS_MAX = 12;

/** Stored script keys, sanitized: a plain script name and a key each, each name once, a few at most. */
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

/** The scripts a project names, from its `package.json` text and the names of the files beside it. A script's command is the project's own text and is only shown; a name that a shell could read as more than a name is dropped. */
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

/** What is typed into the terminal to run one. Null for a name that is not one of the project's. */
export function scriptCommand(scripts: ProjectScripts, name: string): string | null {
  return SCRIPT_NAME.test(name) && scripts.scripts.some((script) => script.name === name) ? `${scripts.runner} run ${name}` : null;
}
