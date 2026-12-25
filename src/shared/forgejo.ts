// Forgejo and Gitea: what their API answers, as `tea api` prints it (Gitea's own program, signed in by the user with
// `tea login`), read as data in the shapes GitHub's are read into (shared/tasks.ts, shared/issues.ts). Written
// from the API's schema (Gitea 1.21, Forgejo 7: the `PullRequest`, `PullReview`, `PullReviewComment`, `CombinedStatus`
// and `Repository` objects of /api/v1); not yet tried against a real server. A draft is the API's own field where it
// is there, else the "WIP:" its title begins with (Gitea's way). Pure.

import type { Issue } from './issues.ts';
import { branchName, type MergeWay, type PullRequest, type PullRequestLine, type ReviewComment } from './tasks.ts';
import { type Json, obj, text } from './json.ts';
import { remoteHost } from './repos.ts';

const web = (value: unknown): string => (typeof value === 'string' && /^https?:\/\/\S+$/.test(value) ? value.slice(0, 2048) : '');

/** The words a title of a draft begins with on Gitea and Forgejo. */
const WIP = /^\s*(?:\[\s*WIP\s*\]|WIP:)\s*/i;

/** A title without the words that make it a draft (what "Ready for review" writes back). */
export function readyTitle(title: string): string {
  return title.replace(WIP, '');
}

/** A title with them (how a draft is opened where the API has no draft field). */
export function draftTitle(title: string): string {
  return WIP.test(title) ? title : `WIP: ${title}`;
}

function stateOf(r: Json): PullRequest['state'] {
  return r['merged'] === true ? 'merged' : r['state'] === 'closed' ? 'closed' : 'open';
}

const isDraft = (r: Json): boolean => r['draft'] === true || WIP.test(text(r['title'], 256));

/** A pull request's line, as the list of `#` shows it. */
export function forgejoLines(raw: unknown): PullRequestLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: PullRequestLine[] = [];
  for (const item of raw) {
    const r = obj(item);
    const number = Number(r['number']);
    if (!Number.isInteger(number) || number <= 0) continue;
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r), draft: isDraft(r), head: branchName(obj(r['head'])['ref']), base: branchName(obj(r['base'])['ref']), url: web(r['html_url']) });
  }
  return lines;
}

/**
 * A pull request as it stands, from its object, its reviews (`/pulls/{n}/reviews`) and the combined status of its head
 * (`/commits/{sha}/status`); the last two may be missing (an empty list, an empty object).
 */
export function forgejoPullRequestFrom(raw: unknown, reviewsRaw: unknown = [], statusRaw: unknown = {}): PullRequest | null {
  const r = obj(raw);
  const number = Number(r['number']);
  if (!Number.isInteger(number) || number <= 0) return null;
  const reviews = (Array.isArray(reviewsRaw) ? reviewsRaw : [])
    .map(obj)
    .filter((review) => review['state'] === 'APPROVED' || review['state'] === 'REQUEST_CHANGES' || review['state'] === 'COMMENT')
    .map((review) => ({ author: text(obj(review['user'])['login'], 100), state: review['state'] === 'APPROVED' ? ('approved' as const) : review['state'] === 'REQUEST_CHANGES' ? ('changes' as const) : ('commented' as const), body: text(review['body'], 4000) }));
  // What each reviewer last decided stands.
  const last = new Map<string, 'approved' | 'changes'>();
  for (const review of reviews) if (review.state !== 'commented') last.set(review.author, review.state);
  const decided = [...last.values()];
  const review = decided.includes('changes') ? 'changes' : decided.includes('approved') ? 'approved' : null;
  const checks = { passed: 0, failed: 0, running: 0 };
  const failing: PullRequest['failing'] = [];
  for (const status of (Array.isArray(obj(statusRaw)['statuses']) ? (obj(statusRaw)['statuses'] as unknown[]) : []).map(obj)) {
    const state = text(status['status'] ?? status['state'], 20);
    if (state === 'success' || state === 'skipped' || state === 'warning') checks.passed += 1;
    else if (state === 'failure' || state === 'error') {
      checks.failed += 1;
      failing.push({ name: text(status['context'], 200) || 'A check', url: web(status['target_url']) || null });
    } else checks.running += 1;
  }
  return {
    number,
    url: web(r['html_url']),
    title: text(r['title'], 256),
    state: stateOf(r),
    draft: isDraft(r),
    review,
    checks,
    mergeable: typeof r['mergeable'] === 'boolean' ? r['mergeable'] : null,
    reviews,
    failing,
  };
}

/** The comments of one review on lines (`/pulls/{n}/reviews/{id}/comments`): the new side's line where it is given. */
export function forgejoReviewComments(raw: unknown): ReviewComment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(obj)
    .map((c) => {
      const line = Number(c['position'] ?? c['line']);
      return { author: text(obj(c['user'])['login'], 100), path: text(c['path'], 1000), line: Number.isInteger(line) && line > 0 ? line : null, body: text(c['body'], 4000) };
    })
    .filter((c) => c.path !== '' && c.body !== '');
}

/** The ways a repository allows (`/repos/{owner}/{repo}`); what cannot be read is one way: as one commit. */
export function forgejoWays(raw: unknown): MergeWay[] {
  const r = obj(raw);
  const ways: MergeWay[] = [];
  if (r['allow_squash_merge'] === true) ways.push('squash');
  if (r['allow_merge_commits'] === true) ways.push('merge');
  if (r['allow_rebase'] === true) ways.push('rebase');
  return ways.length > 0 ? ways : ['squash'];
}

/** The open issues (`/repos/{o}/{r}/issues?type=issues`). */
export function forgejoIssuesFrom(raw: unknown): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(obj)
    .map((r) => ({ number: Number(r['number']), title: text(r['title'], 256), body: text(r['body'], 20_000), url: web(r['html_url']) }))
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}

/** Whether a remote is on Forgejo or Gitea: Codeberg, or a server whose name says so. */
export function isForgejoRemote(url: string): boolean {
  const host = remoteHost(url);
  return host === 'codeberg.org' || /(^|[.-])(forgejo|gitea)([.-]|$)/.test(host);
}

/** The repository's path on its server (`owner/repo`), from its remote; null when the address says none. */
export function forgejoRepository(url: string): string | null {
  const path = /^[\w.+-]+@[^:/]+:(.+)$/.exec(url)?.[1] ?? (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return '';
    }
  })();
  const parts = path.replace(/^\/+/, '').replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const repo = parts.slice(-2).join('/');
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
}
