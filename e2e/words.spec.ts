// No part of the sidebar wears a label: its only words are the user's own (titles, names) beside numbers and keys.
// What the labels would say is carried by shape, kept as the names of the regions for assistive technology, and as
// tooltips for the pointer.
import { expect, test } from '@playwright/test';
import { bookmarksIn, launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string; itemIds: string[] }>;
  items: Record<string, { kind: string; title: string }>;
}
const state = async () => (await bridge('state:get')) as Snapshot;
/** Every word the sidebar shows between the address field and the dock: the spaces, the favorites, the list (its projects, bookmarks and tabs). */
const words = () => mozel.chrome.locator('.sidebar .fleet, .sidebar .favorites, .sidebar .space-open').evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText).join('\n'));
/** Labels the sidebar must not show. */
const LABELS = /spaces|library|bookmarks|favorites|pinned|new tab|panes|waiting|running|drop/i;
const box = async (selector: string) => (await mozel.chrome.locator(selector).first().boundingBox())!;
/** The same for a disc of the strip, read in one go: the discs are drawn again whenever the state changes. */
const discBox = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }, selector);

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Alpha page</title><h1>Alpha</h1>',
    '/two': '<title>Beta page</title><p>two</p>',
    '/three': '<title>Gamma page</title><p>three</p>',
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

test('a fresh sidebar has no labels: the regions keep their names for assistive technology, empty places are outlines', async () => {
  const { chrome } = mozel;
  // The only words: the space's name, the tab's title, the key that opens a tab.
  expect(await words()).not.toMatch(LABELS);
  await expect(chrome.locator('.sidebar .section-label')).toHaveCount(0);
  // What the labels said is still there for assistive technology…
  for (const [region, name] of [['.favorites', 'Favorites'], ['.fleet', 'Spaces'], ['.bookmarks-section', 'Bookmarks']] as const) {
    await expect(chrome.locator(`.sidebar ${region}`)).toHaveAttribute('role', 'group');
    await expect(chrome.locator(`.sidebar ${region}`)).toHaveAttribute('aria-label', name);
  }
  // …and for the pointer. A plus stands where the next tab's icon will be; it opens the menu of new things.
  const newTab = chrome.locator('.space-open .newtab');
  await expect(newTab).toHaveAttribute('aria-label', 'New');
  await expect(newTab).toHaveAttribute('aria-haspopup', 'menu');
  await expect(newTab).toHaveAttribute('title', /^New: a tab, a split, a terminal/);
  const plus = (await box('.newtab svg[data-icon="plus"]'));
  const favicon = (await box('.list > .item .ico'));
  expect(Math.abs(plus.x + plus.width / 2 - (favicon.x + favicon.width / 2))).toBeLessThanOrEqual(1);

  // Nothing is kept yet: one empty tile with a star; no bookmarks' section (a section with nothing in it has no rule), and
  // the place for the first bookmark, a dashed outline with the ribbon and no word, shows only while a tab is carried.
  const star = chrome.locator('.favorites .fav-empty');
  await expect(star).toBeVisible();
  await expect(star.locator('svg[data-icon="star"]')).toBeVisible();
  await expect(star).toHaveAttribute('title', /^Favorites: drop a tab here/);
  expect((await star.boundingBox())!.width).toBeLessThan(60); // a tile, not a banner
  // No bookmark: their rule stands, its ribbon and no word (no number either, for none).
  const ruleOf = chrome.locator('.bookmarks-head');
  await expect(ruleOf).toBeVisible();
  await expect(ruleOf.locator('> .rule-sign svg[data-icon="bookmark"]')).toBeVisible();
  expect(await ruleOf.evaluate((el) => (el as HTMLElement).innerText.trim())).toBe('');
  await expect(ruleOf.locator('> .rule-sign')).toHaveAttribute('aria-label', 'Fold bookmarks');
});

