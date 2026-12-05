// A task's pull request on Forgejo or Gitea (decision 0009), through Gitea's own program: `tea`, the user's, signed
// in by the user (`tea login add`). As for GitHub and GitLab: Mozel keeps no token and speaks to no host itself. It asks
// the server's API through `tea api` (as T3 Code does, packages/source-control-forgejo/src/server/ForgejoCli.ts), with
// the login whose server the repository's remote is on; the program runs with its arguments as a list (no shell), a
// body goes on its input, and what it prints is read as data (shared/forgejo.ts). tea says an HTTP failure with exit
// code 0: the status line it prints with `--include` decides. Every call is a press of the user's, and landing asks
// first (main/app.ts).

import { spawn } from 'node:child_process';
import { draftTitle, forgejoIssuesFrom, forgejoLines, forgejoMentionIssue, forgejoMentionsFrom, forgejoPullRequestFrom, forgejoRepository, forgejoReviewComments, forgejoWays, readyTitle, remoteHost } from '../shared/forgejo.ts';
import type { Issue, IssueKind } from '../shared/issue-rules.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';
import type { HostRequests } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

export interface ForgejoDeps {
  /** Gitea's program on the user's path, or null. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  /** The folder's repository's origin, or null. */
  origin: (folder: string) => Promise<string | null>;
  /** Runs the program (tests give their own): what it printed, and how it ended. */
  run?: (program: string, args: string[], options: { cwd: string; env: Record<string, string>; input: string | null }) => Promise<{ code: number; stdout: string; stderr: string }>;
}

const TIMEOUT_MS = 60_000;
const NOT_THERE = 'The program tea is not there: Forgejo and Gitea are reached through it (tea login add)';

const runFile: NonNullable<ForgejoDeps['run']> = (program, args, options) =>
  new Promise((resolve) => {
    const child = spawn(program, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 4_000_000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 200_000) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(options.input ?? '');
  });

/** What the server answered, and the count of all its items where it says one (`X-Total-Count`). */
type Answer = { ok: true; value: unknown; total?: number | null } | { ok: false; message: string };
/** Calls one look starts at most, as for GitHub's (main/pull-request.ts). */
const MENTIONS_PER_LOOK = 10;

export class ForgejoRequests implements HostRequests {
  private readonly deps: ForgejoDeps;

  constructor(deps: ForgejoDeps) {
    this.deps = deps;
  }

  async available(): Promise<boolean> {
    return (await this.deps.program()) !== null;
  }

  private async tea(args: string[], cwd: string, input: string | null = null): Promise<{ code: number; stdout: string; stderr: string } | null> {
    const program = await this.deps.program();
    if (!program) return null;
    const env = { ...(await this.deps.environment()), NO_COLOR: '1', CLICOLOR: '0' };
    return (this.deps.run ?? runFile)(program, args, { cwd, env, input });
  }

  /** The server and the login for a folder's repository: the login whose server its remote is on. */
  private async where(folder: string): Promise<{ login: string; base: string; repo: string } | string> {
    const origin = await this.deps.origin(folder);
    const repo = origin ? forgejoRepository(origin) : null;
    if (!origin || !repo) return 'The repository has no remote on a Forgejo or Gitea server';
    const listed = await this.tea(['login', 'list', '--output', 'json'], folder);
    if (!listed) return NOT_THERE;
    let logins: Array<Record<string, unknown>>;
    try {
      const parsed = JSON.parse(listed.stdout) as unknown;
      logins = Array.isArray(parsed) ? parsed.filter((one): one is Record<string, unknown> => one !== null && typeof one === 'object') : [];
    } catch {
      return 'tea could not say its logins';
    }
    const host = remoteHost(origin);
    const login = logins.find((one) => typeof one['url'] === 'string' && remoteHost(one['url']) === host);
    if (!login || typeof login['name'] !== 'string' || typeof login['url'] !== 'string') return `tea has no login for ${host}: sign in with tea login add`;
    return { login: login['name'], base: login['url'].replace(/\/+$/, ''), repo };
  }

