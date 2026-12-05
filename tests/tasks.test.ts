// The rules of a task that need no Git and no window (shared/tasks.ts):
// what it is called, the branch it gets, where it stands, the order of the list, which files a
// new worktree is given, and where a pushed branch can be proposed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchFor, commitSubject, compareTasks, diffLines, includeRules, lineComment, numberedDiffLines, isPlainRef, isTaskBranch, proposeUrl, slugOf, TASK_GROUPS, taskStatus, titleOf, worktreeNameFor, type TaskStatusKind } from '../src/shared/tasks.ts';

test('a title is the first line of the prompt that says something, cut at a word', () => {
  assert.equal(titleOf('Fix the parser\n\nIt drops the last line.'), 'Fix the parser');
  assert.equal(titleOf('\n   \n  Add   a   test  \nmore'), 'Add a test');
  assert.equal(titleOf('   \n'), 'New task');
  const long = 'Refactor the session manager so that every terminal keeps its scrollback when the window is closed and opened again';
  assert.equal(titleOf(long), 'Refactor the session manager so that every terminal keeps its…');
  // One word with no place to cut is cut where the room ends.
  assert.equal(titleOf('x'.repeat(100)).length, 72);
});

test('a branch is mozel/ and the words of the title a ref can carry, with six of the id', () => {
  assert.equal(slugOf('Fix the parser: it drops the LAST line!'), 'fix-the-parser-it-drops-the-last');
  assert.equal(slugOf('Café déjà vu'), 'cafe-deja-vu');
  assert.equal(slugOf('READMEを更新 v2'), 'readme-v2');
  // A title with nothing a ref can carry still gets a name; the id keeps two of them apart.
  assert.equal(slugOf('パーサーを直す'), 'task');
  assert.equal(slugOf('a'.repeat(50)), 'a'.repeat(32));
  assert.equal(branchFor('Fix the parser', '3F9A2c7e-1111-4222-8333-444455556666'), 'mozel/fix-the-parser-3f9a2c');
  assert.equal(branchFor('パーサーを直す', 'abcdef12-0000'), 'mozel/task-abcdef');
  assert.equal(worktreeNameFor('mozel/fix-the-parser-3f9a2c'), 'fix-the-parser-3f9a2c');
  for (const title of ['Fix the parser', 'パーサーを直す', '--force', '../../etc', 'a b\tc\nd', '']) assert.equal(isTaskBranch(branchFor(title, '3f9a2c7e')), true, title);
});

test('only names that cannot be read as anything else are handed to Git', () => {
  for (const name of ['mozel/fix-the-parser-3f9a2c', 'mozel/task-abcdef']) assert.equal(isTaskBranch(name), true, name);
  for (const name of ['main', 'mozel/../x', 'mozel/Fix', '-mozel/x', 'mozel/a--b', 'mozel/x-', 'mozel/']) assert.equal(isTaskBranch(name), false, name);
  // The first word is the user's (Settings › Agents); one that is not a word falls back to mozel.
  assert.equal(branchFor('Fix the parser', '3f9a2c7e', 'agent'), 'agent/fix-the-parser-3f9a2c');
  assert.equal(branchFor('Fix the parser', '3f9a2c7e', '../x'), 'mozel/fix-the-parser-3f9a2c');
  assert.equal(isTaskBranch('agent/fix-the-parser-3f9a2c'), true);
  for (const name of ['Agent/fix', 'a/b/c', '/fix']) assert.equal(isTaskBranch(name), false, name);
  for (const name of ['main', 'feat/compact-settings', 'release/1.2', 'v1.0+build', 'HEAD', '3f9a2c7e1111422283334444555566667777aaaa']) assert.equal(isPlainRef(name), true, name);
  for (const name of ['-x', '--upload-pack=x', 'a..b', 'a@{1}', 'x.lock', 'x/', 'héllo', 'a b', '', 'x.']) assert.equal(isPlainRef(name), false, name);
});

