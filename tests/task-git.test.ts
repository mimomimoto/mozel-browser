// Git for tasks, against repositories made for the test (main/git.ts for looking,
// main/git-write.ts for changing): a worktree and its branch, the files a
// `.worktreeinclude` gives it, what it changed against where it started, a commit, a merge that
// goes through and one that does not, a push to a remote on this disk, and the way out again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import { addedForCommit, addedSince, changesAgainst, commitFacts, conflictsBetween, gitChangesText, gitCommitsSince, gitDiffAgainst, originUrl, repoFacts } from '../src/main/git.ts';
import { filesOfDiff } from '../src/shared/diff-view.ts';
import { secretsInDiff } from '../src/shared/secret-scan.ts';
import { abortMerge, addWorktree, commitAll, commitChosen, commitSome, copyIncluded, deleteBranch, headOf, isMergedInto, isPushed, mergeBaseIn, mergeInto, mergeInWorktree, pushBranch, rebaseOnto, removeWorktree, restoreFileTo } from '../src/main/git-write.ts';
import { applyPatch, changesAsPatch, checkoutHead } from '../src/main/handoff.ts';

// Neither the machine's nor the user's Git configuration reaches these repositories (a signing key, a hooks folder, an alias).
process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

/** A repository on `main` with one commit: a README, a source file, and a `.worktreeinclude`. */
function repository(include = '.env\n.env.*\n!.env.example\ncerts/\n'): { root: string; worktrees: string; head: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-task-git-')));
  const root = path.join(base, 'project');
  mkdirSync(root);
  sh(root, 'init', '--quiet', '-b', 'main');
  sh(root, 'config', 'user.email', 'test@example.invalid');
  sh(root, 'config', 'user.name', 'Test');
  write(root, 'README.md', '# Project\n');
  write(root, 'src/a.txt', 'one\ntwo\n');
  write(root, '.gitignore', '.env\n.env.*\ncerts/\nnode_modules/\n');
  write(root, '.worktreeinclude', include);
  sh(root, 'add', '-A');
  sh(root, 'commit', '--quiet', '-m', 'first');
  return { root, worktrees: path.join(base, 'worktrees'), head: sh(root, 'rev-parse', 'HEAD') };
}

let made: ReturnType<typeof repository>;
let folder = '';
const BRANCH = 'mozel/fix-the-parser-3f9a2c';

before(() => {
  made = repository();
  folder = path.join(made.worktrees, 'project', 'fix-the-parser-3f9a2c');
});

test('what a folder’s repository is on: its checkout, the main one, the branch and the commit; null outside any', async () => {
  assert.deepEqual(await repoFacts(made.root), { root: made.root, main: made.root, branch: 'main', head: made.head });
  assert.deepEqual(await repoFacts(path.join(made.root, 'src')), { root: made.root, main: made.root, branch: 'main', head: made.head });
  assert.equal(await repoFacts(realpathSync(os.tmpdir())), null);
  // A repository without a commit has no commit to start from.
  const empty = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-task-empty-')));
  sh(empty, 'init', '--quiet', '-b', 'main');
  assert.deepEqual(await repoFacts(empty), { root: empty, main: empty, branch: 'main', head: null });
});

