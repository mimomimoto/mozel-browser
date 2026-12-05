// A tab that belongs to a favorite or a bookmark (shared/home.ts) is shown there, on the tile or on the bookmark's
// row, which says that it is open and whether it is in front; the list of tabs does not show it a second time.
import { expect, test } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let plain = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
interface Snapshot {
  spaces: Array<{ activeItemId: string | null; itemIds: string[] }>;
  items: Record<string, { kind: string; url?: string; title: string; favoriteId?: string | null; bookmarkId?: string | null }>;
  favorites: Array<{ id: string; url: string }>;
  bookmarks: Array<{ id: string; url: string; title: string }>;
}
const state = async () => (await bridge('state:get')) as Snapshot;
const front = async () => (await state()).spaces[0]!.activeItemId;
const tabsAt = async (url: string) => Object.values((await state()).items).filter((item) => item.url === url);
const rows = () => mozel.chrome.locator('.list .item').allTextContents();
const tile = (id: string) => mozel.chrome.locator(`.favorites .fav[data-id="${id}"]`);
const bookmarkRow = (id: string) => mozel.chrome.locator(`.bmk[data-id="${id}"]`);
/** Asked of the page of a tab, from the main process. */
const inTab = (address: string, code: string) =>
  mozel.app.evaluate(({ webContents }, [url, script]) => webContents.getAllWebContents().find((c) => c.getURL() === url)?.executeJavaScript(script, true) ?? null, [address, code] as const);
const openCard = async () => {
  // Their rule is drawn once there is a bookmark (a section with nothing in it has none): asked only once it is there.
  await expect(mozel.chrome.locator('.bookmarks-head')).toBeVisible();
  if ((await mozel.chrome.locator('.bookmarks-head.open').count()) === 0) await mozel.chrome.locator('.bookmarks-head .chev').click();
  await expect(mozel.chrome.locator('.bookmarks-head.open')).toHaveCount(1);
};

