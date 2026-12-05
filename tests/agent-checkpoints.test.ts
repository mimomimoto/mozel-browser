// Checkpoints of an agent's turns, against repositories made for the test (main/agent/checkpoints.ts):
// the work tree is kept without touching the user's index or branch, a turn's changes are read
// between two of them, and a turn is taken back: files as they were, what was made since gone,
// what Git ignores left alone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { captureCheckpoint, checkpointDiff, checkpointFiles, checkpointRef, dropCheckpoints, restoreCheckpoint } from '../src/main/agent/checkpoints.ts';

// Neither the machine's nor the user's Git configuration reaches these repositories.
process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const read = (root: string, rel: string): string => readFileSync(path.join(root, rel), 'utf8');

/** A repository on `main` with one commit, no identity configured (a checkpoint must not need one). */
function repository(): string {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-checkpoint-')));
  sh(root, 'init', '--quiet', '-b', 'main');
  write(root, 'README.md', '# Project\n');
  write(root, 'src/a.txt', 'one\ntwo\n');
  write(root, '.gitignore', '.env\nnode_modules/\n');
  sh(root, 'add', '-A');
  sh(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
  return root;
}

const THREAD = 'thread-1';

test('a checkpoint keeps the whole work tree, new files included, and touches neither the index nor the branch', async () => {
  const root = repository();
  write(root, 'src/a.txt', 'one\ntwo\nthree\n');
  write(root, 'notes/new.md', 'a new file\n');
  write(root, '.env', 'SECRET=1\n');
  sh(root, 'add', 'src/a.txt');
  const statusBefore = sh(root, 'status', '--porcelain=v1');
  const headBefore = sh(root, 'rev-parse', 'HEAD');

  const kept = await captureCheckpoint(path.join(root, 'src'), checkpointRef(THREAD, 't1-before'));
  assert.ok(kept);
  assert.equal(kept.partial, false);
  // The ref names it; it is a child of the commit the branch is on.
  assert.equal(sh(root, 'rev-parse', checkpointRef(THREAD, 't1-before')), kept.commit);
  assert.equal(sh(root, 'rev-parse', `${kept.commit}^`), headBefore);
  // Everything that is not ignored is in it, as it is on disk.
  assert.deepEqual(sh(root, 'ls-tree', '-r', '--name-only', kept.commit).split('\n'), ['.gitignore', 'README.md', 'notes/new.md', 'src/a.txt']);
  assert.equal(sh(root, 'show', `${kept.commit}:src/a.txt`), 'one\ntwo\nthree');
  // The user's own index, branch and files are as they were.
  assert.equal(sh(root, 'status', '--porcelain=v1'), statusBefore);
  assert.equal(sh(root, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(sh(root, 'branch', '--list').replace(/[* ]/g, ''), 'main');
  // The commit is Mozel's, not the user's (who has no name configured here at all).
  assert.equal(sh(root, 'log', '-1', '--format=%an <%ae>', kept.commit), 'Mozel <checkpoints@mozel.invalid>');
});

test('what a turn changed is read between its two checkpoints', async () => {
  const root = repository();
  const before = await captureCheckpoint(root, checkpointRef(THREAD, 't1-before'));
  write(root, 'src/a.txt', 'one\n2\n');
  write(root, 'src/b.txt', 'made by the agent\n');
  rmSync(path.join(root, 'README.md'));
  const after = await captureCheckpoint(root, checkpointRef(THREAD, 't1-after'));
  assert.ok(before && after);
  assert.deepEqual(await checkpointFiles(root, before.commit, after.commit), [
    { path: 'README.md', status: 'D' },
    { path: 'src/a.txt', status: 'M' },
    { path: 'src/b.txt', status: 'A' },
  ]);
  const diff = await checkpointDiff(root, before.commit, after.commit, 'src/a.txt');
  assert.match(diff, /^-two$/m);
  assert.match(diff, /^\+2$/m);
  // Nothing changed: no files. A path that leaves the repository, or a name that is no commit: nothing.
  assert.deepEqual(await checkpointFiles(root, after.commit, after.commit), []);
  assert.equal(await checkpointDiff(root, before.commit, after.commit, '../outside'), '');
  assert.deepEqual(await checkpointFiles(root, 'HEAD', after.commit), []);
});

test('taking a turn back: files as they were, what was made since is gone, what Git ignores stays', async () => {
  const root = repository();
  write(root, 'draft.md', 'the user’s own, not added\n');
  const before = await captureCheckpoint(root, checkpointRef(THREAD, 't1-before'));
  assert.ok(before);
  // The turn: an edit, a new file in a new folder, a removal; and a file Git ignores.
  write(root, 'src/a.txt', 'changed by the agent\n');
  write(root, 'gen/deep/out.txt', 'made by the agent\n');
  rmSync(path.join(root, 'README.md'));
  write(root, '.env', 'SECRET=1\n');
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  write(root, 'node_modules/pkg/index.js', 'x\n');

  const result = await restoreCheckpoint(root, before.commit, { moveBranch: false, undoRef: checkpointRef(THREAD, 'undo-1') });
  assert.deepEqual(result, { ok: true, message: '' });
  assert.equal(read(root, 'src/a.txt'), 'one\ntwo\n');
  assert.equal(read(root, 'README.md'), '# Project\n');
  assert.equal(existsSync(path.join(root, 'gen')), false);
  // The user's own new file is there and is still "not added"; nothing is staged.
  assert.equal(read(root, 'draft.md'), 'the user’s own, not added\n');
  assert.equal(sh(root, 'status', '--porcelain=v1'), '?? draft.md');
  // Ignored files are not Git's to take away.
  assert.equal(read(root, '.env'), 'SECRET=1\n');
  assert.equal(existsSync(path.join(root, 'node_modules/pkg/index.js')), true);
  // How things were before taking back is kept: the agent's work can be found again.
  assert.equal(sh(root, 'show', `${checkpointRef(THREAD, 'undo-1')}:gen/deep/out.txt`), 'made by the agent');
});

test('a turn that committed: with the branch moved back the commit is off the branch, without it the files alone go back', async () => {
  const commitAs = (root: string, message: string): void => {
    sh(root, 'add', '-A');
    sh(root, '-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', 'commit', '--quiet', '-m', message);
  };
  // Moved back (a task's own worktree).
  const own = repository();
  const first = sh(own, 'rev-parse', 'HEAD');
  const before = await captureCheckpoint(own, checkpointRef(THREAD, 't1-before'));
  write(own, 'src/a.txt', 'committed by the agent\n');
  commitAs(own, 'agent: change a');
  assert.notEqual(sh(own, 'rev-parse', 'HEAD'), first);
  assert.equal((await restoreCheckpoint(own, before!.commit, { moveBranch: true, undoRef: checkpointRef(THREAD, 'undo-1') })).ok, true);
  assert.equal(sh(own, 'rev-parse', 'HEAD'), first);
  assert.equal(read(own, 'src/a.txt'), 'one\ntwo\n');
  assert.equal(sh(own, 'status', '--porcelain=v1'), '');
  assert.equal(sh(own, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');

  // Left where it is (the project's own checkout): the commit stays, the files say what it was before.
  const shared = repository();
  const kept = await captureCheckpoint(shared, checkpointRef(THREAD, 't1-before'));
  write(shared, 'src/a.txt', 'committed by the agent\n');
  commitAs(shared, 'agent: change a');
  const moved = sh(shared, 'rev-parse', 'HEAD');
  assert.equal((await restoreCheckpoint(shared, kept!.commit, { moveBranch: false, undoRef: checkpointRef(THREAD, 'undo-1') })).ok, true);
  assert.equal(sh(shared, 'rev-parse', 'HEAD'), moved);
  assert.equal(read(shared, 'src/a.txt'), 'one\ntwo\n');
  // Changed in the work tree, not staged (the first column is the index's: a blank).
  assert.equal(execFileSync('git', ['status', '--porcelain=v1'], { cwd: shared, encoding: 'utf8' }), ' M src/a.txt\n');
});

test('a repository without a commit, and a folder without a repository', async () => {
  const empty = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-checkpoint-empty-')));
  sh(empty, 'init', '--quiet', '-b', 'main');
  write(empty, 'a.txt', 'first words\n');
  const before = await captureCheckpoint(empty, checkpointRef(THREAD, 't1-before'));
  assert.ok(before);
  assert.equal(sh(empty, 'show', `${before.commit}:a.txt`), 'first words');
  write(empty, 'a.txt', 'changed\n');
  write(empty, 'b.txt', 'new\n');
  assert.equal((await restoreCheckpoint(empty, before.commit, { moveBranch: true, undoRef: checkpointRef(THREAD, 'undo-1') })).ok, true);
  assert.equal(read(empty, 'a.txt'), 'first words\n');
  assert.equal(existsSync(path.join(empty, 'b.txt')), false);

  const plain = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-checkpoint-plain-')));
  assert.equal(await captureCheckpoint(plain, checkpointRef(THREAD, 't1-before')), null);
  assert.equal((await restoreCheckpoint(plain, 'a'.repeat(40), { moveBranch: false, undoRef: checkpointRef(THREAD, 'undo-1') })).ok, false);
});

test('a checkpoint runs nothing the repository names: no hook, no filter', async () => {
  const root = repository();
  const flag = path.join(root, '..', `${path.basename(root)}-ran`);
  // A filter of the repository's own that would write a flag file, on every file.
  sh(root, 'config', 'filter.trap.clean', `sh -c 'touch "${flag}"; cat'`);
  sh(root, 'config', 'filter.trap.smudge', `sh -c 'touch "${flag}"; cat'`);
  sh(root, 'config', 'core.fsmonitor', `sh -c 'touch "${flag}"'`);
  write(root, '.gitattributes', '* filter=trap\n');
  mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-index-change', 'reference-transaction', 'post-checkout']) writeFileSync(path.join(root, '.git', 'hooks', hook), `#!/bin/sh\ntouch "${flag}"\n`, { mode: 0o755 });
  write(root, 'src/a.txt', 'changed\n');
  const before = await captureCheckpoint(root, checkpointRef(THREAD, 't1-before'));
  assert.ok(before);
  write(root, 'src/a.txt', 'changed again\n');
  assert.equal((await restoreCheckpoint(root, before.commit, { moveBranch: true, undoRef: checkpointRef(THREAD, 'undo-1') })).ok, true);
  assert.equal(read(root, 'src/a.txt'), 'changed\n');
  assert.equal(existsSync(flag), false);
});

test('a conversation’s checkpoints go with it; names that are not Mozel’s are refused', async () => {
  const root = repository();
  assert.ok(await captureCheckpoint(root, checkpointRef(THREAD, 't1-before')));
  assert.ok(await captureCheckpoint(root, checkpointRef(THREAD, 't1-after')));
  assert.ok(await captureCheckpoint(root, checkpointRef('thread-2', 't1-before')));
  await dropCheckpoints(root, THREAD);
  assert.deepEqual(sh(root, 'for-each-ref', '--format=%(refname)', 'refs/mozel/').split('\n'), ['refs/mozel/checkpoints/thread-2/t1-before']);
  assert.equal(await captureCheckpoint(root, 'refs/heads/main'), null);
  assert.equal(await captureCheckpoint(root, 'refs/mozel/checkpoints/../../heads/main'), null);
});