test('a task’s worktree: a branch of its own at the commit, with the files .worktreeinclude names and no others', async () => {
  // What Git does not carry, in the main checkout.
  write(made.root, '.env', 'KEY=value\n');
  write(made.root, '.env.local', 'LOCAL=1\n');
  write(made.root, '.env.example', 'KEY=\n');
  write(made.root, 'certs/dev.pem', 'pem\n');
  write(made.root, 'packages/a/.env', 'INNER=1\n');
  write(made.root, 'node_modules/x/index.js', 'x\n');
  write(made.root, 'notes.txt', 'mine\n');
  // Only names Mozel makes are passed on.
  assert.equal((await addWorktree(made.root, folder, 'feature', made.head)).ok, false);
  assert.equal((await addWorktree(made.root, folder, BRANCH, 'main')).ok, false);
  assert.equal(existsSync(folder), false);
  assert.deepEqual(await addWorktree(made.root, folder, BRANCH, made.head), { ok: true, message: '' });
  assert.equal(sh(folder, 'rev-parse', '--abbrev-ref', 'HEAD'), BRANCH);
  assert.equal(sh(folder, 'rev-parse', 'HEAD'), made.head);
  // The branch is the task's own: it follows nothing.
  assert.throws(() => sh(folder, 'rev-parse', '--abbrev-ref', `${BRANCH}@{upstream}`));
  assert.deepEqual(await repoFacts(folder), { root: folder, main: made.root, branch: BRANCH, head: made.head });
  assert.deepEqual(await copyIncluded(made.root, folder), { copied: 4, problem: null });
  assert.equal(readFileSync(path.join(folder, '.env'), 'utf8'), 'KEY=value\n');
  assert.equal(existsSync(path.join(folder, '.env.local')), true);
  assert.equal(existsSync(path.join(folder, 'certs/dev.pem')), true);
  assert.equal(existsSync(path.join(folder, 'packages/a/.env')), true);
  assert.equal(existsSync(path.join(folder, '.env.example')), false);
  assert.equal(existsSync(path.join(folder, 'node_modules')), false);
  assert.equal(existsSync(path.join(folder, 'notes.txt')), false);
  // A second time nothing is written over.
  writeFileSync(path.join(folder, '.env'), 'CHANGED=1\n');
  assert.deepEqual(await copyIncluded(made.root, folder), { copied: 0, problem: null });
  assert.equal(readFileSync(path.join(folder, '.env'), 'utf8'), 'CHANGED=1\n');
});

test('a project without the file, or one that asks for too much, starts its task with nothing copied', async () => {
  const plain = repository('');
  const at = path.join(plain.worktrees, 'project', 'x-000001');
  assert.equal((await addWorktree(plain.root, at, 'mozel/x-000001', plain.head)).ok, true);
  assert.deepEqual(await copyIncluded(plain.root, at), { copied: 0, problem: null });
  // More files than are copied: none is, and it says so.
  const greedy = repository('deps/\n');
  for (let i = 0; i < 2_050; i += 1) write(greedy.root, `deps/f${i}.txt`, 'x');
  sh(greedy.root, 'config', 'core.excludesFile', os.devNull);
  writeFileSync(path.join(greedy.root, '.git/info/exclude'), 'deps/\n');
  const there = path.join(greedy.worktrees, 'project', 'y-000001');
  assert.equal((await addWorktree(greedy.root, there, 'mozel/y-000001', greedy.head)).ok, true);
  const result = await copyIncluded(greedy.root, there);
  assert.equal(result.copied, 0);
  assert.match(result.problem ?? '', /more than 2000 files/);
  assert.equal(existsSync(path.join(there, 'deps')), false);
});

