// What Back and Forward lead to in a tab, and where its page stands, kept over a quit (main/tab-ways.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWays, wayOf, WAY_ENTRIES_MAX } from '../src/main/tab-ways.ts';

const page = (n: number | string) => ({ url: `https://a.example/${n}`, title: `Page ${n}` });

test('a tab’s pages are kept in order with the one it shows, and where it is scrolled to', () => {
  assert.deepEqual(wayOf([page(1), page(2), page(3)], 1, { x: 0, y: 480 }), { entries: [page(1), page(2), page(3)], index: 1, place: { x: 0, y: 480 } });
  // At its top, there is no place to keep; one page at its top is what the state says already.
  assert.equal(wayOf([page(1), page(2)], 0, { x: 0, y: 0 })?.place, null);
  assert.equal(wayOf([page(1)], 0, { x: 0, y: 0 }), null);
  assert.deepEqual(wayOf([page(1)], 0, { x: 0, y: 90 })?.entries, [page(1)]);
});

test('only addresses a tab may open are kept: the rest fall out and the page it shows keeps its place among them', () => {
  const data = { url: 'data:text/html,secret', title: 'x' };
  const blob = { url: 'blob:https://a.example/1', title: 'x' };
  assert.deepEqual(wayOf([data, page(1), blob, page(2)], 3, null), { entries: [page(1), page(2)], index: 1, place: null });
  // It shows one of them: nothing to come back to.
  assert.equal(wayOf([page(1), data], 1, null), null);
  assert.equal(wayOf([page(1), page(2)], 7, null), null);
});

test('of a long list the pages around the one it shows are kept, more behind it than before it', () => {
  const list = Array.from({ length: 100 }, (_, n) => page(n));
  for (const at of [0, 3, 50, 98, 99]) {
    const way = wayOf(list, at, null)!;
    assert.equal(way.entries.length, WAY_ENTRIES_MAX, String(at));
    assert.deepEqual(way.entries[way.index], page(at), String(at));
  }
});

test('the file is read as data: what is no list, no address and no number is left out', () => {
  const raw = {
    version: 1,
    tabs: {
      good: { entries: [page(1), page(2)], index: 1, place: { x: 0, y: 12 } },
      script: { entries: [page(1), { url: 'javascript:alert(1)', title: '' }], index: 1, place: null },
      file: { entries: [{ url: 'file:///etc/passwd', title: '' }, page(2)], index: 1, place: { x: 0, y: 5 } },
      odd: { entries: 'no', index: 0 },
      far: { entries: [page(1), page(2)], index: 0, place: { x: 'a', y: Number.POSITIVE_INFINITY } },
      none: null,
    },
  };
  assert.deepEqual([...readWays(raw)], [
    ['good', { entries: [page(1), page(2)], index: 1, place: { x: 0, y: 12 } }],
    ['file', { entries: [page(2)], index: 0, place: { x: 0, y: 5 } }],
    ['far', { entries: [page(1), page(2)], index: 0, place: null }],
  ]);
  for (const nothing of [null, 'x', [], { tabs: [] }, { tabs: 4 }]) assert.equal(readWays(nothing).size, 0);
});
