// Bitbucket Cloud (decision 0009; T3 Code's `source-control-bitbucket`): what its REST API 2.0 answers, read as data
// in the shapes GitHub's are read into (shared/tasks.ts). Bitbucket has no program of its own for pull requests, so main
// asks the API with the user's key (main/bitbucket.ts). Written from the API's documented shapes (pullrequest,
// participant, commitstatus, pullrequest_comment) and T3 Code's reading of them; not yet read from a real workspace on
// this machine. Pure.

import { mentionWords, type Issue } from './issue-rules.ts';
import type { MergeWay, PullRequest, PullRequestLine, ReviewComment } from './tasks.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');
const branch = (value: unknown): string => {
  const name = text(value, 300);
  return /^[A-Za-z0-9][A-Za-z0-9._/+@-]{0,199}$/.test(name) ? name : '';
};
const https = (value: unknown): string | null => (typeof value === 'string' && /^https:\/\/[^\s]+$/.test(value) ? value.slice(0, 2048) : null);

/** Where a Bitbucket repository is: its workspace and its slug. */
export interface BitbucketRepository {
  workspace: string;
  slug: string;
}

const PART = /^[A-Za-z0-9_.-]{1,100}$/;

/** The repository of a remote on bitbucket.org (https://you@bitbucket.org/w/r.git, git@bitbucket.org:w/r.git, ssh://…); null elsewhere. */
export function bitbucketRepository(url: string): BitbucketRepository | null {
  const trimmed = url.trim();
  let host: string;
  let route: string;
  const scp = /^[\w.+-]+@([^:/]+):(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes('://')) {
    host = scp[1]!;
    route = scp[2]!;
  } else {
    try {
      const parsed = new URL(trimmed);
      host = parsed.hostname;
      route = parsed.pathname;
    } catch {
      return null;
    }
  }
  if (host.toLowerCase() !== 'bitbucket.org' && host.toLowerCase() !== 'www.bitbucket.org') return null;
  const parts = route.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '').split('/');
  if (parts.length !== 2 || !PART.test(parts[0]!) || !PART.test(parts[1]!)) return null;
  return { workspace: parts[0]!, slug: parts[1]! };
}

export function isBitbucketRemote(url: string): boolean {
  return bitbucketRepository(url) !== null;
}

/** The API path of a repository (each part its own segment). */
export function bitbucketPath(where: BitbucketRepository): string {
  return `/repositories/${encodeURIComponent(where.workspace)}/${encodeURIComponent(where.slug)}`;
}

const STATES = ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'] as const;

/** The query of a repository's pull requests, newest change first: every state, and, given a branch, that branch's only. */
export function bitbucketListQuery(size: number, sourceBranch?: string): string {
  const states = STATES.map((state) => `state=${state}`).join('&');
  const filter = sourceBranch === undefined ? '' : `&q=${encodeURIComponent(`source.branch.name = "${sourceBranch.replaceAll('"', '')}" AND (${STATES.map((state) => `state = "${state}"`).join(' OR ')})`)}`;
  return `${states}&pagelen=${size}&sort=-updated_on${filter}`;
}

function stateOf(r: Json): PullRequest['state'] {
  const state = text(r['state'], 20).toUpperCase();
  return state === 'MERGED' ? 'merged' : state === 'DECLINED' || state === 'SUPERSEDED' ? 'closed' : 'open';
}

function pageOf(r: Json, where: BitbucketRepository, number: number): string {
  return https(obj(obj(r['links'])['html'])['href']) ?? `https://bitbucket.org/${encodeURIComponent(where.workspace)}/${encodeURIComponent(where.slug)}/pull-requests/${number}`;
}

const values = (raw: unknown): unknown[] => {
  const list = obj(raw)['values'];
  return Array.isArray(list) ? list : [];
};

/** A comment on a pull request that calls the handle. */
export interface BitbucketMention {
  /** The comment's id: what a rule keeps as seen. */
  id: number;
  pull: number;
  words: string;
  url: string;
}

/** Who the key belongs to, as `GET /user` answers (`account_id`, and the `uuid` an access token's user has too). */
export function bitbucketMe(raw: unknown): { accountId: string; uuid: string } | null {
  const r = obj(raw);
  const accountId = text(r['account_id'], 128);
  const uuid = text(r['uuid'], 64);
  return accountId === '' && uuid === '' ? null : { accountId, uuid };
}

