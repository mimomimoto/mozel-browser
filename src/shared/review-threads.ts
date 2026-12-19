// A pull request's review threads on lines of the change, read and written through the user's own
// `gh` (main/pull-request.ts runs it). What is read is untrusted data: GitHub's GraphQL answer
// (thread id, resolved or outdated, file, line and side, comments with ids, authors and times).
// What is written is the user's, on a press, after a confirmation that shows it.

interface ThreadComment {
  /** Its database id on the host (what a reply targets). */
  id: number;
  author: string;
  body: string;
  /** Creation time (ISO). */
  at: string;
}

export interface ReviewThread {
  id: string;
  resolved: boolean;
  /** The lines it was on have changed since: it has no line now. */
  outdated: boolean;
  path: string;
  /** The last line it covers, on its side; null when outdated. */
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  comments: ThreadComment[];
}

/** GraphQL query for a pull request's threads (and its head commit, which a new comment is made on). */
export const THREADS_QUERY =
  'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid reviewThreads(first: 100) { nodes { id isResolved isOutdated path line startLine diffSide comments(first: 50) { nodes { databaseId body createdAt author { login } } } } } } } }';

/** GraphQL mutations that resolve or reopen a thread. */
export const RESOLVE_MUTATION = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }';
export const UNRESOLVE_MUTATION = 'mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }';

/** A thread id in GitHub's format: the only kind passed back. */
export const THREAD_ID = /^PRRT_[A-Za-z0-9_-]{4,120}$/;
/** Maximum comment length kept or sent. */
const COMMENT_MAX = 20_000;

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);

/** Threads and head commit from the answer to `THREADS_QUERY`; anything unexpected is dropped. */
export function reviewThreadsFrom(raw: unknown): { head: string | null; threads: ReviewThread[] } {
  const pr = record(record(record(record(raw)?.['data'])?.['repository'])?.['pullRequest']);
  const head = typeof pr?.['headRefOid'] === 'string' && /^[0-9a-f]{40}$/.test(pr['headRefOid']) ? pr['headRefOid'] : null;
  const nodes = record(pr?.['reviewThreads'])?.['nodes'];
  const threads = (Array.isArray(nodes) ? nodes : []).flatMap((node): ReviewThread[] => {
    const t = record(node);
    if (!t || typeof t['id'] !== 'string' || !THREAD_ID.test(t['id']) || typeof t['path'] !== 'string') return [];
    const list = record(t['comments'])?.['nodes'];
    const comments = (Array.isArray(list) ? list : []).flatMap((one): ThreadComment[] => {
      const c = record(one);
      const id = count(c?.['databaseId']);
      if (!c || id === null || typeof c['body'] !== 'string') return [];
      const author = record(c['author'])?.['login'];
      return [{ id, author: typeof author === 'string' ? author.slice(0, 80) : 'someone', body: c['body'].slice(0, COMMENT_MAX), at: typeof c['createdAt'] === 'string' ? c['createdAt'] : '' }];
    });
    if (comments.length === 0) return [];
    return [
      {
        id: t['id'],
        resolved: t['isResolved'] === true,
        outdated: t['isOutdated'] === true,
        path: t['path'].slice(0, 4096),
        line: count(t['line']),
        startLine: count(t['startLine']),
        side: t['diffSide'] === 'LEFT' ? 'LEFT' : 'RIGHT',
        comments,
      },
    ];
  });
  return { head, threads };
}

/** Where a new comment goes: file, line (and start line for a range), side of the change. */
export interface NewComment {
  path: string;
  line: number;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  body: string;
}

/** `gh api` arguments that create a review comment on lines of a pull request's head (REST). Each value is its own argument after its flag, so a body that starts with a dash stays a body. */
export function newCommentArgs(number: number, head: string, comment: NewComment): string[] {
  return [
    'api',
    '--method=POST',
    `repos/{owner}/{repo}/pulls/${number}/comments`,
    `--raw-field=body=${comment.body.slice(0, COMMENT_MAX)}`,
    `--raw-field=commit_id=${head}`,
    `--raw-field=path=${comment.path}`,
    `--field=line=${comment.line}`,
    `--raw-field=side=${comment.side}`,
    ...(comment.startLine !== null && comment.startLine < comment.line ? [`--field=start_line=${comment.startLine}`, `--raw-field=start_side=${comment.side}`] : []),
  ];
}

/** `gh api` arguments that reply to a thread's comment. */
export function replyArgs(number: number, commentId: number, body: string): string[] {
  return ['api', '--method=POST', `repos/{owner}/{repo}/pulls/${number}/comments/${commentId}/replies`, `--raw-field=body=${body.slice(0, COMMENT_MAX)}`];
}
