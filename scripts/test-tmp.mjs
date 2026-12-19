// Gives every test run its own temp folder and removes it when the run ends (passed, failed, or stopped with Ctrl-C).
//
// The tests make folders with mkdtemp under os.tmpdir() and never remove them; in the real $TMPDIR they pile up by the
// hundred thousand and slow down anything that lists it. So a run makes one folder, `<tmp>/mzXX`, points TMPDIR at it
// for itself and every child process (so os.tmpdir() is the run's folder), and removes it at the end. The name is short
// because macOS allows at most 103 bytes in a Unix socket path: terminal-replay's tmux socket takes 101 bytes under
// `mzXX` (`mz-XXXXXX` fails with "File name too long"), kept-driver's k.sock takes 93 (Mozel's own limit is 100).
//
// Before removing the folder, processes whose command line names it are stopped (SIGTERM, then SIGKILL after 3 s): a
// keeper left by a stopped kept-driver test checks its socket every minute and would recreate the folders without the
// `.owner` file. A run killed with SIGKILL leaves its folder; the next run removes every run folder whose owner pid
// (`.owner`) is not alive.
//
//   npm test                      node --test over tests/**/*.test.ts, in a run folder
//   npm test -- tests/a.test.ts   only the files named (an argument ending in .ts, .js, .mjs or .cjs); flags pass through

import { spawn, spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A run folder's name: `mz` and two random characters (lower case, because APFS is case-insensitive). */
export const RUN_NAME = /^mz[a-z0-9]{2}$/;
const NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** The file in a run folder that holds the owning process's pid. */
export const OWNER = '.owner';
/** Set inside a run; a nested run uses the outer run's folder. */
export const RUN_VAR = 'MOZEL_RUN_TMP';

/** Whether a process with this pid is alive (EPERM means alive and owned by another user). */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** The pids of running processes whose command line names `dir` (as given, or its real path), never this one. */
export function processesIn(dir) {
  if (process.platform === 'win32') return [];
  const names = new Set([dir]);
  try {
    names.add(realpathSync(dir));
  } catch {
    /* already gone: the path as given still matches */
  }
  const ps = spawnSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'args='], { encoding: 'utf8' });
  if (ps.status !== 0) return [];
  const pids = [];
  for (const line of ps.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const args = match[2];
    if (pid === process.pid) continue;
    if ([...names].some((name) => args.includes(`${name}/`) || args.includes(`${name} `) || args.endsWith(name))) pids.push(pid);
  }
  return pids;
}

/** Stops what the run left running in `dir` (SIGTERM, SIGKILL after 3 s); returns their pids. */
function stopProcessesIn(dir) {
  const pids = processesIn(dir);
  if (pids.length === 0) return pids;
  const signal = (pid, name) => {
    try {
      process.kill(pid, name);
    } catch {
      /* ended meanwhile */
    }
  };
  // Still running: listed by ps and not a zombie (a child of this process not yet reaped).
  const running = () => {
    const ps = spawnSync('ps', ['-o', 'pid=', '-o', 'stat=', '-p', pids.join(',')], { encoding: 'utf8' });
    return ps.stdout
      .split('\n')
      .map((line) => /^\s*(\d+)\s+(\S+)/.exec(line))
      .filter((match) => match !== null && !match[2].startsWith('Z'))
      .map((match) => Number(match[1]));
  };
  for (const pid of pids) signal(pid, 'SIGTERM');
  const until = Date.now() + 3_000;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < until && running().length > 0) Atomics.wait(nap, 0, 0, 100);
  for (const pid of running()) signal(pid, 'SIGKILL');
  console.error(`[test-tmp] stopped ${pids.length} process${pids.length === 1 ? '' : 'es'} the run left running in ${dir}: ${pids.join(', ')}`);
  return pids;
}

/** Stops what still runs in a run folder, then removes it. A failure is logged, never fatal. */
export function removeRunTmp(dir) {
  stopProcessesIn(dir);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    console.error(`[test-tmp] could not remove ${dir}: ${err?.message ?? err}`);
  }
}

/** Removes the run folders under `base` whose owner is gone (runs killed outright); returns their names. */
export function sweepRunTmps(base = os.tmpdir()) {
  const removed = [];
  let names;
  try {
    names = readdirSync(base);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!RUN_NAME.test(name)) continue;
    const dir = path.join(base, name);
    let pid;
    try {
      pid = Number(readFileSync(path.join(dir, OWNER), 'utf8').trim());
    } catch {
      continue; // not a run folder, or one being created right now
    }
    if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
    removeRunTmp(dir);
    removed.push(name);
  }
  return removed;
}

/**
 * Makes this run's folder under `base` and points `env`'s temp variables at it; null when `env` is already inside a run
 * (its folder is used, and removed by the run that made it).
 */
export function openRunTmp({ base = os.tmpdir(), env = process.env, pid = process.pid } = {}) {
  const outer = env[RUN_VAR];
  if (outer && existsSync(outer)) return null;
  sweepRunTmps(base);
  // Not mkdtemp: its `mz-XXXXXX` adds five bytes to every socket path. A taken name is drawn again.
  let dir = null;
  for (let attempt = 0; dir === null; attempt++) {
    const name = `mz${NAME_CHARS[randomInt(NAME_CHARS.length)]}${NAME_CHARS[randomInt(NAME_CHARS.length)]}`;
    try {
      mkdirSync(path.join(base, name), { mode: 0o700 });
      dir = path.join(base, name);
    } catch (err) {
      if (err?.code !== 'EEXIST' || attempt >= 500) throw err;
    }
  }
  writeFileSync(path.join(dir, OWNER), String(pid));
  env[RUN_VAR] = dir;
  // macOS writes TMPDIR with a trailing slash; os.tmpdir() drops it. Windows reads TEMP and TMP.
  env.TMPDIR = dir + path.sep;
  if (process.platform === 'win32') {
    env.TEMP = dir;
    env.TMP = dir;
  }
  return dir;
}

/**
 * Flags that stop a hang from blocking the run (flags given after them win). `--test-timeout` fails a test that waits
 * forever (per test, not per file). `--test-force-exit` ends a file whose tests have all finished but left a socket or
 * server open: without it node --test waits on that file silently, and the spec reporter, which reports files in order,
 * prints nothing more. Such a file once held CI's unit job until its 30 minute limit.
 */
const HANG_GUARDS = ['--test-timeout=120000', '--test-force-exit'];

/** `node scripts/test-tmp.mjs [flags] [files]`: node --test in a run folder, removed when node --test has ended. */
function main(args) {
  const isFile = (arg) => !arg.startsWith('-') && /\.[cm]?[jt]s$/.test(arg);
  const files = args.filter(isFile);
  const rest = args.filter((arg) => !isFile(arg));
  const dir = openRunTmp();
  const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...HANG_GUARDS, ...rest, ...(files.length > 0 ? files : ['tests/**/*.test.ts'])], { stdio: 'inherit' });
  // Ctrl-C reaches node --test from the terminal directly; a signal sent to this process alone is forwarded. Either way
  // this process waits for node --test to end, then removes the folder.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals)
    process.on(signal, () => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    });
  child.on('error', (err) => {
    console.error(`[test-tmp] could not start node --test: ${err.message}`);
    if (dir) removeRunTmp(dir);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (dir) removeRunTmp(dir);
    if (signal && process.platform !== 'win32') {
      for (const name of signals) process.removeAllListeners(name);
      process.exitCode = 128 + (os.constants.signals[signal] ?? 0);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

if (import.meta.main) main(process.argv.slice(2));
