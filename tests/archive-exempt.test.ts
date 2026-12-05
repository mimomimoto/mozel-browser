// The sweep of untouched tabs (Settings › archive after hours) and what it never takes: a tab open at a favorite or a
// bookmark, a tab in any folder (a project's tray, a project's folder, a folder of the user's own) and a tab in a split.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { fromPreset } from '../src/shared/layout.ts';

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
  // Shown in no layout: the split is not the one in front.
  assert.equal(state.getActiveSpace().layout, null);
  // Nothing is old yet: the clock starts now.
  assert.deepEqual(state.archiveStale(HOUR, now), []);
  const moved = state.archiveStale(HOUR, now + 2 * HOUR);
  assert.deepEqual(moved.map((tab) => tab.url), ['https://loose.example']);
  assert.equal(state.getItem(loose.id), undefined);
  for (const kept of [atBookmark, atFavorite, inFolder, inProject, split1, split2, front]) assert.ok(state.getItem(kept.id), `${kept.url} stays`);
  // The records themselves were never the sweep's.
  assert.equal(state.listBookmarks().length, 1);
  assert.equal(state.listFavorites().length, 1);
});
