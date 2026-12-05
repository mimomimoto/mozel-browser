// The list and the library, where they meet. A split or a folder
// made a favorite stays open, with its sessions, and is bound to its tile; the tile says what
// it holds and makes it again once it was closed. A folder's × takes the folder with its tabs.
// A split is arranged from patterns. A bookmark folder has a way out: its ×, and a drag into
// the tabs. Every step checks the model through the bridge as well as the DOM.
import { expect, test, type Locator } from '@playwright/test';
import { answer, bookmarksIn, dragToBookmarks, launchMozel, menuCommand, pressInMenu, question, settled, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

type Snapshot = {
  spaces: Array<{
    itemIds: string[];
    activeItemId: string | null;
    splits: Array<{ id: string; name: string; itemIds: string[]; favoriteId: string | null }>;
    groups: Array<{ id: string; name: string; favoriteId: string | null }>;
    groupOf: Record<string, string>;
  }>;
  items: Record<string, { kind: string; url?: string; title: string; sessionId?: string }>;
  favorites: Array<{ id: string; title: string; split: unknown; folder: { members: unknown[] } | null }>;
  bookmarks: Array<{ id: string; title: string; folder: string | null }>;
};
const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const snapshot = () => bridge('state:get') as Promise<Snapshot>;
const space = async () => (await snapshot()).spaces[0]!;
const open = async (path: string): Promise<string> => ((await bridge('item:open-url', { input: `${server.url}${path}`, background: true })) as { itemId: string }).itemId;
const row = (title: string): Locator => mozel.chrome.locator('.list .item', { hasText: new RegExp(`^${title}$`) });
const tile = (kind: 'split' | 'folder'): Locator => mozel.chrome.locator(`.favorites .fav:has(.glyph.${kind})`);
/** A split's row (one row of cells), and its sign, by which the row is dragged and arranged. */
const splitHead = (): Locator => mozel.chrome.locator('.list .panes-row');
const splitGrip = (): Locator => mozel.chrome.locator('.list .panes-row .panes-grip');
const folderHead = (name: string): Locator => mozel.chrome.locator('.list .tab-group-head', { hasText: name });
const bmkFolder = (path: string): Locator => mozel.chrome.locator(`.bookmarks-section .bmk-folder[data-path="${path}"]`);
const toast = (): Locator => mozel.chrome.locator('.toast');
/** The panes on the stage as rectangles, in the order of the split. */
const panes = () =>
  mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.stage .pane')].filter((p) => p.offsetWidth > 0).map((p) => { const r = p.getBoundingClientRect(); return { id: p.dataset['id'] ?? '', x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
/** The pointer rests on the page: nothing in the sidebar is hovered. */
const pointerAway = () => mozel.chrome.mouse.move(900, 500);
const pages: Record<string, string> = {};

test.beforeAll(async () => {
  server = await startServer({
    '/a': '<title>Alpha page</title><p>a</p>',
    '/b': '<title>Beta page</title><p>b</p>',
    '/c': '<title>Gamma page</title><p>c</p>',
    '/d': '<title>Delta page</title><p>d</p>',
    '/e': '<title>Epsilon page</title><p>e</p>',
  });
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  for (const [name, path] of [['a', '/a'], ['b', '/b'], ['c', '/c'], ['d', '/d'], ['e', '/e']] as const) pages[name] = await open(path);
  await expect(row('Epsilon page')).toHaveCount(1);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a split dropped on Favorites stays open with its terminal; its tile shows it, says what it holds, and makes it again once it was closed', async () => {
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: pages['a'] });
  await bridge('layout:set', { kind: 'columns', itemIds: [pages['a'], pages['b']] });
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await menuCommand(mozel, 'New Terminal');
  await expect(row('zsh').or(row('bash')).or(row('sh')).first()).toBeVisible();
  const terminal = (await space()).activeItemId!;
  const splitId = (await space()).splits[0]!.id;
  await bridge('split:add', { splitId, itemId: terminal });
  await expect(chrome.locator('.pane')).toHaveCount(3);
  const session = (await snapshot()).items[terminal]!.sessionId;
  const before = await space();

  // Dropped on Favorites: a tile, and the split is where it was, with the same panes and the same terminal session.
  await settled(chrome, '.list');
  await splitGrip().dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await expect(tile('split')).toHaveCount(1);
  await expect(toast()).toHaveText('Split added to Favorites');
  const after = await space();
  expect(after.splits.map((sp) => [sp.id, sp.itemIds])).toEqual(before.splits.map((sp) => [sp.id, sp.itemIds]));
  expect(after.itemIds).toEqual(before.itemIds);
  expect((await snapshot()).items[terminal]!.sessionId).toBe(session);
  // The split says that it is a favorite, and the tile that it is open and in front.
  await expect(splitHead().locator('.panes-fav')).toHaveCount(1);
  await expect(tile('split')).toHaveClass(/live/);
  await expect(tile('split')).toHaveClass(/active/);
  expect(after.splits[0]!.favoriteId).toBe((await snapshot()).favorites.find((f) => f.split)!.id);

  // Another tab in front: the tile is still open, no longer in front. A click on it shows the split, and makes nothing.
  await bridge('item:activate', { itemId: pages['c'] });
  await expect(tile('split')).toHaveClass(/live/);
  await expect(tile('split')).not.toHaveClass(/active/);
  await tile('split').click();
  await expect(chrome.locator('.pane')).toHaveCount(3);
  expect((await space()).splits.map((sp) => sp.id)).toEqual([splitId]);
  expect((await space()).itemIds).toEqual(before.itemIds);

  // The pointer rests on the tile: a card with the panes in their places.
  await tile('split').hover();
  const card = chrome.locator('.fav-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.fc-sub')).toHaveText('Split of 3 · open');
  await expect(card.locator('.fc-pane .fc-label')).toHaveText(['Alpha page', 'Beta page', /sh$/]);
  await pointerAway();
  await expect(card).toHaveCount(0);

  // Dropped there a second time: no second tile, the one it has is brought up to date.
  await settled(chrome, '.list');
  await splitGrip().dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await expect(toast()).toHaveText('Favorite updated');
  await expect(tile('split')).toHaveCount(1);

  // Closed as a whole: the tile stays (not open any more) and makes the split again, bound to it.
  await pointerAway();
  await splitHead().hover();
  await splitHead().locator('.panes-close[title="Close every tab in the split"]').click();
  await answer(mozel, 'Close 3 Tabs');
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
  await expect(tile('split')).toHaveCount(1);
  await expect(tile('split')).not.toHaveClass(/live/);
  await pointerAway();
  await tile('split').hover();
  await expect(card.locator('.fc-sub')).toHaveText('Split of 3');
  await tile('split').click();
  await expect(chrome.locator('.pane')).toHaveCount(3);
  await expect(splitHead().locator('.panes-fav')).toHaveCount(1);
  await expect(tile('split')).toHaveClass(/live/);
  expect((await space()).splits[0]!.id).not.toBe(splitId);

  // The tile removed: an ordinary split again.
  await bridge('favorite:remove', { id: (await snapshot()).favorites.find((f) => f.split)!.id });
  await expect(tile('split')).toHaveCount(0);
  await expect(splitHead().locator('.panes-fav')).toHaveCount(0);
  await bridge('split:close', { splitId: (await space()).splits[0]!.id });
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
});

