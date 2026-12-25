// Bookmarks, their icons and extensions imported from another browser, using test profiles
// (tests/helpers/browser-profiles.ts): Chrome's "Bookmarks" with its "Favicons", Arc's sidebar with its spaces and
// favorites, and the extensions each profile lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importFolder, readArcSidebar } from '../src/main/bookmarks.ts';
import { readFavicons } from '../src/main/browser-favicons.ts';
import { importBrowserBookmarks, importChromeBookmarks, type ImportPlace } from '../src/main/browser-import.ts';
import { listBrowserExtensions } from '../src/main/browser-extensions.ts';
import { AppState } from '../src/main/state.ts';
import { discPng, EXT_IDS, writeArcProfile, writeChromeProfile, writeFavicons } from './helpers/browser-profiles.ts';

const png = (bytes: Buffer): string => `data:image/png;base64,${bytes.toString('base64')}`;
const home = (): string => mkdtempSync(path.join(os.tmpdir(), 'mozel-import-unit-'));

/** The importer's target, built on a real AppState (as main/app.ts builds it), recording what was requested. */
function place(state = AppState.createDefault(), known: Record<string, string> = {}): ImportPlace & { state: AppState } {
  return {
    state,
    activeSpaceId: () => state.getActiveSpace().id,
    spaces: () => state.listSpaces().map((space) => ({ id: space.id, name: space.name, private: space.private })),
    addSpace: (name) => state.addSpace(name).id,
    bookmarks: (spaceId) => state.listBookmarks(spaceId),
    addBookmark: (url, title, favicon, folder, spaceId) => void state.addBookmark(url, title, favicon, folder, undefined, spaceId),
    favorites: () => state.allFavorites(),
    addFavorite: (url, title, favicon, spaceId) => void state.addFavorite(url, title, favicon, spaceId),
    knownIcon: (url) => known[new URL(url).hostname],
  };
}

test('a Favicons file gives each page its own icon (32 px first), else the icon its site’s shortest page has; nothing for the rest', async () => {
  const dir = home();
  const file = path.join(dir, 'Favicons');
  const red16 = discPng([255, 0, 0], 16);
  const red32 = discPng([255, 0, 0], 32);
  const blue = discPng([0, 0, 255], 16);
  writeFavicons(file, [
    { page: 'https://a.example/page', png: { 16: red16, 32: red32 } },
    { page: 'https://b.example/', png: { 16: blue } },
    { page: 'https://b.example/deep/page', png: { 16: discPng([0, 255, 0], 16) } },
    // Not a PNG, and one too large: neither is taken.
    { page: 'https://c.example/', png: { 32: Buffer.from('GIF89a not a png') } },
    { page: 'https://d.example/', png: { 32: Buffer.concat([red32, Buffer.alloc(20 * 1024)]) } },
  ]);
  const icons = await readFavicons([file], ['https://a.example/page', 'https://b.example/other', 'https://c.example/', 'https://d.example/', 'https://e.example/']);
  assert.deepEqual([...icons.keys()].sort(), ['https://a.example/page', 'https://b.example/other']);
  assert.equal(icons.get('https://a.example/page'), png(red32), 'the 32 px picture, crisp on a Retina screen');
  assert.equal(icons.get('https://b.example/other'), png(blue), 'the site’s home page’s icon, the shortest page it has one for');
  // A second file fills what the first lacks; a missing file gives nothing and does not throw.
  const second = path.join(dir, 'Favicons-2');
  writeFavicons(second, [{ page: 'https://e.example/', png: { 32: red32 } }]);
  const both = await readFavicons([path.join(dir, 'none'), file, second], ['https://a.example/page', 'https://e.example/']);
  assert.equal(both.size, 2);
});

test('a Chrome profile comes with its folders as Chrome has them and each page’s icon from Chrome’s own file', async () => {
  const dir = writeChromeProfile(home());
  const at = place(undefined, { 'plain.example': 'data:image/png;base64,AAAA' });
  const done = await importChromeBookmarks(path.join(dir, 'Bookmarks'), 'Google Chrome', at);
  assert.deepEqual(done, { imported: 4, folders: 2, favorites: 0, spaces: [], into: null, icons: 4, over: 0 });
  const rows = at.state.listBookmarks().map((one) => [one.title, one.folder, one.favicon?.slice(0, 22) ?? null]);
  assert.deepEqual(rows, [
    ['News', null, 'data:image/png;base64,'],
    ['Docs', 'Work', 'data:image/png;base64,'],
    ['Mail', 'Work', 'data:image/png;base64,'],
    // "Other bookmarks" once, not "Other bookmarks/Other bookmarks" (the root's own name is not a folder); its icon is the
    // one Mozel already had for the site.
    ['Plain', 'Other bookmarks', 'data:image/png;base64,'],
  ]);
  assert.equal(at.state.listBookmarks()[2]!.favicon, png(discPng([30, 150, 90], 16)), 'Mail wears its site’s icon');
  // A second import brings nothing new and makes no folder.
  assert.deepEqual(await importChromeBookmarks(path.join(dir, 'Bookmarks'), 'Google Chrome', at), { imported: 0, folders: 0, favorites: 0, spaces: [], into: null, icons: 0, over: 0 });
});

