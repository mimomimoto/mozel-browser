// The code host of a project, by its origin's address: GitLab (gitlab.com, or a server whose name says so) through
// `glab` (main/gitlab.ts); Forgejo and Gitea (Codeberg, or a server whose name says so) through `tea` (main/forgejo.ts);
// Azure DevOps through `az` (main/azure.ts); Bitbucket and GitCafe through their APIs with the user's key
// (main/bitbucket.ts, main/gitcafe.ts); everything else through GitHub's `gh` (main/pull-request.ts; GitHub Enterprise
// counts as GitHub). The rest of Mozel calls this class, which routes to the folder's host.

import type { Issue, IssueKind } from '../shared/issue-rules.ts';
import { isGitLabRemote } from '../shared/gitlab.ts';
import { isForgejoRemote } from '../shared/forgejo.ts';
import { isAzureRemote } from '../shared/azure.ts';
import { isBitbucketRemote } from '../shared/bitbucket.ts';
import { isGitCafeRemote } from '../shared/gitcafe.ts';
import type { InboxLine, MergeWay, PullRequestLine, ReviewComment } from '../shared/tasks.ts';
import type { PullRequestResult } from './pull-request.ts';
import type { NewComment, ReviewThread } from '../shared/review-threads.ts';

/** The calls every host's driver answers. */
export interface HostRequests {
  available(): Promise<boolean>;
  issues(folder: string, label: string, kind?: IssueKind): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }>;
  /** The user's own comments that call a handle (shared/issue-rules.ts); GitHub, GitLab, Forgejo and Bitbucket. */
  mentions?(folder: string, handle: string, since: number): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }>;
  list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }>;
  /** Open pull requests by anybody, with those asking for the user's review marked (GitHub; other hosts list them unmarked). */
  inbox?(folder: string): Promise<{ ok: true; list: InboxLine[] } | { ok: false; message: string }>;
  of(folder: string, branch: string): Promise<PullRequestResult>;
  create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult>;
  retarget(folder: string, branch: string, base: string): Promise<PullRequestResult>;
  ready(folder: string, branch: string): Promise<PullRequestResult>;
  comments(folder: string, number: number): Promise<ReviewComment[]>;
  ways(folder: string): Promise<MergeWay[]>;
  land(folder: string, branch: string, way?: MergeWay): Promise<PullRequestResult>;
  /** Review threads on a pull request's lines, read and written (GitHub only). */
  threads?(folder: string, number: number): Promise<{ ok: true; head: string | null; threads: ReviewThread[] } | { ok: false; message: string }>;
  comment?(folder: string, number: number, comment: NewComment): Promise<{ ok: boolean; message: string }>;
  reply?(folder: string, number: number, commentId: number, body: string): Promise<{ ok: boolean; message: string }>;
  resolve?(folder: string, threadId: string, resolved: boolean): Promise<{ ok: boolean; message: string }>;
}

type HostName = 'github' | 'gitlab' | 'forgejo' | 'azure' | 'bitbucket' | 'gitcafe';

interface Deps {
  github: HostRequests;
  gitlab: HostRequests;
  /** Forgejo and Gitea; without it their repositories are treated as GitHub's. */
  forgejo?: HostRequests;
  /** Azure DevOps; likewise. */
  azure?: HostRequests;
  /** Bitbucket Cloud, with the user's key; likewise. */
  bitbucket?: HostRequests;
  /** GitCafe, with the user's token; likewise. */
  gitcafe?: HostRequests;
  /** The origin remote of the folder's repository, or null. */
  origin: (folder: string) => Promise<string | null>;
}

export class Hosts implements HostRequests {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** The host of a folder's repository (GitHub unless the origin says otherwise). */
  async which(folder: string): Promise<HostName> {
    const url = await this.deps.origin(folder);
    if (url !== null && isGitLabRemote(url)) return 'gitlab';
    if (url !== null && this.deps.forgejo && isForgejoRemote(url)) return 'forgejo';
    if (url !== null && this.deps.azure && isAzureRemote(url)) return 'azure';
    if (url !== null && this.deps.bitbucket && isBitbucketRemote(url)) return 'bitbucket';
    if (url !== null && this.deps.gitcafe && isGitCafeRemote(url)) return 'gitcafe';
    return 'github';
  }

