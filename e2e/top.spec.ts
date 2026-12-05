// Tiles on Top: favorites are launchers and stand right under the address field, in rows of six, two rows when folded.
// Bookmarks are a store: they keep to the bottom, and the tabs take the height first; the card gets what they leave.
import { expect, test } from '@playwright/test';
import { bookmarksIn, launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const shell = async () => ((await bridge('settings:get')) as { shell: { favoritesOpen: boolean; bookmarksOpen: boolean } }).shell;
const box = async (selector: string) => (await mozel.chrome.locator(selector).first().boundingBox())!;
const addFavorites = async (from: number, to: number) => {
  for (let i = from; i < to; i++) await bridge('favorite:add', { url: `${server.url}/fav?n=${i}`, title: `Favorite ${i + 1}` });
};
/** Two rows of tiles, with the grid's own padding: 10 + 32 + 6 + 32 + 2. */
const TWO_ROWS = 82;

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Alpha page</title><h1>Alpha</h1>',
    '/two': '<title>Beta page</title><p>two</p>',
    '/fav': '<title>A favorite</title><p>fav</p>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Alpha page' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('favorites stand under the address field and the list under them', async () => {
  const { chrome } = mozel;
  // Top to bottom: the address, the strip of spaces, the favorites (one empty tile for now), the list (the bookmarks stand
  // in it, under the projects), the dock.
  const tops: number[] = [];
  for (const part of ['.fleet', '.favorites', '.space-open', '.footer']) tops.push((await box(`.sidebar ${part}`)).y);
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  await expect(chrome.locator('.sidebar .favorites .fav-empty')).toBeVisible();
  // No bookmark yet: their rule stands in the list (where the first one goes), nothing at the foot of the sidebar.
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);

  // (Folding puts the sidebar away whole; there is no rail of icons.)
  await addFavorites(0, 1);
  await expect(chrome.locator('.sidebar .favorites .fav:not(.fav-empty)')).toHaveCount(1);
});

test('two rows of six, then a tile that stands for the rest and unfolds them', async () => {
  const { chrome } = mozel;
  const tiles = chrome.locator('.favorites .fav');
  const more = chrome.locator('.favorites .fav-more');
  const gridHeight = async () => Math.round((await box('.sidebar .favorites')).height);
  // Twelve fit: two full rows and nothing else.
  await addFavorites(1, 12);
  await expect(tiles).toHaveCount(12);
  await expect(more).toHaveCount(0);
  expect(await gridHeight()).toBe(TWO_ROWS);
  // A thirteenth: eleven stay, and the twelfth place stands for the rest (its chevron, no number).
  await addFavorites(12, 13);
  await expect(tiles).toHaveCount(11);
  await expect(more).toHaveText('');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveAttribute('aria-label', 'Show every favorite');
  expect(await gridHeight()).toBe(TWO_ROWS);
  // It is a tile among the tiles: the same size, in the same row, after the last one (the tiles that just came in settle first).
  await expect
    .poll(async () => {
      const last = (await tiles.last().boundingBox())!;
      const fold = (await more.boundingBox())!;
      const same = (a: number, b: number) => Math.abs(a - b) < 0.5;
      return [same(fold.width, last.width), same(fold.height, last.height), same(fold.y, last.y), fold.x > last.x];
    })
    .toEqual([true, true, true, true]);
  // More favorites land behind the fold: the tiles stay folded.
  await addFavorites(13, 15);
  await expect(tiles).toHaveCount(11);
  expect(await gridHeight()).toBe(TWO_ROWS);
  expect((await shell()).favoritesOpen).toBe(false);

  // The tile unfolds them all, and folds them again; main remembers which.
  const tabsBefore = (await box('.sidebar .space-open')).y;
  await more.click();
  await expect(tiles).toHaveCount(15);
  await expect(more).toHaveClass(/open/);
  await expect(more).toHaveText('');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  expect(await gridHeight()).toBe(TWO_ROWS + 38);
  expect((await box('.sidebar .space-open')).y).toBe(tabsBefore + 38); // the tabs give way by one row
  await expect.poll(async () => (await shell()).favoritesOpen).toBe(true);
  // From the keyboard too.
  await more.focus();
  await chrome.keyboard.press('Enter');
  await expect(tiles).toHaveCount(11);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await shell()).favoritesOpen).toBe(false);
});

test('the bookmarks stand in the list and scroll with it; folded, they give their rows to the tabs', async () => {
  const { chrome } = mozel;
  const list = chrome.locator('.space-open .list:not(.pinned)');
  const scrolls = () => list.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  // Thirty bookmarks in folders: a section of the list, under its rule, before the tabs.
  for (let i = 0; i < 30; i++) await bridge('bookmark:add', { url: `${server.url}/two?b=${i}`, title: `Bookmark ${i + 1}`, folder: ['Reading', 'Work', 'Later'][i % 3] });
  await expect.poll(() => bookmarksIn(mozel)).toBe(30);
  const firstTab = () => chrome.evaluate(() => Math.round(document.querySelector('.space-open .list:not(.pinned) > .item')!.getBoundingClientRect().top));
  const rule = await box('.bookmarks-head');
  expect(rule.y).toBeLessThan(await firstTab());
  // Twenty-five tabs: one list scrolls, the bookmarks and the tabs together; nothing has a scroller of its own.
  for (let i = 0; i < 25; i++) await bridge('item:open-url', { input: `${server.url}/two?t=${i}`, background: true });
  await expect.poll(scrolls).toBe(true);
  expect(await chrome.locator('.bookmarks-section').evaluate((el) => getComputedStyle(el).overflowY)).toBe('visible');
  // The spaces and the plus under the tabs are all still in sight.
  for (const part of ['.spaces > .space', '.newtab', '.fleet .space-add']) await expect(chrome.locator(part).first()).toBeInViewport();

  // Folded, the section is its rule (the ribbon pressed), and the tabs move up into the rows it gave back.
  await list.evaluate((el) => (el.scrollTop = 0));
  const before = await firstTab();
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
  await expect.poll(async () => before - (await firstTab())).toBeGreaterThan(30 * 28);
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-section .bmk-folder')).toHaveCount(3);
});

test('unfolded favorites come back unfolded after a restart', async () => {
  await mozel.chrome.locator('.favorites .fav-more').click();
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(15);
  await expect.poll(async () => (await shell()).favoritesOpen).toBe(true);
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(15);
  await expect(mozel.chrome.locator('.favorites .fav-more')).toHaveClass(/open/);
});