test('an import goes to the space it was asked in, although another is in front when the files are read', async () => {
  const at = place();
  const asked = at.state.getActiveSpace().id;
  const other = at.state.addSpace('Other').id;
  const chrome = writeChromeProfile(home());
  const fromChrome = importBrowserBookmarks({ browser: 'Google Chrome', dir: chrome }, at);
  at.state.activateSpace(other);
  assert.equal((await fromChrome).imported, 4);
  assert.equal(at.state.listBookmarks(asked).length, 4);
  assert.equal(at.state.listBookmarks(other).length, 0);
});

test('an import goes into one folder named after the browser only when a folder of the user’s own has the name of one of its folders', async () => {
  const dir = writeChromeProfile(home());
  const at = place();
  at.state.addBookmark('https://mine.example/', 'Mine', null, 'Work');
  const done = await importChromeBookmarks(path.join(dir, 'Bookmarks'), 'Google Chrome', at);
  assert.equal(done.into, 'Chrome');
  assert.deepEqual(
    at.state.listBookmarks().map((one) => [one.title, one.folder]),
    [
      ['Mine', 'Work'],
      ['News', 'Chrome'],
      ['Docs', 'Chrome/Work'],
      ['Mail', 'Chrome/Work'],
      ['Plain', 'Chrome/Other bookmarks'],
    ],
  );
  // A folder holding only earlier imports takes the new pages: no per-browser folder.
  assert.equal(importFolder([{ url: 'https://x.example/', title: 'X', folder: 'Work' }], [{ url: 'https://x.example/', folder: 'Work' }], 'Google Chrome'), null);
  assert.equal(importFolder([{ url: 'https://x.example/', title: 'X', folder: 'Work/Docs' }], [{ url: 'https://y.example/', folder: 'work' }], 'Microsoft Edge'), 'Edge');
  assert.equal(importFolder([{ url: 'https://x.example/', title: 'X', folder: null }], [{ url: 'https://y.example/', folder: 'Work' }], 'Brave'), null, 'loose pages never clash');
});

test('Arc’s sidebar is read: spaces with their pinned pages and folders, split views as their pages, favorites by profile; today’s tabs and notes stay', () => {
  const { sidebar } = writeArcProfile(home());
  const arc = readArcSidebar(JSON.parse(readFileSync(sidebar, 'utf8')));
  assert.ok(arc);
  assert.deepEqual(
    arc.spaces.map((space) => [space.name, space.profile, space.bookmarks.map((one) => [one.title, one.folder])]),
    [
      [
        'Personal',
        null,
        [
          ['News', null],
          ['Docs', 'Reading'],
          ['Plain', 'Reading/Later'],
          ['Code', null],
          ['Shop', null],
        ],
      ],
      ['Work', 'Profile 1', [['Mail', 'Projects']]],
    ],
  );
  assert.deepEqual(
    arc.favorites.map((one) => [one.title, one.profile]),
    [
      ['Mail', null],
      ['Cart', null],
    ],
  );
  assert.equal(readArcSidebar({ roots: {} }), null, 'a Chrome "Bookmarks" file is not Arc’s sidebar');
  assert.equal(readArcSidebar(null), null);
});

test('Arc comes as Arc had it: its spaces as spaces of the same name, its favorites in every space, icons from each profile; not Arc’s "Imported from Chrome"', async () => {
  const root = home();
  const { dir, sidebar } = writeArcProfile(root);
  const at = place();
  const homeSpace = at.state.getActiveSpace().id;
  const done = await importBrowserBookmarks({ browser: 'Arc', dir, sidebar }, at);
  assert.deepEqual(done, { imported: 6, folders: 3, favorites: 2, spaces: ['Personal', 'Work'], into: null, icons: 7, over: 0 });
  assert.equal(at.state.getActiveSpace().id, homeSpace, 'the space in use stays in front');
  const spaceOf = (name: string) => at.state.listSpaces().find((space) => space.name === name)!.id;
  assert.deepEqual(
    at.state.listBookmarks(spaceOf('Personal')).map((one) => [one.title, one.folder, one.favicon !== null]),
    [
      ['News', null, true],
      ['Docs', 'Reading', true],
      ['Plain', 'Reading/Later', false],
      ['Code', null, true],
      ['Shop', null, true],
    ],
  );
  assert.deepEqual(at.state.listBookmarks(spaceOf('Work')).map((one) => [one.title, one.folder, one.favicon !== null]), [['Mail', 'Projects', true]], 'the Work profile’s own Favicons');
  assert.deepEqual(at.state.listBookmarks(homeSpace), []);
  const all = JSON.stringify(at.state.serialize());
  assert.ok(!all.includes('Imported from') && !all.includes('old.example'), 'Arc’s leftover Chromium bookmarks are not what it shows');
  assert.deepEqual(
    at.state.allFavorites().map((one) => [one.title, one.spaceId, one.favicon !== null]),
    [
      // Mail's site has an icon only in the Work profile's file: every profile's file is searched.
      ['Mail', null, true],
      ['Cart', null, true],
    ],
  );
  // Again: spaces are matched by name; nothing new comes.
  assert.deepEqual(await importBrowserBookmarks({ browser: 'Arc', dir, sidebar }, at), { imported: 0, folders: 0, favorites: 0, spaces: [], into: null, icons: 0, over: 0 });
  assert.equal(at.state.listSpaces().length, 3);
});

