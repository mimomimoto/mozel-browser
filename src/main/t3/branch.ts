// The branch panel for a conversation held by T3 Code. The review for Mozel's own tasks (TaskReview in
// renderer/components/tasks.ts) works for a T3 thread too, with the thread's checkout as its task.
//
// Reads of the checkout (each file's diff, commits, search, reverting a file, a merge into the base in the project's
// own folder, a commit of selected hunks) use Mozel's own git. Everything T3 has a command for goes through T3, so T3's
// thread and T3's other clients see it at once: a commit (`git.runStackedAction commit` with the user's message and
// files), a push, a pull request (`create_pr`), its state and checks (`pullRequests.detail`, `checks`), review threads
// and replies (`activity`, `replyToThread`, `setThreadResolution`), a review (`submitReview`), ready and merge
// (`runAction`), and removing the worktree (`vcs.removeWorktree`). The branch's position (ahead, behind, upstream,
// T3's pull request) comes from T3's git status stream (`subscribeVcsStatus`) while the review is open, so a commit made
// in T3's client or a pull request change on the host shows without a press.
//
// Nothing here writes to a repository or remote on its own. Mozel's git writes only a merge, a revert or a partial
// commit the user pressed for. T3's writes are T3 commands on a press, after the key scan every commit and push gets
// (`secretsAllowed`).

import type { About, Question } from '../../shared/ask.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import type { TaskPullRequest } from '../../shared/ipc.ts';
import type { ReviewThread } from '../../shared/review-threads.ts';
import { checksAsk, commitSubject, isPlainRef, reviewAsk, type MergeWay, type PullRequest, type Task, type TaskChanges } from '../../shared/tasks.ts';
import type { T3Line } from '../../shared/t3-shell.ts';
import { foldStanding, mergeWaysOf, pullOfDetail, pullOfLink, pullRefOfLink, stackedWords, standingOf, threadsOfActivity, type T3BranchStanding, type T3PullRef } from '../../shared/t3-pull.ts';
import { T3_PRESET, t3ThreadIdOf } from '../../shared/t3-wire.ts';
import { commitOf, hardenedGit, leftBaseAt, uncommittedFiles, whyNoCommit } from '../git.ts';
import { Glances, standsOf } from '../host-kit/glances.ts';
import type { T3Link } from './link.ts';
import type { T3Side } from './side.ts';
import { type Json, obj } from '../../shared/json.ts';

interface T3BranchDeps {
  link: T3Link;
  /** The review's viewed marks, by thread (the side store's `review` kind). */
  side: T3Side;
  /** Mozel's own git on the thread's checkout, through the task store with the thread as its task (`outside`). */
  tasks: { changes: (taskId: string, fresh?: boolean) => Promise<TaskChanges | null>; commit: (taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>) => Promise<{ ok: boolean; message: string }> };
  /** Tells the review to reload: T3's status or the shell row's pull request changed. */
  send: (channel: 'task:t3-vcs', payload: { taskId: string }) => void;
  /** Redraws the sidebar's task rows (a viewed mark, a base learnt). */
  changed: () => void;
  /** Before a commit or push: names anything that looks like a key and asks the user. */
  secretsAllowed: (taskId: string, what: 'commit' | 'push', files?: readonly string[]) => Promise<boolean>;
  confirmed: (question: Question, about: About) => Promise<boolean>;
  /** Asks how to merge a pull request on the host: the question, then a menu of other ways. Null to cancel. */
  mergeWay: (title: string, base: string | null, ways: MergeWay[], at: { x: number; y: number }) => Promise<MergeWay | null>;
  /** Sends a message to the thread's agent through T3 (the failing checks, the review). */
  tell: (threadId: string, text: string) => Promise<void>;
  toast: (message: string) => void;
  now?: () => number;
}

/** How long T3's status stream for a checkout stays open after the review last asked. */
const WATCH_IDLE_MS = 3 * 60_000;
/** How long to wait for T3's first status snapshot before reading the checkout without it. */
const FIRST_STANDING_MS = 6_000;
const REVIEW_KIND = 'review';

