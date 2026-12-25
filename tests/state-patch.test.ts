// The state as main tells it: what changed, on top of what (src/shared/state-patch.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppStateSnapshot } from '../src/shared/ipc.ts';
import { changedState, copyData, StateFeed, stateChange, type StatePatch } from '../src/shared/state-patch.ts';

const state = (items: Record<string, unknown>, more: Record<string, unknown> = {}): AppStateSnapshot =>
  ({ spaces: [{ id: 's', activeItemId: 'a' }], activeSpaceId: 's', items, favorites: [], bookmarks: [{ id: 'k', favicon: 'data:k' }], collapsedFolders: [], lastActive: {}, ...more }) as unknown as AppStateSnapshot;

test('a change names the tabs and the parts that differ, and makes the one state of the other', () => {
  const was = state({ a: { id: 'a', title: 'A' }, b: { id: 'b', title: 'B' }, c: { id: 'c' } }, { elsewhere: ['z'] });
  const now = state({ a: { id: 'a', title: 'A' }, b: { id: 'b', title: 'B2' }, d: { id: 'd' } }, { activeSpaceId: 't' });
  const change = stateChange(was, now)!;
  assert.deepEqual(change, { items: { b: { id: 'b', title: 'B2' }, d: { id: 'd' }, c: null }, parts: { activeSpaceId: 't', elsewhere: null } });
  const made = changedState(was, change);
  assert.deepEqual(made, now);
  // What did not change is the very value it was.
  assert.equal(made.items['a'], was.items['a']);
  assert.equal(made.bookmarks, was.bookmarks);
  assert.equal(made.spaces, was.spaces);
  assert.equal(stateChange(made, now), null);
});

test('a change of the parts alone keeps the tabs, one of the tabs alone the parts', () => {
  const was = state({ a: { id: 'a' } });
  assert.equal(changedState(was, stateChange(was, state({ a: { id: 'a' } }, { activeSpaceId: 't' }))!).items, was.items);
  assert.equal(changedState(was, stateChange(was, state({ a: { id: 'a', loading: true } }))!).lastActive, was.lastActive);
});

test('a copy is not changed by what happens to what it was made of', () => {
  const live = { items: { a: { pageChat: { open: false }, list: [{ n: 1 }] } } };
  const copy = copyData(live);
  live.items.a.pageChat.open = true;
  live.items.a.list[0]!.n = 2;
  assert.deepEqual(copy, { items: { a: { pageChat: { open: false }, list: [{ n: 1 }] } } });
});

/** Main as a page meets it: numbered states, told as changes. */
function main(): { get: () => AppStateSnapshot; set: (title: string) => StatePatch; asked: () => number } {
  let rev = 1;
  let asked = 0;
  let now = state({ a: { id: 'a', title: '1' } });
  return {
    get: () => ((asked += 1), { ...now, rev }),
    set: (title) => {
      const next = state({ a: { id: 'a', title } });
      const change = stateChange(now, next)!;
      now = next;
      rev += 1;
      return { ...change, on: rev - 1, rev };
    },
    asked: () => asked,
  };
}
const titleOf = (one: AppStateSnapshot): string => (one.items['a'] as unknown as { title: string }).title;

test('a page asks once and follows; a change that overtakes the answer waits for it, one it holds already is left out', async () => {
  const app = main();
  const told: string[] = [];
  let answer: (state: AppStateSnapshot) => void = () => undefined;
  const feed = new StateFeed(() => new Promise((resolve) => (answer = resolve)), (one) => told.push(titleOf(one)));
  const started = feed.start();
  const early = app.set('2');
  const whole = app.get();
  const after = app.set('3');
  // Both come before the answer, in the wrong order at that.
  feed.take(after);
  feed.take(early);
  answer(whole);
  const first = await started;
  assert.equal(titleOf(first), '3');
  assert.equal('rev' in first, false);
  assert.deepEqual(told, []);
  feed.take(early);
  assert.deepEqual(told, []);
  feed.take(app.set('4'));
  assert.deepEqual(told, ['4']);
  assert.equal(app.asked(), 1);
});

test('a page that missed a change asks for the whole state again, once, and goes on', async () => {
  const app = main();
  const told: string[] = [];
  const feed = new StateFeed(() => Promise.resolve(app.get()), (one) => told.push(titleOf(one)));
  await feed.start();
  app.set('lost');
  feed.take(app.set('3'));
  feed.take(app.set('4'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(told, ['4']);
  assert.equal(app.asked(), 2);
  feed.take(app.set('5'));
  assert.deepEqual(told, ['4', '5']);
});