test('where a task stands comes from its agent first, then from what there is to look at', () => {
  const made = { phase: 'ready', error: null, outcome: null, repository: true } as const;
  const none = { ahead: 0, dirty: 0, files: [] };
  const some = {
    ahead: 1,
    dirty: 2,
    files: [
      { path: 'a', status: 'M', untracked: false },
      { path: 'b', status: '?', untracked: true },
    ],
  };
  const session = (status: 'running' | 'idle' | 'exited', phase?: 'thinking' | 'tool' | 'waiting' | 'done', tool: string | null = null) => ({ status, ai: 'claude', exitCode: null, agent: phase ? { phase, tool, detail: null, at: 0 } : null });
  assert.deepEqual(taskStatus({ ...made, phase: 'preparing' }, null, null), { kind: 'preparing', text: 'preparing' });
  assert.deepEqual(taskStatus({ ...made, phase: 'failed', error: 'not a repository' }, null, null), { kind: 'failed', text: 'not a repository' });
  // What was done with it is the last word, whatever its agent does.
  assert.deepEqual(taskStatus({ ...made, outcome: { how: 'merged', at: 1 } }, session('running', 'tool'), some), { kind: 'landed', text: 'merged' });
  // An agent that waits comes before its changes.
  assert.equal(taskStatus(made, session('idle', 'waiting'), some).kind, 'needs-you');
  // Without hooks the window's own mark says it waits; with hooks that say it works, the hooks are right.
  assert.equal(taskStatus(made, session('idle'), none, true).kind, 'needs-you');
  assert.deepEqual(taskStatus(made, session('running', 'tool', 'Bash'), none, true), { kind: 'working', text: 'Bash' });
  assert.deepEqual(taskStatus(made, session('running', 'thinking'), some), { kind: 'working', text: 'thinking' });
  assert.deepEqual(taskStatus(made, session('running'), some), { kind: 'working', text: 'working' });
  // Quiet, with something changed: to review; the words say how much and whether it is committed.
  assert.deepEqual(taskStatus(made, session('idle'), some), { kind: 'review', text: '2 files · not committed' });
  assert.deepEqual(taskStatus(made, session('idle'), { ahead: 2, dirty: 0, files: [{ path: 'a', status: 'M', untracked: false }] }), { kind: 'review', text: '1 file' });
  assert.deepEqual(taskStatus(made, session('exited'), some), { kind: 'review', text: '2 files · not committed' });
  // Quiet, with nothing changed.
  assert.deepEqual(taskStatus(made, session('idle'), none), { kind: 'idle', text: 'idle' });
  assert.deepEqual(taskStatus(made, session('idle', 'done'), none), { kind: 'idle', text: 'idle' });
  assert.deepEqual(taskStatus(made, session('exited'), none), { kind: 'idle', text: 'agent ended' });
  assert.deepEqual(taskStatus(made, null, none), { kind: 'idle', text: 'no agent' });
  // The shell an agent left behind (quiet, with no AI in it) neither waits nor works, whatever the window marked.
  assert.deepEqual(taskStatus(made, { ...session('idle'), ai: null }, none, true), { kind: 'idle', text: 'agent ended' });
  assert.deepEqual(taskStatus(made, { ...session('idle'), ai: null }, some, true), { kind: 'review', text: '2 files · not committed' });
  // A shell that is printing may be the agent on its way in: at work until it is known.
  assert.deepEqual(taskStatus(made, { ...session('running'), ai: null }, none), { kind: 'working', text: 'working' });
});

test('the list puts who waits first, then those at work, what there is to review, the rest; the newest first in each', () => {
  const rows: Array<{ status: TaskStatusKind; createdAt: number; name: string }> = [
    { status: 'idle', createdAt: 9, name: 'idle' },
    { status: 'review', createdAt: 1, name: 'review old' },
    { status: 'working', createdAt: 2, name: 'working' },
    { status: 'review', createdAt: 5, name: 'review new' },
    { status: 'needs-you', createdAt: 3, name: 'needs' },
    { status: 'landed', createdAt: 8, name: 'landed' },
    { status: 'failed', createdAt: 4, name: 'failed' },
    { status: 'preparing', createdAt: 7, name: 'preparing' },
  ];
  assert.deepEqual(
    [...rows].sort(compareTasks).map((row) => row.name),
    ['needs', 'failed', 'working', 'preparing', 'review new', 'review old', 'idle', 'landed'],
  );
  // Every state has a group, and one only.
  const kinds: TaskStatusKind[] = ['preparing', 'failed', 'needs-you', 'working', 'review', 'idle', 'landed'];
  for (const kind of kinds) assert.equal(TASK_GROUPS.filter((group) => group.kinds.includes(kind)).length, 1, kind);
});

