// One writer per conversation (main/agent/writer-lock.ts): the lock file read back, the system's account of a process
// read, the rule that a process is still the program a lock names, and the locks themselves, against stand-in
// processes and against real ones started here (a program of the same file, and one that only has its id).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { elapsedMs, isLockedProgram, lockFromRecord, parseProcessLine, runsProgram, START_SLACK_MS, WriterLocks, type ProcessFacts, type WriterLock } from '../src/main/agent/writer-lock.ts';

const started: ChildProcess[] = [];
after(() => {
  for (const child of started) {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

const LOCK: WriterLock = { version: 1, threadId: 'thread-1', pid: 4242, pgid: 4242, program: '/opt/homebrew/bin/node', args: ['/work/tests/fixtures/fake-claude.mjs'], startedAt: 1_000_000, owner: 77 };

test('a lock file is read back as written, and anything else is none', () => {
  assert.deepEqual(lockFromRecord(JSON.parse(JSON.stringify(LOCK))), LOCK);
  // Without a group (written before it was kept): its process leads its own.
  assert.equal(lockFromRecord({ ...LOCK, pgid: undefined })?.pgid, 4242);
  for (const bad of [null, [], 'x', { ...LOCK, pid: 1 }, { ...LOCK, pid: '4242' }, { ...LOCK, threadId: '../x' }, { ...LOCK, program: '' }, { ...LOCK, startedAt: -1 }]) assert.equal(lockFromRecord(bad), null, JSON.stringify(bad));
  assert.deepEqual(lockFromRecord({ ...LOCK, args: ['a', 2, 'b', 'c', 'd', 'e'] })?.args, ['a', 'b', 'c', 'd']);
});

test('what ps says of a process is read to the second', () => {
  assert.equal(elapsedMs('00:07'), 7_000);
  assert.equal(elapsedMs('12:34'), 754_000);
  assert.equal(elapsedMs('01:02:03'), 3_723_000);
  assert.equal(elapsedMs('2-01:02:03'), 176_523_000);
  assert.equal(elapsedMs('soon'), null);
  assert.deepEqual(parseProcessLine(' 4242  4242 S+     00:09 /opt/homebrew/bin/node /work/tests/fixtures/fake-claude.mjs --print --verbose', 100_000), {
    pid: 4242,
    pgid: 4242,
    zombie: false,
    startedAt: 91_000,
    args: '/opt/homebrew/bin/node /work/tests/fixtures/fake-claude.mjs --print --verbose',
  });
  assert.equal(parseProcessLine('4243 4242 Z 00:01 (node)', 5_000)?.zombie, true);
  assert.equal(parseProcessLine('PID PGID STAT ELAPSED ARGS', 5_000), null);
});

test('a process is the program a lock names only by its group, its command line and its start', () => {
  const facts: ProcessFacts = { pid: 4242, pgid: 4242, zombie: false, startedAt: LOCK.startedAt - 800, args: '/opt/homebrew/bin/node /work/tests/fixtures/fake-claude.mjs --print' };
  assert.equal(isLockedProgram(facts, LOCK), true);
  // A program that named itself anew (its first word is a file of the program's name).
  assert.equal(runsProgram('claude --print', { program: '/Users/me/.local/bin/claude', args: [] }), true);
  // A runtime's script, the program given as the script.
  assert.equal(runsProgram('node /Users/me/.npm/bin/codex app-server', { program: '/Users/me/.npm/bin/codex', args: [] }), true);
  // Not that program: another file, the same runtime with another script, a process that has the id since.
  assert.equal(isLockedProgram({ ...facts, args: 'sleep 120' }, LOCK), false);
  assert.equal(isLockedProgram({ ...facts, args: '/opt/homebrew/bin/node /work/other.mjs' }, LOCK), false);
  assert.equal(isLockedProgram({ ...facts, startedAt: LOCK.startedAt + START_SLACK_MS + 1_000 }, LOCK), false);
  assert.equal(isLockedProgram({ ...facts, pgid: 1 }, LOCK), false);
  assert.equal(isLockedProgram({ ...facts, zombie: true }, LOCK), false);
  assert.equal(isLockedProgram({ ...facts, pid: 4243 }, LOCK), false);
});

/** Locks over a folder of their own, with processes the test makes up. */
function rig(processes: Map<number, ProcessFacts>) {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-locks-')));
  const signals: Array<[number, string | number]> = [];
  let clock = 1_000_000;
  const locks = new WriterLocks(dir, {
    facts: (pid) => Promise.resolve(processes.get(pid) ?? null),
    signal: (pgid, signal) => {
      signals.push([pgid, signal]);
      const here = [...processes.values()].some((one) => one.pgid === pgid);
      // A stand-in that ends when it is asked.
      if (signal === 'SIGTERM') for (const [pid, one] of processes) if (one.pgid === pgid) processes.delete(pid);
      return here;
    },
    alive: (pid) => processes.has(pid),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
  });
  return { dir, locks, signals, at: () => clock };
}

test('a program its lock names that still runs is stopped, group and all, and the lock goes', async () => {
  const processes = new Map<number, ProcessFacts>([[4242, { pid: 4242, pgid: 4242, zombie: false, startedAt: 1_000_000, args: '/opt/homebrew/bin/node /work/tests/fixtures/fake-claude.mjs' }]]);
  const r = rig(processes);
  r.locks.take('thread-1', { pid: 4242, program: LOCK.program, args: LOCK.args });
  const written = JSON.parse(readFileSync(path.join(r.dir, 'thread-1.json'), 'utf8')) as WriterLock;
  assert.deepEqual(written, { ...LOCK, owner: process.pid });
  // The program that runs for it now is kept.
  assert.deepEqual(await r.locks.clear('thread-1', 4242), { found: false });
  assert.equal(processes.size, 1);
  // Another is to be started: the one that runs goes first.
  const cleared = await r.locks.clear('thread-1', null);
  assert.deepEqual(cleared, { found: true, stopped: true, ownRun: true, lock: { ...LOCK, owner: process.pid } });
  assert.deepEqual(r.signals, [
    [4242, 'SIGTERM'],
    [4242, 0],
  ]);
  assert.equal(existsSync(path.join(r.dir, 'thread-1.json')), false);
  assert.deepEqual(await r.locks.clear('thread-1', null), { found: false });
});

test('a process that only has the id of the lock’s program is left alone; the lock goes', async () => {
  const processes = new Map<number, ProcessFacts>([[4242, { pid: 4242, pgid: 4242, zombie: false, startedAt: 1_000_000, args: 'sleep 120' }]]);
  const r = rig(processes);
  writeFileSync(path.join(r.dir, 'thread-1.json'), JSON.stringify({ ...LOCK, owner: 1 }));
  assert.deepEqual(await r.locks.clear('thread-1', null), { found: true, stopped: false, ownRun: false, lock: { ...LOCK, owner: 1 } });
  assert.deepEqual(r.signals, []);
  assert.equal(processes.size, 1);
  assert.equal(existsSync(path.join(r.dir, 'thread-1.json')), false);
});

test('a program that does not end when asked is made to', async () => {
  const processes = new Map<number, ProcessFacts>();
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-locks-')));
  const signals: Array<string | number> = [];
  let clock = 1_000_000;
  let alive = true;
  processes.set(4242, { pid: 4242, pgid: 4242, zombie: false, startedAt: clock, args: '/opt/homebrew/bin/node /work/tests/fixtures/fake-claude.mjs' });
  const locks = new WriterLocks(dir, {
    facts: (pid) => Promise.resolve(processes.get(pid) ?? null),
    signal: (_pgid, signal) => {
      signals.push(signal);
      if (signal === 'SIGKILL') alive = false;
      return alive;
    },
    alive: () => alive,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
  });
  locks.take('thread-1', { pid: 4242, program: LOCK.program, args: LOCK.args });
  const cleared = await locks.clear('thread-1', null);
  assert.equal(cleared.found && cleared.stopped, true);
  assert.equal(signals[0], 'SIGTERM');
  assert.ok(signals.includes('SIGKILL'));
  // Asked, then looked at every 50 ms for two seconds (41 times), then made to, and looked at once more.
  assert.equal(signals.filter((signal) => signal === 0).length, 42);
});

test('the lock of a program that ended goes once its process has; a newer program’s lock stays', async () => {
  const processes = new Map<number, ProcessFacts>([[4242, { pid: 4242, pgid: 4242, zombie: false, startedAt: 1_000_000, args: 'x' }]]);
  const r = rig(processes);
  r.locks.take('thread-1', { pid: 4242, program: LOCK.program, args: LOCK.args });
  // Still on its way out: the lock waits for it, then goes when it has.
  const waiting = r.locks.release('thread-1', 4242);
  processes.delete(4242);
  await waiting;
  assert.equal(r.locks.read('thread-1'), null);
  // One that ended while a newer one was already written down leaves the newer one.
  r.locks.take('thread-1', { pid: 5000, program: LOCK.program, args: LOCK.args });
  await r.locks.release('thread-1', 4242);
  assert.equal(r.locks.read('thread-1')?.pid, 5000);
  // One that does not go keeps its lock, for the next start to look at.
  processes.set(5000, { pid: 5000, pgid: 5000, zombie: false, startedAt: 1_000_000, args: 'x' });
  await r.locks.release('thread-1', 5000);
  assert.equal(r.locks.read('thread-1')?.pid, 5000);
});

test('against real processes: the program of the lock is stopped with what it started, another program with its id is not', { skip: process.platform === 'win32' }, async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-locks-')));
  const locks = new WriterLocks(dir);
  const script = path.join(dir, 'stand-in.mjs');
  // A stand-in for an agent's program that has started a command of its own (in its group), and ignores nothing.
  writeFileSync(script, "import { spawn } from 'node:child_process';\nspawn('sleep', ['60'], { stdio: 'ignore' });\nsetInterval(() => undefined, 1000);\n");
  const program = spawn(process.execPath, [script], { detached: true, stdio: 'ignore' });
  started.push(program);
  await new Promise((resolve) => setTimeout(resolve, 300));
  locks.take('thread-1', { pid: program.pid!, program: process.execPath, args: [script] });
  const ended = new Promise<NodeJS.Signals | null>((resolve) => program.once('exit', (_code, signal) => resolve(signal)));
  const cleared = await locks.clear('thread-1', null);
  assert.equal(cleared.found && cleared.stopped, true);
  assert.equal(await ended, 'SIGTERM');
  // Nothing of its group is left (the command it started went with it).
  assert.throws(() => process.kill(-program.pid!, 0));

  // A lock that names a process which is another program now.
  const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  started.push(other);
  await new Promise((resolve) => setTimeout(resolve, 200));
  writeFileSync(path.join(dir, 'thread-2.json'), JSON.stringify({ ...LOCK, threadId: 'thread-2', pid: other.pid, pgid: other.pid, program: process.execPath, args: [script], startedAt: Date.now() }));
  const left = await locks.clear('thread-2', null);
  assert.equal(left.found && left.stopped, false);
  assert.doesNotThrow(() => process.kill(other.pid!, 0));
  assert.equal(locks.read('thread-2'), null);
});