/**
 * The comments that call the handle, by the key's own user since a time, in a page of the repository's pull request
 * activity (`GET /repositories/{workspace}/{repo_slug}/pullrequests/activity`): an entry with a comment carries its id,
 * `content.raw`, `user` (account_id, uuid), `created_on`, `deleted`, its pull request's id and its page (the API's own
 * example, in its OpenAPI document). A deleted comment is never a call. Oldest first.
 */
export function bitbucketMentionsFrom(raw: unknown, me: { accountId: string; uuid: string } | null, handle: string, since: number): BitbucketMention[] {
  if (me === null) return [];
  const found: BitbucketMention[] = [];
  const seen = new Set<number>();
  for (const item of values(raw)) {
    const c = obj(obj(item)['comment']);
    const user = obj(c['user']);
    const mine = (me.accountId !== '' && text(user['account_id'], 128) === me.accountId) || (me.uuid !== '' && text(user['uuid'], 64) === me.uuid);
    if (!mine || c['deleted'] === true) continue;
    const made = Date.parse(text(c['created_on'], 64));
    if (!Number.isFinite(made) || made < since) continue;
    const id = Number(c['id']);
    const pull = Number(obj(c['pullrequest'])['id']);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(pull) || pull <= 0 || seen.has(id)) continue;
    const words = mentionWords(text(obj(c['content'])['raw'], 100_000), handle);
    if (words === null) continue;
    seen.add(id);
    found.push({ id, pull, words, url: https(obj(obj(c['links'])['html'])['href']) ?? '' });
  }
  return found.sort((a, b) => a.id - b.id);
}

/** The pull request a call is on (`GET …/pullrequests/{id}`), with its branch and the call. */
export function bitbucketMentionIssue(raw: unknown, call: BitbucketMention, where: BitbucketRepository): Issue {
  const r = obj(raw);
  return {
    number: call.id,
    name: `#${call.pull}`,
    title: text(r['title'], 256),
    body: text(r['description'], 20_000),
    url: pageOf(r, where, call.pull),
    branch: branch(obj(obj(r['source'])['branch'])['name']) || null,
    words: call.words,
    comment: call.url,
  };
}

/** The oldest time in a page of activity, or null (where to stop reading older pages). */
export function bitbucketOldest(raw: unknown): number | null {
  let oldest: number | null = null;
  for (const item of values(raw)) {
    const entry = obj(item);
    for (const part of Object.values(entry)) {
      const made = Date.parse(text(obj(part)['created_on'], 64) || text(obj(part)['date'], 64));
      if (Number.isFinite(made) && (oldest === null || made < oldest)) oldest = made;
    }
  }
  return oldest;
}

/** A page of `GET …/pullrequests` as the lines `#` offers. */
export function bitbucketLines(raw: unknown, where: BitbucketRepository): PullRequestLine[] {
  const lines: PullRequestLine[] = [];
  for (const item of values(raw)) {
    const r = obj(item);
    const number = Number(r['id']);
    if (!Number.isInteger(number) || number <= 0) continue;
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r), draft: r['draft'] === true, head: branch(obj(obj(r['source'])['branch'])['name']), base: branch(obj(obj(r['destination'])['branch'])['name']), url: pageOf(r, where, number) });
  }
  return lines;
}

/**
 * A pull request as it stands, from `GET …/pullrequests/<id>` and its commit statuses (`…/statuses`). Its participants'
 * marks are its review: approved, or changes requested (Bitbucket's `state`); a participant who only took part is no
 * review. Bitbucket says nothing of conflicts in the object: whether it can merge is not known (null).
 */
