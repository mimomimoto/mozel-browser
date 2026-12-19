// Git commands that change the user's repository for a task (docs/SECURITY.md): a worktree and a branch for the task, a
// commit of its changes, a merge into its base branch, a push, and removing the worktree and branch again.
//
// These run as the same command would in that folder's terminal, with the repository's own hooks and configuration: a
// commit that skipped the project's pre-commit hook would be the wrong commit. main/git.ts only reads and lets a
// repository run nothing; these differ because they run only for a task the user made in a project they chose, and only
// on the user's click. Every name passed is one Mozel made (`mozel/…`, a folder under its worktrees) or one Git listed,
// checked again here; nothing goes through a shell; and no command may wait for a password in a window that is not
// there.

import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { includeRules, isPlainRef, isTaskBranch } from '../shared/tasks.ts';
import { parsePorcelain, untrackedMatching } from './git.ts';

export interface GitResult {
  ok: boolean;
  /** Git's output in a line or two, for the user. */
  message: string;
}

/** Variables that point Git at another repository, set when Mozel itself was started from inside Git. */
const ELSEWHERE = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
const HASH = /^[0-9a-f]{40,64}$/;

function git(args: string[], cwd: string, timeoutMs = 120_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const name of ELSEWHERE) delete env[name];
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 4_000_000, timeout: timeoutMs }, (err, stdout, stderr) => {
      const code = err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : err ? 1 : 0;
      // A program that could not start (no git) reports in the error, not on stderr.
      const failed = err instanceof Error ? err.message : '';
      resolve({ code, stdout: typeof stdout === 'string' ? stdout : '', stderr: typeof stderr === 'string' && stderr !== '' ? stderr : failed });
    });
  });
}

