// shared/status-link.ts: which link the line at the foot of the sidebar may name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOCUSED_LINK_SCRIPT, keyboardOnly, LINK_COMES_MS, LINK_GOES_MS, LinkLine } from '../src/shared/status-link.ts';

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

test('a link is named once the pointer has rested on it, stays a little after it has left, and gives way to the next link at once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said: string[] = [];
  const line = new LinkLine((url) => said.push(url));
  const [a, b] = ['https://example.com/a', 'https://example.com/b'];
  // The pointer passes over a link on its way: nothing is said.
  line.told(a);
  t.mock.timers.tick(LINK_COMES_MS - 1);
  line.told('');
  t.mock.timers.tick(1000);
  assert.deepEqual(said, []);
  // It rests on one.
  line.told(a);
  t.mock.timers.tick(LINK_COMES_MS);
  assert.deepEqual(said, [a]);
  // From one link over the gap to the next: the first is named until the second is.
  line.told('');
  t.mock.timers.tick(LINK_GOES_MS - 1);
  line.told(b);
  assert.deepEqual(said, [a, b]);
  t.mock.timers.tick(1000);
  assert.deepEqual(said, [a, b], 'the first link’s end does not take the second’s name');
  // Off the links and back on the same one: it was never gone.
  line.told('');
  t.mock.timers.tick(LINK_GOES_MS - 1);
  line.told(b);
  t.mock.timers.tick(1000);
  assert.deepEqual(said, [a, b]);
  // And off them for good.
  line.told('');
  t.mock.timers.tick(LINK_GOES_MS);
  assert.deepEqual(said, [a, b, '']);
});

test('a page that is not shown any more names no link, at once, and nothing it had begun comes after', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said: string[] = [];
  const line = new LinkLine((url) => said.push(url));
  line.told('https://example.com/a');
  t.mock.timers.tick(LINK_COMES_MS);
  line.clear();
  assert.deepEqual(said, ['https://example.com/a', '']);
  line.told('https://example.com/b');
  line.clear();
  t.mock.timers.tick(1000);
  assert.deepEqual(said, ['https://example.com/a', '']);
});
