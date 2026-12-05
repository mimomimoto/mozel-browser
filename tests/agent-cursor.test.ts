// The agent's cursor: its colours are the team hues, agents that drive at once are told apart, what a page measured
// becomes the layer's pixels, the words of the bar and the cursor's label, and a tab the user took over stays driven
// (paused) until it is handed back.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CURSOR_HUES, cursorColour, cursorName, distinctTones, driveWords, middleOf, rectOf, TAKEN_OVER, toneIndex } from '../src/shared/agent-cursor.ts';
import { Driving } from '../src/main/driving.ts';
import { HUES } from '../src/renderer/lib/team-hue.ts';

test('the cursor wears the eight team hues, the same as the sidebar’s marks and the tokens', () => {
  assert.deepEqual(CURSOR_HUES, HUES.map(({ night, day }) => ({ night, day })));
  const tokens = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
  for (const [index, hue] of CURSOR_HUES.entries()) {
    assert.ok(tokens.includes(`--team-${index}: ${hue.night};`), `--team-${index} by night`);
    assert.ok(tokens.includes(`--team-${index}: ${hue.day};`), `--team-${index} by day`);
  }
  // A team's mark when the window gave one (a child wears its lead's), else one of the first four from the id, stable.
  assert.equal(cursorColour(2, 't3-a', true), '#ac78e3');
  assert.equal(cursorColour(2, 't3-a', false), '#733ea4');
  assert.equal(cursorColour(10, 't3-a', true), CURSOR_HUES[2]!.night);
  const free = toneIndex(null, 't3-some-thread');
  assert.ok(free >= 0 && free < 4);
  assert.equal(toneIndex(undefined, 't3-some-thread'), free);
});

test('agents that drive at once are told apart: each keeps its own hue unless one before it holds it', () => {
  const tones = distinctTones([
    { threadId: 'a', tone: 1 },
    { threadId: 'b', tone: 1 },
    { threadId: 'c', tone: 0 },
    { threadId: 'a', tone: 1 },
  ]);
  assert.deepEqual([...tones], [['a', 1], ['b', 0], ['c', 2]]);
  // Eight at most are apart; a ninth keeps its own.
  const nine = distinctTones(Array.from({ length: 9 }, (_, i) => ({ threadId: `t${i}`, tone: 0 })));
  assert.equal(new Set([...nine.values()].slice(0, 8)).size, 8);
  assert.equal(nine.get('t8'), 0);
});

test('what the page measured becomes the layer’s pixels (times the page’s zoom); anything else is nothing', () => {
  assert.deepEqual(rectOf({ x: 10.4, y: 20.6, width: 100, height: 30 }, 1.25), { x: 13, y: 26, width: 125, height: 38 });
  assert.deepEqual(middleOf({ x: 10, y: 20, width: 100, height: 31 }), { x: 60, y: 36 });
  for (const bad of [null, 'x', { x: 1, y: 2, width: -1, height: 3 }, { x: Number.NaN, y: 0, width: 1, height: 1 }]) assert.equal(rectOf(bad, 1), null);
  assert.deepEqual(rectOf({ x: 1, y: 2, width: 3, height: 4 }, 0), { x: 1, y: 2, width: 3, height: 4 });
});

test('the bar and the label in words: who uses the page, who took it over, short enough for a pill', () => {
  assert.equal(driveWords('Claude', false), 'Claude is using this page');
  assert.equal(driveWords('Codex', true), 'You took over from Codex');
  assert.equal(driveWords('', false), 'An agent is using this page');
  assert.equal(cursorName('Claude', 'Fix login'), 'Claude · Fix login');
  assert.equal(cursorName('', ''), 'Agent');
  const long = cursorName('Claude', 'A very long conversation title that goes on');
  assert.ok(long.length <= 32 && long.endsWith('…'));
  assert.match(TAKEN_OVER, /^The user took over this tab in Mozel/);
});

test('a tab the user took over stays driven, paused, past the seconds a tool keeps it, until it is handed back or taken back', () => {
  let now = 1_000_000;
  const lent = new Set(['tab-1']);
  const taken = new Set<string>();
  const told: string[] = [];
  const driving = new Driving({ lent: (itemId) => lent.has(itemId), workingSince: () => null, takenOver: (itemId) => taken.has(itemId), changed: (list) => told.push(JSON.stringify(list)), now: () => now });
  driving.note('tab-1', 't3-a');
  assert.deepEqual(driving.list(), [{ itemId: 'tab-1', threadId: 't3-a' }]);
  taken.add('tab-1');
  driving.check();
  assert.deepEqual(driving.list(), [{ itemId: 'tab-1', threadId: 't3-a', paused: true }]);
  now += 60_000;
  assert.deepEqual(driving.list(), [{ itemId: 'tab-1', threadId: 't3-a', paused: true }]);
  // Handed back, it is driven again only as long as its agent's tools keep it so.
  taken.delete('tab-1');
  assert.deepEqual(driving.list(), []);
  // Taken back (the lend ends): not driven, paused or not.
  driving.note('tab-1', 't3-a');
  taken.add('tab-1');
  lent.delete('tab-1');
  assert.deepEqual(driving.list(), []);
  driving.stop();
  assert.ok(told.length >= 2);
});
