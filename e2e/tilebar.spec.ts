// The bar in the window's top row: one bar, for the pane with the keyboard, beside the sidebar's own row; in a split a
// small map of the split at its head, a cell per pane, that gives a pane the keyboard (by a press or by the keys), moves
// it (dragged) and has its menu. No pane has a bar of its own: a page begins at its pane's top.
import { expect, test, type Locator } from '@playwright/test';
import { launchMozel, menuCommand, paletteShown, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let a = '';
let b = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
interface Snapshot {
  spaces: Array<{ activeItemId: string | null; itemIds: string[]; layout: { itemIds: string[] } | null }>;
  items: Record<string, { kind: string; url?: string; title: string; sessionId?: string }>;
}
const state = async () => (await bridge('state:get')) as Snapshot;
const active = async () => (await state()).spaces[0]!.activeItemId;
/** The native views that show, with their rectangles, by the end of their address. */
const views = () =>
  mozel.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children
      .filter((v) => 'webContents' in v)
      .map((v) => ({ url: (v as unknown as { webContents: Electron.WebContents }).webContents.getURL(), visible: v.getVisible(), ...v.getBounds() })),
  );
const overlayShown = () => paletteShown(mozel);
const overlayPage = () => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
/** The one bar, and the cells of the split's map. */
const bar = (): Locator => mozel.chrome.locator('.stage-bar .pane-header');
const cells = (): Locator => mozel.chrome.locator('.stage-bar .split-map .map-cell');
const title = (): Promise<string> => bar().locator('.pane-title').innerText();
/** Each cell's box, in the window's points. */
const cellBoxes = () => cells().evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
/** Every native menu Mozel pops up is kept for the test instead (Menu's popup). */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu | null };
    g.__menu = null;
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const menuLabels = () => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu | null }).__menu?.items.map((item) => item.label) ?? null);
/** Each motion started on the bar's own element (its words coming in when the pointer changed the pane). */
const fades = () => mozel.chrome.evaluate(() => (window as unknown as { __barFades?: number }).__barFades ?? 0);

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Front page</title><h1>Front</h1>',
    '/two': '<title>Second page</title><p>two</p>',
    '/three': '<title>Third page</title><p>three</p>',
  });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  a = ((await bridge('item:create', { kind: 'web', url: `${server.url}/` })) as { itemId: string }).itemId;
  b = ((await bridge('item:create', { kind: 'web', url: `${server.url}/three` })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Third page' })).toBeVisible();
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Front page' })).toBeVisible();
  // Count what the bar animates: its words come in only after a press in the chrome.
  await mozel.chrome.evaluate(() => {
    const proto = Element.prototype as unknown as { animate: (this: Element, ...args: Parameters<Element['animate']>) => Animation };
    // The method itself, unbound: it is called on each element below.
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')!.value as (this: Element, ...args: Parameters<Element['animate']>) => Animation;
    const w = window as unknown as { __barFades: number };
    w.__barFades = 0;
    proto.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      if (this.classList.contains('pane-header')) w.__barFades += 1;
      return own.apply(this, args);
    };
  });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a page alone has the bar in the window\'s top row, beside the sidebar\'s own; the page begins at its pane\'s top', async () => {
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: b });
  await expect(chrome.locator('.pane')).toHaveCount(1);
  // One bar in the whole window, and none on a pane.
  await expect(chrome.locator('.pane-header')).toHaveCount(1);
  await expect(chrome.locator('.pane .pane-header')).toHaveCount(0);
  await expect(bar()).toBeVisible();
  // In the top row: as high as the sidebar's own row, level with it, to the right of it.
  const [row, side, pane] = await Promise.all([bar().boundingBox(), chrome.locator('.sidebar:not(.sidebar-right) > .titlebar').boundingBox(), chrome.locator('.pane').boundingBox()]);
  expect([row!.y, row!.height]).toEqual([side!.y, side!.height]);
  expect([row!.y, row!.height]).toEqual([0, 40]);
  expect(row!.x).toBeGreaterThanOrEqual(side!.x + side!.width);
  // The pane begins under the row, and the page at the pane's top (keeping clear of its 1-point ring on every side).
  expect(pane!.y).toBe(40);
  await expect.poll(async () => (await views()).filter((v) => v.visible).map((v) => [v.y, v.height])).toEqual([[pane!.y + 1, pane!.height - 2]]);
  // What a page alone has: back, forward and reload, its address; no map, no Focus and no Remove (a split's).
  expect(await bar().locator('.pane-nav button').evaluateAll((buttons) => buttons.map((button) => (button as HTMLButtonElement).title))).toEqual(['Back', 'Forward', 'Reload']);
  await expect(bar().locator('.pane-address .host')).toContainText('127.0.0.1');
  expect(await title()).toBe('Third page');
  await expect(chrome.locator('.stage-bar .split-map')).toBeHidden();
  await expect(bar().locator(':scope > .iconbtn:visible')).toHaveCount(0);
  for (const button of await bar().locator('.pane-nav button, .pane-tools > button').all()) {
    const box = (await button.boundingBox())!;
    expect([box.width, box.height]).toEqual([28, 28]);
  }
  // The sidebar has no such buttons (the strip of what plays has its own Back and Forward 10 seconds).
  await expect(chrome.locator('.sidebar button[title^="Back"]:not(.nowp *), .sidebar button[title^="Forward"]:not(.nowp *), .sidebar button[title="Reload"]')).toHaveCount(0);
  // Reload is the page's: it loads again, and nothing else happens to the tab.
  const before = (await views()).find((v) => v.visible)!.url;
  await bar().locator('.pane-nav button[title="Reload"]').click();
  await expect.poll(async () => (await views()).find((v) => v.visible)?.url).toBe(before);
});

