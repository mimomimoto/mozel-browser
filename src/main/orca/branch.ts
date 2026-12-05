// The branch panel of a chat held by Orca: the review Mozel has for its own tasks
// (renderer/components/tasks.ts, TaskReview) for an Orca chat, with the chat's checkout as its task, as T3 Code's threads
// have it (main/t3/branch.ts). What is read of the checkout (the changes, their diffs, the commits, a file or a hunk taken
// back, a commit of some hunks, a merge into the base in the project's own folder) is Mozel's own git on the checkout;
// a commit and a push are Orca's own commands for a paired device (Orca 1.4.284's `git.bulkStage`, `git.commit`,
// `git.push`, each with `worktree: "path:<folder>"`, read from its bundled `git-params` and `git` chunks), on the user's
// press, after the key scan every commit and push has. What Orca keeps for itself in its own window (its pull requests,
// its worktrees, a message written by a model) is said so in Orca's name: never T3 Code's, never Mozel's own agents'.
//
// Nothing here writes to a repository or a remote by itself.

import path from 'node:path';
import type { TaskPullRequest } from '../../shared/ipc.ts';
import { ORCA_PRESET, orcaSessionIdOf } from '../../shared/orca-wire.ts';
import { commitSubject, isPlainRef, type Task, type TaskChanges } from '../../shared/tasks.ts';
import type { HostLine, HostProject } from '../../shared/agent-hosts.ts';
import { commitOf, hardenedGit } from '../git.ts';

/** What the panel needs of Orca's link: its chats, its projects, and a call of a method a paired device may call. */
export interface OrcaBranchLink {
  line: (threadId: string) => HostLine | null;
  projectList: () => HostProject[];
  call: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
}

export interface OrcaBranchDeps {
  link: OrcaBranchLink;
  /** Mozel's own git on the chat's checkout, through the task store with the chat as its task (`outside`). */
  tasks: {
    changes: (taskId: string, fresh?: boolean) => Promise<TaskChanges | null>;
    commit: (taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>) => Promise<{ ok: boolean; message: string }>;
  };
  /** Before a commit or a push: what looks like a key is named and the user says (main/app.ts). */
  secretsAllowed: (taskId: string, what: 'commit' | 'push', files?: readonly string[]) => Promise<boolean>;
  /** The sidebar's rows are drawn again (a base learnt). */
  changed: () => void;
}

/** Said wherever the review offers what Orca keeps in its own window. */
export const ORCA_PULLS = 'Pull requests of an Orca chat are opened and merged in Orca';
const ORCA_HELD = 'This chat is held by Orca: do this in Orca';

