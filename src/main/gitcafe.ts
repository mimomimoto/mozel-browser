// A task's pull request on GitCafe (decision 0009), through its API (https://git.cafe/api) with the token the user
// entered in Settings (kept in the Keychain, main/host-keys.ts), as a bearer token to GitCafe's own hosts only; a
// redirect is followed only there (main/host-fetch.ts). GitCafe fences every change on the version it last showed
// (`expectedVersion`), and a merge on the commits it names: each change reads the pull request first, as T3 Code does.
// What it answers is read as data (shared/gitcafe.ts). Every call is a press of the user's, and landing asks first
// (main/app.ts).

import { randomUUID } from 'node:crypto';
import { gitCafeIssues, gitCafeLines, gitCafePath, gitCafeProblem, gitCafePullRequestFrom, gitCafeRepository, gitCafeReviewComments, gitCafeWays, type GitCafeRepository } from '../shared/gitcafe.ts';
import type { Issue, IssueKind } from '../shared/issue-rules.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';
import type { HostCall, HostSend } from './host-fetch.ts';
import type { HostRequests } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

const NO_KEY = 'GitCafe needs a token: enter it in Settings › Agents';

export interface GitCafeDeps {
  /** The user's token, or null when none is kept (throws when the Keychain or a password manager says no). */
  key: () => Promise<{ key: string } | null> | { key: string } | null;
  /** GitCafe refused the token: one read from a password manager is read again next time. */
  refused?: () => void;
  send: HostSend;
  origin: (folder: string) => Promise<string | null>;
}

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

/** What a change is fenced on: the version GitCafe last showed, and the commits a merge names. */
interface Pull {
  version: number;
  state: string;
  headOid: string | null;
  targetBranch: string;
  mergeRoute: string | null;
  observedBaseOid: string | null;
}

const OID = /^[0-9a-f]{40}$/;

export class GitCafeRequests implements HostRequests {
  private readonly deps: GitCafeDeps;

  constructor(deps: GitCafeDeps) {
    this.deps = deps;
  }

  /** Always: there is no program to be missing, and without a token each call says where to enter one. */
  available(): Promise<boolean> {
    return Promise.resolve(true);
  }

  private async where(folder: string): Promise<GitCafeRepository | null> {
    const origin = await this.deps.origin(folder);
    return origin ? gitCafeRepository(origin) : null;
  }

