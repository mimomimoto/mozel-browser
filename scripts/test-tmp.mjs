// A temp folder of its own for every test run, removed when the run ends (passed, failed, or stopped with Ctrl-C).
//
// The suites make their folders with mkdtemp under os.tmpdir() and do not remove them; left in the real $TMPDIR they
// pile up by the hundred thousand and slow down anything that lists it (a shell prompt that reads the siblings of each
// folder in its path). Rather than tidy every test, a run makes one folder, `<tmp>/mzXX`, points TMPDIR at it for itself
// and every process it starts (node --test's files, Playwright's workers, the Electron apps, shells and programs they
// launch, all inherit it, so os.tmpdir() is the run's folder), and removes that one folder at the end. The name is as
// short as it can be: Unix sockets made under it must stay within the 104 bytes macOS allows for a path (103 and the
// closing zero). terminal-replay's tmux socket takes 101 bytes under `mzXX` (a longer name such as `mz-XXXXXX` fails
// with "File name too long"); kept-driver's k.sock takes 93 (Mozel's own limit is 100).
//
// Before the folder goes, processes the run left running that name it on their command line are stopped (SIGTERM, then
// SIGKILL after 3 s): a keeper a stopped kept-driver test left behind looks at its socket every minute and would make
// the folders back up to it, without the `.owner`. A run killed outright (SIGKILL, or SIGTERM to Playwright's runner,
// which Node does not let it handle) leaves its folder; the next run tidies every run folder whose owner (`.owner`, a
// pid) is not alive.
//
//   npm test                      node --test over tests/**/*.test.ts, in a run folder
//   npm test -- tests/a.test.ts   only the files named (an argument ending in .ts, .js, .mjs or .cjs); flags pass through
//   playwright.config.ts          globalSetup is this module's default export (npx playwright test, npm run e2e)

import { spawn, spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What a run folder is called: `mz` and two random characters (lower case: APFS does not tell cases apart). */
export const RUN_NAME = /^mz[a-z0-9]{2}$/;
const NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** The file in a run folder that names the process that owns it. */
export const OWNER = '.owner';
/** The variable that tells a process it is inside a run (a run started inside one uses the outer folder). */
export const RUN_VAR = 'MOZEL_RUN_TMP';

/** Is a process with this pid alive (EPERM: alive, someone else's)? */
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
    /* gone already: its name as given still finds what was started in it */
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
export function stopProcessesIn(dir) {
  const pids = processesIn(dir);
  if (pids.length === 0) return pids;
  const signal = (pid, name) => {
    try {
      process.kill(pid, name);
    } catch {
      /* ended meanwhile */
    }
  };
  // Still running: listed by ps and not a zombie (one of this process's own children has not been reaped while it waits).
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

/** Removes a run folder, after what still runs in it; a failure is said, never fatal (a run's result does not hang on its temp files). */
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
      continue; // not a run folder of this module's, or one that is being made right now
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
  // Not mkdtemp: its `mz-XXXXXX` costs five bytes more in every socket path. A name that is taken is drawn again.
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

/** Playwright's globalSetup: the run's folder for the runner and its workers; the function returned is the teardown. */
export default function globalSetup() {
  const outer = os.tmpdir();
  const dir = openRunTmp();
  if (!dir) return undefined;
  // The workers compile the specs into a cache under os.tmpdir() (playwright/lib/common): keep it where it was, so that
  // it lasts from run to run.
  if (!process.env.PLAYWRIGHT_TRANSFORM_CACHE_DIR && !process.env.PWTEST_CACHE_DIR) {
    const uid = process.geteuid?.();
    process.env.PLAYWRIGHT_TRANSFORM_CACHE_DIR = path.join(outer, uid === undefined ? 'playwright-transform-cache' : `playwright-transform-cache-${uid}`);
  }
  return () => removeRunTmp(dir);
}

/**
 * What keeps a hang from eating the run (flags given after them win). A test that waits for ever fails after
 * `--test-timeout` (each test, not each file; the slowest took 14 s in a run of 2026-12-04), named in the report. A file whose
 * tests have all ended but which leaves a socket or a server open (a test that failed before its clean-up) ends anyway
 * with `--test-force-exit`: node --test otherwise waits for that file without a word, and the spec reporter, which reports
 * the files in order, says nothing more at all. Such a file held CI's unit job until its 30 minutes ran out (2026-12-04).
 */
export const HANG_GUARDS = ['--test-timeout=120000', '--test-force-exit'];

/** `node scripts/test-tmp.mjs [flags] [files]`: node --test in a run folder, removed when node --test has ended. */
function main(args) {
  const isFile = (arg) => !arg.startsWith('-') && /\.[cm]?[jt]s$/.test(arg);
  const files = args.filter(isFile);
  const rest = args.filter((arg) => !isFile(arg));
  const dir = openRunTmp();
  const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...HANG_GUARDS, ...rest, ...(files.length > 0 ? files : ['tests/**/*.test.ts'])], { stdio: 'inherit' });
  // Ctrl-C reaches node --test from the terminal as well; a signal sent to this process alone is passed on. Either way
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
