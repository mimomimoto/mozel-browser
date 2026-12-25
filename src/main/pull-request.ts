// A task's pull request, through GitHub's `gh`, installed and signed in by the user. Mozel keeps no token and talks to
// no host itself: it runs gh in the task's folder with arguments as a list (no shell), in the environment agents start
// in, and parses its output as data (shared/tasks.ts `pullRequestFrom`).
//
// This file is GitHub's; other hosts have their own files (gitlab.ts). Nothing here runs by itself: every call follows a
// user action in the review, and merging on the host asks first (app.ts).

import { newCommentArgs, replyArgs, RESOLVE_MUTATION, reviewThreadsFrom, THREAD_ID, THREADS_QUERY, UNRESOLVE_MUTATION, type NewComment, type ReviewThread } from '../shared/review-threads.ts';
import { issuesFrom, type Issue } from '../shared/issues.ts';
import { lastLine, runProgram, type ProgramRun } from './host-program.ts';
import type { Listed } from './hosts.ts';
import { inboxOrder, isPlainRef, isTaskBranch, mergeWaysFrom, pullRequestFrom, pullRequestLines, reviewCommentsFrom, type InboxLine, type MergeWay, type PullRequest, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';

export type PullRequestResult = { ok: true; pr: PullRequest | null } | { ok: false; message: string };

interface Deps {
  /** The host's CLI on the user's PATH, or null. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
}

/** The fields requested when reading a pull request: the ones `pullRequestFrom` reads. */
const FIELDS = 'number,url,title,state,isDraft,reviewDecision,mergeable,statusCheckRollup,reviews';
const TIMEOUT_MS = 60_000;
const NOT_THERE = 'The program gh is not there';

export class PullRequests {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  async available(): Promise<boolean> {
    return (await this.deps.program()) !== null;
  }

  private async run(args: string[], cwd: string): Promise<ProgramRun | null> {
    const program = await this.deps.program();
    if (!program) return null;
    // Never prompt on a missing terminal, no colours, no update notice.
    const env = { ...(await this.deps.environment()), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', CLICOLOR: '0' };
    return runProgram(program, args, { cwd, env }, TIMEOUT_MS);
  }

  /** The open issues of the folder's repository. */
  async issues(folder: string): Promise<Listed<Issue>> {
    const unread = 'The issues could not be read';
    const result = await this.run(['issue', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,body,url'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, unread) };
    try {
      return { ok: true, list: issuesFrom(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: unread };
    }
  }

  /**
   * The open pull requests of the folder's repository, by anyone, with their authors and review decisions; those whose
   * review is requested of the user (`review-requested:@me`) are marked and listed first.
   */
  async inbox(folder: string): Promise<Listed<InboxLine>> {
    const result = await this.run(['pr', 'list', '--state', 'open', '--limit', '50', '--json', 'number,title,state,isDraft,headRefName,baseRefName,url,author,reviewDecision'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The pull requests could not be read') };
    let list: PullRequestLine[];
    try {
      list = pullRequestLines(JSON.parse(result.stdout));
    } catch {
      return { ok: false, message: 'What the program printed could not be read' };
    }
    const asked = await this.run(['pr', 'list', '--state', 'open', '--limit', '50', '--search', 'review-requested:@me', '--json', 'number'], folder);
    // Those whose review is requested of the user; when the host cannot say, none is marked.
    let mine = new Set<number>();
    try {
      const raw: unknown = asked && asked.code === 0 ? JSON.parse(asked.stdout) : [];
      if (Array.isArray(raw)) mine = new Set(raw.map((one) => (one as { number?: unknown } | null)?.number).filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0));
    } catch {
      mine = new Set();
    }
    return { ok: true, list: inboxOrder(list.map((line) => ({ ...line, askedOfMe: mine.has(line.number) }))) };
  }

  /** The pull requests of the folder's repository, newest first (what a conversation's `#` offers). */
  async list(folder: string): Promise<Listed<PullRequestLine>> {
    const result = await this.run(['pr', 'list', '--state', 'all', '--limit', '30', '--json', 'number,title,state,isDraft,headRefName,baseRefName,url'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The pull requests could not be read') };
    try {
      return { ok: true, list: pullRequestLines(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: 'What the program printed could not be read' };
    }
  }

  /** The branch's pull request as it is now; null when the branch has none. */
  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['pr', 'view', branch, '--json', FIELDS], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) {
      // "No pull request found" is an answer, not an error.
      if (/no pull requests? found/i.test(result.stderr)) return { ok: true, pr: null };
      return { ok: false, message: lastLine(result, 'The pull request could not be read') };
    }
    try {
      return { ok: true, pr: pullRequestFrom(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: 'What the program printed could not be read' };
    }
  }

  /** Opens a pull request for a branch that is on the remote. */
  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a name Mozel can pass on' };
    const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 256);
    if (title === '') return { ok: false, message: 'A pull request needs a title' };
    // Each value is joined to its flag in one argument, so a title that starts with a dash stays a title.
    const args = ['pr', 'create', `--title=${title}`, `--body=${input.body.slice(0, 60_000)}`, `--base=${input.base}`, `--head=${input.branch}`, ...(input.draft ? ['--draft'] : [])];
    const result = await this.run(args, folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The pull request could not be opened') };
    return this.of(folder, input.branch);
  }

  /** Points a pull request at another base (a stacked task's, once the task below has merged). */
  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch) || !isPlainRef(base)) return { ok: false, message: 'Not a name Mozel can pass on' };
    const result = await this.run(['pr', 'edit', branch, `--base=${base}`], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The pull request could not be pointed elsewhere') };
    return this.of(folder, branch);
  }

  /** Marks a draft ready for review. */
  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['pr', 'ready', branch], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'It could not be marked ready') };
    return this.of(folder, branch);
  }

  /** Review comments on lines of the change (fetched only on a user action); empty when they cannot be read. */
  async comments(folder: string, number: number): Promise<ReviewComment[]> {
    if (!Number.isInteger(number) || number <= 0) return [];
    const result = await this.run(['api', `repos/{owner}/{repo}/pulls/${number}/comments`], folder);
    if (!result || result.code !== 0) return [];
    try {
      return reviewCommentsFrom(JSON.parse(result.stdout));
    } catch {
      return [];
    }
  }

  /**
   * A pull request's review threads on lines of its change, and its head (fetched only on a user action). Uses GitHub's
   * GraphQL, with gh filling in the folder's repository.
   */
  async threads(folder: string, number: number): Promise<{ ok: true; head: string | null; threads: ReviewThread[] } | { ok: false; message: string }> {
    if (!Number.isInteger(number) || number <= 0) return { ok: false, message: 'Not a pull request' };
    const result = await this.run(['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${THREADS_QUERY}`], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'Its review threads could not be read') };
    try {
      return { ok: true, ...reviewThreadsFrom(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: 'Its review threads could not be read' };
    }
  }

  /** Writes a comment on lines of the change, on the head as the host has it now (a user action, confirmed first). */
  async comment(folder: string, number: number, comment: NewComment): Promise<{ ok: boolean; message: string }> {
    const read = await this.threads(folder, number);
    if (!read.ok) return read;
    if (!read.head) return { ok: false, message: 'Its head could not be read' };
    const result = await this.run(newCommentArgs(number, read.head, comment), folder);
    if (!result) return { ok: false, message: NOT_THERE };
    return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: lastLine(result, 'The comment could not be written') };
  }

  /** Replies to a comment in a thread. */
  async reply(folder: string, number: number, commentId: number, body: string): Promise<{ ok: boolean; message: string }> {
    if (!Number.isInteger(number) || number <= 0 || !Number.isInteger(commentId) || commentId <= 0) return { ok: false, message: 'Not a comment' };
    const result = await this.run(replyArgs(number, commentId, body), folder);
    if (!result) return { ok: false, message: NOT_THERE };
    return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: lastLine(result, 'The reply could not be written') };
  }

  /** Marks a thread resolved, or reopens it. */
  async resolve(folder: string, threadId: string, resolved: boolean): Promise<{ ok: boolean; message: string }> {
    if (!THREAD_ID.test(threadId)) return { ok: false, message: 'Not a thread' };
    const result = await this.run(['api', 'graphql', '-F', `id=${threadId}`, '-f', `query=${resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION}`], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: lastLine(result, resolved ? 'It could not be resolved' : 'It could not be opened again') };
  }

  /** The merge methods the host allows for the folder's repository; squash when that cannot be read. */
  async ways(folder: string): Promise<MergeWay[]> {
    const result = await this.run(['repo', 'view', '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed'], folder);
    if (!result || result.code !== 0) return ['squash'];
    try {
      return mergeWaysFrom(JSON.parse(result.stdout));
    } catch {
      return ['squash'];
    }
  }

  /** Merges on the host: squash, merge commit, or rebase. The caller has asked the user first. */
  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['pr', 'merge', branch, `--${way}`], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The host did not take it in') };
    return this.of(folder, branch);
  }
}
