// The life of a task without a window (main/tasks.ts): made in a repository
// built for the test, its agent "started" by a stand-in that only records what it was given;
// then what it changed, a commit, a merge, and the way it is put away. Also: a task in the
// project's own folder, one in a folder that is no repository, and what is kept on disk.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AgentPreset, PtySessionInfo } from '../src/shared/ipc.ts';
import type { Task } from '../src/shared/tasks.ts';
import { taskFromRecord, TaskManager } from '../src/main/tasks.ts';
import { parentOf } from '../src/shared/tasks.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

interface World {
  base: string;
  root: string;
  manager: TaskManager;
  started: Array<{ preset: string; cwd: string; title: string; prompt: string | null; sessionId: string }>;
  ended: string[];
  lists: Task[][];
  /** Waits until the list says of a task what `done` asks. */
  until: (taskId: string, done: (task: Task) => boolean) => Promise<Task>;
  /** The sessions that still run (the stand-in's): taken out, a session has ended. */
  live: Map<string, PtySessionInfo>;
  /** Other repositories' worktrees kept as their task was put away. */
  kept: string[];
}

const PRESETS: AgentPreset[] = [
  { id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] },
  { id: 'claude', name: 'Claude Code', kind: 'agent', command: 'claude', args: [] },
];

function world(options: { repository?: boolean; setUp?: (task: Task) => Promise<string | null>; worktreeHome?: string; branchPrefix?: string; busy?: (task: Task) => boolean; mergedInto?: (child: Task, lead: Task) => void } = {}): World {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-task-manager-')));
  const root = path.join(base, 'project');
  mkdirSync(root);
  if (options.repository !== false) {
    sh(root, 'init', '--quiet', '-b', 'main');
    sh(root, 'config', 'user.email', 'test@example.invalid');
    sh(root, 'config', 'user.name', 'Test');
    writeFileSync(path.join(root, 'README.md'), '# Project\n');
    writeFileSync(path.join(root, '.gitignore'), '.env\n');
    writeFileSync(path.join(root, '.worktreeinclude'), '.env\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '--quiet', '-m', 'first');
    writeFileSync(path.join(root, '.env'), 'KEY=value\n');
  }
  const started: World['started'] = [];
  const ended: string[] = [];
  const lists: Task[][] = [];
  const live = new Map<string, PtySessionInfo>();
  const kept: string[] = [];
  const manager = new TaskManager({
    extrasKept: (_title, folders) => void kept.push(...folders),
    file: path.join(base, 'profile', 'tasks.json'),
    promptsDir: path.join(base, 'profile', 'tasks'),
    worktreesDir: path.join(base, 'worktrees'),
    scratchDir: path.join(base, 'scratch'),
    presets: () => PRESETS,
    startSession: ({ preset, cwd, title, promptFile, tabId }) => {
      const sessionId = `session-${started.length + 1}`;
      started.push({ preset: preset.id, cwd, title, prompt: promptFile ? readFileSync(promptFile, 'utf8') : null, sessionId });
      live.set(sessionId, { id: sessionId, status: 'idle' } as PtySessionInfo);
      // A tab of its own; the one it has when it is started again.
      return { sessionId, tabId: tabId ?? `tab-${started.length}` };
    },
    session: (sessionId) => live.get(sessionId),
    endSession: (sessionId) => {
      ended.push(sessionId);
      live.delete(sessionId);
    },
    changed: (tasks) => lists.push(tasks),
    ...(options.setUp ? { setUp: options.setUp } : {}),
    ...(options.worktreeHome ? { worktreeHome: () => options.worktreeHome!, worktreeRoots: () => [options.worktreeHome!] } : {}),
    ...(options.branchPrefix ? { branchPrefix: () => options.branchPrefix! } : {}),
    ...(options.busy ? { busy: options.busy } : {}),
    ...(options.mergedInto ? { mergedInto: options.mergedInto } : {}),
  });
  const until: World['until'] = async (taskId, done) => {
    for (let i = 0; i < 400; i += 1) {
      const task = manager.list().find((entry) => entry.id === taskId);
      if (task && done(task)) return task;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`the task never got there: ${JSON.stringify(manager.list().find((entry) => entry.id === taskId))}`);
  };
  return { base, root, manager, started, ended, lists, until, live, kept };
}

test('a task is made in a worktree of its own, given the files the project names, and its agent is started there with the prompt', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Fix the parser\n\nIt drops the last line.', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  // It is in the list at once, being made.
  assert.equal(made.phase, 'preparing');
  assert.equal(made.title, 'Fix the parser');
  assert.match(made.branch ?? '', /^mozel\/fix-the-parser-[0-9a-f]{6}$/);
  assert.equal(made.base, 'main');
  assert.equal(made.root, w.root);
  assert.equal(made.folder, path.join(w.base, 'worktrees', 'project', made.branch!.split('/')[1]!));
  assert.equal(w.lists.at(-1)!.length, 1);
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.equal(ready.sessionId, 'session-1');
  assert.equal(ready.tabId, 'tab-1');
  assert.equal(ready.copied, 1);
  assert.equal(ready.note, null);
  assert.equal(sh(ready.folder, 'rev-parse', '--abbrev-ref', 'HEAD'), ready.branch);
  assert.equal(readFileSync(path.join(ready.folder, '.env'), 'utf8'), 'KEY=value\n');
  // The agent: the preset, in the worktree, with the whole prompt, line breaks and all.
  assert.deepEqual(w.started, [{ preset: 'claude', cwd: ready.folder, title: 'Fix the parser', prompt: 'Fix the parser\n\nIt drops the last line.', sessionId: 'session-1' }]);
  // The prompt is kept as a file for its owner only.
  if (process.platform !== 'win32') assert.equal(statSync(path.join(w.base, 'profile', 'tasks', `${made.id}.txt`)).mode & 0o777, 0o600);

  // What it changed, read against where it started.
  assert.deepEqual(await w.manager.changes(made.id), { ahead: 0, behind: 0, dirty: 0, added: 0, removed: 0, files: [], against: ready.baseCommit });
  writeFileSync(path.join(ready.folder, 'README.md'), '# Project\n\nFixed.\n');
  writeFileSync(path.join(ready.folder, 'new.txt'), 'new\n');
  const changes = await w.manager.changes(made.id, true);
  assert.deepEqual(
    changes?.files.map((file) => `${file.status} ${file.path}`),
    ['? new.txt', 'M README.md'],
  );
  assert.match(await w.manager.diff(made.id, 'README.md', false), /^\+Fixed\.$/m);
  // Only a file the task changed can be asked for.
  assert.equal(await w.manager.diff(made.id, '.env', true), '');
  assert.equal(await w.manager.diff(made.id, '../project/README.md', false), '');

  // Not merged, not committed: it is not put away without being told to throw the work away.
  const refused = await w.manager.archive(made.id, false);
  assert.deepEqual(refused, { ok: false, reason: 'unmerged', message: 'It has changes that are not committed' });
  assert.equal(existsSync(ready.folder), true);

  // A commit without a message takes the title; then the merge.
  const committed = await w.manager.commit(made.id, '');
  assert.equal(committed.ok, true, committed.message);
  assert.equal(sh(ready.folder, 'log', '-1', '--format=%s'), 'Fix the parser');
  assert.deepEqual(await w.manager.archive(made.id, false), { ok: false, reason: 'unmerged', message: 'Its commits are not merged and not pushed' });
  const merged = await w.manager.merge(made.id);
  assert.equal(merged.ok, true, merged.message);
  assert.equal(readFileSync(path.join(w.root, 'new.txt'), 'utf8'), 'new\n');
  assert.equal(w.manager.get(made.id)?.outcome?.how, 'merged');

  // Merged: put away without a question. The agent ends, the worktree, the branch and the prompt's file go.
  assert.deepEqual(await w.manager.archive(made.id, false), { ok: true });
  assert.deepEqual(w.ended, ['session-1']);
  assert.equal(existsSync(ready.folder), false);
  assert.throws(() => sh(w.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${ready.branch}`));
  assert.equal(existsSync(path.join(w.base, 'profile', 'tasks', `${made.id}.txt`)), false);
  assert.deepEqual(w.manager.list(), []);
  // The project's own files were never touched.
  assert.equal(readFileSync(path.join(w.root, '.env'), 'utf8'), 'KEY=value\n');
});

test('work that is nowhere else is thrown away only when that is said, and then it is gone', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Try something', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  writeFileSync(path.join(ready.folder, 'tried.txt'), 'tried\n');
  assert.equal((await w.manager.commit(made.id, 'Tried')).ok, true);
  assert.equal((await w.manager.archive(made.id, false)).ok, false);
  assert.deepEqual(await w.manager.archive(made.id, true), { ok: true });
  assert.equal(existsSync(ready.folder), false);
  assert.throws(() => sh(w.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${ready.branch}`));
  assert.equal(existsSync(path.join(w.root, 'tried.txt')), false);
});