test('in two columns there is one bar, for the pane with the keyboard; a cell of the map gives a pane the keyboard, pressed or by the keys, and the bar follows', async () => {
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await bridge('item:activate', { itemId: a });
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  await expect(chrome.locator('.pane-header')).toHaveCount(1);
  await expect(chrome.locator('.pane .pane-header')).toHaveCount(0);
  await expect.poll(title).toBe('Front page');
  // Both pages begin under their panes' lips (18 pt): nothing of a bar on either. (Read together, once the panes have
  // glided to their places.)
  const fit = async () => {
    const panes = await chrome.evaluate(() => [...document.querySelectorAll('.pane')].map((el) => { const r = el.getBoundingClientRect(); return [r.y + 18, r.height - 19]; }));
    const pages = (await views()).filter((v) => v.visible).map((v) => [v.y, v.height]);
    return JSON.stringify(pages) === JSON.stringify(panes) && panes.length === 2;
  };
  await expect.poll(fit).toBe(true);
  // The map: a cell per pane, side by side as the panes are; the one with the keyboard filled and pressed.
  await expect(cells()).toHaveCount(2);
  // Once the panes have glided to their places the row moves the window again (it does not while its width glides).
  await expect.poll(() => chrome.evaluate(() => getComputedStyle(document.querySelector('.stage-bar')!).getPropertyValue('-webkit-app-region'))).toBe('drag');
  const [left, right] = await cellBoxes();
  expect(right!.x).toBeGreaterThan(left!.x + left!.w - 1);
  expect(right!.y).toBe(left!.y);
  await expect(cells().nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(cells().nth(1)).toHaveAttribute('aria-pressed', 'false');
  await expect(cells().nth(1)).toHaveAttribute('aria-label', /^Third page — /);
  // Focus and Remove belong to a split: on the bar, for the pane with the keyboard.
  await expect(bar().locator(':scope > .iconbtn:visible')).toHaveCount(2);
  // Pressed: the other pane has the keyboard, and the bar is its own; its words came in softly.
  const fadesBefore = await fades();
  await cells().nth(1).click();
  await expect.poll(active).toBe(b);
  await expect.poll(title).toBe('Third page');
  await expect(cells().nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.pane.multi.active')).toHaveCount(1);
  expect(await fades()).toBe(fadesBefore + 1);
  // By the keys: the arrow goes to the other cell, Return gives its pane the keyboard; nothing moves.
  await cells().nth(1).focus();
  await chrome.keyboard.press('ArrowLeft');
  await expect(cells().nth(0)).toBeFocused();
  await chrome.keyboard.press('Enter');
  await expect.poll(active).toBe(a);
  await expect.poll(title).toBe('Front page');
  await expect(cells().nth(0)).toHaveAttribute('aria-pressed', 'true');
  expect(await fades()).toBe(fadesBefore + 1);
  // A change that came from elsewhere (main, as a menu's key does) moves nothing either.
  await bridge('item:activate', { itemId: b });
  await expect.poll(title).toBe('Third page');
  await bridge('item:activate', { itemId: a });
  await expect.poll(title).toBe('Front page');
  expect(await fades()).toBe(fadesBefore + 1);
});

test('in two rows and in a grid of four the map has the split\'s shape, and each cell brings its pane\'s own bar: a page\'s, a terminal\'s, a board\'s', async () => {
  test.setTimeout(60_000);
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'rows', itemIds: [a, b] });
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  await expect(chrome.locator('.pane .pane-header')).toHaveCount(0);
  await expect(cells()).toHaveCount(2);
  const [top, bottom] = await cellBoxes();
  expect(bottom!.y).toBeGreaterThan(top!.y + top!.h - 1);
  expect(bottom!.x).toBe(top!.x);
  // The lower page begins under its pane's lip, as the upper one does (read together, once the panes have glided there).
  const tops = async () => {
    const rows = await chrome.evaluate(() => [...document.querySelectorAll('.pane')].map((el) => el.getBoundingClientRect().y + 18).sort((x, y) => x - y));
    const pages = (await views()).filter((v) => v.visible).map((v) => v.y).sort((x, y) => x - y);
    return JSON.stringify(rows) === JSON.stringify(pages) && rows.length === 2 && rows[1]! > rows[0]! + 100;
  };
  await expect.poll(tops).toBe(true);

  // A terminal and a board beside the two pages.
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => Object.values((await state()).items).filter((i) => i.kind === 'terminal').length).toBe(1);
  const term = Object.entries((await state()).items).find(([, item]) => item.kind === 'terminal')![0];
  const board = ((await bridge('board:new')) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'grid', itemIds: [a, b, term, board] });
  await expect(chrome.locator('.pane.multi')).toHaveCount(4);
  await expect(chrome.locator('.pane-header')).toHaveCount(1);
  await expect(cells()).toHaveCount(4);
  const grid = await cellBoxes();
  expect([grid[1]!.y, grid[2]!.x, grid[3]!.x, grid[3]!.y]).toEqual([grid[0]!.y, grid[0]!.x, grid[1]!.x, grid[2]!.y]);
  expect(grid[2]!.y).toBeGreaterThan(grid[0]!.y);
  expect(grid[1]!.x).toBeGreaterThan(grid[0]!.x);
  // The terminal's cell: its bar says where its session runs, with no arrows, no chips, no page's tools.
  await cells().nth(2).click();
  await expect.poll(active).toBe(term);
  await expect(bar()).toHaveAttribute('data-kind', 'terminal');
  await expect(bar().locator('.pane-nav')).toBeHidden();
  await expect(bar().locator('.pane-chips .chip, .pane-tools .chip')).toHaveCount(0);
  await expect(bar().locator('.pane-address')).not.toHaveAttribute('role', 'button');
  await expect.poll(async () => ((await bridge('term:list')) as Array<{ status: string }>)[0]!.status, { timeout: 10_000 }).toBe('idle');
  await expect(bar().locator('.note')).toHaveText('~');
  // The board's cell: its name, and its own two tools.
  await cells().nth(3).click();
  await expect.poll(active).toBe(board);
  await expect(bar()).toHaveAttribute('data-kind', 'board');
  await expect(bar().locator('.pane-nav')).toBeHidden();
  expect(await bar().locator('.pane-tools > button').evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).className.split(' ').find((name) => name.endsWith('-tool') && name !== 'pane-tool')))).toEqual(['board-talk-tool', 'agent-tool']);
  // A page's cell again: its arrows, its address, its four tools.
  await cells().nth(0).click();
  await expect.poll(active).toBe(a);
  await expect(bar()).toHaveAttribute('data-kind', 'web');
  await expect(bar().locator('.pane-nav button')).toHaveCount(3);
  await expect(bar().locator('.pane-address')).toHaveAttribute('role', 'button');
  await expect(bar().locator('.pane-tools > button')).toHaveCount(4);
  // A press on the terminal's address gives it the keyboard; no palette opens (a terminal has no address).
  await cells().nth(2).click();
  await expect.poll(active).toBe(term);
  await bar().locator('.pane-address').click();
  await chrome.waitForTimeout(300);
  expect(await overlayShown()).toBe(false);
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await bridge('item:close', { itemId: board });
  await bridge('item:close', { itemId: term });
});

