// shared/status-link.ts: which link the line at the foot of the sidebar may name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOCUSED_LINK_SCRIPT, keyboardOnly } from '../src/shared/status-link.ts';

test('a target that is only the link with the keyboard is not named; the link under the pointer is, and so is anything the page does not answer for', () => {
  const link = 'https://example.com/chat/1';
  // The link has the keyboard and the pointer is elsewhere.
  assert.equal(keyboardOnly(link, [link, false]), true);
  // The pointer is on it (whether or not it has the keyboard too).
  assert.equal(keyboardOnly(link, [link, true]), false);
  // Another link has the keyboard: the target is what the pointer is on.
  assert.equal(keyboardOnly(link, ['https://example.com/other', false]), false);
  // No link has the keyboard (a link inside a frame, a button, the body), or the page gave no answer.
  assert.equal(keyboardOnly(link, null), false);
  assert.equal(keyboardOnly(link, undefined), false);
  // Read as data: anything that is not the pair says nothing.
  for (const odd of ['text', 7, {}, [], [link], [link, 'false'], [link, 0], [link, false, false]]) assert.equal(keyboardOnly(link, odd), false);
  // The question is one expression and reads nothing but the document's own focus and hover.
  assert.match(FOCUSED_LINK_SCRIPT, /^\(\(\) => \{.*\}\)\(\)$/s);
  assert.doesNotMatch(FOCUSED_LINK_SCRIPT, /fetch|XMLHttpRequest|postMessage|localStorage|cookie/);
});