test('a folder can be a favorite: it stays open, its tile lists its tabs, and its × takes the folder with the tabs', async () => {
  const { chrome } = mozel;
  pages['a'] = await open('/a');
  pages['b'] = await open('/b');
  const { groupId } = (await bridge('group:create', { itemId: pages['a'], name: 'Reading' })) as { groupId: string };
  await bridge('group:add', { itemId: pages['b'], groupId });
  await expect(folderHead('Reading')).toHaveCount(1);
  const before = (await space()).itemIds;
  await settled(chrome, '.list');
  await folderHead('Reading').dragTo(chrome.locator('.favorites'), { targetPosition: { x: 8, y: 8 } });
  await expect(tile('folder')).toHaveCount(1);
  await expect(toast()).toHaveText('Folder added to Favorites');
  // Nothing was closed; the folder carries the star, the tile the dot.
  expect((await space()).itemIds).toEqual(before);
  await expect(folderHead('Reading').locator('.fav-mark')).toHaveCount(1);
  await expect(tile('folder')).toHaveClass(/live/);
  await tile('folder').hover();
  const card = chrome.locator('.fav-card');
  await expect(card.locator('.fc-sub')).toHaveText('Folder of 2 · open');
  await expect(card.locator('.fc-row .fc-label')).toHaveText(['Alpha page', 'Beta page']);
  await pointerAway();

  // The folder's ×: asked (two tabs), then the tabs are closed and the folder is gone with them.
  await folderHead('Reading').hover();
  await folderHead('Reading').locator('.actions button[title="Close the folder and its tabs"]').click();
  await expect(question(mozel).locator('.title')).toHaveText('Close 2 tabs in “Reading”?');
  await answer(mozel, 'Close 2 Tabs');
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
  await expect(row('Alpha page')).toHaveCount(0);
  expect((await space()).groups).toEqual([]);

  // The tile is what is left of it: it makes the folder again, with its tabs, bound to it.
  await expect(tile('folder')).not.toHaveClass(/live/);
  await tile('folder').click();
  await expect(folderHead('Reading')).toHaveCount(1);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(2);
  await expect(folderHead('Reading').locator('.fav-mark')).toHaveCount(1);
  await expect(tile('folder')).toHaveClass(/live/);
  const made = (await space()).groups[0]!;
  expect(made.favoriteId).toBe((await snapshot()).favorites.find((f) => f.folder)!.id);

  // A folder with one tab closes without a question; an empty one is removed at once.
  await bridge('favorite:remove', { id: made.favoriteId });
  await expect(folderHead('Reading').locator('.fav-mark')).toHaveCount(0);
  const inFolder = Object.entries((await space()).groupOf).filter(([, g]) => g === made.id).map(([id]) => id);
  await bridge('item:close', { itemId: inFolder[0] });
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(1);
  await pointerAway();
  await folderHead('Reading').hover();
  await folderHead('Reading').locator('.actions button[title="Close the folder and its tabs"]').click();
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  const field = chrome.locator('.list .tab-group .tab-group-head input');
  await field.fill('Empty');
  await field.press('Enter');
  await expect(folderHead('Empty')).toHaveCount(1);
  await pointerAway();
  await folderHead('Empty').hover();
  await folderHead('Empty').locator('.actions button[title="Remove the folder"]').click();
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
  await expect(question(mozel)).toHaveCount(0);
});

