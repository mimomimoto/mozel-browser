// A tab that belongs to a favorite or a bookmark (shared/home.ts): it is shown there, and the state keeps the rule
// true whatever is done to the tab or to its place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState } from '../src/main/state.ts';
import { atHome, belongsTo, homeOf, sameHome } from '../src/shared/home.ts';
import type { WebItem } from '../src/shared/ipc.ts';

/** A tab as it is shown and saved (the state puts every tab's place right before that). */
const web = (state: AppState, itemId: string): WebItem => state.snapshot().items[itemId] as WebItem;

test('what both sides ask of a tab: is it at a favorite or a bookmark, and at which', () => {
  const state = AppState.createDefault();
  const tab = state.createWebItem('https://a.example');
  assert.equal(atHome(tab), false);
  assert.equal(atHome(undefined), false);
  assert.equal(atHome(null), false);
  assert.equal(homeOf(tab), null);
  const favorite = state.addFavorite('https://a.example', 'A');
  assert.equal(state.keepItem(tab.id, { favoriteId: favorite.id }), true);
  assert.equal(atHome(web(state, tab.id)), true);
  assert.equal(belongsTo(web(state, tab.id), { favoriteId: favorite.id }), true);
  assert.equal(belongsTo(web(state, tab.id), { bookmarkId: favorite.id }), false);
  assert.equal(belongsTo(null, { favoriteId: favorite.id }), false);
  assert.deepEqual(homeOf(web(state, tab.id)), { favoriteId: favorite.id });
  assert.equal(sameHome({ favoriteId: 'x' }, { favoriteId: 'x' }), true);
  assert.equal(sameHome({ favoriteId: 'x' }, { bookmarkId: 'x' }), false);
  assert.equal(sameHome(null, null), true);
  assert.equal(sameHome(null, { bookmarkId: 'x' }), false);
  // A terminal is never there.
  const term = state.createTerminalItem({ sessionId: 's', presetId: 'shell', cwd: '/', title: 'zsh' });
  assert.equal(atHome(term), false);
  assert.equal(state.keepItem(term.id, { favoriteId: favorite.id }), false);
});

test('a favorite and a bookmark have one tab each in a space; the tab is found there and freed again', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://a.example', 'A');
  const bookmark = state.addBookmark('https://b.example', 'B');
  const one = state.createWebItem('https://a.example');
  const two = state.createWebItem('https://a.example/again');
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  assert.equal(state.keepItem(one.id, { favoriteId: favorite.id }), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id })?.id, one.id);
  // Another tab takes the place: the first is a tab of the list again.
  assert.equal(state.keepItem(two.id, { favoriteId: favorite.id }), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id })?.id, two.id);
  assert.equal(atHome(web(state, one.id)), false);
  // A tab is at one place: put at the bookmark, it has left the favorite.
  assert.equal(state.keepItem(two.id, { bookmarkId: bookmark.id }), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  assert.equal(state.liveItemOf({ bookmarkId: bookmark.id })?.id, two.id);
  assert.deepEqual([web(state, two.id).favoriteId, web(state, two.id).bookmarkId], [null, bookmark.id]);
  // Freed.
  assert.equal(state.keepItem(two.id, null), true);
  assert.equal(state.liveItemOf({ bookmarkId: bookmark.id }), undefined);
  // Nothing that is not there can be a place.
  assert.equal(state.keepItem(one.id, { favoriteId: 'nothing' }), false);
  assert.equal(state.keepItem(one.id, { bookmarkId: 'nothing' }), false);
  assert.equal(atHome(web(state, one.id)), false);
  assert.equal(state.keepItem('nothing', { favoriteId: favorite.id }), false);
});

test('a tab is at its place only while it stands alone: pinned, in a folder, in a split or dropped among the tabs it is a tab of the list', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://a.example', 'A');
  const other = state.createWebItem('https://o.example');
  const make = (): WebItem => {
    const tab = state.createWebItem('https://a.example');
    assert.equal(state.keepItem(tab.id, { favoriteId: favorite.id }), true);
    return tab;
  };
  const pinned = make();
  state.pinItem(pinned.id, true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  assert.equal(atHome(web(state, pinned.id)), false);
  const inFolder = make();
  assert.ok(state.createGroup(inFolder.id));
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  const inSplit = make();
  assert.equal(state.setLayout('columns', [inSplit.id, other.id]), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  assert.equal(atHome(web(state, inSplit.id)), false);
  const dropped = make();
  assert.equal(state.dropMember('item', dropped.id, other.id, true, null, false), true);
  assert.equal(atHome(web(state, dropped.id)), false);
  // And one that is pinned, in a folder or in a split cannot be put there: nothing changes, also not for the tab that is there.
  const there = make();
  assert.equal(state.keepItem(pinned.id, { favoriteId: favorite.id }), false);
  assert.equal(state.keepItem(inFolder.id, { favoriteId: favorite.id }), false);
  assert.equal(state.keepItem(inSplit.id, { favoriteId: favorite.id }), false);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id })?.id, there.id);
});

