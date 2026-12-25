// Words on a terminal's rows and the cells they stand in (shared/term-text.ts), on rows as xterm.js holds them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWords, lineAt, pickMatch, plainRows, spanOf, type TextRow } from '../src/shared/term-text.ts';

const COLS = 20;
const wide = (char: string): boolean => /[\u3000-\u9fff\uff00-\uff60\u{1f300}-\u{1faff}]/u.test(char);
/** Lines of output as a terminal of 20 columns lays them out: a wide character takes two cells, and what does not fit goes on in the next row. */
const lay = (...lines: string[]): { row: (y: number) => TextRow | undefined; count: number } => {
  const rows: TextRow[] = [];
  for (const line of lines) {
    let cells: Array<{ chars: string; width: number }> = [];
    let wrapped = false;
    const end = (): void => {
      const held = cells;
      const last = held.findLastIndex((cell) => cell.chars !== '');
      const text = held.slice(0, last + 1).filter((cell) => cell.width > 0).map((cell) => cell.chars || ' ').join('');
      const row = Array.from({ length: COLS }, (_, x) => held[x] ?? { chars: '', width: 1 });
      rows.push({ text, wrapped, cell: (x) => row[x] });
      cells = [];
    };
    for (const char of line) {
      const width = wide(char) ? 2 : 1;
      if (cells.length + width > COLS) {
        end();
        wrapped = true;
      }
      cells.push({ chars: char, width }, ...(width === 2 ? [{ chars: '', width: 0 }] : []));
    }
    end();
  }
  return { row: (y) => rows[y], count: rows.length };
};

test('a word beside wide characters is found in its own cells, whatever its case', () => {
  const { row, count } = lay('plain needle here', '日本語の NEEDLE です', '検索 と 検索', '😀 needle');
  assert.deepEqual(findWords(row, count, COLS, 'Needle'), [{ row: 0, col: 6, length: 6 }, { row: 1, col: 9, length: 6 }, { row: 3, col: 3, length: 6 }]);
  // Two characters, four cells.
  assert.deepEqual(findWords(row, count, COLS, '検索'), [{ row: 2, col: 0, length: 4 }, { row: 2, col: 8, length: 4 }]);
  assert.deepEqual(findWords(row, count, COLS, 'nothing'), []);
  assert.equal(findWords(row, count, COLS, 'needle', 2).length, 2);
});

test('a word broken at the edge of the screen is found whole, also where a wide character left the last cell empty', () => {
  const { row, count } = lay('one', 'a line that ends in a needle and goes on', '1234567890123456789語needle');
  assert.equal(count, 5);
  // 'a line that ends in ' fills the row.
  assert.deepEqual(findWords(row, count, COLS, 'in a needle'), [{ row: 1, col: 17, length: 11 }]);
  // The character did not fit in the row's last cell: it stands on the next, and so does the word after it.
  assert.deepEqual(findWords(row, count, COLS, '9語n'), [{ row: 3, col: 18, length: 5 }]);
  assert.deepEqual(findWords(row, count, COLS, 'needle').at(-1), { row: 4, col: 2, length: 6 });
});

test('a letter that lower case makes two of moves nothing', () => {
  const { row, count } = lay('İİ needle');
  assert.deepEqual(findWords(row, count, COLS, 'needle'), [{ row: 0, col: 3, length: 6 }]);
});

test('the line of a row, from any of its rows, and the cells of a part of it', () => {
  const { row } = lay('short', 'エラー: src/deep/file.ts:42 です');
  const line = lineAt(row, 2)!;
  assert.deepEqual([line.top, line.rows.length, line.text], [1, 2, 'エラー: src/deep/file.ts:42 です']);
  assert.deepEqual(lineAt(row, 1), line);
  assert.equal(lineAt(row, 9), null);
  // Three wide characters, a colon and a space come before it; it ends on the next row.
  assert.deepEqual(spanOf(line, COLS, line.text.indexOf('src/'), 'src/deep/file.ts:42'.length), { row: 1, col: 8, length: 19 });
});

test('the match to show: the first in view, then the next or the one before, round the ends', () => {
  const at = (row: number, col = 0) => ({ row, col, length: 3 });
  const matches = [at(2), at(5, 4), at(5, 9), at(40)];
  assert.equal(pickMatch(matches, COLS, 5, null, true), 1);
  assert.equal(pickMatch(matches, COLS, 41, null, true), 3, 'nothing below: the last');
  assert.deepEqual([0, 1, 2, 3].map((shown) => pickMatch(matches, COLS, 0, matches[shown]!, true)), [1, 2, 3, 0]);
  assert.deepEqual([0, 1, 2, 3].map((shown) => pickMatch(matches, COLS, 0, matches[shown]!, false)), [3, 0, 1, 2]);
  assert.equal(pickMatch([], COLS, 0, null, true), -1);
  assert.equal(pickMatch([], COLS, 0, at(1), true), -1);
});

test('rows known by their text alone (as tmux prints a pane) are searched the same way', () => {
  const rows = ['one', 'the end of this row nee', 'dle, 日本 needle'];
  assert.deepEqual(findWords(plainRows(rows, [false, false, true]), 3, 23, 'needle'), [{ row: 1, col: 20, length: 6 }, { row: 2, col: 8, length: 6 }]);
});
