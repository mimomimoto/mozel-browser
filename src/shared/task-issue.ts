// The issue a task was started from: stored with the task, shown in its review as a link back, and
// named in its pull request with a closing keyword, which the user sees in the body before opening
// and may remove. GitHub and GitLab close "#12" of the same repository on merge; Linear closes
// "ENG-12" (its magic words). Pure: the card and issue rules supply it (components/tasks.ts,
// main/app.ts), main stores it (main/tasks.ts).

export interface TaskIssue {
  /** The host's name for it: "#12", or Linear's "ENG-12". */
  name: string;
  title: string;
  /** Its page on the host (https). */
  url: string;
}

/** "#12" or a tracker's key ("ENG-12"). */
const ISSUE_NAME = /^(#\d{1,9}|[A-Z][A-Z0-9]{0,9}-\d{1,9})$/;
const ISSUE_TITLE_MAX = 300;
const ISSUE_URL_MAX = 2000;

/** A stored or given issue, validated, or null: a known name shape, a one-line title, an https page. */
export function taskIssueFrom(raw: unknown): TaskIssue | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { name, title, url } = raw as Record<string, unknown>;
  if (typeof name !== 'string' || !ISSUE_NAME.test(name)) return null;
  if (typeof title !== 'string' || typeof url !== 'string' || url.length > ISSUE_URL_MAX) return null;
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return null;
  }
  if (page.protocol !== 'https:' || page.username !== '' || page.password !== '') return null;
  const line = title.replace(/\s+/g, ' ').trim().slice(0, ISSUE_TITLE_MAX);
  return { name, title: line, url: page.href };
}

/** The line that closes the issue when the pull request is merged. */
export function closingLine(issue: TaskIssue): string {
  return `Closes ${issue.name}`;
}

/** Whether the text already names the issue with a closing keyword (GitHub's and Linear's: close, fix, resolve and their forms). */
export function namesClosing(body: string, issue: TaskIssue): boolean {
  const name = issue.name.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
  return new RegExp(`\\b(close[sd]?|closing|fix(e[sd])?|fixing|resolve[sd]?|resolving)\\b:?\\s+${name}(?![0-9A-Za-z-])`, 'i').test(body);
}

/** A pull request body with the closing line appended, unless the text already closes the issue. */
export function withClosingLine(body: string, issue: TaskIssue): string {
  if (namesClosing(body, issue)) return body;
  const kept = body.replace(/\s+$/, '');
  return kept === '' ? closingLine(issue) : `${kept}\n\n${closingLine(issue)}`;
}
