// A git lock a stopped run left (main/agent/index-lock.ts): when one is moved aside and when it is left, what lsof
// says of the gits at work, and the whole of it on a real repository, its own and a worktree's, with a real git that
// fails on the lock before and works after.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { asideName, gitsWorkingIn, INDEX_LOCK_STALE_MS, indexLockVerdict, movedLockWords, tidyIndexLock, within } from '../src/main/agent/index-lock.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });

function repository(): string {
  const root = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-index-lock-'))), 'atlas');
  mkdirSync(root);
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: root });
  writeFileSync(path.join(root, 'README.md'), '# Atlas\n');
  assert.equal(git(root, 'add', '-A').status, 0);
  assert.equal(git(root, 'commit', '--quiet', '-m', 'first').status, 0);
  return root;
}
/** A lock as a killed git leaves it, made `ageMs` ago. */
function leaveLock(file: string, ageMs: number): void {
  writeFileSync(file, '');
  const at = (Date.now() - ageMs) / 1000;
  utimesSync(file, at, at);
}

test('a lock is moved aside only when nothing may use it and it is no longer young', () => {
  assert.equal(indexLockVerdict(60_000, true), 'held');
  assert.equal(indexLockVerdict(500, true), 'held');
  assert.equal(indexLockVerdict(500, false), 'wait');
  assert.equal(indexLockVerdict(INDEX_LOCK_STALE_MS, false), 'move');
  assert.equal(asideName(new Date(2026, 10, 20, 9, 5, 7)), 'index.lock.stale-20261120-090507');
  assert.equal(within('/a/b/c', '/a/b'), true);
  assert.equal(within('/a/b', '/a/b'), true);
  assert.equal(within('/a/bc', '/a/b'), false);
});

test('the gits at work in a repository are read from lsof: by name and folder, not Mozel’s own', () => {
  // As `lsof -nP -a -c git -d cwd -FpRcn` prints them (fields one a line; a prompt's gitstatusd matches -c git too).
  const lsof = ['p100', 'R50', 'cgit', 'fcwd', 'n/work/atlas/src', 'p101', 'R50', 'cgitstatusd-darwin-arm64', 'fcwd', 'n/work/atlas', 'p102', `R${process.pid}`, 'cgit', 'fcwd', 'n/work/atlas', 'p103', 'R50', 'cgit-remote-https', 'fcwd', 'n/work/atlas/.git', 'p104', 'R50', 'cgit', 'fcwd', 'n/work/other', ''].join('\n');
  assert.deepEqual(gitsWorkingIn(lsof, ['/work/atlas', '/work/atlas/.git'], process.pid), [100, 103]);
  assert.deepEqual(gitsWorkingIn('', ['/work/atlas'], process.pid), []);
});

test('on a repository: a lock left by a killed git is moved aside, and git works again', { skip: process.platform === 'win32' }, async () => {
  const root = repository();
  writeFileSync(path.join(root, 'later.txt'), 'later\n');
  const lock = path.join(root, '.git', 'index.lock');
  leaveLock(lock, 60_000);
  // As the agent's next git meets it.
  assert.match(git(root, 'add', 'later.txt').stderr, /index\.lock': File exists/);
  const moved = await tidyIndexLock(root);
  assert.ok(moved);
  assert.equal(moved.lock, lock);
  assert.match(path.basename(moved.aside), /^index\.lock\.stale-\d{8}-\d{6}$/);
  assert.equal(path.dirname(moved.aside), path.join(root, '.git'));
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(moved.aside), true);
  assert.equal(git(root, 'add', 'later.txt').status, 0);
  assert.equal(movedLockWords(moved), `A git lock was left by the run that was stopped (.git/index.lock), and no git was using it: Mozel moved it aside to ${path.basename(moved.aside)}, beside it, so that git works again.`);
  // None there: nothing to do.
  assert.equal(await tidyIndexLock(root), null);
  // Not a repository: nothing to do.
  assert.equal(await tidyIndexLock(path.dirname(root)), null);
});

test('on a worktree: its own lock in the repository’s git folder is the one moved', { skip: process.platform === 'win32' }, async () => {
  const root = repository();
  const tree = path.join(path.dirname(root), 'atlas-tree');
  assert.equal(git(root, 'worktree', 'add', '--quiet', '-b', 'side', tree).status, 0);
  const lock = path.join(root, '.git', 'worktrees', 'atlas-tree', 'index.lock');
  leaveLock(lock, 60_000);
  const moved = await tidyIndexLock(tree);
  assert.equal(moved?.lock, lock);
  assert.equal(existsSync(lock), false);
  assert.ok(readdirSync(path.dirname(lock)).some((name) => name.startsWith('index.lock.stale-')));
  assert.ok(moved);
  assert.match(movedLockWords(moved), new RegExp(`\\(${lock.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\)`));
});

test('a lock something may use is left: one held, one young that a git holds when looked at again, one that cannot be told', async () => {
  const root = repository();
  const lock = path.join(root, '.git', 'index.lock');
  const where = () => Promise.resolve({ lock, root, gitDir: path.join(root, '.git') });
  leaveLock(lock, 60_000);
  assert.equal(await tidyIndexLock(root, { where, held: () => Promise.resolve(true) }), null);
  assert.equal(await tidyIndexLock(root, { where, held: () => Promise.resolve(null) }), null);
  assert.equal(existsSync(lock), true);
  // Young: waited for, then looked at again.
  leaveLock(lock, 500);
  const asked: number[] = [];
  const waited: number[] = [];
  let clock = Date.now();
  const held = () => {
    asked.push(asked.length);
    return Promise.resolve(asked.length > 1);
  };
  assert.equal(await tidyIndexLock(root, { where, held, now: () => clock, sleep: (ms) => ((waited.push(ms), (clock += ms)), Promise.resolve()) }), null);
  assert.equal(asked.length, 2);
  assert.equal(waited.length, 1);
  assert.ok(waited[0]! >= INDEX_LOCK_STALE_MS - 600 && waited[0]! <= INDEX_LOCK_STALE_MS + 100, String(waited[0]));
  assert.equal(existsSync(lock), true);
  // Young, and nothing holds it when looked at again: moved.
  clock = Date.now();
  const moved = await tidyIndexLock(root, { where, held: () => Promise.resolve(false), now: () => clock, sleep: (ms) => ((clock += ms), Promise.resolve()) });
  assert.ok(moved);
  assert.equal(existsSync(lock), false);
});

test('a lock a running process has open is left (lsof, for real)', { skip: process.platform !== 'darwin' && process.platform !== 'linux' }, async () => {
  const root = repository();
  const lock = path.join(root, '.git', 'index.lock');
  leaveLock(lock, 60_000);
  // Something holds it open, as a git at work does.
  const keeper = execFileSync('sh', ['-c', `(exec 3<"${lock}"; exec sleep 20) >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).trim();
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await tidyIndexLock(root), null);
    assert.equal(existsSync(lock), true);
  } finally {
    process.kill(Number(keeper), 'SIGKILL');
  }
  // Let go: moved (so it was the holder that kept it).
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(await tidyIndexLock(root));
  assert.equal(existsSync(lock), false);
});
