// Tasks: the list and the actions on one task. The rules are in shared/tasks.ts. Git is main/git.ts (reads) and
// main/git-write.ts (writes). This file stores the list in the profile, creates a task (its worktree, its files, its
// agent in a terminal session or a conversation) and carries out the page's requests.
//
// It knows nothing of windows or terminals: session start and end are injected, so a task's whole life can run in a
// test against a throwaway repository.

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

interface TaskManagerDeps {
  file: string;
  /** Where each task's prompt is stored as its own file (the agent reads it from there). */
  promptsDir: string;
  /** Where task worktrees are created unless the user chose another folder (`worktreeHome`). */
  worktreesDir: string;
  /** The folder the user chose for worktrees (the `worktreeDir` setting), or null to use `worktreesDir`. */
  worktreeHome?: () => string | null;
  /** Reports extra-repository worktrees kept when their task was archived because they still held work. */
  extrasKept?: (title: string, folders: string[]) => void;
  /** The project's own environment variables for a program started in it (main/project-env.ts). */
  projectEnv?: (root: string) => Promise<Record<string, string>>;
  /** Every folder worktrees were created in. A worktree is only removed or recreated inside one of these. */
  worktreeRoots?: () => string[];
  /** The prefix of a new task's branch (one word), `mozel` by default. */
  branchPrefix?: () => string;
  /** Whether a new worktree's submodules are initialized (when the project has any). */
  submodules?: () => boolean;
  /** The parent of the per-task folders of tasks without a project. */
  scratchDir: string;
  presets: () => AgentPreset[];
  /**
   * Starts the preset's program in a terminal session in `cwd`, as a tab. With `promptFile`, its content is the
   * program's last argument. `tabId` is the task's existing tab, reused when it is still open.
   */
  startSession: (options: { preset: AgentPreset; cwd: string; title: string; promptFile: string | null; tabId: string | null; root: string; behind?: boolean; env?: Record<string, string> }) => { sessionId: string; tabId: string | null };
  session: (sessionId: string) => PtySessionInfo | undefined;
  /** Ends a session for good and closes its tab. */
  endSession: (sessionId: string) => void;
  /**
   * For a preset with a Mozel conversation (`driverOf` in shared/agent.ts): creates the conversation in `cwd` as a tab
   * and sends the prompt as its first message. Returns null for a terminal preset, which uses `startSession`.
   * `parent` is the conversation whose agent started the task: the prompt is attributed to that agent, not the user.
   */
  startThread?: (options: { preset: AgentPreset; cwd: string; title: string; prompt: string; root: string; start: TaskStart; images?: TaskImage[]; parent?: string }) => { threadId: string; tabId: string | null } | null;
  /**
   * Runs the project's setup scripts in a new worktree before the agent starts. Returns an error message (kept as the
   * task's note) or null. The agent starts either way.
   */
  setUp?: (task: Task) => Promise<string | null>;
  /** Whether a conversation still exists. */
  hasThread?: (threadId: string) => boolean;
  /** Removes a conversation for good (with its checkpoints in the repository) and closes its tab. */
  endThread?: (threadId: string) => Promise<void>;
  renameThread?: (threadId: string, title: string) => void;
  /** The task's agent is mid-turn, so nothing is merged into its worktree. */
  busy?: (task: Task) => boolean;
  /** A child was merged into its lead's branch. The lead is told so it can try the merged result. */
  mergedInto?: (child: Task, lead: Task) => void;
  /** The list changed. */
  changed: (tasks: Task[]) => void;
  /**
   * A task owned elsewhere (a T3 Code thread with its checkout as the task's, main/t3/branch.ts), by id, so every
   * checkout read here works on it unchanged. Never listed, saved or created here.
   */
  outside?: (taskId: string) => Task | undefined;
  now?: () => number;
}

/** How a conversation is started, for agents that have one. Chosen in the card. */
interface TaskStart {
  access?: 'supervised' | 'accept-edits' | 'auto' | 'full' | undefined;
  plan?: boolean | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  /** Open the tab in the background. */
  behind?: boolean | undefined;
  /** Create the task now but hold its first message until this time (epoch ms). */
  after?: number | undefined;
  /** Run the agent in a terminal with its own screen, even where Mozel could draw its conversation. */
  terminal?: boolean | undefined;
}

