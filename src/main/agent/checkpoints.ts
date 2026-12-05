// Checkpoints: the workspace as it stood before and after each turn of an agent, so that a turn
// can be read ("what did this one change?") and taken back (docs/decisions/0007-agent-ui.md).
//
// A checkpoint is a commit that no branch names: the whole work tree, new files included, is
// written as a tree through an index of Mozel's own (the user's index is never touched), and a
// ref under `refs/mozel/checkpoints/` keeps it from being collected. The recipe is T3 Code's
// (apps/server/src/vcs/GitVcsDriverCore.ts, MIT): a scratch `GIT_INDEX_FILE`, `read-tree`,
// `add -A`, `write-tree`, `commit-tree`, `update-ref`.
//
// Everything here runs through the hardened runner of main/git.ts: no hooks, no file-system
// monitor, nothing fetched, and none of the filters the repository itself names. A checkpoint
// is made without the user's click, at every turn, so it must not be a way for a repository to
// run something. (A file such a filter would have rewritten is kept as it is on disk.)

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hardenedGit, parseNameStatus, PLAIN_DIFF_ARGS } from '../git.ts';

const HASH = /^[0-9a-f]{40,64}$/;
/** `refs/mozel/checkpoints/<thread>/<name>`: ids and names Mozel made, nothing else. */
const REF = /^refs\/mozel\/checkpoints\/[A-Za-z0-9-]{1,64}\/[A-Za-z0-9-]{1,80}$/;
export const checkpointRef = (threadId: string, name: string): string => `refs/mozel/checkpoints/${threadId}/${name}`;

/** More new files than this and a checkpoint keeps to the files Git tracks (a folder of dependencies that is not ignored). */
const UNTRACKED_MAX = 20_000;
const PARTIAL_MARK = 'tracked files only';
const DIFF_MAX = 400_000;

/** Who a checkpoint commit is by: never the user's own name, and it must not need one to be configured. */
const IDENTITY = { GIT_AUTHOR_NAME: 'Mozel', GIT_AUTHOR_EMAIL: 'checkpoints@mozel.invalid', GIT_COMMITTER_NAME: 'Mozel', GIT_COMMITTER_EMAIL: 'checkpoints@mozel.invalid' };

export interface Checkpoint {
  commit: string;
  /** Only the files Git tracks are in it: too many new ones to take along. */
  partial: boolean;
}

/**
 * Writes the work tree that holds `cwd` as a checkpoint and names it `ref`. Null where there is
 * nothing to do it with: no repository, a Git too old to be kept from running the repository's
 * programs, or Git failing on the way.
 */
export async function captureCheckpoint(cwd: string, ref: string): Promise<Checkpoint | null> {
  if (!REF.test(ref)) return null;
  const repo = await hardenedGit(cwd);
  if (!repo) return null;
  const index = path.join(os.tmpdir(), `mozel-index-${randomUUID()}`);
  // The scratch index: no split index (it would leave a shared index file beside the scratch one).
  const env = { ...IDENTITY, GIT_INDEX_FILE: index };
  const git = (args: string[]): Promise<{ stdout: string; code: number }> => repo.git(['-c', 'core.splitIndex=false', ...args], env);
  try {
    const head = await repo.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const parent = head.code === 0 && HASH.test(head.stdout.trim()) ? head.stdout.trim() : null;
    if (parent && (await git(['read-tree', parent])).code !== 0) return null;
    const others = await repo.git(['ls-files', '--others', '--exclude-standard', '-z']);
    const partial = others.code !== 0 || others.stdout.split('\0').length - 1 > UNTRACKED_MAX;
    if ((await git(['add', partial ? '-u' : '-A', '--', '.'])).code !== 0) return null;
    const tree = await git(['write-tree']);
    if (tree.code !== 0 || !HASH.test(tree.stdout.trim())) return null;
    const message = partial ? `mozel checkpoint (${PARTIAL_MARK})` : 'mozel checkpoint';
    const commit = await git(['commit-tree', tree.stdout.trim(), ...(parent ? ['-p', parent] : []), '-m', message]);
    const hash = commit.stdout.trim();
    if (commit.code !== 0 || !HASH.test(hash)) return null;
    if ((await repo.git(['update-ref', ref, hash])).code !== 0) return null;
    return { commit: hash, partial };
  } finally {
    await rm(index, { force: true }).catch(() => undefined);
    await rm(`${index}.lock`, { force: true }).catch(() => undefined);
  }
}

