// Issues and pull requests as the hosts' programs and APIs print them (gh, glab, tea, az; Bitbucket, GitCafe, Linear,
// Jira): the shape every host reads them into, and the parsers they share.

/**
 * What is looked for: issues, or pull requests, of the project's host; or issues of Linear or Jira (with the user's
 * key); or a comment of the user's own on an issue or pull request that calls a handle (`@mozel`).
 */
export type IssueKind = 'issue' | 'pull' | 'linear' | 'jira' | 'mention';

export interface Issue {
  /** The host's number; for Linear one made from its id (shared/linear.ts), as Linear numbers per team. */
  number: number;
  /** How its host names it where that is not "#" and the number (Linear's ENG-12). */
  name?: string;
  title: string;
  body: string;
  url: string;
  /** A pull request's branch (null for an issue). */
  branch: string | null;
  /** A comment's call: what it asks (the user's own words), and the comment's page. */
  words?: string;
  comment?: string;
}

/** A handle a comment calls (`@mozel`): letters, digits and hyphens, as a name on GitHub. */
export const MENTION_HANDLE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
/** What a comment may ask of a task, at most (the rest is cut). */
export const MENTION_WORDS_MAX = 4000;

/**
 * The words a comment says to the handle: what follows `@handle` where it begins a line, outside quoted lines and code
 * blocks, with the lines after it; '' when it is called with nothing more; null when it is not called. A mention inside
 * a sentence, in a quote of another comment or in code is not a call (Claude Code's action matched anywhere in the text,
 * and quoted words set it off).
 */
export function mentionWords(body: string, handle: string): string | null {
  if (!MENTION_HANDLE.test(handle)) return null;
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const call = new RegExp(`^ {0,3}@${handle}(?![A-Za-z0-9-])[:,]?(?:\\s+(.*))?$`, 'i');
  let fence: string | null = null;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    if (fence !== null) {
      if (mark !== null && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (mark !== null) {
      fence = mark;
      continue;
    }
    if (/^ {0,3}>/.test(line)) continue;
    const hit = call.exec(line);
    if (!hit) continue;
    const rest = [hit[1] ?? '', ...lines.slice(at + 1).filter((after) => !/^ {0,3}>/.test(after))].join('\n').trim();
    return rest.slice(0, MENTION_WORDS_MAX);
  }
  return null;
}

/** A comment that calls the handle, as `gh api repos/{owner}/{repo}/issues/comments` printed it. */
export interface Mention {
  /** The comment's id. */
  id: number;
  /** The issue or pull request it is on. */
  issue: number;
  words: string;
  url: string;
}

/** The comments that call the handle, written by the user (`me`, the login of the user's own gh) since a time. */
export function mentionsFrom(raw: unknown, me: string, handle: string, since: number): Mention[] {
  if (!Array.isArray(raw) || me === '') return [];
  const found: Mention[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const c = item as Record<string, unknown>;
    const user = c['user'] as Record<string, unknown> | null | undefined;
    const login = typeof user?.['login'] === 'string' ? user['login'] : '';
    if (login.toLowerCase() !== me.toLowerCase()) continue;
    const made = typeof c['created_at'] === 'string' ? Date.parse(c['created_at']) : NaN;
    if (!Number.isFinite(made) || made < since) continue;
    const id = Number(c['id']);
    const issue = Number(/\/issues\/(\d+)$/.exec(typeof c['issue_url'] === 'string' ? c['issue_url'] : '')?.[1]);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(issue) || issue <= 0) continue;
    const words = mentionWords(typeof c['body'] === 'string' ? c['body'] : '', handle);
    if (words === null) continue;
    found.push({ id, issue, words, url: typeof c['html_url'] === 'string' ? c['html_url'] : '' });
  }
  return found.sort((a, b) => a.id - b.id);
}

/** The issues `gh issue list --json number,title,body,url` printed, each of its kind. */
export function issuesFrom(raw: unknown): Issue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const word = (value: unknown): string => (typeof value === 'string' ? value : '');
      return { number: Number(item['number']), title: word(item['title']), body: word(item['body']), url: word(item['url']), branch: word(item['headRefName']) || null };
    })
    .filter((issue) => Number.isInteger(issue.number) && issue.number > 0);
}
