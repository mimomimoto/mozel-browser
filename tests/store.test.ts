// The JSON files in the profile folder (src/main/store.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DebouncedSaver, protectFolder, readJsonFile, writeJsonFileAtomic } from '../src/main/store.ts';

test('a file that is not JSON is kept aside, not written over by the next save', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-store-'));
  const file = path.join(dir, 'state.json');
  // Half a file: what a crash or a full disk leaves.
  await writeFile(file, '{"version":1,"spaces":[{"id":"s1","name":"Home","itemIds":["a","b"');
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    assert.equal(await readJsonFile(file), null);
  } finally {
    console.warn = warn;
  }
  const names = await readdir(dir);
  assert.equal(names.length, 1);
  assert.match(names[0]!, /^state\.json\.unreadable-\d+$/);
  assert.match(await readFile(path.join(dir, names[0]!), 'utf8'), /"itemIds":\["a","b"$/, 'what was there can still be read by hand');
  // The app goes on with defaults and saves: the copy stays beside the new file.
  await writeJsonFileAtomic(file, { version: 1, spaces: [] });
  assert.deepEqual((await readdir(dir)).sort(), ['state.json', names[0]!].sort());
  assert.deepEqual(await readJsonFile(file), { version: 1, spaces: [] });
  assert.equal(await readJsonFile(path.join(dir, 'nothing.json')), null);
  assert.equal((await readdir(dir)).length, 2);
  // Something that is there and cannot be read at all (here: a folder under the file's name) is kept aside too.
  const odd = path.join(dir, 'settings.json');
  await mkdir(odd);
  console.warn = () => undefined;
  try {
    assert.equal(await readJsonFile(odd), null);
  } finally {
    console.warn = warn;
  }
  assert.equal((await readdir(dir)).filter((name) => /^settings\.json\.unreadable-\d+$/.test(name)).length, 1);
  await writeJsonFileAtomic(odd, { theme: 'dark' });
  assert.deepEqual(await readJsonFile(odd), { theme: 'dark' });
});

test('files are written whole, and for their owner only', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-store-'));
  const file = path.join(dir, 'deep', 'history.json');
  await writeJsonFileAtomic(file, { entries: [1, 2, 3] });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(path.dirname(file)), ['history.json'], 'no temporary file is left');
  // A file that was readable by everyone becomes private the next time it is saved.
  await writeFile(file, '{}', { mode: 0o644 });
  await writeJsonFileAtomic(file, { entries: [] });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await protectFolder(dir);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test('two saves of one file at once both finish, and the file holds the last one whole', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-store-race-'));
  const file = path.join(dir, 'state.json');
  for (let round = 0; round < 20; round += 1) {
    await Promise.all([writeJsonFileAtomic(file, { round, who: 'first', pad: 'x'.repeat(50_000) }), writeJsonFileAtomic(file, { round, who: 'second' })]);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { round: number; who: string };
    assert.deepEqual([saved.round, saved.who], [round, 'second'], 'the last call’s data is the file’s');
  }
  // No temporary file is left behind.
  assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
});

test('a flush waits for the save a flush nobody awaited began a moment before, and for its own', async () => {
  const saver = new DebouncedSaver(10_000);
  const landed: string[] = [];
  const slow = (name: string, ms: number) => () => new Promise<void>((resolve) => setTimeout(() => (landed.push(name), resolve()), ms));
  saver.schedule(slow('first', 80));
  void saver.flush();
  // Nothing is pending now, but the first save is still on its way.
  await saver.flush();
  assert.deepEqual(landed, ['first']);
  saver.schedule(slow('second', 80));
  void saver.flush();
  saver.schedule(slow('third', 10));
  await saver.flush();
  assert.deepEqual(landed.sort(), ['first', 'second', 'third']);
  // A save that fails is told, and does not stop the next flush.
  const error = console.error;
  console.error = () => undefined;
  try {
    saver.schedule(() => Promise.reject(new Error('disk full')));
    await saver.flush();
  } finally {
    console.error = error;
  }
  await saver.flush();
});

test('changes that never pause are saved all the same, the last one with the next pause', async () => {
  const saver = new DebouncedSaver(40, 150);
  const saved: number[] = [];
  let now = 0;
  const from = Date.now();
  while (Date.now() - from < 700) {
    now += 1;
    const value = now;
    saver.schedule(() => {
      saved.push(value);
      return Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(saved.length >= 2, `${saved.length} saves in 700 ms of changes`);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(saved.at(-1), now);
});