test('what a task changed is read against where it started: committed, not committed and new, with how far each side has moved', async () => {
  assert.deepEqual(await changesAgainst(folder, made.head, 'main'), { ahead: 0, behind: 0, dirty: 0, added: 0, removed: 0, files: [], against: made.head });
  write(folder, 'src/a.txt', 'one\n2\n');
  write(folder, 'src/new.txt', 'new\n');
  const first = await changesAgainst(folder, made.head, 'main');
  assert.deepEqual(first, {
    ahead: 0,
    behind: 0,
    dirty: 2,
    // One line changed in a.txt (one in, one out) and the new file's one line.
    added: 2,
    removed: 1,
    files: [
      { path: 'src/a.txt', status: 'M', untracked: false },
      { path: 'src/new.txt', status: '?', untracked: true },
    ],
    against: made.head,
  });
  assert.match(await gitDiffAgainst(folder, made.head, 'src/a.txt', false), /^-two\n\+2$/m);
  assert.match(await gitDiffAgainst(folder, made.head, 'src/new.txt', true), /^\+new$/m);
  // Nothing outside the checkout, and no name in place of a commit.
  assert.equal(await gitDiffAgainst(folder, made.head, '../../project/README.md', false), '');
  assert.equal(await gitDiffAgainst(folder, '--output=/tmp/x', 'src/a.txt', false), '');
  assert.equal((await commitAll(folder, '  ')).ok, false);
  const committed = await commitAll(folder, 'Fix the parser');
  assert.equal(committed.ok, true, committed.message);
  assert.equal(sh(folder, 'log', '-1', '--format=%s'), 'Fix the parser');
  assert.deepEqual(await commitAll(folder, 'again'), { ok: false, message: 'Nothing to commit' });
  // Committed work is still what the task changed; a later edit is on top of it.
  write(folder, 'README.md', '# Project\n\nMore.\n');
  // Meanwhile the base moved on by one commit.
  write(made.root, 'other.txt', 'other\n');
  sh(made.root, 'add', 'other.txt');
  sh(made.root, 'commit', '--quiet', '-m', 'second');
  const later = await changesAgainst(folder, made.head, 'main');
  assert.deepEqual(
    { ahead: later.ahead, behind: later.behind, dirty: later.dirty, against: later.against },
    { ahead: 1, behind: 1, dirty: 1, against: made.head },
  );
  assert.deepEqual(
    later.files.map((file) => `${file.status} ${file.path}`),
    ['M README.md', 'M src/a.txt', 'A src/new.txt'],
  );
  assert.equal((await commitAll(folder, 'More in the README')).ok, true);
});

test('a merge goes into the branch the task came from, only when the project stands on it with nothing open; one that conflicts is taken back', async () => {
  assert.equal(await isMergedInto(made.root, BRANCH, 'main'), false);
  // The project is on another branch: nothing is switched for the user.
  sh(made.root, 'switch', '--quiet', '-c', 'elsewhere');
  const wrong = await mergeInto(made.root, 'main', BRANCH);
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /is on elsewhere, not on main/);
  sh(made.root, 'switch', '--quiet', 'main');
  // Work in progress in a tracked file: the merge is not mixed into it.
  write(made.root, 'README.md', '# Project\n\nMine, open.\n');
  const open = await mergeInto(made.root, 'main', BRANCH);
  assert.equal(open.ok, false);
  assert.match(open.message, /not committed/);
  // Committed, it conflicts with the task's change of the same lines: taken back, and the project is as it was.
  sh(made.root, 'commit', '--quiet', '-am', 'mine');
  const before = sh(made.root, 'rev-parse', 'HEAD');
  const conflict = await mergeInto(made.root, 'main', BRANCH);
  assert.equal(conflict.ok, false);
  assert.match(conflict.message, /does not merge cleanly into main \(taken back\)/);
  assert.equal(sh(made.root, 'rev-parse', 'HEAD'), before);
  assert.equal(sh(made.root, 'status', '--porcelain', '--untracked-files=no'), '');
  // The task takes the base in and settles it; then it goes through.
  sh(folder, 'config', 'user.email', 'test@example.invalid');
  assert.throws(() => sh(folder, 'merge', '--no-edit', 'main'));
  write(folder, 'README.md', '# Project\n\nMine, open.\n\nMore.\n');
  sh(folder, 'commit', '--quiet', '-am', 'take main in');
  const merged = await mergeInto(made.root, 'main', BRANCH);
  assert.equal(merged.ok, true, merged.message);
  assert.equal(readFileSync(path.join(made.root, 'src/new.txt'), 'utf8'), 'new\n');
  assert.equal(await isMergedInto(made.root, BRANCH, 'main'), true);
  // Names that Git would read as something else are not passed on.
  for (const name of ['--strategy=ours', 'main..elsewhere', 'HEAD@{1}', 'a b']) assert.deepEqual(await mergeInto(made.root, 'main', name), { ok: false, message: 'Not a name Mozel can pass on' });
  assert.equal((await mergeInto(made.root, '--strategy=ours', BRANCH)).ok, false);
});

