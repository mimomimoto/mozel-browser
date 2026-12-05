// What a page, a board or a terminal hands a conversation is a chip beside the field, sent as a delimited block (or as
// T3's context records) and shown as the same chip in the bubble (src/shared/context-clip.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLIP_KEPT_ELSEWHERE, clip, clipsFromT3, clipsOf, clipsToT3, linesWords, pageLabel, withClips, wordCount } from '../src/shared/context-clip.ts';
import { CONTEXT_PAYLOAD_MAX, shownWords } from '../src/shared/host-context.ts';
import { pastesOf, withPastes } from '../src/shared/agent.ts';

const page = clip('page', pageLabel('Page', 'example.com', 'Front'), 'Front (https://example.com/)\n');
const selection = clip('selection', 'Selection · 4 words · example.com', '> Words to ask about\n\nFrom Front (https://example.com/).');

test('a clip is one line of label and its text without the line ends at its end; labels name the place', () => {
  assert.deepEqual(page, { kind: 'page', label: 'Page · example.com — Front', text: 'Front (https://example.com/)' });
  assert.equal(pageLabel('Page', 'example.com', 'example.com'), 'Page · example.com');
  assert.equal(pageLabel('Page', 'example.com', ''), 'Page · example.com');
  assert.equal(clip('board', 'Board ·\n Plan', 'x').label, 'Board · Plan');
  assert.equal(clip('board', `Board · ${'n'.repeat(400)}`, 'x').label.length, 160);
  assert.equal(wordCount('  Words to\nask about '), 4);
  assert.deepEqual([linesWords('a'), linesWords('a\nb\n')], ['1 line', '2 lines']);
});

test('the words, then each clip in a block the clip cannot close; taken apart again exactly', () => {
  const tricky = clip('element', 'Element · button · example.com', 'The element on Front:\n````html\n<pre>```</pre>\n````');
  const text = withClips('What is this?', [page, selection, tricky]);
  assert.ok(text.startsWith('What is this?\n\nContext from Mozel: Page · example.com — Front\n```mozel-context page\nFront (https://example.com/)\n```\n\n'));
  assert.ok(text.includes('`````mozel-context element\n'));
  assert.deepEqual(clipsOf(text), { words: 'What is this?', clips: [page, selection, tricky] });
  // No words: the clips alone. No clips: the words as they are.
  assert.deepEqual(clipsOf(withClips('', [page])), { words: '', clips: [page] });
  assert.equal(withClips('Hello', []), 'Hello');
  assert.deepEqual(clipsOf('Hello\n\n```\ncode\n```'), { words: 'Hello\n\n```\ncode\n```', clips: [] });
  // A draft keeps its last line end; a kind Mozel does not know stays in the words.
  assert.deepEqual(clipsOf(`${withClips('Hi', [page])}\n`).clips, [page]);
  const unknown = 'Context from Mozel: X\n```mozel-context nothing\nx\n```';
  assert.deepEqual(clipsOf(unknown), { words: unknown, clips: [] });
});

test('clips and pastes stand apart: the pastes are read from the words the clips leave', () => {
  const paste = 'line\n'.repeat(40);
  const text = withClips(withPastes('Look', [paste]), [page]);
  const { words, clips } = clipsOf(text);
  assert.deepEqual(clips, [page]);
  assert.deepEqual(pastesOf(words), { words: 'Look', pastes: [paste.replace(/\n$/, '')] });
});

test('to T3: one record per clip, named by links after the words; T3’s records give the same blocks back', () => {
  const text = withClips('Explain it', [page, selection]);
  const sent = clipsToT3(text);
  assert.equal(sent.records.length, 2);
  assert.deepEqual(sent.records.map((one) => [one.kind, one.label, one.payload]), [
    ['mozel-clip', 'Page · example.com — Front', { text: page.text, clip: 'page' }],
    ['mozel-clip', 'Selection · 4 words · example.com', { text: selection.text, clip: 'selection' }],
  ]);
  assert.match(sent.text, /^Explain it\n\n\[Page · example\.com — Front\]\(t3-context:\/\/v1\/mozel-clip\/page-[0-9a-f]{8}-1-1\) \[Selection · 4 words · example\.com\]\(t3-context:\/\/v1\/mozel-clip\/selection-[0-9a-f]{8}-2-1\)$/);
  assert.equal(clipsFromT3(sent.text, { version: 1, records: sent.records }), text);
  // T3 gave the message back without its records: the chips stay, and say where their content is.
  assert.deepEqual(clipsOf(clipsFromT3(sent.text, undefined)).clips.map((one) => one.text), [CLIP_KEPT_ELSEWHERE, CLIP_KEPT_ELSEWHERE]);
  // Words alone: nothing changes either way; shownWords leaves the blocks as they are.
  assert.deepEqual(clipsToT3('Plain'), { text: 'Plain', records: [] });
  assert.equal(clipsFromT3('Plain', null), 'Plain');
  assert.equal(shownWords(text), text);
});

test('a clip longer than T3 takes in one record goes in parts, and comes back whole', () => {
  const long = clip('board', 'Board · Plan', 'word\n'.repeat(Math.ceil((CONTEXT_PAYLOAD_MAX * 2.5) / 5)));
  const sent = clipsToT3(withClips('', [long]));
  assert.ok(sent.records.length >= 3);
  for (const record of sent.records) assert.ok(JSON.stringify(record.payload).length <= 64_000);
  assert.equal(sent.records[0]!.label, `Board · Plan (1/${sent.records.length})`);
  assert.deepEqual(clipsOf(clipsFromT3(sent.text, { records: sent.records })).clips, [long]);
});
