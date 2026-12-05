// Tasks: the list, and what is done with one (docs/decisions/0006-ade.md).
// The rules are in shared/tasks.ts; Git is main/git.ts (looking) and main/git-write.ts
// (changing). This file keeps the list in the profile, makes a task (its worktree, the files it
// is given, its agent in a terminal session) and carries out what the page asks for.
//
// It knows nothing of windows or terminals itself: what starts and ends a session is given to
// it, so that the whole life of a task can be run in a test with a repository made for it.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { worktreeSpecFrom } from '../shared/worktree-spec.ts';
import { branchKept } from '../shared/task-names.ts';
import path from 'node:path';
import type { AgentPreset, PtySessionInfo, TaskLast } from '../shared/ipc.ts';
import { isTaskBranch, parentOf, TASK_EXTRAS_MAX, TASK_STAGES, TEAM_COUNT, type TaskExtra, teamFor, type TaskStage, branchFor, commitSubject, isPlainRef, proposeUrl, pullRequestKept, TASK_PROMPT_MAX, titleOf, worktreeNameFor, type PullRequest, type Task, type TaskChanges, type TaskCommit, type TaskFile, type TaskIsolation, VIEWED_MAX, RACE_ID, labelsFrom, type TaskOutcome, freePortBlock, presetEnvironment, taskEnvironment } from '../shared/tasks.ts';
import { addedForCommit, addedSince, changesAgainst, commitOf, gitChangesText, gitCommitDiff, gitCommitFiles, gitCommitsSince, gitDiffAgainst, gitStart, gitStatus, commitsAfter, headCommit, originUrl, repoFacts } from './git.ts';
import { filesOfDiff, hunkPatch, hunksPatch, searchFileDiff, SEARCH_HITS_MAX, type DiffHit } from '../shared/diff-view.ts';
import { secretsInDiff, type SecretFound } from '../shared/secret-scan.ts';
import { abortMerge, addWorktree, commitAll, commitChosen, commitSome, copyIncluded, deleteBranch, fetchBranch, headOf, initSubmodules, isKnownElsewhere, isMergedInto, isPushed, mergeBaseIn, mergeInto, mergeInWorktree, pushBranch, pushMoved, rebaseOnto, removeWorktree, renameTaskBranch, restoreFileTo, reverseApply, restoreWorktree, type GitResult } from './git-write.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';
import { taskIssueFrom, type TaskIssue } from '../shared/task-issue.ts';
import { aiChoiceFrom, type AiChoice } from '../shared/mozel-ai.ts';

export interface TaskManagerDeps {
  /** `tasks.json` in the profile. */
  file: string;
  /** Where each task's prompt is kept as a file of its own (it is handed to the agent from there). */
  promptsDir: string;
  /** Where the worktrees of tasks are made, unless the user chose another folder (`worktreeHome`). */
  worktreesDir: string;
  /** The folder the user chose for worktrees (the `worktreeDir` setting); null for `worktreesDir`. */
  worktreeHome?: () => string | null;
  /** Another repository's worktree that was kept as its task was put away, having work in it (said to the user). */
  extrasKept?: (title: string, folders: string[]) => void;
  /** The project's own variables for a program started in it (the project's settings; main/project-env.ts). */
  projectEnv?: (root: string) => Promise<Record<string, string>>;
  /** Every folder worktrees were made in: a worktree is only ever removed or made again inside one of these. */
  worktreeRoots?: () => string[];
  /** What a new task's branch begins with (one word); `mozel` at first. */
  branchPrefix?: () => string;
  /** Whether a new worktree's submodules are set up (where the project has any). */
  submodules?: () => boolean;
  /** Where a task without a project gets its folder: one folder a task, all under this one. */
  scratchDir: string;
  presets: () => AgentPreset[];
  /**
   * Starts the preset's program in a terminal session in `cwd`, as a tab; with `promptFile`,
   * its content is the program's last argument. `tabId` is the tab the task already has: its
   * agent is started again in that tab when it is still there.
   */
  startSession: (options: { preset: AgentPreset; cwd: string; title: string; promptFile: string | null; tabId: string | null; root: string; behind?: boolean; env?: Record<string, string> }) => { sessionId: string; tabId: string | null };
  session: (sessionId: string) => PtySessionInfo | undefined;
  /** Ends a session for good, and closes the tab that shows it. */
  endSession: (sessionId: string) => void;
  /**
   * For a preset that has a conversation of Mozel's own (shared/agent.ts `driverOf`): makes the
   * conversation in `cwd`, as a tab, and sends the prompt as its first message. Null when the
   * preset runs in a terminal: `startSession` is used then. `parent`: the conversation whose agent started the task:
   * its words are that agent's, not the user's.
   */
  startThread?: (options: { preset: AgentPreset; cwd: string; title: string; prompt: string; root: string; start: TaskStart; images?: TaskImage[]; parent?: string }) => { threadId: string; tabId: string | null } | null;
  /**
   * A task's worktree was made: the user's scripts for its project that run then are run in it, and awaited before its
   * agent starts. What went wrong is said back in words (the task keeps them as its note), and the agent starts all the same.
   */
  setUp?: (task: Task) => Promise<string | null>;
  /** Whether a conversation is still kept. */
  hasThread?: (threadId: string) => boolean;
  /** Lets a conversation go for good (its checkpoints in the repository with it), and closes the tab that shows it. */
  endThread?: (threadId: string) => Promise<void>;
  renameThread?: (threadId: string, title: string) => void;
  /** A task's agent is in the middle of a turn: nothing is merged into its worktree meanwhile. */
  busy?: (task: Task) => boolean;
  /** A child was merged into its lead's branch: the lead is told, to try the merged result. */
  mergedInto?: (child: Task, lead: Task) => void;
  /** The list changed: the window is told. */
  changed: (tasks: Task[]) => void;
  /**
   * A task of another's (a conversation held by T3 Code, with its checkout as the task's: main/t3/branch.ts), by its id,
   * so that every read of the checkout here works on it unchanged (decision 0015 B2). Never listed, saved or made here.
   */
  outside?: (taskId: string) => Task | undefined;
  now?: () => number;
}

/** What a conversation is started with, where the task's agent has one: chosen in the card. */
export interface TaskStart {
  access?: 'supervised' | 'accept-edits' | 'auto' | 'full' | undefined;
  plan?: boolean | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  /** The tab is made behind what is in front. */
  behind?: boolean | undefined;
  /** The task is made now and begins at this time (epoch ms): its first message is held until then. */
  after?: number | undefined;
  /** The agent runs in a terminal with its own screen, also where Mozel could draw its conversation. */
  terminal?: boolean | undefined;
}

export interface CreateTask {
  prompt: string;
  presetId: string;
  /** The folder the task is for; its repository's main checkout becomes the task's project. */
  cwd: string;
  isolation: TaskIsolation;
  start?: TaskStart | undefined;
  /** The conversation whose agent asked for it. */
  askedBy?: string | undefined;
  /** The conversation whose agent started it (asked for it, or ran the workflow it is a phase of). */
  parent?: string | undefined;
  /** The task it goes on top of (a stack): a task of the same project with a branch of its own. */
  onTop?: string | undefined;
  /** Pictures for its first message; held only until the conversation starts, never written with the task. */
  images?: TaskImage[] | undefined;
  /** The branch it starts from, when not the one the project is on (local, or `origin/…`); a worktree's only. */
  from?: string | undefined;
  /** The race it is part of: the same words given to several agents at once. */
  race?: string | undefined;
  /** The issue it is started from (checked again here). */
  issue?: TaskIssue | undefined;
}

