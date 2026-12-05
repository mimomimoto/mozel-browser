// How the review reads a diff (shared/diff-view.ts): both numbers of a line, the two sides beside each other, a search.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesOfDiff, rowNumbers, searchFileDiff, splitRows } from '../src/shared/diff-view.ts';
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
