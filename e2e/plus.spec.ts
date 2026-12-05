// The sidebar's one menu of new things, from the + under the list and from a right-click on the sidebar (a rule's own
// items first; a row keeps its own menu), with eight items and an SF Symbol on each; the footer's three buttons from
// the left, Settings, History (the archive) and Downloads; and ⌘D, a new split on the right of the pane in front with
// the palette for it. Native menus are kept by the test instead of shown, and pressed from the main process. The
// search engine's host is mapped to nothing at launch, so that New Search Page opens its tab without anything leaving
// the machine.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MAX_PANES } from '../src/shared/layout.ts';
import { launchMozel, menuCommand, paletteShown, pressInMenu, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-plus-')));

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; itemIds: string[]; activeItemId: string | null; folds: string[]; groups: Array<{ id: string; name: string }> }>;
  items: Record<string, { id: string; kind: string; url?: string; title: string; filePath?: string | null }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const space = async () => {
  const s = await snap();
  return s.spaces.find((one) => one.id === s.activeSpaceId)!;
};
const front = async () => {
  const s = await snap();
  const id = s.spaces.find((one) => one.id === s.activeSpaceId)!.activeItemId;
  return id ? s.items[id]! : null;
};
const overlay = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
/** Whether the palette is on screen. */
const paletteUp = () => paletteShown(mozel);
/** The way the palette was last opened (its renderer hears it). */
const lastMode = () => overlay().evaluate(() => (window as unknown as { opened?: string[] }).opened?.at(-1) ?? null);
// The left sidebar's +: the right one's opens the desk for a new task.
const plus = () => mozel.chrome.locator('.space-open .newrow .newtab');
const COMMON = ['New Tab', 'New Search Page', '-', 'New Terminal', '-', 'New Board', '-', 'New Quick Chat', '-', 'New Folder'];
/** Each item of the menu that `open` brings up, and whether it carries a picture (an SF Symbol on macOS). */
async function picturesIn(open: () => Promise<unknown>): Promise<string[]> {
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __keptMenu?: Electron.Menu; __ownPopup?: unknown };
    delete g.__keptMenu;
    const proto = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    g.__ownPopup = proto.popup;
    proto.popup = function (this: Electron.Menu) {
      g.__keptMenu = this;
    };
  });
  await open();
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __keptMenu?: Electron.Menu }).__keptMenu !== undefined)).toBe(true);
  return mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __keptMenu?: Electron.Menu; __ownPopup?: unknown };
    (Menu.prototype as unknown as { popup: unknown }).popup = g.__ownPopup;
    return g.__keptMenu!.items.filter((item) => item.type !== 'separator').map((item) => {
      const picture = item.icon;
      const has = typeof picture === 'object' && picture !== null && !picture.isEmpty();
      return `${item.label}: ${has ? 'picture' : 'none'}`;
    });
  });
}

