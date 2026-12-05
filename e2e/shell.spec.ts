import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { answer, extensionCommand, extensionLabel, launchMozel, menuCommand, pressInMenu, question, settled, startServer, typeAddress, type App } from './helpers.ts';

/** Native menus cannot be pressed from here: main keeps the menu it built instead of showing it (lenses.spec.ts). */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const menus = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    const g = globalThis as unknown as { __popup?: unknown; __menu?: Electron.Menu };
    g.__popup ??= menus.popup;
    menus.popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const menuLabels = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => item.label));
const pressMenu = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const invoke = (channel: string, payload: unknown) => mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
/** A split's row is no folder: its Unsplit is in its menu; the tests ask main for it directly. */
const unsplit = async (row: Locator) => invoke('split:dissolve', { splitId: (await row.getAttribute('data-split'))! });

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Hello Mozel</title><h1>Hello</h1><a id="popup" href="/two" target="_blank">popup</a><button id="geo" onclick="navigator.geolocation.getCurrentPosition(()=>{document.title=\'geo-ok\'},()=>{document.title=\'geo-denied\'})">geo</button>',
    '/two': '<title>Second page</title><p>two</p>',
    '/three': '<title>Third page</title><p>three</p>',
    '/four': '<title>Fourth page</title><p>four</p>',
    '/article': `<title>An article</title><nav><a href="/">home</a> <a href="/two">two</a></nav><article><h1>Monochrome design</h1><p class="byline">By a reviewer</p>${'<p>Monochrome interfaces rely on contrast, spacing and typography rather than colour to tell things apart; this paragraph is long enough to count as body text in the extractor.</p>'.repeat(6)}<pre>npm run check</pre></article><footer>footer links</footer>`,
  });
  mozel = await launchMozel();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  // Any exception in the renderer or main during the suite is a bug, even when every step passed.
  expect(errors, errors.join('\n')).toEqual([]);
});

/** Bounding box of a row that may be re-rendered while pages load (FLIP swaps the element): retries briefly. */
async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  for (let i = 0; i < 20; i++) {
    const box = await locator.boundingBox();
    if (box) return box;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('element never had a bounding box');
}

test('renders the sidebar and opens a page typed after Open Location; its address is in the page’s bar', async () => {
  const { chrome } = mozel;
  await expect(chrome.locator('.sidebar .fleet .space.active .name')).toHaveText('Home');
  await typeAddress(mozel, `${server.url}/`);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Hello Mozel');
  await expect(chrome.locator('.stage-bar .pane-address .host')).toHaveText('http://127.0.0.1:' + new URL(server.url).port);
});

test('a target=_blank link becomes a new tab in the same window', async () => {
  const { app, chrome } = mozel;
  const pages = app.windows();
  const page = pages.find((p) => p.url().startsWith(server.url));
  expect(page).toBeTruthy();
  await page!.click('#popup');
  await expect(chrome.locator('.item .label', { hasText: 'Second page' })).toBeVisible();
  // The palette is a window of its own: the chrome window is the only other one.
  const windowCount = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((win) => !win.webContents.getURL().endsWith('/overlay.html')).length);
  expect(windowCount).toBe(1);
});

test('a geolocation request is asked beside the address and Block denies it', async () => {
  const { app, chrome } = mozel;
  await chrome.locator('.item .label', { hasText: 'Hello Mozel' }).click();
  const page = app.windows().find((p) => p.url() === `${server.url}/`);
  expect(page).toBeTruthy();
  await page!.click('#geo');
  const prompt = question(mozel);
  await expect(prompt).toContainText('know your location');
  // The page's address (in its bar) is marked for as long as the question about it is up.
  await expect(chrome.locator('.stage-bar .pane-address')).toHaveClass(/asked/);
  await answer(mozel, 'Block');
  await expect(prompt).toHaveCount(0);
  await expect(chrome.locator('.stage-bar .pane-address')).not.toHaveClass(/asked/);
  await expect.poll(() => page!.title()).toBe('geo-denied');
});

test('a terminal item shows an xterm view and the Agents panel lists the session', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Terminal');
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect(chrome.locator('.list .item.active .dot')).toBeVisible();
  await menuCommand(mozel, 'Sessions');
  await expect(chrome.locator('.agents .session')).toHaveCount(1);
  await expect(chrome.locator('.agents .session .title')).toContainText('zsh');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.agents')).toBeHidden();
});

// A tab of a non-web kind stays open beside the pages: the tests below count on it (the drags take five rows).
test('a new board opens in a tab of its own', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Board');
  await expect(chrome.locator('.pane[data-kind="board"] .board-pane .board')).toBeVisible();
});

test('the overlay palette opens from the + under the list (its menu’s New Tab) and lists open tabs and history', async () => {
  const { chrome } = mozel;
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'));
  expect(overlay).toBeTruthy();
  await expect(overlay!.locator('.palette input')).toBeFocused();
  await overlay!.keyboard.type('Second');
  const results = overlay!.locator('.result', { hasText: 'Second page' });
  await expect(results.first()).toBeVisible();
  await expect(results.first().locator('.subtitle')).toContainText('Switch to');
  await overlay!.keyboard.press('Escape');
  await expect
    .poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.contentView.children.length ?? 0))
    .toBeGreaterThan(0);
});

test('typing words in the palette and pressing Enter opens a search tab', async () => {
  const { chrome } = mozel;
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'));
  expect(overlay).toBeTruthy();
  await expect(overlay!.locator('.palette input')).toBeFocused();
  await overlay!.keyboard.type('electron security', { delay: 10 });
  await overlay!.keyboard.press('Enter');
  // The tab in front is the search (read from the state: a page's row names no address on hover).
  const activeUrl = () =>
    chrome.evaluate(async () => {
      const s = (await (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('state:get')) as {
        spaces: Array<{ activeItemId: string | null }>;
        items: Record<string, { url?: string }>;
      };
      const id = s.spaces.map((space) => space.activeItemId).find((one) => one !== null && s.items[one]?.url?.includes('electron%20security'));
      return id ? s.items[id]!.url! : '';
    });
  await expect.poll(activeUrl).toMatch(/www\.google\.com\/search\?q=electron%20security/);
  await expect(chrome.locator('.list .item.active')).not.toHaveAttribute('title', /google/);
});

test('sidebar items can be reordered by drag and drop', async () => {
  const { chrome } = mozel;
  // Item ids are stable; titles and URLs can still change while pages load or redirect.
  const identities = () => chrome.locator('.list:not(.pinned) .item').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['id']));
  const before = await identities();
  expect(before.length).toBeGreaterThan(2);
  const first = chrome.locator('.list:not(.pinned) .item').first();
  const last = chrome.locator('.list:not(.pinned) .item').last();
  // The rows may still be gliding into place after the test before: a drag begun then is lost (`settled`).
  await settled(chrome, '.sidebar');
  await first.dragTo(last, { targetPosition: { x: 20, y: 24 } });
  await expect.poll(identities).toEqual([...before.slice(1), before[0]]);
});

/**
 * A tab that belongs to a favorite or a bookmark is put back among the tabs, where it stands in the space's order: what
 * a drop there does. For the tests that go on to use its row.
 */
