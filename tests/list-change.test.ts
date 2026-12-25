// What of a change a sidebar's list draws (src/renderer/lib/list-facts.ts): nothing, the front and some pages' own rows,
// or the whole list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listChange, pagesChanged } from '../src/renderer/lib/list-facts.ts';
import type { UiState } from '../src/renderer/store.ts';
import type { AppStateSnapshot, Item, Space, WebItem } from '../src/shared/ipc.ts';

const page = (id: string, more: Partial<WebItem> = {}): WebItem => ({
  kind: 'web',
  id,
  url: `https://${id}.test/`,
  title: id,
  favicon: null,
  pinned: false,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  crashed: false,
  error: null,
  audible: false,
  muted: false,
  video: false,
  pip: false,
  zoom: 100,
  asleep: false,
  poppedOut: false,
  customTitle: null,
  pinnedUrl: null,
  favoriteId: null,
  bookmarkId: null,
  agent: null,
  ...more,
});

/** The store keeps a value that did not change (store.ts), so both states hold the same one. */
const NONE: never[] = [];
const DAY = 24 * 3600_000;
const NOON = new Date(2026, 5, 10, 12).getTime();

function state(items: Item[], more: { active?: string; space?: Partial<Space>; snap?: Partial<AppStateSnapshot>; ui?: Partial<UiState> } = {}): UiState {
  const space = { id: 's1', name: 'Home', itemIds: items.map((item) => item.id), activeItemId: more.active ?? items[0]?.id ?? null, splits: [], groups: [], groupOf: {}, order: 'arranged', layout: null, folds: [], ...more.space } as unknown as Space;
  const other = { ...space, id: 's2', name: 'Other', itemIds: [], activeItemId: null } as Space;
  const snapshot = {
    spaces: [space, other],
    activeSpaceId: 's1',
    items: Object.fromEntries(items.map((item) => [item.id, item])),
    favorites: [],
    bookmarks: [],
    collapsedFolders: [],
    lastActive: Object.fromEntries(items.map((item) => [item.id, NOON])),
    ...more.snap,
  };
  return { snapshot, sessions: NONE, threads: NONE, tasks: NONE, panel: null, botPage: null, sidebarVisible: true, ...more.ui } as unknown as UiState;
}
const change = (before: UiState, now: UiState, reading = false, byTime = false): ReturnType<typeof listChange> => listChange(before, now, reading, byTime);

test('a page that says something else of itself is its own row; what no row shows is nothing', () => {
  const before = state([page('a'), page('b')]);
  assert.deepEqual(change(before, state([page('a'), page('b', { title: 'New', favicon: 'data:x', loading: true })])), { front: false, pages: ['b'] });
  assert.deepEqual(change(before, state([page('a', { canGoBack: true, zoom: 125, audible: true, video: true }), page('b')])), { front: false, pages: [] });
  assert.deepEqual(change(before, state([page('a'), page('b')])), { front: false, pages: [] });
});

test('where a page stands is the whole list: pinned, at a favorite, popped out, an agent’s, gone, another', () => {
  const before = state([page('a'), page('b')]);
  for (const more of [{ pinned: true }, { favoriteId: 'f' }, { bookmarkId: 'k' }, { poppedOut: true }, { pip: true }, { agent: { threadId: 't', lent: true } }] satisfies Partial<WebItem>[]) {
    assert.equal(change(before, state([page('a'), page('b', more)])), null, JSON.stringify(more));
  }
  assert.equal(change(before, state([page('a')])), null);
  assert.equal(change(before, state([page('a'), page('c')])), null);
  assert.equal(pagesChanged({ a: page('a') }, { b: page('b') }), null);
});

test('the front moves alone, with the page it wakes; the front of a space that is not open is no part of the list', () => {
  const before = state([page('a'), page('b', { asleep: true })]);
  assert.deepEqual(change(before, state([page('a'), page('b', { loading: true })], { active: 'b' })), { front: true, pages: ['b'] });
  const elsewhere = state([page('a'), page('b', { asleep: true })]);
  elsewhere.snapshot!.spaces[1] = { ...elsewhere.snapshot!.spaces[1]!, activeItemId: 'z' };
  assert.deepEqual(change(before, elsewhere), { front: false, pages: [] });
});

test('a list narrowed by words reads every page', () => {
  const before = state([page('a'), page('b')]);
  assert.equal(change(before, state([page('a'), page('b', { title: 'New' })]), true), null);
  assert.equal(change(before, state([page('a'), page('b', { audible: true })]), true), null);
  assert.deepEqual(change(before, state([page('a'), page('b')], { active: 'b' }), true), { front: true, pages: [] });
});

test('when a tab was last in front counts for an order by time, and for a tray that dates it by that', () => {
  const items = [page('a'), page('b')];
  const before = state(items);
  const tomorrow = { lastActive: { a: NOON, b: NOON + DAY } };
  assert.deepEqual(change(before, state(items, { snap: { lastActive: { a: NOON, b: NOON + 1000 } } })), { front: false, pages: [] });
  assert.equal(change(before, state(items, { snap: { lastActive: { a: NOON, b: NOON + 1000 } } }), false, true), null);
  assert.deepEqual(change(before, state(items, { snap: tomorrow })), { front: false, pages: [] });
  const tray = (landed?: Record<string, number>): Partial<Space> => ({ groups: [{ id: 'g', name: 'P', collapsed: false, colour: null, root: null, favoriteId: null, tray: '/p', ...(landed ? { landed } : {}) }], groupOf: { b: 'g' } }) as unknown as Partial<Space>;
  assert.equal(change(state(items, { space: tray() }), state(items, { space: tray(), snap: tomorrow })), null);
  assert.deepEqual(change(state(items, { space: tray({ b: NOON }) }), state(items, { space: tray({ b: NOON }), snap: tomorrow })), { front: false, pages: [] });
});

test('the window’s own shape and its panels are not the list’s, but the bot whose page is open is', () => {
  const items = [page('a')];
  const before = state(items);
  assert.deepEqual(change(before, state(items, { ui: { sidebarVisible: false, panel: 'settings' } })), { front: false, pages: [] });
  assert.deepEqual(change(before, state(items, { ui: { botPage: { kind: 'bot', id: 'b1' } } })), { front: false, pages: [] });
  assert.equal(change(before, state(items, { ui: { panel: 'bot', botPage: { kind: 'bot', id: 'b1' } } })), null);
  assert.equal(change(before, state(items, { ui: { tasks: [{ id: 't' }] as unknown as UiState['tasks'] } })), null);
  assert.equal(change(before, state(items, { snap: { collapsedFolders: ['Work'] } })), null);
});