test('.worktreeinclude: gitignore syntax for the files a new worktree is given', () => {
  const rules = includeRules('# local files\n.env\n.env.*\n!.env.example\ncerts/\n/config/local.json\ndocs/*.pdf\n**/secrets/*.key\n[bad]\n!\n../up\n');
  const asked = (path: string): boolean => rules.matches(path);
  // A name without a slash is asked for at any depth; the last line that matches decides.
  assert.equal(asked('.env'), true);
  assert.equal(asked('packages/a/.env'), true);
  assert.equal(asked('.env.local'), true);
  assert.equal(asked('.env.example'), false);
  assert.equal(asked('packages/a/.env.example'), false);
  assert.equal(asked('src/.envrc'), false);
  assert.equal(asked('env'), false);
  // A folder, with all that is in it; a file of that name is not a folder.
  assert.equal(asked('certs/dev.pem'), true);
  assert.equal(asked('a/certs/x/y.pem'), true);
  assert.equal(asked('certs'), false);
  // With a slash it is from the root; one star stays inside a folder.
  assert.equal(asked('config/local.json'), true);
  assert.equal(asked('a/config/local.json'), false);
  assert.equal(asked('docs/a.pdf'), true);
  assert.equal(asked('docs/sub/a.pdf'), false);
  assert.equal(asked('x/secrets/a.key'), true);
  assert.equal(asked('secrets/a.key'), true);
  assert.equal(asked('secrets/a/b.key'), false);
  // What Git is asked for: each positive pattern as a file and as a folder; no line that climbs out, none it cannot read.
  assert.deepEqual(rules.pathspecs.slice(0, 4), [':(glob)**/.env', ':(glob)**/.env/**', ':(glob)**/.env.*', ':(glob)**/.env.*/**']);
  assert.equal(rules.pathspecs.includes(':(glob)config/local.json'), true);
  assert.equal(
    rules.pathspecs.some((spec) => spec.includes('..') || spec.includes('[') || spec.includes('example')),
    false,
  );
  assert.deepEqual(includeRules('').pathspecs, []);
  assert.equal(includeRules('# nothing\n').matches('.env'), false);
});

test("where a pushed branch can be proposed: the host's own page, for the hosts whose address says which they are", () => {
  assert.equal(proposeUrl('https://github.com/acme/atlas.git', 'main', 'mozel/fix-the-parser-3f9a2c'), 'https://github.com/acme/atlas/compare/main...mozel/fix-the-parser-3f9a2c?expand=1');
  assert.equal(proposeUrl('git@github.com:acme/atlas.git', 'feat/compact-settings', 'mozel/x-1'), 'https://github.com/acme/atlas/compare/feat/compact-settings...mozel/x-1?expand=1');
  assert.equal(proposeUrl('ssh://git@github.com/owner/repo', 'main', 'mozel/x-1'), 'https://github.com/owner/repo/compare/main...mozel/x-1?expand=1');
  assert.equal(proposeUrl('https://github.enterprise.example.com:8443/owner/repo.git', 'main', 'mozel/x-1'), 'https://github.enterprise.example.com:8443/owner/repo/compare/main...mozel/x-1?expand=1');
  assert.equal(proposeUrl('https://user@gitlab.com/group/sub/repo.git', 'main', 'mozel/x-1'), 'https://gitlab.com/group/sub/repo/-/merge_requests/new?merge_request%5Bsource_branch%5D=mozel%2Fx-1&merge_request%5Btarget_branch%5D=main');
  assert.equal(proposeUrl('git@bitbucket.org:team/repo.git', 'main', 'mozel/x-1'), 'https://bitbucket.org/team/repo/pull-requests/new?source=mozel%2Fx-1&dest=main');
  assert.equal(proposeUrl('https://codeberg.org/owner/repo.git', 'main', 'mozel/x-1'), 'https://codeberg.org/owner/repo/compare/main...mozel/x-1');
  // A host that does not say what it is, a folder, a remote that is a program, a path that climbs: nothing is opened.
  for (const remote of ['https://git.example.com/owner/repo.git', '/Users/me/repos/bare.git', 'https://github.com/owner/../repo.git', 'ext::sh -c evil', 'C:\\repos\\x', '']) assert.equal(proposeUrl(remote, 'main', 'mozel/x-1'), null, remote);
});

