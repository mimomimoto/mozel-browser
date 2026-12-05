// Favorites and bookmarks, operation by operation: add (menu, command, drop), open (click, ⌘-click,
// middle-click, reopen when closed), rename, reorder, folders (make, fill, collapse, nest, rename,
// un-nest, move between), move-or-copy drops in both directions, the manager panel, persistence
// across a restart. Every step checks the model through the bridge as well as the DOM.
import { expect, test, type Locator } from '@playwright/test';
import { bookmarksIn, launchMozel, pressInMenu, settled, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  server = await startServer({
    '/a': '<title>Alpha page</title><p>a</p>',
    '/b': '<title>Beta page</title><p>b</p>',
    '/c': '<title>Gamma page</title><p>c</p>',
    '/d': '<title>Delta page</title><p>d</p>',
  });
  mozel = await launchMozel();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

type Snapshot = {
  favorites: Array<{ id: string; url: string; title: string; split: unknown }>;
  bookmarks: Array<{ id: string; url: string; title: string; folder: string | null; split: unknown }>;
  collapsedFolders: string[];
  items: Record<string, { kind: string; url?: string; title: string }>;
};
const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const snapshot = () => bridge('state:get') as Promise<Snapshot>;
/** Fires an application-menu item by label (the accelerator path; keyboard shortcuts of the menu are not deliverable through Playwright). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        if (item.submenu) {
          const inner = find(item.submenu.items);
          if (inner) return inner;
        }
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const openPage = async (path: string): Promise<void> => {
  const { chrome } = mozel;
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.keyboard.type(`${server.url}${path}`, { delay: 2 });
  await overlay.keyboard.press('Enter');
};
const row = (title: string): Locator => mozel.chrome.locator('.list .item', { hasText: title });
/** The open tabs that show a page of the test site, as [id, item]. */
const tabsAt = async (path: string) => Object.entries((await snapshot()).items).filter(([, item]) => item.url === `${server.url}${path}`);
const bmk = (title: string): Locator => mozel.chrome.locator('.bookmarks-section .bmk', { hasText: title });
const folderRow = (path: string): Locator => mozel.chrome.locator(`.bookmarks-section .bmk-folder[data-path="${path}"]`);
async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  for (let i = 0; i < 20; i++) {
    const box = await locator.boundingBox();
    if (box) return box;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('element never had a bounding box');
}

test('favorites: the menu puts the page in front on a tile, tiles show and reopen their page, ⌘-click opens in the background, tiles reorder', async () => {
  const { chrome } = mozel;
  await openPage('/a');
  await expect(row('Alpha page')).toHaveCount(1);
  await openPage('/b');
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Beta page');
  const tiles = chrome.locator('.favorites .fav');
  await menu('Add / Remove Favorite');
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAttribute('title', 'Beta page');
  expect((await snapshot()).favorites.map((f) => f.title)).toEqual(['Beta page']);
  // The page belongs to its tile from then on: open and in front there, and not a row among the tabs.
  await expect(row('Beta page')).toHaveCount(0);
  await expect(tiles.first()).toHaveClass(/\blive\b/);
  await expect(tiles.first()).toHaveClass(/\bactive\b/);
  await menu('Add / Remove Favorite'); // toggles off: the same tab is a tab of the list again
  await expect(tiles).toHaveCount(0);
  await expect(row('Beta page')).toHaveCount(1);
  await menu('Add / Remove Favorite');
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveClass(/\bactive\b/);
  await expect(row('Beta page')).toHaveCount(0);
  // Another tab in front: the tile's page stays open. The tile brings it forward again and opens no other.
  await row('Alpha page').first().click();
  await expect(tiles.first()).not.toHaveClass(/\bactive\b/);
  await expect(tiles.first()).toHaveClass(/\blive\b/);
  await tiles.first().click();
  await expect(tiles.first()).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Beta page');
  expect(await tabsAt('/b')).toHaveLength(1);
  // Close the page: the tile is at rest, and opens it again. ⌘-click opens in the background (the active tab stays).
  await bridge('item:close', { itemId: (await tabsAt('/b'))[0]![0] });
  await expect(tiles.first()).not.toHaveClass(/\blive\b/);
  await row('Alpha page').first().click();
  await tiles.first().click({ modifiers: ['Meta'] });
  await expect(tiles.first()).toHaveClass(/\blive\b/);
  await expect(tiles.first()).not.toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Alpha page');
  await expect(row('Beta page')).toHaveCount(0);
  // A second favorite; tiles reorder by drag.
  await row('Alpha page').first().click();
  await menu('Add / Remove Favorite');
  await expect(tiles).toHaveCount(2);
  await expect(row('Alpha page')).toHaveCount(0);
  const titles = () => tiles.evaluateAll((els) => els.map((el) => el.getAttribute('title')));
  expect(await titles()).toEqual(['Beta page', 'Alpha page']);
  await tiles.nth(1).dragTo(tiles.nth(0), { targetPosition: { x: 6, y: 20 } });
  await expect.poll(titles).toEqual(['Alpha page', 'Beta page']);
  // For the tests that follow, both pages stand among the tabs again and their tiles stay. The first by what a
  // drop into the list does; the second by the drop itself: a tile ⌥-dragged into the list keeps the tile.
  await bridge('list:drop', { kind: 'item', id: (await tabsAt('/a'))[0]![0], anchor: null, after: true, groupId: null, pinned: false });
  await expect(row('Alpha page')).toHaveCount(1);
  await expect(chrome.locator('.favorites .fav[title="Alpha page"]')).not.toHaveClass(/\blive\b/);
  const listBox = await boxOf(chrome.locator('.space-open .list:not(.pinned)'));
  await chrome.keyboard.down('Alt');
  await chrome.locator('.favorites .fav[title="Beta page"]').dragTo(chrome.locator('.space-open .list:not(.pinned)'), { targetPosition: { x: 40, y: listBox.height - 6 } });
  await chrome.keyboard.up('Alt');
  await expect(row('Beta page')).toHaveCount(1);
  await expect(chrome.locator('.favorites .fav[title="Beta page"]')).not.toHaveClass(/\blive\b/);
  await expect(tiles).toHaveCount(2);
  expect(await tabsAt('/b')).toHaveLength(1);
});

test('favorites: a tab dropped on the grid is shown on its tile (⌥ copies); a tile dropped on the list opens there and leaves the grid', async () => {
  const { chrome } = mozel;
  const tiles = chrome.locator('.favorites .fav');
  await openPage('/c');
  await expect(row('Gamma page')).toHaveCount(1);
  // Plain drop: favorite added, and the tab is shown on its tile: gone from the list, and still open.
  await row('Gamma page').first().dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await expect(tiles).toHaveCount(3);
  await expect(row('Gamma page')).toHaveCount(0);
  await expect(chrome.locator('.favorites .fav[title="Gamma page"]')).toHaveClass(/\blive\b/);
  expect(await tabsAt('/c')).toHaveLength(1);
  // Without its favorite it is a tab of the list again; ⌥-drop copies (tab stays).
  await bridge('favorite:remove', { id: (await snapshot()).favorites.find((f) => f.title === 'Gamma page')!.id });
  await expect(tiles).toHaveCount(2);
  await expect(row('Gamma page')).toHaveCount(1);
  await chrome.keyboard.down('Alt');
  await row('Gamma page').first().dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await chrome.keyboard.up('Alt');
  await expect(tiles).toHaveCount(3);
  await expect(row('Gamma page')).toHaveCount(1);
  // Close the tab, then drag the tile into the list: it opens there and the tile goes.
  await bridge('item:close', { itemId: await row('Gamma page').first().getAttribute('data-id') });
  await expect(row('Gamma page')).toHaveCount(0);
  const gammaTile = chrome.locator('.favorites .fav[title="Gamma page"]');
  const listBox = await boxOf(chrome.locator('.space-open .list:not(.pinned)'));
  await gammaTile.dragTo(chrome.locator('.space-open .list:not(.pinned)'), { targetPosition: { x: 40, y: listBox.height - 6 } });
  await expect(row('Gamma page')).toHaveCount(1);
  await expect(tiles).toHaveCount(2);
  expect((await snapshot()).favorites.map((f) => f.title).sort()).toEqual(['Alpha page', 'Beta page']);
});

test('favorites: a split saved as a tile comes back as two panes', async () => {
  const { chrome } = mozel;
  await row('Alpha page').first().click();
  // Drop one row on the centre of another: a split of two.
  await row('Gamma page').first().dragTo(row('Alpha page').first());
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const splitId = (await chrome.locator('.list .panes-row').getAttribute('data-split'))!;
  await bridge('split:favorite', { splitId });
  const splitTile = chrome.locator('.favorites .fav:has(.glyph.split)');
  await expect(splitTile).toHaveCount(1);
  await bridge('split:dissolve', { splitId });
  await bridge('layout:set', { kind: 'single' });
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await splitTile.click();
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await bridge('layout:set', { kind: 'single' });
  await bridge('favorite:remove', { id: (await snapshot()).favorites.find((f) => f.split)!.id });
  await expect(splitTile).toHaveCount(0);
});

test('bookmarks: the menu saves the active page once and shows it at its row, rows show and reopen their page, double-click renames, the button closes the tab and then removes', async () => {
  const { chrome } = mozel;
  await row('Beta page').first().click();
  await menu('Bookmark This Page');
  await expect(bmk('Beta page')).toHaveCount(1);
  await menu('Bookmark This Page'); // same URL, same folder: no duplicate
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  // The page belongs to its bookmark from then on: open and in front at its row, and not among the tabs.
  await expect(row('Beta page')).toHaveCount(0);
  await expect(bmk('Beta page')).toHaveClass(/\blive\b/);
  await expect(bmk('Beta page')).toHaveClass(/\bactive\b/);
  // Rename in place.
  await bmk('Beta page').dblclick();
  const field = chrome.locator('.bookmarks-section input.rename');
  await field.fill('Beta renamed');
  await field.press('Enter');
  await expect(bmk('Beta renamed')).toHaveCount(1);
  expect((await snapshot()).bookmarks[0]!.title).toBe('Beta renamed');
  // Click brings its page forward, at the row; the row's button closes the tab and keeps the bookmark;
  // a click then opens it again; middle-click opens in the background.
  await row('Alpha page').first().click();
  await expect(bmk('Beta renamed')).not.toHaveClass(/\bactive\b/);
  await bmk('Beta renamed').click();
  await expect(bmk('Beta renamed')).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Beta page');
  await bmk('Beta renamed').hover();
  await expect(bmk('Beta renamed').locator('.close')).toHaveAttribute('title', 'Close tab');
  await bmk('Beta renamed').locator('.close').click();
  await expect.poll(async () => (await tabsAt('/b')).length).toBe(0);
  await expect(bmk('Beta renamed')).not.toHaveClass(/\blive\b/);
  await chrome.mouse.move(700, 300, { steps: 3 });
  await row('Alpha page').first().click();
  await bmk('Beta renamed').click({ button: 'middle' });
  await expect(bmk('Beta renamed')).toHaveClass(/\blive\b/);
  await expect(bmk('Beta renamed')).not.toHaveClass(/\bactive\b/);
  await expect(row('Beta page')).toHaveCount(0);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Alpha page');
  // Among the tabs again (what a drop there does), the bookmark is at rest and its button removes it.
  await bridge('list:drop', { kind: 'item', id: (await tabsAt('/b'))[0]![0], anchor: (await tabsAt('/a'))[0]![0], after: true, groupId: null, pinned: false });
  await expect(row('Beta page')).toHaveCount(1);
  await bmk('Beta renamed').hover();
  await expect(bmk('Beta renamed').locator('.close')).toHaveAttribute('title', 'Remove bookmark');
  await bmk('Beta renamed').locator('.close').click();
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(0);
  // None left: their rule stands (where the next one goes, sections.spec.ts), with nothing under it.
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
});

test('bookmark folders: make one, fill it by drop, collapse, nest, rename, un-nest, move a row between folders, reorder', async () => {
  const { chrome } = mozel;
  const card = chrome.locator('.bookmarks-head');
  // The space has no bookmark (the test before took the last one away): its section shows once there is one.
  const { id: first } = (await bridge('bookmark:add', { url: `${server.url}/e`, title: 'For now', folder: null })) as { id: string };
  // New folder from the bookmarks' rule: typing a name shows an empty folder row that waits for a drop.
  await card.hover();
  await pressInMenu(mozel, () => mozel.chrome.locator('.bookmarks-head > .rule-line').click({ button: 'right' }), 'New Bookmark Folder');
  const nameField = chrome.locator('.bookmarks-section .bmk-folder input.rename');
  await expect(nameField).toBeVisible();
  await nameField.fill('Work');
  await nameField.press('Enter');
  await expect(folderRow('Work')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel, 'Work')).toBe(0);
  // With the bookmark that let the rule show gone, the empty folder keeps the section.
  await bridge('bookmark:remove', { id: first });
  await expect(folderRow('Work')).toHaveCount(1);
  // Drop a tab on the folder: moved in, count 1. The tab is shown at its bookmark, open, and not among the tabs.
  await row('Gamma page').first().dragTo(folderRow('Work'));
  await expect.poll(() => bookmarksIn(mozel, 'Work')).toBe(1);
  await expect(row('Gamma page')).toHaveCount(0);
  expect((await snapshot()).bookmarks.find((b) => b.title === 'Gamma page')!.folder).toBe('Work');
  await expect(bmk('Gamma page')).toHaveClass(/\blive\b/);
  // (Closed, for what follows: a folded folder goes on showing a bookmark whose tab is open, e2e/home.spec.ts.)
  await bridge('item:close', { itemId: (await tabsAt('/c'))[0]![0] });
  await expect(bmk('Gamma page')).not.toHaveClass(/\blive\b/);
  // Collapse (persisted in the model) and expand.
  await folderRow('Work').click();
  await expect(bmk('Gamma page')).toHaveCount(0);
  expect((await snapshot()).collapsedFolders).toContain('Work');
  await folderRow('Work').click();
  await expect(bmk('Gamma page')).toHaveCount(1);
  // A second folder, accepting the default name; nest it into Work by drag.
  await card.hover();
  await pressInMenu(mozel, () => mozel.chrome.locator('.bookmarks-head > .rule-line').click({ button: 'right' }), 'New Bookmark Folder');
  await chrome.locator('.bookmarks-section .bmk-folder input.rename').press('Enter');
  await expect(folderRow('New folder')).toHaveCount(1);
  await bridge('bookmark:add', { url: `${server.url}/d`, title: 'Delta page', folder: 'New folder' });
  await expect.poll(() => bookmarksIn(mozel, 'New folder')).toBe(1);
  // The row of the bookmark that was just added is still being drawn into its place: wait for that.
  await settled(chrome, '.sidebar');
  await folderRow('New folder').dragTo(folderRow('Work'));
  await expect(folderRow('Work/New folder')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel, 'Work')).toBe(2);
  // Rename the parent: the child path follows.
  await folderRow('Work').locator('.name').dblclick();
  const renameField = chrome.locator('.bookmarks-section .bmk-folder input.rename');
  await renameField.fill('Projects');
  await renameField.press('Enter');
  await expect(folderRow('Projects/New folder')).toHaveCount(1);
  expect((await snapshot()).bookmarks.map((b) => b.folder).sort()).toEqual(['Projects', 'Projects/New folder']);
  // Un-nest by dropping the child on the header; then move Gamma into it by dropping the row on the folder.
  await folderRow('Projects/New folder').dragTo(chrome.locator('.bookmarks-head'));
  await expect(folderRow('New folder')).toHaveCount(1);
  await bmk('Gamma page').dragTo(folderRow('New folder'));
  await expect.poll(() => bookmarksIn(mozel, 'New folder')).toBe(2);
  await expect(folderRow('Projects')).toHaveCount(0); // emptied folders disappear
  // Reorder inside the folder: Gamma above Delta.
  const order = () => chrome.locator('.bookmarks-section .bmk .label').evaluateAll((els) => els.map((el) => el.textContent));
  expect(await order()).toEqual(['Delta page', 'Gamma page']);
  const deltaBox = await boxOf(bmk('Delta page'));
  await bmk('Gamma page').dragTo(bmk('Delta page'), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(order).toEqual(['Gamma page', 'Delta page']);
  expect(deltaBox.height).toBeGreaterThan(0);
});

