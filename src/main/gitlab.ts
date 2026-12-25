// A task's merge request on GitLab, through the user's own `glab` program, signed in by the user. As for GitHub
// (main/pull-request.ts), Mozel keeps no token and talks to no host itself; the program runs in the task's folder with an
// argument list (no shell), and its output is parsed as data (shared/gitlab.ts). Every call follows a user press, and
// merging asks first (main/app.ts).

import { gitlabIssuesFrom, mergeRequestFrom, mergeRequestLines } from '../shared/gitlab.ts';
import type { Issue } from '../shared/issues.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment, MERGE_WAYS } from '../shared/tasks.ts';
import { lastLine, runProgram, type ProgramRun } from './host-program.ts';
import type { Listed } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

interface Deps {
  /** The `glab` program on the user's path, or null. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
}

const TIMEOUT_MS = 60_000;
const NOT_THERE = 'The program glab is not there';

export class GitLabRequests {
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
    // No prompts (there is no terminal), no colours, no update notice.
    const env = { ...(await this.deps.environment()), NO_PROMPT: '1', GLAB_NO_PROMPT: '1', GLAB_CHECK_UPDATE: 'false', NO_COLOR: '1', CLICOLOR: '0' };
    return runProgram(program, args, { cwd, env }, TIMEOUT_MS);
  }

  /** The open issues of the folder's repository. */
  async issues(folder: string): Promise<Listed<Issue>> {
    const unread = 'The issues could not be read';
    const result = await this.run(['issue', 'list', '--per-page', '30', '-F', 'json'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, unread) };
    try {
      return { ok: true, list: gitlabIssuesFrom(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: unread };
    }
  }

  /** The repository's merge requests, newest first (what a conversation's `#` offers). */
  async list(folder: string): Promise<Listed<PullRequestLine>> {
    const result = await this.run(['mr', 'list', '--all', '--per-page', '30', '-F', 'json'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The merge requests could not be read') };
    try {
      return { ok: true, list: mergeRequestLines(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: 'What the program printed could not be read' };
    }
  }

  /** A branch's merge request as it stands now; null when the branch has none. */
  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['mr', 'view', branch, '-F', 'json'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) {
      // No merge request for the branch is an answer, not an error.
      if (/no (open )?merge requests?/i.test(result.stderr) || /not found/i.test(result.stderr)) return { ok: true, pr: null };
      return { ok: false, message: lastLine(result, 'The merge request could not be read') };
    }
    try {
      return { ok: true, pr: mergeRequestFrom(JSON.parse(result.stdout)) };
    } catch {
      return { ok: false, message: 'What the program printed could not be read' };
    }
  }

  /** Opens a merge request for a branch that is on the remote. */
  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a name Mozel can pass on' };
    const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 256);
    if (title === '') return { ok: false, message: 'A merge request needs a title' };
    // Each value is joined to its flag in one argument, so a title starting with a dash stays a title.
    const args = ['mr', 'create', `--title=${title}`, `--description=${input.body.slice(0, 60_000)}`, `--target-branch=${input.base}`, `--source-branch=${input.branch}`, '--yes', ...(input.draft ? ['--draft'] : [])];
    const result = await this.run(args, folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The merge request could not be opened') };
    return this.of(folder, input.branch);
  }

  /** Points a merge request at another base (a stacked task's, once the task below it has merged). */
  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch) || !isPlainRef(base)) return { ok: false, message: 'Not a name Mozel can pass on' };
    const result = await this.run(['mr', 'update', branch, `--target-branch=${base}`], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The merge request could not be pointed elsewhere') };
    return this.of(folder, branch);
  }

  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['mr', 'update', branch, '--ready'], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'It could not be marked ready') };
    return this.of(folder, branch);
  }

  /** Line comments on a merge request are not read from GitLab yet (its discussions have another shape). */
  comments(_folder: string, _number: number): Promise<ReviewComment[]> {
    return Promise.resolve([]);
  }

  /** GitLab merges a merge request squashed, with a merge commit, or rebased onto the base. */
  ways(_folder: string): Promise<MergeWay[]> {
    return Promise.resolve([...MERGE_WAYS]);
  }

  /** Merges on the host. The caller has asked the user first. */
  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
    const result = await this.run(['mr', 'merge', branch, '--yes', ...(way === 'squash' ? ['--squash'] : way === 'rebase' ? ['--rebase'] : [])], folder);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: lastLine(result, 'The host did not take it in') };
    return this.of(folder, branch);
  }
}
