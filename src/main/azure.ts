// A task's pull request on Azure DevOps (decision 0009), through Azure's own program: `az`, the user's, signed in by
// the user, with its DevOps extension (`az extension add --name azure-devops`). As for GitHub, GitLab and Forgejo:
// Mozel keeps no token and speaks to no host itself. The organisation, project and repository are said from the
// remote (shared/azure.ts); the program runs with its arguments as a list (no shell), each value one argument
// (`--title=…`, so that a leading dash stays a word), and a value that begins with "@" goes on its input (az would
// read a file of that name). What it prints is read as data. Azure's reviews leave no comments Mozel reads, and it
// lands as one commit or a merge (no rebase through az).

import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { azureIssuesFrom, azureLines, azurePullRequestFrom, azureRepository, wiqlFor, wiqlTag, type AzureRepository } from '../shared/azure.ts';
import type { Issue, IssueKind } from '../shared/issue-rules.ts';
import { isPlainRef, isTaskBranch, type MergeWay, type PullRequestLine, type ReviewComment } from '../shared/tasks.ts';
import type { HostRequests } from './hosts.ts';
import type { PullRequestResult } from './pull-request.ts';

export interface AzureDeps {
  /** Azure's program on the user's path, or null. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  origin: (folder: string) => Promise<string | null>;
  run?: (program: string, args: string[], options: { cwd: string; env: Record<string, string>; input: string | null }) => Promise<{ code: number; stdout: string; stderr: string }>;
}

const TIMEOUT_MS = 90_000;
const NOT_THERE = 'The program az is not there: Azure DevOps is reached through it, with its DevOps extension';
const NO_EXTENSION = 'az has no DevOps extension: az extension add --name azure-devops';

const runFile: NonNullable<AzureDeps['run']> = (program, args, options) =>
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

/** A value as one argument; one that begins with "@" is read from the input (az would take it for a file). */
export function azureText(option: string, value: string): { arg: string; input: string | null } {
  return value.startsWith('@') ? { arg: `${option}=@-`, input: value } : { arg: `${option}=${value}`, input: null };
}

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

export class AzureRequests implements HostRequests {
  private readonly deps: AzureDeps;

  constructor(deps: AzureDeps) {
    this.deps = deps;
  }

  async available(): Promise<boolean> {
    return (await this.deps.program()) !== null;
  }

  private async where(folder: string): Promise<AzureRepository | null> {
    const origin = await this.deps.origin(folder);
    return origin ? azureRepository(origin) : null;
  }

  /** One call of az, its answer read as JSON. Never a question, no colours, nothing sent home about the call. */
  private async az(folder: string, args: string[], input: string | null = null): Promise<Answer> {
    const program = await this.deps.program();
    if (!program) return { ok: false, message: NOT_THERE };
    const env = { ...(await this.deps.environment()), AZURE_CORE_NO_COLOR: 'true', AZURE_CORE_ONLY_SHOW_ERRORS: 'true', AZURE_CORE_COLLECT_TELEMETRY: 'false', AZURE_CORE_SURVEY_MESSAGE: 'false' };
    const result = await (this.deps.run ?? runFile)(program, [...args, '--only-show-errors', '--output', 'json'], { cwd: folder, env, input });
    if (result.code !== 0) {
      const said = result.stderr.trim();
      if (/misspelled or not recognized|not in the 'az' command group|azure-devops/i.test(said) && /repos|boards|devops/.test(said)) return { ok: false, message: NO_EXTENSION };
      if (/az login|az devops login|TF400813|401/i.test(said)) return { ok: false, message: 'Azure DevOps refused: sign in with az login (or az devops login)' };
      return { ok: false, message: said.split('\n').filter(Boolean).at(-1)?.slice(0, 300) || 'Azure DevOps did not answer' };
    }
    try {
      return { ok: true, value: result.stdout.trim() === '' ? null : JSON.parse(result.stdout) };
    } catch {
      return { ok: false, message: 'What az printed could not be read' };
    }
  }

  async issues(folder: string, label: string, kind: IssueKind = 'issue'): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Azure DevOps' };
    if (kind === 'pull') return { ok: false, message: 'On Azure DevOps a rule reads work items of Azure Boards by their tag, not pull requests' };
    // No tag: every open work item of the project (the home's "From an issue"); a rule always names one.
    const tag = label === '' ? '' : wiqlTag(label);
    if (tag === null) return { ok: false, message: 'A tag of plain words only' };
    const answer = await this.az(folder, ['boards', 'query', `--org=${where.org}`, `--project=${where.project}`, `--wiql=${wiqlFor(tag)}`]);
    return answer.ok ? { ok: true, list: azureIssuesFrom(answer.value, where).slice(0, 30) } : answer;
  }