export interface TaskImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
}

export type ArchiveResult = { ok: true } | { ok: false; reason: 'unmerged' | 'failed'; message: string };

/** What was kept of the last start, read back as data: each part of the kind it should be, or nothing at all. */
function lastFromRecord(raw: unknown): TaskLast | null {
  if (!isRecord(raw) || typeof raw['presetId'] !== 'string' || raw['presetId'] === '' || raw['presetId'].length > 64) return null;
  const access = raw['access'];
  return {
    presetId: raw['presetId'],
    isolation: raw['isolation'] === 'local' ? 'local' : 'worktree',
    access: access === 'supervised' || access === 'accept-edits' || access === 'auto' || access === 'full' ? access : null,
    plan: raw['plan'] === true,
    model: typeof raw['model'] === 'string' && raw['model'] !== '' && raw['model'].length <= 200 ? raw['model'] : null,
    // The desk's agent, checked field by field; anything else is the host's own default (and not written).
    ...((): { agent?: AiChoice } => {
      const agent = aiChoiceFrom(raw['agent']);
      return agent ? { agent } : {};
    })(),
  };
}

const VERSION = 1;
/** A task that was put away is forgotten after this long. */
const KEEP_ARCHIVED_MS = 30 * 24 * 60 * 60 * 1000;
/** What Git said of a task is asked again after this long at the earliest. */
const CHANGES_FRESH_MS = 1_500;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null);

/** A task as it was saved, or null when the record is not one (a file edited by hand, an older shape). */
export function taskFromRecord(raw: unknown): Task | null {
  if (!isRecord(raw)) return null;
  const id = text(raw['id'], 64);
  const prompt = text(raw['prompt'], TASK_PROMPT_MAX);
  const root = text(raw['root'], 4096);
  const folder = text(raw['folder'], 4096);
  const presetId = text(raw['presetId'], 64);
  if (!id || prompt === null || !root || !folder || !presetId || !path.isAbsolute(root) || !path.isAbsolute(folder)) return null;
  const isolation: TaskIsolation = raw['isolation'] === 'worktree' ? 'worktree' : 'local';
  const ended = isRecord(raw['outcome']) ? raw['outcome'] : null;
  const how = ended?.['how'];
  const outcome: TaskOutcome | null = ended && (how === 'merged' || how === 'pushed' || how === 'discarded') ? { how, at: Number(ended['at']) || 0, url: text(ended['url'], 2048) } : null;
  return {
    id,
    title: text(raw['title'], 200) ?? titleOf(prompt),
    prompt,
    presetId,
    root,
    repository: raw['repository'] === true,
    isolation,
    branch: text(raw['branch'], 200),
    base: text(raw['base'], 200),
    baseCommit: text(raw['baseCommit'], 64),
    folder,
    // A session does not outlive the app: what is kept of it is looked up again, and is gone unless it is still there.
    sessionId: text(raw['sessionId'], 64),
    threadId: text(raw['threadId'], 64),
    tabId: text(raw['tabId'], 64),
    createdAt: Number(raw['createdAt']) || 0,
    phase: raw['phase'] === 'failed' ? 'failed' : raw['phase'] === 'preparing' ? 'failed' : 'ready',
    error: raw['phase'] === 'preparing' ? 'Mozel was closed while it was being made' : text(raw['error'], 500),
    note: text(raw['note'], 500),
    copied: Number(raw['copied']) || 0,
    outcome,
    pull: pullRequestKept(raw['pull']),
    askedBy: text(raw['askedBy'], 64),
    ...((): { parent?: string } => {
      const parent = text(raw['parent'], 64);
      return parent ? { parent } : {};
    })(),
    ...(typeof raw['team'] === 'number' && Number.isInteger(raw['team']) && raw['team'] >= 0 && raw['team'] < TEAM_COUNT ? { team: raw['team'] } : {}),
    ...(raw['teamTalk'] === true ? { teamTalk: true } : {}),
    ...((): { issue?: TaskIssue } => {
      const issue = taskIssueFrom(raw['issue']);
      return issue ? { issue } : {};
    })(),
    stackedOn: text(raw['stackedOn'], 64),
    ...((): { extras?: TaskExtra[] } => {
      const kept = Array.isArray(raw['extras']) ? raw['extras'] : [];
      const extras: TaskExtra[] = [];
      for (const one of kept.slice(0, TASK_EXTRAS_MAX)) {
        if (!isRecord(one)) continue;
        const [extraRoot, extraFolder, branch, baseCommit] = [text(one['root'], 4096), text(one['folder'], 4096), text(one['branch'], 200), text(one['baseCommit'], 64)];
        if (extraRoot && extraFolder && branch && baseCommit && path.isAbsolute(extraRoot) && path.isAbsolute(extraFolder)) extras.push({ root: extraRoot, folder: extraFolder, branch, baseCommit });
      }
      return extras.length > 0 ? { extras } : {};
    })(),
    archivedAt: typeof raw['archivedAt'] === 'number' ? raw['archivedAt'] : null,
    ...(typeof raw['port'] === 'number' && Number.isInteger(raw['port']) && raw['port'] >= 1024 && raw['port'] < 65_536 ? { port: raw['port'] } : {}),
    ...(typeof raw['cleared'] === 'number' ? { cleared: raw['cleared'] } : {}),
    ...(typeof raw['race'] === 'string' && RACE_ID.test(raw['race']) ? { race: raw['race'] } : {}),
    ...(typeof raw['handed'] === 'number' && Number.isFinite(raw['handed']) ? { handed: raw['handed'] } : {}),
    ...(typeof raw['stage'] === 'string' && (TASK_STAGES as readonly string[]).includes(raw['stage']) ? { stage: raw['stage'] as TaskStage } : {}),
    ...(raw['named'] === 'you' || raw['named'] === 'agent' ? { named: raw['named'] } : {}),
    ...((): { labels?: string[] } => {
      const labels = Array.isArray(raw['labels']) ? labelsFrom(raw['labels'].filter((one): one is string => typeof one === 'string').join(',')) : [];
      return labels.length > 0 ? { labels } : {};
    })(),
    ...((): { viewed?: Record<string, string> } => {
      const kept = raw['viewed'];
      if (!isRecord(kept)) return {};
      const viewed: Record<string, string> = {};
      for (const [file, hash] of Object.entries(kept).slice(0, VIEWED_MAX)) if (typeof hash === 'string' && /^[0-9a-f]{12,64}$|^gone$/.test(hash) && file.length <= 4096) viewed[file] = hash;
      return Object.keys(viewed).length > 0 ? { viewed } : {};
    })(),
  };
}

