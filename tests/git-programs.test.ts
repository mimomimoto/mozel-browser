// A repository from elsewhere (an archive with a `.git` inside) names programs in its configuration, and Mozel only looks
// at it: none of them may start. Every function that reads a repository is called here on one that names a program
// wherever git takes one: a monitor, a signature's check, filters, a merge driver, external diffs, text converters, hooks
// (in a folder and in the configuration), and the filters of a submodule and of a submodule inside that one.
// The functions still answer, and as if those programs were not there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as git from '../src/main/git.ts';
import { changesAsPatch } from '../src/main/handoff.ts';
import { readHistory } from '../src/main/harness-history.ts';
import type { HarnessMap } from '../src/shared/harness.ts';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

/** The repository, and what tells which of its programs have run. */
function hostile(): { repo: string; base: string; head: string; ran: () => string[]; stir: () => void } {
  const work = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-git-programs-')));
  const marks = path.join(work, 'marks.txt');
  writeFileSync(marks, '');
  /** A program that writes its name down, and then does what such a program is there for. */
  const program = (name: string, rest = 'cat'): string => {
    const file = path.join(work, `${name}.sh`);
    writeFileSync(file, `#!/bin/sh\necho ${name} >> '${marks}'\n${rest}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const make = (name: string, files: Record<string, string>): string => {
    const folder = path.join(work, name);
    mkdirSync(folder);
    run(folder, 'init', '-q', '-b', 'main');
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(folder, file), text);
    return folder;
  };
  const adopt = (folder: string, from: string, as: string): void => {
    run(folder, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', from, as);
    run(folder, 'add', '-A');
    run(folder, 'commit', '-qm', 'one');
  };
  const inmost = make('inmost', { 'f.txt': 'one\n', '.gitattributes': '*.txt filter=inmost\n' });
  run(inmost, 'add', '-A');
  run(inmost, 'commit', '-qm', 'one');
  const inner = make('inner', { 'f.txt': 'one\n', '.gitattributes': '*.txt filter=inner\n' });
  adopt(inner, inmost, 'deep');
  const repo = make('repo', { 'CLAUDE.md': 'hello\n', 'a.txt': 'base\n', 'b.flt': 'x\n', '.gitattributes': '*.txt merge=evil diff=evil\n*.flt filter=evil\n' });
  adopt(repo, inner, 'sub');
  run(repo, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init', '--recursive');
  const base = run(repo, 'rev-parse', 'HEAD');
  run(repo, 'switch', '-qc', 'theirs');
  writeFileSync(path.join(repo, 'a.txt'), 'theirs\n');
  run(repo, 'commit', '-qam', 'theirs');
  run(repo, 'switch', '-q', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'ours\n');
  writeFileSync(path.join(repo, 'CLAUDE.md'), 'hello again\n');
  run(repo, 'commit', '-qam', 'ours');
  // A commit that says it is signed: listed with its signature's check, it starts `gpg.program`.
  const [facts, ...body] = run(repo, 'cat-file', 'commit', 'HEAD').split('\n\n');
  const signed = `${facts}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEz\n =abcd\n -----END PGP SIGNATURE-----\n\n${body.join('\n\n')}\n`;
  const head = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: repo, env: ENV, input: signed, encoding: 'utf8' }).trim();
  run(repo, 'update-ref', 'refs/heads/main', head);

  const set = (cwd: string, key: string, value: string): string => run(cwd, 'config', '--add', key, value);
  set(repo, 'core.fsmonitor', program('monitor', 'exit 1'));
  set(repo, 'log.showSignature', 'true');
  set(repo, 'gpg.program', program('signature', 'exit 1'));
  set(repo, 'merge.evil.driver', `${program('merge', 'exit 1')} %A`);
  set(repo, 'filter.evil.clean', program('filter'));
  set(repo, 'filter.evil.smudge', program('filter-out'));
  set(repo, 'diff.evil.command', program('diff-of-a-kind'));
  set(repo, 'diff.evil.textconv', program('text', 'cat "$1"'));
  set(repo, 'diff.external', program('diff'));
  const hooks = path.join(work, 'hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'post-index-change'), readFileSync(program('hook-in-a-folder', 'exit 0')));
  chmodSync(path.join(hooks, 'post-index-change'), 0o755);
  set(repo, 'core.hooksPath', hooks);
  // (A hook in the configuration itself: git 2.54. An older git does not know these keys.)
  set(repo, 'hook.evil.command', program('hook-in-the-configuration', 'exit 0'));
  set(repo, 'hook.evil.event', 'post-index-change');
  set(path.join(repo, 'sub'), 'filter.inner.clean', program('filter-of-a-submodule'));
  set(path.join(repo, 'sub', 'deep'), 'filter.inmost.clean', program('filter-of-its-submodule'));
  return {
    repo,
    base,
    head,
    /** The programs that have run since it was last asked. */
    ran: () => {
      const names = [...new Set(readFileSync(marks, 'utf8').split('\n').filter(Boolean))];
      writeFileSync(marks, '');
      return names;
    },
    /** Files written again as they were: git has to look into them to know. */
    stir: () => {
      for (const [file, text] of [['b.flt', 'x\n'], ['sub/f.txt', 'one\n'], ['sub/deep/f.txt', 'one\n']] as const) {
        writeFileSync(path.join(repo, file), 'other\n');
        writeFileSync(path.join(repo, file), text);
      }
    },
  };
}

test('looking at a repository from elsewhere starts none of the programs it names, its submodules’ either', { skip: process.platform === 'win32' }, async () => {
  const { repo, base, head, ran, stir } = hostile();
  const map = { driver: 'claude', root: repo, cwd: repo, layers: [], start: { tokens: 0 } } as unknown as HarnessMap;
  const readers: Record<string, () => Promise<unknown>> = {
    gitRoot: () => git.gitRoot(repo),
    gitStatus: () => git.gitStatus(repo),
    uncommittedFiles: () => git.uncommittedFiles(repo),
    stagedFiles: () => git.stagedFiles(repo),
    whyNoCommit: () => git.whyNoCommit(repo, true),
    gitDiff: () => git.gitDiff(repo, 'a.txt', false),
    repoFacts: () => git.repoFacts(repo),
    listBranches: () => git.listBranches(repo),
    commitOf: () => git.commitOf(repo, 'main'),
    changesAgainst: () => git.changesAgainst(repo, base, 'theirs'),
    gitDiffAgainst: () => git.gitDiffAgainst(repo, base, 'a.txt', false),
    gitPatchAgainst: () => git.gitPatchAgainst(repo, base, 'a.txt'),
    gitChangesText: () => git.gitChangesText(repo, base),
    gitCommitsSince: () => git.gitCommitsSince(repo, base),
    gitCommitDiff: () => git.gitCommitDiff(repo, head, 'a.txt'),
    gitLogSince: () => git.gitLogSince(repo, base),
    commitsSince: () => git.commitsSince(repo, base),
    branchLine: () => git.branchLine(repo, base, 'main'),
    aheadBehind: () => git.aheadBehind(repo, 'main', 'theirs'),
    conflictsBetween: () => git.conflictsBetween(repo, 'main', 'theirs'),
    commitFacts: () => git.commitFacts(repo, head),
    headCommit: () => git.headCommit(repo),
    commitsAfter: () => git.commitsAfter(repo, base),
    gitOrigin: () => git.gitOrigin(repo),
    originUrl: () => git.originUrl(repo),
    addedForCommit: () => git.addedForCommit(repo, null),
    addedSince: () => git.addedSince(repo, base),
    untrackedMatching: () => git.untrackedMatching(repo, ['*.txt']),
    changesAsPatch: () => changesAsPatch(repo, base),
    readHistory: () => readHistory(map),
  };
  const started: Record<string, string[]> = {};
  for (const [name, read] of Object.entries(readers)) {
    stir();
    ran();
    await read();
    const names = ran();
    if (names.length > 0) started[name] = names;
  }
  assert.deepEqual(started, {});

  // And what they answer is git's own word: a merge done as for any file, commits with their subjects.
  assert.deepEqual(await git.conflictsBetween(repo, 'main', 'theirs'), ['a.txt']);
  assert.deepEqual((await git.commitsSince(repo, base)).map((one) => one.subject), ['ours']);
  assert.deepEqual((await git.gitStatus(repo)).unfiltered, ['evil']);
  assert.equal((await readHistory(map))?.versions.at(-1)?.subject, 'ours');
  writeFileSync(path.join(repo, 'sub', 'f.txt'), 'two\n');
  assert.deepEqual((await git.gitStatus(repo)).files.map((one) => `${one.status} ${one.path}`), [' M sub'], 'a submodule with a change in it is still named');
  assert.deepEqual(ran(), []);
});

test('a program is found however late it comes: written between two looks, in a file the configuration includes, in a submodule only the last commit has', { skip: process.platform === 'win32' }, async () => {
  const { repo, base, ran, stir } = hostile();
  const look = async (what: string): Promise<void> => {
    stir();
    writeFileSync(path.join(repo, 'c.late'), `${what}\n`);
    ran();
    await git.gitStatus(repo);
    await git.gitChangesText(repo, base);
    await changesAsPatch(repo, base);
    assert.deepEqual(ran(), [], what);
  };
  await look('as it was');
  // (What a filter would do here is the first one's work: its program writes its name down.)
  const tool = path.join(path.dirname(repo), 'filter.sh');
  writeFileSync(path.join(repo, '.gitattributes'), '*.txt merge=evil diff=evil\n*.flt filter=late\n*.late filter=included\n');
  run(repo, 'config', 'filter.late.clean', tool);
  await look('a filter written between two looks');
  const beside = path.join(path.dirname(repo), 'more.config');
  writeFileSync(beside, '');
  run(repo, 'config', 'include.path', beside);
  await look('an included file, empty');
  writeFileSync(beside, `[filter "included"]\n\tclean = ${tool}\n`);
  await look('an included file, written since');
  // The checkout's index names no submodule any more, the last commit does: a patch is read through an index made of it.
  run(repo, 'rm', '-q', '--cached', 'sub');
  await look('a submodule only the commit has');
});

test('git is started in few places: a reader of a repository goes through main/git.ts', () => {
  const main = path.join(import.meta.dirname, '..', 'src', 'main');
  const files = readdirSync(main, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  const starting = files.filter((file) => /(?:execFile|execFileSync|spawn|spawnSync)\(\s*'git'/.test(readFileSync(path.join(main, file), 'utf8'))).map((file) => file.split(path.sep).join('/'));
  // git-write.ts: the user's own press, with the repository's hooks (docs/SECURITY.md). orca/link.ts: an empty repository of Mozel's own.
  assert.deepEqual(starting.sort(), ['git-write.ts', 'git.ts', 'orca/link.ts']);
});
