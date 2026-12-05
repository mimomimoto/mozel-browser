// T3 Code's git and pull request shapes (its contracts `git.ts`, `pullRequest.ts`, `threadPullRequest.ts`, 0.1.11, read
// only), as Mozel's review draws them (docs/decisions/0015-engine-to-t3.md): the branch's standing from T3's
// `subscribeVcsStatus`, a thread's pull request from its shell row and from `pullRequests.detail` / `checks` /
// `activity`, the review threads on its lines. Pure; everything T3 sends is data and is read as such.

import type { PullRequest, MergeWay } from './tasks.ts';
import type { ReviewThread } from './review-threads.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown, max = 4000): string => (typeof value === 'string' ? value.slice(0, max) : '');
const strOr = (value: unknown, max = 4000): string | null => (typeof value === 'string' && value !== '' ? value.slice(0, max) : null);
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Where a thread's branch stands, as T3's `vcs` status says it (its `VcsStatusResult`, local and remote halves). */
export interface T3BranchStanding {
  isRepo: boolean;
  /** The branch checked out; null on a detached HEAD. */
  refName: string | null;
  /** The branch T3 compares the thread's branch against (its default branch, or the base it found); null when it has none. */
  baseRef: string | null;
  hasPrimaryRemote: boolean;
  hasUpstream: boolean;
  /** Against the upstream copy of the branch (what `git branch -vv` says). */
  ahead: number;
  behind: number;
  /** Commits of the branch the default branch lacks, where T3 counted them. */
  aheadOfDefault: number | null;
  hasWorkingTreeChanges: boolean;
  /** The files with changes not committed, as T3 lists them. */
  changed: Array<{ path: string; insertions: number; deletions: number }>;
  /** The host's name where T3 found one for the repository (github, gitlab, …); null where it has none. */
  provider: string | null;
  /** The pull request T3 found for the branch on the host. */
  pull: { number: number; url: string; title: string; state: string; draft: boolean; base: string; head: string } | null;
}

/** The local half, the remote half (null while T3 has not read the remote), or a whole status, read as one. */
export function standingOf(local: unknown, remote: unknown): T3BranchStanding {
  const l = rec(local);
  const r = rec(remote);
  const tree = rec(l['workingTree']);
  const branchChanges = rec(l['branchChanges']);
  const pr = rec(r['pr']);
  return {
    isRepo: l['isRepo'] !== false,
    refName: strOr(l['refName'], 400),
    baseRef: strOr(branchChanges['baseRef'], 400),
    hasPrimaryRemote: l['hasPrimaryRemote'] === true,
    hasUpstream: r['hasUpstream'] === true,
    ahead: num(r['aheadCount']),
    behind: num(r['behindCount']),
    aheadOfDefault: typeof r['aheadOfDefaultCount'] === 'number' ? num(r['aheadOfDefaultCount']) : null,
    hasWorkingTreeChanges: l['hasWorkingTreeChanges'] === true,
    changed: list(tree['files'])
      .map((raw) => rec(raw))
      .filter((file) => str(file['path']) !== '')
      .map((file) => ({ path: str(file['path']), insertions: num(file['insertions']), deletions: num(file['deletions']) }))
      .slice(0, 2000),
    provider: strOr(rec(l['sourceControlProvider'])['kind'], 60),
    pull: typeof pr['number'] === 'number' && pr['number'] > 0 ? { number: pr['number'], url: str(pr['url'], 2048), title: str(pr['title'], 400), state: str(pr['state'], 20) || 'open', draft: pr['isDraft'] === true, base: str(pr['baseRef'], 400), head: str(pr['headRef'], 400) } : null,
  };
}

/** One event of T3's `subscribeVcsStatus` stream folded into what was known: a snapshot, the local half, the remote half. */
export function foldStanding(known: { local: unknown; remote: unknown } | null, event: unknown): { local: unknown; remote: unknown } {
  const e = rec(event);
  const tag = e['_tag'];
  if (tag === 'snapshot') return { local: e['local'] ?? null, remote: e['remote'] ?? null };
  if (tag === 'localUpdated') return { local: e['local'] ?? null, remote: known?.remote ?? null };
  if (tag === 'remoteUpdated') return { local: known?.local ?? null, remote: e['remote'] ?? null };
  return known ?? { local: null, remote: null };
}