/** The last lines of a command's output, without the hints Git adds for a person at a terminal. */
function said(result: { stdout: string; stderr: string }, fallback: string): string {
  const lines = `${result.stderr}\n${result.stdout}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('hint:'));
  const text = lines.slice(-3).join(' · ');
  return (text === '' ? fallback : text).slice(0, 400);
}

const inside = (folder: string, parent: string): boolean => path.resolve(folder).startsWith(`${path.resolve(parent)}${path.sep}`);

/** A new branch at `commit`, checked out in a new worktree at `folder`. It has no upstream: it is the task's own. */
export async function addWorktree(main: string, folder: string, branch: string, commit: string, sparse: readonly string[] = []): Promise<GitResult> {
  if (!isTaskBranch(branch) || !HASH.test(commit) || !path.isAbsolute(folder)) return { ok: false, message: 'Not a name Mozel makes' };
  await mkdir(path.dirname(folder), { recursive: true });
  const result = await git(['worktree', 'add', '--no-track', ...(sparse.length > 0 ? ['--no-checkout'] : []), '-b', branch, folder, commit], main);
  if (result.code !== 0) return { ok: false, message: said(result, 'git worktree add failed') };
  return sparse.length > 0 ? checkOutInPart(folder, sparse) : { ok: true, message: '' };
}

/**
 * A worktree made without a checkout, then checked out in part (`.mozel/worktree.json`): the named folders and the
 * top-level files (cone mode). Git keeps it for this worktree only (`extensions.worktreeConfig`); the project's own
 * checkout stays whole.
 */
async function checkOutInPart(folder: string, sparse: readonly string[]): Promise<GitResult> {
  const set = await git(['sparse-checkout', 'set', '--cone', ...sparse], folder);
  if (set.code !== 0) return { ok: false, message: said(set, 'git sparse-checkout set failed') };
  const read = await git(['read-tree', '-mu', 'HEAD'], folder);
  return read.code === 0 ? { ok: true, message: '' } : { ok: false, message: said(read, 'git read-tree failed') };
}

/** Sets up a new worktree's submodules as the project's checkout has them. */
export async function initSubmodules(folder: string): Promise<GitResult> {
  if (!path.isAbsolute(folder)) return { ok: false, message: 'Not a folder' };
  const result = await git(['submodule', 'update', '--init', '--recursive'], folder);
  return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: said(result, 'git submodule update failed') };
}

/** Removes a task's worktree. `force`: also with uncommitted changes. A folder already gone is pruned. */
export async function removeWorktree(main: string, folder: string, worktreesDir: string, force: boolean): Promise<GitResult> {
  // Only a folder under Mozel's worktrees, never the project's own checkout, whatever a task's record says.
  if (!inside(folder, worktreesDir)) return { ok: false, message: 'Not one of Mozel’s worktrees' };
  const result = await git(['worktree', 'remove', ...(force ? ['--force'] : []), folder], main);
  if (result.code === 0) return { ok: true, message: '' };
  await git(['worktree', 'prune'], main);
  const listed = await git(['worktree', 'list', '--porcelain'], main);
  const still = listed.stdout.split('\n').some((line) => line === `worktree ${folder}`);
  return still ? { ok: false, message: said(result, 'git worktree remove failed') } : { ok: true, message: '' };
}

/** Makes a task's worktree again from its branch, where it was (it was removed while its conversation was settled). */
export async function restoreWorktree(main: string, folder: string, branch: string, worktreesDir: string, sparse: readonly string[] = []): Promise<GitResult> {
  if (!isTaskBranch(branch) || !inside(folder, worktreesDir)) return { ok: false, message: 'Not one of Mozel’s worktrees' };
  // Prune Git's record of the removed folder first.
  await git(['worktree', 'prune'], main);
  await mkdir(path.dirname(folder), { recursive: true });
  const result = await git(['worktree', 'add', ...(sparse.length > 0 ? ['--no-checkout'] : []), folder, branch], main);
  if (result.code !== 0) return { ok: false, message: said(result, 'git worktree add failed') };
  return sparse.length > 0 ? checkOutInPart(folder, sparse) : { ok: true, message: '' };
}

/** Deletes a task's branch. Without `force` Git refuses an unmerged one, which is the point. */
export async function deleteBranch(main: string, branch: string, force: boolean): Promise<GitResult> {
  if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
  const result = await git(['branch', force ? '-D' : '-d', branch], main);
  return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: said(result, 'git branch -d failed') };
}

/** Commits everything changed in the folder, new files included, with this message. */
export async function commitAll(folder: string, message: string): Promise<GitResult> {
  const subject = message.trim();
  if (subject === '') return { ok: false, message: 'A commit needs a message' };
  const added = await git(['add', '-A'], folder);
  if (added.code !== 0) return { ok: false, message: said(added, 'git add failed') };
  const staged = await git(['diff', '--cached', '--quiet'], folder);
  if (staged.code === 0) return { ok: false, message: 'Nothing to commit' };
  const result = await git(['commit', '-m', subject], folder);
  // On success Mozel's own word; Git's output (a diffstat, a hook's output) only on failure.
  return result.code === 0 ? { ok: true, message: 'Committed' } : { ok: false, message: said(result, 'git commit failed') };
}

/**
 * Merges a task's branch into its base branch in the main checkout. Only when that checkout is on the base branch and
 * has no uncommitted changes in tracked files: Mozel never switches the user's checkout or mixes a merge into their work
 * in progress. A conflicting merge is aborted and reported.
 */
export async function mergeInto(main: string, base: string, branch: string): Promise<GitResult> {
  if (!isTaskBranch(branch) || !isPlainRef(base)) return { ok: false, message: 'Not a name Mozel can pass on' };
  const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], main);
  if (on.code !== 0 || on.stdout.trim() !== base) return { ok: false, message: `The project is on ${on.stdout.trim() || 'no branch'}, not on ${base}: switch it to ${base} first` };
  const status = await git(['status', '--porcelain', '--untracked-files=no'], main);
  if (status.code !== 0 || status.stdout.trim() !== '') return { ok: false, message: `${base} has changes that are not committed: commit or stash them first` };
  const result = await git(['merge', '--no-edit', branch], main);
  if (result.code === 0) return { ok: true, message: `Merged into ${base}` };
  const midway = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], main);
  if (midway.code === 0) await git(['merge', '--abort'], main);
  return { ok: false, message: midway.code === 0 ? `It does not merge cleanly into ${base} (taken back): bring ${base} into the task first` : said(result, 'git merge failed') };
}

/**
 * Merges a child task's branch into its lead's branch inside the lead's worktree, where the lead's branch is checked out
 * so nothing else may move it. Only with nothing staged there, when `merge-tree` finds no conflict (read by its exit
 * code), and when no file the merge would change has uncommitted changes. On any refusal nothing moves and nothing is
 * left half-done.
 */
export async function mergeInWorktree(folder: string, into: string, branch: string): Promise<GitResult & { conflicts?: string[]; overlap?: string[] }> {
  if (!isTaskBranch(branch) || !isPlainRef(into)) return { ok: false, message: 'Not a name Mozel can pass on' };
  const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], folder);
  if (on.code !== 0 || on.stdout.trim() !== into) return { ok: false, message: `The lead’s worktree is not on ${into}` };
  const staged = await git(['diff', '--cached', '--quiet'], folder);
  if (staged.code !== 0) return { ok: false, message: `${into} has staged changes: commit them first` };
  const tree = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', branch], folder);
  if (tree.code === 1) {
    const conflicts = tree.stdout.split('\n').slice(1).map((line) => line.trim()).filter(Boolean).slice(0, 20);
    const named = conflicts.length > 0 ? ` in ${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? ` and ${conflicts.length - 3} more` : ''}` : '';
    return { ok: false, message: `It conflicts with ${into}${named}: bring ${into} into the task and resolve it there`, conflicts };
  }
  const merged = tree.stdout.split('\n')[0]?.trim() ?? '';
  if (tree.code !== 0 || !/^[0-9a-f]{40,64}$/.test(merged)) return { ok: false, message: said(tree, 'git merge-tree failed') };
  const [touched, status] = await Promise.all([git(['diff', '--name-only', '-z', 'HEAD', merged], folder), git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], folder)]);
  const local = new Set(parsePorcelain(status.stdout).map((entry) => entry.path));
  const overlap = touched.stdout.split('\0').filter((file) => file !== '' && local.has(file));
  if (overlap.length > 0) {
    const named = `${overlap.slice(0, 3).join(', ')}${overlap.length > 3 ? ` and ${overlap.length - 3} more` : ''}`;
    return { ok: false, message: `The lead has changes it has not committed in ${named}: they are committed first`, overlap };
  }
  // Always a merge commit (never a fast-forward), so the child's work stays one piece on the lead's line and can be
  // reverted as one.
  const result = await git(['merge', '--no-ff', '--no-edit', branch], folder);
  if (result.code === 0) return { ok: true, message: `Merged into ${into}` };
  const midway = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], folder);
  if (midway.code === 0) await git(['merge', '--abort'], folder);
  return { ok: false, message: said(result, 'git merge failed') };
}

/**
 * Merges the task's base branch into its own branch in the task's worktree (a merge, so its commits stay). Only with
 * nothing uncommitted. A conflict is left in place, its files named, for the agent or user to resolve; `abortMerge`
 * undoes it. A base that exists only on the remote is merged from there.
 */
export async function mergeBaseIn(folder: string, base: string): Promise<GitResult & { conflicts: string[] }> {
  if (!isPlainRef(base)) return { ok: false, message: 'Not a name Mozel can pass on', conflicts: [] };
  const status = await git(['status', '--porcelain', '--untracked-files=no'], folder);
  if (status.code !== 0 || status.stdout.trim() !== '') return { ok: false, message: 'The task has changes that are not committed: commit them first', conflicts: [] };
  const local = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${base}`], folder)).code === 0;
  const from = local ? base : `origin/${base}`;
  const result = await git(['merge', '--no-edit', from], folder);
  if (result.code === 0) return { ok: true, message: /Already up to date/i.test(result.stdout) ? `Already up to date with ${base}` : `Brought ${base} in`, conflicts: [] };
  const midway = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], folder);
  if (midway.code !== 0) return { ok: false, message: said(result, 'git merge failed'), conflicts: [] };
  const conflicts = (await git(['diff', '--name-only', '--diff-filter=U'], folder)).stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  return { ok: false, message: `${conflicts.length} ${conflicts.length === 1 ? 'file conflicts' : 'files conflict'} with ${base}`, conflicts };
}