export class TaskManager {
  private tasks: Task[] = [];
  /** What each changed file of a task held when it was last read: its size, time and hash. */
  private readonly hashes = new Map<string, Map<string, { size: number; mtime: number; hash: string }>>();
  private last: TaskLast | null = null;
  private readonly saver = new DebouncedSaver(200);
  private readonly cache = new Map<string, { at: number; changes: TaskChanges }>();
  /** A read of a task's changes under way, and the one fresh read that waits for it to end (shared by every fresh ask). */
  private readonly reading = new Map<string, { run: Promise<TaskChanges>; next: Promise<TaskChanges | null> | null }>();
  /**
   * Reads of a checkout's changes under way, by checkout and base: tasks that share them share one read (many
   * conversations on one repository would otherwise each read it every few seconds).
   */
  private readonly sharedReads = new Map<string, Promise<Awaited<ReturnType<typeof changesAgainst>>>>();
  /** At most this many such reads run at once across Mozel; the rest wait their turn (each is six or more Git processes). */
  private static readonly READS_AT_ONCE = 2;
  private readsRunning = 0;
  private readonly readsWaiting: Array<() => void> = [];
  private readonly deps: TaskManagerDeps;
  private readonly now: () => number;

  constructor(deps: TaskManagerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const list = isRecord(raw) && Array.isArray(raw['tasks']) ? raw['tasks'] : [];
    this.last = isRecord(raw) ? lastFromRecord(raw['last']) : null;
    const cutoff = this.now() - KEEP_ARCHIVED_MS;
    this.tasks = list.map(taskFromRecord).filter((task): task is Task => task !== null && (task.archivedAt === null || task.archivedAt > cutoff));
    // A lead made before colours were kept is given one now, in the order the leads were made (the same each start, until it is written).
    for (const task of [...this.tasks].sort((a, b) => a.createdAt - b.createdAt)) if (task.team === undefined && task.archivedAt === null && parentOf(task) === null) task.team = teamFor(this.tasks, task.root);
  }

  /** What the last task was started with, for the card that makes the next one; null before the first. */
  lastStart(): TaskLast | null {
    return this.last;
  }

  /** A start made elsewhere (a host's thread from the desk) is where the next card begins too. */
  rememberStart(last: TaskLast): void {
    this.last = lastFromRecord(last);
    this.touch();
  }