interface CreateTask {
  prompt: string;
  presetId: string;
  /** The task's folder. Its repository's main checkout becomes the task's project. */
  cwd: string;
  isolation: TaskIsolation;
  start?: TaskStart | undefined;
  /** The conversation whose agent asked for the task. */
  askedBy?: string | undefined;
  /** The conversation whose agent started it (asked for it, or ran the workflow it is a phase of). */
  parent?: string | undefined;
  /** The task to stack on: a task of the same project with its own branch. */
  onTop?: string | undefined;
  /** Images for the first message. Held only until the conversation starts, never saved with the task. */
  images?: TaskImage[] | undefined;
  /** The start branch when not the project's current one (local or `origin/…`). Worktrees only. */
  from?: string | undefined;
  /** The race it belongs to: the same prompt given to several agents at once. */
  race?: string | undefined;
  /** The issue it starts from (validated again here). */
  issue?: TaskIssue | undefined;
}

interface TaskImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
}

type ArchiveResult = { ok: true } | { ok: false; reason: 'unmerged' | 'failed'; message: string };

/** Parses the saved last start, field by field, or null. */
function lastFromRecord(raw: unknown): TaskLast | null {
  if (!isRecord(raw) || typeof raw['presetId'] !== 'string' || raw['presetId'] === '' || raw['presetId'].length > 64) return null;
  const access = raw['access'];
  return {
    presetId: raw['presetId'],
    isolation: raw['isolation'] === 'local' ? 'local' : 'worktree',
    access: access === 'supervised' || access === 'accept-edits' || access === 'auto' || access === 'full' ? access : null,
    plan: raw['plan'] === true,
    model: typeof raw['model'] === 'string' && raw['model'] !== '' && raw['model'].length <= 200 ? raw['model'] : null,
    // The agent is validated field by field. Anything else means the host's default and is not written.
    ...((): { agent?: AiChoice } => {
      const agent = aiChoiceFrom(raw['agent']);
      return agent ? { agent } : {};
    })(),
  };
}

const VERSION = 1;
/** An archived task is forgotten after this long. */
const KEEP_ARCHIVED_MS = 30 * 24 * 60 * 60 * 1000;
/** The minimum interval before Git is asked about a task's changes again. */
const CHANGES_FRESH_MS = 1_500;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null);

