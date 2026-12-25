// What GitLab's own program (`glab`, signed in by the user) prints, read as data: its merge requests (called pull
// requests in Mozel) and its issues, in the shapes GitHub's are read into (shared/tasks.ts, shared/issues.ts).
// Written from glab's JSON (`-F json`), which carries GitLab's API fields; not yet tried against a real glab. Pure.

import type { Issue } from './issues.ts';
import { branchName, type PullRequest, type PullRequestLine } from './tasks.ts';
import { obj, text } from './json.ts';
import { remoteHost } from './repos.ts';

const web = (value: unknown): string => (typeof value === 'string' && /^https:\/\/\S+$/.test(value) ? value.slice(0, 2048) : '');

/** GitLab's states: opened, merged, closed, locked (a moment of a merge). */
function stateOf(value: unknown): PullRequest['state'] {
  return value === 'merged' ? 'merged' : value === 'closed' ? 'closed' : 'open';
}

/** A merge request as `glab mr view <branch> -F json` prints it: its pipeline stands for its checks. */
export function mergeRequestFrom(raw: unknown): PullRequest | null {
  const r = obj(raw);
  const number = Number(r['iid']);
  if (!Number.isInteger(number) || number <= 0) return null;
  const pipeline = obj(r['head_pipeline'] ?? r['pipeline']);
  const status = text(pipeline['status'], 40);
  const checks = { passed: 0, failed: 0, running: 0 };
  if (status === 'success' || status === 'skipped' || status === 'manual') checks.passed = 1;
  else if (status === 'failed' || status === 'canceled') checks.failed = 1;
  else if (status !== '') checks.running = 1;
  const merge = text(r['detailed_merge_status'], 60) || text(r['merge_status'], 60);
  return {
    number,
    url: web(r['web_url']),
    title: text(r['title'], 256),
    state: stateOf(r['state']),
    draft: r['draft'] === true || r['work_in_progress'] === true,
    review: null,
    checks,
    mergeable: merge === '' ? null : merge === 'mergeable' || merge === 'can_be_merged',
    reviews: [],
    failing: checks.failed > 0 ? [{ name: 'Pipeline', url: web(pipeline['web_url']) || null }] : [],
  };
}

/** `glab mr list -F json`, as the lines `#` offers. */
export function mergeRequestLines(raw: unknown): PullRequestLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: PullRequestLine[] = [];
  for (const item of raw) {
    const r = obj(item);
    const number = Number(r['iid']);
    if (!Number.isInteger(number) || number <= 0) continue;
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r['state']), draft: r['draft'] === true || r['work_in_progress'] === true, head: branchName(r['source_branch']), base: branchName(r['target_branch']), url: web(r['web_url']) });
  }
  return lines;
}

/** The issues `glab issue list -F json` printed. */
export function gitlabIssuesFrom(raw: unknown): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const r = obj(item);
      return { number: Number(r['iid']), title: text(r['title'], 256), body: text(r['description'], 20_000), url: web(r['web_url']) };
    })
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}

/** Whether a remote's address is GitLab's: gitlab.com, or a server whose name says so. */
export function isGitLabRemote(url: string): boolean {
  const host = remoteHost(url);
  return /(^|\.)gitlab\./i.test(host) || /^gitlab\b/i.test(host);
}