  private async api(where: GitCafeRepository, method: HostCall['method'], route: string, body?: unknown): Promise<Answer> {
    let kept: Awaited<ReturnType<GitCafeDeps['key']>>;
    try {
      kept = await this.deps.key();
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The token could not be read' };
    }
    if (!kept) return { ok: false, message: NO_KEY };
    try {
      const answer = await this.deps.send({ method, url: `https://${where.host}/api${route}`, headers: { Authorization: `Bearer ${kept.key}`, Accept: 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (answer.status === 401) this.deps.refused?.();
      if (answer.status < 200 || answer.status >= 300) return { ok: false, message: gitCafeProblem(answer.status, answer.text) };
      return { ok: true, value: answer.text.trim() === '' ? null : JSON.parse(answer.text) };
    } catch (error) {
      return { ok: false, message: error instanceof SyntaxError ? 'What GitCafe answered could not be read' : error instanceof Error ? error.message : 'GitCafe could not be reached' };
    }
  }

  /** The open issues with a label (GitCafe's default without a state filter); a rule on its pull requests is not built. */
  async issues(folder: string, label: string, kind: IssueKind = 'issue'): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    if (kind === 'pull') return { ok: false, message: 'A rule reads GitCafe’s issues; its pull requests by label are not built yet' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on GitCafe' };
    const answer = await this.api(where, 'GET', `${gitCafePath(where)}/issues/?${label ? `label=${encodeURIComponent(label)}&` : ''}limit=30`);
    return answer.ok ? { ok: true, list: gitCafeIssues(answer.value, where) } : answer;
  }

  async list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }> {
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on GitCafe' };
    const answer = await this.api(where, 'GET', `${gitCafePath(where)}/pulls?limit=30&sort=newest`);
    return answer.ok ? { ok: true, list: gitCafeLines(answer.value, where) } : answer;
  }

  private async newestOf(where: GitCafeRepository, branch: string): Promise<number | null | string> {
    const answer = await this.api(where, 'GET', `${gitCafePath(where)}/pulls?sourceBranches=${encodeURIComponent(JSON.stringify([branch]))}&limit=5&sort=newest`);
    if (!answer.ok) return answer.message;
    return gitCafeLines(answer.value, where).find((line) => line.head === branch)?.number ?? null;
  }

  /** What a change is fenced on, read now. */
  private async pull(where: GitCafeRepository, number: number): Promise<Pull | string> {
    const answer = await this.api(where, 'GET', `${gitCafePath(where)}/pulls/${number}`);
    if (!answer.ok) return answer.message;
    const r = (answer.value ?? {}) as Record<string, unknown>;
    if (typeof r['version'] !== 'number') return 'GitCafe did not say the pull request’s version';
    const oid = (value: unknown): string | null => (typeof value === 'string' && OID.test(value) ? value : null);
    return { version: r['version'], state: typeof r['state'] === 'string' ? r['state'] : '', headOid: oid(r['headOid']), targetBranch: typeof r['targetBranch'] === 'string' ? r['targetBranch'] : '', mergeRoute: typeof r['mergeRoute'] === 'string' ? r['mergeRoute'] : null, observedBaseOid: oid(r['observedBaseOid']) };
  }

  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on GitCafe' };
    const number = await this.newestOf(where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    return number === null ? { ok: true, pr: null } : this.read(where, number);
  }

  private async read(where: GitCafeRepository, number: number): Promise<PullRequestResult> {
    const base = `${gitCafePath(where)}/pulls/${number}`;
    const pull = await this.api(where, 'GET', base);
    if (!pull.ok) return pull;
    const status = await this.api(where, 'GET', `${base}/status`);
    const reviews = await this.api(where, 'GET', `${base}/reviews?limit=100`);
    return { ok: true, pr: gitCafePullRequestFrom(pull.value, where, status.ok ? status.value : {}, reviews.ok ? reviews.value : { items: [] }) };
  }

  /** GitCafe names the head by its repository's id: that is read first. A draft is made one by a second call, as its API has it. */
  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on GitCafe' };
    const repository = await this.api(where, 'GET', gitCafePath(where));
    if (!repository.ok) return repository;
    const id = (repository.value as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || id === '') return { ok: false, message: 'GitCafe did not say the repository’s id' };
    const made = await this.api(where, 'POST', `${gitCafePath(where)}/pulls`, { repo: id, source: input.branch, target: input.base, title: input.title, ...(input.body.trim() === '' ? {} : { description: input.body }) });
    if (!made.ok) return made;
    const number = Number((made.value as { number?: unknown } | null)?.number);
    if (!Number.isInteger(number) || number <= 0) return this.of(folder, input.branch);
    if (input.draft) {
      const now = await this.pull(where, number);
      if (typeof now !== 'string') await this.api(where, 'POST', `${gitCafePath(where)}/pulls/${number}/draft`, { expectedVersion: now.version });
    }
    return this.read(where, number);
  }

  /** Points the pull request at another base: `PATCH` with `targetBranch`, fenced on the version GitCafe last showed. */
  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isPlainRef(base)) return { ok: false, message: 'Not a branch name' };
    const where = await this.where(folder);
    const now = await this.of(folder, branch);
    if (!where || !now.ok || !now.pr) return now;
    const pull = await this.pull(where, now.pr.number);
    if (typeof pull === 'string') return { ok: false, message: pull };
    const changed = await this.api(where, 'PATCH', `${gitCafePath(where)}/pulls/${now.pr.number}`, { expectedVersion: pull.version, targetBranch: base });
    return changed.ok ? this.read(where, now.pr.number) : changed;
  }

  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    const where = await this.where(folder);
    const now = await this.of(folder, branch);
    if (!where || !now.ok || !now.pr) return now;
    const pull = await this.pull(where, now.pr.number);
    if (typeof pull === 'string') return { ok: false, message: pull };
    const changed = await this.api(where, 'POST', `${gitCafePath(where)}/pulls/${now.pr.number}/ready`, { expectedVersion: pull.version });
    return changed.ok ? this.read(where, now.pr.number) : changed;
  }

  async comments(folder: string, number: number): Promise<ReviewComment[]> {
    const where = await this.where(folder);
    if (!where) return [];
    const answer = await this.api(where, 'GET', `${gitCafePath(where)}/pulls/${number}/comments?limit=100`);
    return answer.ok ? gitCafeReviewComments(answer.value) : [];
  }

  /** Without a pull request to ask about, the three GitCafe has; the one that lands says what its status allows. */
  ways(): Promise<MergeWay[]> {
    return Promise.resolve(gitCafeWays(null));
  }

  /**
   * Lands it: fenced on its version, its head and its base (the target branch's commit now, or, for a pull request
   * GitCafe routes to GitHub, the base it last saw), with an id of its own so that a repeated call is one merge.
   */
  async land(folder: string, branch: string, way: MergeWay = 'merge'): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on GitCafe' };
    const number = await this.newestOf(where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    if (number === null) return { ok: false, message: 'The branch has no pull request' };
    const pull = await this.pull(where, number);
    if (typeof pull === 'string') return { ok: false, message: pull };
    if (pull.state === 'merged') return this.read(where, number);
    if (pull.mergeRoute === 'unsupported') return { ok: false, message: 'GitCafe has no way to merge this pull request' };
    let baseOid = pull.observedBaseOid;
    if (pull.mergeRoute !== 'provider') {
      if (!isPlainRef(pull.targetBranch)) return { ok: false, message: 'GitCafe did not say the pull request’s base' };
      const commit = await this.api(where, 'GET', `${gitCafePath(where)}/commit?ref=${encodeURIComponent(`refs/heads/${pull.targetBranch}`)}`);
      const oid = commit.ok ? (commit.value as { oid?: unknown } | null)?.oid : null;
      baseOid = typeof oid === 'string' && OID.test(oid) ? oid : null;
    }
    if (pull.headOid === null || baseOid === null) return { ok: false, message: 'GitCafe has not said the pull request’s head and base yet: look again in a moment' };
    const merged = await this.api(where, 'POST', `${gitCafePath(where)}/pulls/${number}/merge`, { requestId: randomUUID(), expectedVersion: pull.version, headOid: pull.headOid, baseOid, strategy: way });
    if (!merged.ok) return merged;
    const outcome = (merged.value ?? {}) as { state?: unknown; reason?: unknown };
    if (outcome.state === 'failed') return { ok: false, message: typeof outcome.reason === 'string' && outcome.reason !== '' ? `GitCafe could not merge it: ${outcome.reason.slice(0, 300)}` : 'GitCafe could not merge it' };
    return this.read(where, number);
  }
}
