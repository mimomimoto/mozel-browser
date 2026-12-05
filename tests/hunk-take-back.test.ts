// One change of a file taken back by itself: shared/diff-view.ts `hunkPatch` cuts the hunk out of the review's diff,
// main/git-write.ts `reverseApply` takes it back from the working tree. Run on a real repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commitChosen, reverseApply } from '../src/main/git-write.ts';
import { hunkPatch, hunksPatch } from '../src/shared/diff-view.ts';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });

const lines = (n: number, tag = ''): string => Array.from({ length: n }, (_, i) => `line ${i + 1}${tag}`).join('\n');

test('a hunk is cut out of a diff with its file header; one not there is null', () => {
  const diff = ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', '-one', '+ONE', ' two', '@@ -9,2 +9,2 @@ fn', ' nine', '-ten', '+TEN', ''].join('\n');
  assert.equal(hunkPatch(diff, '@@ -9,2 +9,2 @@ fn'), ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -9,2 +9,2 @@ fn', ' nine', '-ten', '+TEN', ''].join('\n'));
  assert.equal(hunkPatch(diff, '@@ -1,2 +1,2 @@'), ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', '-one', '+ONE', ' two', ''].join('\n'));
  assert.equal(hunkPatch(diff, '@@ -3,1 +3,1 @@'), null);
  assert.equal(hunkPatch(diff, 'not a hunk'), null);
  assert.equal(hunkPatch('', '@@ -1 +1 @@'), null);
});

test('taking back one of two changes leaves the other, and nothing is committed', async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'mozel-hunk-'));
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  const file = path.join(repo, 'notes.txt');
  writeFileSync(file, `${lines(30)}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  // Two changes far apart: two hunks.
  const changed = lines(30).split('\n');
  changed[2] = 'line 3 changed';
  changed[24] = 'line 25 changed';
  writeFileSync(file, `${changed.join('\n')}\n`);
  const diff = git(repo, 'diff', '--no-color', base, '--', 'notes.txt');
  const heads = diff.split('\n').filter((one) => one.startsWith('@@'));
  assert.equal(heads.length, 2);
  const result = await reverseApply(repo, hunkPatch(diff, heads[1]!)!);
  assert.deepEqual(result, { ok: true, message: '' });
  const now = readFileSync(file, 'utf8').split('\n');
  assert.equal(now[2], 'line 3 changed');
  assert.equal(now[24], 'line 25');
  assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), base);
  // Taken back again, the same hunk no longer applies: said, and the file is left as it is.
  const again = await reverseApply(repo, hunkPatch(diff, heads[1]!)!);
  assert.equal(again.ok, false);
  assert.equal(readFileSync(file, 'utf8').split('\n')[2], 'line 3 changed');
});

test('a patch without the changes left out keeps the others; none kept is null; a head not there is undefined', () => {
  const diff = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', '-one', '+ONE', ' two', '@@ -9,2 +9,2 @@ fn', ' nine', '-ten', '+TEN', ''].join('\n');
  assert.equal(hunksPatch(diff, ['@@ -1,2 +1,2 @@']), ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -9,2 +9,2 @@ fn', ' nine', '-ten', '+TEN', ''].join('\n'));
  assert.equal(hunksPatch(diff, []), diff);
  assert.equal(hunksPatch(diff, ['@@ -1,2 +1,2 @@', '@@ -9,2 +9,2 @@ fn']), null);
  assert.equal(hunksPatch(diff, ['@@ -5,1 +5,1 @@']), undefined);
});

test('a commit of the chosen changes takes one of two changes of a file and a whole file, and nothing an agent had staged', async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'mozel-pick-'));
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'notes.txt'), `${lines(30)}\n`);
  writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  writeFileSync(path.join(repo, 'staged.txt'), 'staged\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  const changed = lines(30).split('\n');
  changed[2] = 'line 3 changed';
  changed[24] = 'line 25 changed';
  writeFileSync(path.join(repo, 'notes.txt'), `${changed.join('\n')}\n`);
  writeFileSync(path.join(repo, 'other.txt'), 'other, changed\n');
  // What an agent staged by itself, not chosen: it is not committed.
  writeFileSync(path.join(repo, 'staged.txt'), 'staged, changed\n');
  git(repo, 'add', 'staged.txt');
  const diff = git(repo, 'diff', '--no-color', 'HEAD', '--', 'notes.txt');
  const heads = diff.split('\n').filter((one) => one.startsWith('@@'));
  const result = await commitChosen(repo, 'Some of it', ['other.txt'], [{ path: 'notes.txt', patch: hunksPatch(diff, [heads[1]!])! }]);
  assert.deepEqual(result, { ok: true, message: 'Committed the chosen changes of 2 files' });
  const committed = git(repo, 'show', 'HEAD:notes.txt').split('\n');
  assert.equal(committed[2], 'line 3 changed');
  assert.equal(committed[24], 'line 25');
  assert.equal(git(repo, 'show', 'HEAD:other.txt'), 'other, changed\n');
  assert.equal(git(repo, 'show', 'HEAD:staged.txt'), 'staged\n');
  // What was left out is still there, not committed.
  assert.equal(readFileSync(path.join(repo, 'notes.txt'), 'utf8').split('\n')[24], 'line 25 changed');
  assert.equal(readFileSync(path.join(repo, 'staged.txt'), 'utf8'), 'staged, changed\n');
  assert.equal(git(repo, 'status', '--porcelain').split('\n').filter(Boolean).sort().join('|'), ' M notes.txt| M staged.txt');
  // Nothing chosen: said, nothing committed.
  assert.equal((await commitChosen(repo, 'Nothing', [], [])).ok, false);
});
