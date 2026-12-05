// The check for keys before a task's commit or push (shared/secret-scan.ts). The keys here are made up, and put together
// from pieces so that no file of the repository holds one of a key's shape.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksSecret, secretLines, secretsInDiff } from '../src/shared/secret-scan.ts';

const TOKEN = ['gh', 'p_', 'a'.repeat(36)].join('');
const AWS = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');

test('added lines that look like a key are named by file and new line; lines taken away and heads are not read', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3,0 +4,2 @@',
    '+const plain = 1;',
    `+const key = '${TOKEN}';`,
    '@@ -10 +12 @@',
    `-const old = '${AWS}';`,
    '+const fine = 2;',
    '--- /dev/null',
    '+++ b/notes.md',
    '@@ -0,0 +1 @@',
    '+# notes',
    `+aws ${AWS}`,
  ].join('\n');
  const found = secretsInDiff(diff);
  assert.deepEqual(found, [
    { file: 'src/a.ts', line: 5, kind: 'a GitHub token' },
    { file: 'notes.md', line: 2, kind: 'an AWS access key' },
  ]);
  assert.equal(secretLines(found), 'src/a.ts:5 (a GitHub token)\nnotes.md:2 (an AWS access key)');
  assert.deepEqual(secretsInDiff(diff, 1).length, 1);
  assert.equal(looksSecret('nothing here'), false);
  assert.equal(looksSecret(`x ${TOKEN}`), true);
});