test.beforeAll(async () => {
  server = await startServer({
    '/': '<!doctype html><title>Front</title><p>front</p>',
    '/two': '<!doctype html><title>Second page</title><p>two</p>',
    '/three': '<!doctype html><title>Third page</title><p>three</p>',
  });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain', '--host-resolver-rules=MAP www.google.com ~NOTFOUND'], env: { MOZEL_AGENT_ENV: 'inherit' } });
  await bridge('settings:set', { notesDir: path.join(base, 'notes') });
  await overlay().keyboard.press('Escape');
  await overlay().evaluate(() => {
    const w = window as unknown as { mozel: { on: (c: string, f: (p: unknown) => void) => void }; opened: string[] };
    w.opened = [];
    w.mozel.on('palette:open', (p) => w.opened.push((p as { mode: string }).mode));
  });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item.active .label')).toHaveText('Front');
  await mozel.chrome.mouse.move(900, 400);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel?.close();
  await server?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the + opens the menu of new things, the user’s eight in their order, each with its picture; each item makes what it names', async () => {
  const { chrome } = mozel;
  await expect(plus()).toHaveAttribute('aria-haspopup', 'menu');
  // No folder button beside it.
  await expect(chrome.locator('.space-open .newrow > *')).toHaveCount(1);
  await expect(chrome.locator('.space-open .newrow .newfolder')).toHaveCount(0);
  await mozel.app.evaluate(({ clipboard }) => clipboard.writeText('just words, not an address'));
  expect(await pressInMenu(mozel, () => plus().click())).toEqual(COMMON);
  expect(await picturesIn(() => plus().click())).toEqual(COMMON.filter((label) => label !== '-').map((label) => `${label}: picture`));
  const kinds = async () => Object.values((await snap()).items).map((item) => item.kind).sort();
  // New Tab: the palette, as ⌘T opens it.
  await pressInMenu(mozel, () => plus().click(), 'New Tab');
  await expect.poll(paletteUp).toBe(true);
  expect(await lastMode()).toBe('new');
  await overlay().keyboard.press('Escape');
  await expect.poll(paletteUp).toBe(false);
  // A terminal, a board: each in front once made.
  for (const [label, kind] of [['New Terminal', 'terminal'], ['New Board', 'board']] as const) {
    const before = (await kinds()).length;
    await pressInMenu(mozel, () => plus().click(), label);
    await expect.poll(async () => (await kinds()).length).toBe(before + 1);
    await expect.poll(async () => (await front())?.kind).toBe(kind);
  }
  expect(((await front()) as { path?: string } | undefined)?.path).toMatch(/\.board$/);
  // A quick chat: an empty chat tab on the left, the keyboard in its field.
  await pressInMenu(mozel, () => plus().click(), 'New Quick Chat');
  await expect.poll(async () => (await front())?.kind).toBe('agent');
  await expect(chrome.locator('.pane.active .cv.cv-draft .cv-input')).toBeFocused();
  // A folder: made, with its name to be typed.
  await pressInMenu(mozel, () => plus().click(), 'New Folder');
  const name = chrome.locator('.list .tab-group-head input.rename');
  await expect(name).toBeFocused();
  await name.fill('Kept');
  await name.press('Enter');
  await expect(chrome.locator('.list .tab-group-head .name', { hasText: /^Kept$/ })).toHaveCount(1);
  // An address on the clipboard changes nothing here (Paste and Go is the address field's).
  await mozel.app.evaluate(({ clipboard }, url) => clipboard.writeText(url), `${server.url}/three`);
  expect(await pressInMenu(mozel, () => plus().click())).toEqual(COMMON);
  // New Search Page: the search engine's own page, in a new tab in front. Its host resolves to nothing in this test
  // (asked first, so that a rule that did not hold cannot reach the real site).
  expect(await mozel.app.evaluate(async ({ net }) => net.fetch('https://www.google.com/').then(() => 'reached', (err: unknown) => String(err)))).toContain('ERR_NAME_NOT_RESOLVED');
  const pages = async () => Object.values((await snap()).items).filter((item) => item.kind === 'web').length;
  const before = await pages();
  await pressInMenu(mozel, () => plus().click(), 'New Search Page');
  await expect.poll(pages).toBe(before + 1);
  await expect.poll(async () => (await front())?.url).toBe('https://www.google.com/');
});

