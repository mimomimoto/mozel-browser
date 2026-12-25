// renderer/lib/turn-window.ts: a long conversation draws its newest turns, and earlier ones when the reader or a jump
// needs them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { earlierStart, oldestMention, startFor, TURNS_SHOWN, windowStart } from '../src/renderer/lib/turn-window.ts';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i}`);

test('a thread of 150 turns draws its newest 40; a short one draws them all', () => {
  assert.equal(TURNS_SHOWN, 40);
  assert.equal(windowStart(ids(150), null), 110);
  assert.equal(windowStart(ids(12), null), 0);
  assert.equal(windowStart([], null), 0);
});

test('a window pinned on a turn keeps it first as turns arrive, and never draws fewer than the newest 40', () => {
  const turns = ids(150);
  assert.equal(windowStart(turns, 't70'), 70);
  assert.equal(windowStart([...turns, 't150', 't151'], 't70'), 70);
  // Pinned on one of the newest 40: the newest 40 are drawn.
  assert.equal(windowStart(turns, 't140'), 110);
  // A pin on a turn that is gone (a rewind): the newest 40.
  assert.equal(windowStart(turns, 'gone'), 110);
});

test('reaching the top draws 40 more; a jump to an older turn draws from it', () => {
  const turns = ids(150);
  assert.equal(earlierStart(turns, 110), 't70');
  assert.equal(earlierStart(turns, 20), 't0');
  assert.equal(earlierStart(turns, 0), null);
  assert.equal(startFor(turns, 110, 't3'), 't3');
  assert.equal(startFor(turns, 110, 't120'), null);
  assert.equal(startFor(turns, 110, 'nope'), null);
});

test('Find draws back to the oldest turn whose words hold what is looked for', () => {
  const thread = {
    turns: ids(5).map((id) => ({ id })),
    entries: [
      { kind: 'user', id: 'u1', turn: 't1', text: 'Where is the Parser?' },
      { kind: 'text', id: 'a3', turn: 't3', text: 'The parser is in src.' },
      { kind: 'tool', id: 'c0', turn: 't0', title: 'parser' },
    ],
  } as unknown as Parameters<typeof oldestMention>[0];
  assert.equal(oldestMention(thread, 'parser'), 't1');
  assert.equal(oldestMention(thread, 'in src'), 't3');
  assert.equal(oldestMention(thread, 'absent'), null);
  assert.equal(oldestMention(thread, ''), null);
});
