import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installCrashLog } from '../src/main/crashlog.ts';

test('the run marker tells the next start whether the previous one quit cleanly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-crash-'));
  const first = await installCrashLog(dir, 1);
  assert.equal(first.uncleanExit, false, 'first run ever');
  // Simulate a crash: no markCleanExit.
  const second = await installCrashLog(dir, 2);
  assert.equal(second.uncleanExit, true);
  second.record('test', 'hello');
  await second.markCleanExit();
  const third = await installCrashLog(dir, 3);
  assert.equal(third.uncleanExit, false);
  const log = await readFile(third.file, 'utf8');
  assert.match(log, /"kind":"unclean-exit"/);
  assert.match(log, /"kind":"test","detail":"hello"/);
  await third.markCleanExit();
});

test('the log and its folder are the owner’s alone, also when an older run left them open', { skip: process.platform === 'win32' }, async () => {
  const fresh = await mkdtemp(path.join(os.tmpdir(), 'mozel-crash-mode-'));
  const log = await installCrashLog(fresh, 1);
  log.record('test', 'a line');
  assert.equal((await stat(path.join(fresh, 'logs'))).mode & 0o777, 0o700);
  assert.equal((await stat(log.file)).mode & 0o777, 0o600);
  assert.equal((await stat(path.join(fresh, 'running.json'))).mode & 0o777, 0o600);
  // Permissions older builds left: 0755 and 0644.
  const old = await mkdtemp(path.join(os.tmpdir(), 'mozel-crash-mode-'));
  await mkdir(path.join(old, 'logs'));
  await chmod(path.join(old, 'logs'), 0o755);
  await writeFile(path.join(old, 'logs', 'crashes.log'), 'old\n', { mode: 0o644 });
  const again = await installCrashLog(old, 2);
  assert.equal((await stat(path.join(old, 'logs'))).mode & 0o777, 0o700);
  assert.equal((await stat(again.file)).mode & 0o777, 0o600);
});