/** "origin/feat: ahead 2, behind 1", as `git branch -vv` says it; "not pushed yet" without an upstream; '' without a remote. */
export function remoteWords(standing: Pick<T3BranchStanding, 'hasPrimaryRemote' | 'hasUpstream' | 'ahead' | 'behind' | 'refName'>, upstream: string | null): string {
  if (!standing.hasPrimaryRemote) return '';
  if (!standing.hasUpstream) return 'not pushed yet';
  return `${upstream ?? 'its upstream'}: ahead ${standing.ahead}, behind ${standing.behind}`;
}

const stateOf = (value: unknown): PullRequest['state'] => (value === 'merged' ? 'merged' : value === 'closed' ? 'closed' : 'open');
const reviewOf = (value: unknown): PullRequest['review'] => (value === 'approved' ? 'approved' : value === 'changes-requested' ? 'changes' : value === 'review-required' ? 'required' : null);
const mergeableOf = (value: unknown): boolean | null => (value === 'mergeable' ? true : value === 'conflicting' ? false : null);
const checksStateOf = (value: unknown): NonNullable<PullRequest['checksState']> | null => (value === 'passing' || value === 'failing' || value === 'pending' ? value : null);

/** T3's checks counted as Mozel's: passed (or skipped, or neutral), failed (or cancelled, or wanting action), still under way. */
export function checksOf(raw: unknown): { counts: PullRequest['checks']; failing: PullRequest['failing'] } {
  const counts = { passed: 0, failed: 0, running: 0 };
  const failing: PullRequest['failing'] = [];
  for (const one of list(raw)) {
    const check = rec(one);
    if (check['placeholder'] === true) continue;
    const status = check['status'];
    if (status === 'success' || status === 'skipped' || status === 'neutral') counts.passed += 1;
    else if (status === 'failure' || status === 'cancelled' || status === 'action-required') {
      counts.failed += 1;
      failing.push({ name: str(check['name'], 200) || 'a check', url: strOr(check['url'], 2048) });
    } else counts.running += 1;
  }
  return { counts, failing };
}

/**
 * A thread's pull request as its shell row carries it (T3's `ThreadPullRequestLink`: the key, the url, and a snapshot
 * T3 keeps fresh while it watches the host): what the review shows without asking anyone.
 */
export function pullOfLink(raw: unknown): PullRequest | null {
  const link = rec(raw);
  const number = typeof link['number'] === 'number' && link['number'] > 0 ? link['number'] : null;
  const url = strOr(link['url'], 2048);
  if (number === null || url === null) return null;
  const snap = rec(link['snapshot']);
  const checksState = checksStateOf(snap['checksState']);
  return {
    number,
    url,
    title: str(snap['title'], 400) || `#${number}`,
    state: stateOf(snap['state']),
    draft: snap['isDraft'] === true,
    review: reviewOf(snap['reviewDecision']),
    checks: { passed: 0, failed: 0, running: 0 },
    mergeable: mergeableOf(snap['mergeability']),
    reviews: [],
    failing: [],
    ...(checksState ? { checksState } : {}),
    ...(strOr(snap['baseBranch'], 400) ? { base: str(snap['baseBranch'], 400) } : {}),
  };
}

/** The key T3's pull request calls take (`PullRequestRef`): the project, the host, the repository, the number. */
export type T3PullRef = { projectId: string; host: string; repository: string; number: number };

export function pullRefOfLink(raw: unknown, projectId: string): T3PullRef | null {
  const link = rec(raw);
  const number = typeof link['number'] === 'number' && link['number'] > 0 ? link['number'] : null;
  const repository = strOr(link['repository'], 400);
  if (number === null || !repository) return null;
  return { projectId, host: str(link['host'], 200) || 'github.com', repository, number };
}

/**
 * The pull request as T3's `pullRequests.detail` and `pullRequests.checks` describe it now, with what its reviews said
 * (`pullRequests.activity`'s comments of kind `review`) when they were read too.
 */
