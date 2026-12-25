// The sweep of untouched tabs (Settings › archive after hours) and what it never takes: a tab open at a favorite or a
// bookmark, a tab in any folder (a project's tray or folder, a user folder) and a tab in a split.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { fromPreset } from '../src/shared/layout.ts';
import type { WebItem } from '../src/shared/ipc.ts';

const HOUR = 60 * 60_000;

test('the sweep takes a loose page and leaves the pages of favorites, bookmarks, folders and splits', () => {
  const state = AppState.createDefault();
  const now = Date.now();
  const loose = state.createWebItem('https://loose.example');
  const atBookmark = state.createWebItem('https://bookmark.example');
  const bookmark = state.addBookmark('https://bookmark.example', 'Kept');
  assert.equal(state.keepItem(atBookmark.id, { bookmarkId: bookmark.id }), true);
  const atFavorite = state.createWebItem('https://favorite.example');
  const favorite = state.addFavorite('https://favorite.example', 'Fav');
  assert.equal(state.keepItem(atFavorite.id, { favoriteId: favorite.id }), true);
  const inFolder = state.createWebItem('https://folder.example');
  assert.ok(state.createGroup(inFolder.id, 'Reading'));
  const inProject = state.createWebItem('https://project.example');
  state.addToGroup(inProject.id, state.projectGroup('/work/atlas', 'atlas').id);
  const split1 = state.createWebItem('https://split-1.example');
  const split2 = state.createWebItem('https://split-2.example');
  assert.ok(state.createSplitFromTree(fromPreset('columns', [split1.id, split2.id])!));
  const front = state.createWebItem('https://front.example');
  state.activateItem(front.id);
  // Not shown in any layout: the split is not the one in front.
  assert.equal(state.getActiveSpace().layout, null);
  // Nothing is old yet: the clock starts now.
  assert.deepEqual(state.archiveStale(HOUR, now), []);
  const moved = state.archiveStale(HOUR, now + 2 * HOUR);
  assert.deepEqual(moved.map((tab) => tab.url), ['https://loose.example']);
  assert.equal(state.getItem(loose.id), undefined);
  for (const kept of [atBookmark, atFavorite, inFolder, inProject, split1, split2, front]) assert.ok(state.getItem(kept.id), `${kept.url} stays`);
  // The sweep never touches bookmarks and favorites themselves.
  assert.equal(state.listBookmarks().length, 1);
  assert.equal(state.listFavorites().length, 1);
});

test('the sweep leaves a page something goes on in: one that plays, in a window of its own, in picture in picture, an agent’s at work', () => {
  const state = AppState.createDefault();
  const now = Date.now();
  const uses: Array<Partial<WebItem>> = [{ audible: true }, { poppedOut: true }, { pip: true }, { agent: { threadId: 't', lent: true } }];
  const busy = uses.map((use, index) => {
    const page = state.createWebItem(`https://busy-${index}.example`);
    state.updateItem<WebItem>(page.id, use);
    return page;
  });
  // An agent's page that was taken back is a page like any other.
  const takenBack = state.createWebItem('https://taken-back.example');
  state.setAgentOf(takenBack.id, { threadId: 't', lent: false });
  state.createWebItem('https://front.example');
  assert.deepEqual(state.archiveStale(HOUR, now), []);
  assert.deepEqual(state.archiveStale(HOUR, now + 2 * HOUR).map((tab) => tab.url), ['https://taken-back.example']);
  // In use then, it was used then: when the music stops, it does not go with the next sweep but an hour after.
  state.updateItem<WebItem>(busy[0]!.id, { audible: false });
  assert.deepEqual(state.archiveStale(HOUR, now + 2.5 * HOUR), []);
  assert.deepEqual(state.archiveStale(HOUR, now + 3.1 * HOUR).map((tab) => tab.url), ['https://busy-0.example']);
});

test('a tab at work (it plays, it stands in a window of its own) is not put away, by its hours or by its tray', () => {
  const state = AppState.createDefault();
  const now = Date.now();
  const plays = state.createWebItem('https://radio.example');
  const loose = state.createWebItem('https://loose.example');
  const inTray = state.createWebItem('https://tray.example');
  state.addToGroup(inTray.id, state.projectGroup('/work/atlas', 'atlas').id);
  state.activateItem(state.createWebItem('https://front.example').id);
  state.atWork = (itemId) => itemId === plays.id || itemId === inTray.id;
  assert.deepEqual(state.archiveStale(HOUR, now + 2 * HOUR).map((tab) => tab.url), ['https://loose.example']);
  assert.equal(state.getItem(loose.id), undefined);
  assert.deepEqual(state.archivePages([inTray.id]), []);
  // Once it is done, both go as any other: the one by its hours an hour after, since it was in use until then.
  state.atWork = () => false;
  assert.deepEqual(state.archiveStale(HOUR, now + 2 * HOUR), []);
  assert.deepEqual(state.archiveStale(HOUR, now + 3.1 * HOUR).map((tab) => tab.url), ['https://radio.example']);
  assert.deepEqual(state.archivePages([inTray.id]).map((tab) => tab.url), ['https://tray.example']);
});

test('the hours of a tab count from when it was left, not from when it came to the front', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-21T08:00:00Z').getTime() });
  const state = AppState.createDefault();
  state.openWindow('w1');
  const behind = state.createWebItem('https://behind.example');
  const read = state.createWebItem('https://read-all-day.example');
  // Read until the evening, then left for another tab.
  t.mock.timers.setTime(new Date('2026-12-21T21:00:00Z').getTime());
  const next = state.createWebItem('https://next.example');
  assert.deepEqual(state.archiveStale(12 * HOUR).map((tab) => tab.url), ['https://behind.example']);
  assert.equal(state.getItem(behind.id), undefined);
  assert.ok(state.getItem(read.id), 'the page read all day stays');
  // The tab in front is still the one used last.
  assert.ok(state.lastActiveAt(next.id)! > state.lastActiveAt(read.id)!);
  // Twelve hours after it was left its time is up.
  t.mock.timers.setTime(new Date('2026-12-22T09:00:01Z').getTime());
  assert.deepEqual(state.archiveStale(12 * HOUR).map((tab) => tab.url), ['https://read-all-day.example']);
});

test('in a space no window shows, the tab that stood in front was not looked at', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-21T08:00:00Z').getTime() });
  const state = AppState.createDefault();
  state.openWindow('w1');
  const work = state.createSpace('Work');
  const old = state.createWebItem('https://old.example');
  const other = state.createWebItem('https://other.example', { background: true });
  const home = state.listSpaces()[0]!;
  state.activateSpace(home.id);
  t.mock.timers.setTime(new Date('2026-12-21T21:00:00Z').getTime());
  // A tab of that space is asked for from elsewhere: the one that stood there has the age it had.
  state.activateItem(other.id);
  assert.equal(state.getActiveSpace().id, work.id);
  assert.deepEqual(state.archiveStale(12 * HOUR).map((tab) => tab.url), ['https://old.example']);
  assert.equal(state.getItem(old.id), undefined);
});