/** Parses a saved task, or null when the record is not one (hand-edited file, older shape). */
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
    // A session does not outlive the app: the saved id is looked up again and dropped unless it still exists.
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
  /** Each changed file's size, mtime and hash at last read, per task. */
  private readonly hashes = new Map<string, Map<string, { size: number; mtime: number; hash: string }>>();
  private last: TaskLast | null = null;
  private readonly saver = new DebouncedSaver(200);
  private readonly cache = new Map<string, { at: number; changes: TaskChanges }>();
  /** A read of a task's changes in progress, plus the single fresh read queued after it (shared by all fresh requests). */
  private readonly reading = new Map<string, { run: Promise<TaskChanges>; next: Promise<TaskChanges | null> | null }>();
  /**
   * Reads of a checkout's changes in progress, by checkout and base. Tasks on the same checkout share one read, so many
   * conversations on one repository do not each read it every few seconds.
   */
  private readonly sharedReads = new Map<string, Promise<Awaited<ReturnType<typeof changesAgainst>>>>();
  /** At most this many such reads run at once across Mozel; the rest wait (each is six or more Git processes). */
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
    // Leads saved without a team colour get one now, in creation order (stable across starts until it is written).
    for (const task of [...this.tasks].sort((a, b) => a.createdAt - b.createdAt)) if (task.team === undefined && task.archivedAt === null && parentOf(task) === null) task.team = teamFor(this.tasks, task.root);
  }

  /** The last task's start options, for the card that creates the next one. Null before the first. */
  lastStart(): TaskLast | null {
    return this.last;
  }

  /** Records a start made elsewhere (a host's thread from the desk) as the next card's default too. */
  rememberStart(last: TaskLast): void {
    this.last = lastFromRecord(last);
    this.touch();
  }

  /** The tasks not archived, newest first. */
  list(): Task[] {
    return this.tasks
      .filter((task) => task.archivedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((task) => ({ ...task, sessionId: task.sessionId && this.deps.session(task.sessionId) ? task.sessionId : null }));
  }

  /** The task a conversation belongs to, if any (a host's conversation is its own task: `outside`). */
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
   * Creates a task and starts its agent. Returns once the task is listed ("preparing"). The worktree and agent follow,
   * and the list reports when they are ready or why not.
   */
  async create(input: CreateTask): Promise<Task> {
    const prompt = input.prompt.replace(/\r\n?/g, '\n').trim();
    // With no prompt the agent starts idle and the user instructs it in its own terminal.
    if (prompt.length > TASK_PROMPT_MAX) throw new Error('That is too long for a prompt');
    const preset = this.deps.presets().find((p) => p.id === input.presetId);
    if (!preset || preset.command.trim() === '') throw new Error('A task needs an agent: a preset with a command');
    if (!path.isAbsolute(input.cwd) || !(await stat(input.cwd).then((s) => s.isDirectory(), () => false))) throw new Error('That folder is not there');
    // A task without a project gets its own folder under Mozel's scratch folder, which acts as its "project" (so such
    // tasks group together in the list). Nothing around it on disk is inspected.
    const scratch = path.dirname(input.cwd) === this.deps.scratchDir;
    const facts = scratch ? null : await repoFacts(input.cwd);
    // Stacked on another task: branch from that task's current branch, and target its pull request at it.
    const lower = input.onTop ? this.get(input.onTop) : undefined;
    if (input.onTop !== undefined && (!lower || lower.isolation !== 'worktree' || !lower.branch || !facts || lower.root !== facts.main)) throw new Error('A task goes on top of a task with a branch of its own, in the same project');
    const lowerHead = lower?.branch ? await headOf(lower.root, lower.branch) : null;
    if (lower && !lowerHead) throw new Error('The task below has no commit to start from');
    // Starting from a branch other than the project's current one (chosen on the home, or a pull request's) needs a
    // worktree, since the project's own folder stays on its branch.
    const from = !lower && input.from && facts ? input.from : null;
    if (from && input.isolation !== 'worktree') throw new Error('A task in the project works on the branch the project is on: choose a worktree of its own to start from another');
    const fromCommit = from && facts ? await commitOf(facts.root, from) : null;
    if (from && !fromCommit) throw new Error(`There is no branch “${from}” to start from`);
    const id = randomUUID();
    const title = titleOf(prompt);
    // A worktree needs a repository with at least one commit. Anything else runs in place.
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
      // A port block no other listed task holds.
      port: freePortBlock(this.tasks.filter((other) => other.archivedAt === null).map((other) => other.port)),
      ...(input.race && RACE_ID.test(input.race) ? { race: input.race } : {}),
      ...((): { issue?: TaskIssue } => {
        const issue = input.issue ? taskIssueFrom(input.issue) : null;
        return issue ? { issue } : {};
      })(),
    };
    this.tasks.push(task);
    // The next card starts from these options.
    this.last = { presetId: preset.id, isolation: input.isolation, access: input.start?.access ?? null, plan: input.start?.plan === true, model: input.start?.model ?? null };
    this.touch();
    void this.prepare(task, preset, input.start ?? {}, input.images ?? []).catch((error: unknown) => this.fail(task, error instanceof Error ? error.message : String(error)));
    return { ...task };
  }

  /** A new empty folder for a task without a project, named by date and a few letters, readable by the user only. */
  async scratch(): Promise<string> {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const folder = path.join(this.deps.scratchDir, `${day}-${randomUUID().slice(0, 6)}`);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  /** The project's worktree spec from `.mozel/worktree.json` (none means check out everything). */
  private async worktreeSpec(root: string): Promise<{ sparse: string[]; problem: string | null }> {
    const text = await readFile(path.join(root, '.mozel', 'worktree.json'), 'utf8').catch(() => null);
    if (text === null) return { sparse: [], problem: null };
    const spec = worktreeSpecFrom(text.slice(0, 64_000));
    return typeof spec === 'string' ? { sparse: [], problem: spec } : { sparse: spec.sparse, problem: null };
  }

  /** Whether a task has no project (a quick chat) and works in its own folder under Mozel's. */
  isQuick(task: Pick<Task, 'folder' | 'root'>): boolean {
    return task.root === this.deps.scratchDir && path.dirname(task.folder) === this.deps.scratchDir;
  }

  /**
   * Promotes a project-less task (a quick chat) to a project of its own. Its folder moves to `dest`, which becomes a
   * repository on main with an empty first commit (the agent's files stay uncommitted), and the task keeps its colour.
   * The caller makes sure nothing runs in the folder.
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
      // Across disks: copy, then remove Mozel's folder once the copy is complete.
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
   * Moves a task that works in the project's own checkout into its own worktree: a new branch from the project's
   * current branch, checked out beside and set up like a new task's. Uncommitted changes stay in the project folder
   * (Bring My Folder's Changes carries them over). The caller moves the conversation.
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
   * Adds another repository to a task that has its own worktree: a worktree of it beside, on a branch named like the
   * task's branch, made from that repository's current state. Returns the existing one if already added. The caller
   * gives the conversation the folder.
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
   * Releases a task's extra repositories when it is archived. A worktree with nothing to lose (no uncommitted change, no
   * unpushed commit) is removed with its branch. One with work stays, and the user is told, since an archived task's
   * note would never be read.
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

  /** The worktree folder a task's worktree lives in: one Mozel created worktrees in, else its own parent (which the guard refuses). */
  private rootFor(folder: string): string {
    const roots = [this.deps.worktreesDir, ...(this.deps.worktreeRoots?.() ?? [])];
    return roots.find((root) => path.resolve(folder).startsWith(`${path.resolve(root)}${path.sep}`)) ?? this.deps.worktreesDir;
  }

  private async prepare(task: Task, preset: AgentPreset, start: TaskStart, images: TaskImage[] = []): Promise<void> {
    if (task.branch && task.baseCommit) {
      // The project's worktree spec (.mozel/worktree.json) may limit the checkout to some folders. An unreadable spec is
      // reported and the checkout is full.
      const spec = await this.worktreeSpec(task.root);
      const made = await addWorktree(task.root, task.folder, task.branch, task.baseCommit, spec.sparse);
      if (!made.ok) return this.fail(task, made.message);
      const included = await copyIncluded(task.root, task.folder);
      task.copied = included.copied;
      task.note = included.problem;
      if (spec.sparse.length > 0) task.note = [task.note, `Checked out in part: ${spec.sparse.join(', ')} (.mozel/worktree.json).`].filter(Boolean).join(' ');
      if (spec.problem) task.note = [task.note, `${spec.problem}: checked out whole.`].filter(Boolean).join(' ');
      // Initialize submodules as the project's checkout has them, reporting any that fail.
      if (this.deps.submodules?.() !== false && existsSync(path.join(task.folder, '.gitmodules'))) {
        const subs = await initSubmodules(task.folder);
        if (!subs.ok) task.note = task.note ? `${task.note} Its submodules were not set up: ${subs.message}` : `Its submodules were not set up: ${subs.message}`;
      }
      if (this.deps.setUp && task.archivedAt === null) {
        const problem = await this.deps.setUp({ ...task });
        if (problem) task.note = task.note ? `${task.note} ${problem}` : problem;
      }
    }
    // Archived while being created: start nothing.
    if (task.archivedAt !== null) return;
    // An agent with a Mozel conversation gets the prompt as its first message, unless a terminal was requested.
    const thread = start.terminal === true ? null : this.deps.startThread?.({ preset, cwd: task.folder, title: task.title, prompt: task.prompt, root: task.root, start, ...(images.length > 0 ? { images } : {}), ...(parentOf(task) !== null ? { parent: parentOf(task)! } : {}) });
    // Images cannot be typed into a terminal program, so say so instead of dropping them silently.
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
   * Restarts the task's agent in its folder and tab, without the prompt: after Mozel was closed, or when the agent
   * exited to its shell. An agent still present (working or waiting) is left alone.
   */
  restart(taskId: string, project: Record<string, string> = {}): Task {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready') throw new Error('Unknown task');
    // A conversation's agent starts again when the next message is sent.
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
   * The task's tab now shows this session: after a restart the tab got a shell in its folder (or found its agent still
   * running where sessions persist), or the user opened a tab for an agent that had none.
   */
  adopt(taskId: string, tabId: string, sessionId: string): void {
    const task = this.get(taskId);
    if (!task || (task.tabId === tabId && task.sessionId === sessionId)) return;
    task.tabId = tabId;
    task.sessionId = sessionId;
    this.touch();
  }

  /** The task's tab now shows this conversation (after a restart, or when the conversation had to be recreated). */
  adoptThread(taskId: string, tabId: string, threadId: string): void {
    const task = this.get(taskId);
    if (!task || (task.tabId === tabId && task.threadId === threadId)) return;
    task.tabId = tabId;
    task.threadId = threadId;
    task.sessionId = null;
    this.touch();
  }

  /**
   * Creates a task for an existing conversation (one made from a saved scene), in its folder as is, with no branch of
   * its own. With `quick`, the conversation lives in its own folder under Mozel's (a page's conversation whose tab
   * closed) and becomes a quick chat with no tab.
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

  /** Every non-archived task as stored (used at startup to match tabs to tasks). */
  kept(): Task[] {
    return this.tasks.filter((task) => task.archivedAt === null).map((task) => ({ ...task }));
  }

  /** The task's conversation was handed to another agent: the task records that preset from now on. */
  setPreset(taskId: string, presetId: string): void {
    const task = this.get(taskId);
    if (!task || task.presetId === presetId) return;
    task.presetId = presetId;
    this.touch();
  }

  /** Stores the pull request state the host just reported, so it is available without asking again. */
  setPull(taskId: string, pull: PullRequest | null): void {
    const task = this.get(taskId);
    if (!task || JSON.stringify(task.pull) === JSON.stringify(pull)) return;
    task.pull = pull;
    this.touch();
  }

  /** Sets a new title, by the user (the agent's names never override it afterwards) or by the agent. */
  rename(taskId: string, title: string, by: 'you' | 'agent' = 'you'): void {
    const task = this.get(taskId);
    const next = title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!task || next === '') return;
    task.title = next;
    task.named = by;
    if (task.threadId) this.deps.renameThread?.(task.threadId, next);
    this.touch();
  }

  /** The task's changes since its start, or null when Git has nothing to compare. */
  async changes(taskId: string, fresh = false): Promise<TaskChanges | null> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.repository || !task.baseCommit) return null;
    const cached = this.cache.get(taskId);
    if (!fresh && cached && this.now() - cached.at < CHANGES_FRESH_MS) return cached.changes;
    // One read at a time per task. Each is six or more Git processes, and requests can arrive faster than a loaded machine
    // answers (a checkout that changes constantly fires a status event each time), so they would pile up. A non-fresh
    // request joins the read in progress. A fresh one joins the single read queued after it, which sees every change
    // made before the request.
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

  /** Runs `read` when fewer than READS_AT_ONCE reads are running, else after one ends. */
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
    // Current file hashes for the review's viewed marks (rehashed only when a file changed).
    const files = await this.hashed(taskId, this.checkout(task), found.files);
    const changes: TaskChanges = { ahead: found.ahead, behind: found.behind, dirty: found.dirty, added: found.added, removed: found.removed, files, against: found.against, ...(found.conflicts ? { conflicts: found.conflicts } : {}) };
    this.cache.set(taskId, { at: this.now(), changes });
    return changes;
  }

  async diff(taskId: string, file: string, untracked: boolean, ignoreSpace = false, sinceHead = false): Promise<string> {
    const task = this.get(taskId);
    const changes = task ? await this.changes(taskId) : null;
    if (!task || !changes?.against) return '';
    // Only files the task is known to have changed, so the page cannot request arbitrary paths.
    if (!changes.files.some((entry) => entry.path === file && entry.untracked === untracked)) return '';
    // While composing a commit, diff against the branch's last commit, which is what the commit would include.
    const against = sinceHead ? await headCommit(this.checkout(task)) : changes.against;
    return against ? gitDiffAgainst(this.checkout(task), against, file, untracked, ignoreSpace) : '';
  }

  /** The commits on the task's branch since it started, newest first, each with its files (fifty at most). */
  async commits(taskId: string): Promise<TaskCommit[]> {
    const task = this.get(taskId);
    const changes = task ? await this.changes(taskId) : null;
    if (!task || !changes?.against) return [];
    const root = this.checkout(task);
    const listed = await gitCommitsSince(root, changes.against, 50);
    return Promise.all(listed.map(async (commit) => ({ ...commit, files: (await gitCommitFiles(root, commit.sha)).map((file) => ({ ...file, untracked: false })) })));
  }

  /** One file's diff in one of the task's commits (both must be known to the task). */
  async commitDiff(taskId: string, sha: string, file: string, ignoreSpace = false): Promise<string> {
    const commit = (await this.commits(taskId)).find((candidate) => candidate.sha === sha);
    const task = this.get(taskId);
    if (!task || !commit || !commit.files.some((entry) => entry.path === file)) return '';
    return gitCommitDiff(this.checkout(task), sha, file, ignoreSpace);
  }

  /** Every changed line containing `query`: tracked files from one diff, new files each on their own. */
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

  /** Lets a lead's children talk to each other, or not. Only the lead's task can set it. */
  setTeamTalk(taskId: string, on: boolean): void {
    const task = this.get(taskId);
    if (!task || parentOf(task) !== null) throw new Error('Only a conversation you started has a team of its own.');
    if (on) task.teamTalk = true;
    else delete task.teamTalk;
    this.touch();
  }

  /** Sets the task's labels as the user wrote them (empty removes them). */
  setLabels(taskId: string, labels: readonly string[]): void {
    const task = this.get(taskId);
    if (!task) return;
    const next = labelsFrom(labels.join(','));
    if (next.length > 0) task.labels = next;
    else delete task.labels;
    this.touch();
  }

  /**
   * Renames the task's branch to a name its agent wrote, where still allowed (`branchKept` in shared/task-names.ts).
   * Rechecked after each await, since a push or a stacked task may have appeared. Returns whether it renamed.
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

  /** Sets the task's column on its project's board, or null to follow its state. */
  setStage(taskId: string, stage: TaskStage | null): void {
    const task = this.get(taskId);
    if (!task) return;
    if (stage) task.stage = stage;
    else delete task.stage;
    this.touch();
  }

  /** When its work was handed into the project's folder, or null after it was taken back out. */
  setHanded(taskId: string, at: number | null): void {
    const task = this.get(taskId);
    if (!task) return;
    if (at === null) delete task.handed;
    else task.handed = at;
    this.touch();
  }

  /** Marks a file viewed (with its current hash), or clears the mark with null. */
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

  /** Hashes of each changed file (300 files at most; large files by size and mtime), cached while a file is unchanged. */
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

  /** The checkout Git is asked about: the task's own worktree, or the project's root (Git names paths from the root wherever the agent started). */
  private checkout(task: Task): string {
    return task.branch ? task.folder : task.root;
  }

  /**
   * Commits everything the task changed, new files included. Only in the task's own worktree: in the project's own
   * checkout "everything" would include the user's own work in progress and files never meant to be added.
   */
  async commit(taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return { ok: false, message: 'This task works in the project’s own folder: commit there yourself, or let its agent' };
    const words = message.trim() === '' ? commitSubject(task.title) : message.slice(0, 5000);
    // Some hunks left out: commit each such file's diff against HEAD without them, as the review showed it.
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
    // Only the files chosen in the review when some were left out, else everything.
    const result = files ? await commitSome(task.folder, words, files) : await commitAll(task.folder, words);
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /**
   * Anything that looks like a key or token in what a commit would include (the chosen files, else all), or in what a
   * push would send (commits after the remote's copy of the branch, else after the task's start).
   */
  async secretsBefore(taskId: string, what: 'commit' | 'push', files?: readonly string[]): Promise<SecretFound[]> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return [];
    if (what === 'commit') return secretsInDiff(await addedForCommit(task.folder, files ?? null));
    const since = (await commitOf(task.folder, `refs/remotes/origin/${task.branch}`)) ?? task.baseCommit;
    return since ? secretsInDiff(await addedSince(task.folder, since)) : [];
  }

  /** Reverts one file to its state at the task's start (uncommitted: the next commit includes it). */
  async takeBackFile(taskId: string, file: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch || !task.baseCommit) return { ok: false, message: 'This task has no branch of its own' };
    const result = await restoreFileTo(task.folder, task.baseCommit, file);
    this.cache.delete(taskId);
    this.touch();
    return result;
  }

  /** Reverts one hunk of a task's file to its state at the task's start (uncommitted). */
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

  /** Merges the task's branch into the branch it came from. Uncommitted work is not included; the page warns first. */
  async merge(taskId: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || task.phase !== 'ready' || !task.branch) return { ok: false, message: 'This task has no branch of its own' };
    if (!task.base) return { ok: false, message: 'The project was on no branch when the task was made: there is nothing to merge into' };
    // A lead's child (stacked on it) is merged inside the lead's worktree, which has the branch checked out, one at a
    // time and only while the lead is idle. The lead is told so it can try the merged result.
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
   * Merges the task's base branch into its own ("update from base"), in its worktree, with nothing uncommitted. On a
   * conflict the merge stays in progress and the files are named for the agent to resolve; `giveUpBase` aborts it.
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
   * Restacks a task after the task below it landed (merged here, or its pull request merged on the host). Its own
   * commits move onto the base below (the host's after a fetch, where there is one), and a pushed branch is pushed again
   * only if the host's copy is still what was pushed. On a conflict nothing moves and the files are named.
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

  /** Pushes the task's branch. `url` is the host's page for proposing it, when Mozel knows that host's address scheme. */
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
   * Removes a settled task's worktree when nothing would be lost: no uncommitted change, and its commits merged, pushed
   * as they stand, or none. The branch and the task stay; `restoreWorktree` recreates the worktree from the branch.
   * Returns null when removed, else the reason it stays.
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

  /** Recreates a removed worktree from its branch, at its old path. */
  async restoreWorktree(taskId: string): Promise<GitResult> {
    const task = this.get(taskId);
    if (!task || !task.cleared || !task.branch) return { ok: true, message: '' };
    // Recreated with the project's current worktree spec (partial where .mozel/worktree.json says so).
    const made = await restoreWorktree(task.root, task.folder, task.branch, this.rootFor(task.folder), (await this.worktreeSpec(task.root)).sparse);
    if (!made.ok) return made;
    task.cleared = null;
    this.cache.delete(taskId);
    this.touch();
    return made;
  }

  /**
   * Archives a task: its agent ends, its worktree and branch are removed. A task whose work exists nowhere else (not
   * merged, not pushed as it stands) is archived only with `discard`: until then this returns "unmerged" and the page asks.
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
      // Before the folder goes, release the conversation's checkpoints through that folder's repository.
      if (task.threadId) await this.deps.endThread?.(task.threadId);
      const removed = await removeWorktree(task.root, task.folder, this.rootFor(task.folder), !safe || dirty);
      if (!removed.ok) return { ok: false, reason: 'failed', message: removed.message };
      // Merged branches delete normally. Otherwise force, since the user confirmed or the remote has it.
      const gone = await deleteBranch(task.root, task.branch, !kept);
      if (!gone.ok) console.warn(`[tasks] the branch ${task.branch} stays: ${gone.message}`);
      if (!safe) task.outcome = { how: 'discarded', at: this.now() };
      await this.letExtrasGo(task);
    } else {
      if (task.sessionId) this.deps.endSession(task.sessionId);
      if (task.threadId) await this.deps.endThread?.(task.threadId);
      // A half-created worktree is removed too. A task in the project's own folder leaves that folder alone.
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
