// The team's threads beside a conversation: one thread an agent and its worktree branch, newest at the top as git log
// and the host list commits; where
// each thread left its parent and where it came back; who made each commit; what is not committed yet, what a commit
// under way is, and where two threads would meet in one file. Main reads Git and the turns (main/app.ts
// 'threads:commits'); this file only orders and places what was read, so that it can be tested without Git.

/** A commit on one branch's own line (`git log --first-parent`), newest first as Git lists it. */
export interface ThreadCommitIn {
  sha: string;
  parents: string[];
  at: number;
  subject: string;
  /** The turn of the branch's own conversation that ran the command that made it; null for one made by hand. */
  turnId: string | null;
}

/** One branch of the team, as main read it. */
export interface ThreadBranchIn {
  taskId: string;
  title: string;
  threadId: string | null;
  /** The task it stands on (its lead); null for the lead itself. */
  parentTaskId: string | null;
  branch: string;
  /** The branch it came from (the lead's, or the project's base for the lead and for independent work). */
  base: string | null;
  /** When it was made: where its thread leaves its parent. */
  createdAt: number;
  /** Its own commits since it began, newest first. */
  commits: ThreadCommitIn[];
  /** Files its worktree has that are not committed. */
  local: string[];
  /** Its agent is running a command that commits, now. */
  committing: boolean;
  /** Files that merging it into the branch it stands on would leave in conflict (merge-tree); none when clean or merged. */
  conflicts: string[];
}

export interface ThreadsIn {
  /** The lead's branch first; the rest in any order. */
  branches: ThreadBranchIn[];
  /** How far the lead's branch stands from its base (`git rev-list --count`). */
  ahead: number;
  behind: number;
  /**
   * For a conversation in the project's own checkout (no branch of its own): the remote copy of its branch
   * (`origin/main`) that `ahead` and `behind` are counted against, so that what is not pushed shows. Null otherwise.
   */
  upstream?: string | null;
}

/** A thread: one branch, the column it is drawn in, and what is said where it leaves its parent. */
export interface ThreadLane {
  taskId: string;
  title: string;
  threadId: string | null;
  parentTaskId: string | null;
  branch: string;
  base: string | null;
  /** 0 for the lead, 1 for its children, 2 for theirs. */
  depth: number;
  /** The column it is drawn in: its depth, or the next one free while another thread of that depth is still open. */
  column: number;
  /** Its commits and those of every branch merged into it (as `git rev-list` would count them since it began). */
  count: number;
  /** When it came back into its parent (the merge commit there); null while it has not. */
  mergedAt: number | null;
  /** The merge commit in its parent that took it in. */
  mergedBy: string | null;
  conflicts: string[];
  /** Files it has not committed that its parent has not committed either: a merge would be refused for them. */
  overlap: string[];
}

export type ThreadRow =
  | { kind: 'commit'; key: string; taskId: string; sha: string; at: number; subject: string; turnId: string | null; byHand: boolean; merged: string | null }
  | { kind: 'fork'; key: string; taskId: string; at: number }
  | { kind: 'local'; key: string; taskId: string; files: string[] }
  | { kind: 'committing'; key: string; taskId: string };

export interface CommitThreads {
  lanes: ThreadLane[];
  /** Newest at the top: what is under way first, then commits and forks by time, a thread's start at its foot. */
  rows: ThreadRow[];
  ahead: number;
  behind: number;
  /** Every commit of every thread. */
  total: number;
  /** What `ahead` and `behind` are counted against when it is not the lead's base: its branch on the remote. */
  upstream: string | null;
}

const ROW_ORDER: Record<ThreadRow['kind'], number> = { committing: 0, local: 1, commit: 2, fork: 3 };

