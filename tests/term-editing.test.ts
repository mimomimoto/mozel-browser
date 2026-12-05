// Editing the line at a terminal's prompt (renderer/lib/term-editing.ts): the bytes each key sends, and the arithmetic
// from a place on screen to a number of arrows (wrapped lines, wide characters, the prompt's length, a right prompt, a
// suggestion drawn faint).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrows, backspaces, cellsOf, editAction, editBytes, editKeys, indexAt, inputLine, inputStart, lineRows, onLine, PROMPT_ENDS, selectedRange, wordFrom, type CellLike, type KeyLike, type RowLike } from '../src/renderer/lib/term-editing.ts';

const key = (k: string, mods: Partial<Pick<KeyLike, 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'isComposing' | 'keyCode'>> = {}): KeyLike => ({ type: 'keydown', key: k, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...mods });
const line = { line: true, selection: false };

const ESC = String.fromCharCode(27);
const DEL = String.fromCharCode(127);
const ctl = (letter: string): string => String.fromCharCode(letter.charCodeAt(0) - 64);

test('Option and Command with an arrow, ⌫ or ⌦ move and delete by words and to the ends; ⌘↑ / ⌘↓ jump', () => {
  assert.deepEqual(editAction(key('ArrowLeft', { altKey: true }), line), { kind: 'move', to: 'word', dir: -1 });
  assert.deepEqual(editAction(key('ArrowRight', { altKey: true }), line), { kind: 'move', to: 'word', dir: 1 });
  assert.deepEqual(editAction(key('ArrowLeft', { metaKey: true }), line), { kind: 'move', to: 'end', dir: -1 });
  assert.deepEqual(editAction(key('ArrowRight', { metaKey: true }), line), { kind: 'move', to: 'end', dir: 1 });
  assert.deepEqual(editAction(key('Backspace', { altKey: true }), line), { kind: 'delete', to: 'word', dir: -1 });
  assert.deepEqual(editAction(key('Backspace', { metaKey: true }), line), { kind: 'delete', to: 'end', dir: -1 });
  assert.deepEqual(editAction(key('Delete', { altKey: true }), line), { kind: 'delete', to: 'word', dir: 1 });
  assert.deepEqual(editAction(key('Delete', { metaKey: true }), line), { kind: 'delete', to: 'end', dir: 1 });
  assert.deepEqual(editAction(key('ArrowUp', { metaKey: true }), line), { kind: 'jump', dir: -1 });
  assert.deepEqual(editAction(key('ArrowDown', { metaKey: true }), line), { kind: 'jump', dir: 1 });
});

test('with the input known they are arrows and ⌫ counted on it; without it, the bytes readline and zle bind', () => {
  // "echo fix/this word", the cursor after "th" of "this".
  const chars = [...'echo fix/this word'].map((text, i) => ({ x: 4 + i, y: 0, width: 1, text }));
  const at = { chars, cursor: 11 };
  const left = `${ESC}[D`;
  const right = `${ESC}[C`;
  assert.equal(editKeys(at, { kind: 'move', to: 'word', dir: -1 }, false), left.repeat(2));
  assert.equal(editKeys(at, { kind: 'move', to: 'word', dir: 1 }, false), right.repeat(2));
  assert.equal(editKeys(at, { kind: 'move', to: 'end', dir: -1 }, true), `${ESC}OD`.repeat(11));
  assert.equal(editKeys(at, { kind: 'move', to: 'end', dir: 1 }, false), right.repeat(7));
  assert.equal(editKeys(at, { kind: 'delete', to: 'word', dir: -1 }, false), DEL.repeat(2));
  assert.equal(editKeys(at, { kind: 'delete', to: 'end', dir: -1 }, false), DEL.repeat(11));
  assert.equal(editKeys(at, { kind: 'delete', to: 'word', dir: 1 }, false), right.repeat(2) + DEL.repeat(2));
  assert.equal(editKeys(at, { kind: 'delete', to: 'end', dir: 1 }, false), right.repeat(7) + DEL.repeat(7));
  assert.equal(editBytes({ kind: 'move', to: 'word', dir: -1 }), `${ESC}b`);
  assert.equal(editBytes({ kind: 'move', to: 'word', dir: 1 }), `${ESC}f`);
  assert.equal(editBytes({ kind: 'move', to: 'end', dir: -1 }), ctl('A'));
  assert.equal(editBytes({ kind: 'move', to: 'end', dir: 1 }), ctl('E'));
  assert.equal(editBytes({ kind: 'delete', to: 'word', dir: -1 }), `${ESC}${DEL}`);
  assert.equal(editBytes({ kind: 'delete', to: 'word', dir: 1 }), `${ESC}d`);
  assert.equal(editBytes({ kind: 'delete', to: 'end', dir: -1 }), ctl('U'));
  assert.equal(editBytes({ kind: 'delete', to: 'end', dir: 1 }), ctl('K'));
});