test('a split is arranged from patterns drawn beside its row: only those that look different, the one it is in marked', async () => {
  const { chrome } = mozel;
  const ids = [await open('/a'), await open('/b'), pages['c']!, pages['d']!];
  await bridge('item:activate', { itemId: ids[0] });
  await bridge('layout:set', { kind: 'grid', itemIds: ids });
  await expect(chrome.locator('.pane')).toHaveCount(4);
  const pop = chrome.locator('.arrange-pop');
  const openPatterns = async (): Promise<void> => {
    await pointerAway();
    await splitGrip().click();
    await expect(pop).toBeVisible();
  };
  await openPatterns();
  // Four panes: all five patterns, each a picture with a name for assistive technology. The split is a grid: that one is marked.
  await expect(pop.locator('.pattern')).toHaveCount(5);
  expect(await pop.locator('.pattern').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Columns', 'Rows', 'Grid', 'Main pane on the left', 'Main pane on top']);
  expect(await pop.locator('.pattern svg rect').count()).toBe(20);
  await expect(pop.locator('.pattern.on')).toHaveAttribute('data-pattern', 'grid');
  await expect(pop.locator('.pattern.on')).toHaveAttribute('aria-pressed', 'true');
  // The keyboard is in it, on the marked one: the arrows walk the patterns, Escape closes it and gives the keyboard back to the button.
  await expect(pop.locator('.pattern.on')).toBeFocused();
  await chrome.keyboard.press('ArrowRight');
  await expect(pop.locator('.pattern[data-pattern="main-left"]')).toBeFocused();
  await chrome.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(splitGrip()).toBeFocused();

  // Columns: four panes side by side, as wide as each other, in the order they had.
  await openPatterns();
  await pop.locator('.pattern[data-pattern="columns"]').click();
  await expect(pop).toHaveCount(0);
  await expect.poll(async () => new Set((await panes()).map((p) => p.y)).size).toBe(1);
  const columns = await panes();
  expect(Math.max(...columns.map((p) => p.w)) - Math.min(...columns.map((p) => p.w))).toBeLessThanOrEqual(1);
  expect((await space()).splits[0]!.itemIds).toEqual(ids);
  // It is marked as the one the split is in now.
  await openPatterns();
  await expect(pop.locator('.pattern.on')).toHaveAttribute('data-pattern', 'columns');
  // A main pattern gives the pane in front the larger share: the third pane goes to the left, at full height.
  await chrome.keyboard.press('Escape');
  await bridge('item:activate', { itemId: ids[2] });
  await openPatterns();
  await pop.locator('.pattern[data-pattern="main-left"]').click();
  await expect.poll(async () => (await space()).splits[0]!.itemIds).toEqual([ids[2], ids[0], ids[1], ids[3]]);
  await expect.poll(async () => { const all = await panes(); const main = all.reduce((best, p) => (p.w * p.h > best.w * best.h ? p : best)); return [main.x === Math.min(...all.map((p) => p.x)), main.h >= Math.max(...all.map((p) => p.h))]; }).toEqual([true, true]);
  // A press outside closes it; nothing is arranged.
  await openPatterns();
  const now = (await space()).splits[0]!.itemIds;
  await chrome.mouse.click(900, 500);
  await expect(pop).toHaveCount(0);
  expect((await space()).splits[0]!.itemIds).toEqual(now);

  // A pair has two pictures to choose from: beside each other, or one above the other.
  const splitId = (await space()).splits[0]!.id;
  await bridge('split:remove-item', { itemId: ids[0] });
  await bridge('split:remove-item', { itemId: ids[1] });
  // (A tab that left the split may be the one in front: the split is shown again.)
  await bridge('split:activate', { splitId });
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await openPatterns();
  expect(await pop.locator('.pattern').evaluateAll((els) => els.map((el) => el.getAttribute('data-pattern')))).toEqual(['columns', 'rows']);
  await pop.locator('.pattern[data-pattern="rows"]').click();
  await expect.poll(async () => new Set((await panes()).map((p) => p.x)).size).toBe(1);
  await bridge('split:dissolve', { splitId });
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
});

test('a bookmark folder has a way out: dragged into the tabs it opens there as a folder, and its × removes it, asked first', async () => {
  const { chrome } = mozel;
  for (const [path, title, folder] of [['/a', 'Alpha page', 'Work'], ['/b', 'Beta page', 'Work'], ['/c', 'Gamma page', 'Work/Docs'], ['/d', 'Delta page', 'Keep']] as const) {
    await bridge('bookmark:add', { url: `${server.url}${path}`, title, folder });
  }
  await expect(bmkFolder('Work')).toHaveCount(1);
  const tabsBefore = (await space()).itemIds.length;

  // ⌥-drag copies: a folder of tabs with every bookmark in it (also the one in the folder inside), the bookmarks kept.
  // (The whole sidebar stands still first, not only the card: the row it is dropped on is drawn again while its page
  // loads, and a drop on a row that has just been drawn again can be lost.)
  await settled(chrome, '.sidebar');
  await chrome.keyboard.down('Alt');
  await bmkFolder('Work').dragTo(row('Epsilon page').first(), { targetPosition: { x: 30, y: 4 } });
  await chrome.keyboard.up('Alt');
  await expect(folderHead('Work')).toHaveCount(1);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(3);
  await expect(toast()).toHaveText('Opened (kept in the library)');
  expect((await snapshot()).bookmarks.filter((b) => b.folder?.startsWith('Work')).length).toBe(3);
  expect((await space()).itemIds.length).toBe(tabsBefore + 3);
  // It landed where it was dropped: before the row it was dropped on the upper half of.
  const order = await chrome.locator('.list > *').evaluateAll((els) => els.map((el) => (el.classList.contains('tab-group') ? 'folder' : el.classList.contains('item') ? el.querySelector('.label')?.textContent : null)).filter(Boolean));
  expect(order.indexOf('folder')).toBe(order.indexOf('Epsilon page') - 1);
  // Close that folder again.
  await pointerAway();
  await folderHead('Work').hover();
  await folderHead('Work').locator('.actions button[title="Close the folder and its tabs"]').click();
  await answer(mozel, 'Close 3 Tabs');
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);

  // A plain drag moves: the bookmark folder leaves the library, the other folder stays.
  await settled(chrome, '.sidebar');
  await bmkFolder('Work').dragTo(chrome.locator('.space-open .list:not(.pinned)'), { targetPosition: { x: 40, y: (await chrome.locator('.space-open .list:not(.pinned)').boundingBox())!.height - 6 } });
  await expect(folderHead('Work')).toHaveCount(1);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(3);
  await expect(toast()).toHaveText('Moved to the tabs');
  await expect(bmkFolder('Work')).toHaveCount(0);
  expect((await snapshot()).bookmarks.map((b) => b.title)).toEqual(['Delta page']);

  // A folder that holds nothing yet (made with the button on the bookmarks' rule) goes without a question.
  await chrome.locator('.bookmarks-head').hover();
  await pressInMenu(mozel, () => mozel.chrome.locator('.bookmarks-head > .rule-line').click({ button: 'right' }), 'New Bookmark Folder');
  const field = chrome.locator('.bookmarks-section input.rename');
  await field.fill('Later');
  await field.press('Enter');
  await expect(bmkFolder('Later')).toHaveCount(1);
  await bmkFolder('Later').hover();
  await bmkFolder('Later').locator('button.close').click();
  await expect(bmkFolder('Later')).toHaveCount(0);
  await expect(question(mozel)).toHaveCount(0);
  // The × of a bookmark folder: asked first (it holds a bookmark); Cancel keeps it, the deed removes it.
  await pointerAway();
  await bmkFolder('Keep').hover();
  await bmkFolder('Keep').locator('button.close').click();
  await expect(question(mozel).locator('.title')).toHaveText('Remove “Keep” and its 1 bookmark?');
  await answer(mozel, 'Cancel');
  await expect(bmkFolder('Keep')).toHaveCount(1);
  await bmkFolder('Keep').hover();
  await bmkFolder('Keep').locator('button.close').click();
  await answer(mozel, 'Remove 1 Bookmark');
  await expect(bmkFolder('Keep')).toHaveCount(0);
  expect((await snapshot()).bookmarks).toEqual([]);
  // None left: the rule stands (where the next one goes), with nothing under it.
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
});

