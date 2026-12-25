// A review's findings (shared/findings.ts, main/reviews.ts): the shape an agent answers in, the order by weight, what
// the task's agent is told, and a review run with the chosen agent, kept and marked.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FINDINGS_SHAPE, findingsFrom, findingsFromRecord, findingsPrompt, fixWords, type Finding } from '../src/shared/findings.ts';
import { Reviews, type ReviewsDeps } from '../src/main/reviews.ts';

const SAID = {
  findings: [
    { weight: 'medium', title: 'No test for an empty line', file: 'src/parser.ts', line: 4, detail: 'An empty line now returns [""], and nothing checks it.', fix: 'Add a test for "".' },
    { weight: 'critical', title: 'Quoted commas still split', file: './src/parser.ts', line: 2, detail: 'split(",") ignores quotes, so "a,b" becomes two fields.', fix: 'Split on commas outside quotes.' },
    { weight: 'low', title: 'The README says CSV only', file: '', line: 0, detail: 'It now parses quoted fields too.', fix: '' },
  ],
};

test('what an agent returns is held to the shape, the heaviest first, with paths as the diff names them and "" and 0 for none', () => {
  const items = findingsFrom(SAID);
  assert.ok(Array.isArray(items));
  assert.deepEqual(
    items.map((item) => [item.id, item.weight, item.title, item.file, item.line, item.state]),
    [
      ['f1', 'critical', 'Quoted commas still split', 'src/parser.ts', 2, 'open'],
      ['f2', 'medium', 'No test for an empty line', 'src/parser.ts', 4, 'open'],
      ['f3', 'low', 'The README says CSV only', null, null, 'open'],
    ],
  );
  assert.match(findingsFrom({ findings: [{ weight: 'urgent', title: 'x' }] }) as string, /^The review does not have its shape: /);
  assert.deepEqual(findingsFrom({ findings: [] }), []);
  // Every field is required (Codex's strict schemas ask for it).
  const item = (FINDINGS_SHAPE as { properties: { findings: { items: { required: string[]; additionalProperties: boolean } } } }).properties.findings.items;
  assert.deepEqual([item.required, item.additionalProperties], [['weight', 'title', 'file', 'line', 'detail', 'fix'], false]);
});

