// The branch panel of a conversation held by T3 Code (docs/decisions/0015-engine-to-t3.md B2, B3):
// the review Mozel has for its own tasks (renderer/components/tasks.ts, TaskReview) works for a T3 thread too, with the
// thread's checkout as its task. What is read of the checkout (the diff of each file, its commits, a search, a file taken
// back, a merge into the base in the project's own folder, a commit of some hunks) stays Mozel's own git on the checkout,
// as the decision keeps it; everything T3 has a command for goes through T3, so that T3's thread shows it and T3's other
// clients see it at once: a commit (`git.runStackedAction commit`, with the user's message and the files chosen), a push,
// a pull request (`create_pr`), its state and checks (`pullRequests.detail`, `checks`), its review threads and replies
// (`activity`, `replyToThread`, `setThreadResolution`), a review (`submitReview`), ready and merge (`runAction`), and the
// worktree removed after (`vcs.removeWorktree`), each on the user's press. Where the branch stands (ahead, behind, its
// upstream, the pull request T3 found) comes from T3's own git status stream (`subscribeVcsStatus`) while the review
// looks at the thread: a commit made in T3's client reaches the review without a press, and so does the shell row's pull
// request link when T3 learns of a change on the host.
//
// Nothing here writes to a repository or a remote by itself: Mozel's own git writes only a merge, a take-back or a
// commit of some hunks the user pressed for; T3's writes are T3's commands on a press, after the key scan every commit
// and push gets (`secretsAllowed`).

import type { About, Question } from '../../shared/ask.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import type { TaskPullRequest } from '../../shared/ipc.ts';
import type { ReviewThread } from '../../shared/review-threads.ts';
import { checksAsk, commitSubject, isPlainRef, reviewAsk, type MergeWay, type PullRequest, type Task, type TaskChanges } from '../../shared/tasks.ts';
import type { T3Line } from '../../shared/t3-shell.ts';
import { foldStanding, mergeWaysOf, pullOfDetail, pullOfLink, pullRefOfLink, stackedWords, standingOf, threadsOfActivity, type T3BranchStanding, type T3PullRef } from '../../shared/t3-pull.ts';
import { T3_PRESET, t3ThreadIdOf } from '../../shared/t3-wire.ts';
import { commitOf, hardenedGit } from '../git.ts';
import type { T3Link } from './link.ts';
import type { T3Side } from './side.ts';

export interface T3BranchDeps {
  link: T3Link;
  /** Viewed marks of the review, by thread (0015 B2: the side store's `review` kind). */
  side: T3Side;
  /** Mozel's own git on the thread's checkout, through the task store with the thread as its task (`outside`). */
  tasks: { changes: (taskId: string, fresh?: boolean) => Promise<TaskChanges | null>; commit: (taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>) => Promise<{ ok: boolean; message: string }> };
  /** The review is told to read again: T3's status moved, or the shell row's pull request. */
  send: (channel: 'task:t3-vcs', payload: { taskId: string }) => void;
  /** The sidebar's task rows are drawn again (a viewed mark, a base learnt). */
  changed: () => void;
  /** Before a commit or a push: what looks like a key is named and the user says (main/app.ts). */
  secretsAllowed: (taskId: string, what: 'commit' | 'push', files?: readonly string[]) => Promise<boolean>;
  confirmed: (question: Question, about: About) => Promise<boolean>;
  /** Which way a pull request is merged on the host: the question, then the menu of other ways; null to leave it. */
  mergeWay: (title: string, base: string | null, ways: MergeWay[], at: { x: number; y: number }) => Promise<MergeWay | null>;
  /** A message to the thread's agent (the failing checks, the review), through T3. */
  tell: (threadId: string, text: string) => Promise<void>;
  toast: (message: string) => void;
  now?: () => number;
}

/** How long T3's status stream of a checkout is kept after the review last asked about it. */
const WATCH_IDLE_MS = 3 * 60_000;
/** How long the first snapshot of T3's status is waited for before the checkout is read without it. */
const FIRST_STANDING_MS = 6_000;
/** The side store's kind for the review's viewed marks. */
const REVIEW_KIND = 'review';