test('a folder moved to Bookmarks keeps what cannot be a bookmark: its terminal stays open, in its folder', async () => {
  const { chrome } = mozel;
  // The folder "Work" from the test before: three pages. A terminal joins it.
  const work = (await space()).groups.find((g) => g.name === 'Work')!;
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => (await snapshot()).items[(await space()).activeItemId ?? '']?.kind).toBe('terminal');
  const terminal = (await space()).activeItemId!;
  const session = (await snapshot()).items[terminal]!.sessionId;
  await bridge('group:add', { itemId: terminal, groupId: work.id });
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(4);
  await settled(chrome, '.list');
  await dragToBookmarks(chrome, folderHead('Work'));
  // The pages are bookmarks now and left the list; the terminal is where it was, with its session.
  await expect(bmkFolder('Work')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel, 'Work')).toBe(3);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(1);
  await expect(toast()).toHaveText('Moved 3 into “Work” · 1 that cannot be a bookmark stays');
  expect((await snapshot()).items[terminal]!.sessionId).toBe(session);
  expect((await space()).groupOf[terminal]).toBe(work.id);
});

test('what is bound stays bound over a restart: the split and the folder are still their tiles’', async () => {
  const ids = [await open('/a'), await open('/b')];
  await bridge('item:activate', { itemId: ids[0] });
  await bridge('layout:set', { kind: 'columns', itemIds: ids });
  await expect(mozel.chrome.locator('.pane')).toHaveCount(2);
  await bridge('split:favorite', { splitId: (await space()).splits[0]!.id });
  await bridge('group:favorite', { groupId: (await space()).groups.find((g) => g.name === 'Work')!.id });
  await expect(tile('split')).toHaveClass(/live/);
  await expect(tile('folder')).toHaveClass(/live/);
  const before = await space();
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  mozel = await launchMozel(userData);
  await expect(tile('split')).toHaveClass(/live/);
  await expect(tile('folder')).toHaveClass(/live/);
  const after = await space();
  expect(after.splits.map((sp) => sp.favoriteId)).toEqual(before.splits.map((sp) => sp.favoriteId));
  expect(after.groups.map((g) => g.favoriteId)).toEqual(before.groups.map((g) => g.favoriteId));
  await expect(splitHead().locator('.panes-fav')).toHaveCount(1);
  await expect(folderHead('Work').locator('.fav-mark')).toHaveCount(1);
});

