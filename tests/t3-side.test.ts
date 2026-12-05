// Mozel's side store beside T3's threads (main/t3/side.ts, docs/decisions/0015-engine-to-t3.md "How the side store
// follows T3"): rows keyed by T3's ids, following the shell's lines as recorded from the real T3 Code 0.1.11
// (tests/fixtures/t3/frames-run3.jsonl): settled, archived, re-homed, deleted, a project removed, a fresh snapshot.
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { lineOf, type T3Line } from '../src/shared/t3-shell.ts';
import { GONE_KEEP_MS, T3Side } from '../src/main/t3/side.ts';
import { streamOf } from './t3-fixtures.ts';

/** The recorded thread's line as the shell last said it (run3, the real T3). */
function recordedLine(): T3Line {
  const items = streamOf('run3', 'orchestration.subscribeShell') as Array<Record<string, unknown>>;
  const updated = items.filter((item) => item['kind'] === 'thread.updated').at(-1)!;
  return lineOf(updated['thread'], 'active')!;
}

async function store(now: { at: number }): Promise<{ side: T3Side; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-side-'));
  return { side: new T3Side(dir, () => now.at), dir };
}

test('rows are keyed by T3’s own ids, written to one file per kind, and read back', async () => {
  const now = { at: 1_000_000 };
  const { side, dir } = await store(now);
  const line = recordedLine();
  assert.match(line.id, /^[0-9a-f-]{36}$/);
  await side.set('score-notes', 'thread', line.id, { note: 'Counted to 40' }, line.projectId);
  await side.set('board', 'project', line.projectId, { columns: ['To do', 'Doing', 'Done'] });
  await side.settle();
  const file = JSON.parse(await readFile(path.join(dir, 'score-notes.json'), 'utf8')) as { version: number; rows: Array<Record<string, unknown>> };
  assert.equal(file.version, 1);
  assert.deepEqual(file.rows.map((row) => [row['by'], row['key'], row['projectId']]), [['thread', line.id, line.projectId]]);
  await assert.rejects(() => side.set('Bad Kind', 'thread', 'x', {}), /Not a kind/);
  // Read anew: the same rows.
  const again = new T3Side(dir, () => now.at);
  assert.deepEqual((await again.rows<{ note: string }>('score-notes')).map((row) => row.data.note), ['Counted to 40']);
  assert.equal((await again.get('board', 'project', line.projectId))?.by, 'project');
});

test('a thread settled, archived and brought back in T3 marks its rows the same way; a project row is not touched', async () => {
  const now = { at: 1_000_000 };
  const { side } = await store(now);
  const line = recordedLine();
  await side.set('wiki', 'thread', line.id, { page: 'Notes' }, line.projectId);
  await side.set('wiki', 'project', line.projectId, { steering: 'Keep it short' });
  side.heard({ ...line, settled: now.at }, line);
  assert.equal((await side.get('wiki', 'thread', line.id))?.settled, true);
  side.heard({ ...line, settled: now.at, archived: true }, { ...line, settled: now.at });
  assert.equal((await side.get('wiki', 'thread', line.id))?.archived, true);
  // Hidden where T3 hides the thread; there with `all`.
  assert.deepEqual((await side.rows('wiki')).map((row) => row.by), ['project']);
  assert.equal((await side.rows('wiki', true)).length, 2);
  side.heard({ ...line, settled: null, archived: false }, { ...line, settled: now.at, archived: true });
  const back = await side.get('wiki', 'thread', line.id);
  assert.equal(back?.archived, false);
  assert.equal(back?.settled, false);
  assert.equal((await side.get('wiki', 'project', line.projectId))?.projectGone, null);
});

test('a thread re-homed in T3 (Make it a project) takes its rows along; one deleted leaves them gone, dropped after 30 days', async () => {
  const now = { at: 1_000_000 };
  const { side, dir } = await store(now);
  const line = recordedLine();
  await side.set('team', 'thread', line.id, { colour: 'teal' }, line.projectId);
  side.heard({ ...line, projectId: 'new-project' }, line);
  assert.equal((await side.get('team', 'thread', line.id))?.projectId, 'new-project');
  side.removed(line.id, line.title);
  const gone = await side.get('team', 'thread', line.id);
  assert.deepEqual(gone?.gone, { title: line.title, at: now.at });
  assert.deepEqual(await side.rows('team'), []);
  assert.equal((await side.rows('team', true)).length, 1);
  await side.settle();
  // Read again within 30 days: kept; after them: dropped.
  now.at += GONE_KEEP_MS - 1;
  assert.equal((await new T3Side(dir, () => now.at).rows('team', true)).length, 1);
  now.at += 2;
  const later = new T3Side(dir, () => now.at);
  assert.equal((await later.rows('team', true)).length, 0);
  await later.settle();
});

test('a project removed in T3 keeps its rows under its id, marked; a fresh snapshot marks threads that are no longer there and brings back one that is', async () => {
  const now = { at: 1_000_000 };
  const { side } = await store(now);
  const line = recordedLine();
  await side.set('evals', 'project', line.projectId, { cases: 2 });
  await side.set('evals', 'thread', line.id, { pass: true }, line.projectId);
  await side.set('evals', 'thread', 'ffffffff-0000-4000-8000-000000000000', { pass: false }, line.projectId);
  side.projectRemoved(line.projectId);
  assert.equal((await side.get('evals', 'project', line.projectId))?.projectGone, now.at);
  assert.deepEqual((await side.rows('evals')).map((row) => row.by), ['thread', 'thread']);
  side.reconcile([{ ...line, archived: true }]);
  assert.equal((await side.get('evals', 'thread', line.id))?.archived, true);
  assert.ok((await side.get('evals', 'thread', 'ffffffff-0000-4000-8000-000000000000'))?.gone);
  side.reconcile([line, { ...line, id: 'ffffffff-0000-4000-8000-000000000000', threadId: 't3-ffffffff-0000-4000-8000-000000000000' }]);
  assert.equal((await side.get('evals', 'thread', 'ffffffff-0000-4000-8000-000000000000'))?.gone, null);
  assert.equal((await side.get('evals', 'thread', line.id))?.archived, false);
  await side.settle();
});