test('shift with an arrow selects by a character, a word or to an end', () => {
  assert.deepEqual(editAction(key('ArrowLeft', { shiftKey: true }), line), { kind: 'select', unit: 'char', dir: -1 });
  assert.deepEqual(editAction(key('ArrowRight', { shiftKey: true, altKey: true }), line), { kind: 'select', unit: 'word', dir: 1 });
  assert.deepEqual(editAction(key('ArrowLeft', { shiftKey: true, metaKey: true }), line), { kind: 'select', unit: 'line', dir: -1 });
});

test('a selection on the line is deleted by ⌫ or ⌦, collapsed by an arrow, replaced by a character or an input method', () => {
  const sel = { line: true, selection: true };
  assert.deepEqual(editAction(key('Backspace'), sel), { kind: 'delete-selection' });
  assert.deepEqual(editAction(key('Delete'), sel), { kind: 'delete-selection' });
  assert.deepEqual(editAction(key('ArrowLeft'), sel), { kind: 'collapse', dir: -1 });
  assert.deepEqual(editAction(key('x'), sel), { kind: 'replace' });
  assert.deepEqual(editAction(key('X', { shiftKey: true }), sel), { kind: 'replace' });
  assert.deepEqual(editAction(key('日'), sel), { kind: 'replace' });
  assert.deepEqual(editAction(key('Process', { keyCode: 229 }), sel), { kind: 'replace' });
  // ⌘C copies, ⌘V pastes: not typing.
  assert.equal(editAction(key('c', { metaKey: true }), sel), null);
  // Without a selection, ⌫ and a letter are the terminal's own.
  assert.equal(editAction(key('Backspace'), line), null);
  assert.equal(editAction(key('x'), line), null);
});

test('in a full-screen program, while composing, with Control or a key up, nothing is ours', () => {
  const full = { line: false, selection: false };
  for (const k of [key('ArrowLeft', { altKey: true }), key('ArrowLeft', { metaKey: true }), key('Backspace', { metaKey: true }), key('ArrowUp', { metaKey: true }), key('ArrowLeft', { shiftKey: true })]) assert.equal(editAction(k, full), null);
  assert.equal(editAction(key('ArrowLeft', { altKey: true, isComposing: true }), line), null);
  assert.equal(editAction(key('ArrowLeft', { ctrlKey: true }), line), null);
  assert.equal(editAction({ ...key('ArrowLeft', { altKey: true }), type: 'keyup' }, line), null);
  // ⌥⌘← is a command of the app (Previous Space), not an edit.
  assert.equal(editAction(key('ArrowLeft', { altKey: true, metaKey: true }), line), null);
  assert.equal(editAction(key('ArrowLeft'), line), null);
});

// ----- rows on screen ------------------------------------------------------------------------------------------------

/**
 * Rows from text: each string is a row of `cols` cells; a character in `wide` takes two cells (its second is width 0);
 * '·' stands for a cell nothing was written to; characters in `faint` positions are drawn faint.
 */
function screen(cols: number, rows: Array<string | { text: string; wrapped?: boolean; faintFrom?: number }>): (y: number) => RowLike | undefined {
  const built: RowLike[] = rows.map((one) => {
    const spec = typeof one === 'string' ? { text: one } : one;
    const cells: CellLike[] = [];
    for (const ch of spec.text) {
      const code = ch.codePointAt(0) ?? 0;
      const wide = (code >= 0x3000 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xffef);
      const faint = spec.faintFrom !== undefined && cells.length >= spec.faintFrom;
      cells.push({ chars: ch === '·' ? '' : ch, width: wide ? 2 : 1, faint });
      if (wide) cells.push({ chars: '', width: 0, faint });
    }
    while (cells.length < cols) cells.push({ chars: '', width: 1, faint: false });
    return { wrapped: spec.wrapped === true, cells: cells.slice(0, cols) };
  });
  return (y) => built[y];
}

