// The branch panel of a host's conversation without a window (main/t3/branch.ts, main/orca/branch.ts), on repositories
// made for the test and with the real task store: T3 Code's and Orca's sides are stand-ins that run git as they do.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { HostLine, HostProject } from '../src/shared/agent-hosts.ts';
import { taskOfLine } from '../src/shared/host-kit/rows.ts';
import type { T3Link } from '../src/main/t3/link.ts';
import { OrcaBranch } from '../src/main/orca/branch.ts';
import { T3Branch } from '../src/main/t3/branch.ts';
import { T3Side } from '../src/main/t3/side.ts';
import { TaskManager } from '../src/main/tasks.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const KEY = `key = "AKIA${'ABCDEFGHIJKLMNOP'}"\n`;

interface Side {
  root: string;
  worktree: string;
  tasks: TaskManager;
  /** What was asked of the host, as it was asked. */
  asked: Array<Record<string, unknown>>;
  /** What the check for keys found before each commit and push. */
  found: number[];
}

const ends: Array<() => void> = [];
after(() => ends.forEach((end) => end()));

/** A project on `main` with a remote beside it, and a worktree on `branch` as a host makes one. */
function repository(branch = 'feature/one'): { base: string; root: string; worktree: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-branch-')));
  const [root, worktree, origin] = [path.join(base, 'project'), path.join(base, 'wt'), path.join(base, 'origin.git')];
  mkdirSync(root);
  sh(root, 'init', '--quiet', '-b', 'main');
  sh(root, 'config', 'user.email', 'test@example.invalid');
  sh(root, 'config', 'user.name', 'Test');
  for (const name of ['a.txt', 'b.txt', 'gone.txt']) write(root, name, `${name}\n`);
  sh(root, 'add', '-A');
  sh(root, 'commit', '--quiet', '-m', 'first');
  sh(base, 'init', '--quiet', '--bare', origin);
  sh(root, 'remote', 'add', 'origin', origin);
  sh(root, 'push', '--quiet', '-u', 'origin', 'main');
  sh(root, 'worktree', 'add', '--quiet', '--no-track', '-b', branch, worktree, 'main');
  return { base, root, worktree };
}

const store = (base: string, outside: (taskId: string) => ReturnType<T3Branch['task']>, handedOutside?: (taskId: string, at: number | null) => void): TaskManager =>
  new TaskManager({
    file: path.join(base, 'tasks.json'),
    promptsDir: path.join(base, 'prompts'),
    worktreesDir: path.join(base, 'worktrees'),
    scratchDir: path.join(base, 'scratch'),
    presets: () => [],
    startSession: () => ({ sessionId: '', tabId: null }),
    session: () => undefined,
    endSession: () => undefined,
    changed: () => undefined,
    outside,
    ...(handedOutside ? { handedOutside } : {}),
  });

