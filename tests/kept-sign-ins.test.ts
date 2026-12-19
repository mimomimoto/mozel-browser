// main/kept-sign-ins.ts: which conversations keep their lent tabs' sign-ins on disk, under which profile, and the
// folders of profiles wiped.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isKeptPartition, keptPartitionFolder, keptPartitionName, KeptSignIns } from '../src/main/kept-sign-ins.ts';

const home = () => mkdtempSync(path.join(os.tmpdir(), 'mozel-kept-'));

test('a kept profile is named per conversation, new each time, lower case; nothing else passes for one', () => {
  const a = keptPartitionName('t3-ABC-123');
  const b = keptPartitionName('t3-ABC-123');
  assert.match(a, /^persist:agent-t3-abc-123-[0-9a-f]{8}$/);
  assert.notEqual(a, b);
  assert.equal(isKeptPartition(a), true);
  for (const other of ['persist:web', 'agent-t3-abc', 'persist:agent-x', 'persist:agent-../web-0a1b2c3d', 'persist:private-x-0a1b2c3d', '']) assert.equal(isKeptPartition(other), false, other);
  assert.equal(keptPartitionFolder('/u', 'persist:agent-t3-x-0a1b2c3d'), path.join('/u', 'Partitions', 'agent-t3-x-0a1b2c3d'));
  assert.throws(() => keptPartitionFolder('/u', 'persist:web'));
});

test('on, read again after a restart; off: the profile is named for wiping and its folder goes, now and at the next start', async () => {
  const dir = home();
  const kept = new KeptSignIns(dir);
  await kept.load();
  assert.deepEqual(kept.list(), []);
  const name = await kept.keep('t3-one');
  assert.equal(await kept.keep('t3-one'), name, 'turned on twice: the same profile');
  assert.equal(kept.partitionOf('t3-one'), name);
  const again = new KeptSignIns(dir);
  await again.load();
  assert.equal(again.partitionOf('t3-one'), name);
  // Its folder, as Chromium would have made it.
  const folder = keptPartitionFolder(dir, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'Cookies'), 'x');
  assert.equal(await again.forget('t3-one'), name);
  assert.equal(await again.forget('t3-one'), null);
  assert.equal(again.partitionOf('t3-one'), null);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'kept-sign-ins.json'), 'utf8')), { kept: {}, wipe: [name] });
  await again.removeFolder(name);
  assert.equal(existsSync(folder), false);
  // Made again meanwhile (the engine still wrote to it): gone at the next start, and the record forgets it.
  mkdirSync(folder, { recursive: true });
  const next = new KeptSignIns(dir);
  await next.load();
  assert.equal(existsSync(folder), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'kept-sign-ins.json'), 'utf8')), { kept: {}, wipe: [] });
});

test('a record that names anything but a kept profile is not followed: no folder outside the kept ones is removed', async () => {
  const dir = home();
  const web = path.join(dir, 'Partitions', 'web');
  mkdirSync(web, { recursive: true });
  writeFileSync(path.join(dir, 'kept-sign-ins.json'), JSON.stringify({ kept: { 't3-a': 'persist:web', 't3-b': 'agent-t3-b' }, wipe: ['persist:web', '../..', 'persist:agent-../../x-0a1b2c3d'] }));
  const kept = new KeptSignIns(dir);
  await kept.load();
  assert.deepEqual(kept.list(), []);
  assert.equal(existsSync(web), true);
});