test('a tab folder dropped on the card becomes a bookmark folder (tabs close, folder dissolves); ⌥ keeps everything', async () => {
  const { chrome } = mozel;
  // Alpha and Beta are open from the earlier tests; no page is loading while the folder is named.
  await expect(row('Alpha page')).toHaveCount(1);
  await expect(row('Beta page')).toHaveCount(1);
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  const group = chrome.locator('.list .tab-group');
  const nameField = group.locator('.tab-group-head input');
  await nameField.fill('Reading');
  await nameField.press('Enter');
  await expect(group.locator('.tab-group-head .name')).toHaveText('Reading');
  await row('Alpha page').first().dragTo(group.locator('.group-empty'));
  await expect(group.locator('.item')).toHaveCount(1);
  await row('Beta page').first().dragTo(group.locator('.item').first(), { targetPosition: { x: 20, y: 26 } });
  await expect(group.locator('.item')).toHaveCount(2);
  // ⌥-drop copies: a bookmark folder "Reading" with two rows, the tab folder untouched.
  await chrome.keyboard.down('Alt');
  await group.locator('.tab-group-head').dragTo(chrome.locator('.bookmarks-head'));
  await chrome.keyboard.up('Alt');
  await expect(folderRow('Reading')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel, 'Reading')).toBe(2);
  await expect(group.locator('.item')).toHaveCount(2);
  // Remove the copy, then a plain drop: tabs close and the folder is gone from the list.
  for (const b of (await snapshot()).bookmarks.filter((x) => x.folder === 'Reading')) await bridge('bookmark:remove', { id: b.id });
  await expect(folderRow('Reading')).toHaveCount(0);
  await group.locator('.tab-group-head').dragTo(chrome.locator('.bookmarks-head'));
  await expect(folderRow('Reading')).toHaveCount(1);
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
  await expect(row('Alpha page')).toHaveCount(0);
  await expect(row('Beta page')).toHaveCount(0);
});