test('a diff is read into lines that say what each is; a commit takes the title when no message is written', () => {
  assert.deepEqual(
    diffLines('diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n').map((line) => `${line.kind}:${line.text}`),
    ['meta:diff --git a/a.txt b/a.txt', 'meta:index 1..2 100644', 'meta:--- a/a.txt', 'meta:+++ b/a.txt', 'hunk:@@ -1,2 +1,2 @@', 'same: one', 'del:-two', 'add:+2'],
  );
  assert.deepEqual(diffLines(''), []);
  assert.equal(commitSubject('Fix the   parser…'), 'Fix the parser');
  assert.equal(commitSubject('  '), 'Task');
});

test('a comment on lines of a diff: each line knows its number, as the file is now or as it was, and the comment says where', () => {
  const lines = numberedDiffLines('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -10,3 +10,4 @@ export\n one\n-two\n+2\n+2b\n three\n');
  assert.deepEqual(lines.filter((line) => line.kind !== 'meta').map((line) => [line.kind, line.text, line.line, line.was]), [
    ['hunk', '@@ -10,3 +10,4 @@ export', null, false],
    ['same', ' one', 10, false],
    ['del', '-two', 11, true],
    ['add', '+2', 11, false],
    ['add', '+2b', 12, false],
    ['same', ' three', 13, false],
  ]);
  const added = lines.filter((line) => line.kind === 'add');
  assert.equal(lineComment('src/a.ts', added, '  Why two lines?  '), 'On src/a.ts lines 11–12:\n> +2\n> +2b\nWhy two lines?\n');
  assert.equal(lineComment('src/a.ts', lines.filter((line) => line.kind === 'del'), 'Keep it.'), 'On src/a.ts line 11 (as it was):\n> -two\nKeep it.\n');
});

test('a task’s programs get its own variables, a preset’s lines are read as KEY=value without MOZEL_…, and blocks of ports do not overlap', async () => {
  const { taskEnvironment, presetEnvironment, freePortBlock, TASK_PORT_FIRST, TASK_PORT_BLOCK } = await import('../src/shared/tasks.ts');
  const env = taskEnvironment({ id: 't1', title: 'Fix it', root: '/p', folder: '/w', branch: 'mozel/fix', base: 'main', port: 41_010 });
  assert.deepEqual(env, { MOZEL_TASK_ID: 't1', MOZEL_TASK_TITLE: 'Fix it', MOZEL_PROJECT_ROOT: '/p', MOZEL_WORKTREE: '/w', MOZEL_BRANCH: 'mozel/fix', MOZEL_BASE: 'main', MOZEL_PORT: '41010', MOZEL_PORTS: '41010-41019' });
  assert.equal('MOZEL_PORT' in taskEnvironment({ id: 't', title: 't', root: '/p', folder: '/p', branch: null, base: null }), false);
  assert.deepEqual(presetEnvironment(['API_URL=http://x?a=b', 'not a pair', 'MOZEL_PORT=1', ' SPACED = no', 'EMPTY=']), { API_URL: 'http://x?a=b', EMPTY: '' });
  assert.equal(freePortBlock([]), TASK_PORT_FIRST);
  assert.equal(freePortBlock([TASK_PORT_FIRST, null, TASK_PORT_FIRST + 2 * TASK_PORT_BLOCK]), TASK_PORT_FIRST + TASK_PORT_BLOCK);
});