test('a click on the line is so many characters from the cursor: the prompt is not counted', () => {
  const row = screen(40, ['tp> echo hello']);
  const start = inputStart(row, 40, { x: 14, y: 0 }, [], PROMPT_ENDS)!;
  assert.deepEqual(start, { x: 4, y: 0 });
  const input = inputLine(row, 40, { x: 14, y: 0 }, start);
  assert.equal(input.chars.map((c) => c.text).join(''), 'echo hello');
  assert.equal(input.cursor, 10);
  // A click on the h of hello: five characters back.
  assert.equal(indexAt(input, { x: 9, y: 0 }), 5);
  assert.equal(arrows(input.cursor, 5, false), '\u001b[D'.repeat(5));
  // A click on the prompt goes to the start; past the end, to the end.
  assert.equal(indexAt(input, { x: 1, y: 0 }), 0);
  assert.equal(indexAt(input, { x: 30, y: 0 }), 10);
  assert.equal(arrows(2, 4, true), '\u001bOC\u001bOC');
  assert.equal(onLine(input, { x: 3, y: 0 }), true);
  assert.equal(onLine(input, { x: 3, y: 1 }), false);
});

test('a line longer than the screen is one line across its rows', () => {
  // cols 10: "$ " then 14 characters of input, wrapped onto a second row.
  const row = screen(10, ['out put', '$ abcdefgh', { text: 'ijklmn', wrapped: true }]);
  const start = inputStart(row, 10, { x: 6, y: 2 }, [], PROMPT_ENDS)!;
  assert.deepEqual(start, { x: 2, y: 1 });
  const input = inputLine(row, 10, { x: 6, y: 2 }, start);
  assert.equal(input.chars.length, 14);
  assert.equal(input.top, 1);
  assert.equal(input.bottom, 2);
  // From the end (14) to the c on the row above: 12 left.
  assert.equal(indexAt(input, { x: 4, y: 1 }), 2);
  // The cursor in the middle of the first row, a click on the second: the text below the cursor counts.
  const mid = inputLine(row, 10, { x: 3, y: 1 }, start);
  assert.equal(mid.cursor, 1);
  assert.equal(mid.chars.length, 14);
  assert.equal(indexAt(mid, { x: 2, y: 2 }), 10);
  // The row of output above is not the line.
  assert.equal(onLine(input, { x: 0, y: 0 }), false);
  // zsh and tmux move to the next row themselves: no mark, but the row above is written to its last cell.
  const unmarked = screen(10, ['out put', '$ abcdefgh', 'ijklmn']);
  const same = inputLine(unmarked, 10, { x: 6, y: 2 }, { x: 2, y: 1 });
  assert.equal(same.chars.length, 14);
  assert.equal(indexAt(same, { x: 4, y: 1 }), 2);
  // A row that ends short is not continued by the next, nor one zsh filled with spaces before its prompt (PROMPT_SP).
  assert.deepEqual(lineRows(screen(10, ['$ abc', 'next']), 1), { top: 1, bottom: 1 });
  assert.deepEqual(lineRows(screen(10, [`%${' '.repeat(9)}`, '$ echo hi']), 1), { top: 1, bottom: 1 });
});

test('wide characters take two cells and one arrow; the cell a wide character did not fit in is no character', () => {
  const row = screen(20, ['% 日本語 ok']);
  const start = inputStart(row, 20, { x: 11, y: 0 }, [], PROMPT_ENDS)!;
  const input = inputLine(row, 20, { x: 11, y: 0 }, start);
  assert.equal(input.chars.map((c) => c.text).join(''), '日本語 ok');
  assert.equal(input.cursor, 6);
  // Either half of 本 is 本.
  assert.equal(indexAt(input, { x: 4, y: 0 }), 1);
  assert.equal(indexAt(input, { x: 5, y: 0 }), 1);
  assert.equal(indexAt(input, { x: 8, y: 0 }), 3);
  // cols 7: "% ab" then 日本 — 本 does not fit in the last cell of the first row and goes to the next.
  const gap = screen(7, ['% ab日·', { text: '本x', wrapped: true }]);
  const wrapped = inputLine(gap, 7, { x: 3, y: 1 }, { x: 2, y: 0 });
  assert.equal(wrapped.chars.map((c) => c.text).join(''), 'ab日本x');
  assert.equal(wrapped.cursor, 5);
  assert.equal(indexAt(wrapped, { x: 6, y: 0 }), 3);
  assert.equal(indexAt(wrapped, { x: 1, y: 1 }), 3);
});

