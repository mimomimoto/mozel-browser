// The words of a notification about a conversation (shared/notify-words.ts): a plain line, never JSON or Markdown as it
// came.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attentionWords, plainLine, plainLines } from '../src/shared/notify-words.ts';

test('Markdown comes as plain words: headings, lists, emphasis, code and links lose their marks', () => {
  assert.equal(plainLine('## Done\nMore'), 'Done');
  assert.equal(plainLine('- **Fixed** the `scroll` in [conversation.ts](src/x.ts)'), 'Fixed the scroll in conversation.ts');
  assert.equal(plainLine('```ts\nconst a = 1;\n```\nThe tests pass.'), 'The tests pass.');
  assert.equal(plainLine('> quoted\n'), 'quoted');
});

test('JSON gives its sentence, or nothing', () => {
  assert.equal(plainLine('{"title":"Fix the palette","tags":["a"]}'), 'Fix the palette');
  assert.equal(plainLine('[{"summary":"Two files changed"}]'), 'Two files changed');
  assert.equal(plainLine('{"a":1,"b":[2,3]}'), '');
  assert.equal(plainLine('{ not json'), '');
  assert.equal(plainLine('{\n  "x": 1\n}'), '');
});

test('a long line is cut with an ellipsis, and the head says what happened', () => {
  const long = plainLine('word '.repeat(60));
  assert.ok(long.length <= 90 && long.endsWith('…'));
  assert.equal(attentionWords('done', { said: '## All set\nmore' }), 'Finished: All set');
  assert.equal(attentionWords('done', { said: '{"a":1}' }), 'Finished');
  assert.equal(attentionWords('request', { ask: 'Run npm test?' }), 'Asks you: Run npm test?');
  assert.equal(attentionWords('failed', { failed: null }), 'Stopped');
});

test('plainLines: every readable line without Markdown, the last for the conversation strip', () => {
  const said = '## Done\n\n```sh\nnpm test\n```\n\n| a | b |\n\nOpened the **draft** [pull request](https://example.com/pr/12) for `fix/strip`.';
  assert.deepEqual(plainLines(said), ['Done', 'Opened the draft pull request for fix/strip.']);
  assert.deepEqual(plainLines(''), []);
  // Uncut: the strip's own box cuts it with an ellipsis.
  assert.equal(plainLines('x'.repeat(200))[0]!.length, 200);
});