test('Arc with one space of pages brings them into the space in use, and Arc without a sidebar is read from its "Bookmarks", unwrapped', async () => {
  const root = home();
  const { dir, sidebar } = writeArcProfile(root);
  const one = JSON.parse(readFileSync(sidebar, 'utf8')) as { sidebar: { containers: Array<{ spaces?: unknown[] }> } };
  one.sidebar.containers[1]!.spaces = one.sidebar.containers[1]!.spaces!.slice(0, 2);
  writeFileSync(sidebar, JSON.stringify(one));
  const at = place();
  const done = await importBrowserBookmarks({ browser: 'Arc', dir, sidebar }, at);
  assert.deepEqual([done.imported, done.spaces], [5, []]);
  assert.equal(at.state.listSpaces().length, 1);
  assert.equal(at.state.listBookmarks().length, 5);
  const plain = place();
  const fromFile = await importBrowserBookmarks({ browser: 'Arc', dir, sidebar: path.join(root, 'none.json') }, plain);
  assert.equal(fromFile.imported, 2);
  assert.deepEqual(
    plain.state.listBookmarks().map((b) => [b.title, b.folder]),
    [
      ['Old', null],
      ['Older', 'Other bookmarks'],
    ],
  );
});

test('a browser’s extensions are listed by name with their store ids; the browser’s own parts and what it put there are not', async () => {
  const dir = writeChromeProfile(home());
  const listed = await listBrowserExtensions(dir);
  assert.deepEqual(
    listed.map((one) => [one.name, one.id, one.way, one.enabled, one.why, one.from]),
    [
      ['Edge Helper', EXT_IDS.edge, 'copy', true, null, 'From Microsoft Edge Add-ons · copied as installed there; Mozel won’t update it'],
      ['Quick Notes', EXT_IDS.notes, 'store', true, null, null],
      ['Reader Mode', EXT_IDS.reader, 'store', true, null, null],
      ['Sleeping Tabs', EXT_IDS.sleeping, 'store', false, null, null],
    ],
  );
  assert.ok(listed.every((one) => one.icon?.startsWith('data:image/png;base64,')));
  assert.deepEqual(await listBrowserExtensions(path.join(dir, 'nowhere')), []);
});

test('a page that shows its icon gives it to its bookmarks, and to the site’s bookmarks and favorites that have none', () => {
  const state = AppState.createDefault();
  const exact = state.addBookmark('https://a.example/page', 'Page', 'data:image/png;base64,OLD', null);
  const sibling = state.addBookmark('https://www.a.example/other', 'Other', null, null);
  const kept = state.addBookmark('https://a.example/kept', 'Kept', 'data:image/png;base64,KEPT', null);
  const elsewhere = state.addBookmark('https://b.example/', 'B', null, null);
  const favorite = state.addFavorite('https://a.example/', 'A', null);
  assert.equal(state.iconSeen('https://a.example/page', 'data:image/png;base64,NEW'), true);
  const icon = (id: string) => state.getBookmark(id)!.favicon;
  assert.deepEqual([icon(exact.id), icon(sibling.id), icon(kept.id), icon(elsewhere.id), state.getFavorite(favorite.id)!.favicon], ['data:image/png;base64,NEW', 'data:image/png;base64,NEW', 'data:image/png;base64,KEPT', null, 'data:image/png;base64,NEW']);
  assert.equal(state.iconSeen('https://a.example/page', 'data:image/png;base64,NEW'), false, 'nothing new, no change');
  assert.equal(state.iconSeen('https://a.example/page', 'https://a.example/favicon.ico'), false, 'only a data address');
});

test('a browser with thousands of bookmarks: all of them come, and past what one import takes the rest are counted', async () => {
  const file = path.join(home(), 'Bookmarks');
  const write = (n: number): void => writeFileSync(file, JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: Array.from({ length: n }, (_, i) => ({ type: 'url', name: `Mark ${i}`, url: `https://mark${i}.example/` })) } } }));
  write(1200);
  const to = place();
  const all = await importChromeBookmarks(file, 'Google Chrome', to);
  assert.deepEqual([all.imported, all.over], [1200, 0]);
  write(5030);
  const more = await importChromeBookmarks(file, 'Google Chrome', to);
  assert.deepEqual([more.imported, more.over], [3800, 30]);
});

test('a file that is no browser’s bookmarks is refused by name, not read as empty', async () => {
  const dir = home();
  for (const [name, text] of [['notes.txt', 'just words'], ['package.json', '{"name": "atlas"}'], ['list.json', '[1, 2]']] as const) {
    writeFileSync(path.join(dir, name), text);
    await assert.rejects(importChromeBookmarks(path.join(dir, name), 'Somewhere', place()), { message: `${name} is not a browser’s “Bookmarks” file` });
  }
});
