// What a program in a terminal may put on the clipboard through OSC 52 (renderer/lib/term-clipboard.ts): a write is
// read out of its base64, a read and anything malformed are nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLIPBOARD_WRITE_MAX, clipboardWrite } from '../src/renderer/lib/term-clipboard.ts';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

test('a write gives its text, whatever clipboard it names (tmux names none)', () => {
  assert.equal(clipboardWrite(`c;${b64('hello')}`), 'hello');
  assert.equal(clipboardWrite(`;${b64('from tmux')}`), 'from tmux');
  assert.equal(clipboardWrite(`pc;${b64('two lines\nhere')}`), 'two lines\nhere');
  assert.equal(clipboardWrite(`c;${b64('日本語のテキスト')}`), '日本語のテキスト');
});

test('a read is never answered, and an empty write changes nothing', () => {
  assert.equal(clipboardWrite('c;?'), null);
  assert.equal(clipboardWrite(';?'), null);
  assert.equal(clipboardWrite('c;'), null);
});

test('what is not a write is nothing: no separator, an unknown clipboard, text that is not base64, too much', () => {
  assert.equal(clipboardWrite(b64('no separator')), null);
  assert.equal(clipboardWrite(`x;${b64('unknown')}`), null);
  assert.equal(clipboardWrite('c;not base64!'), null);
  assert.equal(clipboardWrite(`c;${'A'.repeat(CLIPBOARD_WRITE_MAX + 4)}`), null);
});