test('a tile of a split or a folder dragged into the tabs lands there as the block it is, not as its first tab', async () => {
  const { chrome } = mozel;
  const before = await space();
  const split = before.splits[0]!;
  const epsilon = before.itemIds.find((id) => !split.itemIds.includes(id) && before.groupOf[id] === undefined)!;
  const epsilonRow = chrome.locator(`.list .item[data-id="${epsilon}"]`);
  // The split's tile onto the upper half of a plain row: the whole split stands before that row, its panes
  // together. A move, as for any tile: the tile leaves the grid and the split is an ordinary split again.
  await settled(chrome, '.list');
  await tile('split').dragTo(epsilonRow, { targetPosition: { x: 30, y: 3 } });
  await expect(tile('split')).toHaveCount(0);
  await expect(toast()).toHaveText('Moved to the tabs');
  let after = await space();
  expect(after.splits.map((sp) => [sp.id, sp.itemIds, sp.favoriteId])).toEqual([[split.id, split.itemIds, null]]);
  expect(after.itemIds.slice(after.itemIds.indexOf(epsilon) - 2, after.itemIds.indexOf(epsilon))).toEqual(split.itemIds);
  await expect(chrome.locator('.list .panes-row .pane-cell')).toHaveCount(2);

  // The folder's tile with ⌥ onto the lower half: the folder stands after the row with what is in it, and the tile stays.
  const work = after.groups.find((g) => g.name === 'Work')!;
  const inWork = after.itemIds.filter((id) => after.groupOf[id] === work.id);
  await settled(chrome, '.list');
  await chrome.keyboard.down('Alt');
  await tile('folder').dragTo(epsilonRow, { targetPosition: { x: 30, y: 26 } });
  await chrome.keyboard.up('Alt');
  await expect(toast()).toHaveText('Opened (kept in the library)');
  await expect(tile('folder')).toHaveCount(1);
  after = await space();
  expect(after.groups.find((g) => g.id === work.id)!.favoriteId).not.toBeNull();
  expect(after.itemIds.filter((id) => after.groupOf[id] === work.id)).toEqual(inWork);
  expect(after.itemIds.slice(after.itemIds.indexOf(epsilon) + 1, after.itemIds.indexOf(epsilon) + 1 + inWork.length)).toEqual(inWork);
});

