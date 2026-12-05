// What marks a row says what is true now: the ring of the list's cursor, the mark of the tab in front, a name that is
// being typed. None may outlive its cause: a ring must not stay on the tab that was in front before the sidebar was
// folded, the active mark must not fly in from the corner when the sidebar comes back, a rename must not end with half a
// name at the first redraw, and the mark must not keep its width while the sidebar is dragged narrower.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { launchMozel, pressInMenu, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let site = '';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (name: string, background = true): Promise<string> => ((await bridge('item:open-url', { input: `${site}/${name}`, background })) as { itemId: string }).itemId;
/** A command of the application menu, as its accelerator would run it. */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const app = () => mozel.chrome.locator('.app');
const rows = () => mozel.chrome.locator('.list:not(.pinned) > .item');
const row = (title: string) => mozel.chrome.locator('.list:not(.pinned) > .item', { hasText: new RegExp(`^${title}$`) });
const cursor = () => mozel.chrome.locator('.sidebar .kbd');
/** Where the mark of the tab in front is, beside where that tab's row is. */
const mark = () =>
  mozel.chrome.evaluate(() => {
    const list = document.querySelector<HTMLElement>('.sidebar .list:not(.pinned)')!;
    const box = (el: Element | null): number[] | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    };
    return { indicator: box(list.querySelector(':scope > .indicator')), active: box(list.querySelector('.item.active')), title: list.querySelector('.item.active .label')?.textContent ?? null };
  });

const PAGES = ['one', 'two', 'three', 'four', 'five'];

