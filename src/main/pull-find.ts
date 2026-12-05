// A pull request made elsewhere (by the agent's own program, on the host's page) is linked to its task by itself, as T3
// Code links one to its thread, once the task's branch has moved on the remote as this machine knows it: the
// remote-tracking ref, read locally, has a value the host was not asked about yet. Only then is the host asked, once for
// that value; nothing is asked of a task whose branch is not on the remote.
//
// What the host was asked about is kept in the profile (`pull-asked.json`: task id → ref value, nothing else), so a
// restart asks nothing again. A profile without the record (the first start of a build that keeps it) asks once about
// each branch already on the remote, as the build before did at every start; a pull request is never missed for it.

import type { PullRequestResult } from './pull-request.ts';
import type { PullRequest } from '../shared/tasks.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;
const REF = /^[0-9a-f]{40,64}$/;

export interface PullFindTask {
  id: string;
  folder: string;
  branch: string | null;
  phase: string;
  pull: PullRequest | null;
  archivedAt: number | null;
}

export interface PullFindDeps {
  /** The profile's record of what the host was asked about (`pull-asked.json`). */
  file: string;
  tasks: () => Iterable<PullFindTask>;
  /** The task branch's remote-tracking ref (`refs/remotes/origin/<branch>`), read locally; '' when there is none. */
  ref: (folder: string, branch: string) => Promise<string>;
  /** Whether the host's program (`gh`, `glab`, …) is on this machine for the folder. */
  available: (folder: string) => Promise<boolean>;
  /** The question to the host: whether the branch has a pull request. */
  of: (folder: string, branch: string) => Promise<PullRequestResult>;
  /** Whether the task still has no pull request (it may have got one while the host was asked). */
  unlinked: (taskId: string) => boolean;
  link: (taskId: string, pr: PullRequest) => void;
}

export class PullFinder {
  private readonly deps: PullFindDeps;
  /** The ref value each task's branch had when the host was last asked about it. */
  private readonly seen = new Map<string, string>();
  private finding = false;

  constructor(deps: PullFindDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const asked = raw && typeof raw === 'object' && (raw as { version?: unknown }).version === VERSION ? (raw as { asked?: unknown }).asked : undefined;
    if (!asked || typeof asked !== 'object') return;
    for (const [taskId, ref] of Object.entries(asked as Record<string, unknown>)) if (typeof ref === 'string' && REF.test(ref)) this.seen.set(taskId, ref);
  }

  async find(): Promise<void> {
    if (this.finding) return;
    this.finding = true;
    let changed = false;
    try {
      const listed = new Set<string>();
      for (const task of this.deps.tasks()) {
        listed.add(task.id);
        if (!task.branch || task.phase !== 'ready' || task.pull || task.archivedAt !== null) continue;
        const ref = await this.deps.ref(task.folder, task.branch);
        if (!ref || this.seen.get(task.id) === ref) continue;
        this.seen.set(task.id, ref);
        changed = true;
        if (!(await this.deps.available(task.folder))) continue;
        const found = await this.deps.of(task.folder, task.branch);
        if (found.ok && found.pr && this.deps.unlinked(task.id)) this.deps.link(task.id, found.pr);
      }
      for (const taskId of [...this.seen.keys()]) {
        if (listed.has(taskId)) continue;
        this.seen.delete(taskId);
        changed = true;
      }
      if (changed) await writeJsonFileAtomic(this.deps.file, { version: VERSION, asked: Object.fromEntries(this.seen) });
    } finally {
      this.finding = false;
    }
  }
}