interface Watch {
  cwd: string;
  standing: { local: unknown; remote: unknown } | null;
  stop: () => void;
  alive: boolean;
  lastAsked: number;
  /** The branch the thread's branch is compared against, and the commit where the two parted (local git). */
  base: string | null;
  baseCommit: string | null;
  upstream: string | null;
  repository: boolean;
  /** The virtual task, kept so that what the task store writes on it holds between calls. */
  task: Task | null;
  /** What was last read of the pull request from T3 (a press), and the ways the host allows. */
  detail: PullRequest | null;
  ways: MergeWay[];
  threads: { threads: ReviewThread[]; commentIds: Map<number, { threadId: string; commentId: string }> } | null;
  viewed: Record<string, string> | null;
  /** Something moved since the task store last read the checkout. */
  dirty: boolean;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export class T3Branch {
  private readonly deps: T3BranchDeps;
  private readonly watches = new Map<string, Watch>();
  /** Whether a thread's checkout was a repository when it was last read, kept after its watch ends (`decorate`). */
  private readonly wasRepository = new Map<string, boolean>();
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

  /** Whether an id names a thread of T3's that this panel answers for. */
  private own(taskId: unknown): string | null {
    return typeof taskId === 'string' && t3ThreadIdOf(taskId) !== null && this.deps.link.line(taskId) !== null ? taskId : null;
  }

  /**
   * The thread as the task store's task (`TaskManagerDeps.outside`): its checkout, its branch, the base learnt from T3's
   * status and where the two parted, so that every read of Mozel's own git works on it unchanged. Undefined for an id
   * that is not a T3 thread's, or one T3 does not list.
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
    };
    if (watch) {
      if (watch.task) Object.assign(watch.task, task);
      else watch.task = task;
      return watch.task;
    }
    return task;
  }

  /** The sidebar's row facts of a T3 thread (shared/t3-shell.ts `taskOfLine`), with what this panel learnt: its base, its viewed marks. */
  decorate(task: Task): Task {
    const watch = this.watches.get(task.id);
    // A thread of T3's works in a repository until its checkout says otherwise (the row's facts say no repository, since
    // Mozel made no task for it): the review asks about its changes, which is what begins the watch.
    // Once read, the answer stands after the watch ends, so a checkout that is not a repository does not flip the task's
    // facts (and redraw every view) each time a watch begins or ends.
    if (!watch) return this.own(task.id) ? { ...task, repository: this.wasRepository.get(task.id) ?? true } : task;
    return { ...task, repository: watch.repository, base: task.base ?? watch.base, baseCommit: task.baseCommit ?? watch.baseCommit, pull: watch.detail ?? task.pull, ...(watch.viewed && Object.keys(watch.viewed).length > 0 ? { viewed: watch.viewed } : {}) };
  }

  /** The shell row of a thread changed: its branch, its folder or its pull request moved, so the review is told. */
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
      // A pull request linked, or T3's snapshot of it refreshed: what was read on a press is stale beside it.
      watch.detail = null;
      watch.dirty = true;
    }
    this.deps.send('task:t3-vcs', { taskId });
    this.deps.changed();
  }

  // ----- T3's status of the checkout ---------------------------------------------------------------

  /** T3's status stream of the thread's checkout, begun when the review first asks and kept while it keeps asking. */
  private async watch(taskId: string): Promise<Watch | null> {
    const line = this.deps.link.line(taskId);
    const project = line ? this.deps.link.project(line.projectId) : null;
    const cwd = line ? (line.worktreePath ?? project?.root ?? null) : null;
    if (!line || !cwd) return null;
    let watch = this.watches.get(taskId);
    if (watch && (watch.cwd !== cwd || !watch.alive)) {
      watch.stop();
      this.watches.delete(taskId);
      watch = undefined;
    }
    if (!watch) {
      const made: Watch = { cwd, standing: null, stop: () => undefined, alive: true, lastAsked: this.now(), base: null, baseCommit: null, upstream: null, repository: this.wasRepository.get(taskId) ?? true, task: null, detail: null, ways: [], threads: null, viewed: null, dirty: false };
      this.watches.set(taskId, made);
      watch = made;
      const t3Id = t3ThreadIdOf(taskId);
      if (t3Id) {
        const kept = await this.deps.side.get<{ viewed?: Record<string, string> }>(REVIEW_KIND, 'thread', t3Id).catch(() => null);
        if (kept?.data.viewed && this.watches.get(taskId) === made) made.viewed = kept.data.viewed;
      }
      let first: () => void = () => undefined;
      const arrived = new Promise<void>((resolve) => {
        first = resolve;
      });
      const stream = this.deps.link.vcsStatus(cwd, (event) => {
        const before = JSON.stringify(made.standing);
        made.standing = foldStanding(made.standing, event);
        first();
        if (JSON.stringify(made.standing) === before) return;
        made.dirty = true;
        // The base may have moved with the status (a branch pushed, a pull request found): learnt again on the next read.
        void this.learnBase(taskId, made).then(() => {
          this.deps.send('task:t3-vcs', { taskId });
          this.deps.changed();
        });
      });
      made.stop = stream.stop;
      void stream.ended.then((exit) => {
        made.alive = false;
        if (!exit.ok && exit.error && exit.error !== 'Stopped') console.warn('[t3-branch] the status stream ended:', exit.error);
      });
      await Promise.race([arrived, new Promise((resolve) => setTimeout(resolve, FIRST_STANDING_MS))]);
      await this.learnBase(taskId, made);
    }
    watch.lastAsked = this.now();
    return watch;
  }

  /** Where the thread's branch parted from its base, read with Mozel's own git once T3 has named the base (or a guess where it has not). */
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
      // In the project's own folder: what is not pushed yet (its upstream's tip), else what is not committed (HEAD).
      watch.base = standing?.refName ?? line.branch ?? (await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() ?? null;
      watch.baseCommit = (watch.upstream ? await commitOf(watch.cwd, watch.upstream) : null) ?? (await commitOf(watch.cwd, 'HEAD'));
      return;
    }
    const named = standing?.baseRef ?? standing?.pull?.base ?? (line.pullLink ? pullOfLink(line.pullLink)?.base : undefined) ?? null;
    // T3 names the base as the remote has it (`origin/main`); Mozel merges into the local branch of that name where there is one.
    const localName = named?.includes('/') ? named.slice(named.indexOf('/') + 1) : null;
    const guessed = (localName && (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`])).code === 0 ? localName : named) ?? (await this.defaultBranch(repo.git));
    const base = guessed && isPlainRef(guessed) && guessed !== (line.branch ?? standing?.refName) ? guessed : null;
    watch.base = base;
    if (!base) {
      watch.baseCommit = await commitOf(watch.cwd, 'HEAD');
      return;
    }
    const merge = await repo.git(['merge-base', 'HEAD', base]);
    const sha = merge.stdout.trim();
    watch.baseCommit = merge.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : await commitOf(watch.cwd, 'HEAD');
  }

  /** The repository's default branch where T3 named no base: origin's HEAD, else main, else master. */
  private async defaultBranch(git: (args: string[]) => Promise<{ stdout: string; code: number }>): Promise<string | null> {
    const head = await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const named = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (named) return named;
    for (const candidate of ['main', 'master']) if ((await git(['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])).code === 0) return candidate;
    return null;
  }

  /** Streams of checkouts the review stopped asking about are let go. */
  private letGo(): void {
    const cutoff = this.now() - WATCH_IDLE_MS;
    for (const [taskId, watch] of this.watches) {
      if (watch.lastAsked >= cutoff) continue;
      watch.stop();
      this.watches.delete(taskId);
    }
  }

  private standingOf(watch: Watch | null): T3BranchStanding | null {
    return watch?.standing ? standingOf(watch.standing.local, watch.standing.remote) : null;
  }

  // ----- what the review asks --------------------------------------------------------------------

  /** What the thread changed (Mozel's git on the checkout) with where its branch stands against its remote (T3's status). */
  async changes(taskId: string, fresh: boolean): Promise<TaskChanges | null> {
    const watch = await this.watch(taskId);
    if (!watch) return null;
    const again = fresh || watch.dirty;
    watch.dirty = false;
    const changes = await this.deps.tasks.changes(taskId, again);
    const standing = this.standingOf(watch);
    if (!changes) return changes;
    return { ...changes, remote: { upstream: watch.upstream, ahead: standing?.ahead ?? 0, behind: standing?.behind ?? 0, hasRemote: standing?.hasPrimaryRemote ?? watch.upstream !== null } };
  }

  /** The thread's pull request as T3 knows it (its shell row, kept fresh by T3's own watch); on a press T3 is asked for it now. */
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

  /** A commit through T3 (the user's message, the files chosen); one of some hunks stays Mozel's git (decision 0015). */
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
    const subject = message.trim() === '' ? commitSubject(line.title) : message.slice(0, 10_000);
    try {
      const result = await this.deps.link.stackedAction({ cwd: watch.cwd, action: 'commit', commitMessage: subject, ...(files && files.length > 0 ? { filePaths: files } : {}), threadId: taskId });
      watch.dirty = true;
      return { ok: true, message: stackedWords(result).message };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  /** The branch pushed through T3 (its upstream set as T3 sets it). */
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
   * A pull request opened through T3 (`create_pr`: T3 pushes what is not pushed and opens it on the host, linked to the
   * thread), then given the user's title and words where they wrote them (T3 writes its own when none are given), and
   * marked a draft when asked.
   */
  async createPull(taskId: string, title: string, body: string, draft: boolean): Promise<TaskPullRequest> {
    const watch = await this.watch(taskId);
    const line = this.deps.link.line(taskId);
    if (!watch || !line) return { available: false, ok: false, message: 'T3 Code does not list this conversation', pr: null };
    if (!(await this.deps.secretsAllowed(taskId, 'push'))) return { available: true, ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', pr: null };
    try {
      const result = stackedWords(await this.deps.link.stackedAction({ cwd: watch.cwd, action: 'create_pr', threadId: taskId }));
      watch.dirty = true;
      // T3 links the pull request to the thread itself; its shell row says so a moment later.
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

  /** The shell row's pull request link, waited for a moment after T3 opened one. */
  private async linkedSoon(taskId: string, number: number | null): Promise<T3PullRef | null> {
    for (let tries = 0; tries < 25; tries += 1) {
      const line = this.deps.link.line(taskId);
      const ref = line ? this.refOf(line) : null;
      if (ref && (number === null || ref.number === number)) return ref;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return null;
  }

  /** Ready for review, on the host through T3. */
  async ready(taskId: string): Promise<TaskPullRequest> {
    return this.pullDo(taskId, (ref) => this.deps.link.pullAction({ ...ref, action: 'ready' }));
  }

  /** A review submitted on the host through T3: approve, request changes, or a comment. */
  async review(taskId: string, verdict: 'approve' | 'request-changes' | 'comment', body: string): Promise<TaskPullRequest> {
    return this.pullDo(taskId, (ref) => this.deps.link.pullReview({ ...ref, verdict, body, comments: [] }));
  }

  /** Merged on the host through T3, in a way the host allows, asked first (as a task's own pull request is). */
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

  /** The failing checks, or what the review said, handed to the thread's agent through T3. */
  async hand(taskId: string, what: 'checks' | 'review'): Promise<void> {
    const read = await this.pull(taskId, true);
    const pr = read.pr;
    if (!pr) throw new Error('This conversation has no pull request yet');
    await this.deps.tell(taskId, what === 'checks' ? checksAsk(pr) : reviewAsk(pr, []));
  }

  /** The pull request's review threads on lines, read from the host through T3 on a press. */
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

  /** A reply in a thread (named by its first comment's number, as the review names it), on the host through T3. */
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

  /** A file looked at, kept beside the thread (the side store), so that the review dims it until it changes again. */
  async viewed(taskId: string, file: string, hash: string | null): Promise<void> {
    const watch = await this.watch(taskId);
    const t3Id = t3ThreadIdOf(taskId);
    if (!watch || !t3Id) return;
    const next = { ...(watch.viewed ?? {}) };
    if (hash === null) delete next[file];
    else next[file] = hash;
    watch.viewed = next;
    const line = this.deps.link.line(taskId);
    await this.deps.side.set(REVIEW_KIND, 'thread', t3Id, { viewed: next }, line?.projectId ?? null);
    this.deps.changed();
  }

  /**
   * The thread's worktree removed by T3 (`vcs.removeWorktree`), on the user's press, asked first with what would go with
   * it: changes not committed, commits not pushed, a pull request not merged. T3 made the worktree; T3 removes it.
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
   * Answers the review's calls for a T3 thread (main/ipc.ts `setIntercept`): what T3 has a command for goes to T3; a
   * call not named here falls through to the task store, which reads the checkout with the thread as its task.
   */
  intercept(channel: string, request: unknown): { value: unknown } | null {
    const taskId = this.own(rec(request)['taskId']);
    if (!taskId) return null;
    const r = rec(request) as Rec & { taskId: string };
    const value = (promise: Promise<unknown>): { value: unknown } => ({ value: promise });
    const text = (field: string): string => {
      const found = r[field];
      return typeof found === 'string' ? found : '';
    };
    switch (channel) {
      case 'task:changes':
        return value(this.changes(taskId, r['fresh'] === true));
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
        return value(Promise.resolve({ ok: false, message: 'This conversation is held by T3 Code: settle or archive it from its row; its worktree is removed from the review' }));
      case 'task:words':
        return value(Promise.resolve({ ok: false, message: 'T3 Code writes a commit message itself when none is given; Mozel does not ask a model for one here' }));
      case 'task:restack':
      case 'task:keep-from-race':
      case 'task:promote':
      case 'task:pr-hand-off':
        return value(Promise.reject(new Error('This conversation is held by T3 Code: do this in T3 Code')));
      default:
        return null;
    }
  }
}