export function pullOfDetail(detail: unknown, checks: unknown, activity: unknown = null): PullRequest | null {
  const d = rec(detail);
  const number = typeof d['number'] === 'number' && d['number'] > 0 ? d['number'] : null;
  const url = strOr(d['url'], 2048);
  if (number === null || url === null) return null;
  const counted = checksOf(rec(checks)['checks'] ?? d['checks']);
  const reviews: PullRequest['reviews'] = list(rec(activity)['comments'])
    .map((one) => rec(one))
    .filter((comment) => comment['kind'] === 'review')
    .map((comment) => ({
      author: str(rec(comment['author'])['login'], 100),
      state: comment['reviewState'] === 'approved' || comment['reviewState'] === 'APPROVED' ? ('approved' as const) : comment['reviewState'] === 'changes-requested' || comment['reviewState'] === 'CHANGES_REQUESTED' ? ('changes' as const) : ('commented' as const),
      body: str(comment['body'], 4000),
    }))
    .slice(-20);
  const review = reviewOf(d['reviewDecision']) ?? (reviews.some((one) => one.state === 'changes') ? 'changes' : reviews.some((one) => one.state === 'approved') ? 'approved' : null);
  return {
    number,
    url,
    title: str(d['title'], 400) || `#${number}`,
    state: stateOf(d['state']),
    draft: d['isDraft'] === true,
    review,
    checks: counted.counts,
    mergeable: mergeableOf(d['mergeability']),
    reviews,
    failing: counted.failing,
    ...(strOr(d['baseBranch'], 400) ? { base: str(d['baseBranch'], 400) } : {}),
  };
}

/** The ways of merging the host allows this pull request (T3's `mergeCapabilities`), in Mozel's order: squash first. */
export function mergeWaysOf(detail: unknown): MergeWay[] {
  const caps = rec(rec(detail)['mergeCapabilities']);
  const ways: MergeWay[] = [];
  if (caps['squash'] === true) ways.push('squash');
  if (caps['merge'] === true) ways.push('merge');
  if (caps['rebase'] === true) ways.push('rebase');
  return ways.length > 0 ? ways : ['merge'];
}

/**
 * The review threads of T3's `pullRequests.activity`, as the review draws them under their lines (shared/review-threads.ts).
 * T3 names a comment by a string; the review answers a thread through its first comment's number, so each comment is
 * given a number here, and `commentIds` says which T3 comment and thread each number stands for.
 */
export function threadsOfActivity(raw: unknown, firstNumber = 1): { threads: ReviewThread[]; commentIds: Map<number, { threadId: string; commentId: string }> } {
  const threads: ReviewThread[] = [];
  const commentIds = new Map<number, { threadId: string; commentId: string }>();
  let next = firstNumber;
  const activity = rec(raw);
  for (const one of [...list(activity['reviewThreads']), ...list(activity['overviewThreads'])]) {
    const thread = rec(one);
    const id = str(thread['id'], 125);
    if (id === '') continue;
    const comments: ReviewThread['comments'] = [];
    for (const c of list(thread['comments'])) {
      const comment = rec(c);
      const number = next++;
      commentIds.set(number, { threadId: id, commentId: str(comment['id'], 200) });
      comments.push({ id: number, author: str(rec(comment['author'])['login'], 100) || 'someone', body: str(comment['body'], 20_000), at: str(comment['createdAt'], 40) });
    }
    threads.push({
      id,
      resolved: thread['isResolved'] === true,
      outdated: thread['isOutdated'] === true,
      path: str(thread['path'], 4096),
      line: typeof thread['line'] === 'number' && thread['line'] > 0 ? thread['line'] : null,
      startLine: null,
      side: thread['side'] === 'left' ? 'LEFT' : 'RIGHT',
      comments,
    });
  }
  return { threads, commentIds };
}

/** What T3 answered a stacked git action with (`GitRunStackedActionResult`), in a sentence the review can show. */
export function stackedWords(result: unknown): { ok: boolean; message: string; prUrl: string | null; prNumber: number | null } {
  const r = rec(result);
  const commit = rec(r['commit']);
  const push = rec(r['push']);
  const pr = rec(r['pr']);
  const toast = rec(r['toast']);
  const parts: string[] = [];
  if (commit['status'] === 'created') parts.push(`Committed${strOr(commit['subject'], 200) ? `: ${str(commit['subject'], 200)}` : ''}`);
  else if (commit['status'] === 'skipped_no_changes') parts.push('Nothing to commit');
  if (push['status'] === 'pushed') parts.push(`Pushed${strOr(push['upstreamBranch'], 400) ? ` to ${str(push['upstreamBranch'], 400)}` : ''}`);
  else if (push['status'] === 'skipped_up_to_date') parts.push('Already pushed');
  if (pr['status'] === 'created') parts.push(`Pull request #${num(pr['number'])} opened`);
  else if (pr['status'] === 'opened_existing') parts.push(`Pull request #${num(pr['number'])} is open already`);
  const said = parts.join(' · ') || str(toast['title'], 200) || 'Done in T3 Code';
  return { ok: true, message: said, prUrl: strOr(pr['url'], 2048), prNumber: typeof pr['number'] === 'number' ? pr['number'] : null };
}
