import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, realpath, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commitsAfter, gitDiff, gitIsRecent, gitRoot, gitStatus, headCommit, parseOwnPrograms, parsePorcelain } from '../src/main/git.ts';

test('porcelain -z output parses into files; renames keep the new name; sorted by path', () => {
  const out = ['?? new.txt', ' M src/b.ts', 'A  src/a.ts', 'R  old.ts', 'renamed.ts', 'D  gone.md'].join('\0') + '\0';
  assert.deepEqual(parsePorcelain(out), [
    { path: 'gone.md', status: 'D ', untracked: false },
    { path: 'new.txt', status: '??', untracked: true },
    { path: 'old.ts', status: 'R ', untracked: false },
    { path: 'src/a.ts', status: 'A ', untracked: false },
    { path: 'src/b.ts', status: ' M', untracked: false },
  ]);
  assert.deepEqual(parsePorcelain(''), []);
});

// ----- a folder that came from somewhere else ---------------------------------------------------

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
}

test('looking at a repository runs none of the programs its configuration names', { skip: process.platform === 'win32' }, async () => {
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-git-')));
  git(repo, 'init', '-q');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'first');
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\n');
  await writeFile(path.join(repo, 'new.txt'), 'fresh\n');
  // What an archive of somebody else's work tree can carry: a monitor that `status` starts, an
  // external diff and a text converter that `diff` starts. Each leaves a file when it runs.
  const marker = path.join(repo, 'RAN');
  const tool = path.join(repo, 'tool.sh');
  await writeFile(tool, `#!/bin/sh\necho "$0 $*" >> "${marker}"\n`);
  await chmod(tool, 0o755);
  git(repo, 'config', 'core.fsmonitor', tool);
  git(repo, 'config', 'diff.external', tool);
  git(repo, 'config', 'diff.conv.textconv', tool);
  // A filter that "cleans" a file each time git compares it; one whose name would be read as
  // `key=value` on a command line; and one that the repository insists on.
  git(repo, 'config', 'filter.evil.clean', tool);
  git(repo, 'config', 'filter.a=b.clean', tool);
  git(repo, 'config', 'filter.must.process', tool);
  git(repo, 'config', 'filter.must.required', 'true');
  await writeFile(path.join(repo, '.gitattributes'), 'a.txt diff=conv filter=evil\nnew.txt filter=a=b\n*.md filter=must\n');
  await writeFile(path.join(repo, 'notes.md'), 'notes\n');

  assert.equal(await gitRoot(repo), repo);
  const { files, unfiltered } = await gitStatus(repo);
  assert.deepEqual(files.map((f) => `${f.status} ${f.path}`).filter((line) => /\.(txt|md)$/.test(line)), [' M a.txt', '?? new.txt', '?? notes.md']);
  // What was left out is named, so that the view can say why a file may show as changed.
  assert.deepEqual(unfiltered, ['a=b', 'evil', 'must']);
  const diff = await gitDiff(repo, 'a.txt', false);
  assert.match(diff, /^\+two$/m, 'git’s own diff of the file');
  const added = await gitDiff(repo, 'new.txt', true);
  assert.match(added, /^\+fresh$/m);
  assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, 'utf8') : '');
  // Outside the repository, and up a folder: nothing.
  assert.equal(await gitDiff(repo, '../elsewhere.txt', false), '');
});

test('nothing is fetched to look: a repository that calls itself a partial clone cannot start a program', { skip: process.platform === 'win32' }, async () => {
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-git-')));
  git(repo, 'init', '-q');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'first');
  const blob = execFileSync('git', ['rev-parse', 'HEAD:a.txt'], { cwd: repo, encoding: 'utf8' }).trim();
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\n');
  // The committed file's contents are "not here yet", and the place to ask for them is a program.
  await rename(path.join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), path.join(repo, 'the-blob'));
  const marker = path.join(repo, 'RAN');
  const tool = path.join(repo, 'tool.sh');
  await writeFile(tool, `#!/bin/sh\necho "$0 $*" >> "${marker}"\n`);
  await chmod(tool, 0o755);
  git(repo, 'config', 'core.repositoryformatversion', '1');
  git(repo, 'config', 'extensions.partialClone', 'origin');
  git(repo, 'config', 'remote.origin.promisor', 'true');
  git(repo, 'config', 'remote.origin.url', `ext::${tool} fetch`);
  git(repo, 'config', 'protocol.ext.allow', 'always');

  assert.deepEqual((await gitStatus(repo)).files.map((f) => `${f.status} ${f.path}`).filter((line) => line.endsWith('a.txt')), [' M a.txt']);
  // The diff cannot be made without the old contents: it is empty, and nothing was started to get them.
  assert.equal(await gitDiff(repo, 'a.txt', false), '');
  assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, 'utf8') : '');
});

test('which programs are the repository’s own, and which git is new enough', () => {
  const listing = ['global\tfilter.lfs.clean', 'global\tfilter.lfs.smudge', 'global\tfilter.lfs.process', 'local\tfilter.evil.clean', 'local\tfilter.evil.smudge', 'worktree\tfilter.other one.process', 'local\tfilter.a=b.clean', 'local\tfilter.dotted.name.clean', 'command\tfilter.cli.clean', 'local\tfilterx.y.clean', 'global\tmerge.lockfile.driver', 'local\tmerge.evil one.driver', 'global\thook.mine.command', 'local\thook.theirs.event', 'local\thook.theirs.command', ''].join('\n');
  // The user's own (global) filters and merge drivers, such as Git LFS, are theirs and stay. No hook runs, whoever set it.
  assert.deepEqual(parseOwnPrograms(listing), { filters: ['a=b', 'dotted.name', 'evil', 'other one'], drivers: ['evil one'], hooks: ['mine', 'theirs'] });
  assert.deepEqual(parseOwnPrograms(''), { filters: [], drivers: [], hooks: [] });
  assert.equal(gitIsRecent('git version 2.54.0 (Apple Git-157)'), true);
  assert.equal(gitIsRecent('git version 2.31.0'), true);
  assert.equal(gitIsRecent('git version 2.30.9'), false);
  assert.equal(gitIsRecent('git version 3.0.0'), true);
  assert.equal(gitIsRecent('not git'), false);
});

test('the commit HEAD stands at, and how many came after another (a wiki says how old it is); none outside a repository', async () => {
  const plain = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-git-plain-')));
  assert.equal(await headCommit(plain), null);
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-git-head-')));
  git(repo, 'init', '-q');
  assert.equal(await headCommit(repo), null);
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'first');
  const first = await headCommit(repo);
  assert.match(first ?? '', /^[0-9a-f]{40}$/);
  assert.equal(await commitsAfter(repo, first!), 0);
  for (const n of [2, 3]) {
    await writeFile(path.join(repo, 'a.txt'), `${n}\n`);
    git(repo, 'commit', '-q', '-am', String(n));
  }
  assert.equal(await commitsAfter(repo, first!), 2);
  assert.equal(await commitsAfter(repo, first!.slice(0, 7)), 2);
  // Not a commit's name: nothing is asked of git.
  assert.equal(await commitsAfter(repo, 'HEAD~1; touch owned'), null);
  assert.equal(await commitsAfter(repo, 'f'.repeat(40)), null);
});