test('a tab let go on a favorite goes there from its folder, its split or the pinned tabs; what it stood with stays', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://a.example', 'A');
  const here = state.getActiveSpace();
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(() => state.createWebItem('https://a.example').id) as [string, string, string, string];
  const folder = state.createEmptyGroup('Reading');
  const live = (): string | undefined => state.liveItemOf({ favoriteId: favorite.id })?.id;
  state.pinItem(a, true);
  here.order = 'newest';
  assert.equal(state.carryHome(a, { favoriteId: favorite.id }), true);
  assert.deepEqual([live(), state.isPinned(a)], [a, false]);
  state.addToGroup(b, folder.id);
  state.addToGroup(c, folder.id);
  assert.equal(state.carryHome(b, { favoriteId: favorite.id }), true);
  assert.deepEqual([live(), state.groupItemIds(folder.id)], [b, [c]]);
  // A pane of a split in the folder: the other page stays in the folder, and the list keeps its order.
  const split = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: c }, b: { kind: 'leaf', value: d } })!;
  state.addToGroup(split.id, folder.id);
  assert.equal(state.carryHome(d, { favoriteId: favorite.id }), true);
  assert.deepEqual([live(), state.groupItemIds(folder.id), here.splits.length, here.order], [d, [c], 0, 'newest']);
  // A tab of another space is not brought over by it.
  const away = state.createSpace('Away');
  const far = state.createWebItem('https://a.example').id;
  state.pinItem(far, true);
  state.activateSpace(here.id);
  assert.equal(state.carryHome(far, { favoriteId: favorite.id }), false);
  assert.deepEqual([state.isPinned(far), away.itemIds.includes(far), live()], [true, true, d]);
});

test('when its favorite or bookmark goes, or is not this space\'s any more, the tab is a tab of the list', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const work = state.createSpace('Work');
  state.activateSpace(home);
  const favorite = state.addFavorite('https://a.example', 'A');
  const bookmark = state.addBookmark('https://b.example', 'B');
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  state.keepItem(a.id, { favoriteId: favorite.id });
  state.keepItem(b.id, { bookmarkId: bookmark.id });
  // The bookmark moves to another space: its tab stays here, as a tab.
  assert.equal(state.moveBookmarkToSpace(bookmark.id, work.id), true);
  assert.equal(atHome(web(state, b.id)), false);
  // The favorite is kept in every space: the tab is still its own, here, and another space may have one too.
  assert.equal(state.setFavoriteSpace(favorite.id, null), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }, home)?.id, a.id);
  state.activateSpace(work.id);
  const there = state.createWebItem('https://a.example');
  assert.equal(state.keepItem(there.id, { favoriteId: favorite.id }), true);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }, work.id)?.id, there.id);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }, home)?.id, a.id);
  // It becomes that other space's own: here it is no place any more.
  assert.equal(state.setFavoriteSpace(favorite.id, work.id), true);
  assert.equal(atHome(web(state, a.id)), false);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }, work.id)?.id, there.id);
  // Removed: the last one is free too.
  state.removeFavorite(favorite.id);
  assert.equal(atHome(web(state, there.id)), false);
  const again = state.addBookmark('https://c.example', 'C', null, null, undefined, work.id);
  assert.equal(state.keepItem(there.id, { bookmarkId: again.id }), true);
  state.removeBookmark(again.id);
  assert.equal(atHome(web(state, there.id)), false);
});

