// The words a task's changes are landed with: the agent's answer held to its shape, the repository's pull request
// template in the question, asked of the model for small jobs through its host, and nothing asked where there is no one to ask.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WORDS_DIFF_MAX, WORDS_SHAPE, wordsFrom, wordsPrompt } from '../src/shared/task-words.ts';
import { Guides, type GuidesDeps } from '../src/main/guides.ts';

const WORDS = { commit: 'Keep quoted commas in fields\n\nThe parser split inside quotes.', title: 'Keep quoted commas in fields', body: '- The parser keeps quoted commas.\n- A test covers it.' };

test('the agent’s words are held to their shape and tidied; empty ones are refused with a reason', () => {
  assert.deepEqual(wordsFrom({ ...WORDS, title: '  Keep   quoted commas  ' }), { ...WORDS, title: 'Keep quoted commas' });
  assert.match(wordsFrom({ commit: 'x' }) as string, /not of the right shape/);
  assert.match(wordsFrom({ commit: '   ', title: 'T', body: '' }) as string, /no commit message or no title/);
  assert.equal(typeof wordsFrom({ ...WORDS, body: '' }), 'object');
});

test('the question carries the template when the repository has one, and only so much of the diff', () => {
  const base = { title: 'Fix the parser', base: 'main', stat: 'M src/parser.ts', log: '', diff: 'x'.repeat(WORDS_DIFF_MAX + 10) };
  const plain = wordsPrompt({ ...base, template: '' });
  assert.doesNotMatch(plain, /template below/);
  assert.match(plain, /the rest of the diff is left out/);
  assert.ok(plain.length < WORDS_DIFF_MAX + 3_000);
  const templated = wordsPrompt({ ...base, template: '## Why\n\n## How it was tested\n' });
  assert.match(templated, /after the repository's template below/);
  assert.match(templated, /## How it was tested/);
});

function rig(dir: string, asked = true) {
  const asks: Array<{ prompt: string; shape: object }> = [];
  const deps: GuidesDeps = {
    file: path.join(dir, 'guides.json'),
    changes: () => Promise.resolve({ dir, against: 'a'.repeat(40), base: 'main', title: 'Fix the parser', files: [{ path: 'src/parser.ts', untracked: false, status: 'M' }] }),
    diff: () => Promise.resolve('diff --git a/src/parser.ts b/src/parser.ts\n@@ -1 +1 @@\n-a\n+b\n'),
    log: () => Promise.resolve(''),
    // The model for small jobs through its host (`via`): never a program of this Mac.
    program: () =>
      Promise.resolve(
        asked
          ? {
              driver: 'claude' as const,
              model: null,
              via: (ask: { prompt: string; shape: object }) => {
                asks.push(ask);
                return Promise.resolve(WORDS);
              },
            }
          : null,
      ),
    instructions: () => '',
    changed: () => undefined,
  };
  return { guides: new Guides(deps), asks };
}

test('they are asked of the model for small jobs through its host, in their shape, after the repository’s template', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-words-'));
  mkdirSync(path.join(dir, '.github'));
  writeFileSync(path.join(dir, '.github', 'pull_request_template.md'), '## Why\n\n## How it was tested\n');
  const { guides, asks } = rig(dir);
  assert.deepEqual(await guides.words('t1'), WORDS);
  const ask = asks[0]!;
  assert.deepEqual(ask.shape, WORDS_SHAPE);
  assert.match(ask.prompt, /## How it was tested/);
  assert.match(ask.prompt, /diff --git a\/src\/parser\.ts/);
});

test('with no one to ask, nothing is asked, and it says why', async () => {
  const { guides, asks } = rig(mkdtempSync(path.join(os.tmpdir(), 'mozel-words-')), false);
  await assert.rejects(guides.words('t1'), /Nothing can be asked about the task’s changes\./);
  assert.equal(asks.length, 0);
});