  async list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }> {
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Azure DevOps' };
    const answer = await this.az(folder, ['repos', 'pr', 'list', `--org=${where.org}`, `--project=${where.project}`, `--repository=${where.repo}`, '--status=all', '--top=30']);
    return answer.ok ? { ok: true, list: azureLines(answer.value, where) } : answer;
  }

  /** The number of a branch's pull request (the newest), or null. */
  private async numberOf(folder: string, where: AzureRepository, branch: string): Promise<number | null | string> {
    const answer = await this.az(folder, ['repos', 'pr', 'list', `--org=${where.org}`, `--project=${where.project}`, `--repository=${where.repo}`, `--source-branch=${branch}`, '--status=all', '--top=5']);
    if (!answer.ok) return answer.message;
    return azureLines(answer.value, where)[0]?.number ?? null;
  }

  async of(folder: string, branch: string): Promise<PullRequestResult> {
    if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Azure DevOps' };
    const number = await this.numberOf(folder, where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    return number === null ? { ok: true, pr: null } : this.read(folder, where, number);
  }

  private async read(folder: string, where: AzureRepository, number: number): Promise<PullRequestResult> {
    const shown = await this.az(folder, ['repos', 'pr', 'show', `--org=${where.org}`, `--id=${number}`]);
    if (!shown.ok) return shown;
    const policies = await this.az(folder, ['repos', 'pr', 'policy', 'list', `--org=${where.org}`, `--id=${number}`]);
    return { ok: true, pr: azurePullRequestFrom(shown.value, where, policies.ok ? policies.value : []) };
  }

  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    if (!isTaskBranch(input.branch) || !isPlainRef(input.base)) return { ok: false, message: 'Not a branch of a task' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Azure DevOps' };
    const title = azureText('--title', input.title);
    const body = azureText('--description', input.body);
    // az has one input: a second value read from it waits for a call of its own.
    const both = title.input !== null && body.input !== null;
    const made = await this.az(folder, ['repos', 'pr', 'create', `--org=${where.org}`, `--project=${where.project}`, `--repository=${where.repo}`, `--source-branch=${input.branch}`, `--target-branch=${input.base}`, `--draft=${input.draft ? 'true' : 'false'}`, title.arg, ...(both ? [] : [body.arg])], title.input ?? body.input);
    if (!made.ok) return made;
    const number = Number((made.value as { pullRequestId?: unknown } | null)?.pullRequestId);
    if (both && Number.isInteger(number)) await this.az(folder, ['repos', 'pr', 'update', `--org=${where.org}`, `--id=${number}`, body.arg], body.input);
    return Number.isInteger(number) && number > 0 ? this.read(folder, where, number) : this.of(folder, input.branch);
  }

  /** Another base: through the REST API az's extension reaches (`az devops invoke`), as `pr update` has no target. */
  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    if (!isPlainRef(base)) return { ok: false, message: 'Not a branch' };
    const where = await this.where(folder);
    if (!where) return { ok: false, message: 'The repository has no remote on Azure DevOps' };
    const number = await this.numberOf(folder, where, branch);
    if (typeof number === 'string') return { ok: false, message: number };
    if (number === null) return { ok: true, pr: null };
    const shown = await this.az(folder, ['repos', 'pr', 'show', `--org=${where.org}`, `--id=${number}`]);
    const repository = shown.ok ? ((shown.value as { repository?: { id?: unknown; project?: { name?: unknown } } } | null)?.repository ?? null) : null;
    if (!repository || typeof repository.id !== 'string') return { ok: false, message: 'The pull request’s repository could not be read' };
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'mozel-az-'));
    const body = path.join(scratch, 'retarget.json');
    await writeFile(body, JSON.stringify({ targetRefName: `refs/heads/${base}` }));
    const project = typeof repository.project?.name === 'string' ? repository.project.name : where.project;
    const changed = await this.az(folder, ['devops', 'invoke', `--org=${where.org}`, '--area=git', '--resource=pullRequests', '--route-parameters', `project=${project}`, `repositoryId=${repository.id}`, `pullRequestId=${number}`, '--http-method=PATCH', `--in-file=${body}`, '--api-version=7.1']);
    return changed.ok ? this.read(folder, where, number) : changed;
  }

  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    const where = await this.where(folder);
    const now = await this.of(folder, branch);
    if (!where || !now.ok || !now.pr) return now;
    const changed = await this.az(folder, ['repos', 'pr', 'update', `--org=${where.org}`, `--id=${now.pr.number}`, '--draft=false']);
    return changed.ok ? this.read(folder, where, now.pr.number) : changed;
  }

  /** Azure's reviews leave no comments Mozel reads (their threads are another API): none. */
  comments(): Promise<ReviewComment[]> {
    return Promise.resolve([]);
  }

  ways(): Promise<MergeWay[]> {
    return Promise.resolve(['squash', 'merge']);
  }

  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    const where = await this.where(folder);
    const now = await this.of(folder, branch);
    if (!where || !now.ok || !now.pr) return now.ok ? { ok: false, message: 'The branch has no pull request' } : now;
    const done = await this.az(folder, ['repos', 'pr', 'update', `--org=${where.org}`, `--id=${now.pr.number}`, '--status=completed', `--squash=${way === 'squash' ? 'true' : 'false'}`, '--delete-source-branch=true']);
    return done.ok ? this.read(folder, where, now.pr.number) : done;
  }
}