/** Aborts a merge left half-done. */
export async function abortMerge(folder: string): Promise<void> {
  await git(['merge', '--abort'], folder);
}

/** A path inside the worktree as Git names it: relative, no `..`, not readable as an option. */
function isInnerPath(file: string): boolean {
  return file !== '' && !file.startsWith('-') && !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');
}

/** Commits only the chosen files; other changes stay uncommitted. */
export async function commitSome(folder: string, message: string, files: readonly string[]): Promise<GitResult> {
  const subject = message.trim();
  if (subject === '') return { ok: false, message: 'A commit needs a message' };
  if (files.length === 0) return { ok: false, message: 'No file is chosen' };
  if (!files.every(isInnerPath)) return { ok: false, message: 'Not a file of the task' };
  const added = await git(['add', '-A', '--', ...files], folder);
  if (added.code !== 0) return { ok: false, message: said(added, 'git add failed') };
  const staged = await git(['diff', '--cached', '--quiet', '--', ...files], folder);
  if (staged.code === 0) return { ok: false, message: 'Nothing of those files to commit' };
  const result = await git(['commit', '-m', subject, '--', ...files], folder);
  return result.code === 0 ? { ok: true, message: `Committed ${files.length} ${files.length === 1 ? 'file' : 'files'}` } : { ok: false, message: said(result, 'git commit failed') };
}