/** What a host says of a conversation at rest. */
const AT_REST = { status: 'idle', activity: null, pending: null, lastError: null, lastSaid: '', workingSince: null, lastRunEnded: 1_000, lastVisited: null, settled: null, snoozedUntil: null, limitedUntil: null, planWaits: false, providerInstanceId: 'claudeAgent', model: null, updatedAt: 1 };
const T3_ID = 't3-11111111-1111-4111-8111-111111111111';
/** A T3 thread at work in the worktree, or in the project's own folder; `late` holds T3's first word of the checkout. */
function t3World(options: { branch?: string; local?: boolean; late?: Promise<void> } = {}): Side & { branch: T3Branch; line: HostLine; restarted: () => Promise<T3Branch>; streams: Set<(event: unknown) => void>; opened: string[]; reads: string[] } {
  const at = repository(options.branch);
  const asked: Side['asked'] = [];
  const found: number[] = [];
  const line = { ...AT_REST, id: T3_ID.slice(3), threadId: T3_ID, projectId: 'p1', title: 'One', branch: options.local ? 'main' : (options.branch ?? 'feature/one'), worktreePath: options.local ? null : at.worktree, createdAt: 1, pullLink: null } as unknown as HostLine;
  const streams = new Set<(event: unknown) => void>();
  const [opened, reads]: [string[], string[]] = [[], []];
  const link = {
    line: (id: string) => (id === T3_ID ? line : null),
    threads: () => [line],
    project: () => ({ id: 'p1', root: at.root, title: 'project' }),
    vcsStatus: (cwd: string, onEvent: (event: unknown) => void) => {
      const say = (): void => onEvent({ _tag: 'snapshot', local: { isRepo: true, refName: sh(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), hasPrimaryRemote: true, branchChanges: { baseRef: options.local ? null : 'origin/main' } }, remote: null });
      void (options.late ?? Promise.resolve()).then(say);
      opened.push(cwd);
      streams.add(onEvent);
      return { stop: () => void streams.delete(onEvent), ended: new Promise(() => undefined) };
    },
    // T3's commit: with files named, the index is emptied and they are added; with none named, everything is.
    stackedAction: (input: Record<string, unknown>) => {
      asked.push(input);
      const cwd = String(input['cwd']);
      const files = input['filePaths'] as string[] | undefined;
      if (input['action'] !== 'commit') return Promise.resolve({ action: input['action'] });
      try {
        if (files && files.length > 0) {
          sh(cwd, 'reset', '-q');
          sh(cwd, 'add', '-A', '--', ...files);
        } else sh(cwd, 'add', '-A');
        sh(cwd, 'commit', '-q', '-m', String(input['commitMessage']));
      } catch (error) {
        return Promise.reject(new Error(String((error as { stderr?: unknown }).stderr)));
      }
      return Promise.resolve({ action: 'commit', commit: { status: 'created', subject: String(input['commitMessage']) } });
    },
  } as unknown as T3Link;
  let side = new T3Side(path.join(at.base, 'side'));
  const made = (): T3Branch => new T3Branch({
    link,
    side,
    tasks: { changes: (id, fresh) => (reads.push(id), tasks.changes(id, fresh)), commit: (id, words, files, partial) => tasks.commit(id, words, files, partial) },
    send: () => undefined,
    changed: () => undefined,
    secretsAllowed: async (id, what, files) => {
      const seen = await tasks.secretsBefore(id, what, files);
      found.push(seen.length);
      return seen.length === 0;
    },
    confirmed: () => Promise.resolve(true),
    mergeWay: () => Promise.resolve(null),
    tell: () => Promise.resolve(),
    toast: () => undefined,
  });
  const branch = made();
  const tasks = store(at.base, (id) => branch.task(id), (id, when) => void branch.handed(id, when));
  ends.push(() => branch.shutdown());
  const restarted = async (): Promise<T3Branch> => {
    await side.settle();
    side = new T3Side(path.join(at.base, 'side'));
    const next = made();
    ends.push(() => next.shutdown());
    return next;
  };
  return { root: at.root, worktree: at.worktree, tasks, asked, found, branch, line, restarted, streams, opened, reads };
}

const ORCA_ID = 'orca-22222222-2222-4222-8222-222222222222';
/** An Orca chat in the worktree. */
function orcaWorld(): Side & { branch: OrcaBranch } {
  const at = repository();
  const asked: Side['asked'] = [];
  const found: number[] = [];
  const line = { ...AT_REST, id: ORCA_ID.slice(5), threadId: ORCA_ID, projectId: 'p1', title: 'One', branch: 'feature/one', worktreePath: at.worktree, createdAt: 1 } as unknown as HostLine;
  const branch: OrcaBranch = new OrcaBranch({
    link: {
      line: (id) => (id === ORCA_ID ? line : null),
      threads: () => [line],
      projectList: () => [{ id: 'p1', root: at.root, title: 'project' } as unknown as HostProject],
      // Orca stages the files named and commits what is staged.
      call: (method, params) => {
        const input = params as Record<string, unknown>;
        asked.push({ method, ...input });
        const cwd = String(input['worktree']).replace(/^path:/, '');
        try {
          if (method === 'git.bulkStage') sh(cwd, 'add', '--all', '--', ...(input['filePaths'] as string[]));
          if (method === 'git.commit') sh(cwd, 'commit', '-q', '-m', String(input['message']));
        } catch (error) {
          return Promise.reject(new Error(String((error as { stderr?: unknown }).stderr)));
        }
        return Promise.resolve({ success: true });
      },
    },
    tasks: { changes: (id, fresh) => tasks.changes(id, fresh), commit: (id, words, files, partial) => tasks.commit(id, words, files, partial) },
    secretsAllowed: async (id, what, files) => {
      const seen = await tasks.secretsBefore(id, what, files);
      found.push(seen.length);
      return seen.length === 0;
    },
    changed: () => undefined,
  });
  const tasks = store(at.base, (id) => branch.task(id));
  return { root: at.root, worktree: at.worktree, tasks, asked, found, branch };
}