test('a folder of many bookmarks asks before it opens them all, and in the drawer a folder has the same × as in the card', async () => {
  const { chrome } = mozel;
  const inFolder = async (folder: string) => (await snapshot()).bookmarks.filter((bookmark) => bookmark.folder === folder);
  // Twelve bookmarks in one folder (none of their pages is loaded until it is opened).
  for (let i = 0; i < 12; i += 1) await bridge('bookmark:add', { url: `${server.url}/many?n=${i}`, title: `Many ${i}`, folder: 'Many' });
  const before = (await space()).itemIds.length;
  // Opened as a folder of tabs, by a drag into the list or from its menu: asked first. "Cancel" opens nothing and keeps the bookmarks.
  const refused = bridge('bookmark:folder-open', { folder: 'Many', move: true });
  await expect(question(mozel)).toContainText('Open 12 tabs from Many?');
  await answer(mozel, 'Cancel');
  expect(await refused).toEqual({ groupId: null });
  expect((await space()).itemIds.length).toBe(before);
  expect(await inFolder('Many')).toHaveLength(12);
  // Said yes: twelve tabs in a folder of that name, and the bookmarks have moved out of the library.
  const granted = bridge('bookmark:folder-open', { folder: 'Many', move: true });
  await expect(question(mozel)).toContainText('Open 12 tabs from Many?');
  await answer(mozel, 'Open 12 Tabs');
  const { groupId } = (await granted) as { groupId: string | null };
  expect(groupId).not.toBeNull();
  await expect.poll(async () => (await space()).itemIds.length).toBe(before + 12);
  expect((await space()).groups.find((group) => group.id === groupId)?.name).toBe('Many');
  expect(await inFolder('Many')).toHaveLength(0);
  await bridge('group:close', { groupId });
  await expect.poll(async () => (await space()).itemIds.length).toBe(before);
  // Fewer than that open at once, as before.
  for (let i = 0; i < 3; i += 1) await bridge('bookmark:add', { url: `${server.url}/few?n=${i}`, title: `Few ${i}`, folder: 'Few' });
  const few = (await bridge('bookmark:folder-open', { folder: 'Few', move: false })) as { groupId: string | null };
  expect(few.groupId).not.toBeNull();
  await expect(question(mozel)).toHaveCount(0);
  await bridge('group:close', { groupId: few.groupId });
  // In the drawer the folder has a × too: asked first, since it holds three bookmarks.
  await chrome.locator('.bookmarks-section button[title="Manage bookmarks"]').click();
  const shelf = chrome.locator('.bm-tree .bm-folder[data-path="Few"]');
  await expect(shelf).toBeVisible();
  await shelf.hover();
  await shelf.locator('.close').click();
  await expect(question(mozel)).toContainText('Remove “Few” and its 3 bookmarks?');
  await answer(mozel, 'Cancel');
  expect(await inFolder('Few')).toHaveLength(3);
  await shelf.hover();
  await shelf.locator('.close').click();
  await answer(mozel, 'Remove 3 Bookmarks');
  await expect(shelf).toHaveCount(0);
  expect(await inFolder('Few')).toHaveLength(0);
  await chrome.keyboard.press('Escape');
});

