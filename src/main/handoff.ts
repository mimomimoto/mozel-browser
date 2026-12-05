// Work handed between a task's worktree and the project's own folder without a merge (like Codex's Hand off and
// Cursor's "apply locally"). A task's work, committed or not and its new files too, goes into the project's
// checkout as changes that are not committed, to be tried there; it is taken out again from the review (the same patch,
// in reverse). The other way, what the user changed in the project's folder and did not commit goes into the task's
// worktree; the folder keeps it.
//
// A change is read through a scratch index (as a checkpoint is), so neither checkout's own index is touched, and it is
// applied to the working files all or nothing (`git apply --check` first): a file that would not take it leaves
// everything as it was, and says so.

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hardenedGit, PLAIN_DIFF_ARGS } from './git.ts';

const HASH = /^[0-9a-f]{40,64}$/;

/** What a checkout holds that the commit `base` does not, committed or not, new files too: one binary patch ('' when nothing). Null where Git could not tell. */
export async function changesAsPatch(cwd: string, base: string): Promise<string | null> {
  const repo = await hardenedGit(cwd);
  if (!repo || !HASH.test(base)) return null;
  const index = path.join(os.tmpdir(), `mozel-handoff-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  const git = (args: string[]): Promise<{ stdout: string; code: number }> => repo.git(['-c', 'core.splitIndex=false', ...args], env);
  try {
    if ((await git(['read-tree', 'HEAD'])).code !== 0) return null;
    if ((await git(['add', '-A', '--', '.'])).code !== 0) return null;
    const diff = await git(['diff', '--cached', '--binary', ...PLAIN_DIFF_ARGS, '--no-renames', base]);
    return diff.code === 0 ? diff.stdout : null;
  } finally {
    await rm(index, { force: true }).catch(() => undefined);
    await rm(`${index}.lock`, { force: true }).catch(() => undefined);
  }
}

/** The commit a checkout stands on; null where it has none. */
export async function checkoutHead(cwd: string): Promise<string | null> {
  const repo = await hardenedGit(cwd);
  if (!repo) return null;
  const head = await repo.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  return head.code === 0 && HASH.test(head.stdout.trim()) ? head.stdout.trim() : null;
}

/** Applies a patch (a file) to a checkout's working files, all of it or nothing; `reverse` takes it out again. True when it went in. */
export async function applyPatch(cwd: string, file: string, reverse = false): Promise<boolean> {
  const repo = await hardenedGit(cwd);
  if (!repo) return false;
  const way = ['--binary', '--whitespace=nowarn', ...(reverse ? ['-R'] : [])];
  if ((await repo.git(['apply', '--check', ...way, file])).code !== 0) return false;
  return (await repo.git(['apply', ...way, file])).code === 0;
}
