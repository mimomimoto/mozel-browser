// The files a conversation's composer offers to name (src/main/find-files.ts): a few letters find a file by its path,
// basenames and word starts first; folders come after files of the same score, with a slash at their end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { findFilesIn, fuzzyScore } from '../src/main/find-files.ts';

test('fuzzyScore prefers basename and word-start matches, rejects non-subsequences', () => {
  assert.equal(fuzzyScore('zzz', 'src/main/app.ts'), -1);
  assert.ok(fuzzyScore('app', 'src/main/app.ts') > fuzzyScore('app', 'src/apparatus/x.ts'));
  assert.ok(fuzzyScore('mts', 'src/main/tabs.ts') > 0);
  assert.ok(fuzzyScore('policy', 'src/main/policy.ts') > fuzzyScore('policy', 'docs/security-policy-notes-long-name.md'));
  assert.equal(fuzzyScore('', 'anything'), 0);
});

test('findFilesIn names the files and folders of a folder that match, best first, folders with a slash', async () => {
  const root = path.resolve(import.meta.dirname, '../e2e/fixtures/hello-ext');
  const matches = await findFilesIn(root, 'manif', 10);
  assert.equal(matches[0]?.path, 'manifest.json');
  assert.equal(matches[0]?.name, 'manifest.json');
  const everything = await findFilesIn(root, '', 100);
  assert.ok(everything.some((one) => one.path === 'content.js'));
  for (const one of everything.filter((one) => one.path.endsWith('/'))) assert.ok(one.name.endsWith('/'), one.name);
  assert.deepEqual(await findFilesIn(root, 'zzzzzz', 10), []);
});