test('a push goes to origin and says so; without a remote it says that', async () => {
  const none = await pushBranch(folder, BRANCH);
  assert.equal(none.ok, false);
  assert.equal(await originUrl(made.root), null);
  assert.equal(await isPushed(made.root, BRANCH), false);
  const remote = path.join(path.dirname(made.root), 'remote.git');
  sh(path.dirname(made.root), 'init', '--quiet', '--bare', 'remote.git');
  sh(made.root, 'remote', 'add', 'origin', remote);
  assert.equal(await originUrl(made.root), remote);
  assert.deepEqual(await pushBranch(folder, BRANCH), { ok: true, message: 'Pushed' });
  assert.equal(sh(remote, 'rev-parse', BRANCH), sh(folder, 'rev-parse', 'HEAD'));
  assert.equal(await isPushed(made.root, BRANCH), true);
  // One more commit here: the remote no longer has the branch as it stands.
  write(folder, 'src/late.txt', 'late\n');
  assert.equal((await commitAll(folder, 'late')).ok, true);
  assert.equal(await isPushed(made.root, BRANCH), false);
  assert.equal((await pushBranch(folder, 'main')).ok, false);
});

test('the way out: only a folder under Mozel’s worktrees is ever removed, with open changes only when told so, and a branch that is not merged stays unless told', async () => {
  // Never the project itself, whatever is asked.
  assert.deepEqual(await removeWorktree(made.root, made.root, made.worktrees, true), { ok: false, message: 'Not one of Mozel’s worktrees' });
  assert.equal(existsSync(path.join(made.root, 'README.md')), true);
  write(folder, 'src/open.txt', 'open\n');
  const kept = await removeWorktree(made.root, folder, made.worktrees, false);
  assert.equal(kept.ok, false);
  assert.equal(existsSync(folder), true);
  assert.deepEqual(await removeWorktree(made.root, folder, made.worktrees, true), { ok: true, message: '' });
  assert.equal(existsSync(folder), false);
  // A folder that is already gone is forgotten, not an error.
  assert.deepEqual(await removeWorktree(made.root, folder, made.worktrees, false), { ok: true, message: '' });
  // The branch has a commit main does not: Git keeps it until it is said twice.
  assert.equal((await deleteBranch(made.root, BRANCH, false)).ok, false);
  assert.equal((await deleteBranch(made.root, 'main', true)).ok, false);
  assert.equal(sh(made.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.deepEqual(await deleteBranch(made.root, BRANCH, true), { ok: true, message: '' });
  assert.throws(() => sh(made.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`));
});

test('a stacked task is moved onto the base below: only its own commits; on a conflict nothing moves and the files are named', async () => {
  const { root, worktrees, head } = repository();
  // The task below: a commit of its own. The one on top: begun from it, with a commit of its own.
  const lowerFolder = path.join(worktrees, 'lower');
  assert.equal((await addWorktree(root, lowerFolder, 'mozel/lower-1', head)).ok, true);
  write(lowerFolder, 'lower.txt', 'below\n');
  sh(lowerFolder, 'add', '-A');
  sh(lowerFolder, 'commit', '-q', '-m', 'Lower');
  const lowerHead = (await headOf(root, 'mozel/lower-1'))!;
  assert.match(lowerHead, /^[0-9a-f]{40}$/);
  const upperFolder = path.join(worktrees, 'upper');
  assert.equal((await addWorktree(root, upperFolder, 'mozel/upper-2', lowerHead)).ok, true);
  assert.equal(existsSync(path.join(upperFolder, 'lower.txt')), true);
  write(upperFolder, 'upper.txt', 'on top\n');
  sh(upperFolder, 'add', '-A');
  sh(upperFolder, 'commit', '-q', '-m', 'Upper');
  // The task below lands as one commit (squashed, as a host does): the one on top goes onto main with its own commit only.
  write(root, 'lower.txt', 'below\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'Lower, squashed');
  const moved = await rebaseOnto(upperFolder, 'mozel/upper-2', 'main', lowerHead);
  assert.deepEqual(moved, { ok: true, message: 'Moved' });
  assert.deepEqual(sh(upperFolder, 'log', '--format=%s', 'main..mozel/upper-2').split('\n'), ['Upper']);
  assert.equal(sh(upperFolder, 'merge-base', '--is-ancestor', 'main', 'mozel/upper-2'), '');
  // A conflict: the base below changed the same line; nothing moves, and the file is named.
  write(root, 'upper.txt', 'theirs\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'Theirs');
  const before = (await headOf(root, 'mozel/upper-2'))!;
  const refused = await rebaseOnto(upperFolder, 'mozel/upper-2', 'main', sh(root, 'rev-parse', 'main~1'));
  assert.equal(refused.ok, false);
  assert.match(refused.message, /upper\.txt would have to be put together by hand\. It stays where it was\.$/);
  assert.equal(await headOf(root, 'mozel/upper-2'), before);
  assert.equal(sh(upperFolder, 'status', '--porcelain'), '');
  // Only names Mozel can pass on.
  assert.equal((await rebaseOnto(upperFolder, 'main', 'main', before)).ok, false);
  assert.equal(await headOf(root, '..'), null);
});

test('a task’s work handed into the project’s folder and out again: read through a scratch index, applied all or nothing', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-handoff-')));
  const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  const repo = path.join(base, 'repo');
  mkdirSync(repo);
  run(repo, 'init', '-q', '-b', 'main');
  run(repo, 'config', 'user.email', 't@example.invalid');
  run(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  run(repo, 'add', '-A');
  run(repo, 'commit', '-qm', 'first');
  const tree = path.join(base, 'tree');
  run(repo, 'worktree', 'add', '-q', '-b', 'task', tree);
  writeFileSync(path.join(tree, 'a.txt'), 'one\ntwo\n');
  run(tree, 'commit', '-qam', 'two');
  writeFileSync(path.join(tree, 'b.bin'), Buffer.from([0, 1, 2, 255]));
  run(tree, 'add', 'a.txt');
  const head = (await checkoutHead(repo))!;
  const status = run(tree, 'status', '--porcelain');
  const patch = (await changesAsPatch(tree, head))!;
  // The worktree's own index is as it was; committed, staged and new (binary) work are all in the patch.
  assert.equal(run(tree, 'status', '--porcelain'), status);
  assert.match(patch.toString(), /^diff --git a\/a\.txt b\/a\.txt/m);
  assert.match(patch.toString(), /^GIT binary patch$/m);
  const file = path.join(base, 'p.patch');
  writeFileSync(file, patch);
  assert.equal(await applyPatch(repo, file), true);
  assert.equal(readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\ntwo\n');
  assert.deepEqual([...readFileSync(path.join(repo, 'b.bin'))], [0, 1, 2, 255]);
  // In twice: refused, and nothing moves; out as it went in.
  assert.equal(await applyPatch(repo, file), false);
  assert.equal(await applyPatch(repo, file, true), true);
  assert.equal(run(repo, 'status', '--porcelain'), '');
  // A file that differs where the change goes: all or nothing.
  writeFileSync(path.join(repo, 'a.txt'), 'mine\n');
  assert.equal(await applyPatch(repo, file), false);
  assert.equal(readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'mine\n');
  assert.equal(existsSync(path.join(repo, 'b.bin')), false);
  assert.equal(await changesAsPatch(tree, 'not-a-commit'), null);
  // A file in another encoding (テスト in Shift_JIS) arrives with its own bytes.
  const said = Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x0a]);
  writeFileSync(path.join(tree, 'legacy.txt'), said);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(file, (await changesAsPatch(tree, head))!);
  assert.equal(await applyPatch(repo, file), true);
  assert.deepEqual(readFileSync(path.join(repo, 'legacy.txt')), said);
});

test('what is needed whole is read whole: thousands of files, a very long diff to search, and the keys in one', async () => {
  const big = repository('');
  const long = `${Array.from({ length: 30_000 }, (_, i) => `line ${i} of a generated file with some words`).join('\n')}\n`;
  write(big.root, 'src/a.txt', `${long}key = "AKIA${'ABCDEFGHIJKLMNOP'}"\n`);
  // More than a megabyte of changed lines: what would be committed is looked through to its end, and searched.
  assert.deepEqual(secretsInDiff(await addedForCommit(big.root, null)).map((found) => [found.file, found.line]), [['src/a.txt', 30_001]]);
  assert.match(await gitChangesText(big.root, big.head), /^\+line 29999 /m);
  sh(big.root, 'commit', '--quiet', '-am', 'long');
  assert.equal(secretsInDiff(await addedSince(big.root, big.head)).length, 1);
  // A folder Git does not ignore: every file is counted, the first two thousand are named.
  for (let i = 0; i < 9_000; i += 1) write(big.root, `vendor/a-package-with-a-long-name-${i % 90}/lib/internal/a-file-with-a-long-name-${i}.js`, '');
  const changes = await changesAgainst(big.root, big.head, null);
  assert.equal(changes.dirty, 9_000);
  assert.deepEqual([changes.files.length, changes.more], [2_000, 7_001]);
});

test('a file is meant by its name alone: one that reads as a pattern, a command or an option touches no other', async () => {
  const odd = repository('');
  const names = ['src/[id].tsx', ':(top)x.txt', '-x.txt', 'メモ “b”.txt'];
  for (const name of [...names, 'src/i.tsx', 'x.txt']) write(odd.root, name, 'was\n');
  sh(odd.root, 'add', '-A');
  sh(odd.root, 'commit', '--quiet', '-m', 'odd names');
  const from = sh(odd.root, 'rev-parse', 'HEAD');
  const change = (): void => [...names, 'src/i.tsx', 'x.txt'].forEach((name) => write(odd.root, name, 'now\n'));
  const reads = (name: string): string => readFileSync(path.join(odd.root, name), 'utf8');
  change();
  for (const name of names) {
    assert.equal((await gitDiffAgainst(odd.root, from, name, false)).split('diff --git').length, 2, name);
    assert.equal((await restoreFileTo(odd.root, from, name)).ok, true, name);
    assert.equal(reads(name), 'was\n', name);
  }
  // `src/[id].tsx` as a pattern is `src/i.tsx` too, `:(top)x.txt` is `x.txt`: both are as they were left.
  assert.deepEqual([reads('src/i.tsx'), reads('x.txt')], ['now\n', 'now\n']);
  change();
  assert.deepEqual(await commitSome(odd.root, 'Odd names', names), { ok: true, message: 'Committed 4 files' });
  assert.equal(sh(odd.root, 'status', '--porcelain'), 'M src/i.tsx\n M x.txt');
});

test('files chosen for a commit may be ones an earlier commit removed: they are done, and the others are committed', async () => {
  const twice = repository('');
  write(twice.root, 'b.txt', 'b\n');
  sh(twice.root, 'add', '-A');
  sh(twice.root, 'commit', '--quiet', '-m', 'b');
  sh(twice.root, 'rm', '-q', 'README.md');
  sh(twice.root, 'commit', '--quiet', '-m', 'without it');
  write(twice.root, 'src/a.txt', 'changed\n');
  write(twice.root, 'b.txt', 'left out\n');
  // What the review lists since the start, without the file left out.
  const listed = (await changesAgainst(twice.root, twice.head, null)).files.map((file) => file.path).filter((file) => file !== 'b.txt');
  assert.deepEqual(listed, ['README.md', 'src/a.txt']);
  assert.deepEqual(await commitSome(twice.root, 'The rest', listed), { ok: true, message: 'Committed 1 file' });
  write(twice.root, 'src/a.txt', 'again\n');
  assert.equal((await commitChosen(twice.root, 'And again', listed, [])).ok, true);
  assert.equal(sh(twice.root, 'status', '--porcelain'), 'M b.txt');
  assert.deepEqual(await commitSome(twice.root, 'Nothing', ['README.md']), { ok: false, message: 'Nothing of those files to commit' });
});

test('a file’s name is said as it is written wherever git lists one: in a search, a conflict, a commit’s details', async () => {
  const named = repository('');
  const names = ['メモ/一覧 1.txt', 'a "b".txt'];
  for (const name of names) write(named.root, name, 'was\n');
  sh(named.root, 'add', '-A');
  sh(named.root, 'commit', '--quiet', '-m', 'names');
  const from = sh(named.root, 'rev-parse', 'HEAD');
  const at = path.join(named.worktrees, 'project', 'names-000001');
  assert.equal((await addWorktree(named.root, at, 'mozel/names-000001', from)).ok, true);
  for (const name of names) write(at, name, 'the task\n');
  assert.deepEqual(filesOfDiff(await gitChangesText(at, from)).map((file) => file.path).sort(), [...names].sort());
  assert.equal((await commitAll(at, 'Theirs')).ok, true);
  assert.deepEqual((await commitFacts(at, sh(at, 'rev-parse', 'HEAD')))!.files.map((file) => file.path).sort(), [...names].sort());
  for (const name of names) write(named.root, name, 'the project\n');
  sh(named.root, 'commit', '--quiet', '-am', 'Ours');
  assert.deepEqual((await changesAgainst(at, from, 'main')).conflicts?.sort(), [...names].sort());
  assert.deepEqual((await conflictsBetween(at, 'mozel/names-000001', 'main')).sort(), [...names].sort());
  assert.deepEqual((await mergeInWorktree(at, 'mozel/names-000001', 'mozel/names-000001')).ok, true);
  const brought = await mergeBaseIn(at, 'main');
  assert.equal(brought.ok, false);
  assert.deepEqual(brought.conflicts.sort(), [...names].sort());
  await abortMerge(at);
});

test('a branch’s commits come with their files in one reading, a merge’s and an odd name’s too, and an amended one is another', async () => {
  const line = repository('');
  sh(line.root, 'switch', '--quiet', '-c', 'side');
  write(line.root, 'メモ 1.txt', 'side\n');
  sh(line.root, 'add', '-A');
  sh(line.root, 'commit', '--quiet', '-m', 'Side');
  sh(line.root, 'switch', '--quiet', 'main');
  assert.equal('head' in (await changesAgainst(line.root, line.head, null)), false);
  write(line.root, 'src/a.txt', 'one\n');
  sh(line.root, 'rm', '--quiet', 'README.md');
  sh(line.root, 'commit', '--quiet', '-am', 'Two files');
  sh(line.root, 'merge', '--quiet', '--no-edit', 'side');
  const commits = await gitCommitsSince(line.root, line.head);
  assert.deepEqual(commits.map((commit) => [commit.subject, commit.files]), [
    ['Merge branch \'side\'', []],
    ['Two files', [{ path: 'README.md', status: 'D' }, { path: 'src/a.txt', status: 'M' }]],
    ['Side', [{ path: 'メモ 1.txt', status: 'A' }]],
  ].sort((a, b) => sh(line.root, 'log', '--format=%s').split('\n').indexOf(a[0] as string) - sh(line.root, 'log', '--format=%s').split('\n').indexOf(b[0] as string)));
  const before = await changesAgainst(line.root, line.head, null);
  assert.deepEqual([before.ahead, before.head], [3, sh(line.root, 'rev-parse', 'HEAD')]);
  sh(line.root, 'commit', '--quiet', '--amend', '-m', 'Said better');
  const after = await changesAgainst(line.root, line.head, null);
  assert.equal(after.ahead, 3);
  assert.notEqual(after.head, before.head);
});