test('a right-click on the sidebar opens the same menu; on a rule its section’s items come first; a row keeps its own menu', async () => {
  const { chrome } = mozel;
  await mozel.app.evaluate(({ clipboard }) => clipboard.writeText(''));
  // The open room under the list.
  const room = await chrome.evaluate(() => {
    const open = document.querySelector('.space-open')!.getBoundingClientRect();
    const row = document.querySelector('.space-open .newrow')!.getBoundingClientRect();
    return { x: Math.round(open.left + 120), y: Math.round((row.bottom + open.bottom) / 2) };
  });
  expect(room.y).toBeGreaterThan(0);
  expect(await chrome.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.space-open') !== null, room)).toBe(true);
  expect(await pressInMenu(mozel, () => chrome.mouse.click(room.x, room.y, { button: 'right' }))).toEqual(COMMON);
  // A rule: its fold first; the bookmarks' rule also makes a folder of bookmarks.
  const rest = chrome.locator('.side-rule.rest-rule > .rule-line');
  expect(await pressInMenu(mozel, () => rest.click({ button: 'right' }))).toEqual(['Fold Other Tabs', '-', ...COMMON]);
  const marks = chrome.locator('.bookmarks-head > .rule-line');
  expect(await pressInMenu(mozel, () => marks.click({ button: 'right' }))).toEqual(['Fold Bookmarks', 'New Bookmark Folder', '-', ...COMMON]);
  await pressInMenu(mozel, () => marks.click({ button: 'right' }), 'Fold Bookmarks');
  await expect.poll(async () => (await space()).folds).toEqual(['bookmarks']);
  expect((await pressInMenu(mozel, () => marks.click({ button: 'right' }), 'Unfold Bookmarks'))[0]).toBe('Unfold Bookmarks');
  await expect.poll(async () => (await space()).folds).toEqual([]);
  // New Bookmark Folder: a folder's name to type, in the bookmarks.
  await pressInMenu(mozel, () => marks.click({ button: 'right' }), 'New Bookmark Folder');
  const field = chrome.locator('.bookmarks-section .bmk-folder input.rename');
  await expect(field).toBeVisible();
  await field.press('Escape');
  // A tab's row keeps its own menu.
  const tabMenu = await pressInMenu(mozel, () => chrome.locator('.list .item', { hasText: 'Front' }).first().click({ button: 'right' }));
  expect(tabMenu).not.toContain('New Split');
  expect(tabMenu.length).toBeGreaterThan(3);
  // The search field keeps the text's own menu (none of Mozel's).
  await chrome.locator('.search-row .filter-input').click({ button: 'right' });
  await chrome.keyboard.press('Escape');
});

test('the footer, from the left: Settings, History (the archive), Downloads; no terminal or board', async () => {
  const { chrome } = mozel;
  const titles = await chrome.locator('.sidebar .footer .dock > button').evaluateAll((buttons) => buttons.filter((button) => (button as HTMLElement).getClientRects().length > 0).map((button) => (button as HTMLElement).title));
  expect(titles).toEqual(['Settings', 'History', 'Downloads']);
  const boxes = await chrome.locator('.sidebar .footer .dock > button:visible').evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().left)));
  expect([...boxes].sort((a, b) => a - b)).toEqual(boxes);
  const footer = (await chrome.locator('.sidebar .footer').boundingBox())!;
  expect(boxes[0]! - footer.x).toBeLessThan(20);
  await expect(chrome.locator('.sidebar .footer svg[data-icon="history"]')).toHaveCount(1);
  // Each opens its place, and closes it again.
  await chrome.locator('.sidebar .dock > button[title="Settings"]').click();
  await expect(chrome.locator('.panel.settings')).toBeVisible();
  await chrome.locator('.sidebar .dock > button[title="Settings"]').click();
  await expect(chrome.locator('.panel.settings')).toBeHidden();
  await chrome.locator('.sidebar .dock > button[title="History"]').click();
  await expect(chrome.locator('.panel.history')).toBeVisible();
  // Its second page holds the archived tabs and quick chats.
  await expect(chrome.locator('.panel.history').getByRole('button', { name: 'Archived' })).toBeVisible();
  await chrome.locator('.sidebar .dock > button[title="History"]').click();
  await expect(chrome.locator('.panel.history')).toBeHidden();
  await chrome.locator('.sidebar .dock > button[title="Downloads"]').click();
  await expect(chrome.locator('.sidebar .downloads')).toBeVisible();
  await chrome.locator('.sidebar .dock > button[title="Downloads"]').click();
  await expect(chrome.locator('.sidebar .downloads')).toBeHidden();
});