test('where a tab belongs is saved and read as data: a place that is not there, or two tabs at one, reads as a tab of the list', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://a.example', 'A');
  const tab = state.createWebItem('https://a.example');
  state.keepItem(tab.id, { favoriteId: favorite.id });
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { items: Record<string, Record<string, unknown>>; spaces: Array<{ itemIds: string[] }> };
  assert.equal(saved.items[tab.id]!['favoriteId'], favorite.id);
  const back = AppState.fromPersisted(saved)!;
  assert.equal(back.liveItemOf({ favoriteId: favorite.id })?.id, tab.id);
  // Tampered with: a second tab at the same favorite, a tab at nothing, a tab with a place that is not an id, both places at once.
  const second = { ...saved.items[tab.id]!, id: 'second' };
  const nowhere = { ...saved.items[tab.id]!, id: 'nowhere', favoriteId: 'gone' };
  const odd = { ...saved.items[tab.id]!, id: 'odd', favoriteId: 7, bookmarkId: { id: 'x' } };
  const odder = { ...saved.items[tab.id]!, id: 'odder', favoriteId: 'gone', bookmarkId: 'gone-too' };
  saved.items['second'] = second;
  saved.items['nowhere'] = nowhere;
  saved.items['odd'] = odd;
  saved.items['odder'] = odder;
  saved.spaces[0]!.itemIds.push('second', 'nowhere', 'odd', 'odder');
  const read = AppState.fromPersisted(saved)!;
  assert.equal(read.liveItemOf({ favoriteId: favorite.id })?.id, tab.id);
  for (const id of ['second', 'nowhere', 'odd', 'odder']) assert.equal(atHome(read.getItem(id)), false, id);
});

test('the tabs are walked in the order they are seen: at the favorites, the list, at the bookmarks; a number is a row of the list', () => {
  const state = AppState.createDefault();
  const first = state.addFavorite('https://f1.example', 'F1');
  const second = state.addFavorite('https://f2.example', 'F2');
  const bookmark = state.addBookmark('https://b1.example', 'B1');
  // Made in another order than they are seen in.
  const atBookmark = state.createWebItem('https://b1.example');
  const a = state.createWebItem('https://a.example');
  const atSecond = state.createWebItem('https://f2.example');
  const b = state.createWebItem('https://b.example');
  const atFirst = state.createWebItem('https://f1.example');
  state.keepItem(atBookmark.id, { bookmarkId: bookmark.id });
  state.keepItem(atSecond.id, { favoriteId: second.id });
  state.keepItem(atFirst.id, { favoriteId: first.id });
  assert.deepEqual(state.orderSeen(), { atFavorites: [atFirst.id, atSecond.id], list: [a.id, b.id], atBookmarks: [atBookmark.id] });
  const front = (): string | null => state.getActiveSpace().activeItemId;
  state.activateItem(b.id);
  state.activateItemByOffset(1);
  assert.equal(front(), atBookmark.id);
  state.activateItemByOffset(1);
  assert.equal(front(), atFirst.id);
  state.activateItemByOffset(1);
  assert.equal(front(), atSecond.id);
  state.activateItemByOffset(1);
  assert.equal(front(), a.id);
  state.activateItemByOffset(-1);
  assert.equal(front(), atSecond.id);
  // The first tab and the last are rows of the list, whatever stands before them in the order of their making.
  state.activateItemAt(0);
  assert.equal(front(), a.id);
  state.activateItemAt(-1);
  assert.equal(front(), b.id);
  state.activateItemAt(2);
  assert.equal(front(), b.id);
});

test('a new tab beside one that has no row goes to the end of the list; beside a row, after it', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://f.example', 'F');
  const a = state.createWebItem('https://a.example');
  const kept = state.createWebItem('https://f.example');
  state.keepItem(kept.id, { favoriteId: favorite.id });
  const b = state.createWebItem('https://b.example', { background: true });
  assert.deepEqual(state.orderSeen().list, [a.id, b.id]);
  // The favorite's tab is in front: the new one is the last row.
  assert.equal(state.getActiveSpace().activeItemId, kept.id);
  const made = state.createWebItem('https://new.example');
  assert.deepEqual(state.orderSeen().list, [a.id, b.id, made.id]);
  // A row is in front: the new one stands after it.
  state.activateItem(a.id);
  const beside = state.createWebItem('https://beside.example');
  assert.deepEqual(state.orderSeen().list, [a.id, beside.id, b.id, made.id]);
});

