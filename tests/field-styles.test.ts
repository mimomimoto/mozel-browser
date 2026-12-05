// How the words in a conversation's field are written (shared/agent.ts `fieldStyles`; docs/decisions/0009): what is
// bold, struck, a link, a heading's words; never inside code; and where a quote of another conversation is from, as a
// thing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldMarks, fieldStyles } from '../src/shared/agent.ts';

const styled = (text: string): string[] => fieldStyles(text, fieldMarks(text)).filter((style) => style.kind !== 'sign').map((style) => `${style.kind}:${text.slice(style.from, style.to)}`);
/** Markdown's own signs, each with the whole of what it marks. */
const signed = (text: string): string[] => fieldStyles(text, fieldMarks(text)).filter((style) => style.kind === 'sign').map((style) => `${text.slice(style.from, style.to)}@${text.slice(style.around!.from, style.around!.to)}`);

test('bold, struck words, links and a heading’s words are found where they are written, the signs left out', () => {
  assert.deepEqual(styled('Make it **fast** and __clear__, not ~~slow~~.'), ['strong:fast', 'strong:clear', 'strike:slow']);
  assert.deepEqual(styled('See [the docs](https://example.com/a) or https://example.com/b.'), ['link:the docs', 'link:https://example.com/b']);
  assert.deepEqual(styled('## The plan\nThen **one** thing'), ['title:The plan', 'strong:one']);
  assert.deepEqual(styled('# 日本語の **見出し**'), ['title:日本語の **見出し**', 'strong:見出し']);
  // Not styles: a lone pair of signs, signs inside a word, a heading sign without words.
  assert.deepEqual(styled('a ** b ** c, snake__case__name, 2*3*4, #nope, ##'), []);
});

test('nothing inside code is styled, and an address inside a link is the link’s', () => {
  assert.deepEqual(styled('Run `**not bold**`\n```\n**nor this**\n```\n**but this**'), ['strong:but this']);
  assert.deepEqual(styled('[x](https://example.com)'), ['link:x']);
});

test('where a quote of another conversation says it is from stands as a thing, as a file does', () => {
  const text = '> It is done.\n\nFrom the conversation “Greet the reader”.\nThen go on.';
  assert.deepEqual(
    fieldMarks(text).map((mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`),
    ['quote:>', 'conversation:From the conversation “Greet the reader”.'],
  );
  assert.deepEqual(fieldMarks('Write: From the conversation “x”. here').filter((mark) => mark.kind === 'conversation'), []);
  // With the conversation's address (read_conversation reads it whole), the line is the same mark.
  const withAddress = '> Done.\n\nFrom the conversation “Greet” (mozel://conversation/0f3c9a2b-1d).';
  assert.deepEqual(fieldMarks(withAddress).filter((mark) => mark.kind === 'conversation').map((mark) => withAddress.slice(mark.from, mark.to)), ['From the conversation “Greet” (mozel://conversation/0f3c9a2b-1d).']);
});

test('italics: one star or underscore on each side, never inside a word or a pair, and bold italics', () => {
  assert.deepEqual(styled('Keep *this* and _that_, not snake_case_name or 2*3*4.'), ['em:this', 'em:that']);
  assert.deepEqual(styled('***both***'), ['strong:*both*', 'em:both']);
  // Between Japanese letters a star marks italics, as CommonMark has it; between Latin letters and digits it stays plain.
  assert.deepEqual(styled('日本語の*斜体*も'), ['em:斜体']);
  assert.deepEqual(styled('a * b * c'), []);
});

test('Markdown’s own signs, each knowing the whole of what it marks (to be drawn quiet while the caret is outside it)', () => {
  assert.deepEqual(signed('Make it **fast**, *now*, ~~slow~~.'), ['**@**fast**', '**@**fast**', '*@*now*', '*@*now*', '~~@~~slow~~', '~~@~~slow~~']);
  assert.deepEqual(signed('## Plan'), ['## @## Plan']);
  assert.deepEqual(signed('See [the docs](https://example.com/a).'), ['[@[the docs](https://example.com/a)', '](https://example.com/a)@[the docs](https://example.com/a)']);
  assert.deepEqual(signed('`**code**`'), []);
});