test('the bar\'s tools act on the pane with the keyboard: back and forward, the zoom\'s chip, Copy link, the address', async () => {
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await expect(cells()).toHaveCount(2);
  await cells().nth(1).click();
  await expect.poll(active).toBe(b);
  // The second pane goes somewhere: its Back wakes up in the bar; the first pane's stays asleep.
  await bridge('item:open-url', { input: `${server.url}/two`, itemId: b });
  await expect.poll(title).toBe('Second page');
  await expect(bar().locator('button[title^="Back"]')).toBeEnabled();
  await cells().nth(0).click();
  await expect.poll(title).toBe('Front page');
  await expect(bar().locator('button[title^="Back"]')).toBeDisabled();
  await cells().nth(1).click();
  await bar().locator('button[title^="Back"]').click();
  await expect.poll(title).toBe('Third page');
  expect((await state()).items[a]!.url).toBe(`${server.url}/`);
  await bar().locator('button[title^="Forward"]').click();
  await expect.poll(title).toBe('Second page');
  // A zoom is the page's: its chip is in the bar while that page has the keyboard, and a press resets that page.
  await bridge('nav:zoom', { itemId: a, action: 'in' });
  await expect(bar().locator('.pane-chips .chip')).toHaveCount(0);
  await cells().nth(0).click();
  await expect(bar().locator('.pane-chips .chip', { hasText: '110%' })).toBeVisible();
  await bar().locator('.pane-chips .chip', { hasText: '110%' }).click();
  await expect(bar().locator('.pane-chips .chip')).toHaveCount(0);
  // Copy link copies the page with the keyboard, and says so.
  await mozel.app.evaluate(({ clipboard }) => clipboard.writeText('something else'));
  await cells().nth(1).click();
  await expect.poll(active).toBe(b);
  await bar().locator('.pane-tools .chip.copy-link').click();
  await expect.poll(() => mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${server.url}/two`);
  await expect(bar().locator('.pane-tools .chip.copy-link')).toHaveAttribute('aria-label', 'Link copied');
  await cells().nth(0).click();
  await expect.poll(active).toBe(a);
  await bar().locator('.pane-tools .chip.copy-link').click();
  await expect.poll(() => mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${server.url}/`);
  // The address opens the palette on the page with the keyboard, and what is typed goes to that pane.
  await cells().nth(1).click();
  await expect.poll(active).toBe(b);
  await bar().locator('.pane-address').click();
  await expect.poll(overlayShown).toBe(true);
  await expect.poll(() => overlayPage().locator('.palette input').inputValue()).toContain('/two');
  await overlayPage().locator('.palette input').fill(`${server.url}/three`);
  await overlayPage().keyboard.press('Enter');
  await expect.poll(title).toBe('Third page');
  await expect.poll(overlayShown).toBe(false);
  expect((await state()).items[a]!.url).toBe(`${server.url}/`);
});