test('round is a space: the empty disc after the last one makes the next', async () => {
  const { chrome } = mozel;
  const add = chrome.locator('.fleet .space-add');
  await expect(add).toHaveAttribute('aria-label', 'New space');
  await expect(add).toHaveAttribute('title', 'New space');
  // It stands in the row of the spaces, after the last one, and is a disc as they are.
  const centre = (b: { y: number; height: number }) => b.y + b.height / 2;
  const pill = await discBox('.spaces .space.active');
  const empty = await box('.fleet .space-add');
  expect(Math.abs(centre(empty) - centre(pill))).toBeLessThanOrEqual(0.5);
  expect(empty.x).toBeGreaterThan(pill.x + pill.width);
  expect([Math.round(empty.width), Math.round(empty.height)]).toEqual([22, 22]);
  expect(empty.y).toBeLessThan((await box('.newtab')).y);

  await add.click();
  await expect(chrome.locator('.spaces .space')).toHaveCount(2);
  // Still after the last space, and as large as the disc the closed one has become.
  const home = (await state()).spaces[0]!;
  const homeDisc = chrome.locator(`.space[data-id="${home.id}"]`);
  const closed = await discBox(`.space[data-id="${home.id}"]`);
  expect([Math.round(closed.width), Math.round(closed.height)]).toEqual([22, 22]);
  expect((await box('.fleet .space-add')).x).toBeGreaterThan((await discBox('.spaces .space.active')).x);
  expect(Math.abs(centre(await box('.fleet .space-add')) - centre(closed))).toBeLessThanOrEqual(0.5);
  // A closed space is its letter: what it is called and how much it holds are in its tooltip and its name for assistive technology.
  await expect(homeDisc).toHaveText('H');
  await expect(homeDisc).toHaveAttribute('title', `Home · ${home.itemIds.length} tab`);
  await expect(homeDisc).toHaveAttribute('aria-label', 'Space Home');
  expect(await words()).not.toMatch(LABELS);
  await homeDisc.click();
  await expect(homeDisc).toHaveAttribute('aria-current', 'true');
  await expect(homeDisc.locator('.name')).toHaveText('Home');
});

