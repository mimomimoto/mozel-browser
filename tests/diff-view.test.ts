// How the review reads a diff (shared/diff-view.ts): both line numbers, side-by-side view, search.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesOfDiff, plainName, rowNumbers, searchFileDiff, splitRows } from '../src/shared/diff-view.ts';
import { numberedDiffLines } from '../src/shared/tasks.ts';

const DIFF = [
  'diff --git a/src/parser.ts b/src/parser.ts',
  'index 1111111..2222222 100644',
  '--- a/src/parser.ts',
  '+++ b/src/parser.ts',
  '@@ -3,6 +3,7 @@ export function parse(text: string) {',
  '   const out = [];',
  '-  const parts = text.split(",");',
  '-  for (const part of parts) {',
  '+  const parts = splitQuoted(text);',
  '+  for (const part of parts) {',
  '+    if (part === "") continue;',
  '     out.push(part.trim());',
  '-  }',
  '   }',
  '+  return out;',
  '\\ No newline at end of file',
  '',
].join('\n');

const rows = (): ReturnType<typeof numberedDiffLines> => numberedDiffLines(DIFF).filter((row) => row.kind !== 'meta');

test('each line has its number as it was and as it is: removed lines the first only, added lines the second only', () => {
  assert.deepEqual(
    rowNumbers(rows()).map(({ old, now }) => `${old ?? '-'}/${now ?? '-'}`),
    ['-/-', '3/3', '4/-', '5/-', '-/4', '-/5', '-/6', '6/7', '7/-', '8/8', '-/9', '-/-'],
  );
});

test('side by side: each removed line beside the line added in its place, the rest on both sides, the head across', () => {
  const r = rows();
  const text = (index: number | null): string => (index === null ? '·' : r[index]!.text.slice(1).trim());
  assert.deepEqual(
    splitRows(r).map((row) => (row.kind === 'hunk' ? 'HUNK' : `${text(row.left)} | ${text(row.right)}`)),
    [
      'HUNK',
      'const out = []; | const out = [];',
      'const parts = text.split(","); | const parts = splitQuoted(text);',
      'for (const part of parts) { | for (const part of parts) {',
      '· | if (part === "") continue;',
      'out.push(part.trim()); | out.push(part.trim());',
      '} | ·',
      '} | }',
      '· | return out;',
    ],
  );
});

test('a diff of many files is cut into its files, a removed file by the path it had; a search finds lines in any case, with their numbers', () => {
  const many = `${DIFF}diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-Quoted once\n`;
  const files = filesOfDiff(many);
  assert.deepEqual(files.map((file) => file.path), ['src/parser.ts', 'old.txt']);
  assert.deepEqual(
    files.flatMap((file) => searchFileDiff({ ...file, untracked: false }, 'QUOTED', 10)),
    [
      { path: 'src/parser.ts', untracked: false, kind: 'add', line: 4, text: '  const parts = splitQuoted(text);' },
      { path: 'old.txt', untracked: false, kind: 'del', line: 1, text: 'Quoted once' },
    ],
  );
  assert.deepEqual(searchFileDiff({ ...files[0]!, untracked: false }, 'parts', 1).length, 1);
  assert.deepEqual(searchFileDiff({ ...files[0]!, untracked: false }, '   ', 10), []);
});

test('a file’s name is read out of a diff’s head as it is: with a space, a quote, a backslash or Japanese in it', () => {
  // As `git diff` writes them (a tab after a name with a space; quotes and C's escapes where one is needed).
  const diff = ['diff --git a/メモ b.txt b/メモ b.txt', '--- a/メモ b.txt\t', '+++ b/メモ b.txt\t', '@@ -1 +1 @@', '-x', '+found', 'diff --git "a/q\\"t\\\\u.txt" "b/q\\"t\\\\u.txt"', '--- "a/q\\"t\\\\u.txt"', '+++ "b/q\\"t\\\\u.txt"', '@@ -1 +1 @@', '-y', '+found', 'diff --git a/old one.txt b/old one.txt', '--- a/old one.txt\t', '+++ /dev/null', '@@ -1 +0,0 @@', '-z', ''].join('\n');
  assert.deepEqual(filesOfDiff(diff).map((file) => file.path), ['メモ b.txt', 'q"t\\u.txt', 'old one.txt']);
  assert.deepEqual(['a b\t', '"t\\tb"', '"\\001"', 'plain'].map(plainName), ['a b', 't\tb', '\x01', 'plain']);
});
