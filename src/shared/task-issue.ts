// The issue a task was started from (Copilot's coding agent opens its pull request with "Fixes #12",
// Devin and Conductor keep the ticket with the session): kept with the task, shown in its review as a way back to the
// issue, and named in its pull request with a closing word, which the user sees in the body before it is opened and may
// take out. GitHub and GitLab close "#12" of the same repository on merge; Linear closes "ENG-12" (its magic words).
// Pure: the card and the issue rules give it (components/tasks.ts, main/app.ts), main keeps it (main/tasks.ts).

export interface TaskIssue {
  /** How the host names it: "#12", or Linear's "ENG-12". */
  name: string;
  title: string;
  /** Its page on the host (https). */
  url: string;
}

/** "#12" or a tracker's key ("ENG-12"). */
export const ISSUE_NAME = /^(#\d{1,9}|[A-Z][A-Z0-9]{0,9}-\d{1,9})$/;
export const ISSUE_TITLE_MAX = 300;
export const ISSUE_URL_MAX = 2000;

/** A kept or given issue as it may be trusted, or null: its name of a known shape, a title of one line, an https page. */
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

/** Whether words already name the issue with a closing word (GitHub's and Linear's: close, fix, resolve and their forms). */
export function namesClosing(body: string, issue: TaskIssue): boolean {
  const name = issue.name.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
  return new RegExp(`\\b(close[sd]?|closing|fix(e[sd])?|fixing|resolve[sd]?|resolving)\\b:?\\s+${name}(?![0-9A-Za-z-])`, 'i').test(body);
}

/** A pull request's body with the closing line at its end, unless the words already close the issue. */
export function withClosingLine(body: string, issue: TaskIssue): string {
  if (namesClosing(body, issue)) return body;
  const kept = body.replace(/\s+$/, '');
  return kept === '' ? closingLine(issue) : `${kept}\n\n${closingLine(issue)}`;
}