  /** The tasks that are not put away, the newest first. */
  list(): Task[] {
    return this.tasks
      .filter((task) => task.archivedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((task) => ({ ...task, sessionId: task.sessionId && this.deps.session(task.sessionId) ? task.sessionId : null }));
  }

  /** The task a conversation belongs to, if any (a conversation of a host's is its own task: `outside`). */
  ofThread(threadId: string): Task | undefined {
    return this.tasks.find((task) => task.threadId === threadId && task.archivedAt === null) ?? this.deps.outside?.(threadId);
  }

  get(taskId: string): Task | undefined {
    return this.tasks.find((task) => task.id === taskId && task.archivedAt === null) ?? this.deps.outside?.(taskId);
  }

  /** The task a terminal session belongs to, if any. */
  ofSession(sessionId: string): Task | undefined {
    return this.tasks.find((task) => task.sessionId === sessionId && task.archivedAt === null);
  }

  private touch(): void {
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, tasks: this.tasks, last: this.last }));
    this.deps.changed(this.list());
  }

  async flush(): Promise<void> {
    await this.saver.flush();
  }

  /**
   * Makes a task and starts its agent. Returns as soon as the task is in the list ("preparing");
   * the worktree and the agent follow, and the list says when they are there, or why not.
   */
  async create(input: CreateTask): Promise<Task> {
    const prompt = input.prompt.replace(/\r\n?/g, '\n').trim();
    // Without words the agent starts with nothing to do: the user tells it in its own terminal.
    if (prompt.length > TASK_PROMPT_MAX) throw new Error('That is too long for a prompt');
    const preset = this.deps.presets().find((p) => p.id === input.presetId);
    if (!preset || preset.command.trim() === '') throw new Error('A task needs an agent: a preset with a command');
    if (!path.isAbsolute(input.cwd) || !(await stat(input.cwd).then((s) => s.isDirectory(), () => false))) throw new Error('That folder is not there');
    // A task without a project works in a folder of its own under one folder of Mozel's: that one is its "project"
    // (so such tasks stand together in the list), and whatever lies around it on disk is not asked about.
    const scratch = path.dirname(input.cwd) === this.deps.scratchDir;
    const facts = scratch ? null : await repoFacts(input.cwd);
    // On top of another task (a stack): its branch from that task's branch as it stands, its pull request onto it.
    const lower = input.onTop ? this.get(input.onTop) : undefined;
    if (input.onTop !== undefined && (!lower || lower.isolation !== 'worktree' || !lower.branch || !facts || lower.root !== facts.main)) throw new Error('A task goes on top of a task with a branch of its own, in the same project');
    const lowerHead = lower?.branch ? await headOf(lower.root, lower.branch) : null;
    if (lower && !lowerHead) throw new Error('The task below has no commit to start from');
    // From another branch than the one the project is on (chosen on the home, or a pull request's): in a worktree only,
    // since the project's own folder stays on its branch.
    const from = !lower && input.from && facts ? input.from : null;
    if (from && input.isolation !== 'worktree') throw new Error('A task in the project works on the branch the project is on: choose a worktree of its own to start from another');
    const fromCommit = from && facts ? await commitOf(facts.root, from) : null;
    if (from && !fromCommit) throw new Error(`There is no branch “${from}” to start from`);
    const id = randomUUID();
    const title = titleOf(prompt);
    // A worktree needs a repository with a commit to start from; anything else works where it is.
    const isolation: TaskIsolation = lower || (facts?.head && input.isolation === 'worktree') ? 'worktree' : 'local';
    const root = isolation === 'worktree' ? facts!.main : scratch ? this.deps.scratchDir : (facts?.root ?? input.cwd);
    const branch = isolation === 'worktree' ? branchFor(title, id, this.deps.branchPrefix?.() ?? 'mozel') : null;
    const task: Task = {
      id,
      title,
      prompt,
      presetId: preset.id,
      root,
      repository: facts !== null,
      isolation,
      branch,
      base: lower ? lower.branch : from ? from.replace(/^origin\//, '') : facts?.branch && isPlainRef(facts.branch) ? facts.branch : null,
      baseCommit: lower ? lowerHead : fromCommit ? fromCommit : (facts?.head ?? null),
      folder: branch ? path.join(this.deps.worktreeHome?.() ?? this.deps.worktreesDir, path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'project', worktreeNameFor(branch)) : input.cwd,
      sessionId: null,
      threadId: null,
      tabId: null,
      createdAt: this.now(),
      phase: 'preparing',
      error: null,
      note: null,
      copied: 0,
      outcome: null,
      pull: null,
      askedBy: input.askedBy ?? null,
      ...(input.parent ? { parent: input.parent } : { team: teamFor(this.tasks, root) }),
      stackedOn: lower?.id ?? null,
      archivedAt: null,
      // A block of ports of its own, none another task in the list holds.
      port: freePortBlock(this.tasks.filter((other) => other.archivedAt === null).map((other) => other.port)),
      ...(input.race && RACE_ID.test(input.race) ? { race: input.race } : {}),
      ...((): { issue?: TaskIssue } => {
        const issue = input.issue ? taskIssueFrom(input.issue) : null;
        return issue ? { issue } : {};
      })(),
    };
    this.tasks.push(task);
    // What it was started with is where the next card begins.
    this.last = { presetId: preset.id, isolation: input.isolation, access: input.start?.access ?? null, plan: input.start?.plan === true, model: input.start?.model ?? null };
    this.touch();
    void this.prepare(task, preset, input.start ?? {}, input.images ?? []).catch((error: unknown) => this.fail(task, error instanceof Error ? error.message : String(error)));
    return { ...task };
  }

  /** A new, empty folder for a task without a project: named by the day and a few letters, readable by the user only. */
  async scratch(): Promise<string> {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const folder = path.join(this.deps.scratchDir, `${day}-${randomUUID().slice(0, 6)}`);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  /** What a project asks of its tasks' worktrees, read from its `.mozel/worktree.json` (none: all of it). */
  private async worktreeSpec(root: string): Promise<{ sparse: string[]; problem: string | null }> {
    const text = await readFile(path.join(root, '.mozel', 'worktree.json'), 'utf8').catch(() => null);
    if (text === null) return { sparse: [], problem: null };
    const spec = worktreeSpecFrom(text.slice(0, 64_000));
    return typeof spec === 'string' ? { sparse: [], problem: spec } : { sparse: spec.sparse, problem: null };
  }

  /** Whether a task is one without a project (a quick chat): it works in a folder of its own under Mozel's. */
  isQuick(task: Pick<Task, 'folder' | 'root'>): boolean {
    return task.root === this.deps.scratchDir && path.dirname(task.folder) === this.deps.scratchDir;
  }

  /**
   * A task without a project made a project of its own (a quick chat promoted, as a page is kept): its
   * folder moves to `dest`, which becomes a repository on main with an empty first commit (what the agent made stays
   * there to be committed), and the task is that project's from then on, keeping its colour. The caller has made sure
   * that nothing runs in the folder.
   */
  async promote(taskId: string, dest: string): Promise<Task> {
    const task = this.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    if (!this.isQuick(task)) throw new Error('It is a project’s task already');
    if (!path.isAbsolute(dest) || path.resolve(dest).startsWith(`${path.resolve(this.deps.scratchDir)}${path.sep}`)) throw new Error('A project goes into a folder of yours');
    if (await stat(dest).then(() => true, () => false)) throw new Error(`${dest} is there already: choose another name`);
    try {
      await rename(task.folder, dest);
    } catch (error) {
      // Another disk: copied there, and Mozel's own folder of it let go once the copy is whole.
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      await cp(task.folder, dest, { recursive: true, errorOnExist: true, preserveTimestamps: true });
      await rm(task.folder, { recursive: true, force: true });
    }
    await gitStart(dest);
    const facts = await repoFacts(dest);
    task.root = facts?.root ?? dest;
    task.folder = dest;
    task.repository = facts !== null;
    task.base = facts?.branch && isPlainRef(facts.branch) ? facts.branch : null;
    task.baseCommit = facts?.head ?? null;
    this.touch();
    return { ...task };
  }

  /**
   * A task that works in the project's own checkout goes on in a worktree of its own: a branch Mozel makes from where
   * the project's branch stands now, checked out beside, set up as a new task's is. What it changed in the folder stays
   * there (Bring My Folder's Changes takes it along). The conversation is moved by the caller.
   */
  async toWorktree(taskId: string): Promise<Task> {
    const task = this.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    if (task.isolation === 'worktree' || task.branch) throw new Error('It works in a worktree of its own already');
    if (this.isQuick(task) || !task.repository) throw new Error('Only a task in a Git repository can have a worktree');
    if (task.phase !== 'ready') throw new Error('It is not ready yet');
    const facts = await repoFacts(task.root);
    if (!facts?.head) throw new Error('The project has no commit to start a branch from');
    const branch = branchFor(task.title, task.id, this.deps.branchPrefix?.() ?? 'mozel');
    const folder = path.join(this.deps.worktreeHome?.() ?? this.deps.worktreesDir, path.basename(task.root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'project', worktreeNameFor(branch));
    if (existsSync(folder)) throw new Error(`${folder} is there already`);
    const spec = await this.worktreeSpec(task.root);
    const made = await addWorktree(task.root, folder, branch, facts.head, spec.sparse);
    if (!made.ok) throw new Error(made.message);
    const included = await copyIncluded(task.root, folder);
    const now = this.get(taskId);
    if (!now) throw new Error('That task is no longer there');
    now.isolation = 'worktree';
    now.branch = branch;
    now.base = facts.branch && isPlainRef(facts.branch) ? facts.branch : null;
    now.baseCommit = facts.head;
    now.folder = folder;
    now.copied = included.copied;
    if (included.problem) now.note = included.problem;
    this.cache.delete(taskId);
    this.touch();
    return { ...now };
  }

  /**
   * Another repository for a task that has a worktree of its own: a worktree of it beside, on a branch of the task's
   * branch's name made from where that repository stands now; the same one again when it has one. The caller gives the
   * conversation the folder.
   */
  async addExtra(taskId: string, folder: string): Promise<TaskExtra> {
    const task = this.get(taskId);
    if (!task?.branch) throw new Error('Only a task with a worktree of its own can have one in another repository');
    const facts = await repoFacts(folder);
    if (!facts?.head) throw new Error('That folder is not in a Git repository with a commit');
    const root = facts.main;
    if (path.resolve(root) === path.resolve(task.root)) throw new Error('That is the task’s own repository');
    const had = task.extras?.find((one) => one.root === root);
    if (had) return had;
    if ((task.extras?.length ?? 0) >= TASK_EXTRAS_MAX) throw new Error(`${TASK_EXTRAS_MAX} other repositories are the most`);
    const place = path.join(this.deps.worktreeHome?.() ?? this.deps.worktreesDir, path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'project', worktreeNameFor(task.branch));
    if (existsSync(place)) throw new Error(`${place} is there already`);
    const made = await addWorktree(root, place, task.branch, facts.head, []);
    if (!made.ok) throw new Error(made.message);
    const extra: TaskExtra = { root, folder: place, branch: task.branch, baseCommit: facts.head };
    const now = this.get(taskId);
    if (!now) throw new Error('That task is no longer there');
    now.extras = [...(now.extras ?? []), extra];
    this.touch();
    return extra;
  }

  /**
   * A task's other repositories let go as it is put away: a worktree with nothing in it that would be lost (no change
   * not committed, no commit that is not pushed) goes with its branch; one with work in it stays where it is, and the user
   * is told (a task put away is in no list, so a note on it would be read by nobody).
   */
  private async letExtrasGo(task: Task): Promise<void> {
    const kept: string[] = [];
    for (const extra of task.extras ?? []) {
      const dirty = existsSync(extra.folder) && (await gitStatus(extra.folder)).files.length > 0;
      const ahead = existsSync(extra.folder) ? ((await commitsAfter(extra.folder, extra.baseCommit)) ?? 1) : 0;
      if (dirty || (ahead > 0 && !(await isPushed(extra.root, extra.branch)))) {
        kept.push(extra.folder);
        continue;
      }
      await removeWorktree(extra.root, extra.folder, this.rootFor(extra.folder), false);
      await deleteBranch(extra.root, extra.branch, true);
    }
    if (kept.length > 0) this.deps.extrasKept?.(task.title, kept);
  }

  private fail(task: Task, message: string): void {
    task.phase = 'failed';
    task.error = message.slice(0, 500);
    this.touch();
  }

  /** The folder of worktrees a task's worktree stands in: one Mozel made worktrees in; else its own (which a guard refuses). */
  private rootFor(folder: string): string {
    const roots = [this.deps.worktreesDir, ...(this.deps.worktreeRoots?.() ?? [])];
    return roots.find((root) => path.resolve(folder).startsWith(`${path.resolve(root)}${path.sep}`)) ?? this.deps.worktreesDir;
  }

  private async prepare(task: Task, preset: AgentPreset, start: TaskStart, images: TaskImage[] = []): Promise<void> {
    if (task.branch && task.baseCommit) {
      // What the project asks of its worktrees (.mozel/worktree.json): some folders only. A file that cannot be read is said, and it is checked out whole.
      const spec = await this.worktreeSpec(task.root);
      const made = await addWorktree(task.root, task.folder, task.branch, task.baseCommit, spec.sparse);
      if (!made.ok) return this.fail(task, made.message);
      const included = await copyIncluded(task.root, task.folder);
      task.copied = included.copied;
      task.note = included.problem;
      if (spec.sparse.length > 0) task.note = [task.note, `Checked out in part: ${spec.sparse.join(', ')} (.mozel/worktree.json).`].filter(Boolean).join(' ');
      if (spec.problem) task.note = [task.note, `${spec.problem}: checked out whole.`].filter(Boolean).join(' ');
      // Its submodules, as the project's checkout has them (as Conductor and T3 Code do): said where they could not be.
      if (this.deps.submodules?.() !== false && existsSync(path.join(task.folder, '.gitmodules'))) {
        const subs = await initSubmodules(task.folder);
        if (!subs.ok) task.note = task.note ? `${task.note} Its submodules were not set up: ${subs.message}` : `Its submodules were not set up: ${subs.message}`;
      }
      if (this.deps.setUp && task.archivedAt === null) {
        const problem = await this.deps.setUp({ ...task });
        if (problem) task.note = task.note ? `${task.note} ${problem}` : problem;
      }
    }
    // Put away while it was being made: nothing is started for it.
    if (task.archivedAt !== null) return;
    // An agent Mozel has a conversation of its own for: the prompt is its first message. Unless a terminal was asked for.
    const thread = start.terminal === true ? null : this.deps.startThread?.({ preset, cwd: task.folder, title: task.title, prompt: task.prompt, root: task.root, start, ...(images.length > 0 ? { images } : {}), ...(parentOf(task) !== null ? { parent: parentOf(task)! } : {}) });
    // A picture cannot be typed into a program's own terminal: said, not lost in silence.
    if (!thread && images.length > 0) task.note = [task.note, 'The picture was not given: this agent runs in a terminal.'].filter(Boolean).join(' ');
    if (thread) {
      task.threadId = thread.threadId;
      task.tabId = thread.tabId;
      task.phase = 'ready';
      this.touch();
      return;
    }
    let promptFile: string | null = null;
    if (task.prompt !== '') {
      await mkdir(this.deps.promptsDir, { recursive: true });
      promptFile = path.join(this.deps.promptsDir, `${task.id}.txt`);
      await writeFile(promptFile, task.prompt, { encoding: 'utf8', mode: 0o600 });
    }
    const project = (await this.deps.projectEnv?.(task.root)) ?? {};
    const started = this.deps.startSession({ preset, cwd: task.folder, title: task.title, promptFile, tabId: null, root: task.root, behind: start.behind === true, env: { ...presetEnvironment(preset.env), ...project, ...taskEnvironment(task) } });
    task.sessionId = started.sessionId;
    task.tabId = started.tabId;
    task.phase = 'ready';
    this.touch();
  }

  /**
   * Starts the task's agent again in its folder, in its tab, without the prompt: after Mozel
   * was closed, or when the agent ended and left its shell. An agent that is there (at work,
   * or waiting) is left alone.
   */
  restart(taskId: string, project: Record<string, string> = {}): Task {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready') throw new Error('Unknown task');
    // A conversation has nothing to start again: its agent is started when the next message is sent.
    if (task.threadId) return { ...task };
    const live = task.sessionId ? this.deps.session(task.sessionId) : undefined;
    const left = live?.status === 'idle' && live.ai === null;
    if (live && live.status !== 'exited' && !left) return { ...task };
    const preset = this.deps.presets().find((p) => p.id === task.presetId);
    if (!preset || preset.command.trim() === '') throw new Error('The preset this task was given to is gone');
    const started = this.deps.startSession({ preset, cwd: task.folder, title: task.title, promptFile: null, tabId: task.tabId, root: task.root, env: { ...presetEnvironment(preset.env), ...project, ...taskEnvironment(task) } });
    task.sessionId = started.sessionId;
    task.tabId = started.tabId;
    this.touch();
    return { ...task };
  }

  /**
   * The task's tab shows this session now: the app was started again and gave the tab a shell
   * in its folder (or found its agent still running, where sessions persist), or the user
   * opened a tab for an agent that had none.
   */
  adopt(taskId: string, tabId: string, sessionId: string): void {
    const task = this.get(taskId);
    if (!task || (task.tabId === tabId && task.sessionId === sessionId)) return;
    task.tabId = tabId;
    task.sessionId = sessionId;
    this.touch();
  }

  /** The task's tab shows this conversation now (the app was started again, or the conversation had to be made anew). */
  adoptThread(taskId: string, tabId: string, threadId: string): void {
    const task = this.get(taskId);
    if (!task || (task.tabId === tabId && task.threadId === threadId)) return;
    task.tabId = tabId;
    task.threadId = threadId;
    task.sessionId = null;
    this.touch();
  }

  /**
   * A task for a conversation that is already there (one made with a saved scene): in the
   * folder as it is, on no branch of its own. `quick`: a conversation in a folder of its own under
   * Mozel's (a page's conversation whose tab went): a quick chat from then on,
   * with no tab, kept as the others are.
   */
  async wrap(input: { presetId: string; cwd: string; title: string; threadId: string; tabId: string | null; quick?: boolean }): Promise<void> {
    const quick = input.quick === true && path.dirname(input.cwd) === this.deps.scratchDir;
    const facts = quick ? null : await repoFacts(input.cwd);
    const root = quick ? this.deps.scratchDir : (facts?.root ?? input.cwd);
    this.tasks.push({
      id: randomUUID(),
      title: input.title,
      prompt: '',
      presetId: input.presetId,
      root,
      repository: facts !== null,
      isolation: 'local',
      branch: null,
      base: facts?.branch && isPlainRef(facts.branch) ? facts.branch : null,
      baseCommit: facts?.head ?? null,
      folder: input.cwd,
      sessionId: null,
      threadId: input.threadId,
      tabId: input.tabId,
      createdAt: this.now(),
      phase: 'ready',
      error: null,
      note: null,
      copied: 0,
      outcome: null,
      pull: null,
      askedBy: null,
      ...(quick ? { team: teamFor(this.tasks, root) } : {}),
      stackedOn: null,
      archivedAt: null,
    });
    this.touch();
  }

  /** Every task that is not put away, as it is kept (for the app's start: which tab was whose). */
  kept(): Task[] {
    return this.tasks.filter((task) => task.archivedAt === null).map((task) => ({ ...task }));
  }

  /** The task's conversation was handed to another agent: the task names that one from now on. */
  setPreset(taskId: string, presetId: string): void {
    const task = this.get(taskId);
    if (!task || task.presetId === presetId) return;
    task.presetId = presetId;
    this.touch();
  }

  /** Where the task's pull request stands, as the host just said: kept with the task, so that it is there without asking again. */
  setPull(taskId: string, pull: PullRequest | null): void {
    const task = this.get(taskId);
    if (!task || JSON.stringify(task.pull) === JSON.stringify(pull)) return;
    task.pull = pull;
    this.touch();
  }

  /** A new title, by the user (who is never overruled by its agent's name after that) or by its agent. */
  rename(taskId: string, title: string, by: 'you' | 'agent' = 'you'): void {
    const task = this.get(taskId);
    const next = title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!task || next === '') return;
    task.title = next;
    task.named = by;
    if (task.threadId) this.deps.renameThread?.(task.threadId, next);
    this.touch();
  }

  /** What the task changed against where it started; null for a task with nothing Git can compare. */
  async changes(taskId: string, fresh = false): Promise<TaskChanges | null> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.repository || !task.baseCommit) return null;
    const cached = this.cache.get(taskId);
    if (!fresh && cached && this.now() - cached.at < CHANGES_FRESH_MS) return cached.changes;
    // One read at a time per task: each is six or more Git processes, and asks can come faster than a loaded machine
    // answers (a checkout that changes all the time, a status event each time), so they would pile up. An ask that
    // need not be fresh takes the read under way; a fresh one takes the single read made after it (whatever changed
    // before the ask is in that one).
    const busy = this.reading.get(taskId);
    if (busy) {
      if (!fresh) return busy.run;
      busy.next ??= busy.run.then(
        () => this.changes(taskId, true),
        () => this.changes(taskId, true),
      );
      return busy.next;
    }
    const run = this.readChanges(taskId, task, task.baseCommit);
    this.reading.set(taskId, { run, next: null });
    try {
      return await run;
    } finally {
      if (this.reading.get(taskId)?.run === run) this.reading.delete(taskId);
    }
  }

  /** Runs `read` when fewer than READS_AT_ONCE reads run, else after one ends. */
  private async inTurn<T>(read: () => Promise<T>): Promise<T> {
    if (this.readsRunning >= TaskManager.READS_AT_ONCE) await new Promise<void>((resolve) => this.readsWaiting.push(resolve));
    this.readsRunning += 1;
    try {
      return await read();
    } finally {
      this.readsRunning -= 1;
      this.readsWaiting.shift()?.();
    }
  }

  private async readChanges(taskId: string, task: Task, baseCommit: string): Promise<TaskChanges> {
    const checkout = this.checkout(task);
    const against = task.branch ? task.base : null;
    const key = `${checkout}\0${baseCommit}\0${against ?? ''}`;
    let shared = this.sharedReads.get(key);
    if (!shared) {
      shared = this.inTurn(() => changesAgainst(checkout, baseCommit, against));
      const mine = shared;
      this.sharedReads.set(key, mine);
      void mine.then(
        () => this.sharedReads.get(key) === mine && this.sharedReads.delete(key),
        () => this.sharedReads.get(key) === mine && this.sharedReads.delete(key),
      );
    }
    const found = await shared;
    // What each file holds now, for the review's marks of what was looked at (read again only when a file changed).
    const files = await this.hashed(taskId, this.checkout(task), found.files);
    const changes: TaskChanges = { ahead: found.ahead, behind: found.behind, dirty: found.dirty, added: found.added, removed: found.removed, files, against: found.against, ...(found.conflicts ? { conflicts: found.conflicts } : {}) };
    this.cache.set(taskId, { at: this.now(), changes });
    return changes;
  }

  async diff(taskId: string, file: string, untracked: boolean, ignoreSpace = false, sinceHead = false): Promise<string> {
    const task = this.get(taskId);
    const changes = task ? await this.changes(taskId) : null;
    if (!task || !changes?.against) return '';
    // Only a file the task is known to have changed: the page cannot ask for any path it likes.
    if (!changes.files.some((entry) => entry.path === file && entry.untracked === untracked)) return '';
    // While a commit is chosen: against the branch's last commit, which is what the commit would take.
    const against = sinceHead ? await headCommit(this.checkout(task)) : changes.against;
    return against ? gitDiffAgainst(this.checkout(task), against, file, untracked, ignoreSpace) : '';
  }

  /** The commits on the task's branch since it started, the newest first, each with its files (fifty at most). */
  async commits(taskId: string): Promise<TaskCommit[]> {
    const task = this.get(taskId);
    const changes = task ? await this.changes(taskId) : null;
    if (!task || !changes?.against) return [];
    const root = this.checkout(task);
    const listed = await gitCommitsSince(root, changes.against, 50);
    return Promise.all(listed.map(async (commit) => ({ ...commit, files: (await gitCommitFiles(root, commit.sha)).map((file) => ({ ...file, untracked: false })) })));
  }

  /** One file's change in one of the task's commits (a commit and a file the task is known to have). */
  async commitDiff(taskId: string, sha: string, file: string, ignoreSpace = false): Promise<string> {
    const commit = (await this.commits(taskId)).find((candidate) => candidate.sha === sha);
    const task = this.get(taskId);
    if (!task || !commit || !commit.files.some((entry) => entry.path === file)) return '';
    return gitCommitDiff(this.checkout(task), sha, file, ignoreSpace);
  }

  /** Every line of what the task changed that holds `query`: the files Git tracks from one diff, the new ones each by itself. */
  async search(taskId: string, query: string): Promise<{ hits: DiffHit[]; more: boolean }> {
    const task = this.get(taskId);
    const changes = task ? await this.changes(taskId) : null;
    if (!task || !changes?.against || query.trim() === '') return { hits: [], more: false };
    const root = this.checkout(task);
    const hits: DiffHit[] = [];
    const room = (): number => SEARCH_HITS_MAX + 1 - hits.length;
    for (const file of filesOfDiff(await gitChangesText(root, changes.against))) {
      if (room() <= 0) break;
      hits.push(...searchFileDiff({ ...file, untracked: false }, query, room()));
    }
    for (const file of changes.files.filter((entry) => entry.untracked).slice(0, 200)) {
      if (room() <= 0) break;
      hits.push(...searchFileDiff({ path: file.path, text: await gitDiffAgainst(root, changes.against, file.path, true), untracked: true }, query, room()));
    }
    return { hits: hits.slice(0, SEARCH_HITS_MAX), more: hits.length > SEARCH_HITS_MAX };
  }

  /** A lead's children may talk to each other, or not. A child has no say in it: only its lead's task. */
  setTeamTalk(taskId: string, on: boolean): void {
    const task = this.get(taskId);
    if (!task || parentOf(task) !== null) throw new Error('Only a conversation you started has a team of its own.');
    if (on) task.teamTalk = true;
    else delete task.teamTalk;
    this.touch();
  }

  /** Its labels, as the user wrote them (none: taken off). */
  setLabels(taskId: string, labels: readonly string[]): void {
    const task = this.get(taskId);
    if (!task) return;
    const next = labelsFrom(labels.join(','));
    if (next.length > 0) task.labels = next;
    else delete task.labels;
    this.touch();
  }

  /**
   * Its branch takes a name its agent wrote, where it still may (shared/task-names.ts `branchKept`):
   * asked again after each wait, since a push or a task on top may have come meanwhile. Whether it did.
   */
  async rebranch(taskId: string, to: string): Promise<boolean> {
    const before = this.get(taskId);
    if (!before?.branch || before.branch === to || !isTaskBranch(to)) return false;
    const elsewhere = await isKnownElsewhere(before.root, before.branch);
    const task = this.get(taskId);
    if (!task?.branch || task.branch !== before.branch || branchKept(task, this.list(), elsewhere) !== null) return false;
    const result = await renameTaskBranch(task.root, task.branch, to);
    if (!result.ok) return false;
    task.branch = to;
    this.cache.delete(taskId);
    this.touch();
    return true;
  }

  /** Where the user put it on its project's board, or back to where its state puts it (null). */
  setStage(taskId: string, stage: TaskStage | null): void {
    const task = this.get(taskId);
    if (!task) return;
    if (stage) task.stage = stage;
    else delete task.stage;
    this.touch();
  }

  /** Its work went into the project's folder (when), or came out again (null). */
  setHanded(taskId: string, at: number | null): void {
    const task = this.get(taskId);
    if (!task) return;
    if (at === null) delete task.handed;
    else task.handed = at;
    this.touch();
  }

  /** A file marked as looked at (with what it holds now), or no longer. */
  setViewed(taskId: string, file: string, hash: string | null): void {
    const task = this.get(taskId);
    if (!task) return;
    const viewed = { ...(task.viewed ?? {}) };
    if (hash === null) delete viewed[file];
    else viewed[file] = hash;
    const kept = Object.entries(viewed).slice(-VIEWED_MAX);
    if (kept.length > 0) task.viewed = Object.fromEntries(kept);
    else delete task.viewed;
    this.touch();
  }

  /** The hash of what each changed file holds (300 files at most; a large one by its size and time), kept while the file stays as it was. */
  private async hashed(taskId: string, root: string, files: Array<{ path: string; status: string; untracked: boolean }>): Promise<TaskFile[]> {
    const known = this.hashes.get(taskId) ?? new Map<string, { size: number; mtime: number; hash: string }>();
    const next = new Map<string, { size: number; mtime: number; hash: string }>();
    const out: TaskFile[] = [];
    for (const [index, file] of files.entries()) {
      const full = path.resolve(root, file.path);
      if (index >= 300 || !full.startsWith(path.resolve(root) + path.sep)) {
        out.push(file);
        continue;
      }
      try {
        const facts = await stat(full);
        const was = known.get(file.path);
        const hash =
          was && was.size === facts.size && was.mtime === facts.mtimeMs
            ? was.hash
            : facts.size > 8 * 1024 * 1024
              ? createHash('sha1').update(`${facts.size}:${facts.mtimeMs}`).digest('hex').slice(0, 16)
              : createHash('sha1').update(await readFile(full)).digest('hex').slice(0, 16);
        next.set(file.path, { size: facts.size, mtime: facts.mtimeMs, hash });
        out.push({ ...file, hash });
      } catch {
        out.push({ ...file, hash: 'gone' });
      }
    }
    this.hashes.set(taskId, next);
    return out;
  }

  /** The checkout Git is asked about a task: its own worktree, or the project's (whose paths Git names from its root, wherever in it the agent was started). */
  private checkout(task: Task): string {
    return task.branch ? task.folder : task.root;
  }

  /**
   * Commits everything the task changed, new files included. Only in a worktree of the task's
   * own, where everything is the task's: in the project's own checkout "everything" would take
   * the user's own work in progress, and files they never meant to add, with it.
   */
  async commit(taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return { ok: false, message: 'This task works in the project’s own folder: commit there yourself, or let its agent' };
    const words = message.trim() === '' ? commitSubject(task.title) : message.slice(0, 5000);
    // Some changes of some files left out: each such file's diff against HEAD, without them (as the review showed it).
    if (partial && partial.length > 0) {
      const head = await headCommit(task.folder);
      if (!head) return { ok: false, message: 'The branch has no commit to start from' };
      const parts: Array<{ path: string; patch: string }> = [];
      for (const part of partial) {
        const patch = hunksPatch(await gitDiffAgainst(task.folder, head, part.path, false), part.leave);
        if (patch === undefined) return { ok: false, message: `${part.path} changed since it was shown: look at it again` };
        if (patch !== null) parts.push({ path: part.path, patch });
      }
      const result = await commitChosen(task.folder, words, files ?? [], parts);
      this.cache.delete(taskId);
      this.touch();
      return result;
    }
    // Only the files chosen in the review, when some were left out; else everything.
    const result = files ? await commitSome(task.folder, words, files) : await commitAll(task.folder, words);
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /**
   * What looks like a key or a token in what a commit of the task would take (the files chosen, else all), or in what a
   * push would send (its commits after the remote's copy of its branch, else after where it began).
   */
  async secretsBefore(taskId: string, what: 'commit' | 'push', files?: readonly string[]): Promise<SecretFound[]> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return [];
    if (what === 'commit') return secretsInDiff(await addedForCommit(task.folder, files ?? null));
    const since = (await commitOf(task.folder, `refs/remotes/origin/${task.branch}`)) ?? task.baseCommit;
    return since ? secretsInDiff(await addedSince(task.folder, since)) : [];
  }

  /** One file of the task put back as it was when the task began (not committed: the next commit takes it). */
  async takeBackFile(taskId: string, file: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch || !task.baseCommit) return { ok: false, message: 'This task has no branch of its own' };
    const result = await restoreFileTo(task.folder, task.baseCommit, file);
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /** One change (a hunk of the review's diff) of a task's file put back as it was when the task began (not committed). */
  async takeBackHunk(taskId: string, file: string, header: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch || !task.baseCommit) return { ok: false, message: 'This task has no branch of its own' };
    const patch = hunkPatch(await this.diff(taskId, file, false), header);
    if (!patch) return { ok: false, message: 'That change is no longer in the file: the review is read again' };
    const result = await reverseApply(this.checkout(task), patch);
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /** Merges the task's branch into the branch it came from. What is not committed in the task is not part of it: the page says so first. */
  async merge(taskId: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return { ok: false, message: 'This task has no branch of its own' };
    if (!task.base) return { ok: false, message: 'The project was on no branch when the task was made: there is nothing to merge into' };
    // A lead's child (on top of it): merged inside the lead's own worktree, which has the branch checked out, one at a
    // time and only while the lead rests; the lead is told, to try the merged result.
    const lower = task.stackedOn ? this.get(task.stackedOn) : undefined;
    if (lower && lower.isolation === 'worktree' && lower.branch === task.base && lower.archivedAt === null && !lower.cleared) {
      if (this.deps.busy?.(lower)) return { ok: false, message: `“${lower.title}” is in the middle of a turn: merge when it rests` };
      const into = await mergeInWorktree(lower.folder, lower.branch, task.branch);
      if (into.ok) {
        task.outcome = { how: 'merged', at: this.now() };
        this.deps.mergedInto?.(task, lower);
      }
      this.cache.delete(taskId);
      this.cache.delete(lower.id);
      this.touch();
      return { ok: into.ok, message: into.message };
    }
    const result = await mergeInto(task.root, task.base, task.branch);
    if (result.ok) task.outcome = { how: 'merged', at: this.now() };
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /**
   * The branch the task came from brought into its own (Cursor's, Zed's, T3 Code's "update from base"): in its worktree,
   * with nothing uncommitted. On a conflict the merge stays midway and the files are named, for its agent to put
   * together; `giveUpBase` takes it back.
   */
  async bringBase(taskId: string): Promise<GitResult & { conflicts: string[] }> {
    const task = this.get(taskId);
    if (!task || !task.branch || task.isolation !== 'worktree' || task.phase !== 'ready') return { ok: false, message: 'This task has no branch of its own', conflicts: [] };
    if (!task.base) return { ok: false, message: 'The project was on no branch when the task was made', conflicts: [] };
    const result = await mergeBaseIn(task.folder, task.base);
    this.touch();
    return result;
  }

  async giveUpBase(taskId: string): Promise<void> {
    const task = this.get(taskId);
    if (task?.branch && task.isolation === 'worktree') await abortMerge(task.folder);
    this.touch();
  }

  /**
   * A task on top of another, once that one has landed (merged here, or its pull request merged on the host): its own
   * commits are moved onto the base below (the host's, after a fetch, where there is one), it stands on that base, and
   * a branch that was pushed is pushed again (only if the host's copy is still what was pushed). On a conflict nothing
   * moves and the files are named.
   */
  async restack(taskId: string): Promise<GitResult> {
    const task = this.get(taskId);
    const lower = task?.stackedOn ? this.get(task.stackedOn) : undefined;
    if (!task || !task.branch || !task.baseCommit || task.phase !== 'ready') return { ok: false, message: 'This task has no branch of its own' };
    if (!lower || !lower.base || !lower.branch) return { ok: false, message: 'This task does not stand on another' };
    const landed = lower.outcome?.how === 'merged' || lower.pull?.state === 'merged' || (await isMergedInto(lower.root, lower.branch, lower.base));
    if (!landed) return { ok: false, message: `“${lower.title}” has not landed yet: it stays on top of it` };
    const base = lower.base;
    const remote = await originUrl(task.root);
    const fetched = remote ? await fetchBranch(task.root, base) : false;
    const onto = fetched && (await headOf(task.root, `origin/${base}`)) ? `origin/${base}` : base;
    const pushed = await isPushed(task.root, task.branch);
    const moved = await rebaseOnto(task.folder, task.branch, onto, task.baseCommit);
    if (!moved.ok) return moved;
    task.base = base;
    task.baseCommit = await headOf(task.root, onto);
    task.stackedOn = null;
    this.cache.delete(taskId);
    this.touch();
    if (pushed) {
      const again = await pushMoved(task.folder, task.branch);
      if (!again.ok) return { ok: true, message: `Moved onto ${base}; the host's copy was not replaced: ${again.message}` };
    }
    return { ok: true, message: `Moved onto ${base}` };
  }

  /** Pushes the task's branch; `url` is the host's own page for proposing it, when the host is one Mozel knows the address of. */
  async push(taskId: string): Promise<GitResult & { url: string | null }> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return { ok: false, message: 'This task has no branch of its own', url: null };
    const remote = await originUrl(task.root);
    if (!remote) return { ok: false, message: 'The project has no remote called origin', url: null };
    const result = await pushBranch(task.folder, task.branch);
    const url = result.ok && task.base ? proposeUrl(remote, task.base, task.branch) : null;
    if (result.ok) task.outcome = { how: 'pushed', at: this.now(), url };
    this.touch();
    return { ...result, url };
  }

  /**
   * Lets a settled task's worktree go where nothing in it would be lost (decision 0010): no change that is not
   * committed, and its commits merged, pushed as they stand, or none of its own. The branch stays, and so does the task;
   * brought back, `restoreWorktree` makes the worktree again from the branch. Null when it went; else why it stays.
   */
  async clearWorktree(taskId: string): Promise<string | null> {
    const task = this.get(taskId);
    if (!task || !task.branch || task.phase !== 'ready' || task.cleared) return 'It has no worktree of its own to let go';
    if (task.sessionId && this.deps.session(task.sessionId)) return 'Its agent still runs there';
    const kept = task.base ? await isMergedInto(task.root, task.branch, task.base) : false;
    const changes = await this.changes(taskId, true);
    if (!changes) return 'Its worktree could not be read';
    if (changes.dirty > 0) return 'It has changes that are not committed';
    if (!(kept || changes.ahead === 0 || (await isPushed(task.root, task.branch)))) return 'Its commits are not merged and not pushed';
    const removed = await removeWorktree(task.root, task.folder, this.rootFor(task.folder), false);
    if (!removed.ok) return removed.message;
    task.cleared = this.now();
    this.cache.delete(taskId);
    this.touch();
    return null;
  }

  /** A task whose worktree was let go: the worktree made again from its branch, where it was. */
  async restoreWorktree(taskId: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || !task.cleared || !task.branch) return { ok: true, message: '' };
    // Made again as the project asks of its worktrees now (in part, where .mozel/worktree.json says so).
    const made = await restoreWorktree(task.root, task.folder, task.branch, this.rootFor(task.folder), (await this.worktreeSpec(task.root)).sparse);
    if (!made.ok) return made;
    task.cleared = null;
    this.cache.delete(taskId);
    this.touch();
    return made;
  }

  /**
   * Puts a task away: its agent ends, its worktree and branch go. A task whose work is nowhere
   * else (not merged, not pushed as it stands) is only put away with `discard`: the page asks
   * first, and this says "unmerged" until it has.
   */
  async archive(taskId: string, discard: boolean): Promise<ArchiveResult> {
    const task = this.get(taskId);
    if (!task) return { ok: false, reason: 'failed', message: 'Unknown task' };
    if (task.branch && task.phase === 'ready') {
      const kept = task.base ? await isMergedInto(task.root, task.branch, task.base) : false;
      const changes = await this.changes(taskId, true);
      const dirty = (changes?.dirty ?? 0) > 0;
      const safe = !dirty && (kept || (changes?.ahead ?? 0) === 0 || (await isPushed(task.root, task.branch)));
      if (!safe && !discard) return { ok: false, reason: 'unmerged', message: dirty ? 'It has changes that are not committed' : 'Its commits are not merged and not pushed' };
      if (task.sessionId) this.deps.endSession(task.sessionId);
      // Before its folder goes: its checkpoints are let go through that folder's repository.
      if (task.threadId) await this.deps.endThread?.(task.threadId);
      const removed = await removeWorktree(task.root, task.folder, this.rootFor(task.folder), !safe || dirty);
      if (!removed.ok) return { ok: false, reason: 'failed', message: removed.message };
      // Merged: Git lets it go. Otherwise the user said so, or the remote has it.
      const gone = await deleteBranch(task.root, task.branch, !kept);
      if (!gone.ok) console.warn(`[tasks] the branch ${task.branch} stays: ${gone.message}`);
      if (!safe) task.outcome = { how: 'discarded', at: this.now() };
      await this.letExtrasGo(task);
    } else {
      if (task.sessionId) this.deps.endSession(task.sessionId);
      if (task.threadId) await this.deps.endThread?.(task.threadId);
      // A worktree that was half made is taken away too; a task in the project's own folder leaves that folder alone.
      if (task.branch) {
        await removeWorktree(task.root, task.folder, this.rootFor(task.folder), true);
        await deleteBranch(task.root, task.branch, true);
      }
    }
    task.archivedAt = this.now();
    task.sessionId = null;
    task.threadId = null;
    this.cache.delete(taskId);
    await rm(path.join(this.deps.promptsDir, `${task.id}.txt`), { force: true }).catch(() => undefined);
    this.touch();
    return { ok: true };
  }
}