/**
 * Commits what was chosen: whole files, and parts of files as patches of their diff against HEAD (`hunksPatch` in
 * shared/diff-view.ts). The index is reset to HEAD first, so only the chosen changes are committed and nothing an agent
 * had staged; the rest stays uncommitted in the worktree.
 */
export async function commitChosen(folder: string, message: string, whole: readonly string[], parts: ReadonlyArray<{ path: string; patch: string }>): Promise<GitResult> {
  const subject = message.trim();
  if (subject === '') return { ok: false, message: 'A commit needs a message' };
  if (whole.length === 0 && parts.length === 0) return { ok: false, message: 'No change is chosen' };
  if (!whole.every(isInnerPath) || !parts.every((part) => isInnerPath(part.path))) return { ok: false, message: 'Not a file of the task' };
  const reset = await git(['reset', '-q'], folder);
  if (reset.code !== 0) return { ok: false, message: said(reset, 'git reset failed') };
  if (whole.length > 0) {
    const added = await git(['add', '-A', '--', ...whole], folder);
    if (added.code !== 0) return { ok: false, message: said(added, 'git add failed') };
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-commit-'));
  try {
    for (const [index, part] of parts.entries()) {
      const file = path.join(dir, `${index}.patch`);
      await writeFile(file, part.patch);
      const applied = await git(['apply', '--cached', '--whitespace=nowarn', file], folder);
      if (applied.code !== 0) {
        await git(['reset', '-q'], folder);
        return { ok: false, message: `${part.path} changed since it was shown: look at it again (${said(applied, 'git apply failed')})` };
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const staged = await git(['diff', '--cached', '--quiet'], folder);
  if (staged.code === 0) return { ok: false, message: 'Nothing of what was chosen to commit' };
  const result = await git(['commit', '-q', '-m', subject], folder);
  const count = whole.length + parts.length;
  return result.code === 0 ? { ok: true, message: `Committed ${parts.length > 0 ? 'the chosen changes of ' : ''}${count} ${count === 1 ? 'file' : 'files'}` } : { ok: false, message: said(result, 'git commit failed') };
}

/**
 * Puts a file back as it was at `commit` (the task's start), as an uncommitted change: the task's change to it is
 * reverted. A file that did not exist then is removed.
 */
export async function restoreFileTo(folder: string, commit: string, file: string): Promise<GitResult> {
  if (!isInnerPath(file) || !/^[0-9a-f]{40,64}$/.test(commit)) return { ok: false, message: 'Not a file of the task' };
  const existed = (await git(['cat-file', '-e', `${commit}:${file}`], folder)).code === 0;
  if (existed) {
    const result = await git(['restore', '--source', commit, '--staged', '--worktree', '--', file], folder);
    return result.code === 0 ? { ok: true, message: `${file} is as it was` } : { ok: false, message: said(result, 'git restore failed') };
  }
  await git(['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', file], folder);
  await rm(path.join(folder, file), { force: true });
  return { ok: true, message: `${file} is gone again` };
}

/** Pushes a task's branch to `origin` and makes that its upstream. */
export async function pushBranch(folder: string, branch: string): Promise<GitResult> {
  if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
  const result = await git(['push', '--set-upstream', 'origin', branch], folder, 90_000);
  return result.code === 0 ? { ok: true, message: 'Pushed' } : { ok: false, message: said(result, 'git push failed') };
}

/** The commit a branch (or another plain ref) points at, or null. */
export async function headOf(main: string, ref: string): Promise<string | null> {
  if (!isPlainRef(ref)) return null;
  const result = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], main);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** Fetches a branch so its remote-tracking ref is current; false when the remote could not be asked. */
export async function fetchBranch(main: string, branch: string): Promise<boolean> {
  if (!isPlainRef(branch)) return false;
  return (await git(['fetch', '--quiet', 'origin', branch], main, 90_000)).code === 0;
}

/**
 * Rebases a task's own commits (those after `from`) onto `onto` in its worktree. On a conflict the rebase is aborted
 * and the files that would need resolving by hand are named.
 */
export async function rebaseOnto(folder: string, branch: string, onto: string, from: string): Promise<GitResult> {
  if (!isTaskBranch(branch) || !isPlainRef(onto) || !/^[0-9a-f]{7,64}$/.test(from)) return { ok: false, message: 'Not a branch Mozel made' };
  const result = await git(['rebase', '--onto', onto, from, branch], folder);
  if (result.code === 0) return { ok: true, message: 'Moved' };
  const conflicts = (await git(['diff', '--name-only', '--diff-filter=U'], folder)).stdout.trim().split('\n').filter(Boolean);
  await git(['rebase', '--abort'], folder);
  return { ok: false, message: conflicts.length > 0 ? `It does not move by itself: ${conflicts.slice(0, 5).join(', ')} would have to be put together by hand. It stays where it was.` : said(result, 'git rebase failed') };
}

/** After a rebase: replaces the remote branch, but only while it is still what was pushed from here. */
export async function pushMoved(folder: string, branch: string): Promise<GitResult> {
  if (!isTaskBranch(branch)) return { ok: false, message: 'Not a branch Mozel made' };
  const result = await git(['push', '--force-with-lease', 'origin', branch], folder, 90_000);
  return result.code === 0 ? { ok: true, message: 'Pushed' } : { ok: false, message: said(result, 'git push failed') };
}

/** Whether everything on `branch` is already in `base`. */
export async function isMergedInto(main: string, branch: string, base: string): Promise<boolean> {
  if (!isTaskBranch(branch) || !isPlainRef(base)) return false;
  return (await git(['merge-base', '--is-ancestor', branch, base], main)).code === 0;
}

/** Reverts a patch in a working tree (`git apply -R`), uncommitted. */
export async function reverseApply(folder: string, patch: string): Promise<GitResult> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-hunk-'));
  const file = path.join(dir, 'change.patch');
  try {
    await writeFile(file, patch);
    const result = await git(['apply', '-R', '--whitespace=nowarn', file], folder);
    return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: said(result, 'git apply -R failed') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The branch exists elsewhere: it has an upstream, or a remote has a branch of its name. Unknown counts as yes. */
export async function isKnownElsewhere(main: string, branch: string): Promise<boolean> {
  const [upstream, remotes] = await Promise.all([git(['config', '--get', `branch.${branch}.remote`], main), git(['for-each-ref', '--format=%(refname)', 'refs/remotes'], main)]);
  if (upstream.code === 0 && upstream.stdout.trim() !== '') return true;
  if (remotes.code !== 0) return true;
  return remotes.stdout.split('\n').some((ref) => ref.trim().endsWith(`/${branch}`));
}

/** Renames a Mozel branch to another Mozel name; a worktree that has it checked out follows (git moves its HEAD). */
export async function renameTaskBranch(main: string, from: string, to: string): Promise<GitResult> {
  if (!isTaskBranch(from) || !isTaskBranch(to)) return { ok: false, message: 'Not a branch Mozel made' };
  const result = await git(['branch', '-m', from, to], main);
  return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: said(result, 'git branch -m failed') };
}

/** Whether `origin` has the branch exactly as it is here (pushed, nothing since). */
export async function isPushed(main: string, branch: string): Promise<boolean> {
  if (!isTaskBranch(branch)) return false;
  const [here, there] = await Promise.all([git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], main), git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], main)]);
  return here.code === 0 && there.code === 0 && here.stdout.trim() !== '' && here.stdout.trim() === there.stdout.trim();
}

