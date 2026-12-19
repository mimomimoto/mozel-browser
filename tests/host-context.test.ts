// What Mozel tells a board's or a page's agent beside the user's words, and what the user's bubble shows
// (shared/host-context.ts): the context rides as T3's structured records named by links; the bubble shows the typed
// words alone, also for messages sent with the context in the text and through every host's reading.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent } from '../src/shared/agent.ts';
import { BOARD_CHAT_INSTRUCTIONS, boardDigest, boardMessageBefore } from '../src/shared/board-ai.ts';
import type { Board } from '../src/shared/board.ts';
import { CONTEXT_HREF, CONTEXT_PAYLOAD_MAX, MOZEL_CONTEXT, shownWords, withHiddenContext } from '../src/shared/host-context.ts';
import { PAGE_CHAT_INSTRUCTIONS, pageMessageBefore } from '../src/shared/page-chat.ts';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { streamOf } from './t3-fixtures.ts';

const board: Board = {
  items: [
    { id: 'api', kind: 'box', text: 'API Server', colour: 'blue', x: 0, y: 0, w: 160, h: 80 },
    { id: 'etcd', kind: 'box', text: 'etcd', colour: 'yellow', x: 240, y: 0, w: 160, h: 80 },
    { id: 'a1', kind: 'arrow', from: { shape: 'api' }, to: { shape: 'etcd' }, text: 'read/write', colour: 'plain' },
  ],
};
const WORDS = 'kubernetes の cluster構成図書いて';

test('the board goes as one record of T3’s, named by a link before the words; the words stay as typed', () => {
  const before = boardMessageBefore('Cluster', boardDigest(board), true);
  const message = withHiddenContext(WORDS, MOZEL_CONTEXT.board, 'Board “Cluster”', before.trimEnd());
  assert.ok(message.context);
  assert.equal(message.context.version, 1);
  assert.equal(message.context.records.length, 1);
  const [record] = message.context.records;
  assert.equal(record!.kind, 'mozel-board');
  assert.equal(record!.label, 'Board “Cluster”');
  assert.match(record!.contextId, /^board-[0-9a-f]{8}-1$/);
  assert.ok(record!.payload.text.startsWith(BOARD_CHAT_INSTRUCTIONS));
  assert.ok(record!.payload.text.includes('"id":"etcd"'));
  assert.equal(message.text, `[Board “Cluster”](${CONTEXT_HREF}mozel-board/${record!.contextId})\n\n${WORDS}`);
  // Nothing of the board in the text the bubble is made from.
  assert.ok(!message.text.includes(BOARD_CHAT_INSTRUCTIONS));
  assert.ok(!message.text.includes('mozel-board": 1'));
  assert.equal(shownWords(message.text), WORDS);
});

test('nothing to tell: the words alone, no context', () => {
  assert.deepEqual(withHiddenContext('And again?', MOZEL_CONTEXT.board, 'Board “X”', ''), { text: 'And again?', context: null });
});

test('a long context is cut into records under T3’s limit, each named; together they are the whole', () => {
  const long = Array.from({ length: 4000 }, (_, n) => `- [note n${n}] "quoted" words of line ${n} ${'x'.repeat(30)}`).join('\n');
  const message = withHiddenContext('Look', MOZEL_CONTEXT.page, 'Page “Long”', long);
  const records = message.context!.records;
  assert.ok(records.length > 1);
  for (const record of records) assert.ok(JSON.stringify(record.payload).length <= 64_000 && JSON.stringify(record.payload).length <= CONTEXT_PAYLOAD_MAX);
  assert.equal(records.map((record) => record.payload.text).join(''), long);
  assert.equal(new Set(records.map((record) => record.contextId)).size, records.length);
  assert.equal(records[0]!.label, `Page “Long” (1/${records.length})`);
  assert.equal(shownWords(message.text), 'Look');
});

test('a label T3 keeps: brackets and line breaks go, 200 characters at most', () => {
  const message = withHiddenContext('Hi', MOZEL_CONTEXT.page, `Page “a [b] \\ c\n${'d'.repeat(300)}”`, 'ctx');
  const label = message.context!.records[0]!.label;
  assert.ok(!/[[\]\\\n]/.test(label));
  assert.ok(label.length <= 200);
  assert.equal(shownWords(message.text), 'Hi');
});

test('the bubble of a message sent before the change: the board’s words taken off its front (first, changed), the user’s words kept', () => {
  const digest = boardDigest(board);
  assert.equal(shownWords(`${boardMessageBefore('Cluster', digest, true)}${WORDS}`), WORDS);
  assert.equal(shownWords(`${boardMessageBefore('Cluster', digest, false)}What about money?`), 'What about money?');
  assert.equal(shownWords(`${boardMessageBefore('Cluster', null, true)}Hello`), 'Hello');
  // The instructions as older builds wrote them into the text: still hidden from the bubble.
  const older = 'You brainstorm with the user on a whiteboard in Mozel, in a panel beside it. Positions are points on a grid of 8. Draw only when the user asks for it or agrees to it; never when they only ask a question.';
  assert.equal(shownWords(`${older}\n\nThe board “Cluster”:\n\n${digest}\n\n${WORDS}`), WORDS);
  // The user's own words that only look like it stay.
  assert.equal(shownWords('The board “is” fine, thanks'), 'The board “is” fine, thanks');
  assert.equal(shownWords('Plain words'), 'Plain words');
});

test('the bubble of a page message sent before the change: instructions, the page’s line and the selection taken off', () => {
  const page = { title: 'The Long Article', url: 'https://example.com/a', selection: '' };
  assert.equal(shownWords(`${pageMessageBefore(page, true, true)}What is the word?`), 'What is the word?');
  assert.equal(shownWords(`${pageMessageBefore(page, false, true)}And this one?`), 'And this one?');
  const selected = pageMessageBefore({ ...page, selection: 'quinces and ```pears```' }, false, false);
  assert.equal(shownWords(`${selected}Explain the selection.`), 'Explain the selection.');
  assert.equal(shownWords(`${pageMessageBefore({ ...page, selection: 'pick' }, true, true)}Why?`), 'Why?');
  assert.ok(PAGE_CHAT_INSTRUCTIONS.length > 0);
});

test('another kind’s context link (T3’s own chips) stays in the words', () => {
  const text = `See [notes.md](${CONTEXT_HREF}mention/m1) please`;
  assert.equal(shownWords(text), text);
});

test('T3’s reading of a user message: the bubble gets the typed words, not the link or the context', () => {
  const t3 = new T3Thread();
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  for (const value of values) {
    if (value['kind'] === 'snapshot') t3.snapshot(value['projection'], Number(value['snapshotSequence']));
    else t3.take(value);
  }
  const last = values.filter((one) => one['kind'] === 'event').at(-1) as { sequence: number; event: Record<string, unknown> };
  const sent = withHiddenContext(WORDS, MOZEL_CONTEXT.board, 'Board “Cluster”', boardMessageBefore('Cluster', boardDigest(board), true).trimEnd());
  const events: AgentEvent[] = t3.take({
    kind: 'event',
    sequence: last.sequence + 1,
    event: { ...last.event, type: 'turn-item.updated', payload: { threadId: last.event['threadId'], runId: last.event['runId'], parentItemId: null, id: 'turn-item:u-board', type: 'user_message', messageId: 'message-board-1', text: sent.text, status: 'completed' } },
  });
  const said = events.flatMap((event) => (event.type === 'user' ? [event.text] : []));
  assert.deepEqual(said, [WORDS]);
});
