import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldMarks } from '../src/shared/agent.ts';
import { markdownKey, type MarkdownEdit } from '../src/shared/compose.ts';

/** The field after an edit, with its caret (or what is chosen) shown as | (or [ and ]). */
function after(text: string, start: number, end: number, key: 'Enter' | 'Tab', shift: boolean): string | null {
  const edit: MarkdownEdit | null = markdownKey(text, start, end, key, shift);
  if (!edit) return null;
  const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  if (edit.selectFrom === edit.selectTo) return `${next.slice(0, edit.selectFrom)}|${next.slice(edit.selectFrom)}`;
  return `${next.slice(0, edit.selectFrom)}[${next.slice(edit.selectFrom, edit.selectTo)}]${next.slice(edit.selectTo)}`;
}
const end = (text: string, key: 'Enter' | 'Tab', shift: boolean) => after(text, text.length, text.length, key, shift);

test('Shift and Return go on with a list or a quote: the next number, an empty box; an empty item goes out, then away', () => {
  assert.equal(end('- one', 'Enter', true), '- one\n- |');
  assert.equal(end('* one', 'Enter', true), '* one\n* |');
  assert.equal(end('1. first', 'Enter', true), '1. first\n2. |');
  assert.equal(end('9) ninth', 'Enter', true), '9) ninth\n10) |');
  assert.equal(end('- [x] done', 'Enter', true), '- [x] done\n- [ ] |');
  assert.equal(end('  - nested', 'Enter', true), '  - nested\n  - |');
  assert.equal(end('> said', 'Enter', true), '> said\n> |');
  // An empty item: out one level, then out of the list.
  assert.equal(end('- one\n  - ', 'Enter', true), '- one\n- |');
  assert.equal(end('- one\n- ', 'Enter', true), '- one\n|');
  assert.equal(end('> said\n> ', 'Enter', true), '> said\n|');
  // Not a list: the field's own new line.
  assert.equal(end('plain words', 'Enter', true), null);
  // Return alone in a list sends, as anywhere outside a block.
  assert.equal(end('- one', 'Enter', false), null);
});

test('Return after a fence opens a block below it; inside, a new line at the indentation; on the closing fence, it sends', () => {
  assert.equal(end('```', 'Enter', false), '```\n|\n```');
  assert.equal(end('Look:\n```ts', 'Enter', false), 'Look:\n```ts\n|\n```');
  assert.equal(end('```\nconst a = 1;', 'Enter', false), '```\nconst a = 1;\n|');
  assert.equal(end('```\nif (a) {\n    go();', 'Enter', false), '```\nif (a) {\n    go();\n    |');
  assert.equal(end('```\nx\n```', 'Enter', false), null);
  // A fence with words after it is no opener; Shift and Return in a block is the field's own.
  assert.equal(end('``` and more', 'Enter', false), null);
  assert.equal(end('```\n- item', 'Enter', true), null);
});

test('Tab nests a list item and Shift and Tab moves it out; in a block they indent the lines chosen; elsewhere Tab is the field’s', () => {
  assert.equal(end('- one\n- two', 'Tab', false), '- one\n  - two|');
  assert.equal(end('- one\n  - two', 'Tab', true), '- one\n- two|');
  assert.equal(end('- one', 'Tab', true), null);
  assert.equal(end('words', 'Tab', false), null);
  const block = '```\na\nb\n```';
  assert.equal(after(block, 4, 7, 'Tab', false), '```\n[  a\n  b]\n```');
  assert.equal(after('```\n  a\n  b\n```', 4, 11, 'Tab', true), '```\n[a\nb]\n```');
});

test('the signs of Markdown at the start of a line get a ground of their own: a heading’s, a quote’s, a list item’s and its box', () => {
  const text = '# Plan\n> said before\n- one\n2. two\n- [ ] three\n```\n- not a list in a block\n```';
  const marks = fieldMarks(text).map((mark) => [mark.kind, text.slice(mark.from, mark.to)]);
  assert.deepEqual(marks, [
    ['heading', '#'],
    ['quote', '>'],
    ['bullet', '-'],
    ['bullet', '2.'],
    ['bullet', '- [ ]'],
    ['fence', '```\n- not a list in a block\n```'],
  ]);
});