test.beforeAll(async () => {
  // A page is named by its path; a query only makes its address another one.
  server = http.createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://local').pathname.slice(1);
    const again = (req.url ?? '').includes('?') ? ' again' : '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<title>${name}${again}</title><body>${name}</body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  // (The Keychain is a stand-in in every test launch, whatever the suite does.)
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  for (const name of PAGES) await open(name, name !== 'one');
  await expect(rows()).toHaveCount(PAGES.length);
  await expect(row('one')).toHaveClass(/active/);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

/** The sidebars have stopped moving: no glide under way and no animation running (a key glides too). */
const sidesStill = () =>
  expect.poll(() => mozel.chrome.evaluate(() => document.querySelector('.app')!.classList.contains('side-moving') || document.querySelector('.app')!.classList.contains('projects-moving') || document.getAnimations().some((one) => one.playState === 'running')), { timeout: 5_000 }).toBe(false);

test('a tab chosen while the sidebar is folded: back open, the tab that was in front wears nothing, and the mark is on the new one at once', async () => {
  const { chrome } = mozel;
  // The steps: a tab clicked in the open sidebar, the sidebar folded, another page chosen, the sidebar opened again.
  await row('two').click();
  await expect(row('two')).toHaveClass(/active/);
  const four = (await row('four').getAttribute('data-id'))!;
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  // Chosen while it is away (the palette, ⌃Tab: there is no rail to click).
  await bridge('item:activate', { itemId: four });
  await chrome.evaluate(() => {
    // Every frame from now on: where the mark is, beside the row of the tab in front.
    const seen: string[] = [];
    (window as unknown as { __marks: string[] }).__marks = seen;
    const start = performance.now();
    const tick = (): void => {
      const list = document.querySelector<HTMLElement>('.sidebar .list:not(.pinned)');
      const indicator = list?.querySelector<HTMLElement>(':scope > .indicator');
      const active = list?.querySelector<HTMLElement>('.item.active');
      if (list && indicator && active && list.getClientRects().length > 0) {
        const a = indicator.getBoundingClientRect();
        const b = active.getBoundingClientRect();
        seen.push(Math.abs(a.y - b.y) <= 1 && Math.abs(a.height - b.height) <= 1 && Math.abs(a.width - b.width) <= 1 ? 'on' : `off ${Math.round(a.y)},${Math.round(a.width)}x${Math.round(a.height)}`);
      }
      if (performance.now() - start < 700) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await expect(row('four')).toHaveClass(/active/);
  // No ring on the tab that was clicked before, nor anywhere else.
  await expect(cursor()).toHaveCount(0);
  expect(await row('two').evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
  // The mark did not travel: it was on the row of the tab in front in every frame the sidebar drew.
  await chrome.waitForTimeout(800);
  const frames = await chrome.evaluate(() => (window as unknown as { __marks: string[] }).__marks);
  expect(frames.length).toBeGreaterThan(10);
  expect(frames.filter((frame) => frame !== 'on')).toEqual([]);
  const now = await mark();
  expect(now.title).toBe('four');
  expect(now.indicator).toEqual(now.active);
});

test('the ring is the keyboard’s cursor: arrows show it, the pointer and a keyboard that left do not, and it goes with the tab in front', async () => {
  const { chrome } = mozel;
  // A row chosen with the pointer: where the arrows go on from, and no ring, also once the list is drawn again.
  await row('two').click();
  const count = await rows().count();
  await open('one?again');
  await expect(rows()).toHaveCount(count + 1);
  await expect(row('one again')).toHaveCount(1);
  await expect(cursor()).toHaveCount(0);
  // ↓ from there: the ring is on the next row. (A tab opened behind stands right after the one in
  // front, so the rows read: one, five, four, three, two, one again.)
  await chrome.keyboard.press('ArrowDown');
  await expect(cursor()).toHaveCount(1);
  await expect(cursor().locator('.label')).toHaveText('one again');
  expect(await cursor().evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
  await chrome.keyboard.press('ArrowUp');
  await chrome.keyboard.press('ArrowUp');
  await expect(cursor().locator('.label')).toHaveText('three');
  // Another tab comes to the front by a command (⌃Tab) while the keyboard is in the list: the cursor is on it.
  await menu('Next Tab');
  await expect(row('one again')).toHaveClass(/active/);
  await expect(cursor().locator('.label')).toHaveText('one again');
  await menu('Previous Tab');
  await menu('Previous Tab');
  await expect(row('three')).toHaveClass(/active/);
  await expect(cursor().locator('.label')).toHaveText('three');
  // The keyboard leaves the list (a press on the funnel puts it in the filter's field): no ring is left behind.
  await chrome.locator('.search-row .search-btn').click();
  await expect(chrome.locator('.filter-input')).toBeFocused();
  await expect(cursor()).toHaveCount(0);
  // (Out of the field by a press on the sidebar's bare top. Escape would hand the keyboard to the
  // page a moment later, which takes it from the list again: the right thing, and a race here.)
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar').click({ position: { x: 5, y: 5 } });
  await expect(chrome.locator('.filter-input')).not.toBeFocused();
  // (An empty search ends when the keyboard leaves its field.)
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  // Enter on the cursor's row opens it, and the cursor stays the keyboard's.
  await chrome.locator('.space-open .list:not(.pinned)').focus();
  await chrome.keyboard.press('ArrowUp');
  await expect(cursor().locator('.label')).toHaveText('four');
  await chrome.keyboard.press('Enter');
  await expect(row('four')).toHaveClass(/active/);
  await expect(cursor()).toHaveCount(1);
});

test('a name that is being typed lives through a redraw: a tab that was not in front, and a folder', async () => {
  const { chrome } = mozel;
  const field = chrome.locator('.sidebar input.rename');
  // A double click on a row behind: its own coming to the front draws the list again.
  await expect(row('five')).not.toHaveClass(/active/);
  const count = await rows().count();
  await row('five').dblclick();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('five');
  await chrome.keyboard.type('Fifth');
  // A tab opens behind (as a page that loads or a session that speaks would redraw the list).
  await open('two?again');
  await expect(rows()).toHaveCount(count + 1);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Fifth');
  await chrome.keyboard.type(' page');
  await chrome.keyboard.press('Enter');
  await expect(row('Fifth page')).toHaveCount(1);
  await expect(field).toHaveCount(0);
  // The caret stays where it was: a letter typed in the middle lands in the middle.
  await row('Fifth page').dblclick();
  await expect(field).toBeFocused();
  await chrome.keyboard.press('End');
  for (let n = 0; n < 4; n += 1) await chrome.keyboard.press('ArrowLeft');
  await open('three?again');
  await expect(rows()).toHaveCount(count + 2);
  await chrome.keyboard.type('X');
  await expect(field).toHaveValue('Fifth Xpage');
  await chrome.keyboard.press('Escape');
  await expect(row('Fifth page')).toHaveCount(1);
  // A folder's name, the same way.
  await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
  await expect(field).toBeFocused();
  await chrome.keyboard.type('Read');
  await open('four?again');
  await expect(rows()).toHaveCount(count + 3);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Read');
  await chrome.keyboard.type(' later');
  await chrome.keyboard.press('Enter');
  await expect(chrome.locator('.tab-group-head .name')).toHaveText('Read later');
});

test('the list follows the tab in front: chosen by a command far down, and chosen while the sidebar was folded', async () => {
  const { chrome } = mozel;
  const count = await rows().count();
  for (let n = 0; n < 24; n += 1) await open(`one?n=${n}`);
  await expect(rows()).toHaveCount(count + 24);
  // The row at the very end of the list, beyond what the list shows.
  const last = (await rows().last().getAttribute('data-id'))!;
  const inSight = () =>
    chrome.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.sidebar .list:not(.pinned)')!;
      const active = list.querySelector<HTMLElement>('.item.active');
      if (!active) return 'no row';
      const box = list.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 ? 'in sight' : `out of sight (${Math.round(rect.top)} in ${Math.round(box.top)}…${Math.round(box.bottom)})`;
    });
  const first = (await rows().first().getAttribute('data-id'))!;
  await bridge('item:activate', { itemId: first });
  await expect.poll(inSight).toBe('in sight');
  const beyond = () =>
    chrome.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.sidebar .list:not(.pinned)')!;
      const items = list.querySelectorAll<HTMLElement>(':scope > .item');
      return items[items.length - 1]!.getBoundingClientRect().top > list.getBoundingClientRect().bottom;
    });
  await expect.poll(beyond).toBe(true);
  // Brought to the front by a command.
  await bridge('item:activate', { itemId: last });
  await expect(rows().last()).toHaveClass(/active/);
  await expect.poll(inSight).toBe('in sight');
  // Back to the top, fold, choose the last one again, unfold.
  await bridge('item:activate', { itemId: first });
  await expect.poll(inSight).toBe('in sight');
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await bridge('item:activate', { itemId: last });
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await sidesStill();
  await expect.poll(inSight).toBe('in sight');
  const now = await mark();
  expect(now.indicator).toEqual(now.active);
  // Scrolling by hand is the user's: the list does not go back to that row at the next redraw.
  const scrolled = () => chrome.evaluate(() => Math.round(document.querySelector<HTMLElement>('.sidebar .list:not(.pinned)')!.scrollTop));
  const before = await scrolled();
  const box = (await chrome.locator('.space-open .list:not(.pinned)').boundingBox())!;
  await chrome.mouse.move(box.x + 60, box.y + 100);
  await chrome.mouse.wheel(0, -300);
  await expect.poll(scrolled).toBeLessThan(before - 100);
  const by = await scrolled();
  await open('five?again');
  await expect(rows()).toHaveCount(count + 25);
  await chrome.waitForTimeout(200);
  expect(await scrolled()).toBe(by);
});

test('in the Bookmarks drawer the ring is drawn while the keyboard is in its list, and not after it has left', async () => {
  const { chrome } = mozel;
  for (const name of ['one', 'two']) await bridge('bookmark:add', { url: `${site}/${name}`, title: `Saved ${name}`, folder: null });
  await menu('Show All Bookmarks');
  const list = chrome.locator('.bm-list');
  await expect(list.locator('.bm-row')).toHaveCount(2);
  await list.focus();
  await chrome.keyboard.press('ArrowDown');
  const ringed = list.locator('.bm-row.kbd');
  await expect(ringed).toHaveCount(1);
  expect(await ringed.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
  // The keyboard goes to a field of the sidebar (the filter's): the row is still the list's choice, and wears no ring.
  await chrome.locator('.search-row .search-btn').click();
  await expect(chrome.locator('.filter-input')).toBeFocused();
  await expect(ringed).toHaveAttribute('aria-selected', 'true');
  expect(await ringed.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar').click({ position: { x: 5, y: 5 } });
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  await menu('Show All Bookmarks');
});

test('the mark of the tab in front keeps its row’s width while the sidebar is dragged narrower: at every step, after, and without gliding', async () => {
  const { chrome } = mozel;
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  const two = (await row('two').getAttribute('data-id'))!;
  await bridge('item:activate', { itemId: two });
  await expect(row('two')).toHaveClass(/active/);
  /** "on" when the mark covers its row's box; else both boxes. */
  const fit = async (): Promise<string> => {
    const now = await mark();
    return JSON.stringify(now.indicator) === JSON.stringify(now.active) ? 'on' : `mark ${now.indicator?.join(',')} row ${now.active?.join(',')}`;
  };
  await expect.poll(fit).toBe('on');
  // Every transition the mark begins from here on: a width that glides after the row would be one.
  await chrome.evaluate(() => {
    const glides: string[] = [];
    (window as unknown as { __glides: string[] }).__glides = glides;
    document.querySelector('.sidebar .list:not(.pinned) > .indicator')!.addEventListener('transitionrun', (event) => glides.push((event as TransitionEvent).propertyName));
  });
  const width = async (): Promise<number> => Math.round((await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!.width);
  const start = await width();
  const handle = (await chrome.locator('.sidebar:not(.sidebar-right) .sidebar-resizer').boundingBox())!;
  const x = handle.x + handle.width / 2;
  const y = handle.y + 300;
  // The press lands on the resizer, not on a part above it.
  expect(await chrome.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.className, [x, y])).toBe('sidebar-resizer');
  await chrome.mouse.move(x, y);
  await chrome.mouse.down();
  // Narrower by 15 pt a step, to the sidebar's least width (220): the mark is the row's width at each.
  for (let step = 1; step <= 4; step += 1) {
    await chrome.mouse.move(x - step * 15, y, { steps: 2 });
    await expect.poll(width).toBe(Math.max(220, start - step * 15));
    await expect.poll(fit).toBe('on');
  }
  await chrome.mouse.up();
  await expect.poll(fit).toBe('on');
  // And when whatever the drop draws has been drawn.
  await chrome.waitForTimeout(400);
  expect(await fit()).toBe('on');
  expect(await chrome.evaluate(() => (window as unknown as { __glides: string[] }).__glides.filter((property) => property === 'width'))).toEqual([]);
  // Back to the width it had.
  const now = await width();
  await chrome.mouse.move(x - (start - now), y);
  await chrome.mouse.down();
  await chrome.mouse.move(x, y, { steps: 3 });
  await chrome.mouse.up();
  await expect.poll(width).toBe(start);
  await expect.poll(fit).toBe('on');
});