interface Known {
  repository: boolean;
  base: string | null;
  baseCommit: string | null;
  upstream: string | null;
  hasRemote: boolean;
  viewed: Record<string, string>;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export class OrcaBranch {
  private readonly deps: OrcaBranchDeps;
  private readonly known = new Map<string, Known>();

  constructor(deps: OrcaBranchDeps) {
    this.deps = deps;
  }

  /** Whether an id names a chat of Orca's that Orca lists (a bot's chat in a home of its own has no checkout of a project). */
  private own(taskId: unknown): string | null {
    return typeof taskId === 'string' && orcaSessionIdOf(taskId) !== null && this.deps.link.line(taskId) !== null && this.where(taskId) !== null ? taskId : null;
  }

  private where(taskId: string): { root: string; folder: string; line: HostLine } | null {
    const line = this.deps.link.line(taskId);
    if (!line) return null;
    const root = this.deps.link.projectList().find((project) => project.id === line.projectId)?.root ?? line.worktreePath;
    if (!root || !path.isAbsolute(root)) return null;
    return { root, folder: line.worktreePath ?? root, line };
  }

  /**
   * The chat as the task store's task (`TaskManagerDeps.outside`): its checkout (Orca's main worktree is the project's
   * own folder; a worktree Orca made is its own), its branch, and the base learnt with Mozel's git. Undefined for an id
   * that is not an Orca chat's, or one Orca does not list.
   */
  task(taskId: string): Task | undefined {
    if (!this.own(taskId)) return undefined;
    const { root, folder, line } = this.where(taskId)!;
    const known = this.known.get(taskId);
    const own = line.worktreePath !== null;
    return {
      id: taskId,
      title: line.title,
      prompt: '',
      presetId: ORCA_PRESET,
      root: own ? root : folder,
      repository: known?.repository ?? true,
      isolation: own ? 'worktree' : 'local',
      branch: line.branch,
      base: known?.base ?? null,
      baseCommit: known?.baseCommit ?? null,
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
      pull: null,
      askedBy: null,
      stackedOn: null,
      archivedAt: null,
      ...(known && Object.keys(known.viewed).length > 0 ? { viewed: known.viewed } : {}),
    };
  }

  /** The sidebar's row facts of an Orca chat (`taskOfLine`), with what this panel learnt: its base, its viewed marks. */
  decorate(task: Task): Task {
    const known = this.known.get(task.id);
    // A chat of Orca's works in a repository (Orca's projects are git repositories) until its checkout says otherwise:
    // the review asks about its changes, which is what reads it.
    if (!known) return this.own(task.id) ? { ...task, repository: true } : task;
    return { ...task, repository: known.repository, base: task.base ?? known.base, baseCommit: task.baseCommit ?? known.baseCommit, ...(Object.keys(known.viewed).length > 0 ? { viewed: known.viewed } : {}) };
  }

  /** Where the chat's branch parted from its base, read with Mozel's own git (Orca names no base to a paired device's list). */
  private async learn(taskId: string): Promise<Known | null> {
    const where = this.where(taskId);
    if (!where) return null;
    const before = this.known.get(taskId);
    const known: Known = { repository: false, base: null, baseCommit: null, upstream: null, hasRemote: false, viewed: before?.viewed ?? {} };
    const repo = await hardenedGit(where.folder);
    if (repo) {
      known.repository = true;
      const upstream = (await repo.git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])).stdout.trim();
      known.upstream = upstream !== '' && /^[A-Za-z0-9._/-]+$/.test(upstream) ? upstream : null;
      known.hasRemote = (await repo.git(['remote'])).stdout.trim() !== '';
      const branch = where.line.branch ?? ((await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() || null);
      if (where.line.worktreePath === null) {
        // In the project's own folder: what is not pushed yet (its upstream's tip). With no upstream yet, where the review
        // first found it (HEAD then), kept while it stays an ancestor: a commit made here is then one to push, not the new base.
        // It is on its base itself: no base to merge into or bring in (the branch said beside it would be its own name).
        known.base = null;
        const kept = !known.upstream && before?.baseCommit && (await repo.git(['merge-base', '--is-ancestor', before.baseCommit, 'HEAD'])).code === 0 ? before.baseCommit : null;
        known.baseCommit = (known.upstream ? await commitOf(where.folder, known.upstream) : null) ?? kept ?? (await commitOf(where.folder, 'HEAD'));
      } else {
        const guessed = await this.defaultBranch(repo.git);
        known.base = guessed && isPlainRef(guessed) && guessed !== branch ? guessed : null;
        const merge = known.base ? await repo.git(['merge-base', 'HEAD', known.base]) : null;
        const sha = merge?.stdout.trim() ?? '';
        known.baseCommit = merge?.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : await commitOf(where.folder, 'HEAD');
      }
    }
    this.known.set(taskId, known);
    if (!before || before.base !== known.base || before.repository !== known.repository) this.deps.changed();
    return known;
  }

