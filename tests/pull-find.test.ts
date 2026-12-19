// Linking a pull request made elsewhere (main/pull-find.ts): the host is asked once for each value of a task branch's
// remote-tracking ref, and what it was asked about is kept in the profile, so a restart asks nothing again.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PullFinder, type PullFindTask } from '../src/main/pull-find.ts';
import type { PullRequest } from '../src/shared/tasks.ts';

const PR = { number: 7, url: 'https://example.com/pr/7', title: 'Fix', state: 'open', draft: false, review: null, checks: { passed: 0, failed: 0, running: 0 }, mergeable: null } as unknown as PullRequest;

function world(file: string, tasks: PullFindTask[], refs: Map<string, string>) {
  const asked: string[] = [];
  const linked = new Map<string, PullRequest>();
  const finder = (): PullFinder =>
    new PullFinder({
      file,
      tasks: () => tasks,
      ref: (_folder, branch) => Promise.resolve(refs.get(branch) ?? ''),
      available: () => Promise.resolve(true),
      of: (_folder, branch) => {
        asked.push(branch);
        return Promise.resolve({ ok: true, pr: null });
      },
      unlinked: (taskId) => !linked.has(taskId),
      link: (taskId, pr) => linked.set(taskId, pr),
    });
  return { asked, linked, finder };
}

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const task = (id: string, branch: string): PullFindTask => ({ id, folder: '/work/atlas', branch, phase: 'ready', pull: null, archivedAt: null });

test('the host is asked once for each value of the ref, and not again after a restart', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-pull-find-')), 'pull-asked.json');
  writeFileSync(file, JSON.stringify({ version: 1, asked: {} }));
  const refs = new Map([['task/a', A], ['task/c', '']]);
  const { asked, finder } = world(file, [task('a', 'task/a'), task('c', 'task/c')], refs);

  const first = finder();
  await first.load();
  await first.find();
  await first.find();
  // Asked once about the pushed branch; nothing of a branch not on the remote.
  assert.deepEqual(asked, ['task/a']);

  // A restart: the same ref is not asked about again.
  const second = finder();
  await second.load();
  await second.find();
  assert.deepEqual(asked, ['task/a']);

  // The ref moves (a new push): asked once more, once.
  refs.set('task/a', B);
  await second.find();
  await second.find();
  assert.deepEqual(asked, ['task/a', 'task/a']);
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { asked: Record<string, string> };
  assert.deepEqual(kept.asked, { a: B });
});

test('a first start with no record asks once about a branch already on the remote, then only about a later push', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-pull-find-')), 'pull-asked.json');
  const refs = new Map([['task/a', A]]);
  const { asked, finder } = world(file, [task('a', 'task/a')], refs);
  const one = finder();
  await one.load();
  await one.find();
  await one.find();
  assert.deepEqual(asked, ['task/a']);
  refs.set('task/a', B);
  await one.find();
  assert.deepEqual(asked, ['task/a', 'task/a']);
});

test('what the host answers is linked, and the record forgets tasks that are gone', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-pull-find-')), 'pull-asked.json');
  writeFileSync(file, JSON.stringify({ version: 1, asked: { gone: 'c'.repeat(40) } }));
  const tasks = [task('a', 'task/a')];
  const linked = new Map<string, PullRequest>();
  const finder = new PullFinder({
    file,
    tasks: () => tasks,
    ref: () => Promise.resolve(A),
    available: () => Promise.resolve(true),
    of: () => Promise.resolve({ ok: true, pr: PR }),
    unlinked: (taskId) => !linked.has(taskId),
    link: (taskId, pr) => linked.set(taskId, pr),
  });
  await finder.load();
  await finder.find();
  assert.equal(linked.get('a')?.number, 7);
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { asked: Record<string, string> };
  assert.deepEqual(kept.asked, { a: A });
});