test('cross drops: a bookmark row onto Favorites becomes a tile; a tile onto the card becomes a bookmark', async () => {
  const { chrome } = mozel;
  const tiles = chrome.locator('.favorites .fav');
  const before = await tiles.count();
  // Gamma is a bookmark in "New folder" and not a favorite (Alpha and Beta already are: a drop of those would only merge).
  const holder = folderRow('New folder');
  if (await holder.evaluate((el) => el.classList.contains('collapsed'))) await holder.locator('.chev').click();
  await expect(bmk('Gamma page')).toHaveCount(1);
  await bmk('Gamma page').dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await expect(tiles).toHaveCount(before + 1);
  await expect(bmk('Gamma page')).toHaveCount(0);
  // Back again: the tile dropped on the header becomes a top-level bookmark.
  await chrome.locator('.favorites .fav[title="Gamma page"]').dragTo(chrome.locator('.bookmarks-head'));
  await expect(tiles).toHaveCount(before);
  await expect(bmk('Gamma page')).toHaveCount(1);
  expect((await snapshot()).bookmarks.find((b) => b.title === 'Gamma page')!.folder).toBeNull();
});

test('the manager panel: filter, folder selection, F2 rename, Delete, drag a row into another folder', async () => {
  const { chrome } = mozel;
  await chrome.locator('.bookmarks-head').hover();
  await chrome.locator('.bookmarks-head .manage').click();
  const panel = chrome.locator('.panel.bookmarks');
  await expect(panel).toBeVisible();
  const rows = panel.locator('.bm-row');
  // Root shows top-level rows only; the filter searches everything.
  await expect(rows).toHaveCount(1);
  await panel.locator('input.field').fill('page');
  await expect(rows).toHaveCount(4);
  await panel.locator('input.field').fill('');
  await panel.locator('.bm-folder[data-path="Reading"]').click();
  await expect(rows).toHaveCount(2); // Alpha and Beta, from the tab folder
  await expect(rows.first()).toContainText('Alpha page');
  // F2 renames the row under the cursor; Delete removes it.
  await panel.locator('input.field').focus();
  await chrome.keyboard.press('ArrowDown');
  await chrome.keyboard.press('F2');
  const field = panel.locator('input.rename');
  await field.fill('Alpha in Reading');
  await field.press('Enter');
  await expect(rows.first()).toContainText('Alpha in Reading');
  // Drag the row into "New folder" through the tree.
  await rows.first().dragTo(panel.locator('.bm-folder[data-path="New folder"]'));
  await expect(rows).toHaveCount(1);
  await expect(panel.locator('.bm-folder[data-path="New folder"] .count')).toHaveText('2');
  await panel.locator('.bm-folder[data-path="New folder"]').click();
  await expect(rows).toHaveCount(2);
  await panel.locator('input.field').focus();
  await chrome.keyboard.press('ArrowDown');
  await chrome.keyboard.press('Delete');
  await expect(rows).toHaveCount(1);
  await chrome.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('favorites, bookmarks, folders and collapsed state survive a restart', async () => {
  const before = await snapshot();
  await bridge('bookmark:folder-toggle', { folder: 'New folder' });
  const collapsed = (await snapshot()).collapsedFolders;
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  const after = await snapshot();
  expect(after.favorites.map((f) => [f.title, f.url])).toEqual(before.favorites.map((f) => [f.title, f.url]));
  expect(after.bookmarks.map((b) => [b.title, b.url, b.folder])).toEqual(before.bookmarks.map((b) => [b.title, b.url, b.folder]));
  expect(after.collapsedFolders).toEqual(collapsed);
  await expect(mozel.chrome.locator('.bookmarks-section .bmk-folder[data-path="New folder"]')).toHaveClass(/collapsed/);
});

// Open or not, and taking a closed favorite out from its tile. After the restart: Alpha and Beta
// are favorites whose pages are not open (their tabs went with the tab folder dropped on the card).
const tile = (title: string): Locator => mozel.chrome.locator(`.favorites .fav[title="${title}"]`);
const removeOf = (title: string): Locator => mozel.chrome.locator('.favorites .fav-cell').filter({ has: mozel.chrome.locator(`.fav[title="${title}"]`) }).locator('.fav-remove');
const computed = (locator: Locator, property: 'backgroundColor' | 'boxShadow' | 'opacity' | 'pointerEvents'): Promise<string> => locator.evaluate((el, p) => getComputedStyle(el)[p], property);

test('favorites: an open tile is a key with a ground of its own, a closed one only an outline; a screen reader hears which', async () => {
  const { chrome } = mozel;
  // Delta: a favorite whose page is open behind the tab in front.
  const { id } = (await bridge('favorite:add', { url: `${server.url}/d`, title: 'Delta page' })) as { id: string };
  await bridge('favorite:open', { id, background: true });
  await expect(tile('Delta page')).toHaveClass(/\blive\b/);
  await expect(tile('Delta page')).not.toHaveClass(/\bactive\b/);
  await expect(tile('Alpha page')).not.toHaveClass(/\blive\b/);
  // Nothing under the pointer (a tile under it has a look of its own).
  await chrome.locator('.space-open .newtab').hover();
  await expect.poll(() => computed(tile('Alpha page'), 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
  await expect.poll(() => computed(tile('Delta page'), 'backgroundColor')).not.toBe('rgba(0, 0, 0, 0)');
  expect(await computed(tile('Alpha page'), 'boxShadow')).toMatch(/inset/);
  await expect(tile('Delta page')).toHaveAttribute('aria-label', 'Delta page, open');
  await expect(tile('Alpha page')).toHaveAttribute('aria-label', 'Alpha page');
});

test('favorites: a closed tile has a × under the pointer and with the keyboard that takes it out of Favorites; an open one has its tab’s', async () => {
  const { chrome } = mozel;
  // At rest it is not seen and takes no press; a screen reader finds it, by its name.
  await chrome.locator('.space-open .newtab').hover();
  await expect(removeOf('Alpha page')).toHaveCount(1);
  await expect(removeOf('Alpha page')).toHaveAttribute('aria-label', 'Remove Alpha page from Favorites');
  await expect(removeOf('Alpha page')).toHaveAttribute('title', 'Remove from Favorites');
  await expect.poll(() => computed(removeOf('Alpha page'), 'opacity')).toBe('0');
  expect(await computed(removeOf('Alpha page'), 'pointerEvents')).toBe('none');
  // The open tile has none: its corner closes its tab.
  await expect(removeOf('Delta page')).toHaveCount(0);
  await tile('Delta page').hover();
  await expect(tile('Delta page').locator('.fav-close')).toBeVisible();
  // Under the pointer it is seen, and a press takes the favorite out.
  await tile('Alpha page').hover();
  await expect.poll(() => computed(removeOf('Alpha page'), 'opacity')).toBe('1');
  await removeOf('Alpha page').click();
  await expect(tile('Alpha page')).toHaveCount(0);
  expect((await snapshot()).favorites.map((f) => f.title)).toEqual(['Beta page', 'Delta page']);
  // With the keyboard: Tab from the tile reaches its ×, which shows; Enter takes the favorite out, and the keyboard
  // goes to the tile that takes its place.
  await chrome.locator('.space-open .newtab').hover();
  await tile('Beta page').focus();
  await chrome.keyboard.press('Tab');
  await expect(removeOf('Beta page')).toBeFocused();
  await expect.poll(() => computed(removeOf('Beta page'), 'opacity')).toBe('1');
  await chrome.keyboard.press('Enter');
  await expect(tile('Beta page')).toHaveCount(0);
  await expect(tile('Delta page')).toBeFocused();
  expect((await snapshot()).favorites.map((f) => f.title)).toEqual(['Delta page']);
});

test('favorites: after a tab is closed from its tile, a second press there opens it again and does not take the favorite out', async () => {
  const { chrome } = mozel;
  await expect(tile('Delta page')).toHaveClass(/\blive\b/);
  await tile('Delta page').hover();
  // Pressed on the part of the × that lies over the tile: the pointer is then on the tile when it turns closed.
  await tile('Delta page').locator('.fav-close').click({ position: { x: 4, y: 12 } });
  await expect(tile('Delta page')).not.toHaveClass(/\blive\b/);
  // The pointer rests where it pressed: the closed tile's own × (where the closing one stood) waits.
  expect(await computed(removeOf('Delta page'), 'pointerEvents')).toBe('none');
  await chrome.mouse.down();
  await chrome.mouse.up();
  await expect(tile('Delta page')).toHaveClass(/\blive\b/);
  expect((await snapshot()).favorites.map((f) => f.title)).toEqual(['Delta page']);
  // Closed by other means, away and back: the × is there.
  await bridge('item:close', { itemId: (await tabsAt('/d'))[0]![0] });
  await expect(tile('Delta page')).not.toHaveClass(/\blive\b/);
  await chrome.locator('.space-open .newtab').hover();
  await tile('Delta page').hover();
  await expect.poll(() => computed(removeOf('Delta page'), 'pointerEvents')).toBe('auto');
});
