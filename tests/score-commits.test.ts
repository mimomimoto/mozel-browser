// The commit track beside the score (shared/score.ts commitOwner, main/git.ts commitsSince): a commit is given to the
// turn that ran in its folder at its time when exactly one did, and never guessed between two.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commitsSince } from '../src/main/git.ts';
import { COMMIT_COMMAND_MAX_MS, COMMIT_SLACK_MS, commitOwner, type ScoreTurn } from '../src/shared/score.ts';

const turn = (id: string, startedAt: number, endedAt: number | null): ScoreTurn => ({ id, startedAt, endedAt, status: endedAt === null ? 'running' : 'completed', title: '', you: '', origin: null, said: '', files: [], runs: [], tokens: null, checkpoint: false, note: null });

test('a commit is the turn’s that ran a command making it at its time; a commit by hand while an agent works is nobody’s', () => {
  const M = 60_000;
  const NOW = 100 * M;
  const run = (command: string, at: number) => ({ command, ok: true, at, says: '' });
  const turnRan = (id: string, from: number, to: number | null, runs: ReturnType<typeof run>[]) => ({ ...turn(id, from, to), runs });
  const a = { threadId: 'a', turns: [turnRan('a1', 10 * M, 20 * M, [run('npm test', 12 * M), run('git add -A && git commit -qm "Fix"', 15 * M)]), turnRan('a2', 50 * M, null, [run('git commit -am wip', NOW - 1000)])] };
  const b = { threadId: 'b', turns: [turnRan('b1', 30 * M, 40 * M, [run('git -C . merge feature', 35 * M)])] };
  assert.deepEqual(commitOwner(15 * M, [a, b], NOW), { threadId: 'a', turnId: 'a1' });
  assert.deepEqual(commitOwner(35 * M, [a, b], NOW), { threadId: 'b', turnId: 'b1' });
  // A turn still running, its command just ended.
  assert.deepEqual(commitOwner(NOW - 1, [a, b], NOW), { threadId: 'a', turnId: 'a2' });
  // During a turn but at no command that commits: the user's own (by hand), not the agent's.
  assert.equal(commitOwner(12 * M, [a, b], NOW), null);
  assert.equal(commitOwner(18 * M, [a, b], NOW), null);
  // While its command ran: up to a minute before the command ended, and a second after it (git keeps whole seconds);
  // not a millisecond outside. A commit by hand two seconds after an agent's own is not the agent's.
  assert.deepEqual(commitOwner(15 * M + COMMIT_SLACK_MS, [a], NOW), { threadId: 'a', turnId: 'a1' });
  assert.equal(commitOwner(15 * M + COMMIT_SLACK_MS + 1, [a], NOW), null);
  assert.equal(commitOwner(15 * M + 2000, [a], NOW), null);
  assert.deepEqual(commitOwner(15 * M - 30_000, [a], NOW), { threadId: 'a', turnId: 'a1' });
  assert.deepEqual(commitOwner(15 * M - COMMIT_COMMAND_MAX_MS - COMMIT_SLACK_MS, [a], NOW), { threadId: 'a', turnId: 'a1' });
  assert.equal(commitOwner(15 * M - COMMIT_COMMAND_MAX_MS - COMMIT_SLACK_MS - 1, [a], NOW), null);
  // Commands that only look like it make nothing.
  const c = { threadId: 'c', turns: [turnRan('c1', 60 * M, 70 * M, [run('git log --grep commit', 65 * M), run('echo git', 66 * M), run('git status; echo commit', 67 * M), run('git show HEAD:commit.txt', 68 * M)])] };
  for (const at of [65 * M, 66 * M, 67 * M, 68 * M]) assert.equal(commitOwner(at, [c], NOW), null);
  // Git's own options before the subcommand are read past.
  const e = { threadId: 'e', turns: [turnRan('e1', 80 * M, 90 * M, [run('git --no-pager -c user.name=A -C /work commit -m x', 85 * M), run('git pull --rebase', 88 * M)])] };
  assert.deepEqual(commitOwner(85 * M, [e], NOW), { threadId: 'e', turnId: 'e1' });
  assert.deepEqual(commitOwner(88 * M, [e], NOW), { threadId: 'e', turnId: 'e1' });
  // Two conversations that both committed then: nobody's, not a guess.
  const d = { threadId: 'd', turns: [turnRan('d1', 14 * M, 16 * M, [run('git commit -m other', 15 * M + 2000)])] };
  assert.equal(commitOwner(15 * M, [a, d], NOW), null);
  assert.equal(commitOwner(15 * M, [], NOW), null);
});

test('the commits since a task began are read from git, the newest first, with their times and subjects', async () => {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-commits-')));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env }).toString().trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'first');
  const base = git('rev-parse', 'HEAD');
  for (const [name, subject, when] of [['b.txt', 'Add b', '2026-11-19T01:00:00Z'], ['c.txt', 'Add c: with a colon', '2026-11-19T01:05:00Z']] as const) {
    writeFileSync(path.join(repo, name), `${name}\n`);
    git('add', '-A');
    execFileSync('git', ['commit', '--quiet', '-m', subject], { cwd: repo, env: { ...env, GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } });
  }
  const found = await commitsSince(repo, base);
  assert.deepEqual(found.map((one) => [one.subject, new Date(one.at).toISOString()]), [
    ['Add c: with a colon', '2026-11-19T01:05:00.000Z'],
    ['Add b', '2026-11-19T01:00:00.000Z'],
  ]);
  assert.match(found[0]!.sha, /^[0-9a-f]{40}$/);
  // Nothing for what is not a commit's id, and nothing since HEAD itself.
  assert.deepEqual(await commitsSince(repo, 'HEAD'), []);
  assert.deepEqual(await commitsSince(repo, git('rev-parse', 'HEAD')), []);
});
