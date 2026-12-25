// A task's pull request on Forgejo or Gitea, through the user's own `tea` program, signed in by the user (`tea login
// add`). As for GitHub and GitLab, Mozel keeps no token and talks to no host itself. It calls the server's API through
// `tea api` with the login whose server the repository's remote is on. The program runs with an argument list (no
// shell), a body goes on stdin, and its output is parsed as data (shared/forgejo.ts). tea reports an HTTP failure with
// exit code 0, so the status line it prints with `--include` decides. Every call follows a user press, and merging asks
// first (main/app.ts).

import { draftTitle, forgejoIssuesFrom, forgejoLines, forgejoPullRequestFrom, forgejoRepository, forgejoReviewComments, forgejoWays, readyTitle } from '../shared/forgejo.ts';
import type { Issue } from '../shared/issues.ts';
import { remoteHost } from '../shared/repos.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';
import { runWithInput, type ProgramRun, type RunWithInput } from './host-program.ts';
import type { HostRequests, Listed } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

interface ForgejoDeps {
  /** The `tea` program on the user's path, or null. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  /** The origin remote of the folder's repository, or null. */
  origin: (folder: string) => Promise<string | null>;
  /** Runs the program (tests pass their own): its output and exit code. */
  run?: RunWithInput;
}

const TIMEOUT_MS = 60_000;
const NOT_THERE = 'The program tea is not there: Forgejo and Gitea are reached through it (tea login add)';

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

export class ForgejoRequests implements HostRequests {
  private readonly deps: ForgejoDeps;

  constructor(deps: ForgejoDeps) {
    this.deps = deps;
  }

  async available(): Promise<boolean> {
    return (await this.deps.program()) !== null;
  }

  private async tea(args: string[], cwd: string, input: string | null = null): Promise<ProgramRun | null> {
    const program = await this.deps.program();
    if (!program) return null;
    const env = { ...(await this.deps.environment()), NO_COLOR: '1', CLICOLOR: '0' };
    return (this.deps.run ?? runWithInput(TIMEOUT_MS))(program, args, { cwd, env, input });
  }

  /** The server and login for a folder's repository: the login whose server its remote is on. */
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

  /** One API call through tea; the body parsed as JSON. */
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
    // With --include the head comes first: the body follows the blank line when tea prints both on one stream.
    const out = result.stdout.includes('\r\n\r\n') && /^HTTP\//.test(result.stdout) ? result.stdout.slice(result.stdout.indexOf('\r\n\r\n') + 4) : /^HTTP\//.test(result.stdout) ? result.stdout.slice(result.stdout.indexOf('\n\n') + 2) : result.stdout;
    try {
      return { ok: true, value: out.trim() === '' ? null : JSON.parse(out) };
    } catch {
      return { ok: false, message: 'What the server answered could not be read' };
    }
  }

  async issues(folder: string): Promise<Listed<Issue>> {
    const answer = await this.api(folder, 'GET', 'repos/{repo}/issues?state=open&type=issues&limit=30');
    return answer.ok ? { ok: true, list: forgejoIssuesFrom(answer.value) } : answer;
  }

  async list(folder: string): Promise<Listed<PullRequestLine>> {
    const answer = await this.api(folder, 'GET', 'repos/{repo}/pulls?state=all&sort=recentupdate&limit=30');
    return answer.ok ? { ok: true, list: forgejoLines(answer.value) } : answer;
  }

  /** The number of a branch's newest pull request, or null. */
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

  /** Marks it ready: its title without the draft prefix. */
  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    const now = await this.of(folder, branch);
    if (!now.ok || !now.pr) return now;
    const changed = await this.api(folder, 'PATCH', `repos/{repo}/pulls/${now.pr.number}`, { title: readyTitle(now.pr.title) });
    return changed.ok ? this.read(folder, now.pr.number) : changed;
  }

  /** Reviewers' line comments, review by review (ten reviews at most). */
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
