// What GitLab's own program (`glab`, the user's, signed in by the user) prints, read as data: its merge requests (Mozel
// calls them pull requests, as T3 Code's docs do: "GitLab calls these merge requests") and its issues, in the shapes
// GitHub's are read into (shared/tasks.ts, shared/issue-rules.ts). Written from glab's JSON (`-F json`), which carries
// GitLab's API fields; not yet read from a real glab on this machine. Pure.

import { mentionWords, type Issue, type IssueKind } from './issue-rules.ts';
import type { PullRequest, PullRequestLine } from './tasks.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');
const web = (value: unknown): string => (typeof value === 'string' && /^https:\/\/\S+$/.test(value) ? value.slice(0, 2048) : '');
const branch = (value: unknown): string => (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/+@-]{0,199}$/.test(value) ? value : '');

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
    lines.push({ number, title: text(r['title'], 200), state: stateOf(r['state']), draft: r['draft'] === true || r['work_in_progress'] === true, head: branch(r['source_branch']), base: branch(r['target_branch']), url: web(r['web_url']) });
  }
  return lines;
}

/** `glab issue list -F json` (or `glab mr list` for a rule of merge requests), as the issues a rule reads. */
export function gitlabIssuesFrom(raw: unknown, kind: IssueKind): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const r = obj(item);
      return { number: Number(r['iid']), title: text(r['title'], 256), body: text(r['description'], 20_000), url: web(r['web_url']), branch: kind === 'pull' ? branch(r['source_branch']) || null : null };
    })
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}

/** A comment on GitLab that calls the handle: on an issue (`#7`) or a merge request (`!7`). */
export interface GitLabMention {
  /** The note's id: what a rule keeps as seen. */
  id: number;
  iid: number;
  on: 'issue' | 'merge_request';
  words: string;
}

/** The day `after` names for a look since a time: two days before it, as GitLab takes a date there (the time is checked here). */
export function gitlabEventsAfter(since: number): string {
  return new Date(Math.max(0, since) - 2 * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The comments that call the handle, by the user (`me`, the username glab is signed in with) since a time, read from a
 * project's events (`GET /projects/:id/events?action=commented&target_type=note`): each event carries its note (id,
 * body, author, noteable_type, noteable_iid), as GitLab's Events API documents it. A system note (a label changed, a
 * branch pushed) is never a call. Oldest first.
 */
export function gitlabMentionsFrom(raw: unknown, me: string, handle: string, since: number): GitLabMention[] {
  if (!Array.isArray(raw) || me === '') return [];
  const found: GitLabMention[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    const event = obj(item);
    const note = obj(event['note']);
    const author = text(obj(note['author'])['username'], 255) || text(event['author_username'], 255);
    if (author.toLowerCase() !== me.toLowerCase() || note['system'] === true) continue;
    const made = Date.parse(text(note['created_at'], 64) || text(event['created_at'], 64));
    if (!Number.isFinite(made) || made < since) continue;
    const on = note['noteable_type'] === 'Issue' ? 'issue' : note['noteable_type'] === 'MergeRequest' ? 'merge_request' : null;
    const id = Number(note['id']);
    const iid = Number(note['noteable_iid']);
    if (on === null || !Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(iid) || iid <= 0 || seen.has(id)) continue;
    const words = mentionWords(typeof note['body'] === 'string' ? note['body'] : '', handle);
    if (words === null) continue;
    seen.add(id);
    found.push({ id, iid, on, words });
  }
  return found.sort((a, b) => a.id - b.id);
}

/** An issue or merge request as `glab api projects/:fullpath/issues/<iid>` (or `merge_requests/<iid>`) prints it, with the call. */
export function gitlabMentionIssue(raw: unknown, call: GitLabMention): Issue {
  const r = obj(raw);
  const url = web(r['web_url']);
  return {
    number: call.id,
    name: `${call.on === 'merge_request' ? '!' : '#'}${call.iid}`,
    title: text(r['title'], 256),
    body: text(r['description'], 20_000),
    url,
    branch: call.on === 'merge_request' ? branch(r['source_branch']) || null : null,
    words: call.words,
    comment: url === '' ? '' : `${url}#note_${call.id}`,
  };
}

/** Whether a remote's address is GitLab's: gitlab.com, or a server whose name says so. */
export function isGitLabRemote(url: string): boolean {
  const host = /^[\w.+-]+@([^:/]+):/.exec(url)?.[1] ?? (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  return /(^|\.)gitlab\./i.test(host) || /^gitlab\b/i.test(host);
}