test('the reviewer is asked read-only, for real problems only, with the changes as data; the task’s agent is told each finding with where and how', () => {
  const prompt = findingsPrompt({ title: 'Keep quoted commas', base: 'main', stat: 'M src/parser.ts', log: 'abc Keep quoted commas', diff: 'diff --git a/src/parser.ts b/src/parser.ts', instructions: '' });
  assert.match(prompt, /Investigate read-only: change nothing, run nothing\./);
  assert.match(prompt, /If nothing is wrong, return no findings: that is a good answer\./);
  assert.match(prompt, /- weight "critical": loses data, opens a hole in security, or breaks what the change is for\./);
  assert.match(prompt, /<diff>\ndiff --git a\/src\/parser\.ts b\/src\/parser\.ts\n<\/diff>/);
  const items = findingsFrom(SAID) as Finding[];
  assert.equal(
    fixWords([items[0]!], 'Codex'),
    'Fix this finding from Codex\'s review of your changes. Check that it is real first; if it is not, say why and change nothing.\n\nCritical: Quoted commas still split\nWhere: src/parser.ts line 2\nWhat is wrong: split(",") ignores quotes, so "a,b" becomes two fields.\nHow Codex would fix it: Split on commas outside quotes.',
  );
  assert.match(fixWords(items, 'Codex'), /^Fix these 3 findings from Codex's review of your changes, the heaviest first\./);
  assert.ok(!fixWords([items[2]!], 'Codex').includes('Where:'));
});

/** A task with changes, the reviewers as given, each asked through the host of the model for small jobs (`via`), each ask recorded. */
function rig(answer: (presetId: string) => unknown = () => SAID) {
  const file = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-reviews-'))), 'reviews.json');
  let key = 'k1';
  const asks: Array<{ presetId: string; prompt: string; shape: object }> = [];
  const told: string[] = [];
  const deps: ReviewsDeps = {
    file,
    material: () => Promise.resolve({ key, dir: '/work/atlas', title: 'Keep quoted commas', base: 'main', stat: 'M src/parser.ts', log: '', diff: 'diff --git a/src/parser.ts b/src/parser.ts\n', files: 1 }),
    reviewers: () => [
      { presetId: 'claude', name: 'Claude Code' },
      { presetId: 'codex', name: 'Codex' },
    ],
    agent: (presetId) =>
      Promise.resolve({
        driver: presetId === 'codex' ? ('codex' as const) : ('claude' as const),
        model: null,
        via: (ask: { prompt: string; shape: object }) => {
          asks.push({ presetId, prompt: ask.prompt, shape: ask.shape });
          const said = answer(presetId);
          return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
        },
      }),
    changed: (taskId) => told.push(taskId),
    now: () => 7_000,
  };
  return { reviews: new Reviews(deps), asks, told, file, move: () => (key = 'k2') };
}
const settle = async (reviews: Reviews, taskId: string) => {
  for (let i = 0; i < 100 && (await reviews.state(taskId)).running; i++) await new Promise((resolve) => setTimeout(resolve, 2));
};

test('a review is asked of the agent the user chose, through the host, in its shape; kept, marked, stale once the changes move on', async () => {
  const { reviews, asks, told, file, move } = rig();
  assert.deepEqual(await reviews.state('t1'), { findings: null, running: null, error: null, stale: false, reviewers: [{ presetId: 'claude', name: 'Claude Code' }, { presetId: 'codex', name: 'Codex' }], can: true });
  reviews.review('t1', 'claude');
  assert.deepEqual((await reviews.state('t1')).running, { presetId: 'claude', name: 'Claude Code' });
  await settle(reviews, 't1');
  assert.equal(asks[0]!.presetId, 'claude');
  assert.deepEqual(asks[0]!.shape, FINDINGS_SHAPE);
  assert.match(asks[0]!.prompt, /diff --git a\/src\/parser\.ts/);
  const state = await reviews.state('t1');
  assert.deepEqual([state.findings?.by, state.findings?.writtenAt, state.findings?.items.length, state.error, state.stale], [{ presetId: 'claude', name: 'Claude Code' }, 7_000, 3, null, false]);
  assert.deepEqual(told, ['t1', 't1']);
  // Handed on and put aside: what is open is what is left; kept on disk as marked.
  assert.deepEqual(reviews.open('t1', null).items.map((item) => item.id), ['f1', 'f2', 'f3']);
  reviews.mark('t1', ['f1'], 'sent');
  reviews.mark('t1', ['f3'], 'dismissed');
  assert.deepEqual(reviews.open('t1', null), { items: [(await reviews.state('t1')).findings!.items[1]!], by: 'Claude Code' });
  assert.deepEqual(reviews.open('t1', ['f1']).items, []);
  await reviews.shutdown();
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { reviews: unknown[] };
  assert.deepEqual(findingsFromRecord(kept.reviews[0])?.items.map((item) => item.state), ['sent', 'open', 'dismissed']);
  move();
  assert.equal((await reviews.state('t1')).stale, true);
  // Another agent reviews again: Codex, through the same host.
  reviews.review('t1', 'codex');
  await settle(reviews, 't1');
  assert.equal(asks[1]!.presetId, 'codex');
  assert.throws(() => reviews.review('t1', 'nobody'), /That agent cannot review here\./);
});

test('a review that fails says why; one that finds nothing says so by an empty list', async () => {
  const failing = rig(() => new Error('T3 Code is not running: open it, and Mozel connects by itself'));
  failing.reviews.review('t1', 'claude');
  await settle(failing.reviews, 't1');
  assert.deepEqual([(await failing.reviews.state('t1')).error, (await failing.reviews.state('t1')).findings], ['T3 Code is not running: open it, and Mozel connects by itself', null]);
  const clean = rig(() => ({ findings: [] }));
  clean.reviews.review('t1', 'claude');
  await settle(clean.reviews, 't1');
  assert.deepEqual((await clean.reviews.state('t1')).findings?.items, []);
});