export function bitbucketPullRequestFrom(raw: unknown, where: BitbucketRepository, statusesRaw: unknown = { values: [] }): PullRequest | null {
  const r = obj(raw);
  const number = Number(r['id']);
  if (!Number.isInteger(number) || number <= 0) return null;
  const reviews: PullRequest['reviews'] = [];
  for (const participant of (Array.isArray(r['participants']) ? (r['participants'] as unknown[]) : []).map(obj)) {
    const said = text(participant['state'], 40);
    const state = said === 'changes_requested' ? ('changes' as const) : said === 'approved' || participant['approved'] === true ? ('approved' as const) : null;
    if (state === null) continue;
    const user = obj(participant['user']);
    reviews.push({ author: text(user['display_name'], 100) || text(user['nickname'], 100) || 'A reviewer', state, body: '' });
  }
  const review = reviews.some((one) => one.state === 'changes') ? 'changes' : reviews.some((one) => one.state === 'approved') ? 'approved' : null;
  const checks = { passed: 0, failed: 0, running: 0 };
  const failing: PullRequest['failing'] = [];
  for (const status of values(statusesRaw).map(obj)) {
    const state = text(status['state'], 20).toUpperCase();
    if (state === 'SUCCESSFUL') checks.passed += 1;
    else if (state === 'FAILED' || state === 'STOPPED') {
      checks.failed += 1;
      failing.push({ name: text(status['name'], 200) || text(status['key'], 200) || 'A build', url: https(status['url']) });
    } else if (state === 'INPROGRESS') checks.running += 1;
  }
  return { number, url: pageOf(r, where, number), title: text(r['title'], 256), state: stateOf(r), draft: r['draft'] === true, review, checks, mergeable: null, reviews, failing };
}

/** The comments on lines (`GET …/pullrequests/<id>/comments`): those with a place in a file, not deleted. */
export function bitbucketReviewComments(raw: unknown): ReviewComment[] {
  const out: ReviewComment[] = [];
  for (const comment of values(raw).map(obj)) {
    const inline = obj(comment['inline']);
    const path = text(inline['path'], 500);
    if (path === '' || comment['deleted'] === true) continue;
    const line = Number(inline['to'] ?? inline['from']);
    const user = obj(comment['user']);
    out.push({ author: text(user['display_name'], 100) || text(user['nickname'], 100), path, line: Number.isInteger(line) && line > 0 ? line : null, body: text(obj(comment['content'])['raw'], 20_000) });
  }
  return out;
}

/** The ways a pull request may land, from its destination's strategies (`destination.branch.merge_strategies`); all three when it names none. */
export function bitbucketWays(raw: unknown): MergeWay[] {
  const named = obj(obj(obj(raw)['destination'])['branch'])['merge_strategies'];
  if (!Array.isArray(named) || named.length === 0) return ['squash', 'merge', 'rebase'];
  const ways: MergeWay[] = [];
  if (named.includes('squash') || named.includes('squash_fast_forward')) ways.push('squash');
  if (named.includes('merge_commit')) ways.push('merge');
  if (named.includes('rebase_fast_forward') || named.includes('rebase_merge')) ways.push('rebase');
  return ways.length > 0 ? ways : ['squash'];
}

/** Bitbucket's strategy for a way, among those its destination allows (the plain one first, as T3 Code sends). */
export function bitbucketStrategy(way: MergeWay, raw: unknown): string {
  const named = obj(obj(obj(raw)['destination'])['branch'])['merge_strategies'];
  const allowed = Array.isArray(named) ? named.filter((one): one is string => typeof one === 'string') : [];
  const prefer: Record<MergeWay, string[]> = { squash: ['squash', 'squash_fast_forward'], merge: ['merge_commit'], rebase: ['rebase_fast_forward', 'rebase_merge'] };
  return prefer[way].find((one) => allowed.includes(one)) ?? prefer[way][0]!;
}

/** What Bitbucket said went wrong (`{"error": {"message": …}}`), or a sentence of Mozel's for its status. */
export function bitbucketProblem(status: number, body: string): string {
  if (status === 401) return 'Bitbucket refused the key: enter it again in Settings › Agents (an API token goes with your Atlassian email)';
  if (status === 403) return 'Bitbucket refused: the key may not do this (its scopes)';
  if (status === 404) return 'Bitbucket has no such repository or pull request, or the key cannot see it';
  if (status === 429) return 'Bitbucket asks to wait: too many requests for now';
  try {
    const said = text(obj(obj(JSON.parse(body) as unknown)['error'])['message'], 300);
    if (said !== '') return `Bitbucket: ${said}`;
  } catch {
    // Not JSON: Mozel's own sentence.
  }
  return `Bitbucket answered ${status}`;
}