test('⌘D (New Split): the pane in front splits, an empty pane on its right and the palette for it; what is chosen opens there; Escape takes it away; four panes at most', async () => {
  const { chrome } = mozel;
  const pages = () => chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.pane')].filter((pane) => pane.getClientRects().length > 0).map((pane) => Math.round(pane.getBoundingClientRect().left)));
  // A tab at /three, loaded (chosen later as an open tab), then one page in front, alone.
  await bridge('item:open-url', { input: `${server.url}/three`, background: false });
  await expect.poll(async () => Object.values((await snap()).items).some((item) => item.url === `${server.url}/three` && item.title === 'Third page')).toBe(true);
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await bridge('layout:set', { kind: 'single' });
  await expect.poll(async () => (await pages()).length).toBe(1);
  const count = async () => Object.keys((await snap()).items).length;
  const before = await count();
  // ⌘D: two panes, the new one on the right and in front, empty; the palette open for it, "this tab".
  await menuCommand(mozel, 'New Split');
  await expect.poll(async () => (await pages()).length).toBe(2);
  await expect.poll(paletteUp).toBe(true);
  expect(await lastMode()).toBe('current');
  const made = (await front())!;
  expect(made.kind).toBe('web');
  expect(made.url).toBe('');
  const panes = await chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.pane')].filter((pane) => pane.getClientRects().length > 0).map((pane) => ({ left: Math.round(pane.getBoundingClientRect().left), active: pane.classList.contains('active') })));
  expect(panes.sort((a, b) => a.left - b.left).map((pane) => pane.active)).toEqual([false, true]);
  // An address typed there opens in that pane.
  const field = overlay().locator('.palette input');
  await expect(field).toBeFocused();
  await field.fill(`${server.url}/two`);
  await expect(overlay().locator('.result').first()).toContainText(`${server.url}/two`);
  await field.press('Enter');
  await expect.poll(async () => (await snap()).items[made.id]?.url).toBe(`${server.url}/two`);
  await expect.poll(async () => (await pages()).length).toBe(2);
  expect(await count()).toBe(before + 1);

  // Escape with nothing chosen: the empty pane goes again, and its tab with it.
  await menuCommand(mozel, 'New Split');
  await expect.poll(async () => (await pages()).length).toBe(3);
  await expect.poll(paletteUp).toBe(true);
  await field.press('Escape');
  await expect.poll(async () => (await pages()).length).toBe(2);
  await expect.poll(count).toBe(before + 1);

  // An open tab chosen there takes the pane's place; the empty tab goes. (The tab opened at the start, the only one at
  // that address.)
  const third = Object.values((await snap()).items).find((item) => item.url === `${server.url}/three`)!.id;
  await bridge('item:activate', { itemId: made.id });
  await menuCommand(mozel, 'New Split');
  await expect.poll(async () => (await pages()).length).toBe(3);
  await field.fill('Third page');
  // (The open tab, "Switch to": not the page of the same name in the history, which would open in the new pane.)
  const open = overlay().locator('.result', { hasText: 'Third page' }).filter({ hasText: 'Switch to' }).first();
  await expect(open).toBeVisible();
  await open.click();
  await expect.poll(async () => (await front())?.id).toBe(third);
  await expect.poll(async () => (await pages()).length).toBe(3);
  await expect.poll(count).toBe(before + 1);
  expect(Object.values((await snap()).items).filter((item) => item.kind === 'web' && item.url === '')).toEqual([]);
  // In the split, on the right of the pane that was in front.
  // (The panes' titles as the split's map in the top row names its cells, left to right: one bar.)
  const shown = await chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.stage-bar .split-map .map-cell')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((cell) => (cell.getAttribute('aria-label') ?? '').split(' — ')[0]));
  expect(shown).toEqual(['Front', 'Second page', 'Third page']);

  // Up to the most a split holds (MAX_PANES, eight), one pane each; at eight a toast says so and nothing changes.
  for (let n = 4; n <= MAX_PANES; n++) {
    await menuCommand(mozel, 'New Split');
    await expect.poll(async () => (await pages()).length).toBe(n);
    await expect.poll(paletteUp).toBe(true);
    await field.fill(`${server.url}/two`);
    await expect(overlay().locator('.result').first()).toContainText(`${server.url}/two`);
    await field.press('Enter');
    await expect.poll(paletteUp).toBe(false);
  }
  const items = await count();
  await menuCommand(mozel, 'New Split');
  await expect(chrome.locator('.toast')).toContainText(`A split holds ${MAX_PANES} panes at most`);
  expect(await paletteUp()).toBe(false);
  expect((await pages()).length).toBe(MAX_PANES);
  expect(await count()).toBe(items);
  // (The stage's report of eight panes is taken, not refused.)
  expect(mozel.errors().filter((line) => line.includes('Rejected'))).toEqual([]);
  await bridge('layout:set', { kind: 'single' });
});
