// Moves work between a task's worktree and the project's own folder without a merge. A task's work (committed or not,
// new files too) goes into the project's checkout as uncommitted changes to try there; the review takes it out again
// (the same patch, reversed). The other way, the user's uncommitted changes in the project's folder go into the task's
// worktree; the folder keeps them.
//
// A change is read through a scratch index (as a checkpoint is), so neither checkout's index is touched, and applied to
// the working files all or nothing (`git apply --check` first): if any file rejects it, nothing changes and the caller
// is told.

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hardenedGit, PLAIN_DIFF_ARGS } from './git.ts';

const HASH = /^[0-9a-f]{40,64}$/;

/** What a checkout has that commit `base` does not, committed or not, new files too, as one binary patch in the files' own bytes (empty when nothing). Null when Git could not tell. */
export async function changesAsPatch(cwd: string, base: string): Promise<Buffer | null> {
  const repo = await hardenedGit(cwd);
  if (!repo || !HASH.test(base)) return null;
  const index = path.join(os.tmpdir(), `mozel-handoff-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  const git = (args: string[]): Promise<{ stdout: Buffer; code: number }> => repo.bytes(['-c', 'core.splitIndex=false', ...args], env);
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

/** The HEAD commit of a checkout; null when it has none. */
export async function checkoutHead(cwd: string): Promise<string | null> {
  const repo = await hardenedGit(cwd);
  if (!repo) return null;
  const head = await repo.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  return head.code === 0 && HASH.test(head.stdout.trim()) ? head.stdout.trim() : null;
}

/** Applies a patch file to a checkout's working files, all or nothing; `reverse` takes it out again. True when it applied. */
export async function applyPatch(cwd: string, file: string, reverse = false): Promise<boolean> {
  const repo = await hardenedGit(cwd);
  if (!repo) return false;
  const way = ['--binary', '--whitespace=nowarn', ...(reverse ? ['-R'] : [])];
  if ((await repo.git(['apply', '--check', ...way, file])).code !== 0) return false;
  return (await repo.git(['apply', ...way, file])).code === 0;
}