async function backAmongTheTabs(title: string): Promise<void> {
  await mozel.chrome.evaluate(async (wanted) => {
    interface Snap {
      activeSpaceId: string;
      spaces: Array<{ id: string; itemIds: string[] }>;
      items: Record<string, { title: string; favoriteId?: string | null; bookmarkId?: string | null }>;
    }
    const api = (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel;
    const snap = (await api.invoke('state:get')) as Snap;
    const order = snap.spaces.find((space) => space.id === snap.activeSpaceId)!.itemIds;
    const id = order.find((itemId) => snap.items[itemId]!.title === wanted && Boolean(snap.items[itemId]!.favoriteId ?? snap.items[itemId]!.bookmarkId));
    if (!id) throw new Error(`no tab "${wanted}" at a favorite or a bookmark`);
    const before = order[order.indexOf(id) - 1];
    await api.invoke('list:drop', { kind: 'item', id, anchor: before ?? order[order.indexOf(id) + 1] ?? null, after: before !== undefined, groupId: null, pinned: false });
  }, title);
  await expect(mozel.chrome.locator('.list .item', { hasText: title })).toHaveCount(1);
}

test('dragging a tab onto the favorites grid adds a favorite, and the tab is shown on its tile from then on', async () => {
  const { chrome } = mozel;
  const second = chrome.locator('.list .item', { hasText: 'Second page' }).first();
  await second.click();
  await second.dragTo(chrome.locator('.favorites'));
  const fav = chrome.locator('.favorites .fav');
  await expect(fav).toHaveCount(1);
  await expect(fav.first()).toHaveAttribute('title', 'Second page');
  // A drop moves: the tab is gone from the list. It stays open, on the tile, which says so and that it is in front.
  await expect(chrome.locator('.list .item', { hasText: 'Second page' })).toHaveCount(0);
  await expect(fav.first()).toHaveClass(/\blive\b/);
  await expect(fav.first()).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Second page');
  await chrome.locator('.list .item', { hasText: 'geo-denied' }).first().click();
  await expect(chrome.locator('.list .item.active .label')).toHaveText('geo-denied');
  await expect(fav.first()).not.toHaveClass(/\bactive\b/);
  await fav.first().click();
  await expect(fav.first()).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Second page');
  await expect(chrome.locator('.list .item', { hasText: 'Second page' })).toHaveCount(0);
  await backAmongTheTabs('Second page');
  await expect(fav.first()).not.toHaveClass(/\blive\b/);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Second page');
});

/** Layout presets have no button (they are menu shortcuts and palette commands): the tests use the bridge. */
async function setLayout(kind: 'single' | 'columns' | 'rows' | 'triple' | 'grid'): Promise<void> {
  await mozel.chrome.evaluate((k) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('layout:set', { kind: k }), kind);
}

test('layout presets come from the palette; a divider appears between panes', async () => {
  const { app, chrome } = mozel;
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = app.windows().find((p) => p.url().endsWith('/overlay.html'));
  expect(overlay).toBeTruthy();
  await overlay!.keyboard.type('layout two columns', { delay: 5 });
  await overlay!.locator('.result', { hasText: 'Layout: Two Columns' }).click();
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await expect(chrome.locator('.divider')).toBeVisible();
  // The dock has no layout button: layouts are made by dragging tabs together, by shortcut or by the palette.
  await expect(chrome.locator('.dock button[title="Layout and scenes"]')).toHaveCount(0);
  await setLayout('single');
  await expect(chrome.locator('.pane')).toHaveCount(1);
});

test('a split shows as one row of cells in the sidebar; focus mode keeps the layout', async () => {
  const { chrome } = mozel;
  await setLayout('columns');
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const group = chrome.locator('.list .panes-row');
  await expect(group).toHaveCount(1);
  // A cell per pane, in their order; the row is a group named by its pages.
  await expect(group.locator('.pane-cell')).toHaveCount(2);
  await expect(group).toHaveAttribute('aria-label', /^Split: .+, .+$/);
  // Focus from the bar in the top row (the pane with the keyboard's): one pane shown, the group (and the layout) stays.
  await chrome.locator('.stage-bar .pane-header .iconbtn[title^="Focus"]').click();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(group).toHaveClass(/focused/);
  await expect(chrome.locator('.stage-bar .pane-header')).toBeVisible();
  await chrome.locator('.stage-bar .pane-header .iconbtn[title^="Show all"]').click();
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // Unsplit, from the row's menu, takes the row away and leaves one pane.
  await keepMenus();
  await invoke('split:context-menu', { splitId: (await group.getAttribute('data-split'))!, x: 40, y: 300 });
  expect(await menuLabels()).toContain('Unsplit');
  await pressMenu('Unsplit');
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
});

test('dropping a tab onto another tab shows both as a split; the web view comes back', async () => {
  const { chrome } = mozel;
  const rows = chrome.locator('.list:not(.pinned) > .item');
  const count = await rows.count();
  expect(count).toBeGreaterThan(2);
  const source = rows.nth(count - 1);
  const target = rows.nth(count - 2);
  const targetId = await target.getAttribute('data-id');
  // As below (the drag onto a tab that makes a split): a drag that begins while the rows are still being drawn after the
  // test before is lost.
  await settled(chrome, '.sidebar');
  await source.dragTo(target);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const split = chrome.locator('.list .panes-row');
  await expect(split.locator('.pane-cell').first()).toHaveAttribute('data-id', targetId!);
  // Drag mode ended: the other rows are still visible and the web views are shown again.
  await expect(chrome.locator('.stage')).not.toHaveClass(/dragging/);
  await expect
    .poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.contentView.children.filter((v) => v.getVisible()).length ?? 0))
    .toBeGreaterThan(0);
  await unsplit(split);
  await expect(chrome.locator('.pane')).toHaveCount(1);
});

test('panes added to a split balance themselves (3 → T, 4 → 2×2) and the grid pattern re-tiles after a manual edit', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const rows = chrome.locator('.list:not(.pinned) > .item');
  for (const path of ['/three', '/four']) {
    await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
    const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
    await overlay.keyboard.type(`${server.url}${path}`, { delay: 2 });
    await overlay.keyboard.press('Enter');
  }
  await expect(chrome.locator('.list .item', { hasText: 'Third page' })).toHaveCount(1);
  await expect(chrome.locator('.list .item', { hasText: 'Fourth page' })).toHaveCount(1);
  const ids = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-id')!));
  expect(ids.length).toBeGreaterThan(3);
  // Two panes side by side, then two more through the add path the sidebar and "Open Beside" use.
  await rows.nth(ids.length - 1).dragTo(rows.nth(ids.length - 2));
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const splitId = (await chrome.locator('.list .panes-row').getAttribute('data-split'))!;
  const geometry = () => chrome.locator('.pane').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
  await bridge('split:add', { splitId, itemId: ids[ids.length - 3] });
  await expect(chrome.locator('.pane')).toHaveCount(3);
  await expect.poll(async () => new Set((await geometry()).map((g) => g.y)).size).toBe(2); // the third pane stacked under one column
  await bridge('split:add', { splitId, itemId: ids[ids.length - 4] });
  await expect(chrome.locator('.pane')).toHaveCount(4);
  await expect.poll(async () => { const g = await geometry(); return `${new Set(g.map((p) => p.x)).size}x${new Set(g.map((p) => p.y)).size}`; }).toBe('2x2');
  // A manual edge drop makes it uneven; the grid pattern brings the four back to a 2×2 with equal tiles.
  // (The third pane leaves, not the active fourth: a split is shown only while the active tab is in it.)
  await bridge('split:remove-item', { itemId: ids[ids.length - 3] });
  await expect(chrome.locator('.pane')).toHaveCount(3);
  await bridge('layout:insert', { pane: 0, itemId: ids[ids.length - 3], zone: 'right' });
  await expect(chrome.locator('.pane')).toHaveCount(4);
  // The row's sign (the split drawn) offers the patterns.
  const split = chrome.locator('.list .panes-row');
  await split.locator('.panes-grip').click();
  await expect(split.locator('.panes-grip')).toHaveAttribute('aria-expanded', 'true');
  await chrome.locator('.arrange-pop .pattern[data-pattern="grid"]').click();
  await expect.poll(async () => { const g = await geometry(); const areas = g.map((p) => p.w * p.h); return Math.max(...areas) / Math.min(...areas) < 1.2 && new Set(g.map((p) => p.y)).size === 2; }).toBe(true);
  await bridge('layout:set', { kind: 'single' });
  await expect(chrome.locator('.pane')).toHaveCount(1);
});