/** The files that differ between two checkpoints. */
export async function checkpointFiles(cwd: string, from: string, to: string): Promise<Array<{ path: string; status: string }>> {
  if (!HASH.test(from) || !HASH.test(to) || from === to) return [];
  const repo = await hardenedGit(cwd);
  if (!repo) return [];
  const { stdout, code } = await repo.git(['diff', '--name-status', '-z', '--no-renames', from, to]);
  return code === 0 ? parseNameStatus(stdout).sort((a, b) => a.path.localeCompare(b.path)) : [];
}

/** What one file was before and after, as a diff between two checkpoints. */
export async function checkpointDiff(cwd: string, from: string, to: string, file: string): Promise<string> {
  if (!HASH.test(from) || !HASH.test(to) || file === '' || path.isAbsolute(file) || file.split('/').includes('..')) return '';
  const repo = await hardenedGit(cwd);
  if (!repo) return '';
  const { stdout } = await repo.git(['diff', ...PLAIN_DIFF_ARGS, from, to, '--', file]);
  return stdout.length > DIFF_MAX ? `${stdout.slice(0, DIFF_MAX)}\n… the rest of this diff is left out …\n` : stdout;
}

export interface RestoreResult {
  ok: boolean;
  message: string;
}

/**
 * Puts the work tree back to a checkpoint: every file as it was then, and what was made since
 * taken away (what Git ignores stays). `moveBranch`: the branch goes back too, to where it stood
 * when the checkpoint was made (commits made since stay findable in the reflog); without it the
 * branch stays and the files alone go back.
 *
 * `undoRef` is given a checkpoint of how things are right now, first: taking back can itself be
 * taken back by hand (`git restore --source <ref> --worktree -- .`).
 */
export async function restoreCheckpoint(cwd: string, commit: string, options: { moveBranch: boolean; undoRef: string }): Promise<RestoreResult> {
  if (!HASH.test(commit)) return { ok: false, message: 'Not a checkpoint' };
  const repo = await hardenedGit(cwd);
  if (!repo) return { ok: false, message: 'There is no repository here to take the files back in' };
  const subject = await repo.git(['log', '-1', '--format=%s%x00%P', commit]);
  if (subject.code !== 0) return { ok: false, message: 'That checkpoint is gone' };
  const [said = '', parents = ''] = subject.stdout.trim().split('\0');
  const partial = said.includes(PARTIAL_MARK);
  const parent = parents.split(' ')[0] ?? '';
  // How things are now, kept before anything is changed. Without it nothing is changed.
  if (!(await captureCheckpoint(repo.root, options.undoRef))) return { ok: false, message: 'The state before taking back could not be kept, so nothing was changed' };
  if (options.moveBranch && HASH.test(parent)) {
    const head = await repo.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    // Only back along its own history: a branch that went somewhere else since is left where it is.
    if (head.code === 0 && head.stdout.trim() !== parent && (await repo.git(['merge-base', '--is-ancestor', parent, 'HEAD'])).code === 0) {
      if ((await repo.git(['reset', '--soft', parent])).code !== 0) return { ok: false, message: 'The branch could not be moved back' };
    }
  }
  if ((await repo.git(['restore', '--source', commit, '--worktree', '--staged', '--', '.'])).code !== 0) return { ok: false, message: 'Git could not put the files back' };
  // What was made since: not in the checkpoint, so not in the index now. A checkpoint that left
  // new files out knows nothing of them: there nothing is taken away.
  if (!partial) for (let round = 0; round < 3; round += 1) if ((await repo.git(['clean', '-fd', '--', '.'])).stdout.trim() === '') break;
  // The index goes back to what the branch has: what was new and not added then is so again.
  await repo.git(['reset', '--quiet', '--', '.']);
  return { ok: true, message: partial ? 'The files Git tracks are back; new files were left as they are' : '' };
}

/** Lets a conversation's checkpoints go: its refs are removed, and Git collects the commits in its own time. */
export async function dropCheckpoints(cwd: string, threadId: string): Promise<void> {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(threadId)) return;
  const repo = await hardenedGit(cwd);
  if (!repo) return;
  const listed = await repo.git(['for-each-ref', '--format=%(refname)', `refs/mozel/checkpoints/${threadId}/`]);
  if (listed.code !== 0) return;
  for (const ref of listed.stdout.split('\n').map((line) => line.trim())) if (REF.test(ref)) await repo.git(['update-ref', '-d', ref]);
}
