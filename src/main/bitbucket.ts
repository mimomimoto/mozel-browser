// A task's pull request on Bitbucket Cloud (decision 0009), through its REST API 2.0 with the key the user entered in
// Settings (kept in the Keychain, main/host-keys.ts): an API token with the Atlassian account's email (Basic), or an
// access token of a repository or workspace (Bearer), as T3 Code takes either. The key goes to api.bitbucket.org only,
// and a redirect is followed only there (main/host-fetch.ts). The repository is said from the remote
// (shared/bitbucket.ts); what the API answers is read as data. Every call is a press of the user's, and landing asks
// first (main/app.ts). Bitbucket's pull requests carry no labels: a rule reads issues elsewhere (Linear).

import { bitbucketLines, bitbucketListQuery, bitbucketMe, bitbucketMentionIssue, bitbucketMentionsFrom, bitbucketOldest, bitbucketPath, bitbucketProblem, bitbucketPullRequestFrom, bitbucketRepository, bitbucketReviewComments, bitbucketStrategy, bitbucketWays, type BitbucketRepository } from '../shared/bitbucket.ts';
import type { Issue } from '../shared/issue-rules.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';
import type { HostCall, HostSend } from './host-fetch.ts';
import type { HostRequests } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

export const BITBUCKET_API = 'https://api.bitbucket.org/2.0';
const NO_KEY = 'Bitbucket needs a key: enter an API token (with your Atlassian email) or an access token in Settings › Agents';

export interface BitbucketDeps {
  /** The user's key, or null when none is kept (throws when the Keychain or a password manager says no). */
  key: () => Promise<{ key: string; email: string | null } | null> | { key: string; email: string | null } | null;
  /** Bitbucket refused the key: one read from a password manager is read again next time. */
  refused?: () => void;
  send: HostSend;
  origin: (folder: string) => Promise<string | null>;
}

type Answer = { ok: true; value: unknown } | { ok: false; message: string };
/** Calls one look starts at most, and pages of activity it reads, as for GitHub's (main/pull-request.ts). */
const MENTIONS_PER_LOOK = 10;
const ACTIVITY_PAGES = 4;

export class BitbucketRequests implements HostRequests {
  private readonly deps: BitbucketDeps;

  constructor(deps: BitbucketDeps) {
    this.deps = deps;
  }

  /** Always: there is no program to be missing, and without a key each call says where to enter one. */
  available(): Promise<boolean> {
    return Promise.resolve(true);
  }

  private async where(folder: string): Promise<BitbucketRepository | null> {
    const origin = await this.deps.origin(folder);
    return origin ? bitbucketRepository(origin) : null;
  }

  /** One call of the API with the key; the answer read as JSON. */
  private async api(method: HostCall['method'], route: string, body?: unknown): Promise<Answer> {
    let kept: Awaited<ReturnType<BitbucketDeps['key']>>;
    try {
      kept = await this.deps.key();
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The key could not be read' };
    }
    if (!kept) return { ok: false, message: NO_KEY };
    const authorization = kept.email ? `Basic ${Buffer.from(`${kept.email}:${kept.key}`).toString('base64')}` : `Bearer ${kept.key}`;
    try {
      const answer = await this.deps.send({ method, url: `${BITBUCKET_API}${route}`, headers: { Authorization: authorization, Accept: 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (answer.status === 401) this.deps.refused?.();
      if (answer.status < 200 || answer.status >= 300) return { ok: false, message: bitbucketProblem(answer.status, answer.text) };
      return { ok: true, value: answer.text.trim() === '' ? null : JSON.parse(answer.text) };
    } catch (error) {
      return { ok: false, message: error instanceof SyntaxError ? 'What Bitbucket answered could not be read' : error instanceof Error ? error.message : 'Bitbucket could not be reached' };
    }
  }

  /**
   * The comments of the key's own user on the repository's pull requests, since a time, that call the handle: each with
   * its pull request and branch. Read from the repository's pull request activity, fifty a page, following its `next`
   * pages on Bitbucket's API only, four at most, and no further once a page reaches back past the rule (the API's
   * document names no order). Nobody else's comment starts anything on this machine.
   */
  async mentions(folder: string, handle: string, since: number): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const user = await this.api('GET', '/user');
    if (!user.ok) return user;
    const me = bitbucketMe(user.value);
    if (me === null) return { ok: false, message: 'Bitbucket did not say whose key this is' };
    const entries: unknown[] = [];
    let route: string | null = `${bitbucketPath(where)}/pullrequests/activity?pagelen=50`;
    for (let page = 0; route !== null && page < ACTIVITY_PAGES; page += 1) {
      const answer = await this.api('GET', route);
      if (!answer.ok) return answer;
      const list = (answer.value as { values?: unknown } | null)?.values;
      if (Array.isArray(list)) entries.push(...(list as unknown[]));
      const next = (answer.value as { next?: unknown } | null)?.next;
      const oldest = bitbucketOldest(answer.value);
      route = typeof next === 'string' && next.startsWith(`${BITBUCKET_API}/`) && (oldest === null || oldest >= since) ? next.slice(BITBUCKET_API.length) : null;
    }
    const list: Issue[] = [];
    for (const call of bitbucketMentionsFrom({ values: entries }, me, handle, since).slice(0, MENTIONS_PER_LOOK)) {
      const pull = await this.api('GET', `${bitbucketPath(where)}/pullrequests/${call.pull}`);
      if (!pull.ok) return pull;
      list.push(bitbucketMentionIssue(pull.value, call, where));
    }
    return { ok: true, list };
  }

  issues(): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    return Promise.resolve({ ok: false, message: 'Bitbucket’s pull requests carry no labels for a rule to read: a rule can read Linear’s issues instead' });
  }

  async list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }> {
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const answer = await this.api('GET', `${bitbucketPath(where)}/pullrequests?${bitbucketListQuery(30)}`);
    return answer.ok ? { ok: true, list: bitbucketLines(answer.value, where) } : answer;
  }