test.beforeAll(async () => {
  server = await startServer({
    '/list': '<title>Plain tab</title><p>plain</p>',
    '/a': '<title>Alpha</title><p>a</p>',
    '/a/more': '<title>Alpha more</title><p>more</p>',
    '/b': '<title>Beta</title><p>b</p>',
    '/c': '<title>Gamma</title><p>c</p>',
    '/d': '<title>Delta</title><p>d</p>',
    '/e': '<title>Epsilon</title><p>e</p>',
  });
  mozel = await launchMozel();
  plain = ((await bridge('item:create', { kind: 'web', url: `${server.url}/list` })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Plain tab' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a favorite that is pressed opens on its tile: the tile says it is open and in front, and the list does not show it a second time', async () => {
  const { chrome } = mozel;
  const { id } = (await bridge('favorite:add', { url: `${server.url}/a`, title: 'Alpha' })) as { id: string };
  await expect(tile(id)).toBeVisible();
  expect(await tile(id).evaluate((el) => (el as HTMLElement).className)).toBe('fav');
  await tile(id).click();
  // Open, in front, and its own: on the tile. Not a row among the tabs.
  await expect(tile(id)).toHaveClass(/\blive\b/);
  await expect(tile(id)).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Alpha');
  expect(await rows()).toEqual(['Plain tab']);
  const [tab] = await tabsAt(`${server.url}/a`);
  expect(tab!.favoriteId).toBe(id);
  await expect(chrome.locator('.list .item.active')).toHaveCount(0);
  // A tab of the list in front: the favorite's stays open.
  await chrome.locator('.list .item', { hasText: 'Plain tab' }).click();
  await expect(tile(id)).not.toHaveClass(/\bactive\b/);
  await expect(tile(id)).toHaveClass(/\blive\b/);
  // Pressed again: the same tab, no other.
  await tile(id).click();
  await expect(tile(id)).toHaveClass(/\bactive\b/);
  expect(await tabsAt(`${server.url}/a`)).toHaveLength(1);
  expect(Object.keys((await state()).items)).toHaveLength(2);
  // The tab goes elsewhere: still the favorite's, still not in the list. Pressed while in front, the tile brings its page back.
  await mozel.app.evaluate(({ webContents }, [from, to]) => void webContents.getAllWebContents().find((c) => c.getURL() === from)!.loadURL(to), [`${server.url}/a`, `${server.url}/a/more`] as const);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Alpha more');
  expect(await rows()).toEqual(['Plain tab']);
  await expect(tile(id)).toHaveClass(/\bactive\b/);
  await tile(id).click();
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Alpha');
  expect(Object.keys((await state()).items)).toHaveLength(2);
  // In front, a tile has the bar under its icon (the dot of an open one, drawn out) and no ring around it.
  expect(await tile(id).evaluate((el) => [getComputedStyle(el, '::before').width, getComputedStyle(el, '::after').boxShadow])).toEqual(['12px', 'none']);
  // The cross that closes its tab stays away while the pointer rests where it pressed the tile, and is there
  // when the pointer comes back for it. Closed from there, the tile stays, at rest.
  await expect(tile(id).locator('.fav-close')).toBeHidden();
  await chrome.mouse.move(700, 300, { steps: 3 });
  await tile(id).hover();
  await expect(tile(id).locator('.fav-close')).toBeVisible();
  await tile(id).locator('.fav-close').click();
  await expect.poll(async () => (await tabsAt(`${server.url}/a`)).length).toBe(0);
  await expect(tile(id)).not.toHaveClass(/\blive\b/);
  expect((await state()).favorites.map((favorite) => favorite.id)).toEqual([id]);
  expect(await front()).toBe(plain);
});

test('a tab that is put into Favorites stays open and belongs to the tile; without the favorite it is a tab of the list again', async () => {
  const { chrome } = mozel;
  const { itemId } = (await bridge('item:create', { kind: 'web', url: `${server.url}/b` })) as { itemId: string };
  await expect(chrome.locator('.list .item', { hasText: 'Beta' })).toBeVisible();
  // Something of the page's own, to see that it is the same page afterwards (not closed and opened anew).
  await inTab(`${server.url}/b`, 'window.kept = 41 + 1');
  const { id } = (await bridge('favorite:add', { url: `${server.url}/b`, itemId })) as { id: string };
  await expect(tile(id)).toHaveClass(/\blive\b/);
  await expect(tile(id)).toHaveClass(/\bactive\b/);
  expect(await rows()).toEqual(['Plain tab']);
  expect(await inTab(`${server.url}/b`, 'window.kept')).toBe(42);
  expect(await front()).toBe(itemId);
  // The favorite goes: the tab is a tab again, the same one.
  await bridge('favorite:remove', { id });
  await expect(chrome.locator('.list .item', { hasText: 'Beta' })).toBeVisible();
  expect(await inTab(`${server.url}/b`, 'window.kept')).toBe(42);
  // Pressed, a favorite takes the tab of the list that shows its very page, and makes no second one.
  const again = (await bridge('favorite:add', { url: `${server.url}/b` })) as { id: string };
  await expect(chrome.locator('.list .item', { hasText: 'Beta' })).toBeVisible();
  await tile(again.id).click();
  await expect(tile(again.id)).toHaveClass(/\blive\b/);
  expect(await rows()).toEqual(['Plain tab']);
  expect(await tabsAt(`${server.url}/b`)).toHaveLength(1);
  expect(await inTab(`${server.url}/b`, 'window.kept')).toBe(42);
  await bridge('item:close', { itemId });
  await bridge('favorite:remove', { id: again.id });
});

test('a bookmark that is pressed opens on its row; its button closes the tab, and a second press there does not take the bookmark', async () => {
  const { chrome } = mozel;
  const { id } = (await bridge('bookmark:add', { url: `${server.url}/c`, title: 'Gamma' })) as { id: string };
  await openCard();
  await expect(bookmarkRow(id)).toBeVisible();
  expect(await bookmarkRow(id).evaluate((el) => (el as HTMLElement).className)).toBe('bmk');
  await bookmarkRow(id).click();
  await expect(bookmarkRow(id)).toHaveClass(/\blive\b/);
  await expect(bookmarkRow(id)).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Gamma');
  expect(await rows()).toEqual(['Plain tab']);
  expect((await tabsAt(`${server.url}/c`))[0]!.bookmarkId).toBe(id);
  // The button on the row of an open bookmark closes its tab.
  const button = bookmarkRow(id).locator('.close');
  await expect(button).toHaveAttribute('title', 'Close tab');
  await button.click();
  await expect.poll(async () => (await tabsAt(`${server.url}/c`)).length).toBe(0);
  await expect(bookmarkRow(id)).not.toHaveClass(/\blive\b/);
  // The same place is "Remove bookmark" now. A press that follows at once, meant for the tab, does nothing.
  await expect(bookmarkRow(id).locator('.close')).toHaveAttribute('title', 'Remove bookmark');
  await chrome.mouse.down();
  await chrome.mouse.up();
  await chrome.waitForTimeout(300);
  expect((await state()).bookmarks.map((bookmark) => bookmark.id)).toEqual([id]);
  // Once the pointer has left and come back, it removes.
  await chrome.mouse.move(700, 300, { steps: 3 });
  await bookmarkRow(id).hover();
  await bookmarkRow(id).locator('.close').click();
  await expect.poll(async () => (await state()).bookmarks.length).toBe(0);
});

test('folded away, a folder still shows the bookmarks whose tabs are open; the whole section folded shows nothing, and its rule says what is in front is there', async () => {
  const { chrome } = mozel;
  const open = (await bridge('bookmark:add', { url: `${server.url}/d`, title: 'Delta', folder: 'Work' })) as { id: string };
  const idle = (await bridge('bookmark:add', { url: `${server.url}/e`, title: 'Epsilon', folder: 'Work' })) as { id: string };
  await openCard();
  await bookmarkRow(open.id).click();
  await expect(bookmarkRow(open.id)).toHaveClass(/\blive\b/);
  await expect(bookmarkRow(idle.id)).toBeVisible();
  // The folder folded: the open one stays in sight, the other goes.
  await chrome.locator('.bmk-folder', { hasText: 'Work' }).locator('.chev').click();
  await expect(bookmarkRow(idle.id)).toHaveCount(0);
  await expect(bookmarkRow(open.id)).toBeVisible();
  await expect(bookmarkRow(open.id)).toHaveClass(/\bactive\b/);
  // The section folded from its rule: nothing under the rule, and its sign lit for the page in front that is there.
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-head.open')).toHaveCount(0);
  await expect(chrome.locator('.bmk-folder')).toHaveCount(0);
  await expect(bookmarkRow(open.id)).toHaveCount(0);
  await expect(chrome.locator('.bookmarks-head')).toHaveClass(/\bholds-front\b/);
  expect(await rows()).toEqual(['Plain tab']);
  await openCard();
  await chrome.locator('.bmk-folder', { hasText: 'Work' }).locator('.chev').click();
  await expect(bookmarkRow(idle.id)).toBeVisible();
});

test('walking and closing know where a tab is shown: Next Tab goes tile, rows, bookmark; a closed tab hands back to the one before it and comes back at its tile', async () => {
  const { chrome } = mozel;
  /** Fires an application-menu item by its label (a menu's keys do not reach it through Playwright). */
  const menu = (label: string) =>
    mozel.app.evaluate(({ Menu }, wanted) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
        for (const entry of items) {
          if (entry.label === wanted) return entry;
          const inner = entry.submenu ? find(entry.submenu.items) : null;
          if (inner) return inner;
        }
        return null;
      };
      const found = find(Menu.getApplicationMenu()?.items ?? []);
      if (!found) throw new Error(`no menu item ${wanted}`);
      (found as unknown as { click: () => void }).click();
    }, label);
  const frontUrl = async () => {
    const snap = await state();
    return snap.items[snap.spaces[0]!.activeItemId ?? '']?.url ?? null;
  };
  // From the tests before: Alpha's tile (at rest), Delta's bookmark (its tab open), and one row.
  const alpha = (await state()).favorites.find((favorite) => favorite.url === `${server.url}/a`)!;
  await chrome.locator('.list .item', { hasText: 'Plain tab' }).click();
  await tile(alpha.id).click();
  await expect(tile(alpha.id)).toHaveClass(/\bactive\b/);
  // The order the sidebar shows: the tile, the row, the bookmark; and round.
  const walked: Array<string | null> = [];
  for (let step = 0; step < 3; step += 1) {
    await menu('Next Tab');
    await expect.poll(frontUrl).not.toBe(walked.at(-1) ?? `${server.url}/a`);
    walked.push(await frontUrl());
  }
  expect(walked).toEqual([`${server.url}/list`, `${server.url}/d`, `${server.url}/a`]);
  // Closed while in front, the tile's tab hands back to the tab that was in front before it (a row here)...
  await chrome.locator('.list .item', { hasText: 'Plain tab' }).click();
  await tile(alpha.id).click();
  await expect(tile(alpha.id)).toHaveClass(/\bactive\b/);
  await bridge('item:close', { itemId: Object.entries((await state()).items).find(([, item]) => item.url === `${server.url}/a`)![0] });
  await expect.poll(front).toBe(plain);
  await expect(tile(alpha.id)).not.toHaveClass(/\blive\b/);
  // ...and opened again, it is at its tile, not a row.
  await menu('Reopen Closed Tab');
  await expect(tile(alpha.id)).toHaveClass(/\blive\b/);
  await expect(tile(alpha.id)).toHaveClass(/\bactive\b/);
  expect(await rows()).toEqual(['Plain tab']);
});

test('"Close Others" on a row closes the other rows: a tab at a tile or at a bookmark stays open', async () => {
  // The native menu is caught instead of shown.
  await mozel.app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  const alpha = (await state()).favorites.find((favorite) => favorite.url === `${server.url}/a`)!;
  const delta = (await state()).bookmarks.find((bookmark) => bookmark.url === `${server.url}/d`)!;
  await expect(tile(alpha.id)).toHaveClass(/\blive\b/);
  await expect(bookmarkRow(delta.id)).toHaveClass(/\blive\b/);
  await bridge('item:create', { kind: 'web', url: `${server.url}/e` });
  await expect.poll(rows).toEqual(['Plain tab', 'Epsilon']);
  await bridge('item:context-menu', { itemId: plain });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Close Others');
    if (!entry) throw new Error('no Close Others');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(rows).toEqual(['Plain tab']);
  // The two that are no rows are still open, each where it is shown.
  expect((await tabsAt(`${server.url}/a`)).length).toBe(1);
  expect((await tabsAt(`${server.url}/d`)).length).toBe(1);
  await expect(tile(alpha.id)).toHaveClass(/\blive\b/);
  await expect(bookmarkRow(delta.id)).toHaveClass(/\blive\b/);
});

test('the tile of an open favorite can be carried onto a page: its tab stands beside that page, and the tile rests', async () => {
  const { chrome } = mozel;
  const alpha = (await state()).favorites.find((favorite) => favorite.url === `${server.url}/a`)!;
  await expect(tile(alpha.id)).toHaveClass(/\blive\b/);
  // The plain tab is in front, alone; the tile is let go on the right edge of its pane.
  await chrome.locator('.list .item', { hasText: 'Plain tab' }).click();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  const pane = (await chrome.locator('.pane').first().boundingBox())!;
  await tile(alpha.id).dragTo(chrome.locator('.pane').first(), { targetPosition: { x: Math.round(pane.width - 14), y: Math.round(pane.height / 2) } });
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  // In a split it is a tab of the list (a cell of the split's row shows it); its tile is at rest.
  await expect(tile(alpha.id)).not.toHaveClass(/\blive\b/);
  await expect(chrome.locator('.list :is(.item, .pane-cell)', { hasText: 'Alpha' })).toBeVisible();
  const carried = Object.entries((await state()).items).find(([, item]) => item.url === `${server.url}/a`)!;
  expect(carried[1].favoriteId).toBeNull();
  // Left as it was found: that tab is closed, and the plain tab stands alone again.
  await bridge('item:close', { itemId: carried[0] });
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect.poll(rows).toEqual(['Plain tab']);
});

test('a tab at its place that joins a split is a tab of the list, in the split; and what belongs where is kept when Mozel is opened again', async () => {
  const { chrome } = mozel;
  const favorite = (await bridge('favorite:add', { url: `${server.url}/a`, title: 'Alpha' })) as { id: string };
  await tile(favorite.id).click();
  await expect(tile(favorite.id)).toHaveClass(/\blive\b/);
  const [alpha] = Object.entries((await state()).items).filter(([, item]) => item.url === `${server.url}/a`);
  // Beside the plain tab: both are panes of a split, which the list shows.
  await bridge('layout:set', { kind: 'columns', itemIds: [alpha![0], plain] });
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  await expect(tile(favorite.id)).not.toHaveClass(/\blive\b/);
  await expect(chrome.locator('.list :is(.item, .pane-cell)', { hasText: 'Alpha' })).toBeVisible();
  expect((await state()).items[alpha![0]]!.favoriteId).toBeNull();
  // The bookmark's tab of the test before is still at its row. Mozel is opened again: it still is.
  const delta = (await state()).bookmarks.find((bookmark) => bookmark.title === 'Delta')!;
  await expect(bookmarkRow(delta.id)).toHaveClass(/\blive\b/);
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  mozel = await launchMozel(userData);
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
  await expect(bookmarkRow(delta.id)).toHaveClass(/\blive\b/);
  expect((await rows()).some((text) => text.includes('Delta'))).toBe(false);
  expect((await tabsAt(`${server.url}/d`))[0]!.bookmarkId).toBe(delta.id);
});
