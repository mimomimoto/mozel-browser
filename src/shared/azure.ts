// Azure DevOps (decision 0009; T3 Code's `source-control-azure-devops`): what Azure's own program prints (`az`, the
// user's, signed in by the user, with its DevOps extension), read as data in the shapes GitHub's are read into
// (shared/tasks.ts, shared/issue-rules.ts). Written from the shapes `az repos pr show`, `az repos pr policy list` and
// `az boards query` print (the REST API's GitPullRequest, PolicyEvaluationRecord and WorkItem) and from T3 Code's
// reading of them; not yet read from a real organisation on this machine. Pure.

import type { Issue } from './issue-rules.ts';
import type { PullRequest, PullRequestLine } from './tasks.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');
const branch = (value: unknown): string => {
  const name = text(value, 300).replace(/^refs\/heads\//, '');
  return /^[A-Za-z0-9][A-Za-z0-9._/+@-]{0,199}$/.test(name) ? name : '';
};

/** Where an Azure DevOps repository is: its organisation's address, its project and its name, from its remote. */
export interface AzureRepository {
  /** https://dev.azure.com/<org>, or https://<org>.visualstudio.com for an older organisation. */
  org: string;
  project: string;
  repo: string;
}

/** The repository of a remote on Azure DevOps (https://dev.azure.com/o/p/_git/r, git@ssh.dev.azure.com:v3/o/p/r, …); null elsewhere. */
export function azureRepository(url: string): AzureRepository | null {
  const ssh = /^[\w.+-]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  if (ssh) return { org: `https://dev.azure.com/${ssh[1]}`, project: decodeURIComponent(ssh[2]!), repo: decodeURIComponent(ssh[3]!) };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const parts = parsed.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  const git = parts.indexOf('_git');
  const named = parts[3];
  if (parsed.hostname === 'dev.azure.com' && git === 2 && named) return { org: `https://dev.azure.com/${parts[0]}`, project: parts[1]!, repo: named.replace(/\.git$/, '') };
  const old = /^([\w-]+)\.visualstudio\.com$/.exec(parsed.hostname);
  const after = parts[git + 1];
  if (old && git >= 1 && after) return { org: `https://${old[1]}.visualstudio.com`, project: parts[git - 1]!, repo: after.replace(/\.git$/, '') };
  return null;
}

/** Whether a remote is on Azure DevOps (dev.azure.com, an older organisation's visualstudio.com). */
export function isAzureRemote(url: string): boolean {
  return azureRepository(url) !== null;
}

/** A pull request's web address, from where it is (its API object names no page of its own). */
const pageOf = (where: AzureRepository, number: number): string => `${where.org}/${encodeURIComponent(where.project)}/_git/${encodeURIComponent(where.repo)}/pullrequest/${number}`;

function stateOf(r: Json): PullRequest['state'] {
  return r['status'] === 'completed' ? 'merged' : r['status'] === 'abandoned' ? 'closed' : 'open';
}

/** `az repos pr list` as the lines `#` offers. */
export function azureLines(raw: unknown, where: AzureRepository): PullRequestLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: PullRequestLine[] = [];
  for (const item of raw) {
    const r = obj(item);
    const number = Number(r['pullRequestId']);
    if (!Number.isInteger(number) || number <= 0) continue;
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r), draft: r['isDraft'] === true, head: branch(r['sourceRefName']), base: branch(r['targetRefName']), url: pageOf(where, number) });
  }
  return lines;
}

/**
 * A pull request as it stands, from `az repos pr show` and its policies (`az repos pr policy list`: what Azure has for
 * checks). Its reviewers' votes are its review: 10 approved, 5 approved with suggestions, -5 waiting for the author,
 * -10 rejected.
 */
export function azurePullRequestFrom(raw: unknown, where: AzureRepository, policiesRaw: unknown = []): PullRequest | null {
  const r = obj(raw);
  const number = Number(r['pullRequestId']);
  if (!Number.isInteger(number) || number <= 0) return null;
  const reviews = (Array.isArray(r['reviewers']) ? (r['reviewers'] as unknown[]) : [])
    .map(obj)
    .filter((reviewer) => typeof reviewer['vote'] === 'number' && reviewer['vote'] !== 0)
    .map((reviewer) => ({ author: text(reviewer['displayName'], 100), state: (reviewer['vote'] as number) > 0 ? ('approved' as const) : ('changes' as const), body: '' }));
  const review = reviews.some((one) => one.state === 'changes') ? 'changes' : reviews.some((one) => one.state === 'approved') ? 'approved' : null;
  const checks = { passed: 0, failed: 0, running: 0 };
  const failing: PullRequest['failing'] = [];
  for (const policy of (Array.isArray(policiesRaw) ? policiesRaw : []).map(obj)) {
    const status = text(policy['status'], 40);
    const name = text(obj(obj(obj(policy['configuration'])['type']))['displayName'], 200) || 'A policy';
    if (status === 'approved' || status === 'notApplicable') checks.passed += 1;
    else if (status === 'rejected' || status === 'broken') {
      checks.failed += 1;
      failing.push({ name, url: null });
    } else if (status === 'running' || status === 'queued') checks.running += 1;
  }
  const merge = text(r['mergeStatus'], 40);
  return {
    number,
    url: pageOf(where, number),
    title: text(r['title'], 256),
    state: stateOf(r),
    draft: r['isDraft'] === true,
    review,
    checks,
    mergeable: merge === '' || merge === 'queued' || merge === 'notSet' ? null : merge === 'succeeded',
    reviews,
    failing,
  };
}

/** Work items as `az boards query` prints them, as the issues a rule reads (their description is HTML: its tags taken out). */
export function azureIssuesFrom(raw: unknown, where: AzureRepository): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(obj)
    .map((item) => {
      const fields = obj(item['fields']);
      const number = Number(item['id'] ?? fields['System.Id']);
      const body = text(fields['System.Description'], 20_000)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li)>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .trim();
      return { number, title: text(fields['System.Title'], 256), body, url: `${where.org}/${encodeURIComponent(where.project)}/_workitems/edit/${number}`, branch: null };
    })
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}

/** A label (a tag of Azure Boards) as it can stand in a WIQL query: plain words only, so that nothing can close its quotes. */
export function wiqlTag(label: string): string | null {
  return /^[\w .:/+-]{1,100}$/.test(label) ? label : null;
}

/** The query of open work items with a tag (any, for none), newest change first. */
export function wiqlFor(tag: string): string {
  return `SELECT [System.Id], [System.Title], [System.Description] FROM WorkItems WHERE [System.TeamProject] = @project${tag ? ` AND [System.Tags] CONTAINS '${tag}'` : ''} AND [System.State] NOT IN ('Closed', 'Done', 'Removed', 'Resolved') ORDER BY [System.ChangedDate] DESC`;
}
