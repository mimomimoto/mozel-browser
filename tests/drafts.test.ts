// Tasks kept for later (main/drafts.ts) and their start by a press (main/quick-tasks.ts): what the file keeps (the
// drafts, why a start failed, and an old file's list of projects on auto, written back unread), and a press that starts
// one, never twice, saying why when it cannot. (A project's auto, which picked kept tasks up by itself within a budget,
// was removed with Settings › Automation; its tests are in archive/tests/drafts.test.ts.)

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Drafts } from '../src/main/drafts.ts';
import { DraftStarter } from '../src/main/quick-tasks.ts';
import type { TaskDraft } from '../src/shared/tasks.ts';

const tmp = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-drafts-')));

test('the file keeps the drafts and why a start failed; "starting" is never written', async () => {
  const file = path.join(tmp(), 'drafts.json');
  let now = 1000;
  const told: number[] = [];
  const drafts = new Drafts({ file, now: () => (now += 1), changed: (list) => void told.push(list.length) });
  await drafts.load();
  const a = drafts.add({ prompt: 'Make CI green\non main', presetId: 'fixer', folder: '/w/atlas', why: '  tests, CI · 4× here ' });
  drafts.add({ prompt: 'Write the notes', presetId: 'writer', folder: '/w/lolo' });
  assert.deepEqual(drafts.all().map((draft) => [draft.prompt, draft.why ?? null]), [['Make CI green\non main', 'tests, CI · 4× here'], ['Write the notes', null]]);
  drafts.fail(a.id, '  That folder\n is not there  ');
  drafts.setStarting(a.id, true);
  assert.deepEqual(drafts.get(a.id)?.starting, true);
  assert.equal(drafts.get(a.id)?.error, 'That folder is not there');
  await drafts.shutdown();
  const written = JSON.parse(readFileSync(file, 'utf8')) as { version: number; drafts: TaskDraft[]; auto?: unknown };
  assert.equal(written.version, 2);
  assert.equal('auto' in written, false);
  assert.equal(written.drafts[0]?.error, 'That folder is not there');
  assert.equal('starting' in (written.drafts[0] ?? {}), false);
  // Read back: the error is there, nothing is "starting"; the error goes with a press.
  const again = new Drafts({ file, changed: () => undefined });
  await again.load();
  assert.equal(again.get(a.id)?.error, 'That folder is not there');
  assert.equal(again.get(a.id)?.starting, undefined);
  again.clearError(a.id);
  assert.equal(again.get(a.id)?.error, undefined);
  await again.shutdown();
  assert.ok(told.length > 0);
});

test('an old file’s projects on auto are not read, and are written back as they were', async () => {
  const file = path.join(tmp(), 'drafts.json');
  const kept: TaskDraft = { id: 'draft-0001', prompt: 'Write the notes', presetId: 'writer', folder: '/w/lolo', createdAt: 5 };
  writeFileSync(file, JSON.stringify({ version: 2, drafts: [kept], auto: ['/w/lolo', '/w/atlas'] }));
  const drafts = new Drafts({ file, changed: () => undefined });
  await drafts.load();
  assert.deepEqual(drafts.all(), [kept]);
  drafts.add({ prompt: 'Make CI green', presetId: 'fixer', folder: '/w/atlas' });
  await drafts.shutdown();
  const written = JSON.parse(readFileSync(file, 'utf8')) as { drafts: TaskDraft[]; auto: unknown };
  assert.equal(written.drafts.length, 2);
  assert.deepEqual(written.auto, ['/w/lolo', '/w/atlas']);
});

test('a press starts one kept task, once while it starts; one that fails keeps why, and is tried again by the next press only', async () => {
  const file = path.join(tmp(), 'drafts.json');
  let now = 1000;
  const drafts = new Drafts({ file, now: () => (now += 1), changed: () => undefined });
  await drafts.load();
  const started: string[] = [];
  let hold: (() => void) | null = null;
  let failing = true;
  const starter = new DraftStarter({
    drafts,
    start: (draft) =>
      new Promise<void>((resolve, reject) => {
        if (draft.prompt === 'flaky' && failing) return reject(new Error('Error: No agent for that'));
        started.push(draft.prompt);
        // The first start takes a while: a second press meanwhile does not start it twice.
        if (draft.prompt === 'first') hold = resolve;
        else resolve();
      }),
  });
  const first = drafts.add({ prompt: 'first', presetId: 'p', folder: '/w/atlas' });
  const flaky = drafts.add({ prompt: 'flaky', presetId: 'p', folder: '/w/lolo' });
  drafts.add({ prompt: 'stays', presetId: 'p', folder: '/w/quill' });
  // Kept tasks start by nothing but a press.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started, []);
  const pressed = starter.startOne(first.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(drafts.get(first.id)?.starting, true);
  await starter.startOne(first.id);
  hold!();
  await pressed;
  assert.deepEqual(started, ['first']);
  assert.equal(drafts.get(first.id), undefined);
  // It could not start: it stays, with why, and is not tried again by itself.
  await starter.startOne(flaky.id);
  assert.equal(drafts.get(flaky.id)?.error, 'No agent for that');
  assert.equal(drafts.get(flaky.id)?.starting, undefined);
  // Pressed again, it is tried once more, and starts this time.
  failing = false;
  drafts.clearError(flaky.id);
  await starter.startOne(flaky.id);
  assert.deepEqual(started, ['first', 'flaky']);
  assert.deepEqual(drafts.all().map((draft) => draft.prompt), ['stays']);
  await drafts.shutdown();
});
