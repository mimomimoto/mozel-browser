// The words of a notification about a conversation (shared/notify-words.ts): a plain line, never JSON or Markdown as it
// came.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attentionNote, plainLines } from '../src/shared/notify-words.ts';

const first = (said: string): string => plainLines(said)[0] ?? '';

test('Markdown comes as plain words: headings, lists, emphasis, code and links lose their marks', () => {
  assert.equal(first('## Done\nMore'), 'Done');
  assert.equal(first('- **Fixed** the `scroll` in [conversation.ts](src/x.ts)'), 'Fixed the scroll in conversation.ts');
  assert.equal(first('```ts\nconst a = 1;\n```\nThe tests pass.'), 'The tests pass.');
  assert.equal(first('> quoted\n'), 'quoted');
});

test('JSON gives its sentence, or nothing', () => {
  assert.equal(first('{"title":"Fix the palette","tags":["a"]}'), 'Fix the palette');
  assert.equal(first('[{"summary":"Two files changed"}]'), 'Two files changed');
  assert.equal(first('{"a":1,"b":[2,3]}'), '');
  assert.equal(first('{ not json'), '');
  assert.equal(first('{\n  "x": 1\n}'), '');
});

test('a notification says which project and which agent need you, and what they wait on, never a line of output', () => {
  assert.deepEqual(attentionNote('request', { cwd: '/home/me/code/shoreline-site', presetId: 't3', driver: 'claude', ask: 'permission', title: 'Update harbor-ui' }), { title: 'shoreline-site · Claude Code', body: 'Waits for your approval · Update harbor-ui' });
  assert.deepEqual(attentionNote('request', { cwd: '/w/tide-api/', presetId: 'codex', driver: 'codex', ask: 'question', title: '' }), { title: 'tide-api · Codex', body: 'Has a question for you' });
  assert.deepEqual(attentionNote('request', { cwd: '/w/a', presetId: 'opencode', driver: 'acp', ask: 'plan', title: 'Plan' }).body, 'Has a plan for you to approve · Plan');
  assert.deepEqual(attentionNote('request', { cwd: '/w/a', driver: 'acp', ask: 'secret', title: 'x' }), { title: 'a · Agent', body: 'Waits for you · x' });
  assert.equal(attentionNote('failed', { cwd: '', driver: 'claude', title: 'Fix' }).title, 'No project · Claude Code');
  assert.equal(attentionNote('failed', { cwd: '/w/a', driver: 'claude', title: 'Fix' }).body, 'Stopped and needs you · Fix');
  assert.equal(attentionNote('done', { cwd: '/w/a', driver: 'claude', title: 'Fix' }).body, 'Finished · Fix');
});

test('plainLines: every readable line without Markdown, the last for the conversation strip', () => {
  const said = '## Done\n\n```sh\nnpm test\n```\n\n| a | b |\n\nOpened the **draft** [pull request](https://example.com/pr/12) for `fix/strip`.';
  assert.deepEqual(plainLines(said), ['Done', 'Opened the draft pull request for fix/strip.']);
  assert.deepEqual(plainLines(''), []);
  // Uncut: the strip's own box cuts it with an ellipsis.
  assert.equal(plainLines('x'.repeat(200))[0]!.length, 200);
});