test('what each pane\'s bar did is still at hand: the pane\'s menu on its cell, a cell dragged onto another swaps the panes, Focus and Remove on the bar', async () => {
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await bridge('item:activate', { itemId: a });
  await expect(cells()).toHaveCount(2);
  // The second cell's menu is its pane's, though the first pane has the keyboard.
  await keepMenus();
  await cells().nth(1).click({ button: 'right' });
  await expect.poll(menuLabels).toEqual(expect.arrayContaining(['Swap with Next Pane', 'Keep Only This Pane', 'Close Tab']));
  expect(await active()).toBe(a);
  // Dragged onto the other cell, a cell swaps the two panes.
  const order = () => cells().evaluateAll((els) => els.map((el) => (el.getAttribute('aria-label') ?? '').split(' — ')[0]));
  expect(await order()).toEqual(['Front page', 'Third page']);
  await cells().nth(0).dragTo(cells().nth(1));
  await expect.poll(order).toEqual(['Third page', 'Front page']);
  await expect.poll(async () => (await state()).spaces[0]!.layout?.itemIds).toEqual([b, a]);
  // Focus on this pane: one pane shown; the map keeps the whole split, and a press on its other cell shows that pane.
  await bridge('item:activate', { itemId: a });
  await bar().locator('.iconbtn[title^="Focus"]').click();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(cells()).toHaveCount(2);
  await cells().nth(0).click();
  await expect.poll(active).toBe(b);
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect.poll(title).toBe('Third page');
  await bar().locator('.iconbtn[title^="Show all"]').click();
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // Remove takes the pane with the keyboard out of the layout; the other stays, alone, with the bar.
  await bar().locator('.iconbtn[title^="Remove pane"]').click();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect.poll(title).toBe('Front page');
  await expect(chrome.locator('.stage-bar .split-map')).toBeHidden();
});