  /** One call of the server's API, as tea makes it; the answer's body read as JSON. */
  private async api(folder: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Answer> {
    const at = await this.where(folder);
    if (typeof at === 'string') return { ok: false, message: at };
    const route = path.replace('{repo}', at.repo.split('/').map(encodeURIComponent).join('/'));
    const result = await this.tea(['api', '--include', '--login', at.login, '--method', method, ...(body === undefined ? [] : ['--data', '@-']), `${at.base}/api/v1/${route}`], folder, body === undefined ? null : JSON.stringify(body));
    if (!result) return { ok: false, message: NOT_THERE };
    const status = Number(/^HTTP\/\S+ (\d{3})/m.exec(result.stderr)?.[1] ?? /^HTTP\/\S+ (\d{3})/m.exec(result.stdout)?.[1]);
    if (!status || status >= 400 || result.code !== 0) {
      const said = status === 401 || status === 403 ? 'The server refused: check tea login and what it may do' : status === 404 ? 'The server has no such repository or pull request' : (result.stderr.trim().split('\n').at(-1) ?? '').slice(0, 300) || 'The server did not answer';
      return { ok: false, message: said };
    }
    // With --include the head comes first: the body is what follows the blank line, where tea prints both on one stream.
    const out = result.stdout.includes('\r\n\r\n') && /^HTTP\//.test(result.stdout) ? result.stdout.slice(result.stdout.indexOf('\r\n\r\n') + 4) : /^HTTP\//.test(result.stdout) ? result.stdout.slice(result.stdout.indexOf('\n\n') + 2) : result.stdout;
    const head = /^HTTP\//.test(result.stdout) ? result.stdout.slice(0, result.stdout.length - out.length) : result.stderr;
    const total = Number(/^x-total-count:\s*(\d+)\s*$/im.exec(head)?.[1]);
    try {
      return { ok: true, value: out.trim() === '' ? null : JSON.parse(out), total: Number.isSafeInteger(total) ? total : null };
    } catch {
      return { ok: false, message: 'What the server answered could not be read' };
    }
  }

  /**
   * The comments of the user's own (the login tea's login belongs to) on the issues and pull requests of the repository a
   * folder is in, since a time, that call the handle: each with its issue (and a pull request's branch). Gitea lists a
   * repository's comments oldest first, fifty a page at most (its source: `FindComments`, `MaxResponseItems`), and says
   * how many there are (`X-Total-Count`): the newest hundred are the last two pages. Nobody else's comment starts
   * anything on this machine.
   */
  async mentions(folder: string, handle: string, since: number): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    const user = await this.api(folder, 'GET', 'user');
    if (!user.ok) return user;
    const named = (user.value as Record<string, unknown> | null)?.['login'];
    const me = typeof named === 'string' ? named : '';
    if (me === '') return { ok: false, message: 'tea did not say who is signed in' };
    const from = encodeURIComponent(new Date(Math.max(0, since)).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    const page = (n: number): Promise<Answer> => this.api(folder, 'GET', `repos/{repo}/issues/comments?since=${from}&limit=50&page=${n}`);
    const first = await page(1);
    if (!first.ok) return first;
    let comments: unknown[] = Array.isArray(first.value) ? first.value : [];
    const size = comments.length;
    if (size > 0 && typeof first.total === 'number' && first.total > size) {
      const last = Math.ceil(first.total / size);
      comments = [];
      for (const n of [last - 1, last]) {
        const one = n === 1 ? first : await page(n);
        if (!one.ok) return one;
        if (Array.isArray(one.value)) comments.push(...(one.value as unknown[]));
      }
    }
    const list: Issue[] = [];
    for (const call of forgejoMentionsFrom(comments, me, handle, since).slice(0, MENTIONS_PER_LOOK)) {
      const one = await this.api(folder, 'GET', `repos/{repo}/${call.pull ? 'pulls' : 'issues'}/${call.index}`);
      if (!one.ok) return one;
      list.push(forgejoMentionIssue(one.value, call));
    }
    return { ok: true, list };
  }

  async issues(folder: string, label: string, kind: IssueKind = 'issue'): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    const answer = kind === 'pull' ? await this.api(folder, 'GET', 'repos/{repo}/pulls?state=open&limit=50') : await this.api(folder, 'GET', `repos/{repo}/issues?state=open&type=issues&limit=30${label ? `&labels=${encodeURIComponent(label)}` : ''}`);
    return answer.ok ? { ok: true, list: forgejoIssuesFrom(answer.value, kind, label) } : answer;
  }