test('a right prompt and a faint suggestion are not the input; spaces before the cursor are', () => {
  const rprompt = screen(30, ['% ls -la' + ' '.repeat(16) + '12:00 ']);
  const input = inputLine(rprompt, 30, { x: 8, y: 0 }, { x: 2, y: 0 });
  assert.equal(input.chars.map((c) => c.text).join(''), 'ls -la');
  assert.equal(indexAt(input, { x: 26, y: 0 }), 6);
  // An empty input with a right prompt.
  const empty = inputLine(screen(30, ['% ' + '·'.repeat(22) + '~/src ']), 30, { x: 2, y: 0 }, { x: 2, y: 0 });
  assert.equal(empty.chars.length, 0);
  // zsh-autosuggestions: "git st" typed, "atus" suggested faint.
  const suggested = inputLine(screen(30, [{ text: '% git status', faintFrom: 8 }]), 30, { x: 8, y: 0 }, { x: 2, y: 0 });
  assert.equal(suggested.chars.map((c) => c.text).join(''), 'git st');
  // A space typed last: the cursor stands after it and the input reaches it.
  const space = inputLine(screen(30, ['% ls ']), 30, { x: 5, y: 0 }, { x: 2, y: 0 });
  assert.equal(space.chars.map((c) => c.text).join(''), 'ls ');
  assert.equal(space.cursor, 3);
});

test('where the input starts: a place known for it wins, then a prompt end, then the cursor', () => {
  const row = screen(40, ['host:~ user> echo % done']);
  // Known (where the first key was typed): right after "user> ".
  assert.deepEqual(inputStart(row, 40, { x: 24, y: 0 }, [{ x: 13, y: 0 }], PROMPT_ENDS), { x: 13, y: 0 });
  // A known place on another line does not count.
  assert.deepEqual(inputStart(row, 40, { x: 24, y: 0 }, [{ x: 13, y: 5 }], PROMPT_ENDS), { x: 13, y: 0 });
  // A prompt with no known end: not known.
  assert.equal(inputStart(screen(40, ['>>>']), 40, { x: 3, y: 0 }, [], ['% ']), null);
  // An empty input right after the prompt.
  assert.deepEqual(inputStart(screen(40, ['tp> ']), 40, { x: 4, y: 0 }, [], PROMPT_ENDS), { x: 4, y: 0 });
});

test('words, selected cells and selections on the input', () => {
  const row = screen(40, ['% git commit -m fix/this']);
  const input = inputLine(row, 40, { x: 24, y: 0 }, { x: 2, y: 0 });
  assert.equal(wordFrom(input, 22, -1), 18); // fix/th|is -> fix/|this
  assert.equal(wordFrom(input, 18, -1), 14);
  assert.equal(wordFrom(input, 0, 1), 3);
  assert.equal(wordFrom(input, 3, 1), 10);
  assert.deepEqual(cellsOf(input, 4, 10), { x: 6, y: 0, length: 6 });
  assert.equal(cellsOf(input, 4, 4), null);
  // A selection of "commit" (end exclusive), one over the prompt, one past the end.
  assert.deepEqual(selectedRange(input, { x: 6, y: 0 }, { x: 12, y: 0 }), { from: 4, to: 10 });
  assert.equal(selectedRange(input, { x: 0, y: 0 }, { x: 5, y: 0 }), null);
  assert.equal(selectedRange(input, { x: 20, y: 0 }, { x: 30, y: 0 }), null);
  // Across a wrapped row, with a wide character.
  const wide = screen(6, ['$ ab日', { text: 'cd', wrapped: true }]);
  const w = inputLine(wide, 6, { x: 2, y: 1 }, { x: 2, y: 0 });
  assert.deepEqual(selectedRange(w, { x: 4, y: 0 }, { x: 1, y: 1 }), { from: 2, to: 4 });
  assert.deepEqual(cellsOf(w, 2, 4), { x: 4, y: 0, length: 3 });
  assert.equal(backspaces(3), '\u007f\u007f\u007f');
});