/** The rows and lanes of a team, from what main read. */
export function threadsFrom(input: ThreadsIn, now: number): CommitThreads {
  const lead = input.branches[0];
  if (!lead) return { lanes: [], rows: [], ahead: 0, behind: 0, total: 0, upstream: null };
  const byId = new Map(input.branches.map((branch) => [branch.taskId, branch]));
  const depthOf = (branch: ThreadBranchIn): number => {
    let depth = 0;
    for (let at = branch; at.parentTaskId !== null && depth < 8; depth += 1) {
      const up = byId.get(at.parentTaskId);
      if (!up) break;
      at = up;
    }
    return depth;
  };
  // Which branch a merge commit took in: the one whose commits hold its second parent.
  const ownerOf = new Map<string, string>();
  for (const branch of input.branches) for (const commit of branch.commits) ownerOf.set(commit.sha, branch.taskId);
  const mergedBy = new Map<string, { sha: string; at: number }>();
  for (const branch of input.branches) {
    for (const commit of branch.commits) {
      for (const parent of commit.parents.slice(1)) {
        const from = ownerOf.get(parent);
        if (from && from !== branch.taskId && byId.get(from)?.parentTaskId === branch.taskId && !mergedBy.has(from)) mergedBy.set(from, { sha: commit.sha, at: commit.at });
      }
    }
  }
  const counted = new Map<string, number>();
  const countOf = (branch: ThreadBranchIn, seen = new Set<string>()): number => {
    const known = counted.get(branch.taskId);
    if (known !== undefined) return known;
    if (seen.has(branch.taskId)) return branch.commits.length;
    seen.add(branch.taskId);
    const taken = input.branches.filter((other) => other.parentTaskId === branch.taskId && mergedBy.has(other.taskId)).reduce((sum, other) => sum + countOf(other, seen), 0);
    const total = branch.commits.length + taken;
    counted.set(branch.taskId, total);
    return total;
  };
  // Columns: a thread takes its depth, or the next column no open thread holds over the same time.
  const spans: Array<{ column: number; from: number; to: number }> = [];
  const lanes: ThreadLane[] = [];
  const ordered = [...input.branches].sort((a, b) => depthOf(a) - depthOf(b) || a.createdAt - b.createdAt);
  for (const branch of ordered) {
    const depth = depthOf(branch);
    const end = mergedBy.get(branch.taskId)?.at ?? now;
    let column = depth;
    while (spans.some((span) => span.column === column && span.from <= end && branch.createdAt <= span.to)) column += 1;
    spans.push({ column, from: branch.createdAt, to: end });
    const parent = branch.parentTaskId ? byId.get(branch.parentTaskId) : undefined;
    const merged = mergedBy.get(branch.taskId) ?? null;
    const theirs = new Set(parent?.local ?? []);
    lanes.push({
      taskId: branch.taskId,
      title: branch.title,
      threadId: branch.threadId,
      parentTaskId: branch.parentTaskId,
      branch: branch.branch,
      base: branch.base,
      depth,
      column,
      count: countOf(branch),
      mergedAt: merged?.at ?? null,
      mergedBy: merged?.sha ?? null,
      conflicts: merged ? [] : branch.conflicts,
      overlap: merged ? [] : branch.local.filter((file) => theirs.has(file)),
    });
  }
  // Where each row stands in time. Git keeps a commit's time in whole seconds and Mozel a task's start in milliseconds,
  // so rows of one second would fall in any order: a thread's own commits keep Git's order above its start, and a merge
  // stands above the newest commit it took in. Only for the order; the times said stay the true ones.
  const order = new Map<string, number>();
  const placeBranch = (branch: ThreadBranchIn): void => {
    let last = order.get(`fork:${branch.taskId}`) ?? branch.createdAt;
    for (const commit of [...branch.commits].reverse()) {
      let at = Math.max(commit.at, last + 1);
      for (const parent of commit.parents.slice(1)) {
        const taken = order.get(`commit:${parent}`);
        if (taken !== undefined) at = Math.max(at, taken + 1);
      }
      order.set(`commit:${commit.sha}`, at);
      last = at;
    }
  };
  for (const branch of input.branches) order.set(`fork:${branch.taskId}`, branch.createdAt);
  // A child starts after the commit of its parent it began from could have been made; parents' and children's merges
  // settle in a few rounds (a team is two levels deep).
  for (let round = 0; round < 4; round += 1) for (const branch of input.branches) placeBranch(branch);
  const rows: Array<ThreadRow & { at: number; order: number }> = [];
  for (const branch of input.branches) {
    if (branch.committing) rows.push({ kind: 'committing', key: `committing:${branch.taskId}`, taskId: branch.taskId, at: now, order: Number.MAX_SAFE_INTEGER });
    if (branch.local.length > 0 && !mergedBy.has(branch.taskId)) rows.push({ kind: 'local', key: `local:${branch.taskId}`, taskId: branch.taskId, files: branch.local, at: now, order: Number.MAX_SAFE_INTEGER - 1 });
    for (const commit of branch.commits) {
      const from = commit.parents.slice(1).map((parent) => ownerOf.get(parent)).find((owner) => owner !== undefined && owner !== branch.taskId && mergedBy.get(owner)?.sha === commit.sha) ?? null;
      rows.push({ kind: 'commit', key: `commit:${commit.sha}`, taskId: branch.taskId, sha: commit.sha, at: commit.at, subject: commit.subject, turnId: commit.turnId, byHand: commit.turnId === null, merged: from, order: order.get(`commit:${commit.sha}`) ?? commit.at });
    }
    rows.push({ kind: 'fork', key: `fork:${branch.taskId}`, taskId: branch.taskId, at: branch.createdAt, order: branch.createdAt });
  }
  // Newest first; at one moment what is under way above what was done, the lead's own above its children's.
  const leadFirst = (taskId: string): number => (taskId === lead.taskId ? 0 : 1);
  rows.sort((a, b) => b.order - a.order || ROW_ORDER[a.kind] - ROW_ORDER[b.kind] || leadFirst(a.taskId) - leadFirst(b.taskId) || a.key.localeCompare(b.key));
  return {
    lanes,
    rows: rows.map(({ at, order: _order, ...row }) => (row.kind === 'commit' || row.kind === 'fork' ? { ...row, at } : row)),
    ahead: input.ahead,
    behind: input.behind,
    total: input.branches.reduce((sum, branch) => sum + branch.commits.length, 0),
    upstream: input.upstream ?? null,
  };
}