  /** The newest pull request of a branch, as the API gives it, or null; a string says what went wrong. */
  private async newestOf(where: BitbucketRepository, branch: string): Promise<number | null | string> {
    const answer = await this.api('GET', `${bitbucketPath(where)}/pullrequests?${bitbucketListQuery(5, branch)}`);
    if (!answer.ok) return answer.message;
    return bitbucketLines(answer.value, where).find((line) => line.head === branch)?.number ?? null;
  }

  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const number = await this.newestOf(where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    return number === null ? { ok: true, pr: null } : this.read(where, number);
  }

  private async read(where: BitbucketRepository, number: number): Promise<PullRequestResult> {
    const pull = await this.api('GET', `${bitbucketPath(where)}/pullrequests/${number}`);
    if (!pull.ok) return pull;
    const statuses = await this.api('GET', `${bitbucketPath(where)}/pullrequests/${number}/statuses?pagelen=50`);
    return { ok: true, pr: bitbucketPullRequestFrom(pull.value, where, statuses.ok ? statuses.value : { values: [] }) };
  }

  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const made = await this.api('POST', `${bitbucketPath(where)}/pullrequests`, { title: input.title, description: input.body, source: { branch: { name: input.branch } }, destination: { branch: { name: input.base } }, draft: input.draft, close_source_branch: false });
    if (!made.ok) return made;
    const number = Number((made.value as { id?: unknown } | null)?.id);
    return Number.isInteger(number) && number > 0 ? this.read(where, number) : this.of(folder, input.branch);
  }

  /** Another base: a partial PUT (what it does not name stays as it is). */
  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isPlainRef(base)) return { ok: false, message: 'Not a branch' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const number = await this.newestOf(where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    if (number === null) return { ok: true, pr: null };
    const changed = await this.api('PUT', `${bitbucketPath(where)}/pullrequests/${number}`, { destination: { branch: { name: base } } });
    return changed.ok ? this.read(where, number) : changed;
  }

  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    const where = await this.where(folder);
    const now = await this.of(folder, branch);
    if (!where || !now.ok || !now.pr) return now;
    const changed = await this.api('PUT', `${bitbucketPath(where)}/pullrequests/${now.pr.number}`, { draft: false });
    return changed.ok ? this.read(where, now.pr.number) : changed;
  }

  async comments(folder: string, number: number): Promise<ReviewComment[]> {
    const where = await this.where(folder);
    if (!where) return [];
    const answer = await this.api('GET', `${bitbucketPath(where)}/pullrequests/${number}/comments?pagelen=100`);
    return answer.ok ? bitbucketReviewComments(answer.value) : [];
  }

  /** The ways the newest pull request's destination allows; all three when there is none to read. */
  async ways(folder: string): Promise<MergeWay[]> {
    const where = await this.where(folder);
    if (!where) return ['squash'];
    const answer = await this.api('GET', `${bitbucketPath(where)}/pullrequests?state=OPEN&pagelen=1&sort=-updated_on`);
    const newest = answer.ok ? (answer.value as { values?: unknown[] } | null)?.values?.[0] : undefined;
    return bitbucketWays(newest ?? {});
  }

  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Bitbucket' };
    const number = await this.newestOf(where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    if (number === null) return { ok: false, message: 'The branch has no pull request' };
    const pull = await this.api('GET', `${bitbucketPath(where)}/pullrequests/${number}`);
    if (!pull.ok) return pull;
    const merged = await this.api('POST', `${bitbucketPath(where)}/pullrequests/${number}/merge`, { merge_strategy: bitbucketStrategy(way, pull.value), close_source_branch: true });
    return merged.ok ? this.read(where, number) : merged;
  }
}