const waitUntil = async (so: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !so(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(so(), true);
};
const committed = (cwd: string): string[] => sh(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);

test('with every file left out of a commit nothing is committed: T3 Code and Orca take no list for everything', async () => {
  for (const world of [t3World(), orcaWorld()]) {
    const id = world.branch instanceof T3Branch ? T3_ID : ORCA_ID;
    write(world.worktree, 'a.txt', 'changed\n');
    await world.branch.changes(id, true);
    const answer = await world.branch.commit(id, 'None of it', []);
    assert.equal(answer.ok, false, answer.message);
    assert.equal(sh(world.worktree, 'log', '-1', '--format=%s'), 'first');
    assert.deepEqual(world.asked, []);
  }
});

test('a commit after one that removed a file: with a file left out, and of everything', async () => {
  for (const world of [t3World(), orcaWorld()]) {
    const id = world.branch instanceof T3Branch ? T3_ID : ORCA_ID;
    sh(world.worktree, 'rm', '-q', 'gone.txt');
    sh(world.worktree, 'commit', '-q', '-m', 'without it');
    write(world.worktree, 'a.txt', 'changed\n');
    write(world.worktree, 'b.txt', 'changed\n');
    const listed = (await world.branch.changes(id, true))!.files.map((file) => file.path);
    assert.deepEqual(listed, ['a.txt', 'b.txt', 'gone.txt']);
    const some = await world.branch.commit(id, 'One of them', ['a.txt', 'gone.txt']);
    assert.equal(some.ok, true, some.message);
    assert.deepEqual(committed(world.worktree), ['a.txt']);
    const rest = await world.branch.commit(id, 'The rest');
    assert.equal(rest.ok, true, rest.message);
    assert.deepEqual(committed(world.worktree), ['b.txt']);
  }
});

test('what the agent had staged stays out of a commit it was left out of', async () => {
  for (const world of [t3World(), orcaWorld()]) {
    const id = world.branch instanceof T3Branch ? T3_ID : ORCA_ID;
    write(world.worktree, 'a.txt', 'changed\n');
    write(world.worktree, 'b.txt', 'staged by the agent\n');
    sh(world.worktree, 'add', 'b.txt');
    await world.branch.changes(id, true);
    const answer = await world.branch.commit(id, 'Only a', ['a.txt']);
    assert.equal(answer.ok, true, answer.message);
    assert.deepEqual(committed(world.worktree), ['a.txt']);
  }
});

test('a conversation in the project’s own folder has its commit and its push looked through for keys too', async () => {
  const world = t3World({ local: true });
  write(world.root, 'a.txt', KEY);
  await world.branch.changes(T3_ID, true);
  assert.equal((await world.branch.commit(T3_ID, 'With a key')).ok, false);
  assert.equal(sh(world.root, 'log', '-1', '--format=%s'), 'first');
  sh(world.root, 'commit', '-q', '-am', 'by hand');
  assert.equal((await world.branch.push(T3_ID)).ok, false);
  assert.deepEqual(world.found, [1, 1]);
  assert.deepEqual(world.asked, []);
});

test('a file that is not UTF-8 keeps its bytes: a change taken back, a commit of some changes', async () => {
  const world = t3World();
  // テスト in Shift_JIS, in a comment the agent took out near the top and in one it wrote near the end.
  const said = Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
  const file = path.join(world.worktree, 'legacy.c');
  const lines = (at: Record<number, Buffer | string>): Buffer => Buffer.concat(Array.from({ length: 40 }, (_, i) => Buffer.concat([Buffer.from(at[i] ?? `line ${i}`), Buffer.from('\n')])));
  const before = lines({ 5: said });
  writeFileSync(file, before);
  sh(world.worktree, 'add', '-A');
  sh(world.worktree, 'commit', '-q', '-m', 'legacy');
  sh(world.root, 'merge', '-q', 'feature/one');
  writeFileSync(file, lines({ 5: 'no comment', 35: said }));
  await world.branch.changes(T3_ID, true);
  const heads = (await world.tasks.diff(T3_ID, 'legacy.c', false)).split('\n').filter((line) => line.startsWith('@@'));
  assert.equal(heads.length, 2);
  const part = await world.branch.commit(T3_ID, 'The end', [], [{ path: 'legacy.c', leave: [heads[0]!] }]);
  assert.equal(part.ok, true, part.message);
  assert.deepEqual(execFileSync('git', ['show', 'HEAD:legacy.c'], { cwd: world.worktree }), lines({ 5: said, 35: said }));
  const back = await world.tasks.takeBackHunk(T3_ID, 'legacy.c', heads[0]!);
  assert.equal(back.ok, true, back.message);
  assert.deepEqual(readFileSync(file), lines({ 5: said, 35: said }));
  // A head that is not in the file (any more) takes nothing back.
  assert.equal((await world.tasks.takeBackHunk(T3_ID, 'legacy.c', '@@ -1,2 +1,2 @@')).ok, false);
});

test('a merge the agent left in conflict is not committed with its marks, nor in part; put together, it is a merge', async () => {
  for (const world of [t3World(), orcaWorld()]) {
    const id = world.branch instanceof T3Branch ? T3_ID : ORCA_ID;
    write(world.worktree, 'a.txt', 'the task\n');
    sh(world.worktree, 'commit', '-q', '-am', 'the task');
    write(world.root, 'a.txt', 'the project\n');
    write(world.root, 'b.txt', 'the project\n');
    sh(world.root, 'commit', '-q', '-am', 'the project');
    assert.throws(() => sh(world.worktree, 'merge', 'main'));
    await world.branch.changes(id, true);
    const marked = await world.branch.commit(id, 'All of it');
    assert.deepEqual([marked.ok, marked.message], [false, 'Not put together yet: a.txt still has conflict marks']);
    // Put together in the file, as an agent does, without `git add`: some of it cannot be committed, all of it can.
    write(world.worktree, 'a.txt', 'both\n');
    write(world.worktree, 'c.txt', 'left out\n');
    const some = await world.tasks.commit(id, 'Some of it', ['a.txt']);
    assert.deepEqual([some.ok, some.message], [false, 'A merge is under way here: commit all of it, or finish it first']);
    if (world.branch instanceof T3Branch) assert.equal((await world.branch.commit(id, 'Some of it', ['a.txt'])).ok, false);
    const all = await world.branch.commit(id, 'Bring main in');
    assert.equal(all.ok, true, all.message);
    assert.equal(sh(world.worktree, 'log', '-1', '--format=%P').split(' ').length, 2);
    assert.equal(sh(world.worktree, 'show', 'HEAD:a.txt'), 'both');
  }
});

test('a thread’s work put into the project’s folder is known to be there, also after a restart, until it is out again', async () => {
  const world = t3World();
  await world.branch.changes(T3_ID, true);
  // What the sidebar's rows and the review are drawn from (the host's facts, and what this panel knows).
  const drawn = (branch: T3Branch): number | undefined => branch.decorate(taskOfLine(world.line, null, null)).handed;
  assert.equal(drawn(world.branch), undefined);
  world.tasks.setHanded(T3_ID, 5_000);
  await waitUntil(() => drawn(world.branch) === 5_000);
  assert.equal(world.tasks.get(T3_ID)?.handed, 5_000);
  // Marking a file viewed keeps it.
  await world.branch.intercept('task:viewed', { taskId: T3_ID, path: 'a.txt', hash: 'gone' })!.value;
  const after = await world.restarted();
  await after.changes(T3_ID, true);
  assert.deepEqual([drawn(after), after.task(T3_ID)?.viewed], [5_000, { 'a.txt': 'gone' }]);
  await after.handed(T3_ID, null);
  assert.deepEqual([drawn(after), after.task(T3_ID)?.handed], [undefined, undefined]);
});

test('a host’s branch is merged into the project whatever its plain name is', async () => {
  for (const name of ['fix-login', 'feature/Login_Page', 'user/name/topic-2.0']) {
    const world = t3World({ branch: name });
    write(world.worktree, 'a.txt', 'the task\n');
    sh(world.worktree, 'commit', '-q', '-am', 'the task');
    await world.branch.changes(T3_ID, true);
    assert.deepEqual(await world.tasks.merge(T3_ID), { ok: true, message: 'Merged into main' }, name);
    assert.equal(readFileSync(path.join(world.root, 'a.txt'), 'utf8'), 'the task\n');
  }
});

test('asked twice at once, both are told what changed: the second waits for the base the first is learning', async () => {
  let speak: () => void = () => undefined;
  const world = t3World({ late: new Promise((resolve) => (speak = resolve)) });
  write(world.worktree, 'a.txt', 'changed\n');
  // The review opens: its pull request's state and its changes are asked for in one breath, and T3 takes its time.
  const answers = Promise.all([world.branch.pull(T3_ID, false), world.branch.changes(T3_ID, true)]);
  setTimeout(speak, 200);
  const [, changes] = await answers;
  assert.deepEqual(changes?.files.map((file) => file.path), ['a.txt']);
  assert.equal(world.opened.length, 1);
});

test('a row’s glance reads the checkout only after something was said of it, and leaves no stream of T3’s open', async () => {
  const world = t3World();
  const glance = async (): Promise<number> => (await world.branch.changes(T3_ID, false, true))!.files.length;
  assert.equal(await glance(), 0);
  // The base T3 names was learnt from its stream, which ended with that.
  assert.deepEqual([world.opened.length, world.streams.size, world.branch.task(T3_ID)?.base], [1, 0, 'main']);
  for (let i = 0; i < 3; i += 1) await glance();
  assert.deepEqual([world.reads.length, world.opened.length], [1, 1]);
  // Its agent at work: read each time. At rest again: once more, and then no more.
  Object.assign(world.line, { status: 'running', activity: 'running' });
  write(world.worktree, 'a.txt', 'changed\n');
  assert.equal(await glance(), 1);
  write(world.worktree, 'new.txt', 'new\n');
  assert.equal(await glance(), 2);
  Object.assign(world.line, { status: 'idle', activity: null, lastRunEnded: 2_000 });
  for (let i = 0; i < 3; i += 1) assert.equal(await glance(), 2);
  assert.deepEqual([world.reads.length, world.opened.length], [4, 1]);
  // The review looks at it: read as it is, T3 followed; and what T3 says then counts for the row at once.
  write(world.worktree, 'more.txt', 'more\n');
  assert.equal((await world.branch.changes(T3_ID, true))!.files.length, 3);
  assert.equal(await glance(), 3);
  assert.deepEqual([world.opened.length, world.streams.size], [2, 1]);
  sh(world.worktree, 'checkout', '-q', 'a.txt');
  for (const say of world.streams) say({ _tag: 'localUpdated', local: { isRepo: true, refName: 'feature/one', branchChanges: { baseRef: 'origin/main' }, workingTree: { files: [] } } });
  assert.equal(await glance(), 2);
});

test('a branch begun from the remote’s newer base has only its own changes, though the local base stands behind', async () => {
  for (const world of [t3World(), orcaWorld()]) {
    const id = world.branch instanceof T3Branch ? T3_ID : ORCA_ID;
    // Somebody else's commit reached origin/main; the project's own main was not pulled since.
    const theirs = path.join(path.dirname(world.root), 'theirs');
    sh(path.dirname(world.root), 'clone', '-q', '-b', 'main', path.join(path.dirname(world.root), 'origin.git'), theirs);
    write(theirs, 'b.txt', 'by somebody else\n');
    sh(theirs, '-c', 'user.name=Ann', '-c', 'user.email=ann@example.invalid', 'commit', '-q', '-am', 'Theirs');
    sh(theirs, 'push', '-q', 'origin', 'HEAD:main');
    sh(world.root, 'fetch', '-q', 'origin');
    sh(world.worktree, 'reset', '-q', '--hard', 'origin/main');
    write(world.worktree, 'a.txt', 'the task\n');
    sh(world.worktree, 'commit', '-q', '-am', 'Mine');
    const changes = await world.branch.changes(id, true);
    assert.deepEqual(changes?.files.map((file) => file.path), ['a.txt']);
    assert.equal(changes?.ahead, 1);
    // What the local base gains afterwards is still what the branch lacks.
    sh(world.root, 'pull', '-q', 'origin', 'main');
    write(world.root, 'gone.txt', 'the project\n');
    sh(world.root, 'commit', '-q', '-am', 'Ours');
    assert.deepEqual([(await world.branch.changes(id, true))?.behind, world.tasks.get(id)?.base], [1, 'main']);
  }
});
