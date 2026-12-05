// GitCafe (decision 0009; T3 Code's `source-control-gitcafe`): what its API answers (https://git.cafe/api), read as
// data in the shapes GitHub's are read into (shared/tasks.ts). GitCafe's program (`cafe`) has no pull requests to ask
// for, so main asks the API with the user's token (main/gitcafe.ts). Written from T3 Code's schemas of the answers
// (GitCafePull, GitCafePullDetail, the status, reviews and comments); not yet read from git.cafe on this machine. Pure.

import type { MergeWay, PullRequest, PullRequestLine, ReviewComment } from './tasks.ts';
import type { Issue } from './issue-rules.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');
const branch = (value: unknown): string => {
  const name = text(value, 300);
  return /^[A-Za-z0-9][A-Za-z0-9._/+@-]{0,199}$/.test(name) ? name : '';
};
const items = (raw: unknown): unknown[] => {
  const list = obj(raw)['items'];
  return Array.isArray(list) ? list : [];
};

/** GitCafe has no installs of its own: production and staging are its only hosts (T3 Code's `GITCAFE_HOSTS`). */
export const GITCAFE_HOSTS = ['git.cafe', 'staging.git.cafe'] as const;
export type GitCafeHost = (typeof GITCAFE_HOSTS)[number];

export interface GitCafeRepository {
  host: GitCafeHost;
  /** owner/name */
  repo: string;
}

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REMOTES = [/^https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i, /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i, /^(?:[^@/:]+@)?([^/:]+):(.+)$/];

/** The repository of a remote on git.cafe (or its staging host); null elsewhere. */
export function gitCafeRepository(url: string): GitCafeRepository | null {
  for (const pattern of REMOTES) {
    const match = pattern.exec(url.trim());
    if (!match?.[1] || !match[2]) continue;
    const host = GITCAFE_HOSTS.find((one) => one === match[1]!.toLowerCase()) ?? null;
    const repo = match[2].replace(/\/+$/, '').replace(/\.git$/, '');
    return host && REPOSITORY.test(repo) ? { host, repo } : null;
  }
  return null;
}

export function isGitCafeRemote(url: string): boolean {
  return gitCafeRepository(url) !== null;
}

/** The API path of a repository, each part its own segment. */
export function gitCafePath(where: GitCafeRepository): string {
  return `/repos/${where.repo.split('/').map(encodeURIComponent).join('/')}`;
}

const pageOf = (where: GitCafeRepository, number: number): string => `https://${where.host}/${where.repo}/pull/${number}`;

/**
 * `GET /repos/{repo}/issues/` (GitCafe's OpenAPI document, https://git.cafe/api/openapi/json: `items`,
 * each with `number`, `title`, `description`; with no state asked for, the open ones) as the issues a rule reads.
 */
export function gitCafeIssues(raw: unknown, where: GitCafeRepository): Issue[] {
  const items = raw && typeof raw === 'object' && Array.isArray((raw as Json)['items']) ? ((raw as Json)['items'] as unknown[]) : [];
  const out: Issue[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Json;
    const number = typeof r['number'] === 'number' && Number.isInteger(r['number']) && r['number'] > 0 ? r['number'] : null;
    if (number === null) continue;
    out.push({ number, title: text(r['title'], 256), body: typeof r['description'] === 'string' ? r['description'].slice(0, 20_000) : '', url: `https://${where.host}/${where.repo}/issues/${number}`, branch: null });
  }
  return out;
}

function stateOf(r: Json): PullRequest['state'] {
  return r['state'] === 'merged' ? 'merged' : r['state'] === 'closed' ? 'closed' : 'open';
}

/** `GET /repos/{repo}/pulls` as the lines `#` offers. */
export function gitCafeLines(raw: unknown, where: GitCafeRepository): PullRequestLine[] {
  const lines: PullRequestLine[] = [];
  for (const item of items(raw)) {
    const r = obj(item);
    const number = Number(r['number']);
    if (!Number.isInteger(number) || number <= 0) continue;
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r), draft: r['draft'] === true, head: branch(r['sourceBranch']), base: branch(r['targetBranch']), url: pageOf(where, number) });
  }
  return lines;
}