interface Watch {
  cwd: string;
  standing: { local: unknown; remote: unknown } | null;
  stop: () => void;
  /** T3's stream for the checkout runs. Without it, what is known here is learnt again when it is asked for. */
  alive: boolean;
  /** When the review, or a conversation on the stage, last asked; 0 when only its row did. */
  lastAsked: number;
  /** Settles when what the last asking began is known (the stream's first word, the base). */
  ready: Promise<void>;
  /** The branch the thread's branch is compared against, and their merge base (local git). */
  base: string | null;
  baseCommit: string | null;
  upstream: string | null;
  repository: boolean;
  /** The virtual task, kept so the task store's writes to it persist between calls. */
  task: Task | null;
  /** The pull request as last read from T3 on a press, and the merge methods the host allows. */
  detail: PullRequest | null;
  ways: MergeWay[];
  threads: { threads: ReviewThread[]; commentIds: Map<number, { threadId: string; commentId: string }> } | null;
  viewed: Record<string, string> | null;
  /** When the thread's work was put into the project's folder to try; null when it is not there. */
  handed: number | null;
  /** Something changed since the task store last read the checkout. */
  dirty: boolean;
}

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export class T3Branch {
  private readonly deps: T3BranchDeps;
  private readonly watches = new Map<string, Watch>();
  /** Whether each thread's checkout was a repository at last read, kept after its watch ends (`decorate`). */
  private readonly wasRepository = new Map<string, boolean>();
  /** What was read of each thread's checkout last, for its row. */
  private readonly glances = new Glances(() => this.now());
  private readonly now: () => number;
  private readonly tidy: NodeJS.Timeout;

  constructor(deps: T3BranchDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.tidy = setInterval(() => this.letGo(), 60_000);
    this.tidy.unref?.();
  }

  shutdown(): void {
    clearInterval(this.tidy);
    for (const watch of this.watches.values()) watch.stop();
    this.watches.clear();
  }

  // ----- the thread as a task ---------------------------------------------------------------------

  /** The id if it names a T3 thread this panel handles, else null. */
  private own(taskId: unknown): string | null {
    return typeof taskId === 'string' && t3ThreadIdOf(taskId) !== null && this.deps.link.line(taskId) !== null ? taskId : null;
  }

  /**
   * The thread as a task store task (`TaskManagerDeps.outside`): its checkout, branch, the base learnt from T3's status
   * and the merge base, so every read of Mozel's git works unchanged. Undefined for an id that is not a T3 thread or
   * one T3 does not list.
   */
  task(taskId: string): Task | undefined {
    const line = this.own(taskId) ? this.deps.link.line(taskId) : null;
    if (!line) return undefined;
    const project = this.deps.link.project(line.projectId);
    const root = project?.root ?? line.worktreePath;
    if (!root) return undefined;
    const watch = this.watches.get(taskId);
    const standing = watch?.standing ? standingOf(watch.standing.local, watch.standing.remote) : null;
    const folder = line.worktreePath ?? root;
    const branch = line.worktreePath ? (line.branch ?? standing?.refName ?? null) : null;
    const task: Task = {
      id: taskId,
      title: line.title,
      prompt: '',
      presetId: T3_PRESET,
      root: line.worktreePath ? root : folder,
      repository: watch?.repository ?? this.wasRepository.get(taskId) ?? true,
      isolation: line.worktreePath ? 'worktree' : 'local',
      branch,
      base: watch?.base ?? (line.worktreePath ? null : (standing?.refName ?? line.branch)),
      baseCommit: watch?.baseCommit ?? null,
      folder,
      sessionId: null,
      threadId: taskId,
      tabId: null,
      createdAt: line.createdAt,
      phase: 'ready',
      error: null,
      note: null,
      copied: 0,
      outcome: null,
      pull: watch?.detail ?? (line.pullLink ? pullOfLink(line.pullLink) : null),
      askedBy: null,
      stackedOn: null,
      archivedAt: null,
      ...(watch?.viewed && Object.keys(watch.viewed).length > 0 ? { viewed: watch.viewed } : {}),
      ...(watch?.handed ? { handed: watch.handed } : {}),
    };
    if (watch) {
      if (!watch.handed) delete watch.task?.handed;
      if (watch.task) Object.assign(watch.task, task);
      else watch.task = task;
      return watch.task;
    }
    return task;
  }

  /** A T3 thread's sidebar row facts (`taskOfLine`) plus what this panel learnt: its base and viewed marks. */
  decorate(task: Task): Task {
    const watch = this.watches.get(task.id);
    // A T3 thread is treated as a repository until its checkout says otherwise (its row facts say no repository because
    // Mozel made no task for it). The review asks for its changes, which starts the watch. Once read, the answer is kept
    // after the watch ends, so a non-repository checkout does not flip the task's facts (and redraw every view) each time
    // a watch starts or ends.
    if (!watch) return this.own(task.id) ? { ...task, repository: this.wasRepository.get(task.id) ?? true } : task;
    return { ...task, repository: watch.repository, base: task.base ?? watch.base, baseCommit: task.baseCommit ?? watch.baseCommit, pull: watch.detail ?? task.pull, ...(watch.viewed && Object.keys(watch.viewed).length > 0 ? { viewed: watch.viewed } : {}), ...(watch.handed ? { handed: watch.handed } : {}) };
  }

  /** The thread's shell row changed: if its branch, folder or pull request moved, the review is told. */
  heard(line: T3Line, before: T3Line | null): void {
    const taskId = line.threadId;
    const watch = this.watches.get(taskId);
    if (!watch) return;
    const moved = !before || before.branch !== line.branch || before.worktreePath !== line.worktreePath || JSON.stringify(before.pullLink ?? null) !== JSON.stringify(line.pullLink ?? null);
    if (!moved) return;
    if (before && (before.branch !== line.branch || before.worktreePath !== line.worktreePath)) {
      watch.stop();
      this.watches.delete(taskId);
    } else {
      // A pull request was linked, or T3 refreshed its snapshot: the detail read on a press is stale.
      watch.detail = null;
      watch.dirty = true;
    }
    this.deps.send('task:t3-vcs', { taskId });
    this.deps.changed();
  }

  // ----- T3's status of the checkout ---------------------------------------------------------------

  /**
   * What is known of the thread's checkout. T3's status stream for it is opened on the review's first request and kept
   * while it keeps asking. A `glance` for the thread's row needs the stream once, for the base T3 names, and neither
   * keeps it nor opens it again: T3 watches a checkout, and asks its remote, for as long as someone listens.
   */
  private async watch(taskId: string, glance = false): Promise<Watch | null> {
    const line = this.deps.link.line(taskId);
    const project = line ? this.deps.link.project(line.projectId) : null;
    const cwd = line ? (line.worktreePath ?? project?.root ?? null) : null;
    if (!line || !cwd) return null;
    let watch = this.watches.get(taskId);
    if (watch && watch.cwd !== cwd) {
      watch.stop();
      this.watches.delete(taskId);
      watch = undefined;
    }
    if (!watch) {
      const made: Watch = { cwd, standing: null, stop: () => undefined, alive: false, lastAsked: 0, ready: Promise.resolve(), base: null, baseCommit: null, upstream: null, repository: this.wasRepository.get(taskId) ?? true, task: null, detail: null, ways: [], threads: null, viewed: null, handed: null, dirty: false };
      this.watches.set(taskId, made);
      watch = made;
      made.ready = Promise.all([this.recall(taskId, made), this.follow(taskId, made)]).then(() => undefined);
    } else if (!watch.alive) watch.ready = glance ? this.learnBase(taskId, watch) : this.follow(taskId, watch);
    if (!glance) watch.lastAsked = this.now();
    // Also for one that asks while another's asking is under way: before that, no base is known and nothing is compared.
    await watch.ready;
    if (!glance) watch.lastAsked = this.now();
    else if (watch.lastAsked === 0) this.rest(watch);
    return watch;
  }

  /** What the side store kept of the thread's review. */
  private async recall(taskId: string, watch: Watch): Promise<void> {
    const t3Id = t3ThreadIdOf(taskId);
    const kept = t3Id ? await this.deps.side.get<{ viewed?: Record<string, string>; handed?: number }>(REVIEW_KIND, 'thread', t3Id).catch(() => null) : null;
    if (kept?.data.viewed) watch.viewed = kept.data.viewed;
    if (typeof kept?.data.handed === 'number') watch.handed = kept.data.handed;
  }

  /** Opens T3's status stream for the checkout, waits for its first word where nothing is known of it yet, and learns the base. */
  private async follow(taskId: string, watch: Watch): Promise<void> {
    watch.alive = true;
    let first: () => void = () => undefined;
    let waiting = watch.standing === null;
    const arrived = new Promise<void>((resolve) => {
      first = resolve;
    });
    const stream = this.deps.link.vcsStatus(watch.cwd, (event) => {
      const before = JSON.stringify(watch.standing);
      watch.standing = foldStanding(watch.standing, event);
      first();
      if (JSON.stringify(watch.standing) === before) return;
      watch.dirty = true;
      // (What it says first is learnt from below, once.)
      if (waiting) return;
      // The base may have moved with the status (a branch pushed, a pull request found): learn it again.
      void this.learnBase(taskId, watch).then(() => {
        this.deps.send('task:t3-vcs', { taskId });
        this.deps.changed();
      });
    });
    watch.stop = stream.stop;
    const ended = stream.ended.then((exit) => {
      if (watch.stop === stream.stop) watch.alive = false;
      if (!exit.ok && exit.error && exit.error !== 'Stopped') console.warn('[t3-branch] the status stream ended:', exit.error);
    });
    if (waiting) await Promise.race([arrived, ended, new Promise((resolve) => setTimeout(resolve, FIRST_STANDING_MS))]);
    waiting = false;
    await this.learnBase(taskId, watch);
    this.deps.changed();
  }

  /** Nobody looks at the checkout any more: T3's stream ends. What is known of it stays, but for what the host may change meanwhile. */
  private rest(watch: Watch): void {
    watch.stop();
    watch.alive = false;
    watch.lastAsked = 0;
    watch.detail = null;
    watch.ways = [];
    watch.threads = null;
  }

  /** Finds where the thread's branch left its base, with Mozel's git, once T3 named the base (or a guess where it has not). */
  private async learnBase(taskId: string, watch: Watch): Promise<void> {
    const line = this.deps.link.line(taskId);
    if (!line) return;
    const repo = await hardenedGit(watch.cwd);
    watch.repository = repo !== null;
    this.wasRepository.set(taskId, watch.repository);
    if (!repo) {
      watch.base = null;
      watch.baseCommit = null;
      return;
    }
    const standing = watch.standing ? standingOf(watch.standing.local, watch.standing.remote) : null;
    const upstream = (await repo.git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])).stdout.trim();
    watch.upstream = /^[A-Za-z0-9._/-]+$/.test(upstream) ? upstream : null;
    if (!line.worktreePath) {
      // In the project's own folder: the base is what is not pushed yet (the upstream's tip), else what is uncommitted (HEAD).
      watch.base = standing?.refName ?? line.branch ?? (await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() ?? null;
      watch.baseCommit = (watch.upstream ? await commitOf(watch.cwd, watch.upstream) : null) ?? (await commitOf(watch.cwd, 'HEAD'));
      return;
    }
    const named = standing?.baseRef ?? standing?.pull?.base ?? (line.pullLink ? pullOfLink(line.pullLink)?.base : undefined) ?? null;
    // T3 names the base as the remote has it (`origin/main`). Mozel merges into the local branch of that name if one exists.
    const localName = named?.includes('/') ? named.slice(named.indexOf('/') + 1) : null;
    const guessed = (localName && (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`])).code === 0 ? localName : named) ?? (await this.defaultBranch(repo.git));
    const base = guessed && isPlainRef(guessed) && guessed !== (line.branch ?? standing?.refName) ? guessed : null;
    watch.base = base;
    if (!base) {
      watch.baseCommit = await commitOf(watch.cwd, 'HEAD');
      return;
    }
    watch.baseCommit = (await leftBaseAt(repo.git, base)) ?? (await commitOf(watch.cwd, 'HEAD'));
  }

  /** The repository's default branch when T3 named no base: origin's HEAD, else main, else master. */
  private async defaultBranch(git: (args: string[]) => Promise<{ stdout: string; code: number }>): Promise<string | null> {
    const head = await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const named = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (named) return named;
    for (const candidate of ['main', 'master']) if ((await git(['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])).code === 0) return candidate;
    return null;
  }

  /** Closes the streams of checkouts the review stopped asking about, and forgets those of threads that are gone. */
  private letGo(): void {
    const cutoff = this.now() - WATCH_IDLE_MS;
    for (const [taskId, watch] of this.watches) {
      if (this.deps.link.line(taskId) === null) {
        watch.stop();
        this.watches.delete(taskId);
        this.glances.drop(taskId);
      } else if (watch.alive && watch.lastAsked < cutoff) this.rest(watch);
    }
  }

  private standingOf(watch: Watch | null): T3BranchStanding | null {
    return watch?.standing ? standingOf(watch.standing.local, watch.standing.remote) : null;
  }

  // ----- review requests ------------------------------------------------------------------------

  /**
   * The thread's changes (Mozel's git on the checkout) with the branch's position against its remote (T3's status). A
   * `glance` is answered with what was read last while neither T3 nor the thread's own row has said anything since.
   */
  async changes(taskId: string, fresh: boolean, glance = false): Promise<TaskChanges | null> {
    const stands = this.stands(taskId);
    const held = glance && !fresh && !this.watches.get(taskId)?.dirty ? this.glances.held(taskId, stands) : undefined;
    return held ?? this.glances.keep(taskId, stands, this.read(taskId, fresh, glance));
  }

  private async read(taskId: string, fresh: boolean, glance: boolean): Promise<TaskChanges | null> {
    const watch = await this.watch(taskId, glance);
    if (!watch) return null;
    // (A glance that comes this far is kept for a while: it is not answered with a reading from a second before.)
    const again = fresh || glance || watch.dirty;
    watch.dirty = false;
    const changes = await this.deps.tasks.changes(taskId, again);
    const standing = this.standingOf(watch);
    if (!changes) return changes;
    return { ...changes, remote: { upstream: watch.upstream, ahead: standing?.ahead ?? 0, behind: standing?.behind ?? 0, hasRemote: standing?.hasPrimaryRemote ?? watch.upstream !== null } };
  }

  /** Where the threads that work in this one's checkout stand: itself in a worktree, all of the project's own folder's beside it there. */
  private stands(taskId: string): string | null {
    const line = this.deps.link.line(taskId);
    if (!line) return null;
    return standsOf(line.worktreePath ? [line] : this.deps.link.threads().filter((one) => one.projectId === line.projectId && !one.worktreePath));
  }

  /** The thread's pull request as T3's shell row reports it. With `ask`, T3 is asked now. */
  async pull(taskId: string, ask: boolean): Promise<TaskPullRequest> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    const standing = this.standingOf(watch);
    const available = standing?.provider !== null && standing?.provider !== undefined ? true : (standing?.hasPrimaryRemote ?? false) || Boolean(line?.pullLink);
    if (!line || !watch) return { available, ok: false, message: 'T3 Code does not list this conversation', pr: null };
    const linked = line.pullLink ? pullOfLink(line.pullLink) : null;
    const ref = this.refOf(line);
    if (!ask || !ref) return { available, ok: true, message: '', pr: watch.detail ?? linked };
    try {
      const [detail, checks, activity] = await Promise.all([this.deps.link.pullDetail(ref), this.deps.link.pullChecks(ref).catch(() => ({})), this.deps.link.pullActivity(ref).catch(() => ({}))]);
      const pr = pullOfDetail(detail['pullRequest'] ?? detail, checks, activity) ?? linked;
      watch.detail = pr;
      watch.ways = mergeWaysOf(detail['pullRequest'] ?? detail);
      this.deps.changed();
      return { available, ok: true, message: '', pr };
    } catch (error) {
      return { available, ok: false, message: words(error), pr: watch.detail ?? linked };
    }
  }

  private refOf(line: T3Line): T3PullRef | null {
    return line.pullLink ? pullRefOfLink(line.pullLink, line.projectId) : null;
  }

  /** A commit through T3 (the user's message and chosen files). A partial commit of hunks uses Mozel's git. */
  async commit(taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>): Promise<{ ok: boolean; message: string }> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    if (!watch || !line) return { ok: false, message: 'T3 Code does not list this conversation' };
    const looked = files || partial ? [...(files ?? []), ...(partial ?? []).map((part) => part.path)] : undefined;
    if (!(await this.deps.secretsAllowed(taskId, 'commit', looked))) return { ok: false, message: 'Not committed: take the key out first, or keep it in a file the project ignores' };
    if (partial && partial.length > 0) {
      const result = await this.deps.tasks.commit(taskId, message, files, partial);
      watch.dirty = true;
      return result;
    }
    // Of the files chosen, those still open (the review lists what earlier commits did too, and git stops at a file they
    // removed). None is said here: T3 takes no list for everything.
    const open = files ? new Set(await uncommittedFiles(watch.cwd)) : null;
    const chosen = files && open ? files.filter((file) => open.has(file)) : null;
    if (chosen?.length === 0) return { ok: false, message: 'Nothing of those files to commit' };
    const why = await whyNoCommit(watch.cwd, chosen !== null);
    if (why) return { ok: false, message: why };
    const subject = message.trim() === '' ? commitSubject(line.title) : message.slice(0, 10_000);
    try {
      const result = await this.deps.link.stackedAction({ cwd: watch.cwd, action: 'commit', commitMessage: subject, ...(chosen ? { filePaths: chosen } : {}), threadId: taskId });
      watch.dirty = true;
      return { ok: true, message: stackedWords(result).message };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  /** Pushes the branch through T3, which sets its upstream. */
  async push(taskId: string): Promise<{ ok: boolean; message: string; url: string | null }> {
    const watch = await this.watch(taskId);
    if (!watch) return { ok: false, message: 'T3 Code does not list this conversation', url: null };
    if (!(await this.deps.secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', url: null };
    try {
      const result = await this.deps.link.stackedAction({ cwd: watch.cwd, action: 'push', threadId: taskId });
      watch.dirty = true;
      return { ok: true, message: stackedWords(result).message, url: null };
    } catch (error) {
      return { ok: false, message: words(error), url: null };
    }
  }

  /**
   * Opens a pull request through T3 (`create_pr`: T3 pushes what is unpushed, opens it on the host and links it to the
   * thread), then applies the user's title and body if given (T3 writes its own otherwise) and marks it draft if asked.
   */
  async createPull(taskId: string, title: string, body: string, draft: boolean): Promise<TaskPullRequest> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    if (!watch || !line) return { available: false, ok: false, message: 'T3 Code does not list this conversation', pr: null };
    if (!(await this.deps.secretsAllowed(taskId, 'push'))) return { available: true, ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', pr: null };
    try {
      const result = stackedWords(await this.deps.link.stackedAction({ cwd: watch.cwd, action: 'create_pr', threadId: taskId }));
      watch.dirty = true;
      // T3 links the pull request to the thread itself, and its shell row reports it a moment later.
      const ref = await this.linkedSoon(taskId, result.prNumber);
      const notes: string[] = [result.message];
      if (ref) {
        const given = { ...(title.trim() ? { title: title.trim() } : {}), ...(body.trim() ? { body: body.trim() } : {}) };
        if (Object.keys(given).length > 0) await this.deps.link.pullUpdate({ ...ref, ...given }).catch((error: unknown) => notes.push(`its words could not be changed: ${words(error)}`));
        if (draft) await this.deps.link.pullAction({ ...ref, action: 'draft' }).catch((error: unknown) => notes.push(`it could not be made a draft: ${words(error)}`));
      } else if (result.prNumber !== null) notes.push('T3 Code has not linked it to the thread yet');
      const read = await this.pull(taskId, ref !== null);
      return { ...read, message: notes.join('; ') };
    } catch (error) {
      return { available: true, ok: false, message: words(error), pr: watch.detail };
    }
  }

  /** Waits briefly for the shell row's pull request link after T3 opened one. */
  private async linkedSoon(taskId: string, number: number | null): Promise<T3PullRef | null> {
    for (let tries = 0; tries < 25; tries += 1) {
      const line = this.deps.link.line(taskId);
      const ref = line ? this.refOf(line) : null;
      if (ref && (number === null || ref.number === number)) return ref;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return null;
  }

  /** Marks the pull request ready for review on the host, through T3. */
  async ready(taskId: string): Promise<TaskPullRequest> {
    return this.pullDo(taskId, (ref) => this.deps.link.pullAction({ ...ref, action: 'ready' }));
  }

  /** Submits a review on the host through T3: approve, request changes, or comment. */
  async review(taskId: string, verdict: 'approve' | 'request-changes' | 'comment', body: string): Promise<TaskPullRequest> {
    return this.pullDo(taskId, (ref) => this.deps.link.pullReview({ ...ref, verdict, body, comments: [] }));
  }

  /** Merges on the host through T3, with a method the host allows, after asking (as for a task's own pull request). */
  async land(taskId: string, at: { x: number; y: number }): Promise<TaskPullRequest> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    const ref = line ? this.refOf(line) : null;
    if (!watch || !line || !ref) return { available: true, ok: false, message: 'This conversation has no pull request yet', pr: null };
    if (watch.ways.length === 0) await this.pull(taskId, true);
    const pr = watch.detail ?? (line.pullLink ? pullOfLink(line.pullLink) : null);
    const way = await this.deps.mergeWay(pr?.title ?? line.title, pr?.base ?? watch.base, watch.ways.length > 0 ? watch.ways : ['merge'], at);
    if (!way) return this.pull(taskId, false);
    const done = await this.pullDo(taskId, (where) => this.deps.link.pullAction({ ...where, action: 'merge', mergeMethod: way }));
    if (done.ok && line.worktreePath) this.deps.toast('Merged on the host. Its worktree stays until you remove it from the review.');
    return done;
  }

  private async pullDo(taskId: string, run: (ref: T3PullRef) => Promise<unknown>): Promise<TaskPullRequest> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    const ref = line ? this.refOf(line) : null;
    if (!watch || !line || !ref) return { available: true, ok: false, message: 'This conversation has no pull request yet', pr: watch?.detail ?? null };
    try {
      await run(ref);
    } catch (error) {
      return { available: true, ok: false, message: words(error), pr: watch.detail };
    }
    return this.pull(taskId, true);
  }

  /** Hands the failing checks or the review's comments to the thread's agent through T3. */
  async hand(taskId: string, what: 'checks' | 'review'): Promise<void> {
    const read = await this.pull(taskId, true);
    const pr = read.pr;
    if (!pr) throw new Error('This conversation has no pull request yet');
    await this.deps.tell(taskId, what === 'checks' ? checksAsk(pr) : reviewAsk(pr, []));
  }

  /** The pull request's line review threads, read from the host through T3 on a press. */
  async threads(taskId: string): Promise<{ threads: ReviewThread[]; message: string }> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    const ref = line ? this.refOf(line) : null;
    if (!watch || !line || !ref) return { threads: [], message: 'This conversation has no pull request yet' };
    try {
      const activity = await this.deps.link.pullActivity(ref);
      const read = threadsOfActivity(activity, 1);
      watch.threads = read;
      return { threads: read.threads, message: '' };
    } catch (error) {
      return { threads: [], message: words(error) };
    }
  }

  /** Replies in a review thread (named by its first comment's id) on the host through T3. */
  async reply(taskId: string, commentId: number, body: string): Promise<{ ok: boolean; message: string }> {
    const watch = this.watches.get(taskId);
    const line = this.deps.link.line(taskId);
    const ref = line ? this.refOf(line) : null;
    const where = watch?.threads?.commentIds.get(commentId);
    if (!ref || !where) return { ok: false, message: 'Read the threads again first' };
    try {
      await this.deps.link.pullReply({ ...ref, threadId: where.threadId, body });
      return { ok: true, message: '' };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  async resolve(taskId: string, threadId: string, resolved: boolean): Promise<{ ok: boolean; message: string }> {
    const line = this.deps.link.line(taskId);
    const ref = line ? this.refOf(line) : null;
    if (!ref) return { ok: false, message: 'This conversation has no pull request yet' };
    try {
      await this.deps.link.pullResolve({ ...ref, threadId, resolved });
      return { ok: true, message: '' };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  /** Records a file as viewed in the side store, so the review dims it until it changes. */
  async viewed(taskId: string, file: string, hash: string | null): Promise<void> {
    const watch = await this.watch(taskId);
    if (!watch) return;
    const next = { ...(watch.viewed ?? {}) };
    if (hash === null) delete next[file];
    else next[file] = hash;
    watch.viewed = next;
    await this.keep(taskId, watch);
  }

  /** The thread's work was put into the project's folder to try (`task:hand-to-folder`), or is out of it again (null). */
  async handed(taskId: string, at: number | null): Promise<void> {
    const watch = await this.watch(taskId);
    if (!watch) return;
    watch.handed = at;
    await this.keep(taskId, watch);
  }

  /** What the review keeps of a thread, in the side store: it lasts beyond the watch and a restart. */
  private async keep(taskId: string, watch: Watch): Promise<void> {
    const t3Id = t3ThreadIdOf(taskId);
    if (!t3Id) return;
    await this.deps.side.set(REVIEW_KIND, 'thread', t3Id, { viewed: watch.viewed ?? {}, ...(watch.handed ? { handed: watch.handed } : {}) }, this.deps.link.line(taskId)?.projectId ?? null);
    this.deps.changed();
  }

  /**
   * Removes the thread's worktree through T3 (`vcs.removeWorktree`) on the user's press, after asking with what would be
   * lost: uncommitted changes, unpushed commits, an unmerged pull request. T3 made the worktree, so T3 removes it.
   */
  async removeWorktree(taskId: string): Promise<{ ok: boolean; message: string }> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    if (!watch || !line) return { ok: false, message: 'T3 Code does not list this conversation' };
    if (!line.worktreePath) return { ok: false, message: 'This conversation works in the project’s own folder: there is no worktree to remove' };
    const project = this.deps.link.project(line.projectId);
    if (!project) return { ok: false, message: 'T3 Code does not list the project' };
    const standing = this.standingOf(watch);
    const pr = watch.detail ?? (line.pullLink ? pullOfLink(line.pullLink) : null);
    const changes = await this.deps.tasks.changes(taskId, true).catch(() => null);
    const risks: string[] = [];
    if (standing?.hasWorkingTreeChanges || (changes?.dirty ?? 0) > 0) risks.push(`${changes?.dirty ?? standing?.changed.length ?? 0} ${(changes?.dirty ?? 0) === 1 ? 'file' : 'files'} not committed`);
    if (standing?.hasUpstream && standing.ahead > 0) risks.push(`${standing.ahead} ${standing.ahead === 1 ? 'commit' : 'commits'} not pushed`);
    else if (standing && !standing.hasUpstream && (changes?.ahead ?? 0) > 0 && pr?.state !== 'merged') risks.push(`${changes?.ahead} ${changes?.ahead === 1 ? 'commit' : 'commits'} on a branch never pushed`);
    if (pr && pr.state === 'open') risks.push(`pull request #${pr.number} is open`);
    const detail = risks.length > 0 ? `${line.branch ?? 'Its branch'} keeps its commits; the folder goes. Not kept anywhere else: ${risks.join(', ')}.` : `${line.branch ?? 'Its branch'} keeps its commits; the folder goes${pr?.state === 'merged' ? ` (pull request #${pr.number} is merged)` : ''}.`;
    const yes = await this.deps.confirmed(destroyQuestion({ icon: 'folder', title: `Remove the worktree of “${line.title}”?`, detail, deed: 'Remove Worktree' }), { at: 'window' });
    if (!yes) return { ok: false, message: '' };
    try {
      await this.deps.link.removeWorktree(project.root, line.worktreePath);
      watch.dirty = true;
      this.deps.toast(`The worktree of “${line.title}” was removed by T3 Code`);
      return { ok: true, message: `Removed ${line.worktreePath}` };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  // ----- the router's intercept -------------------------------------------------------------------

  /**
   * Answers the review's calls for a T3 thread (`setIntercept` in main/ipc.ts). Calls T3 has a command for go to T3.
   * Others fall through to the task store, which reads the checkout with the thread as its task.
   */
  intercept(channel: string, request: unknown): { value: unknown } | null {
    const taskId = this.own(obj(request)['taskId']);
    if (!taskId) return null;
    const r = obj(request) as Json & { taskId: string };
    const value = (promise: Promise<unknown>): { value: unknown } => ({ value: promise });
    const text = (field: string): string => {
      const found = r[field];
      return typeof found === 'string' ? found : '';
    };
    switch (channel) {
      case 'task:changes':
        return value(this.changes(taskId, r['fresh'] === true, r['glance'] === true));
      case 'task:commit':
        return value(this.commit(taskId, text('message'), Array.isArray(r['files']) ? (r['files'] as string[]) : undefined, Array.isArray(r['partial']) ? (r['partial'] as Array<{ path: string; leave: string[] }>) : undefined));
      case 'task:push':
        return value(this.push(taskId));
      case 'task:pr':
        return value(this.pull(taskId, r['ask'] === true));
      case 'task:pr-create':
        return value(this.createPull(taskId, text('title'), text('body'), r['draft'] === true));
      case 'task:pr-ready':
        return value(this.ready(taskId));
      case 'task:pr-land':
        return value(this.land(taskId, { x: Number(r['x'] ?? 0), y: Number(r['y'] ?? 0) }));
      case 'task:pr-review':
        return value(this.review(taskId, r['verdict'] === 'approve' ? 'approve' : r['verdict'] === 'request-changes' ? 'request-changes' : 'comment', text('body')));
      case 'task:pr-hand':
        return value(this.hand(taskId, r['what'] === 'checks' ? 'checks' : 'review'));
      case 'task:pull-threads':
        return value(this.threads(taskId));
      case 'task:pull-reply':
        return value(this.reply(taskId, Number(r['commentId']), text('body')));
      case 'task:pull-resolve':
        return value(this.resolve(taskId, text('threadId'), r['resolved'] === true));
      case 'task:viewed':
        return value(this.viewed(taskId, text('path'), typeof r['hash'] === 'string' ? r['hash'] : null));
      case 'task:worktree-remove':
        return value(this.removeWorktree(taskId));
      case 'task:archive':
        return value(Promise.resolve({ ok: false, message: 'This conversation is held by T3 Code: archive it from its row; its worktree is removed from the review' }));
      case 'task:words':
        return value(Promise.resolve({ ok: false, message: 'T3 Code writes a commit message itself when none is given; Mozel does not ask a model for one here' }));
      case 'task:restack':
      case 'task:keep-from-race':
      case 'task:promote':
        return value(Promise.reject(new Error('This conversation is held by T3 Code: do this in T3 Code')));
      default:
        return null;
    }
  }
}