  async list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }> {
    const answer = await this.api(folder, 'GET', 'repos/{repo}/pulls?state=all&sort=recentupdate&limit=30');
    return answer.ok ? { ok: true, list: forgejoLines(answer.value) } : answer;
  }

  /** The number of a branch's pull request (the newest), or null. */
  private async numberOf(folder: string, branch: string): Promise<number | null | string> {
    const answer = await this.api(folder, 'GET', 'repos/{repo}/pulls?state=all&sort=recentupdate&limit=50');
    if (!answer.ok) return answer.message;
    return forgejoLines(answer.value).find((line) => line.head === branch)?.number ?? null;
  }

  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const number = await this.numberOf(folder, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    return number === null ? { ok: true, pr: null } : this.read(folder, number);
  }

  /** A pull request as it stands: its object, its reviews and its head's checks. */
  private async read(folder: string, number: number): Promise<PullRequestResult> {
    const pull = await this.api(folder, 'GET', `repos/{repo}/pulls/${number}`);
    if (!pull.ok) return pull;
    const reviews = await this.api(folder, 'GET', `repos/{repo}/pulls/${number}/reviews`);
    const sha = (pull.value as { head?: { sha?: unknown } } | null)?.head?.sha;
    const status = typeof sha === 'string' && /^[0-9a-f]{40,64}$/.test(sha) ? await this.api(folder, 'GET', `repos/{repo}/commits/${sha}/status`) : null;
    return { ok: true, pr: forgejoPullRequestFrom(pull.value, reviews.ok ? reviews.value : [], status?.ok ? status.value : {}) };
  }

  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a branch of a task' };
    const made = await this.api(folder, 'POST', 'repos/{repo}/pulls', { title: input.draft ? draftTitle(input.title) : input.title, body: input.body, base: input.base, head: input.branch });
    if (!made.ok) return made;
    return this.of(folder, input.branch);
  }

  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isPlainRef(base)) return { ok: false, message: 'Not a branch' };
    const number = await this.numberOf(folder, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    if (number === null) return { ok: true, pr: null };
    const changed = await this.api(folder, 'PATCH', `repos/{repo}/pulls/${number}`, { base });
    return changed.ok ? this.read(folder, number) : changed;
  }

  /** Out of draft: its title without the words that made it one. */
  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    const now = await this.of(folder, branch);
    if (!now.ok || !now.pr) return now;
    const changed = await this.api(folder, 'PATCH', `repos/{repo}/pulls/${now.pr.number}`, { title: readyTitle(now.pr.title) });
    return changed.ok ? this.read(folder, now.pr.number) : changed;
  }

  /** What reviewers wrote on lines, review by review (ten reviews at most). */
  async comments(folder: string, number: number): Promise<ReviewComment[]> {
    const reviews = await this.api(folder, 'GET', `repos/{repo}/pulls/${number}/reviews`);
    if (!reviews.ok || !Array.isArray(reviews.value)) return [];
    const out: ReviewComment[] = [];
    for (const review of reviews.value.slice(-10) as Array<{ id?: unknown }>) {
      if (typeof review.id !== 'number') continue;
      const comments = await this.api(folder, 'GET', `repos/{repo}/pulls/${number}/reviews/${review.id}/comments`);
      if (comments.ok) out.push(...forgejoReviewComments(comments.value));
    }
    return out;
  }

  async ways(folder: string): Promise<MergeWay[]> {
    const repo = await this.api(folder, 'GET', 'repos/{repo}');
    return repo.ok ? forgejoWays(repo.value) : ['squash'];
  }

  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    const now = await this.of(folder, branch);
    if (!now.ok || !now.pr) return now.ok ? { ok: false, message: 'The branch has no pull request' } : now;
    const merged = await this.api(folder, 'POST', `repos/{repo}/pulls/${now.pr.number}/merge`, { Do: way, delete_branch_after_merge: true });
    return merged.ok ? this.read(folder, now.pr.number) : merged;
  }
}
