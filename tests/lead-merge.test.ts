// A lead's child merged into the lead's branch inside the lead's own worktree: never while something is staged there,
// never on a conflict that merge-tree finds, never over a file the lead has not committed, and nothing left midway; and
// the words a lead and a child are told of where the child starts. Against repositories made for the test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { aheadBehind, branchLine, commitFacts, conflictsBetween, uncommittedFiles } from '../src/main/git.ts';
import { mergeInWorktree } from '../src/main/git-write.ts';
import { childPendingNote, childStartWords } from '../src/shared/tasks.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

const LEAD = 'mozel/fix-parser-aaaaaa';
const CHILD = 'mozel/tests-for-parser-bbbbbb';

/** A project on main, a lead's worktree on its branch with one commit, and a child's worktree from the lead's branch. */
function team(): { root: string; lead: string; child: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-lead-merge-')));
  const root = path.join(base, 'project');
  mkdirSync(root);
  sh(root, 'init', '--quiet', '-b', 'main');
  sh(root, 'config', 'user.email', 'test@example.invalid');
  sh(root, 'config', 'user.name', 'Test');
  write(root, 'parser.ts', 'one\ntwo\nthree\n');
  write(root, 'README.md', '# Project\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '--quiet', '-m', 'first');
  const lead = path.join(base, 'worktrees', 'lead');
  const child = path.join(base, 'worktrees', 'child');
  sh(root, 'worktree', 'add', '--quiet', '-b', LEAD, lead, 'main');
  write(lead, 'parser.ts', 'one\ntwo\nthree\nfour\n');
  sh(lead, 'commit', '--quiet', '-am', 'lead: four');
  sh(root, 'worktree', 'add', '--quiet', '-b', CHILD, child, LEAD);
  write(child, 'parser.test.ts', 'test\n');
  sh(child, 'add', '-A');
  sh(child, 'commit', '--quiet', '-m', 'child: a test');
  return { root, lead, child };
}

test('a child goes into its lead’s branch inside the lead’s worktree, and the lead’s files have it at once', async () => {
  const { lead } = team();
  const done = await mergeInWorktree(lead, LEAD, CHILD);
  assert.equal(done.ok, true, done.message);
  assert.equal(done.message, `Merged into ${LEAD}`);
  assert.equal(readFileSync(path.join(lead, 'parser.test.ts'), 'utf8'), 'test\n');
  assert.equal(sh(lead, 'status', '--porcelain'), '');
});

test('a conflict that merge-tree finds moves nothing, and the files are named for the child to resolve', async () => {
  const { lead, child } = team();
  write(lead, 'parser.ts', 'one\nTWO\nthree\nfour\n');
  sh(lead, 'commit', '--quiet', '-am', 'lead: TWO');
  write(child, 'parser.ts', 'one\nzwei\nthree\nfour\n');
  sh(child, 'commit', '--quiet', '-am', 'child: zwei');
  const before = sh(lead, 'rev-parse', 'HEAD');
  const refused = await mergeInWorktree(lead, LEAD, CHILD);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.conflicts, ['parser.ts']);
  assert.match(refused.message, new RegExp(`conflicts with ${LEAD} in parser\\.ts: bring ${LEAD} into the task`));
  assert.equal(sh(lead, 'rev-parse', 'HEAD'), before);
  assert.throws(() => sh(lead, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'));
});

test('a file the lead has not committed that the merge would change stops it; another file of the lead’s does not', async () => {
  const { lead } = team();
  // The lead is writing the very file the child adds (new, not tracked yet): refused, named, nothing moved.
  write(lead, 'parser.test.ts', 'mine\n');
  const before = sh(lead, 'rev-parse', 'HEAD');
  const refused = await mergeInWorktree(lead, LEAD, CHILD);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.overlap, ['parser.test.ts']);
  assert.match(refused.message, /has not committed in parser\.test\.ts/);
  assert.equal(sh(lead, 'rev-parse', 'HEAD'), before);
  assert.equal(readFileSync(path.join(lead, 'parser.test.ts'), 'utf8'), 'mine\n');
  // Its open work is in a file the child left alone: the merge goes through, and that work stays as it was.
  sh(lead, 'stash', 'push', '--include-untracked', '--quiet');
  write(lead, 'README.md', '# Project\n\nOpen.\n');
  const done = await mergeInWorktree(lead, LEAD, CHILD);
  assert.equal(done.ok, true, done.message);
  assert.equal(readFileSync(path.join(lead, 'README.md'), 'utf8'), '# Project\n\nOpen.\n');
  assert.deepEqual(await uncommittedFiles(lead), ['README.md']);
});

test('something staged in the lead’s worktree, another branch there, or a name Git would misread: nothing is merged', async () => {
  const { lead } = team();
  write(lead, 'README.md', '# Project\n\nStaged.\n');
  sh(lead, 'add', 'README.md');
  const staged = await mergeInWorktree(lead, LEAD, CHILD);
  assert.equal(staged.ok, false);
  assert.match(staged.message, /staged changes/);
  sh(lead, 'reset', '--quiet');
  const elsewhere = await mergeInWorktree(lead, 'main', CHILD);
  assert.equal(elsewhere.ok, false);
  assert.match(elsewhere.message, /not on main/);
  assert.equal((await mergeInWorktree(lead, LEAD, 'main')).ok, false);
  assert.equal((await mergeInWorktree(lead, '--strategy=ours', CHILD)).ok, false);
});

test('a lead is told where its child starts, and a child what it does not have', () => {
  assert.equal(childStartWords({ leadBranch: LEAD, base: LEAD }, []), `It starts from your branch ${LEAD} as last committed, and is merged back into it.`);
  assert.equal(
    childStartWords({ leadBranch: LEAD, base: LEAD }, ['a.ts', 'b.ts']),
    `It starts from your branch ${LEAD} as last committed, and is merged back into it. What you have not committed is not in it (a.ts, b.ts): commit first what it needs.`,
  );
  const many = Array.from({ length: 11 }, (_, i) => `f${i}.ts`);
  assert.match(childStartWords({ leadBranch: LEAD, base: LEAD }, many), /\(f0\.ts, f1\.ts, f2\.ts, f3\.ts, f4\.ts, f5\.ts, f6\.ts, f7\.ts and 3 more\)/);
  assert.equal(childStartWords({ leadBranch: null, base: 'main' }, ['a.ts']), 'It starts from main, apart from your work.');
  assert.equal(childStartWords({ leadBranch: null, base: null }, []), '');
  assert.equal(childPendingNote(LEAD, ['a.ts']), `(Mozel: your worktree starts from ${LEAD} as last committed. The task that started you had changes it had not committed in a.ts; they are not in your worktree.)`);
});

test('what the threads are read from: a branch’s own line with its merges as one commit, how far it stands, a conflict, a commit’s files', async () => {
  const { root, lead, child } = team();
  const start = sh(root, 'rev-parse', 'main');
  // The child is merged into the lead: on the lead's own line the merge is one commit with two parents.
  assert.equal((await mergeInWorktree(lead, LEAD, CHILD)).ok, true);
  const line = await branchLine(root, start, LEAD);
  assert.deepEqual(line.map((commit) => [commit.subject, commit.parents.length]), [[`Merge branch '${CHILD}' into ${LEAD}`, 2], ['lead: four', 1]]);
  assert.equal(line[0]!.parents[1], sh(root, 'rev-parse', CHILD));
  // main moves on: the lead is two ahead and one behind.
  write(root, 'README.md', '# Project\n\nOn main.\n');
  sh(root, 'commit', '--quiet', '-am', 'main moves');
  assert.deepEqual(await aheadBehind(root, 'main', LEAD), { ahead: 3, behind: 1 });
  // A child that would meet the lead in one line is named; one that would not, is not.
  sh(root, 'branch', 'mozel/other-cccccc', LEAD);
  const other = path.join(path.dirname(child), 'other');
  sh(root, 'worktree', 'add', '--quiet', other, 'mozel/other-cccccc');
  write(other, 'parser.ts', 'one\nzwei\nthree\nfour\n');
  sh(other, 'commit', '--quiet', '-am', 'other: zwei');
  assert.deepEqual(await conflictsBetween(root, LEAD, 'mozel/other-cccccc'), []);
  write(lead, 'parser.ts', 'one\nTWO\nthree\nfour\n');
  sh(lead, 'commit', '--quiet', '-am', 'lead: TWO');
  assert.deepEqual(await conflictsBetween(root, LEAD, 'mozel/other-cccccc'), ['parser.ts']);
  assert.deepEqual(await conflictsBetween(root, '--all', 'mozel/other-cccccc'), []);
  // One commit: its body and each file with its lines.
  write(lead, 'a.txt', 'a\nb\n');
  sh(lead, 'add', '-A');
  sh(lead, 'commit', '--quiet', '-m', 'Add a\n\nTwo lines, for the test.');
  const facts = await commitFacts(root, sh(lead, 'rev-parse', 'HEAD'));
  assert.deepEqual(facts, { body: 'Two lines, for the test.', files: [{ path: 'a.txt', added: 2, removed: 0 }] });
  assert.equal(await commitFacts(root, 'HEAD'), null);
});