test('a bookmark dragged from its section lands at the end of the tabs wherever it is let go under the last one; heads and tabs begin in one column, and each kind of tab has a tile of its own', async () => {
  const { chrome } = mozel;
  await pointerAway();
  // One of each: a page, a terminal, a board, a split, a folder.
  await menuCommand(mozel, 'New Terminal');
  await bridge('board:new');
  const [one, two, three] = [await open('/a'), await open('/b'), await open('/c')];
  await bridge('layout:set', { kind: 'columns', itemIds: [one, two] });
  const { groupId } = (await bridge('group:create', { itemId: three, name: 'Shelf' })) as { groupId: string };
  await bridge('item:activate', { itemId: three });
  await settled(chrome, '.sidebar');
  const places = await chrome.evaluate(([shelfId, pair]) => {
    const side = document.querySelector('.sidebar')!.getBoundingClientRect().left;
    const left = (el: Element | null): number => Math.round(el!.getBoundingClientRect().left - side);
    const kinds = (name: string): number => document.querySelectorAll(`.list .item .ico .kind.k-${name}`).length;
    // The folder and the split made here (others the tests before left may stand before them, a favorite with its star).
    const folder = document.querySelector(`.list .tab-group[data-group="${shelfId}"] > .tab-group-head`)!;
    const split = document.querySelector(`.list .panes-row:has(.pane-cell[data-id="${pair}"])`)!;
    const tab = [...document.querySelectorAll('.list > .item')].at(-1)!;
    return {
      tab: [left(tab.querySelector('.ico')), left(tab.querySelector('.label'))],
      folder: [left(folder.querySelector('.lead')), left(folder.querySelector('.name'))],
      // A split's row: its sign where a tab's icon is, its first pane's icon where a tab's title begins.
      split: [left(split.querySelector('.panes-grip')), left(split.querySelector('.pane-cell .ico'))],
      inFolder: left(document.querySelector('.list .tab-group > .item .ico')),
      tiles: [kinds('terminal'), kinds('board')],
      glyphs: [split.querySelector('.panes-grip svg.layout-glyph') !== null, folder.querySelector('.lead .ico svg[data-icon="folder"]') !== null],
      atRest: [getComputedStyle(folder.querySelector('.lead .ico')!).opacity, getComputedStyle(folder.querySelector('.lead > svg')!).opacity],
      count: folder.querySelectorAll('.count').length,
    };
  }, [groupId, one] as const);
  // No count beside the name.
  expect(places.count).toBe(0);
  // The head of a split and of a folder begin where a tab's row begins: icon under icon, name under name.
  expect(places.folder).toEqual(places.tab);
  expect(places.split).toEqual(places.tab);
  // What a folder holds stands one step in, in a column of its own.
  expect(places.inFolder).toBe(places.tab[0]! + 18);
  // A terminal and a board are told apart by their tiles; a split draws its panes, a folder is a folder.
  expect(places.tiles.every((count) => count >= 1)).toBe(true);
  expect(places.glyphs).toEqual([true, true]);
  // At rest the head shows its glyph, and the chevron that folds it takes the glyph's place when it is pointed at.
  expect(places.atRest).toEqual(['1', '0']);
  const shelf = chrome.locator(`.list .tab-group[data-group="${groupId}"]`);
  await shelf.locator('.tab-group-head').hover();
  await expect.poll(() => shelf.locator('.tab-group-head .lead > svg').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await shelf.locator('.tab-group-head .lead').click();
  await expect(shelf).toHaveClass(/collapsed/);
  await shelf.locator('.tab-group-head .lead').click();
  await expect(shelf).not.toHaveClass(/collapsed/);
  await pointerAway();
  // A bookmark is carried from its section and let go in the open room under the last tab, far from any row.
  // (An address that no tab shows: a bookmark of a page that is open goes to that tab.)
  await bridge('bookmark:add', { url: `${server.url}/d?kept=1`, title: 'Epsilon kept', folder: null });
  const kept = chrome.locator('.bookmarks-section .bmk', { hasText: /^Epsilon kept$/ });
  await expect(kept).toBeVisible();
  const before = (await space()).itemIds.length;
  const room = await chrome.evaluate(() => {
    const open = document.querySelector('.space-open')!.getBoundingClientRect();
    const last = document.querySelector('.space-open .newrow')!.getBoundingClientRect();
    const free = open.bottom - last.bottom;
    // In the middle of the open room; where the tabs fill their part of the sidebar there is none, and the row under the last tab is all that is left of it.
    return { x: 120, y: Math.round((free > 24 ? (last.bottom + open.bottom) / 2 : (last.top + last.bottom) / 2) - open.top) };
  });
  await settled(chrome, '.sidebar');
  await kept.dragTo(chrome.locator('.space-open'), { targetPosition: { x: room.x, y: room.y } });
  await expect.poll(async () => (await space()).itemIds.length).toBe(before + 1);
  const state = await snapshot();
  expect(state.items[state.spaces[0]!.itemIds.at(-1)!]!.url).toBe(`${server.url}/d?kept=1`);
  // It was a move: the bookmark has left its section. And the line that said where it would land is gone.
  expect(state.bookmarks.some((bookmark) => bookmark.title === 'Epsilon kept')).toBe(false);
  await expect(chrome.locator('.space-open.drop-end')).toHaveCount(0);
  // A folder of bookmarks let go in the same room lands at the end too, as a folder (not where it was opened, after the
  // tab in front). While it is carried there a line under the last tab says where it will land, and nothing moves for
  // the line.
  await bridge('bookmark:add', { url: `${server.url}/d?crate=1`, title: 'Zeta kept', folder: 'Crate' });
  await bridge('bookmark:add', { url: `${server.url}/d?crate=2`, title: 'Eta kept', folder: 'Crate' });
  const crate = chrome.locator('.bookmarks-section .bmk-folder[data-path="Crate"]');
  // The tabs and the bookmarks in one sight: with this many tabs the list scrolls.
  const crowded = await snapshot();
  for (const itemId of crowded.spaces[0]!.itemIds.filter((id) => crowded.items[id]!.kind === 'web').slice(2)) await bridge('item:close', { itemId });
  await expect(crate).toHaveCount(1);
  // (The rows are drawn again while the tabs close: the row is looked up in the page, once they stand still.)
  await settled(chrome, '.sidebar');
  await chrome.evaluate(() => document.querySelector('.bookmarks-section .bmk-folder[data-path="Crate"]')!.scrollIntoView({ block: 'nearest' }));
  await settled(chrome, '.sidebar');
  const points = await chrome.evaluate(() => {
    const open = document.querySelector('.space-open')!.getBoundingClientRect();
    const last = document.querySelector('.space-open .newrow')!.getBoundingClientRect();
    const from = document.querySelector('.bookmarks-section .bmk-folder[data-path="Crate"]')!.getBoundingClientRect();
    const free = open.bottom - last.bottom;
    const points = { from: { x: from.left + 60, y: from.top + from.height / 2 }, to: { x: open.left + 120, y: free > 24 ? (last.bottom + open.bottom) / 2 : (last.top + last.bottom) / 2 }, newRow: Math.round(last.top) };
    const under = (point: { x: number; y: number }, selector: string): boolean => document.elementFromPoint(point.x, point.y)?.closest(selector) !== null;
    return { ...points, inSight: [under(points.from, '.bmk-folder[data-path="Crate"]'), under(points.to, '.space-open')] };
  });
  // Both ends of the drag are where the pointer can reach them.
  expect(points.inSight).toEqual([true, true]);
  await chrome.mouse.move(points.from.x, points.from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(points.from.x + 6, points.from.y + 6, { steps: 3 });
  await chrome.mouse.move(points.to.x, points.to.y, { steps: 8 });
  // A drag that is driven says "over" only when the pointer moves: it is moved until the line is there.
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(points.to.x + nudge, points.to.y);
      return chrome.locator('.space-open.drop-end').count();
    })
    .toBe(1);
  expect(await chrome.evaluate(() => Math.round(document.querySelector('.space-open .newrow')!.getBoundingClientRect().top))).toBe(points.newRow);
  await chrome.mouse.up();
  await expect
    .poll(async () => {
      const now = await space();
      return now.groups.find((group) => group.id === now.groupOf[now.itemIds.at(-1)!])?.name ?? null;
    })
    .toBe('Crate');
  await expect(chrome.locator('.space-open.drop-end')).toHaveCount(0);
  await pointerAway();
});

