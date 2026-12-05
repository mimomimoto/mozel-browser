// A `.git/index.lock` left in a conversation's folder by a run that was stopped.
//
// Git takes the index by making `index.lock` and lets it go by renaming it; a git that is killed in between leaves the
// file, and every later git that writes the index then fails ("Unable to create … index.lock: File exists"). When a
// conversation goes on after its program was stopped in the middle of a turn, or after Mozel never saw it end, such a
// file is moved aside (never deleted), so that the agent's next git works, but only when nothing may still be using
// it: no process has it open, no git runs in that repository, and it is older than a few seconds (a git that has just
// begun has a fresh one). The user is told in the conversation, and the file stays beside, named for the time.

import { execFile } from 'node:child_process';
import { lstat, rename } from 'node:fs/promises';
import path from 'node:path';
import { hardenedGit } from '../git.ts';

/** A lock younger than this may be a git that has just begun: it is waited for, then looked at again. */
export const INDEX_LOCK_STALE_MS = 3_000;

export type IndexLockVerdict = 'move' | 'wait' | 'held';

/** What becomes of a lock: kept while anything may use it, waited for while young, moved aside when neither. */
export function indexLockVerdict(ageMs: number, held: boolean): IndexLockVerdict {
  if (held) return 'held';
  return ageMs < INDEX_LOCK_STALE_MS ? 'wait' : 'move';
}

/** The name a lock is moved aside to, in its own folder: `index.lock.stale-<YYYYMMDD-HHMMSS>` (local time). */
export function asideName(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `index.lock.stale-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

/** True when `child` is `parent` or lies in it. */
export function within(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The git processes `lsof -F pRcn -d cwd` lists that work in one of `places` (a repository's folder or its git
 * folder): named git (or one of git's own helpers, `git-*`), and not started by `self` (Mozel's own reading git runs
 * with optional locks off and never takes the index).
 */
export function gitsWorkingIn(lsof: string, places: readonly string[], self: number): number[] {
  const found: number[] = [];
  let pid = 0;
  let parent = 0;
  let command = '';
  for (const line of lsof.split('\n')) {
    const field = line.slice(0, 1);
    const value = line.slice(1);
    if (field === 'p') {
      pid = Number(value);
      parent = 0;
      command = '';
    } else if (field === 'R') parent = Number(value);
    else if (field === 'c') command = value;
    else if (field === 'n' && pid > 0 && (command === 'git' || command.startsWith('git-')) && parent !== self && places.some((place) => within(value, place))) found.push(pid);
  }
  return [...new Set(found)];
}

function lsof(args: string[]): Promise<{ stdout: string; ok: boolean }> {
  return new Promise((resolve) => {
    execFile('lsof', ['-nP', ...args], { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      // 1 is "nothing matched"; anything else (no lsof, a timeout) is "not known".
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1) : 0;
      resolve({ stdout: typeof stdout === 'string' ? stdout : '', ok: code === 0 || code === 1 });
    });
  });
}

/** Whether anything may still use a lock: a process that has it open, or a git working in the repository. Null when that cannot be told. */
async function heldBy(lock: string, places: readonly string[]): Promise<boolean | null> {
  const open = await lsof(['-t', '--', lock]);
  if (!open.ok) return null;
  if (open.stdout.trim() !== '') return true;
  const gits = await lsof(['-a', '-c', 'git', '-d', 'cwd', '-FpRcn']);
  if (!gits.ok) return null;
  return gitsWorkingIn(gits.stdout, places, process.pid).length > 0;
}

export interface IndexLockDeps {
  /** Where the repository of a folder keeps its index's lock, its own folder and its git folder; null when it is no repository. */
  where?: (cwd: string) => Promise<{ lock: string; root: string; gitDir: string } | null>;
  /** Whether anything may still use the lock; null when that cannot be told. */
  held?: (lock: string, places: readonly string[]) => Promise<boolean | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

async function whereOf(cwd: string): Promise<{ lock: string; root: string; gitDir: string } | null> {
  const repo = await hardenedGit(cwd);
  if (!repo) return null;
  const { stdout, code } = await repo.git(['rev-parse', '--path-format=absolute', '--git-path', 'index.lock', '--absolute-git-dir']);
  const [lock, gitDir] = stdout.split('\n').map((line) => line.trim());
  return code === 0 && lock && gitDir ? { lock, root: repo.root, gitDir } : null;
}

/** What was moved: the lock's place and the name it has now (both absolute), and the repository's folder. */
export interface MovedLock {
  lock: string;
  aside: string;
  root: string;
}

/**
 * Moves aside the index lock of a conversation's folder when nothing may still use it (see the head of the file).
 * Null when there is none, when something may still use it, or when that cannot be told.
 */
export async function tidyIndexLock(cwd: string, deps: IndexLockDeps = {}): Promise<MovedLock | null> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const where = await (deps.where ?? whereOf)(cwd).catch(() => null);
  if (!where) return null;
  const places = [where.root, where.gitDir];
  for (let look = 0; look < 2; look += 1) {
    const stat = await lstat(where.lock).catch(() => null);
    if (!stat?.isFile()) return null;
    const held = await (deps.held ?? heldBy)(where.lock, places).catch(() => null);
    if (held === null) return null;
    const verdict = indexLockVerdict(now() - stat.mtimeMs, held);
    if (verdict === 'held') return null;
    if (verdict === 'wait') {
      // Young: looked at again once it is old enough (a git that has just begun has made it, and ends with it).
      await sleep(Math.max(0, INDEX_LOCK_STALE_MS - (now() - stat.mtimeMs)) + 100);
      continue;
    }
    // The same file still, and nothing has it: aside, under a name of its own.
    const again = await lstat(where.lock).catch(() => null);
    if (!again || again.ino !== stat.ino || again.mtimeMs !== stat.mtimeMs) return null;
    const base = path.join(path.dirname(where.lock), asideName(new Date(now())));
    for (let n = 0; n < 10; n += 1) {
      const aside = n === 0 ? base : `${base}-${n}`;
      if (await lstat(aside).catch(() => null)) continue;
      try {
        await rename(where.lock, aside);
        return { lock: where.lock, aside, root: where.root };
      } catch {
        return null;
      }
    }
    return null;
  }
  return null;
}

/** What the user is told in the conversation when a lock was moved aside. */
export function movedLockWords(moved: MovedLock): string {
  const shown = (file: string): string => (within(file, moved.root) ? path.relative(moved.root, file) : file);
  return `A git lock was left by the run that was stopped (${shown(moved.lock)}), and no git was using it: Mozel moved it aside to ${path.basename(moved.aside)}, beside it, so that git works again.`;
}
