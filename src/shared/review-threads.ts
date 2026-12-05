// A pull request's review threads on lines of the change, read and written through the user's own `gh`
// (main/pull-request.ts runs it). What is read is data: GitHub's GraphQL answer, shaped as a real answer has it
// (a thread's id, whether it is resolved or outdated, its file, line and side, its comments with their
// numbers, authors and times). What is written is the user's, on a press, after a question that shows it.

/** One comment of a thread. */
export interface ThreadComment {
  /** Its number on the host (what a reply answers). */
  id: number;
  author: string;
  body: string;
  /** When it was written (ISO). */
  at: string;
}

/** A thread on lines of a pull request's change. */
export interface ReviewThread {
  id: string;
  resolved: boolean;
  /** The lines it was on have changed since: it has no line now. */
  outdated: boolean;
  path: string;
  /** The last line it is on, on its side; null when outdated. */
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  comments: ThreadComment[];
}

/** The question for a pull request's threads (and its head, which a new comment is made on). */
export const THREADS_QUERY =
  'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid reviewThreads(first: 100) { nodes { id isResolved isOutdated path line startLine diffSide comments(first: 50) { nodes { databaseId body createdAt author { login } } } } } } } }';

/** A thread resolved, or opened again. */
export const RESOLVE_MUTATION = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }';
export const UNRESOLVE_MUTATION = 'mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }';

/** A thread's id as GitHub gives it: what may be passed back. */
export const THREAD_ID = /^PRRT_[A-Za-z0-9_-]{4,120}$/;
/** At most this much of a comment is kept, or sent. */
export const COMMENT_MAX = 20_000;

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);

/** The threads of the answer to `THREADS_QUERY`, and the head commit; nothing that is not as expected. */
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

/** Where a new comment goes: a file, a line (and a first line, for several), a side of the change. */
export interface NewComment {
  path: string;
  line: number;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  body: string;
}

/**
 * The arguments of `gh api` that write a new comment on lines of a pull request's change (REST: a review comment on
 * its head). Each value stands in one argument with its switch, so a body that begins with a dash is still a body.
 */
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

/** The arguments of `gh api` that answer a comment of a thread. */
export function replyArgs(number: number, commentId: number, body: string): string[] {
  return ['api', '--method=POST', `repos/{owner}/{repo}/pulls/${number}/comments/${commentId}/replies`, `--raw-field=body=${body.slice(0, COMMENT_MAX)}`];
}
