// What a project asks of its tasks' worktrees, in `.mozel/worktree.json`: `{ "sparse": ["src/app", "docs"] }` checks
// out only those folders (git's cone mode also keeps the top-level files), for a project too big to check out whole.
// Pure: main reads the file and passes its text here.

/** The most folders it may name. */
export const SPARSE_MAX = 64;

/** A project folder named from the root: no `..` escape, nothing git would read as an option. */
const FOLDER = /^(?!-)(?!.*(?:^|\/)\.\.?(?:\/|$))[\p{L}\p{N}._@+ -]+(?:\/[\p{L}\p{N}._@+ -]+)*$/u;

interface WorktreeSpec {
  /** The folders a worktree checks out (empty: everything). */
  sparse: string[];
}

/** The spec a project's file asks for, or why it was rejected (shown on the task; the worktree is then checked out whole). */
export function worktreeSpecFrom(text: string): WorktreeSpec | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return '.mozel/worktree.json is not JSON';
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return '.mozel/worktree.json is not an object';
  const sparse = (raw as { sparse?: unknown }).sparse;
  if (sparse === undefined) return { sparse: [] };
  if (!Array.isArray(sparse) || sparse.some((one) => typeof one !== 'string')) return '“sparse” in .mozel/worktree.json is a list of folders';
  if (sparse.length > SPARSE_MAX) return `“sparse” names ${SPARSE_MAX} folders at most`;
  const folders = [...new Set((sparse as string[]).map((one) => one.trim().replace(/\/+$/, '')))].filter((one) => one !== '');
  const bad = folders.find((one) => !FOLDER.test(one));
  if (bad !== undefined) return `“${bad.slice(0, 80)}” is not a folder of the project, named from its top`;
  return { sparse: folders };
}
