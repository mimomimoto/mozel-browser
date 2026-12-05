// The run folder of the test runs (scripts/test-tmp.mjs): npm test and Playwright give a run a temp folder of its own and
// remove it when the run ends, passed, failed or stopped with Ctrl-C; a run killed outright is tidied by the next one.
// Each case works in a base folder of its own, standing in for $TMPDIR.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { OWNER, RUN_NAME, RUN_VAR, openRunTmp, processesIn, removeRunTmp, sweepRunTmps } from '../scripts/test-tmp.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'test-tmp.mjs');
/**
 * A stand-in for a keeper a stopped test left behind: a process of its own group that names a folder in the run's on its
 * command line and makes it again every 50 ms (the keeper looks at its socket every minute and makes its folders back).
 */
const STRAY = "const fs = require('node:fs'); setInterval(() => { try { fs.mkdirSync(process.argv[1], { recursive: true }); } catch {} }, 50);";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function base(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-test-tmp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A pid that has just ended. */
function deadPid(): number {
  const pid = spawnSync(process.execPath, ['-e', '']).pid;
  assert.ok(pid > 0);
  return pid;
}

function runFolder(dir: string, name: string, owner: number | null): string {
  const folder = path.join(dir, name);
  mkdirSync(folder);
  if (owner !== null) writeFileSync(path.join(folder, OWNER), String(owner));
  writeFileSync(path.join(folder, 'left'), 'x');
  return folder;
}

test('the sweep removes the run folders whose owner has gone, and nothing else', (t) => {
  const dir = base(t);
  const dead = deadPid();
  runFolder(dir, 'mzd1', dead);
  runFolder(dir, 'mza1', process.pid);
  runFolder(dir, 'mzn1', null);
  runFolder(dir, 'mz-hover-dead02', dead);
  runFolder(dir, 'mzd1x', dead);
  runFolder(dir, 'mozel-e2e-dead03', dead);
  assert.deepEqual(sweepRunTmps(dir), ['mzd1']);
  assert.deepEqual(readdirSync(dir).sort(), ['mozel-e2e-dead03', 'mz-hover-dead02', 'mza1', 'mzd1x', 'mzn1']);
});

test('a run folder is made under the base, owned, and named in the environment; a run inside a run uses the outer one', (t) => {
  const dir = base(t);
  const env: Record<string, string | undefined> = {};
  const run = openRunTmp({ base: dir, env, pid: 4242 });
  assert.ok(run);
  assert.equal(path.dirname(run), dir);
  assert.match(path.basename(run), RUN_NAME);
  assert.equal(readFileSync(path.join(run, OWNER), 'utf8'), '4242');
  assert.equal(env[RUN_VAR], run);
  assert.equal(env['TMPDIR'], run + path.sep);
  assert.equal(openRunTmp({ base: dir, env }), null);
  // A variable left from a run that has ended names no folder: a new run makes its own.
  rmSync(run, { recursive: true });
  const next = openRunTmp({ base: dir, env, pid: 4243 });
  assert.ok(next && next !== run);
});

test('a process left running that names the run folder is stopped before the folder goes, and cannot bring it back', { skip: process.platform === 'win32' }, async (t) => {
  const dir = base(t);
  const run = openRunTmp({ base: dir, env: {} });
  assert.ok(run);
  const stray = spawn(process.execPath, ['-e', STRAY, path.join(run, 'kept', 'keeper')], { detached: true, stdio: 'ignore' });
  stray.unref();
  t.after(() => alive(stray.pid!) && process.kill(stray.pid!, 'SIGKILL'));
  while (!existsSync(path.join(run, 'kept', 'keeper'))) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(processesIn(run), [stray.pid]);
  removeRunTmp(run);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(alive(stray.pid!), false);
  assert.equal(existsSync(run), false);
  assert.deepEqual(readdirSync(dir), []);
});

/** Runs scripts/test-tmp.mjs with `dir` as $TMPDIR over one test file whose body is `body`. */
function fixture(dir: string, name: string, body: string): { file: string; out: string } {
  const fixtures = path.join(dir, 'fixtures');
  mkdirSync(fixtures, { recursive: true });
  const out = path.join(fixtures, `${name}.out`);
  const file = path.join(fixtures, `${name}.test.mjs`);
  writeFileSync(
    file,
    [
      "import { test } from 'node:test';",
      "import { spawn } from 'node:child_process';",
      "import { mkdtempSync, writeFileSync } from 'node:fs';",
      "import os from 'node:os';",
      "import path from 'node:path';",
      `test('${name}', async () => {`,
      "  mkdtempSync(path.join(os.tmpdir(), 'mozel-probe-'));",
      `  writeFileSync(${JSON.stringify(out)}, os.tmpdir());`,
      `  ${body}`,
      '});',
      '',
    ].join('\n'),
  );
  return { file, out };
}

function childEnv(dir: string): NodeJS.ProcessEnv {
  // (Windows reads TEMP and TMP, not TMPDIR.)
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir + path.sep, TEMP: dir, TMP: dir };
  delete env[RUN_VAR];
  delete env['NODE_TEST_CONTEXT'];
  return env;
}

test('npm test’s runner: the files see the run folder as their temp folder, and it is gone after a pass and after a failure', (t) => {
  const dir = base(t);
  for (const [name, body, code] of [
    ['passes', '', 0],
    ['fails', "throw new Error('on purpose');", 1],
  ] as const) {
    const { file, out } = fixture(dir, name, body);
    const run = spawnSync(process.execPath, [SCRIPT, file], { cwd: ROOT, env: childEnv(dir), encoding: 'utf8' });
    assert.equal(run.status, code, run.stdout + run.stderr);
    const seen = readFileSync(out, 'utf8');
    assert.equal(path.dirname(seen), dir);
    assert.match(path.basename(seen), RUN_NAME);
    assert.equal(existsSync(seen), false);
    assert.deepEqual(readdirSync(dir), ['fixtures']);
  }
});

test('npm test’s runner: Ctrl-C (SIGINT to the process group) mid-run still removes the run folder, and stops what the test left running', { skip: process.platform === 'win32' }, async (t) => {
  const dir = base(t);
  const strayPid = path.join(dir, 'stray.pid');
  const { file, out } = fixture(
    dir,
    'stopped',
    [
      `const stray = spawn(process.execPath, ['-e', ${JSON.stringify(STRAY)}, path.join(os.tmpdir(), 'kept', 'keeper')], { detached: true, stdio: 'ignore' });`,
      'stray.unref();',
      `writeFileSync(${JSON.stringify(strayPid)}, String(stray.pid));`,
      'await new Promise((resolve) => setTimeout(resolve, 30_000));',
    ].join(' '),
  );
  const child = spawn(process.execPath, [SCRIPT, file], { cwd: ROOT, env: childEnv(dir), stdio: 'ignore', detached: true });
  const ended = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const started = Date.now();
  while (!existsSync(out)) {
    assert.ok(Date.now() - started < 20_000, 'the test file never started');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  while (!existsSync(strayPid)) await new Promise((resolve) => setTimeout(resolve, 20));
  const stray = Number(readFileSync(strayPid, 'utf8'));
  t.after(() => alive(stray) && process.kill(stray, 'SIGKILL'));
  process.kill(-child.pid!, 'SIGINT');
  await ended;
  assert.ok(Date.now() - started < 25_000, 'the run waited out its test instead of stopping');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(alive(stray), false);
  assert.equal(existsSync(readFileSync(out, 'utf8')), false);
  assert.deepEqual(readdirSync(dir).sort(), ['fixtures', 'stray.pid']);
});