test('pinned rows, an empty folder and a split say what they are without words', async () => {
  const { chrome } = mozel;
  // Pinned: under a rule that carries a pin, and the rest under a rule of its own.
  const alpha = (await state()).spaces[0]!.itemIds[0]!;
  await bridge('item:open-url', { input: `${server.url}/two`, background: true });
  await expect(chrome.locator('.list .item', { hasText: 'Beta page' })).toBeVisible();
  await expect(chrome.locator('.pin-rule')).toBeHidden();
  await bridge('item:pin', { itemId: alpha, pinned: true });
  const line = chrome.locator('.space-open .side-rule.pin-rule');
  await expect(line).toBeVisible();
  await expect(line.locator('svg[data-icon="pin"]')).toBeVisible();
  // No word and no number on it; its sign names what a press does.
  expect(await line.evaluate((el) => (el as HTMLElement).innerText.trim())).toBe('');
  await expect(line.locator('> .rule-sign')).toHaveAttribute('title', 'Fold pinned tabs');
  await expect(line.locator('> .rule-sign')).toHaveAttribute('aria-label', 'Fold pinned tabs');
  await expect(chrome.locator('.list.pinned')).toHaveAttribute('aria-label', 'Pinned');
  const lineBox = (await line.boundingBox())!;
  const rest = (await box('.space-open .side-rule.rest-rule'));
  expect(lineBox.y).toBeLessThan((await box('.list.pinned .item')).y);
  expect(rest.y).toBeGreaterThan((await box('.list.pinned .item')).y);
  expect(rest.y).toBeLessThan((await box('.list:not(.pinned) > .item')).y);
  // The ordinary section's rule: its globe, no word and no number (the broom says none).
  await expect(chrome.locator('.space-open .side-rule.rest-rule > .rule-sign svg[data-icon="globe"]')).toHaveCount(1);
  await expect(chrome.locator('.space-open .side-rule.rest-rule')).toHaveText('', { useInnerText: true });

  // An empty folder: its place for tabs is an outline.
  await bridge('group:create-empty', { name: 'Later' });
  const place = chrome.locator('.tab-group .group-empty');
  await expect(place).toBeVisible();
  await expect(place).toHaveText('');
  await expect(place).toHaveAttribute('title', 'Drop tabs or splits here');
  expect(await place.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed');

  // A split: one row, a cell for each pane with its page's title; its sign is its panes, drawn; no word of its own.
  await bridge('item:open-url', { input: `${server.url}/three`, background: false });
  await expect(chrome.locator('.list .item', { hasText: 'Gamma page' })).toBeVisible();
  await bridge('layout:set', { kind: 'columns' });
  const head = chrome.locator('.panes-row');
  await expect(head.locator('.pane-cell')).toHaveCount(2);
  await expect(head.locator('.panes-grip svg.layout-glyph')).toHaveCount(1);
  // A row that would take a dragged one into a split shows the mark of a split, not the word.
  const row = chrome.locator('.list.pinned .item').first();
  await row.evaluate((el) => el.classList.add('drop-into'));
  expect(await row.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('""');
  expect(await row.evaluate((el) => parseFloat(getComputedStyle(el, '::after').width))).toBeGreaterThan(8);
  await row.evaluate((el) => el.classList.remove('drop-into'));

  expect(await words()).not.toMatch(LABELS);
});

test('the library fills: tiles for favorites, rows under the ribbon, and still no words of its own', async () => {
  const { chrome } = mozel;
  await bridge('favorite:add', { url: `${server.url}/two`, title: 'Beta page' });
  await expect(chrome.locator('.favorites .fav')).toHaveCount(1);
  await expect(chrome.locator('.favorites .fav-empty')).toHaveCount(0);
  await bridge('bookmark:add', { url: `${server.url}/three`, title: 'Gamma page', folder: 'Reading' });
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  await expect(chrome.locator('.bookmarks-head .chev')).toHaveAttribute('title', 'Fold bookmarks');
  await expect(chrome.locator('.bookmarks-head .chev')).toHaveAttribute('aria-label', 'Fold bookmarks');
  // The ribbon on their rule folds and unfolds them, as the word did.
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(0);
  await expect(chrome.locator('.bookmarks-head .chev')).toHaveAttribute('aria-expanded', 'false');
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(1);
  // What is on show: names, titles and numbers. No key is named anywhere.
  const shown = (await words()).split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const own = new Set(['Home', 'Space 2', 'Alpha page', 'Beta page', 'Gamma page', 'Later', 'Reading', 'Split']);
  const rest = shown.filter((line) => !own.has(line) && !/^\d+$/.test(line) && !/^[A-Z]$/.test(line));
  expect(rest, JSON.stringify(shown)).toEqual([]);
});

test('a list that begins to scroll keeps its rows as wide as they were: the marks at their end do not jump', async () => {
  const { chrome } = mozel;
  const list = chrome.locator('.space-open .list:not(.pinned)');
  const scrolls = () => list.evaluate((el) => el.scrollHeight > el.clientHeight);
  /** Where a plain row of the list stands (read in one go: rows are redrawn while pages load). */
  const rowBox = () =>
    list.evaluate((el) => {
      const row = el.querySelector(':scope > .item');
      const rect = row?.getBoundingClientRect();
      return rect ? [rect.x, rect.width] : null;
    });
  await bridge('item:open-url', { input: `${server.url}/two?first`, background: true });
  await expect(chrome.locator('.list:not(.pinned) > .item')).not.toHaveCount(0);
  expect(await scrolls()).toBe(false);
  const before = await rowBox();
  expect(before).not.toBeNull();
  // More tabs than the sidebar has room for: the list scrolls inside the open space.
  for (let i = 0; i < 24; i++) await bridge('item:open-url', { input: `${server.url}/two?${i}`, background: true });
  await expect.poll(scrolls).toBe(true);
  expect(await rowBox()).toEqual(before);
});

test('bookmarks past the panel scroll with the list: their rows keep their height', async () => {
  const { chrome } = mozel;
  for (let i = 0; i < 30; i++) await bridge('bookmark:add', { url: `${server.url}/three?b=${i}`, title: `Bookmark ${i + 1}`, folder: ['Reading', 'Work', 'Later'][i % 3] });
  await expect.poll(() => bookmarksIn(mozel)).toBe(31);
  const list = chrome.locator('.space-open .list:not(.pinned)');
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(true);
  // The rows are flex items of a part that scrolls and would give way first: a folder's row and a bookmark's are as tall
  // as the list says, however many there are.
  const heights = await chrome.locator('.bookmarks-section').evaluate((el) => [...new Set([...el.querySelectorAll(':scope > .bmk, :scope > .bmk-folder')].map((row) => Math.round(row.getBoundingClientRect().height)))]);
  expect(heights).toEqual([28]);
});