test('in a terminal tab of two shells the bar speaks for the shell with the keyboard, as the keyboard goes from one to the other', async () => {
  test.setTimeout(60_000);
  const { chrome } = mozel;
  const term = ((await bridge('item:create', { kind: 'terminal' })) as { itemId: string }).itemId;
  await expect.poll(async () => (await state()).items[term]?.sessionId ?? '').not.toBe('');
  const { paneId } = (await bridge('term:split', { itemId: term, side: 'right' })) as { paneId: string };
  await bridge('layout:set', { kind: 'columns', itemIds: [a, term] });
  await bridge('item:activate', { itemId: term });
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  // Both at their prompts; then the second shell is given a program that prints: the tab's own stays quiet.
  const sessions = async () => (await bridge('term:list')) as Array<{ id: string; status: string }>;
  const own = (await state()).items[term]!.sessionId!;
  const second = ((await state()).items[term] as unknown as { panes: { list: Array<{ id: string; sessionId: string }> } }).panes.list.find((one) => one.id === paneId)!.sessionId;
  await expect.poll(async () => (await sessions()).filter((one) => (one.id === own || one.id === second) && one.status === 'idle').length, { timeout: 20_000 }).toBe(2);
  await bridge('term:write', { sessionId: second, data: 'for i in $(seq 1 200); do echo tick $i; sleep 0.3; done\r' });
  await expect.poll(async () => (await sessions()).find((one) => one.id === second)?.status, { timeout: 10_000 }).toBe('running');
  // The tab's own shell has the keyboard: the bar says it rests (its folder only).
  await bridge('term:pane-focus', { itemId: term, paneId: term });
  await expect(bar()).toHaveAttribute('data-kind', 'terminal');
  await expect(bar().locator('.note')).not.toContainText('running');
  // The second has it: the bar says that one is at work.
  await bridge('term:pane-focus', { itemId: term, paneId });
  await expect(bar().locator('.note')).toContainText('running');
  // The map has one cell for the tab, not one per shell.
  await expect(cells()).toHaveCount(2);
  await bridge('term:write', { sessionId: second, data: String.fromCharCode(3) });
  await bridge('layout:set', { kind: 'single', itemIds: [a] });
  await bridge('item:close', { itemId: term });
});