  /** The repository's default branch: origin's HEAD, else main, else master. */
  private async defaultBranch(git: (args: string[]) => Promise<{ stdout: string; code: number }>): Promise<string | null> {
    const head = await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const named = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (named) return named;
    for (const candidate of ['main', 'master']) if ((await git(['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])).code === 0) return candidate;
    return null;
  }

  /** What the chat changed (Mozel's git on the checkout), with where its branch stands against its remote. */
  async changes(taskId: string, fresh: boolean): Promise<TaskChanges | null> {
    const known = await this.learn(taskId);
    if (!known?.repository) return null;
    const changes = await this.deps.tasks.changes(taskId, fresh);
    if (!changes) return changes;
    let ahead = 0;
    let behind = 0;
    const folder = this.where(taskId)?.folder;
    if (known.upstream && folder) {
      const repo = await hardenedGit(folder);
      const counted = repo ? (await repo.git(['rev-list', '--left-right', '--count', `HEAD...${known.upstream}`])).stdout.trim().split(/\s+/) : [];
      ahead = Number(counted[0]) || 0;
      behind = Number(counted[1]) || 0;
    }
    return { ...changes, remote: { upstream: known.upstream, ahead, behind, hasRemote: known.hasRemote } };
  }

  /** A commit through Orca (the files chosen, staged by Orca, with the user's message); one of some hunks stays Mozel's git. */
  async commit(taskId: string, message: string, files?: readonly string[], partial?: ReadonlyArray<{ path: string; leave: readonly string[] }>): Promise<{ ok: boolean; message: string }> {
    const where = this.where(taskId);
    if (!where) return { ok: false, message: 'Orca does not list this chat' };
    const looked = files || partial ? [...(files ?? []), ...(partial ?? []).map((part) => part.path)] : undefined;
    if (!(await this.deps.secretsAllowed(taskId, 'commit', looked))) return { ok: false, message: 'Not committed: take the key out first, or keep it in a file the project ignores' };
    // Orca stages whole files only: a file committed in part is Mozel's own git on the checkout, as for T3 Code's threads.
    if (partial && partial.length > 0) return this.deps.tasks.commit(taskId, message, files, partial);
    const chosen = files && files.length > 0 ? [...files] : ((await this.deps.tasks.changes(taskId, true))?.files ?? []).map((file) => file.path);
    if (chosen.length === 0) return { ok: false, message: 'Nothing to commit' };
    const worktree = `path:${where.folder}`;
    const subject = message.trim() === '' ? commitSubject(where.line.title) : message.slice(0, 10_000);
    try {
      await this.deps.link.call('git.bulkStage', { worktree, filePaths: chosen }, 60_000);
      const result = rec(await this.deps.link.call('git.commit', { worktree, message: subject }, 60_000));
      if (result['success'] === false || (typeof result['error'] === 'string' && result['error'] !== '')) return { ok: false, message: typeof result['error'] === 'string' ? result['error'] : 'Orca did not commit' };
      await this.deps.tasks.changes(taskId, true).catch(() => null);
      return { ok: true, message: `Committed through Orca: ${subject.split('\n')[0]}` };
    } catch (error) {
      return { ok: false, message: words(error) };
    }
  }

  /** The branch pushed through Orca (Orca sets the upstream as it pushes: `--set-upstream origin HEAD`). */
  async push(taskId: string): Promise<{ ok: boolean; message: string; url: string | null }> {
    const where = this.where(taskId);
    if (!where) return { ok: false, message: 'Orca does not list this chat', url: null };
    if (!(await this.deps.secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', url: null };
    try {
      await this.deps.link.call('git.push', { worktree: `path:${where.folder}` }, 120_000);
      await this.learn(taskId);
      return { ok: true, message: `Pushed ${where.line.branch ?? 'the branch'} through Orca`, url: null };
    } catch (error) {
      return { ok: false, message: words(error), url: null };
    }
  }

  private viewed(taskId: string, file: string, hash: string | null): Promise<void> {
    const known = this.known.get(taskId);
    if (known) {
      if (hash === null) delete known.viewed[file];
      else known.viewed[file] = hash;
      this.deps.changed();
    }
    return Promise.resolve();
  }

  /**
   * Answers the review's calls for an Orca chat (main/ipc.ts `setIntercept`): what Orca has a command for goes to Orca;
   * what Orca keeps in its own window is said so; a read not named here falls through to the task store, which reads the
   * checkout with the chat as its task.
   */
  intercept(channel: string, request: unknown): { value: unknown } | null {
    const r = rec(request);
    const taskId = this.own(r['taskId']);
    if (!taskId) return null;
    const value = (promise: Promise<unknown>): { value: unknown } => ({ value: promise });
    const text = (field: string): string => (typeof r[field] === 'string' ? r[field] : '');
    const pull: TaskPullRequest = { available: false, ok: false, message: ORCA_PULLS, pr: null };
    switch (channel) {
      case 'task:changes':
        return value(this.changes(taskId, r['fresh'] === true));
      case 'task:commit':
        return value(this.commit(taskId, text('message'), Array.isArray(r['files']) ? (r['files'] as string[]) : undefined, Array.isArray(r['partial']) ? (r['partial'] as Array<{ path: string; leave: string[] }>) : undefined));
      case 'task:push':
        return value(this.push(taskId));
      case 'task:viewed':
        return value(this.viewed(taskId, text('path'), typeof r['hash'] === 'string' ? r['hash'] : null));
      case 'task:pr':
        return value(Promise.resolve({ ...pull, ok: true, message: '' }));
      case 'task:pr-create':
      case 'task:pr-ready':
      case 'task:pr-land':
      case 'task:pr-review':
        return value(Promise.resolve(pull));
      case 'task:pr-hand':
      case 'task:pull-threads':
      case 'task:pull-reply':
      case 'task:pull-resolve':
      case 'task:pull-comment':
        return value(Promise.reject(new Error(ORCA_PULLS)));
      case 'task:worktree-remove':
        return value(Promise.resolve({ ok: false, message: 'Orca removes the worktrees it made: do this in Orca' }));
      case 'task:archive':
        return value(Promise.resolve({ ok: false, message: 'This chat is held by Orca: close it from its row (Orca keeps it)' }));
      case 'task:words':
        return value(Promise.resolve({ ok: false, message: 'For a chat held by Orca the message is yours to write; Mozel asks no model for one here' }));
      case 'task:restack':
      case 'task:keep-from-race':
      case 'task:promote':
      case 'task:pr-hand-off':
      case 'task:to-worktree':
      case 'task:hand-to-folder':
      case 'task:take-from-folder':
      case 'task:bring-from-folder':
      case 'task:restart':
        return value(Promise.reject(new Error(ORCA_HELD)));
      default:
        return null;
    }
  }
}