test('a split is one row of cells: a press on a cell shows its pane, keys walk its cells with no motion, rename from its menu, its sign drags it into a folder and onto Favorites, a pane dragged out leaves it', async () => {
  const { chrome } = mozel;
  const rows = chrome.locator('.list:not(.pinned) > .item');
  const count = await rows.count();
  expect(count).toBeGreaterThan(2);
  const target = rows.nth(count - 2);
  // The rows may still be gliding into place after the test before: a drag begun then is lost (`settled`).
  await settled(chrome, '.sidebar');
  await rows.nth(count - 1).dragTo(target);
  const split = chrome.locator('.list .panes-row');
  await expect(split).toHaveCount(1);
  await expect(split).toHaveClass(/shown/);
  await expect(split.locator('.pane-cell')).toHaveCount(2);
  // Nothing to fold: no chevron, no head.
  await expect(split.locator('.chev, .split-head')).toHaveCount(0);
  // With another tab in front, a press on a cell shows the split with that pane in front.
  await chrome.locator('.list:not(.pinned) > .item').first().click();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(split).not.toHaveClass(/shown/);
  await split.locator('.pane-cell').nth(1).click();
  await expect(split).toHaveClass(/shown/);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await expect(split.locator('.pane-cell').nth(1)).toHaveAttribute('aria-current', 'true');
  // From the list's cursor, ← → go from pane to pane and Enter shows one; what a key changed is in place at once: no row
  // glides or rises and the highlight does not travel. Every animation in the list is counted at each frame meanwhile.
  await chrome.locator('.space-open .list:not(.pinned)').focus();
  await chrome.keyboard.press('ArrowLeft');
  await expect(split.locator('.pane-cell').first()).toHaveClass(/\bkbd\b/);
  await expect.poll(() => chrome.evaluate(() => document.querySelector('.list:not(.pinned)')!.getAnimations({ subtree: true }).length)).toBe(0);
  await chrome.evaluate(() => {
    const list = document.querySelector('.list:not(.pinned)')!;
    const seen = window as unknown as { moving: string[] };
    seen.moving = [];
    const until = performance.now() + 2500;
    const tick = (): void => {
      for (const animation of list.getAnimations({ subtree: true })) {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        const what = `${target instanceof Element ? target.className : '?'}: ${animation instanceof CSSTransition ? animation.transitionProperty : 'animate()'}`;
        if (!seen.moving.includes(what)) seen.moving.push(what);
      }
      if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await chrome.keyboard.press('Enter');
  await expect(split.locator('.pane-cell').first()).toHaveAttribute('aria-current', 'true');
  await chrome.keyboard.press('ArrowRight');
  await chrome.keyboard.press('Enter');
  await expect(split.locator('.pane-cell').nth(1)).toHaveAttribute('aria-current', 'true');
  await chrome.waitForTimeout(400); // longer than a row's glide or rise
  expect(await chrome.evaluate(() => (window as unknown as { moving: string[] }).moving)).toEqual([]);
  // Rename, from its menu: the row turns into the name's field.
  await keepMenus();
  await invoke('split:context-menu', { splitId: (await split.getAttribute('data-split'))!, x: 40, y: 300 });
  await pressMenu('Rename…');
  await split.locator('input.rename').fill('Pair');
  await split.locator('input.rename').press('Enter');
  await expect(split.locator('.pane-cell')).toHaveCount(2);
  await expect(split.locator('.panes-grip')).toHaveAttribute('title', /^Pair · /);
  // Save it as a favorite by its sign: the split stays open and its tile says what it is.
  await split.locator('.panes-grip').dragTo(chrome.locator('.favorites'));
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const splitFav = chrome.locator('.favorites .fav:has(.glyph.split)');
  await expect(splitFav).toHaveCount(1);
  await expect(splitFav).toHaveAttribute('aria-label', 'Pair, split of 2, open');
  await expect(split.locator('.panes-fav')).toHaveCount(1);
  // Put the whole split into a folder.
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  const folder = chrome.locator('.list .tab-group');
  await folder.locator('.tab-group-head input').press('Escape');
  await split.locator('.panes-grip').dragTo(folder.locator('.group-empty'));
  await expect(folder.locator('.panes-row')).toHaveCount(1);
  await expect(folder.locator('.panes-row .pane-cell')).toHaveCount(2);
  // Drag one pane out onto a plain row: the split dissolves (one pane left) and the view goes single.
  const pane = folder.locator('.panes-row .pane-cell').first();
  const outside = chrome.locator('.list:not(.pinned) > .item').first();
  const obox = await boxOf(outside);
  await pane.dragTo(outside, { targetPosition: { x: 20, y: obox.height - 3 } });
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
  await expect(chrome.locator('.pane')).toHaveCount(1);
  // The favorite re-creates the split.
  await splitFav.click();
  await expect(chrome.locator('.list .panes-row')).toHaveCount(1);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  await unsplit(chrome.locator('.list .panes-row'));
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await folder.locator('.tab-group-head').hover();
  await folder.locator('.tab-group-head .iconbtn[title^="Dissolve"]').click();
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
});

test('bookmark folders nest by drag in the Bookmarks panel; a split pins by dropping on the Pinned list', async () => {
  const { chrome } = mozel;
  // Two bookmarks in two top-level folders, through the bridge.
  await chrome.evaluate(async () => {
    const bridge = (window as unknown as { mozel: { invoke: (channel: string, payload: unknown) => Promise<unknown> } }).mozel;
    await bridge.invoke('bookmark:add', { url: 'https://nest-a.example/', title: 'Nest A', folder: 'Alpha' });
    await bridge.invoke('bookmark:add', { url: 'https://nest-b.example/', title: 'Nest B', folder: 'Beta' });
  });
  // The bookmarks' section shows both folders; its rule's manage button opens the panel.
  await expect(chrome.locator('.bookmarks-section .bmk-folder[data-path="Alpha"]')).toHaveCount(1);
  await chrome.locator('.bookmarks-head').hover();
  await chrome.locator('.bookmarks-head .manage').click();
  const panel = chrome.locator('.panel.bookmarks');
  await expect(panel).toBeVisible();
  const alpha = panel.locator('.bm-folder[data-path="Alpha"]');
  const beta = panel.locator('.bm-folder[data-path="Beta"]');
  await expect(alpha).toHaveCount(1);
  await expect(beta).toHaveCount(1);
  // Drag Beta onto Alpha: it becomes Alpha/Beta, indented one level, and Alpha counts both bookmarks.
  await beta.dragTo(alpha);
  const nested = panel.locator('.bm-folder[data-path="Alpha/Beta"]');
  await expect(nested).toHaveCount(1);
  await expect(alpha.locator('.count')).toHaveText('2');
  const indent = (loc: Locator) => loc.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(await indent(nested)).toBeGreaterThan(await indent(alpha));
  // The chevron collapses Alpha (the nested folder disappears) and expands it again.
  await alpha.locator('.chev').click();
  await expect(nested).toHaveCount(0);
  await alpha.locator('.chev').click();
  await expect(nested).toHaveCount(1);
  // Dropping the nested folder on "All bookmarks" un-nests it.
  await nested.dragTo(panel.locator('.bm-folder.root'));
  await expect(panel.locator('.bm-folder[data-path="Beta"]')).toHaveCount(1);
  // Selecting a folder lists its pages; the row's remove button deletes them (an emptied folder disappears).
  for (const [folder, title] of [
    ['Alpha', 'Nest A'],
    ['Beta', 'Nest B'],
  ] as const) {
    await panel.locator(`.bm-folder[data-path="${folder}"]`).click();
    const row = panel.locator('.bm-row', { hasText: title });
    await expect(row).toHaveCount(1);
    await row.hover();
    await row.locator('.remove').click();
    await expect(row).toHaveCount(0);
  }
  await expect(panel.locator('.bm-folder:not(.root)')).toHaveCount(0);
  await expect(panel.locator('.empty-list')).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  // Pin a split: build one, pin a tab so the Pinned list exists, then drop the split header there.
  const rows = chrome.locator('.list:not(.pinned) > .item');
  const count = await rows.count();
  const target = rows.nth(count - 2);
  await expect(target).toBeVisible();
  await rows.nth(count - 1).dragTo(target);
  const split = chrome.locator('.list:not(.pinned) .panes-row:not(.list.pinned *)');
  await expect(split).toHaveCount(1);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const pinnedList = chrome.locator('.list.pinned');
  // Pin a plain tab (outside the split) through the bridge so the Pinned list exists.
  const helperId = (await chrome.locator('.list:not(.pinned) > .item').first().getAttribute('data-id'))!;
  await chrome.evaluate((itemId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('item:pin', { itemId, pinned: true }), helperId);
  await expect(pinnedList).toBeVisible();
  // By its sign, onto the pinned rows (below the pinned tab, in the pinned part's own room).
  const pbox = await boxOf(pinnedList);
  await split.locator('.panes-grip').dragTo(pinnedList, { targetPosition: { x: 40, y: Math.max(4, pbox.height - 4) } });
  await expect(chrome.locator('.list.pinned .panes-row')).toHaveCount(1);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // Drag it back onto a plain row: unpinned again.
  const outside = chrome.locator('.list:not(.pinned) > .item').first();
  const obox = await boxOf(outside);
  await chrome.locator('.list.pinned .panes-grip').dragTo(outside, { targetPosition: { x: 20, y: obox.height - 3 } });
  await expect(chrome.locator('.list.pinned .panes-row')).toHaveCount(0);
  await expect(split).toHaveCount(1);
  await unsplit(split);
  await expect(chrome.locator('.pane')).toHaveCount(1);
  // Unpin the helper tab so later tests see the same list shape.
  await chrome.evaluate((itemId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('item:pin', { itemId, pinned: false }), helperId);
  await expect(chrome.locator('.list.pinned')).toBeHidden();
});

test('a whole split pops out into one window and comes back; a closed split reopens from the palette', async () => {
  const { chrome } = mozel;
  const bridge = (channel: string, payload: unknown) =>
    chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
  const windows = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length);
  const base = await windows();
  // Two fresh pages (other tests rely on the existing ones keeping their titles), then split them.
  for (const path of ['/three', '/four']) {
    await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
    const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
    await overlay.keyboard.type(`${server.url}${path}`, { delay: 3 });
    await overlay.keyboard.press('Enter');
  }
  const third = chrome.locator('.list:not(.pinned) > .item', { hasText: 'Third page' }).first();
  const fourth = chrome.locator('.list:not(.pinned) > .item', { hasText: 'Fourth page' }).first();
  await expect(third).toBeVisible();
  await expect(fourth).toBeVisible();
  await fourth.dragTo(third);
  const split = chrome.locator('.list .panes-row');
  await expect(split).toHaveCount(1);
  const splitId = (await split.getAttribute('data-split'))!;
  await bridge('split:popout', { splitId });
  await expect.poll(windows).toBe(base + 1);
  await expect(chrome.locator('.pane .state[data-key="popped"]')).toHaveCount(2);
  await bridge('split:popin', { splitId });
  await expect.poll(windows).toBe(base);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // Close the split and bring it back from "recently closed".
  await bridge('split:rename', { splitId, name: 'Pair' });
  await expect(split.locator('.panes-grip')).toHaveAttribute('title', /^Pair · /);
  await bridge('split:close', { splitId });
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.keyboard.type('Pair');
  const result = overlay.locator('.result', { hasText: 'Pair · 2 panes' }).first();
  await expect(result).toBeVisible();
  await expect(result.locator('.subtitle')).toContainText('Recently closed · Split');
  await result.click();
  await expect(chrome.locator('.list .panes-row')).toHaveCount(1);
  await expect(chrome.locator('.list .panes-row .panes-grip')).toHaveAttribute('title', /^Pair · /);
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // Its × shows under the pointer and asks before it closes every tab of the split.
  await chrome.locator('.list .panes-row').hover();
  await chrome.locator('.list .panes-row .panes-close').click();
  await expect(question(mozel).locator('.title')).toHaveText('Close 2 tabs in “Pair”?');
  await answer(mozel, 'Close 2 Tabs');
  await expect(chrome.locator('.list .panes-row')).toHaveCount(0);
  await expect(chrome.locator('.list .item', { hasText: 'Third page' })).toHaveCount(0);
});

test('drags that must work: a tab leaves a folder, a folder reorders, pins by drop, a folder moves to a space', async () => {
  const { chrome } = mozel;
  const plain = () => chrome.locator('.list:not(.pinned) > .item');
  const count = await plain().count();
  expect(count).toBeGreaterThan(3);
  // Folder with two tabs.
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  const folder = chrome.locator('.list .tab-group');
  await folder.locator('.tab-group-head input').fill('Work');
  await folder.locator('.tab-group-head input').press('Enter');
  await plain().nth(count - 1).dragTo(folder.locator('.group-empty'));
  await plain().nth(count - 2).dragTo(folder.locator('.tab-group-head'));
  await expect(folder.locator('.item')).toHaveCount(2);
  // 1. Drag a member out onto a plain row: it leaves the folder.
  const member = folder.locator('.item').first();
  const memberId = (await member.getAttribute('data-id'))!;
  const outside = plain().first();
  const obox = await boxOf(outside);
  await member.dragTo(outside, { targetPosition: { x: 20, y: obox.height - 3 } });
  await expect(folder.locator('.item')).toHaveCount(1);
  await expect(chrome.locator(`.list:not(.pinned) > .item[data-id="${memberId}"]`)).toHaveCount(1);
  // 2. Drag the folder (by its header) above the first plain row: it moves as a block.
  const first = plain().first();
  const fbox = await boxOf(first);
  await folder.locator('.tab-group-head').dragTo(first, { targetPosition: { x: 20, y: 3 } });
  // The list's rows and blocks in order (not its rules or the parts kept for the bookmarks and the pins).
  const order = (): Promise<string[]> => chrome.locator('.list:not(.pinned) > :is(.item, .group, .panes-row)').evaluateAll((els: Element[]) => els.map((el) => el.className.split(' ')[0] ?? ''));
  await expect.poll(order).toEqual(expect.arrayContaining(['group']));
  await expect.poll(async () => (await order())[0]).toBe('group');
  expect(fbox.height).toBeGreaterThan(0);
  // 3. Drop a plain tab on the folder's header: it joins; drop a tab onto a pinned place: it pins.
  await plain().last().dragTo(folder.locator('.tab-group-head'));
  await expect(folder.locator('.item')).toHaveCount(2);
  const pinnedList = chrome.locator('.list.pinned');
  await chrome.evaluate((itemId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('item:pin', { itemId, pinned: true }), memberId);
  await expect(pinnedList).toBeVisible();
  const toPin = plain().first();
  const toPinId = (await toPin.getAttribute('data-id'))!;
  await toPin.dragTo(pinnedList, { targetPosition: { x: 40, y: 6 } });
  await expect(chrome.locator(`.list.pinned .item[data-id="${toPinId}"]`)).toHaveCount(1);
  // ... and back out onto an open row: unpinned.
  const target = plain().first();
  const tbox = await boxOf(target);
  await chrome.locator(`.list.pinned .item[data-id="${toPinId}"]`).dragTo(target, { targetPosition: { x: 20, y: tbox.height - 3 } });
  await expect(chrome.locator(`.list:not(.pinned) > .item[data-id="${toPinId}"]`)).toHaveCount(1);
  await chrome.evaluate((itemId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('item:pin', { itemId, pinned: false }), memberId);
  await expect(pinnedList).toBeHidden();
  // 4. Drag the folder onto another space's disc: it moves there with its tabs; bring it back the same way.
  await chrome.locator('.fleet .add').click();
  const pills = chrome.locator('.spaces .space');
  await expect(pills).toHaveCount(2);
  await pills.first().click();
  await folder.locator('.tab-group-head').dragTo(pills.nth(1));
  await expect(pills.nth(1)).toHaveClass(/active/);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(2);
  await chrome.locator('.list .tab-group .tab-group-head').dragTo(pills.first());
  await expect(pills.first()).toHaveClass(/active/);
  await expect(chrome.locator('.list .tab-group .item')).toHaveCount(2);
  await chrome.locator('.list .tab-group .tab-group-head').hover();
  await chrome.locator('.list .tab-group .tab-group-head .iconbtn[title^="Dissolve"]').click();
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
  // Remove the helper space again (its menu is native): later tests expect one space.
  const extraId = await pills.nth(1).evaluate((el) => (el as HTMLElement).dataset['id'] ?? '');
  await chrome.evaluate((spaceId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('space:remove', { spaceId }), extraId);
  await expect(pills).toHaveCount(1);
});

test('a drag cancelled after its row was re-rendered still ends drag mode (web views come back)', async () => {
  const { chrome } = mozel;
  const row = chrome.locator('.list:not(.pinned) > .item').first();
  const box = await boxOf(row);
  await chrome.mouse.move(box.x + 20, box.y + box.height / 2);
  await chrome.mouse.down();
  await chrome.mouse.move(box.x + 40, box.y + box.height / 2 + 5, { steps: 4 });
  await chrome.mouse.move(box.x + 60, box.y + box.height / 2 + 10, { steps: 4 });
  await expect(chrome.locator('.stage')).toHaveClass(/dragging/);
  // Re-render the list mid-drag (as a title change would), then release where nothing accepts the drop.
  const other = (await chrome.locator('.list:not(.pinned) > .item').nth(1).getAttribute('data-id'))!;
  const bridge = (c: string, p: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await bridge('item:pin', { itemId: other, pinned: true });
  await chrome.mouse.move(900, 600, { steps: 3 });
  await chrome.mouse.up();
  await expect(chrome.locator('.stage')).not.toHaveClass(/dragging/, { timeout: 3000 });
  await expect
    .poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.contentView.children.filter((v) => v.getVisible()).length ?? 0))
    .toBeGreaterThan(0);
  await bridge('item:pin', { itemId: other, pinned: false });
  await expect(chrome.locator('.list.pinned')).toBeHidden();
});

test('web tabs rename by double-click, `/` filters the list, arrows walk the rows, a pinned tab returns home', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const second = chrome.locator('.list:not(.pinned) > .item', { hasText: 'Second page' }).first();
  await second.click();
  // Rename a web tab; the custom name shows in the row and the pane title; clearing it brings the page title back.
  const renameField = chrome.locator('.list:not(.pinned) > .item input.rename'); // the label text is gone while editing
  await second.dblclick();
  await renameField.fill('My second');
  await renameField.press('Enter');
  const renamed = chrome.locator('.list:not(.pinned) > .item', { hasText: 'My second' }).first();
  await expect(renamed).toHaveCount(1);
  await renamed.dblclick();
  await renameField.fill('');
  await renameField.press('Enter');
  await expect(chrome.locator('.list:not(.pinned) > .item', { hasText: 'Second page' })).toHaveCount(1);
  // `/` filters.
  await chrome.locator('.sidebar .titlebar').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await chrome.keyboard.press('/');
  await expect(chrome.locator('.search-row')).toHaveClass(/\bon\b/);
  await chrome.keyboard.type('geo');
  await expect(chrome.locator('.list:not(.pinned) > .item')).toHaveCount(1);
  await expect(chrome.locator('.list:not(.pinned) > .item').first()).toContainText('geo-denied');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  expect(await chrome.locator('.list:not(.pinned) > .item').count()).toBeGreaterThan(1);
  // Arrow keys: focus the list, ↓ twice puts the cursor on the second row, Enter activates it.
  await chrome.locator('.space-open .list:not(.pinned)').focus();
  await chrome.keyboard.press('ArrowDown');
  await chrome.keyboard.press('ArrowDown');
  const cursor = chrome.locator('.list .kbd');
  await expect(cursor).toHaveCount(1);
  const cursorId = await cursor.getAttribute('data-id');
  await chrome.keyboard.press('Enter');
  await expect(chrome.locator('.list .item.active')).toHaveAttribute('data-id', cursorId!);
  // Pinned return: pin Second page, navigate it elsewhere, click the active pinned row → back to the pinned address.
  const secondId = (await chrome.locator('.list .item', { hasText: 'Second page' }).first().getAttribute('data-id'))!;
  await bridge('item:pin', { itemId: secondId, pinned: true });
  await bridge('item:activate', { itemId: secondId });
  await bridge('item:open-url', { input: `${server.url}/three`, itemId: secondId, background: false });
  await expect(chrome.locator('.list.pinned .item', { hasText: 'Third page' })).toHaveCount(1);
  await chrome.locator('.list.pinned .item', { hasText: 'Third page' }).click();
  await expect(chrome.locator('.list.pinned .item', { hasText: 'Second page' })).toHaveCount(1);
  await bridge('item:pin', { itemId: secondId, pinned: false });
  await expect(chrome.locator('.list.pinned')).toBeHidden();
});

test('per-space accent, forced dark on a site, a site-search keyword, and a new board', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  // Accent: the space's own hue drives the root attribute; null is Auto (the accent made from the space's colour).
  const spaceId = (await chrome.locator('.spaces .space').first().getAttribute('data-id'))!;
  await bridge('space:rename', { spaceId, name: 'Home', accent: 'blue' });
  await expect.poll(() => chrome.evaluate(() => document.documentElement.dataset['accent'])).toBe('blue');
  await expect(chrome.locator('.spaces .space .space-accent[data-accent="blue"]')).toHaveCount(1);
  await bridge('space:rename', { spaceId, name: 'Home', accent: null });
  await expect.poll(() => chrome.evaluate(() => document.documentElement.dataset['accent'])).toBe('mono');
  // Forced dark: the test server's host gets the stylesheet; the page's root reports a filter.
  await chrome.locator('.list .item', { hasText: 'Second page' }).first().click();
  const host = new URL(server.url).hostname;
  const pageFilter = () =>
    mozel.app.evaluate(async ({ BrowserWindow }, path) => {
      const win = BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!;
      const view = win.contentView.children.find((v) => 'webContents' in v && (v as { webContents: Electron.WebContents }).webContents.getURL().endsWith(path)) as { webContents: Electron.WebContents } | undefined;
      if (!view) return 'no view';
      return (await view.webContents.executeJavaScript('getComputedStyle(document.documentElement).filter')) as string;
    }, '/two');
  await bridge('site:dark', { host, on: true });
  await expect.poll(pageFilter).toMatch(/invert/);
  await bridge('site:dark', { host, on: false });
  await expect.poll(pageFilter).toBe('none');
  // Site search keywords are not supported: Settings refuses them, and the palette searches the words whole.
  await expect(bridge('settings:set', { searchEngines: [{ key: 'tt', name: 'TestSearch', template: `${server.url}/?q=%s` }] })).rejects.toThrow();
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.keyboard.type('tt hello', { delay: 5 });
  await expect(overlay.locator('.result').first()).toContainText('Search for “tt hello”');
  await overlay.keyboard.press('Escape');
  // A new board: a file in the boards folder (`notes`, as it was named when notes were kept there too), opened as a tab.
  const { itemId } = (await bridge('board:new')) as { itemId: string };
  await expect(chrome.locator(`.list .item[data-id="${itemId}"]`)).toHaveCount(1);
  await expect(chrome.locator('.pane .board-pane .board')).toBeVisible();
  const files = await readdir(path.join(mozel.userData, 'notes'));
  expect(files.some((f) => f.endsWith('.board'))).toBe(true);
  await bridge('item:close', { itemId });
  await expect(chrome.locator(`.list .item[data-id="${itemId}"]`)).toHaveCount(0); // the next test counts rows
});

test('a link from another app opens in a little window and can be kept; git status reads a repo; tmux is reported', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const windows = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => w.webContents.getURL()));
  const before = (await windows()).length;
  const tabsBefore = await chrome.locator('.list .item').count();
  await bridge('external:open', { url: `${server.url}/four` });
  await expect.poll(async () => (await windows()).length).toBe(before + 1);
  await expect.poll(async () => (await windows()).some((u) => u.includes('/little.html'))).toBe(true);
  // The page exists as an item already (popped out into the little window).
  const littleRow = chrome.locator('.list .item', { hasText: 'Fourth page' });
  await expect(littleRow).toHaveCount(1);
  const itemId = (await littleRow.getAttribute('data-id'))!;
  await bridge('little:keep', { itemId });
  await expect.poll(async () => (await windows()).length).toBe(before);
  await expect(chrome.locator('.list .item.active')).toHaveAttribute('data-id', itemId);
  expect(await chrome.locator('.list .item').count()).toBe(tabsBefore + 1);
  // Closing the little window without keeping discards the item.
  await bridge('external:open', { url: `${server.url}/three` });
  await expect.poll(async () => (await windows()).length).toBe(before + 1);
  const dropRow = chrome.locator('.list .item', { hasText: 'Third page' });
  await expect(dropRow).toHaveCount(1);
  await bridge('little:close', { itemId: (await dropRow.getAttribute('data-id'))! });
  await expect(dropRow).toHaveCount(0);
  await bridge('item:close', { itemId });
  // git: this repository is a work tree; a temp folder is not.
  const status = (await bridge('git:status', { cwd: process.cwd() })) as { root: string | null; files: unknown[] };
  expect(status.root).toBeTruthy();
  const none = (await bridge('git:status', { cwd: mozel.userData })) as { root: string | null };
  expect(none.root).toBeNull();
  const tmux = (await bridge('term:tmux')) as { available: boolean };
  expect(typeof tmux.available).toBe('boolean');
  // The Sessions panel offers Changes on a session card.
  await menuCommand(mozel, 'Sessions');
  await expect(chrome.locator('.session .btn', { hasText: 'Changes' }).first()).toBeVisible();
  await chrome.locator('.session .btn', { hasText: 'Changes' }).first().click();
  await expect(chrome.locator('.changes-head .title')).toBeVisible();
  await chrome.keyboard.press('Escape');
});

test('About: version, default-browser and update controls reflect an unpackaged dev run', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const info = (await bridge('app:info')) as { packaged: boolean; uncleanExit: boolean; version: string };
  expect(info.packaged).toBe(false);
  expect(info.uncleanExit).toBe(false);
  const perf = (await bridge('app:perf')) as { marks: Record<string, number>; totalMB: number };
  expect(perf.marks['ready']).toBeGreaterThan(0);
  expect(perf.marks['window-shown']).toBeGreaterThan(0);
  expect(perf.totalMB).toBeGreaterThan(0);
  // A run from source never contacts a feed (e2e/update-channel.spec.ts has the stand-in).
  expect(await bridge('update:status')).toEqual({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' });
  expect(await bridge('app:default-browser', { set: false })).toEqual({ isDefault: false, packaged: false });
  await chrome.locator('.dock button[title^="Settings"]').click();
  await chrome.locator('.settings .nav-item', { hasText: /^About$/ }).click();
  await expect(chrome.locator('.settings .section-head h3', { hasText: `Mozel ${info.version}` })).toBeVisible();
  // The app's own icon (what the Dock shows), drawn from the bundled picture: the brand's master, the O on Night.
  const icon = chrome.locator('.settings .about-brand img.about-icon');
  await expect(icon).toHaveAttribute('src', /^data:image\/svg\+xml/);
  expect(await icon.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // esbuild escapes only what a data address must (`#` as %23, line ends), so a bare `%` (`x="-10%"`) stays as it is.
  const src = (await icon.getAttribute('src'))!;
  const comma = src.indexOf(',');
  const body = src.slice(comma + 1);
  const drawn = src.slice(0, comma).endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  expect(drawn).toBe(await readFile(path.join(import.meta.dirname, '..', 'assets', 'brand', 'icon.svg'), 'utf8'));
  expect(drawn).toContain('<circle cx="512" cy="512" r="236" fill="#ece5d8"/>');
  // The wordmark beside it: the letters, the o's ink half and its sea half (three paths), the ring over them (one
  // circle); no planet in the word (no cell, no clip) and no ring through the o. The ink half is the letters' ink, the
  // sea half the look's seafoam (WORD_SEA: #7fc8c8 by night, #277c7c by day; the run takes the system's look).
  const word = chrome.locator('.settings .about-brand svg.wordmark');
  await expect(word.locator('path')).toHaveCount(3);
  await expect(word.locator('path.wordmark-sea')).toHaveCount(1);
  await expect(word.locator('circle')).toHaveCount(1);
  await expect(word.locator('rect, clipPath, ellipse')).toHaveCount(0);
  const o = await word.evaluate((svg) => {
    const probe = document.createElement('canvas').getContext('2d')!;
    const rgb = (css: string): number[] => {
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const [letters, ink, sea] = [...svg.querySelectorAll('path')];
    const ring = svg.querySelector('circle')!;
    return { day: matchMedia('(prefers-color-scheme: light)').matches, letters: rgb(getComputedStyle(letters!).stroke), ink: rgb(getComputedStyle(ink!).fill), sea: rgb(getComputedStyle(sea!).fill), ring: rgb(getComputedStyle(ring).stroke) };
  });
  expect(o.ink).toEqual(o.letters);
  expect(o.ring).toEqual(o.letters);
  expect(o.sea).toEqual(o.day ? [0x27, 0x7c, 0x7c] : [0x7f, 0xc8, 0xc8]);
  // Whether Mozel is the default browser stands in General, beside where its links open.
  await expect(chrome.locator('.settings button', { hasText: /^Make Mozel the default browser$/ })).toHaveCount(0);
  await expect(chrome.locator('.settings button', { hasText: /^Check Now$/ })).toBeDisabled();
  // There is no Settings › Performance: the startup marks are read through app:perf alone (above).
  await expect(chrome.locator('.settings .nav-item', { hasText: /^Performance$/ })).toHaveCount(0);
  // Turning updates off and on still reports "unavailable" in a dev run; a page cannot name a feed: the patch holds the switch alone.
  await bridge('settings:set', { updates: { auto: false } });
  expect(await bridge('update:status')).toEqual({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' });
  await bridge('settings:set', { updates: { auto: true } });
  expect(await bridge('update:status')).toEqual({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' });
  await expect(bridge('settings:set', { updates: { auto: true, channel: 'alpha', feedUrl: 'https://example.invalid/feed.json' } })).rejects.toThrow();
  expect(((await bridge('settings:get')) as { updates: unknown }).updates).toEqual({ auto: true, alphaUntilStable: null });
  // The panel remembers its section: leave it on General for the tests that follow.
  await chrome.locator('.settings .nav-item', { hasText: /^General$/ }).click();
  await expect(chrome.locator('.settings button', { hasText: /^Make Mozel the default browser$/ })).toBeDisabled();
  await chrome.keyboard.press('Escape');
});

test('folders: create one empty, drop tabs in, collapse, rename, dissolve', async () => {
  const { chrome } = mozel;
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  const folder = chrome.locator('.list .tab-group');
  await expect(folder).toHaveCount(1);
  await expect(folder).toHaveClass(/empty/);
  // The new folder opens its name for editing right away.
  await folder.locator('.tab-group-head input').fill('Research');
  await folder.locator('.tab-group-head input').press('Enter');
  await expect(folder.locator('.tab-group-head .name')).toHaveText('Research');
  await expect(folder.locator('.group-empty')).toBeVisible();
  const rows = chrome.locator('.list:not(.pinned) > .item');
  const count = await rows.count();
  await rows.nth(count - 1).dragTo(folder.locator('.group-empty'));
  await expect(folder.locator('.item')).toHaveCount(1);
  await rows.nth(count - 2).dragTo(folder.locator('.tab-group-head'));
  await expect(folder.locator('.item')).toHaveCount(2);
  // Drag mode ended: the remaining rows are still visible and a web page shows its view again.
  await expect(chrome.locator('.stage')).not.toHaveClass(/dragging/);
  await expect(chrome.locator('.list:not(.pinned) > .item').first()).toBeVisible();
  await chrome.locator('.list .item', { hasText: 'Second page' }).first().click();
  await expect
    .poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.contentView.children.filter((v) => v.getVisible()).length ?? 0))
    .toBeGreaterThan(0);
  await folder.locator('.tab-group-head .chev').click();
  await expect(folder).toHaveClass(/collapsed/);
  await expect(folder.locator('.item')).toHaveCount(0);
  await folder.locator('.tab-group-head .chev').click();
  await expect(folder.locator('.item')).toHaveCount(2);
  await folder.locator('.tab-group-head').hover();
  await folder.locator('.tab-group-head .iconbtn[title^="Dissolve"]').click();
  await expect(chrome.locator('.list .tab-group')).toHaveCount(0);
});

test('bookmarks card: ⇧⌘D saves, a dropped tab moves there (⌥ copies), a row dropped on the list opens as a tab again', async () => {
  const { chrome } = mozel;
  await chrome.locator('.list .item', { hasText: 'Second page' }).first().click();
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.keyboard.type('Bookmark this');
  await overlay.locator('.result', { hasText: /Bookmark This Page/ }).first().click();
  const rows = chrome.locator('.bookmarks-section .bmk');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Second page');
  // The page that was saved is shown at its bookmark from then on, open and in front, and not among the tabs.
  await expect(chrome.locator('.list .item', { hasText: 'Second page' })).toHaveCount(0);
  await expect(rows.first()).toHaveClass(/\blive\b/);
  await expect(rows.first()).toHaveClass(/\bactive\b/);
  // A plain drop on the card moves the tab: saved, gone from the list, and open at its row.
  const geo = chrome.locator('.list .item', { hasText: 'geo-denied' }).first();
  await geo.dragTo(chrome.locator('.bookmarks-head'));
  await expect(rows).toHaveCount(2);
  await expect(chrome.locator('.list .item', { hasText: 'geo-denied' })).toHaveCount(0);
  await expect(chrome.locator('.bookmarks-section .bmk', { hasText: 'geo-denied' })).toHaveClass(/\blive\b/);
  // Dragging the bookmark back onto the tab list puts its tab there and takes it out of the card. It is the
  // same tab: it still has the title a click gave it ("geo-denied"), where a page opened anew would say "Hello Mozel".
  const listBox = await boxOf(chrome.locator('.space-open .list:not(.pinned)'));
  await chrome.locator('.bookmarks-section .bmk', { hasText: 'geo-denied' }).dragTo(chrome.locator('.space-open .list:not(.pinned)'), { targetPosition: { x: 40, y: listBox.height - 6 } });
  const hello = chrome.locator('.list .item', { hasText: 'geo-denied' });
  await expect(hello).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  // ⌥-drop copies: the bookmark is added and the tab stays.
  await chrome.keyboard.down('Alt');
  await hello.first().dragTo(chrome.locator('.bookmarks-head'));
  await chrome.keyboard.up('Alt');
  await expect(rows).toHaveCount(2);
  await expect(hello).toHaveCount(1);
  // Clicking a row brings its page forward, on the row; the close button removes a bookmark whose tab is not open.
  await hello.first().click();
  await rows.first().click();
  await expect(rows.first()).toHaveClass(/\bactive\b/);
  await expect(chrome.locator('.stage-bar .pane-title')).toHaveText('Second page');
  await backAmongTheTabs('Second page');
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Second page');
  for (let i = 0; i < 2; i++) {
    await rows.first().hover();
    await rows.first().locator('.close').click();
  }
  await expect(rows).toHaveCount(0);
  // None left: their rule stands (where the next one goes), with nothing under it.
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
});

test('dragging the divider past the edge closes that pane', async () => {
  const { chrome } = mozel;
  await setLayout('columns');
  await expect(chrome.locator('.pane')).toHaveCount(2);
  const divider = chrome.locator('.divider');
  const box = (await divider.boundingBox())!;
  const stage = (await chrome.locator('.stage').boundingBox())!;
  await chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await chrome.mouse.down();
  await chrome.mouse.move(stage.x + stage.width * 0.5, box.y + box.height / 2, { steps: 4 });
  await chrome.mouse.move(stage.x + stage.width * 0.97, box.y + box.height / 2, { steps: 6 });
  await expect(chrome.locator('.pane .drop-hint:not([hidden])')).toHaveText('Release to close this pane');
  await chrome.mouse.up();
  await expect(chrome.locator('.pane')).toHaveCount(1);
});

test('dropping an item on a pane edge adds a pane; a cell of the split\'s map swaps panes or moves one to an edge', async () => {
  const { chrome } = mozel;
  await setLayout('columns');
  await expect(chrome.locator('.pane')).toHaveCount(2);
  // The panes in their order, as the map of the split in the top row names them (one bar, a cell per pane).
  const shownTitles = () => chrome.locator('.stage-bar .split-map .map-cell').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  const before = await shownTitles();
  const outside = chrome.locator('.list:not(.pinned) .item:not(.in-layout):not(.active)').first();
  await expect(outside).toBeVisible();
  const second = chrome.locator('.pane').nth(1);
  const box = await boxOf(second);
  await outside.dragTo(second, { targetPosition: { x: box.width - 12, y: box.height / 2 } });
  await expect(chrome.locator('.pane')).toHaveCount(3);
  await expect.poll(shownTitles).toHaveLength(3);
  await expect(chrome.locator('.panes')).not.toHaveClass(/animate/); // panes glide into place first
  const three = await shownTitles();
  expect(three.slice(0, 2)).toEqual(before);
  // A cell of the map is carried as a pane's grip is. Onto another pane's middle, the two change places.
  const firstCell = chrome.locator('.stage-bar .split-map .map-cell').first();
  const third = chrome.locator('.pane').nth(2);
  const thirdBox = await boxOf(third);
  await firstCell.dragTo(third, { targetPosition: { x: thirdBox.width / 2, y: thirdBox.height / 2 } });
  await expect.poll(shownTitles).toEqual([three[2], three[1], three[0]]);
  await expect(chrome.locator('.panes')).not.toHaveClass(/animate/);
  // Onto the outer quarter of a side, the pane leaves its place and shares the other's on that side.
  const xs = await chrome.locator('.pane').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
  const rightmost = chrome.locator('.pane').nth(xs.indexOf(Math.max(...xs)));
  const rightBox = await boxOf(rightmost);
  await firstCell.dragTo(rightmost, { targetPosition: { x: 12, y: rightBox.height / 2 } });
  await expect.poll(shownTitles).toEqual([three[1], three[2], three[0]]);
  await setLayout('single');
  await expect(chrome.locator('.pane')).toHaveCount(1);
});

test('reader view shows the article and closes back to the page', async () => {
  const { chrome } = mozel;
  await typeAddress(mozel, `${server.url}/article`);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('An article');
  // Reader View is in View in the menu bar (and the palette), not a chip in the bars.
  await expect(chrome.locator('.chip[title="Reader view"]')).toHaveCount(0);
  await menuCommand(mozel, 'Reader View');
  const reader = chrome.locator('.pane .state.reader');
  await expect(reader.locator('.reader-body h1')).toHaveText('Monochrome design');
  await expect(reader.locator('.reader-body .meta')).toContainText('By a reviewer');
  await expect(reader.locator('.reader-body p')).toHaveCount(7); // six body paragraphs + the byline
  await expect(reader.locator('.reader-body pre')).toHaveText('npm run check');
  await expect(reader.locator('.reader-body')).not.toContainText('footer links');
  await reader.locator('.reader-bar button').click();
  await expect(chrome.locator('.pane .state.reader')).toHaveCount(0);
});

test('spaces reorder by drag', async () => {
  const { chrome } = mozel;
  await chrome.locator('.fleet .add').click();
  const names = () => chrome.locator('.spaces .space').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')?.replace(/^Space /, '')));
  await expect.poll(names).toHaveLength(2);
  const before = await names();
  const last = chrome.locator('.spaces .space').nth(1);
  const first = chrome.locator('.spaces .space').nth(0);
  // The strip is a row: the left half of a disc drops before it.
  await last.dragTo(first, { targetPosition: { x: 4, y: 11 } });
  await expect.poll(names).toEqual([before[1], before[0]]);
  await chrome.locator('.spaces .space').nth(1).click(); // back to Home
  // Double-click renames and sets a glyph.
  await chrome.locator('.spaces .space.active').dblclick();
  await chrome.locator('.spaces .space.editing input.glyph').fill('H');
  await chrome.locator('.spaces .space.editing input:not(.glyph)').press('Enter');
  await expect(chrome.locator('.spaces .space.active .space-glyph')).toHaveText('H');
  // Shift-click the + makes a private space; its tabs never reach history.
  await chrome.locator('.fleet .add').click({ modifiers: ['Shift'] });
  await expect(chrome.locator('.spaces .space.private.active')).toHaveCount(1);
  await typeAddress(mozel, `${server.url}/two`);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Second page');
  // A space is removed from its menu (native: main is asked as the menu asks it).
  const privateId = (await chrome.locator('.spaces .space.private.active').getAttribute('data-id'))!;
  await chrome.evaluate((spaceId) => (window as unknown as { mozel: { invoke: (c: string, p: unknown) => Promise<unknown> } }).mozel.invoke('space:remove', { spaceId }), privateId);
  await expect(chrome.locator('.spaces .space.private')).toHaveCount(0);
  await chrome.locator('.spaces .space[aria-label="Space Home"]').click(); // the rest of the suite works in Home
  await expect(chrome.locator('.spaces .space.active')).toContainText('Home');
});

test('the Sessions page starts the login shell, no preset, and settings has terminal options', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Sessions');
  await expect(chrome.locator('.agents .starter-tile')).toHaveText([/Terminal/]);
  await menuCommand(mozel, 'Settings…');
  await expect(chrome.locator('.settings')).toBeVisible();
  await expect(chrome.locator('.settings .setting-row .label', { hasText: 'Archive after' })).toBeVisible();
  await expect(chrome.locator('.settings .setting-row .label', { hasText: 'Ask where to save' })).toBeVisible();
  await expect(chrome.locator('.settings .setting-row .label', { hasText: 'Default zoom' })).toHaveCount(0);
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Notifications' }).click();
  await expect(chrome.locator('.settings .setting-row .label', { hasText: 'When an agent' })).toBeVisible();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Privacy' }).click();
  await expect(chrome.locator('.settings .btn', { hasText: 'Clear now' })).toBeVisible();
  await expect(chrome.locator('.settings .perm-list .ext-empty')).toContainText('No remembered decisions');
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  await expect(chrome.locator('.settings .setting-row .label', { hasText: 'UI scale' })).toBeVisible();
  // Terminal: one set of colours for terminals and code, and no cursor to choose.
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Terminal$/ }).click();
  await expect(chrome.locator('.term-preview')).toBeVisible();
  await expect(chrome.locator('.code-preview')).toBeVisible();
  await chrome.locator('.segmented .seg', { hasText: /^Mono$/ }).click();
  await expect(chrome.locator('.term-preview')).toHaveClass(/palette-mono/);
  await chrome.locator('.segmented .seg', { hasText: /^Muted$/ }).click();
  await expect(chrome.locator('.term-preview')).toHaveClass(/palette-muted/);
  await expect(chrome.locator('.settings .setting-row .label', { hasText: /^Cursor$/ })).toHaveCount(0);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings')).toBeHidden();
});

test('an unpacked extension runs its content script and opens its popup from the menu bar’s Extensions menu', async () => {
  const fixture = path.resolve(import.meta.dirname, 'fixtures/hello-ext');
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-ext-'));
  await writeFile(path.join(userData, 'extensions.json'), JSON.stringify({ entries: [{ path: fixture, enabled: true }] }));
  const second = await launchMozel(userData);
  try {
    const { app, chrome } = second;
    await typeAddress(second, `${server.url}/two`);
    await expect(chrome.locator('.list .item.active .label')).toHaveText('Second page');
    const page = () => app.windows().find((p) => p.url() === `${server.url}/two`);
    await expect.poll(() => page()?.evaluate(() => document.documentElement.getAttribute('data-mozel-ext'))).toBe('hello');

    // Its button is its item in the menu bar, not a button in the sidebar.
    await expect.poll(() => extensionLabel(second, 'Mozel Hello')).toBe('Mozel Hello');
    await expect(chrome.locator('.ext-dock, .sidebar .iconbtn.ext')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.focus());
    await extensionCommand(second, 'Mozel Hello', 'Open Popup');
    await expect.poll(() => app.windows().some((p) => p.url().startsWith('chrome-extension://') && p.url().endsWith('/popup.html'))).toBe(true);

    await chrome.locator('.dock button[title^="Settings"]').click();
    await chrome.locator('.settings-nav .nav-item', { hasText: 'Extensions' }).click();
    await expect(chrome.locator('.ext-row .name')).toHaveText('Mozel Hello');
    await expect(chrome.locator('.ext-row .perms')).toContainText('127.0.0.1'); // from content_scripts matches
    await expect(chrome.locator('.ext-row .perms')).toContainText('storage');
  } finally {
    await second.close();
  }
});

test('a tab can pop out into its own window and come back', async () => {
  const { app, chrome } = mozel;
  await chrome.locator('.list .item', { hasText: 'Second page' }).first().click();
  const windowsBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = app.windows().find((p) => p.url().endsWith('/overlay.html'));
  await overlay!.keyboard.type('own window', { delay: 5 });
  await overlay!.locator('.result', { hasText: 'Open Tab in Its Own Window' }).click();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windowsBefore + 1);
  await expect(chrome.locator('.pane .state[data-key="popped"]')).toBeVisible();
  await chrome.locator('.pane .state[data-key="popped"] .btn', { hasText: 'Bring back' }).click();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windowsBefore);
  await expect(chrome.locator('.pane .state[data-key="popped"]')).toHaveCount(0);
});

test('web and terminal items are restored after a restart', async () => {
  // Compare the title attributes (URL for web items, name for tools): page titles can still
  // change while a tab is loading, URLs cannot.
  const identities = () => mozel.chrome.locator('.list .item').evaluateAll((els) => els.map((el) => el.getAttribute('title')));
  const before = await identities();
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  await expect.poll(identities).toEqual(before);
  await mozel.chrome.locator('.list .item:has(.dot)').first().click();
  await expect(mozel.chrome.locator('.pane .term .xterm')).toBeVisible();
});
