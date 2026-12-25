// The words typed into hosts' conversations and not sent yet (main/host-drafts.ts).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { HostDrafts } from '../src/main/host-drafts.ts';

const file = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-drafts-')), 'host-drafts.json');

test('what was typed is there after a restart, each conversation its own; what was sent or emptied is not', async () => {
  const deps = { file: file(), unwritten: () => false };
  const drafts = new HostDrafts(deps);
  await drafts.load();
  drafts.set('t3-a', 'まだ送っていない言葉');
  drafts.set('orca-b', 'Two');
  drafts.set('orca-b', '');
  await drafts.shutdown();
  const again = new HostDrafts(deps);
  await again.load();
  assert.deepEqual([again.get('t3-a'), again.get('orca-b')], ['まだ送っていない言葉', '']);
  assert.deepEqual(JSON.parse(readFileSync(deps.file, 'utf8')), { version: 1, drafts: { 't3-a': 'まだ送っていない言葉' } });
});

test('a private space’s words are kept in memory alone, and those typed longest ago go when there are too many', async () => {
  let open = true;
  const deps = { file: file(), unwritten: (threadId: string) => open && threadId === 't3-private' };
  const drafts = new HostDrafts(deps);
  drafts.set('t3-private', 'Nobody reads this');
  for (let i = 0; i < 301; i += 1) drafts.set(`t3-${i}`, `Words ${i}`);
  drafts.set('t3-private', 'Nor this');
  // Its tab closes before the file is written.
  open = false;
  await drafts.shutdown();
  assert.equal(drafts.get('t3-private'), 'Nor this');
  assert.deepEqual([drafts.get('t3-0'), drafts.get('t3-300')], ['', 'Words 300']);
  assert.doesNotMatch(readFileSync(deps.file, 'utf8'), /Nobody|Nor this/);
});

test('without a file nothing is written, and a file that is not one of these is no trouble', async () => {
  const memory = new HostDrafts();
  await memory.load();
  memory.set('t3-a', 'Here');
  await memory.shutdown();
  assert.equal(memory.get('t3-a'), 'Here');
  const deps = { file: file(), unwritten: () => false };
  assert.equal(existsSync(deps.file), false);
  writeFileSync(deps.file, JSON.stringify({ drafts: ['a', 1] }));
  const drafts = new HostDrafts(deps);
  await drafts.load();
  assert.equal(drafts.get('0'), '');
});