test('a new worktree is set up before its agent starts: the agent waits, and what went wrong is the task’s note', async () => {
  let release: (problem: string | null) => void = () => undefined;
  const asked: Array<{ folder: string; files: string[]; started: number }> = [];
  const w = world({
    setUp: (task) => {
      // The worktree is there, with the files the project names, and the agent is not started yet.
      asked.push({ folder: task.folder, files: readdirSync(task.folder).sort(), started: w.started.length });
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const made = await w.manager.create({ prompt: 'Add a page', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  for (let i = 0; i < 400 && asked.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(asked, [{ folder: made.folder, files: ['.env', '.git', '.gitignore', '.worktreeinclude', 'README.md'], started: 0 }]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(w.manager.get(made.id)?.phase, 'preparing');
  assert.equal(w.started.length, 0);
  release('“Install” did not succeed in the worktree; its terminal stays in the project.');
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.equal(ready.note, '“Install” did not succeed in the worktree; its terminal stays in the project.');
  assert.deepEqual(w.started.map((start) => start.cwd), [made.folder]);
  // A task in the project's own folder gets no worktree, and nothing is set up for it.
  const local = await w.manager.create({ prompt: 'Read the notes', presetId: 'claude', cwd: w.root, isolation: 'local' });
  await w.until(local.id, (task) => task.phase === 'ready');
  assert.equal(asked.length, 1);
});

test('a task in the project’s own folder has no branch: its changes can be read, and nothing of Git is done for it', async () => {
  const w = world();
  mkdirSync(path.join(w.root, 'docs'));
  const made = await w.manager.create({ prompt: 'Write the docs', presetId: 'claude', cwd: path.join(w.root, 'docs'), isolation: 'local' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.equal(ready.branch, null);
  assert.equal(ready.isolation, 'local');
  assert.equal(ready.root, w.root);
  // The agent starts in the folder that was chosen, not at the top of the repository.
  assert.equal(ready.folder, path.join(w.root, 'docs'));
  assert.equal(w.started[0]!.cwd, path.join(w.root, 'docs'));
  writeFileSync(path.join(w.root, 'docs', 'guide.md'), '# Guide\n');
  const changes = await w.manager.changes(made.id, true);
  assert.deepEqual(changes?.files.map(({ hash, ...file }) => ({ ...file, hashed: /^[0-9a-f]{16}$/.test(hash ?? '') })), [{ path: 'docs/guide.md', status: '?', untracked: true, hashed: true }]);
  assert.match(await w.manager.diff(made.id, 'docs/guide.md', true), /^\+# Guide$/m);
  // Committing "everything" in the user's own checkout is not Mozel's to do, nor a merge or a push.
  assert.equal((await w.manager.commit(made.id, 'Docs')).ok, false);
  assert.equal((await w.manager.merge(made.id)).ok, false);
  assert.equal((await w.manager.push(made.id)).ok, false);
  assert.equal(sh(w.root, 'status', '--porcelain', '--untracked-files=all').includes('docs/guide.md'), true);
  // Put away: the agent ends; the folder and what is in it stay.
  assert.deepEqual(await w.manager.archive(made.id, false), { ok: true });
  assert.equal(existsSync(path.join(w.root, 'docs', 'guide.md')), true);
});

test('a folder that is no repository, and a repository with no commit, still get their agent; a worktree is not made for them', async () => {
  const plain = world({ repository: false });
  const made = await plain.manager.create({ prompt: 'Sort these files', presetId: 'claude', cwd: plain.root, isolation: 'worktree' });
  const ready = await plain.until(made.id, (task) => task.phase === 'ready');
  assert.deepEqual({ repository: ready.repository, isolation: ready.isolation, branch: ready.branch, folder: ready.folder }, { repository: false, isolation: 'local', branch: null, folder: plain.root });
  assert.equal(await plain.manager.changes(made.id), null);
  const empty = world({ repository: false });
  sh(empty.root, 'init', '--quiet', '-b', 'main');
  const first = await empty.manager.create({ prompt: 'Start the project', presetId: 'claude', cwd: empty.root, isolation: 'worktree' });
  const there = await empty.until(first.id, (task) => task.phase === 'ready');
  assert.deepEqual({ repository: there.repository, isolation: there.isolation, branch: there.branch }, { repository: true, isolation: 'local', branch: null });
  assert.equal(await empty.manager.changes(first.id), null);
});

test('a task starts from another branch when asked, in a worktree of its own; a branch that is not there, or the project’s own folder, is refused', async () => {
  const w = world();
  sh(w.root, 'checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(w.root, 'feature.txt'), 'f\n');
  sh(w.root, 'add', '-A');
  sh(w.root, 'commit', '-q', '-m', 'On the feature');
  sh(w.root, 'checkout', '-q', 'main');
  const made = await w.manager.create({ prompt: 'Go on with the feature', presetId: 'claude', cwd: w.root, isolation: 'worktree', from: 'feature' });
  assert.equal(made.base, 'feature');
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.equal(sh(ready.folder, 'log', '-1', '--format=%s'), 'On the feature');
  // The project itself stayed where it was.
  assert.equal(sh(w.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'claude', cwd: w.root, isolation: 'worktree', from: 'nowhere' }), /There is no branch “nowhere” to start from/);
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'claude', cwd: w.root, isolation: 'local', from: 'feature' }), /choose a worktree of its own/);
});

test('the branch a task came from is brought into it: a clean merge in its worktree; a conflict named and left midway, and taken back on asking', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Change the readme', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  // main gains a commit of its own after the task began.
  writeFileSync(path.join(w.root, 'later.txt'), 'later\n');
  sh(w.root, 'add', '-A');
  sh(w.root, 'commit', '-q', '-m', 'Later on main');
  // Foretold: one commit behind, nothing in conflict.
  const ahead = await w.manager.changes(made.id, true);
  assert.deepEqual([ahead?.behind, ahead?.conflicts], [1, undefined]);
  const clean = await w.manager.bringBase(made.id);
  assert.deepEqual([clean.ok, clean.message, clean.conflicts], [true, 'Brought main in', []]);
  assert.match(sh(ready.folder, 'log', '--format=%s'), /Later on main/);
  // Both change the same line: the conflict is named, the merge waits, and is taken back when asked.
  writeFileSync(path.join(w.root, 'same.txt'), 'main\n');
  sh(w.root, 'add', '-A');
  sh(w.root, 'commit', '-q', '-m', 'Main writes same');
  writeFileSync(path.join(ready.folder, 'same.txt'), 'task\n');
  sh(ready.folder, 'add', '-A');
  sh(ready.folder, 'commit', '-q', '-m', 'Task writes same');
  // Foretold by name, and nothing merged to know it.
  const foretold = await w.manager.changes(made.id, true);
  assert.deepEqual(foretold?.conflicts, ['same.txt']);
  assert.equal(existsSync(path.resolve(ready.folder, sh(ready.folder, 'rev-parse', '--git-path', 'MERGE_HEAD'))), false);
  const clash = await w.manager.bringBase(made.id);
  assert.deepEqual([clash.ok, clash.message, clash.conflicts], [false, '1 file conflicts with main', ['same.txt']]);
  assert.equal(sh(ready.folder, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD').length, 40);
  await w.manager.giveUpBase(made.id);
  assert.throws(() => sh(ready.folder, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'));
  // Uncommitted work is not mixed into a merge.
  writeFileSync(path.join(ready.folder, 'same.txt'), 'dirty\n');
  const dirty = await w.manager.bringBase(made.id);
  assert.deepEqual([dirty.ok, dirty.message], [false, 'The task has changes that are not committed: commit them first']);
});

test('a lead’s child stands on the lead’s branch and is merged into it inside the lead’s worktree, never while the lead is in a turn', async () => {
  let busy = true;
  const told: string[] = [];
  const w = world({ busy: () => busy, mergedInto: (child, lead) => told.push(`${child.title} → ${lead.title}`) });
  const lead = await w.manager.create({ prompt: 'Fix the parser', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(lead.id, (task) => task.phase === 'ready');
  writeFileSync(path.join(ready.folder, 'parser.ts'), 'one\n');
  sh(ready.folder, 'add', '-A');
  sh(ready.folder, 'commit', '-q', '-m', 'Lead: the parser');
  // The child starts from the lead's branch as last committed.
  const child = await w.manager.create({ prompt: 'Write the tests', presetId: 'claude', cwd: w.root, isolation: 'worktree', onTop: lead.id });
  const kid = await w.until(child.id, (task) => task.phase === 'ready');
  assert.deepEqual([kid.base, kid.stackedOn], [ready.branch, lead.id]);
  assert.equal(readFileSync(path.join(kid.folder, 'parser.ts'), 'utf8'), 'one\n');
  writeFileSync(path.join(kid.folder, 'parser.test.ts'), 'test\n');
  sh(kid.folder, 'add', '-A');
  sh(kid.folder, 'commit', '-q', '-m', 'Child: a test');
  // While the lead's agent is in a turn nothing goes into its worktree.
  const waiting = await w.manager.merge(child.id);
  assert.equal(waiting.ok, false);
  assert.match(waiting.message, /“Fix the parser” is in the middle of a turn: merge when it rests/);
  assert.equal(w.manager.get(child.id)?.outcome, null);
  // At rest: merged inside the lead's worktree (the project's own checkout stays on main), and the lead is told.
  busy = false;
  const merged = await w.manager.merge(child.id);
  assert.equal(merged.ok, true, merged.message);
  assert.equal(merged.message, `Merged into ${ready.branch}`);
  assert.equal(readFileSync(path.join(ready.folder, 'parser.test.ts'), 'utf8'), 'test\n');
  assert.equal(sh(w.root, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(w.manager.get(child.id)?.outcome?.how, 'merged');
  assert.deepEqual(told, ['Write the tests → Fix the parser']);
});

test('only the files chosen are committed, and one file of the task is taken back to how it was when the task began', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Touch two files', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  writeFileSync(path.join(ready.folder, 'kept.txt'), 'kept\n');
  writeFileSync(path.join(ready.folder, 'later.txt'), 'later\n');
  const some = await w.manager.commit(made.id, 'Only kept', ['kept.txt']);
  assert.deepEqual([some.ok, some.message], [true, 'Committed 1 file']);
  assert.equal(sh(ready.folder, 'show', '--name-only', '--format=', 'HEAD'), 'kept.txt');
  assert.equal(sh(ready.folder, 'status', '--porcelain'), '?? later.txt');
  // Taken back: a file that was not there goes; a file that was there is as it was.
  assert.deepEqual((await w.manager.takeBackFile(made.id, 'later.txt')).ok, true);
  assert.equal(existsSync(path.join(ready.folder, 'later.txt')), false);
  writeFileSync(path.join(ready.folder, 'README.md'), 'changed\n');
  assert.equal((await w.manager.takeBackFile(made.id, 'README.md')).ok, true);
  assert.equal(readFileSync(path.join(ready.folder, 'README.md'), 'utf8'), '# Project\n');
  assert.equal((await w.manager.takeBackFile(made.id, '../outside')).ok, false);
  assert.equal((await w.manager.commit(made.id, 'x', ['-p'])).ok, false);
});

test('what looks like a key is found before a commit (in the files chosen) and before a push (in the commits not yet sent)', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Hold a key', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  const token = ['gh', 'p_', 'b'.repeat(36)].join('');
  writeFileSync(path.join(ready.folder, 'plain.txt'), 'plain\n');
  writeFileSync(path.join(ready.folder, 'keys.ts'), `// keys\nexport const key = '${token}';\n`);
  assert.deepEqual(await w.manager.secretsBefore(made.id, 'commit'), [{ file: 'keys.ts', line: 2, kind: 'a GitHub token' }]);
  assert.deepEqual(await w.manager.secretsBefore(made.id, 'commit', ['plain.txt']), []);
  assert.deepEqual(await w.manager.secretsBefore(made.id, 'push'), []);
  assert.equal((await w.manager.commit(made.id, 'Both', undefined)).ok, true);
  assert.deepEqual(await w.manager.secretsBefore(made.id, 'commit'), []);
  assert.deepEqual(await w.manager.secretsBefore(made.id, 'push'), [{ file: 'keys.ts', line: 2, kind: 'a GitHub token' }]);
});

test('worktrees go in the folder the user chose, their branches begin with the word they chose, and one is taken away from there', async () => {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-worktree-home-')));
  const w = world({ worktreeHome: home, branchPrefix: 'agent' });
  const made = await w.manager.create({ prompt: 'Fix the parser', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.match(ready.branch ?? '', /^agent\/fix-the-parser-[a-z0-9]{6}$/);
  assert.equal(ready.folder.startsWith(`${home}${path.sep}`), true);
  assert.equal(sh(ready.folder, 'rev-parse', '--abbrev-ref', 'HEAD'), ready.branch);
  // Put away: its worktree goes from that folder (a folder Mozel made worktrees in).
  const away = await w.manager.archive(made.id, true);
  assert.equal(away.ok, true);
  assert.equal(existsSync(ready.folder), false);
});

test('a new worktree has its submodules set up, as the project has them', async () => {
  // A local submodule is fetched through the file protocol, which Git allows only where it is told to.
  const before = { count: process.env['GIT_CONFIG_COUNT'], key: process.env['GIT_CONFIG_KEY_0'], value: process.env['GIT_CONFIG_VALUE_0'] };
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' });
  try {
    const w = world();
    const lib = path.join(w.base, 'lib');
    mkdirSync(lib);
    sh(lib, 'init', '--quiet', '-b', 'main');
    writeFileSync(path.join(lib, 'lib.txt'), 'the library\n');
    sh(lib, 'add', '-A');
    sh(lib, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'lib');
    sh(w.root, 'submodule', 'add', '--quiet', lib, 'vendor/lib');
    sh(w.root, 'commit', '--quiet', '-m', 'with the library');
    const made = await w.manager.create({ prompt: 'Use the library', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
    const ready = await w.until(made.id, (task) => task.phase === 'ready');
    assert.equal(readFileSync(path.join(ready.folder, 'vendor', 'lib', 'lib.txt'), 'utf8'), 'the library\n');
    assert.equal(ready.note, null);
  } finally {
    for (const [name, value] of [['GIT_CONFIG_COUNT', before.count], ['GIT_CONFIG_KEY_0', before.key], ['GIT_CONFIG_VALUE_0', before.value]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('a task without words gets its worktree and its agent all the same: the agent is told in its own terminal', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: '  \n ', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  assert.equal(made.title, 'New task');
  assert.match(made.branch ?? '', /^mozel\/new-task-[0-9a-f]{6}$/);
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.equal(sh(ready.folder, 'rev-parse', '--abbrev-ref', 'HEAD'), ready.branch);
  // Started with no prompt, and no file was written for one.
  assert.deepEqual(w.started, [{ preset: 'claude', cwd: ready.folder, title: 'New task', prompt: null, sessionId: 'session-1' }]);
  assert.equal(existsSync(path.join(w.base, 'profile', 'tasks', `${made.id}.txt`)), false);
});

test('what cannot be a task is refused before anything is made', async () => {
  const w = world();
  await assert.rejects(w.manager.create({ prompt: 'x'.repeat(20_001), presetId: 'claude', cwd: w.root, isolation: 'worktree' }), /too long/);
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'shell', cwd: w.root, isolation: 'worktree' }), /needs an agent/);
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'gone', cwd: w.root, isolation: 'worktree' }), /needs an agent/);
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'claude', cwd: path.join(w.root, 'nowhere'), isolation: 'worktree' }), /not there/);
  await assert.rejects(w.manager.create({ prompt: 'x', presetId: 'claude', cwd: 'relative/path', isolation: 'worktree' }), /not there/);
  assert.deepEqual(w.manager.list(), []);
  assert.deepEqual(w.started, []);
  assert.equal(existsSync(path.join(w.base, 'worktrees')), false);
});

test('the list is kept in the profile and read again; a session does not outlive the app, and its agent can be started again', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Keep me', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  await w.manager.flush();
  const saved = JSON.parse(readFileSync(path.join(w.base, 'profile', 'tasks.json'), 'utf8')) as { version: number; tasks: Task[] };
  assert.equal(saved.version, 1);
  assert.equal(saved.tasks.length, 1);
  // Opened again: another run of the app, whose sessions are all new.
  const again_sessions = new Map<string, PtySessionInfo>();
  const again = new TaskManager({
    file: path.join(w.base, 'profile', 'tasks.json'),
    promptsDir: path.join(w.base, 'profile', 'tasks'),
    worktreesDir: path.join(w.base, 'worktrees'),
    scratchDir: path.join(w.base, 'scratch'),
    presets: () => PRESETS,
    startSession: ({ cwd, promptFile, tabId }) => {
      const sessionId = `session-new-${w.started.length}`;
      w.started.push({ preset: 'claude', cwd, title: tabId ?? '', prompt: promptFile, sessionId });
      return { sessionId, tabId };
    },
    session: (sessionId) => again_sessions.get(sessionId),
    endSession: () => undefined,
    changed: () => undefined,
  });
  await again.load();
  const kept = again.list();
  assert.equal(kept.length, 1);
  assert.deepEqual({ id: kept[0]!.id, title: kept[0]!.title, branch: kept[0]!.branch, folder: kept[0]!.folder, phase: kept[0]!.phase, sessionId: kept[0]!.sessionId }, { id: made.id, title: 'Keep me', branch: ready.branch, folder: ready.folder, phase: 'ready', sessionId: null });
  // The app gave its tab a shell in its folder: the task has a session again, and no agent in it.
  again_sessions.set('shell-1', { id: 'shell-1', status: 'idle', ai: null } as PtySessionInfo);
  again.adopt(made.id, 'tab-1', 'shell-1');
  assert.equal(again.list()[0]!.sessionId, 'shell-1');
  // Its agent again, in its folder and in its tab, without the prompt a second time.
  const restarted = again.restart(made.id);
  assert.equal(restarted.sessionId, 'session-new-1');
  assert.equal(restarted.tabId, 'tab-1');
  assert.deepEqual(w.started.at(-1), { preset: 'claude', cwd: ready.folder, title: 'tab-1', prompt: null, sessionId: 'session-new-1' });
  // While it runs (an agent holds the terminal), asking again starts nothing more.
  again_sessions.set('session-new-1', { id: 'session-new-1', status: 'idle', ai: 'claude' } as PtySessionInfo);
  again.restart(made.id);
  assert.equal(w.started.length, 2);
  // Ended, with its shell left behind: started again, in the same tab.
  again_sessions.set('session-new-1', { id: 'session-new-1', status: 'idle', ai: null } as PtySessionInfo);
  assert.equal(again.restart(made.id).sessionId, 'session-new-2');
  assert.equal(w.started.length, 3);
});

test('a saved record is read as data: what is not a task is left out, and one that was being made when the app closed says so', () => {
  assert.equal(taskFromRecord(null), null);
  assert.equal(taskFromRecord({ id: 'x' }), null);
  assert.equal(taskFromRecord({ id: 'x', prompt: 'p', root: 'relative', folder: '/abs', presetId: 'claude' }), null);
  // (A pull request that is no pull request, like an outcome that is none, is read as nothing.)
  const read = taskFromRecord({ id: 'x', prompt: 'Do it\nnow', root: '/r', folder: '/r', presetId: 'claude', phase: 'preparing', isolation: 'anything', outcome: { how: 'won' }, pull: { number: 'seven', url: 'file:///x' }, archivedAt: 'yesterday' });
  assert.deepEqual(read, {
    id: 'x',
    title: 'Do it',
    prompt: 'Do it\nnow',
    presetId: 'claude',
    root: '/r',
    repository: false,
    isolation: 'local',
    branch: null,
    base: null,
    baseCommit: null,
    folder: '/r',
    sessionId: null,
    threadId: null,
    tabId: null,
    createdAt: 0,
    phase: 'failed',
    error: 'Mozel was closed while it was being made',
    note: null,
    copied: 0,
    outcome: null,
    pull: null,
    askedBy: null,
    stackedOn: null,
    archivedAt: null,
  });
  // One that Mozel itself kept is read back as it was.
  const pull = { number: 7, url: 'https://github.example/acme/atlas/pull/7', title: 'Do it', state: 'open', draft: true, review: null, checks: { passed: 1, failed: 0, running: 2 }, mergeable: null, reviews: [], failing: [] };
  assert.deepEqual(taskFromRecord({ id: 'y', prompt: 'p', root: '/r', folder: '/r', presetId: 'claude', pull })?.pull, pull);
});

test('a task for an agent with a conversation of Mozel’s own: the prompt is its first message, and it goes with the task', async () => {
  // The same world, with one more thing given to the manager: the way to start a conversation.
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-task-thread-')));
  const root = path.join(base, 'project');
  mkdirSync(root);
  sh(root, 'init', '--quiet', '-b', 'main');
  sh(root, 'config', 'user.email', 'test@example.invalid');
  sh(root, 'config', 'user.name', 'Test');
  writeFileSync(path.join(root, 'README.md'), '# Project\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '--quiet', '-m', 'first');
  const threads: Array<{ preset: string; cwd: string; title: string; prompt: string; start: unknown; folderThere: boolean }> = [];
  const gone: Array<{ threadId: string; folderThere: boolean }> = [];
  const renamed: string[] = [];
  const sessions: string[] = [];
  const manager: TaskManager = new TaskManager({
    file: path.join(base, 'profile', 'tasks.json'),
    promptsDir: path.join(base, 'profile', 'tasks'),
    worktreesDir: path.join(base, 'worktrees'),
    scratchDir: path.join(base, 'scratch'),
    presets: () => [...PRESETS, { id: 'plain', name: 'Plain', kind: 'agent', command: 'plain-agent', args: [], driver: 'terminal' }],
    startSession: ({ preset }) => {
      sessions.push(preset.id);
      return { sessionId: 'session-1', tabId: 'tab-s' };
    },
    session: (sessionId) => (sessions.length > 0 ? ({ id: sessionId, status: 'idle' } as PtySessionInfo) : undefined),
    endSession: () => undefined,
    // Only for the preset that has a driver; the other is left to a terminal.
    startThread: ({ preset, cwd, title, prompt, start }) => {
      if (preset.id !== 'claude') return null;
      threads.push({ preset: preset.id, cwd, title, prompt, start, folderThere: existsSync(cwd) });
      return { threadId: `thread-${threads.length}`, tabId: `tab-${threads.length}` };
    },
    hasThread: () => true,
    endThread: (threadId) => {
      const task = manager.kept().find((entry) => entry.threadId === threadId);
      gone.push({ threadId, folderThere: task ? existsSync(task.folder) : false });
      return Promise.resolve();
    },
    renameThread: (_threadId, title) => renamed.push(title),
    changed: () => undefined,
  });
  const until = async (taskId: string): Promise<Task> => {
    for (let i = 0; i < 400; i += 1) {
      const task = manager.list().find((entry) => entry.id === taskId);
      if (task && task.phase !== 'preparing') return task;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the task never got there');
  };

  const made = await manager.create({ prompt: 'Fix the parser\n\nIt drops the last line.', presetId: 'claude', cwd: root, isolation: 'worktree', start: { access: 'accept-edits', plan: true, model: 'opus' } });
  const ready = await until(made.id);
  // The conversation was started in the worktree, when the worktree was there, with the prompt and what was chosen.
  assert.deepEqual(threads, [{ preset: 'claude', cwd: ready.folder, title: 'Fix the parser', prompt: 'Fix the parser\n\nIt drops the last line.', start: { access: 'accept-edits', plan: true, model: 'opus' }, folderThere: true }]);
  assert.deepEqual([ready.threadId, ready.tabId, ready.sessionId, ready.phase], ['thread-1', 'tab-1', null, 'ready']);
  assert.deepEqual(sessions, []);
  // No prompt file is kept for it: the prompt went to the conversation.
  assert.equal(existsSync(path.join(base, 'profile', 'tasks', `${made.id}.txt`)), false);
  assert.equal(manager.ofThread('thread-1')?.id, made.id);
  // There is nothing to start again: its agent is started by the next message.
  assert.equal(manager.restart(made.id).threadId, 'thread-1');
  assert.deepEqual(sessions, []);
  // The task and its conversation have one name.
  manager.rename(made.id, 'A better name');
  assert.deepEqual(renamed, ['A better name']);

  // A preset that keeps to a terminal is started as before.
  const plain = await manager.create({ prompt: 'In a terminal', presetId: 'plain', cwd: root, isolation: 'local' });
  const plainReady = await until(plain.id);
  assert.deepEqual([plainReady.threadId, plainReady.sessionId], [null, 'session-1']);
  assert.deepEqual(sessions, ['plain']);

  // Put away: the conversation is let go while its folder is still there (its checkpoints go through that folder's repository).
  assert.deepEqual(await manager.archive(made.id, true), { ok: true });
  assert.deepEqual(gone, [{ threadId: 'thread-1', folderThere: true }]);
  assert.equal(existsSync(ready.folder), false);
  assert.equal(manager.ofThread('thread-1'), undefined);

  // A conversation that is already there (one made with a saved scene) becomes a task in the folder as it is.
  await manager.wrap({ presetId: 'claude', cwd: root, title: 'From a scene', threadId: 'thread-9', tabId: 'tab-9' });
  const wrapped = manager.ofThread('thread-9')!;
  assert.deepEqual([wrapped.isolation, wrapped.branch, wrapped.folder, wrapped.root, wrapped.repository, wrapped.phase, wrapped.base], ['local', null, root, root, true, 'ready', 'main']);
  // Its tab shows another conversation now (the old one's file was gone at the app's start).
  manager.adoptThread(wrapped.id, 'tab-10', 'thread-10');
  assert.deepEqual([manager.ofThread('thread-10')?.tabId, manager.ofThread('thread-9')], ['tab-10', undefined]);
});

test('what a task was started with is where the next card begins, also after the app was closed; started behind, its tab is made behind', async () => {
  const w = world();
  assert.equal(w.manager.lastStart(), null);
  // A terminal's agent, started behind: the one who makes its tab is told so.
  const behind: boolean[] = [];
  const file = path.join(w.base, 'profile', 'tasks.json');
  const manager = new TaskManager({
    file,
    promptsDir: path.join(w.base, 'profile', 'tasks'),
    worktreesDir: path.join(w.base, 'worktrees'),
    scratchDir: path.join(w.base, 'scratch'),
    presets: () => PRESETS,
    startSession: ({ behind: asked }) => {
      behind.push(asked === true);
      return { sessionId: `session-${behind.length}`, tabId: `tab-${behind.length}` };
    },
    session: (sessionId) => ({ id: sessionId, status: 'idle' }) as PtySessionInfo,
    endSession: () => undefined,
    changed: () => undefined,
  });
  const ready = async (id: string): Promise<void> => {
    for (let i = 0; i < 400 && manager.list().find((task) => task.id === id)?.phase !== 'ready'; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(manager.list().find((task) => task.id === id)?.phase, 'ready');
  };
  await ready((await manager.create({ prompt: 'One', presetId: 'claude', cwd: w.root, isolation: 'worktree', start: { access: 'accept-edits', plan: true, model: 'large', behind: true } })).id);
  await ready((await manager.create({ prompt: 'Two', presetId: 'claude', cwd: w.root, isolation: 'local' })).id);
  assert.deepEqual(behind, [true, false]);
  // The last one: in the project's own folder, with nothing chosen about leave, plan or model. "Behind" is not a choice to keep.
  assert.deepEqual(manager.lastStart(), { presetId: 'claude', isolation: 'local', access: null, plan: false, model: null });
  await manager.flush();
  const again = new TaskManager({ file, promptsDir: path.join(w.base, 'profile', 'tasks'), worktreesDir: path.join(w.base, 'worktrees'),
    scratchDir: path.join(w.base, 'scratch'), presets: () => PRESETS, startSession: () => ({ sessionId: 's', tabId: 't' }), session: () => undefined, endSession: () => undefined, changed: () => undefined });
  await again.load();
  assert.deepEqual(again.lastStart(), { presetId: 'claude', isolation: 'local', access: null, plan: false, model: null });
});

test('a task for no project works in a new, empty folder of its own, and all such tasks have one project: the folder they stand in', async () => {
  const w = world();
  const scratch = path.join(w.base, 'scratch');
  // Each gets a folder of its own, named by the day; none is the folder itself.
  const one = await w.manager.scratch();
  const two = await w.manager.scratch();
  assert.notEqual(one, two);
  assert.deepEqual([path.dirname(one), path.dirname(two)], [scratch, scratch]);
  assert.match(path.basename(one), /^\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/);
  assert.deepEqual(readdirSync(one), []);
  // A worktree is asked for and cannot be had: there is no repository to make one from, and none is looked for.
  const made = await w.manager.create({ prompt: 'A question that belongs nowhere', presetId: 'claude', cwd: one, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  assert.deepEqual([ready.root, ready.folder, ready.repository, ready.isolation, ready.branch], [scratch, one, false, 'local', null]);
  assert.equal(w.started.at(-1)!.cwd, one);
  const other = await w.manager.create({ prompt: 'Another one', presetId: 'claude', cwd: two, isolation: 'local' });
  assert.equal((await w.until(other.id, (task) => task.phase === 'ready')).root, scratch);
  // A folder that only lies deeper inside one of them is a folder like any other.
  mkdirSync(path.join(one, 'deeper'));
  const inside = await w.manager.create({ prompt: 'Deeper', presetId: 'claude', cwd: path.join(one, 'deeper'), isolation: 'local' });
  assert.equal((await w.until(inside.id, (task) => task.phase === 'ready')).root, path.join(one, 'deeper'));
});

test('a settled task lets its worktree go only where nothing in it would be lost; its branch stays, and the worktree comes back from it', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Fix the parser', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  // While its agent runs there, it stays.
  assert.equal(await w.manager.clearWorktree(made.id), 'Its agent still runs there');
  w.live.clear();
  // A change not committed, then commits nowhere else: it stays, and says why.
  writeFileSync(path.join(ready.folder, 'fixed.txt'), 'fixed\n');
  assert.equal(await w.manager.clearWorktree(made.id), 'It has changes that are not committed');
  assert.equal((await w.manager.commit(made.id, 'Fixed')).ok, true);
  assert.equal(await w.manager.clearWorktree(made.id), 'Its commits are not merged and not pushed');
  assert.equal(existsSync(ready.folder), true);
  // Merged: the worktree goes, the branch and the task stay, and the record says when.
  assert.equal((await w.manager.merge(made.id)).ok, true);
  assert.equal(await w.manager.clearWorktree(made.id), null);
  assert.equal(existsSync(ready.folder), false);
  assert.equal(sh(w.root, 'rev-parse', '--abbrev-ref', ready.branch!), ready.branch);
  const cleared = w.manager.get(made.id)!;
  assert.equal(typeof cleared.cleared, 'number');
  // Kept across a restart of the record.
  assert.equal(taskFromRecord(JSON.parse(JSON.stringify(cleared)))?.cleared, cleared.cleared);
  // Brought back: the worktree is made again from its branch, with its commit, and the record forgets it was cleared.
  assert.deepEqual(await w.manager.restoreWorktree(made.id), { ok: true, message: '' });
  assert.equal(readFileSync(path.join(ready.folder, 'fixed.txt'), 'utf8'), 'fixed\n');
  assert.equal(sh(ready.folder, 'rev-parse', '--abbrev-ref', 'HEAD'), ready.branch);
  assert.equal(w.manager.get(made.id)?.cleared, null);
});

test('the review reads a task commit by commit, leaves whitespace out when asked, searches every changed file, and keeps what was looked at', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Change the parser', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  writeFileSync(path.join(ready.folder, 'parser.ts'), 'export const parse = (text: string) => text.split(",");\n');
  sh(ready.folder, 'add', '-A');
  sh(ready.folder, 'commit', '--quiet', '-m', 'Add the parser');
  writeFileSync(path.join(ready.folder, 'README.md'), '#  Project\n\nIt parses quoted fields.\n');
  sh(ready.folder, 'commit', '--quiet', '-am', 'Say what it parses');
  writeFileSync(path.join(ready.folder, 'notes.txt'), 'quoted fields need care\n');
  // Two commits, the newest first, each with its files; one file's change in one of them.
  const commits = await w.manager.commits(made.id);
  assert.deepEqual(commits.map((commit) => [commit.subject, commit.files.map((file) => `${file.status} ${file.path}`)]), [['Say what it parses', ['M README.md']], ['Add the parser', ['A parser.ts']]]);
  assert.match(await w.manager.commitDiff(made.id, commits[1]!.sha, 'parser.ts'), /^\+export const parse/m);
  assert.equal(await w.manager.commitDiff(made.id, commits[1]!.sha, 'README.md'), '');
  assert.equal(await w.manager.commitDiff(made.id, 'f'.repeat(40), 'parser.ts'), '');
  // Whitespace left out: the heading's extra space is no change, the new lines are.
  const whole = await w.manager.diff(made.id, 'README.md', false);
  const spaced = await w.manager.diff(made.id, 'README.md', false, true);
  assert.match(whole, /^-# Project$/m);
  assert.doesNotMatch(spaced, /^-# Project$/m);
  assert.match(spaced, /^\+It parses quoted fields\.$/m);
  // A search through every changed file, the new one too, with where each line is.
  const found = await w.manager.search(made.id, 'QUOTED');
  assert.deepEqual(found, {
    hits: [
      { path: 'README.md', untracked: false, kind: 'add', line: 3, text: 'It parses quoted fields.' },
      { path: 'notes.txt', untracked: true, kind: 'add', line: 1, text: 'quoted fields need care' },
    ],
    more: false,
  });
  // What each file holds now is known by a hash: looked at, it is kept; changed again, the mark no longer matches.
  const changes = (await w.manager.changes(made.id, true))!;
  const readme = changes.files.find((file) => file.path === 'README.md')!;
  assert.match(readme.hash ?? '', /^[0-9a-f]{16}$/);
  w.manager.setViewed(made.id, 'README.md', readme.hash!);
  assert.deepEqual(w.manager.get(made.id)!.viewed, { 'README.md': readme.hash });
  writeFileSync(path.join(ready.folder, 'README.md'), '# Project\n\nIt parses quoted fields, and escapes.\n');
  const after = (await w.manager.changes(made.id, true))!.files.find((file) => file.path === 'README.md')!;
  assert.notEqual(after.hash, readme.hash);
  // Kept on disk with the task, and read back as it was; taken off, it is gone.
  assert.deepEqual(taskFromRecord(JSON.parse(JSON.stringify(w.manager.get(made.id))))!.viewed, { 'README.md': readme.hash });
  assert.equal(taskFromRecord({ ...JSON.parse(JSON.stringify(w.manager.get(made.id))), viewed: { 'a.txt': 'not a hash', 'b.txt': 7 } })!.viewed, undefined);
  w.manager.setViewed(made.id, 'README.md', null);
  assert.equal(w.manager.get(made.id)!.viewed, undefined);
});

test('tasks given the same words by several agents keep the race they are part of, also read back from disk', async () => {
  const w = world();
  const one = await w.manager.create({ prompt: 'Race', presetId: 'claude', cwd: w.root, isolation: 'worktree', race: 'race-0001-abcd' });
  const bad = await w.manager.create({ prompt: 'Race too', presetId: 'claude', cwd: w.root, isolation: 'worktree', race: 'no/good' });
  assert.equal(one.race, 'race-0001-abcd');
  assert.equal(bad.race, undefined);
  assert.equal(taskFromRecord(JSON.parse(JSON.stringify(w.manager.get(one.id))))!.race, 'race-0001-abcd');
  assert.equal(taskFromRecord({ ...JSON.parse(JSON.stringify(w.manager.get(one.id))), race: 'x' })!.race, undefined);
});

test('a task keeps the conversation that started it: written, read back, and read for older tasks from askedBy', () => {
  const base = { id: 'abcdef012345', title: 'T', prompt: 'p', presetId: 'claude', root: '/work', repository: false, isolation: 'local', branch: null, folder: '/work', createdAt: 1 };
  assert.equal(taskFromRecord({ ...base, parent: 'thread-1' })?.parent, 'thread-1');
  assert.equal(taskFromRecord(base)?.parent, undefined);
  // What is not a conversation's id is not kept.
  assert.equal(taskFromRecord({ ...base, parent: 'x'.repeat(65) })?.parent, undefined);
  assert.equal(parentOf({ parent: 'a', askedBy: null }), 'a');
  assert.equal(parentOf({ askedBy: 'b' }), 'b');
  assert.equal(parentOf({ askedBy: null }), null);
});

test('the issue a task was started from is kept with it and read again; one not to be trusted is not kept', async () => {
  const w = world();
  const issue = { name: '#12', title: 'The sidebar forgets its width', url: 'https://github.com/owner/repo/issues/12' };
  const made = await w.manager.create({ prompt: 'From an issue', presetId: 'claude', cwd: w.root, isolation: 'local', issue });
  assert.deepEqual(made.issue, issue);
  const bad = await w.manager.create({ prompt: 'From a bad one', presetId: 'claude', cwd: w.root, isolation: 'local', issue: { name: '#13', title: 'x', url: 'javascript:alert(1)' } });
  assert.equal('issue' in bad, false);
  await w.until(made.id, (task) => task.phase === 'ready');
  await w.manager.flush();
  // Read again by another run, and a record changed by hand is not trusted either.
  const file = path.join(w.base, 'profile', 'tasks.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; tasks: Array<Record<string, unknown>> };
  saved.tasks.push({ ...saved.tasks[0]!, id: 'by-hand', issue: { name: '#14', title: 'y', url: 'http://plain.example/14' } });
  writeFileSync(file, JSON.stringify(saved));
  const again = new TaskManager({
    file,
    promptsDir: path.join(w.base, 'profile', 'tasks'),
    worktreesDir: path.join(w.base, 'worktrees'),
    scratchDir: path.join(w.base, 'scratch'),
    presets: () => PRESETS,
    startSession: ({ tabId }) => ({ sessionId: 'session-again', tabId: tabId ?? 'tab-again' }),
    session: () => undefined,
    endSession: () => undefined,
    changed: () => undefined,
  });
  await again.load();
  assert.deepEqual(again.list().find((task) => task.id === made.id)!.issue, issue);
  assert.equal(again.list().find((task) => task.id === bad.id)!.issue, undefined);
  assert.equal(again.list().find((task) => task.id === 'by-hand')!.issue, undefined);
});

test('another repository gets a worktree of its own on the task’s branch, kept on disk, and goes with the task unless it has work', async () => {
  const w = world();
  const other = path.join(w.base, 'api');
  mkdirSync(other);
  sh(other, 'init', '--quiet', '-b', 'main');
  sh(other, 'config', 'user.email', 'test@example.invalid');
  sh(other, 'config', 'user.name', 'Test');
  writeFileSync(path.join(other, 'README.md'), '# API\n');
  sh(other, 'add', '-A');
  sh(other, 'commit', '--quiet', '-m', 'first');
  const made = await w.manager.create({ prompt: 'Change both', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const task = await w.until(made.id, (one) => one.phase === 'ready');
  // A folder inside the other repository counts for that repository.
  mkdirSync(path.join(other, 'src'));
  const extra = await w.manager.addExtra(task.id, path.join(other, 'src'));
  assert.equal(extra.root, other);
  assert.equal(extra.branch, task.branch);
  assert.equal(sh(extra.folder, 'branch', '--show-current'), task.branch);
  assert.equal(extra.baseCommit, sh(other, 'rev-parse', 'HEAD'));
  // Asked again, the same one; its own repository is refused; a task in the project's own folder has none.
  assert.deepEqual(await w.manager.addExtra(task.id, other), extra);
  await assert.rejects(w.manager.addExtra(task.id, w.root), /the task’s own repository/);
  const local = await w.manager.create({ prompt: 'Here', presetId: 'claude', cwd: w.root, isolation: 'local' });
  await w.until(local.id, (one) => one.phase === 'ready');
  await assert.rejects(w.manager.addExtra(local.id, other), /a worktree of its own/);
  // Read back from disk as it was kept.
  await w.manager.flush();
  const kept = (JSON.parse(readFileSync(path.join(w.base, 'profile', 'tasks.json'), 'utf8')) as { tasks: unknown[] }).tasks.map(taskFromRecord).find((one) => one?.id === task.id);
  assert.deepEqual(kept?.extras, [extra]);
  assert.equal(taskFromRecord({ ...JSON.parse(JSON.stringify(kept)), extras: [{ root: 'relative', folder: extra.folder, branch: 'b', baseCommit: 'abc' }] })?.extras, undefined);
  // Put away with work in the other worktree: it stays, and the user is told; without, it goes with its branch.
  writeFileSync(path.join(extra.folder, 'README.md'), '# API, changed\n');
  assert.deepEqual(await w.manager.archive(task.id, true), { ok: true });
  assert.equal(existsSync(extra.folder), true);
  assert.deepEqual(w.kept, [extra.folder]);
  const second = await w.manager.create({ prompt: 'Change both again', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(second.id, (one) => one.phase === 'ready');
  const clean = await w.manager.addExtra(ready.id, other);
  assert.deepEqual(await w.manager.archive(ready.id, true), { ok: true });
  assert.equal(existsSync(clean.folder), false);
  assert.equal(sh(other, 'branch', '--list', clean.branch), '');
});

test('asks for a task’s changes that come while one read is under way share it: at most one more read, made after it', async () => {
  const w = world();
  const made = await w.manager.create({ prompt: 'Many asks', presetId: 'claude', cwd: w.root, isolation: 'worktree' });
  const ready = await w.until(made.id, (task) => task.phase === 'ready');
  // A stand-in in front of the real program that writes down each read's first step (merge-base), then runs it.
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const shim = path.join(w.base, 'bin');
  const log = path.join(w.base, 'reads.log');
  mkdirSync(shim);
  writeFileSync(path.join(shim, 'git'), `#!/bin/sh\ncase " $* " in *" merge-base HEAD "*) echo read >> '${log}' ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const before = process.env['PATH'];
  process.env['PATH'] = `${shim}${path.delimiter}${before ?? ''}`;
  try {
    writeFileSync(path.join(ready.folder, 'README.md'), '# Project\n\nChanged.\n');
    const asks = [...Array.from({ length: 10 }, () => w.manager.changes(made.id, true)), ...Array.from({ length: 10 }, () => w.manager.changes(made.id))];
    const answers = await Promise.all(asks);
    const reads = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
    assert.equal(reads, 2);
    for (const answer of answers) assert.deepEqual(answer?.files.map((file) => `${file.status} ${file.path}`), ['M README.md']);
    // A fresh ask after they ended reads again: what changed since is seen.
    writeFileSync(path.join(ready.folder, 'new.txt'), 'new\n');
    assert.deepEqual((await w.manager.changes(made.id, true))?.files.map((file) => `${file.status} ${file.path}`), ['? new.txt', 'M README.md']);
    assert.equal(readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 3);
  } finally {
    process.env['PATH'] = before;
  }
});

test('tasks on one checkout and base share one read of its changes; reads of different checkouts run at most two at once', async () => {
  const w = world();
  // Three conversations in the same folder (no worktree each): one checkout, one base.
  const local = await Promise.all(['One', 'Two', 'Three'].map((prompt) => w.manager.create({ prompt, presetId: 'claude', cwd: w.root, isolation: 'local' })));
  const readyLocal = await Promise.all(local.map((made) => w.until(made.id, (task) => task.phase === 'ready')));
  // Four with worktrees of their own: four checkouts.
  const own = await Promise.all(['A', 'B', 'C', 'D'].map((prompt) => w.manager.create({ prompt, presetId: 'claude', cwd: w.root, isolation: 'worktree' })));
  const readyOwn = await Promise.all(own.map((made) => w.until(made.id, (task) => task.phase === 'ready')));
  // A stand-in in front of the real program: each read's first step (merge-base) writes when it begins and ends, and
  // takes a while, so that overlapping reads show.
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const shim = path.join(w.base, 'bin2');
  const log = path.join(w.base, 'overlap.log');
  mkdirSync(shim);
  writeFileSync(path.join(shim, 'git'), `#!/bin/sh\ncase " $* " in *" merge-base HEAD "*) echo "+ $PWD" >> '${log}'; sleep 0.3; '${real}' "$@"; s=$?; echo "- $PWD" >> '${log}'; exit $s ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const before = process.env['PATH'];
  process.env['PATH'] = `${shim}${path.delimiter}${before ?? ''}`;
  try {
    await Promise.all(readyLocal.map((task) => w.manager.changes(task.id, true)));
    const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
    assert.equal(lines().filter((line) => line.startsWith('+')).length, 1, 'one read for the three conversations of one checkout');
    writeFileSync(log, '');
    await Promise.all(readyOwn.map((task) => w.manager.changes(task.id, true)));
    let running = 0;
    let most = 0;
    for (const line of lines()) {
      running += line.startsWith('+') ? 1 : -1;
      most = Math.max(most, running);
    }
    assert.equal(lines().filter((line) => line.startsWith('+')).length, 4, 'one read per checkout');
    assert.ok(most <= 2, `at most two reads at once, saw ${most}`);
  } finally {
    process.env['PATH'] = before;
  }
});