/** An actor's name: a GitCafe handle, a mirrored GitHub login; null for one that is gone. */
function actorName(raw: unknown): string | null {
  const actor = obj(raw);
  if (actor['kind'] === 'local') return text(actor['handle'], 100) || null;
  if (actor['kind'] === 'github') return text(actor['login'], 100) || null;
  return null;
}

/**
 * A pull request as it stands: its detail (`GET …/pulls/<n>`), its status (`…/status`: the merge's conflicts and the
 * checks counted, as GitCafe gives them, with no names) and its reviews (`…/reviews`; a dismissed one does not count).
 * The review is each reviewer's last verdict.
 */
export function gitCafePullRequestFrom(raw: unknown, where: GitCafeRepository, statusRaw: unknown = {}, reviewsRaw: unknown = { items: [] }): PullRequest | null {
  const r = obj(raw);
  const number = Number(r['number']);
  if (!Number.isInteger(number) || number <= 0) return null;
  const reviews: PullRequest['reviews'] = [];
  const last = new Map<string, 'approved' | 'changes'>();
  for (const one of items(reviewsRaw).map(obj)) {
    if (typeof one['dismissedAt'] === 'string') continue;
    const author = actorName(one['author']);
    if (author === null) continue;
    const verdict = one['verdict'];
    const state = verdict === 'approve' ? ('approved' as const) : verdict === 'request_changes' ? ('changes' as const) : ('commented' as const);
    if (state !== 'commented') last.set(author, state);
    reviews.push({ author, state, body: text(one['body'], 20_000) });
  }
  const decided = [...last.values()];
  const review = decided.includes('changes') ? 'changes' : decided.includes('approved') ? 'approved' : null;
  const status = obj(statusRaw);
  const counted = obj(status['checks']);
  const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);
  const failed = count(counted['failing']);
  const running = count(counted['pending']);
  const checks = { passed: Math.max(0, count(counted['total']) - failed - running), failed, running };
  const conflicts = text(obj(status['merge'])['conflicts'], 40);
  const mergeable = conflicts === 'conflicting' ? false : conflicts === 'none' ? true : null;
  return { number, url: pageOf(where, number), title: text(r['title'], 256), state: stateOf(r), draft: r['draft'] === true, review, checks, mergeable, reviews, failing: [] };
}

/** The comments on lines (`GET …/pulls/<n>/comments`): those with a file and a line of their own. */
export function gitCafeReviewComments(raw: unknown): ReviewComment[] {
  const out: ReviewComment[] = [];
  for (const comment of items(raw).map(obj)) {
    const path = text(comment['path'], 500);
    if (path === '') continue;
    const line = Number(comment['line']);
    out.push({ author: actorName(comment['author']) ?? '', path, line: Number.isInteger(line) && line > 0 ? line : null, body: text(comment['body'], 20_000) });
  }
  return out;
}

/** The ways a pull request may land, from its status (`merge.strategies`, less those a blocker holds); all three without one. */
export function gitCafeWays(statusRaw: unknown): MergeWay[] {
  const merge = obj(obj(statusRaw)['merge']);
  const named = merge['strategies'];
  if (!Array.isArray(named)) return ['merge', 'squash', 'rebase'];
  const blocked = new Set((Array.isArray(merge['blockers']) ? (merge['blockers'] as unknown[]) : []).flatMap((blocker) => {
    const held = obj(blocker)['blockedStrategies'];
    return Array.isArray(held) ? (held as unknown[]) : [];
  }));
  const ways = (['merge', 'squash', 'rebase'] as const).filter((way) => named.includes(way) && !blocked.has(way));
  return ways.length > 0 ? ways : ['merge'];
}

/** What GitCafe said went wrong (a problem document: `title`, `detail`), or a sentence of Mozel's for its status. */
export function gitCafeProblem(status: number, body: string): string {
  if (status === 401) return 'GitCafe refused the token: enter it again in Settings › Agents';
  if (status === 403) return 'GitCafe refused: the token may not do this';
  if (status === 404) return 'GitCafe has no such repository or pull request, or the token cannot see it';
  if (status === 429) return 'GitCafe asks to wait: too many requests for now';
  try {
    const problem = obj(JSON.parse(body) as unknown);
    const said = text(problem['detail'], 300) || text(problem['title'], 300);
    if (said !== '') return `GitCafe: ${said}`;
  } catch {
    // Not JSON: Mozel's own sentence.
  }
  return `GitCafe answered ${status}`;
}