test('after a close: a row hands over to a row; a tab at a favorite hands back to the tab that was in front before it', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://f.example', 'F');
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  // The favorite's tab is made last, so it stands after the rows in the order of their making.
  const kept = state.createWebItem('https://f.example');
  state.keepItem(kept.id, { favoriteId: favorite.id });
  const front = (): string | null => state.getActiveSpace().activeItemId;
  // The last row is closed: the row before it, not the favorite's tab that stands "next".
  state.activateItem(b.id);
  state.closeItem(b.id);
  assert.equal(front(), a.id);
  // The favorite's tab comes to the front from a row and is closed: that row again.
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example', { background: true });
  state.activateItem(c.id);
  state.activateItem(kept.id);
  state.closeItem(kept.id);
  assert.equal(front(), c.id);
  assert.ok(d.id);
  // The row it came from is gone by then: the first row.
  const again = state.createWebItem('https://f.example');
  state.keepItem(again.id, { favoriteId: favorite.id });
  state.activateItem(d.id);
  state.activateItem(again.id);
  state.closeItem(d.id);
  state.closeItem(again.id);
  assert.equal(front(), a.id);
  // Only tabs at favorites are left: closing a row hands over to one of them.
  const only = AppState.createDefault();
  const tile = only.addFavorite('https://f.example', 'F');
  const there = only.createWebItem('https://f.example');
  only.keepItem(there.id, { favoriteId: tile.id });
  const row = only.createWebItem('https://row.example');
  only.closeItem(row.id);
  assert.equal(only.getActiveSpace().activeItemId, there.id);
});

test('a closed tab that is opened again comes back where it was shown: at its favorite, or as a row when that is gone or taken', () => {
  const state = AppState.createDefault();
  const favorite = state.addFavorite('https://f.example', 'F');
  state.createWebItem('https://row.example');
  const kept = state.createWebItem('https://f.example');
  state.keepItem(kept.id, { favoriteId: favorite.id });
  state.closeItem(kept.id);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id }), undefined);
  const back = state.reopenClosed();
  assert.ok(back);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id })?.id, back.id);
  assert.equal(state.orderSeen().list.includes(back.id), false);
  // Closed again; meanwhile another tab took the place: the one that comes back is a row.
  state.closeItem(back.id);
  const other = state.createWebItem('https://f.example');
  state.keepItem(other.id, { favoriteId: favorite.id });
  const second = state.reopenClosed();
  assert.ok(second);
  assert.equal(state.liveItemOf({ favoriteId: favorite.id })?.id, other.id);
  assert.equal(state.orderSeen().list.includes(second.id), true);
  // And when the favorite is gone.
  state.closeItem(other.id);
  state.removeFavorite(favorite.id);
  const third = state.reopenClosed();
  assert.ok(third);
  assert.equal(atHome(web(state, third.id)), false);
});

test('a conversation belongs to a favorite only (a quick chat kept at its tile), never to a bookmark, and only while it stands alone', () => {
  const state = AppState.createDefault();
  const chat = state.createAgentItem({ threadId: 'thread-quick-1', title: 'A quick chat', presetId: 'claude', cwd: '/scratch/a' });
  const address = 'mozel://conversation/thread-quick-1';
  const favorite = state.addFavorite(address, 'A quick chat');
  const bookmark = state.addBookmark(address, 'A quick chat');
  assert.equal(atHome(chat), false);
  // Not to a bookmark: a bookmark's row keeps pages.
  assert.equal(state.keepItem(chat.id, { bookmarkId: bookmark.id }), false);
  assert.equal(state.keepItem(chat.id, { favoriteId: favorite.id }), true);
  const kept = state.snapshot().items[chat.id]!;
  assert.deepEqual([atHome(kept), belongsTo(kept, { favoriteId: favorite.id }), belongsTo(kept, { bookmarkId: favorite.id })], [true, true, false]);
  assert.deepEqual(homeOf(kept as Parameters<typeof homeOf>[0]), { favoriteId: favorite.id });
  assert.equal(state.orderSeen().atFavorites.includes(chat.id), true);
  assert.equal(state.orderSeen().list.includes(chat.id), false);
  // In a folder it is a tab of the list again.
  state.createGroup(chat.id, 'Quick chats');
  assert.equal(atHome(state.snapshot().items[chat.id]), false);
  // Its favorite gone, so is its place.
  state.removeFromGroup(chat.id);
  assert.equal(state.keepItem(chat.id, { favoriteId: favorite.id }), true);
  state.removeFavorite(favorite.id);
  assert.equal(atHome(state.snapshot().items[chat.id]), false);
});