test('behind a glass a split that is not shown is a plain row, not the glass of the tab in front; shown, a film, and its pane in front wears the glass', async () => {
  const { chrome } = mozel;
  // Two new pages side by side, and a third that stands alone.
  const left = await open('/a?glass=1');
  const right = await open('/b?glass=1');
  const alone = await open('/c?glass=1');
  await bridge('layout:set', { kind: 'columns', itemIds: [left, right] });
  const split = (await space()).splits.find((entry) => entry.itemIds.includes(left))!;
  const block = chrome.locator(`.list .panes-row[data-split="${split.id}"]`);
  await expect(block).toHaveClass(/\bshown\b/);
  /** What an element is filled with: a picture (the glass is a gradient), a colour, or nothing. */
  const fill = (locator: Locator): Promise<string> =>
    locator.evaluate((el) => {
      const style = getComputedStyle(el);
      return style.backgroundImage !== 'none' ? 'glass' : style.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'nothing' : style.backgroundColor;
    });
  const front = chrome.locator('.space-open .list .indicator');
  // The one glass, which every window has (docs/decisions/0008-one-glass.md): no setting makes it so.
  await expect.poll(() => chrome.evaluate(() => document.documentElement.dataset['material'])).toBe('glass');
  const kind = 'glass';
  // The split is the one shown: its row holds a film, and the list's mark of what is in front (the glass) stands on its
  // pane in front.
  await bridge('item:activate', { itemId: left });
  await expect(block).toHaveClass(/\bshown\b/);
  await pointerAway();
  await expect.poll(() => fill(block), kind).not.toBe('nothing');
  await expect.poll(() => fill(front), kind).not.toBe('nothing');
  await expect
    .poll(() =>
      chrome.evaluate((id) => {
        const mark = document.querySelector('.list .indicator')!.getBoundingClientRect();
        const cell = document.querySelector(`.pane-cell[data-id="${id}"]`)!.getBoundingClientRect();
        return Math.round(Math.abs(mark.left - cell.left) + Math.abs(mark.top - cell.top) + Math.abs(mark.width - cell.width));
      }, left),
    )
    .toBeLessThanOrEqual(1);
  // Another tab comes to the front: the split is a plain row (no ground, no ring), and only that tab wears the glass.
  await bridge('item:activate', { itemId: alone });
  await expect(block).not.toHaveClass(/\bshown\b/);
  await expect.poll(() => fill(block), kind).toBe('nothing');
  expect(await block.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
  await expect.poll(() => fill(front), kind).not.toBe('nothing');
  await pointerAway();
});


test('moved to Bookmarks, a folder or a split closes only its pages: a terminal in a split stays open, in its folder', async () => {
  const made = async (input: Record<string, unknown>) => ((await bridge('item:create', input)) as { itemId: string }).itemId;
  const exists = async (itemId: string) => Boolean((await snapshot()).items[itemId]);
  // A folder holding a split of a page and a terminal, moved to Bookmarks.
  const page = await made({ kind: 'web', url: `${server.url}/kept?n=1` });
  const shell = await made({ kind: 'terminal' });
  await bridge('layout:set', { kind: 'columns', itemIds: [page, shell] });
  const split = (await space()).splits.find((s) => s.itemIds.includes(shell))!;
  const folder = ((await bridge('group:create-empty', { name: 'Keep' })) as { groupId: string }).groupId;
  await bridge('list:drop', { kind: 'split', id: split.id, anchor: null, after: true, groupId: folder, pinned: false });
  await bridge('group:bookmark', { groupId: folder, move: true });
  await expect.poll(() => exists(page)).toBe(false);
  expect(await exists(shell), 'the terminal stays open').toBe(true);
  // A split moved by itself: the same.
  const page2 = await made({ kind: 'web', url: `${server.url}/kept?n=2` });
  const shell2 = await made({ kind: 'terminal' });
  await bridge('layout:set', { kind: 'columns', itemIds: [page2, shell2] });
  const split2 = (await space()).splits.find((s) => s.itemIds.includes(shell2))!;
  await bridge('split:bookmark', { splitId: split2.id, folder: null, move: true });
  await expect.poll(() => exists(page2)).toBe(false);
  expect(await exists(shell2), 'the terminal stays open').toBe(true);
  // The same by hand: a split's head dragged onto the bookmarks card; the toast says what stays.
  const { chrome } = mozel;
  const page3 = await made({ kind: 'web', url: `${server.url}/kept?n=3` });
  const shell3 = await made({ kind: 'terminal' });
  await bridge('layout:set', { kind: 'columns', itemIds: [page3, shell3] });
  const split3 = (await space()).splits.find((s) => s.itemIds.includes(shell3))!;
  await settled(chrome, '.list');
  await dragToBookmarks(chrome, chrome.locator(`.panes-row[data-split="${split3.id}"] .panes-grip`));
  await expect.poll(() => exists(page3)).toBe(false);
  expect(await exists(shell3), 'the terminal stays open').toBe(true);
  await expect(toast()).toHaveText('Split moved to Bookmarks · 1 that is not a page stays open');
});
