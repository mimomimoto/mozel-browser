// Moves aside a stale `.git/index.lock` left in a conversation's folder by a stopped run.
//
// Git takes the index by creating `index.lock` and releases it by renaming it. A git killed in between leaves
// the file, and every later index write fails ("Unable to create … index.lock: File exists"). When a
// conversation continues after its program was stopped mid-turn, the file is renamed (never deleted), but only
// when nothing may still use it: no process has it open, no git runs in that repository, and it is older than a
// few seconds. The user is told in the conversation, and the file stays beside, named for the time.

import { execFile } from 'node:child_process';
import { lstat, rename } from 'node:fs/promises';
import path from 'node:path';
import { hardenedGit } from '../git.ts';

/** A lock younger than this may belong to a git that has just started: wait, then check again. */
export const INDEX_LOCK_STALE_MS = 3_000;

type IndexLockVerdict = 'move' | 'wait' | 'held';

/** Keep a lock anything may use, wait while it is young, otherwise move it aside. */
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
 * The pids of git processes (`git` or a `git-*` helper) that `lsof -F pRcn -d cwd` lists as working in one of
 * `places` (a repository folder or its git folder), except children of `self`: Mozel's own read-only gits run
 * with optional locks off and never take the index.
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
      // Exit code 1 means nothing matched; anything else (no lsof, a timeout) means unknown.
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1) : 0;
      resolve({ stdout: typeof stdout === 'string' ? stdout : '', ok: code === 0 || code === 1 });
    });
  });
}

/** Whether anything may still use a lock: a process with it open, or a git working in the repository. Null when unknown. */
async function heldBy(lock: string, places: readonly string[]): Promise<boolean | null> {
  const open = await lsof(['-t', '--', lock]);
  if (!open.ok) return null;
  if (open.stdout.trim() !== '') return true;
  const gits = await lsof(['-a', '-c', 'git', '-d', 'cwd', '-FpRcn']);
  if (!gits.ok) return null;
  return gitsWorkingIn(gits.stdout, places, process.pid).length > 0;
}

interface IndexLockDeps {
  /** The repository's index lock path, its root and its git folder; null when the folder is not in a repository. */
  where?: (cwd: string) => Promise<{ lock: string; root: string; gitDir: string } | null>;
  /** Whether anything may still use the lock; null when unknown. */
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

/** A moved lock: its old path, its new path (both absolute) and the repository root. */
export interface MovedLock {
  lock: string;
  aside: string;
  root: string;
}

/**
 * Moves aside the index lock of a conversation's folder when nothing may still use it.
 * Null when there is none, when something may use it, or when that is unknown.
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
      // Young: check again once it is old enough.
      await sleep(Math.max(0, INDEX_LOCK_STALE_MS - (now() - stat.mtimeMs)) + 100);
      continue;
    }
    // Still the same file and still unused: rename it.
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

/** The message shown in the conversation when a lock was moved aside. */
export function movedLockWords(moved: MovedLock): string {
  const shown = (file: string): string => (within(file, moved.root) ? path.relative(moved.root, file) : file);
  return `A git lock was left by the run that was stopped (${shown(moved.lock)}), and no git was using it: Mozel moved it aside to ${path.basename(moved.aside)}, beside it, so that git works again.`;
}