  /** The name of the program used for a folder's host (a key-based host's API name). */
  async programOf(folder: string): Promise<string> {
    const host = await this.which(folder);
    return host === 'gitlab' ? 'glab' : host === 'forgejo' ? 'tea' : host === 'azure' ? 'az' : host === 'bitbucket' ? 'Bitbucket’s API' : host === 'gitcafe' ? 'GitCafe’s API' : 'gh';
  }

  private async host(folder: string): Promise<HostRequests> {
    const name = await this.which(folder);
    return name === 'github' || name === 'gitlab' ? this.deps[name] : this.deps[name]!;
  }

  /** Without a folder: GitHub's program. */
  available(folder?: string): Promise<boolean> {
    return folder === undefined ? this.deps.github.available() : this.host(folder).then((host) => host.available());
  }

  async issues(folder: string, label: string, kind: IssueKind = 'issue'): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    return (await this.host(folder)).issues(folder, label, kind);
  }

  async mentions(folder: string, handle: string, since: number): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    const host = await this.host(folder);
    if (!host.mentions) return { ok: false, message: `Calls in comments are read on GitHub, GitLab, Forgejo and Bitbucket only, for now: this project is on ${await this.programOf(folder)}’s host` };
    return host.mentions(folder, handle, since);
  }

  async list(folder: string): Promise<{ ok: true; list: PullRequestLine[] } | { ok: false; message: string }> {
    return (await this.host(folder)).list(folder);
  }

  async inbox(folder: string): Promise<{ ok: true; list: InboxLine[] } | { ok: false; message: string }> {
    const host = await this.host(folder);
    if (host.inbox) return host.inbox(folder);
    const found = await host.list(folder);
    return found.ok ? { ok: true, list: found.list.filter((line) => line.state === 'open').map((line) => ({ ...line, askedOfMe: false })) } : found;
  }

  async of(folder: string, branch: string): Promise<PullRequestResult> {
    return (await this.host(folder)).of(folder, branch);
  }

  async create(folder: string, input: { title: string; body: string; base: string; branch: string; draft: boolean }): Promise<PullRequestResult> {
    return (await this.host(folder)).create(folder, input);
  }

  async retarget(folder: string, branch: string, base: string): Promise<PullRequestResult> {
    return (await this.host(folder)).retarget(folder, branch, base);
  }

  async ready(folder: string, branch: string): Promise<PullRequestResult> {
    return (await this.host(folder)).ready(folder, branch);
  }

  async comments(folder: string, number: number): Promise<ReviewComment[]> {
    return (await this.host(folder)).comments(folder, number);
  }

  /** A host that does not support it says so in words. */
  private async threadHost(folder: string): Promise<HostRequests | string> {
    const host = await this.host(folder);
    return host.threads && host.comment && host.reply && host.resolve ? host : `Review threads are read and written on GitHub only, through ${await this.programOf(folder) === 'gh' ? 'gh' : 'gh (this project is elsewhere)'}`;
  }

  async threads(folder: string, number: number): Promise<{ ok: true; head: string | null; threads: ReviewThread[] } | { ok: false; message: string }> {
    const host = await this.threadHost(folder);
    return typeof host === 'string' ? { ok: false, message: host } : host.threads!(folder, number);
  }

  async comment(folder: string, number: number, comment: NewComment): Promise<{ ok: boolean; message: string }> {
    const host = await this.threadHost(folder);
    return typeof host === 'string' ? { ok: false, message: host } : host.comment!(folder, number, comment);
  }

  async reply(folder: string, number: number, commentId: number, body: string): Promise<{ ok: boolean; message: string }> {
    const host = await this.threadHost(folder);
    return typeof host === 'string' ? { ok: false, message: host } : host.reply!(folder, number, commentId, body);
  }

  async resolve(folder: string, threadId: string, resolved: boolean): Promise<{ ok: boolean; message: string }> {
    const host = await this.threadHost(folder);
    return typeof host === 'string' ? { ok: false, message: host } : host.resolve!(folder, threadId, resolved);
  }

  async ways(folder: string): Promise<MergeWay[]> {
    return (await this.host(folder)).ways(folder);
  }

  async land(folder: string, branch: string, way: MergeWay = 'squash'): Promise<PullRequestResult> {
    return (await this.host(folder)).land(folder, branch, way);
  }
}