const INCLUDE_FILE = '.worktreeinclude';
const INCLUDE_MOST_FILES = 2_000;
const INCLUDE_MOST_BYTES = 200 * 1024 * 1024;

interface Included {
  copied: number;
  /** Why nothing was copied although the file asks for something; null when all went as asked. */
  problem: string | null;
}

/**
 * Copies into a new worktree the untracked files of the main checkout that the project's `.worktreeinclude` names (a
 * `.env`, local certificates). Regular files only, within limits: a pattern that matches a dependencies folder stops
 * with a message instead of filling the disk. A file already there (tracked on the branch) is left alone.
 */
export async function copyIncluded(main: string, folder: string): Promise<Included> {
  let text: string;
  try {
    const file = path.join(main, INCLUDE_FILE);
    if ((await lstat(file)).size > 64 * 1024) return { copied: 0, problem: `${INCLUDE_FILE} is too long to read` };
    text = await readFile(file, 'utf8');
  } catch {
    return { copied: 0, problem: null };
  }
  const rules = includeRules(text);
  if (rules.pathspecs.length === 0) return { copied: 0, problem: null };
  const listed = await untrackedMatching(main, rules.pathspecs);
  if (listed === null) return { copied: 0, problem: `${INCLUDE_FILE} names more files than are copied` };
  const wanted: Array<{ rel: string; size: number }> = [];
  let bytes = 0;
  for (const rel of listed) {
    if (!rules.matches(rel)) continue;
    const from = path.resolve(main, rel);
    if (!inside(from, main)) continue;
    let size: number;
    try {
      const stat = await lstat(from);
      if (!stat.isFile()) continue;
      size = stat.size;
    } catch {
      continue;
    }
    wanted.push({ rel, size });
    bytes += size;
    if (wanted.length > INCLUDE_MOST_FILES || bytes > INCLUDE_MOST_BYTES) return { copied: 0, problem: `${INCLUDE_FILE} names more than ${INCLUDE_MOST_FILES} files or ${INCLUDE_MOST_BYTES / (1024 * 1024)} MB: nothing was copied` };
  }
  let copied = 0;
  for (const { rel } of wanted) {
    const to = path.resolve(folder, rel);
    if (!inside(to, folder)) continue;
    try {
      await mkdir(path.dirname(to), { recursive: true });
      // COPYFILE_EXCL: never overwrite what the branch itself carries.
      await copyFile(path.resolve(main, rel), to, 1);
      copied += 1;
    } catch {
      // Already there, or unreadable: the task starts without it.
    }
  }
  return { copied, problem: null };
}
