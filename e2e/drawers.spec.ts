// Drawers: Sessions, History and Bookmarks open beside the stage and narrow
// it; the page stays in use and takes what is opened from them. Settings still takes the stage,
// and steps aside when an item is asked for.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
/** Fires an application-menu item by label (menu accelerators are not deliverable through Playwright). */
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
/** The native view of the page whose address ends with `suffix`: where main put it, and whether it shows. */
const view = (suffix: string) =>
  mozel.app.evaluate(({ BrowserWindow }, tail) => {
    const win = BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!;
    // Two tabs may show the same address: the one on stage is the one meant.
    const matches = win.contentView.children.filter((v) => 'webContents' in v && (v as unknown as { webContents: Electron.WebContents }).webContents.getURL().endsWith(tail));
    const found = matches.find((v) => v.getVisible()) ?? matches[0];
    return found ? { ...found.getBounds(), visible: found.getVisible() } : null;
  }, suffix);
const stage = async () => (await mozel.chrome.locator('.stage').boundingBox())!;
const drawer = () => mozel.chrome.locator('.drawer');
const active = async () => {
  const snap = (await bridge('state:get')) as { spaces: Array<{ activeItemId: string | null }>; items: Record<string, { kind: string; url?: string; title: string }> };
  return snap.items[snap.spaces[0]!.activeItemId ?? ''] ?? null;
};

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Front page</title><h1>Front</h1>',
    '/two': '<title>Second page</title><p>two</p>',
    '/three': '<title>Third page</title><p>three</p>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  // Three visits for the history, the front page left on stage.
  for (const path of ['/two', '/three', '/']) {
    await bridge('item:open-url', { input: `${server.url}${path}`, background: false });
    await expect(mozel.chrome.locator('.list .item.active .label')).toHaveText(path === '/' ? 'Front page' : path === '/two' ? 'Second page' : 'Third page');
  }
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('History opens beside the page: the stage gets narrower, the page stays, and takes what is opened', async () => {
  const { chrome } = mozel;
  const before = await stage();
  await expect.poll(async () => (await view('/'))?.visible).toBe(true);
  const viewBefore = (await view('/'))!;

  await menu('Show All History');
  await expect(drawer()).toBeVisible();
  await expect(chrome.locator('.drawer .history')).toBeVisible();
  // Opened by a command (a key): no motion.
  await expect(drawer()).toHaveClass(/instant/);
  // Nothing covers the stage: the pane is there, its native view shows, both are narrower by the drawer and the gap.
  await expect(chrome.locator('.panel-layer')).toBeHidden();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  const width = (await drawer().boundingBox())!.width;
  expect(width).toBe(320);
  await expect.poll(async () => (await stage()).width).toBe(before.width - width - 8);
  await expect.poll(async () => (await view('/'))!.width).toBe(viewBefore.width - width - 8);
  expect((await view('/'))!.visible).toBe(true);
  expect((await drawer().boundingBox())!.x).toBe(before.x + before.width - width);
  // The filter has the keyboard; the list is the history.
  await expect(chrome.locator('.drawer .history .field')).toBeFocused();
  await expect(chrome.locator('.drawer .history .entry')).toHaveCount(3);
  // The head stands in three rows that do not break by themselves: the title with the count, what is shown, the
  // filter with "Clear…" beside it. (As one wrapping row its parts would break wherever the width ran out.)
  const head = await chrome.evaluate(() => {
    const top = (selector: string): number => Math.round(document.querySelector(`.drawer .history .head ${selector}`)!.getBoundingClientRect().top);
    const mid = (selector: string): number => ((box) => Math.round(box.top + box.height / 2))(document.querySelector(`.drawer .history .head ${selector}`)!.getBoundingClientRect());
    const drawer = document.querySelector('.drawer')!.getBoundingClientRect();
    const inside = [...document.querySelectorAll('.drawer .history .head > *')].every((el) => ((box) => box.width === 0 || (box.left >= drawer.left && box.right <= drawer.right))(el.getBoundingClientRect()));
    return { rows: [Math.abs(mid('h1') - mid('.sub')) <= 3, top('.segmented') > top('h1') + 10, top('.field') > top('.segmented') + 10, Math.abs(mid('.field') - mid('.btn')) <= 3], inside };
  });
  expect(head).toEqual({ rows: [true, true, true, true], inside: true });

  // An entry opens on the stage, beside the drawer, which stays.
  await chrome.locator('.drawer .history .entry', { hasText: 'Second page' }).click();
  await expect.poll(async () => (await active())?.title).toBe('Second page');
  await expect(drawer()).toBeVisible();
  await expect.poll(async () => (await view('/two'))?.visible).toBe(true);
  await expect.poll(async () => (await view('/two'))!.width).toBe(viewBefore.width - width - 8);

  // Escape, with the keyboard in the drawer, closes it; the page has its width back.
  await chrome.locator('.drawer .history .field').focus();
  await chrome.keyboard.press('Escape');
  await expect(drawer()).toBeHidden();
  await expect.poll(async () => (await stage()).width).toBe(before.width);
  await expect.poll(async () => (await view('/two'))!.width).toBe(viewBefore.width);
});

test('Sessions is a drawer too: a session started there shows on the stage, and the drawer keeps the keyboard', async () => {
  const { chrome } = mozel;
  // It has no sign in the dock: the drawer opens by its command, and what a command opens is there at once.
  await menuCommand(mozel, 'Sessions');
  await expect(chrome.locator('.drawer .agents')).toBeVisible();
  await expect(drawer()).toHaveClass(/instant/);
  await expect(chrome.locator('.drawer .agents .empty-list')).toContainText('No sessions yet');
  // The drawer starts a session, the login shell: its terminal is the stage's item now, the drawer lists it.
  await chrome.locator('.drawer .starter-tile', { hasText: 'Terminal' }).click();
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect(chrome.locator('.drawer .agents .session')).toHaveCount(1);
  await expect(drawer()).toBeVisible();
  // The terminal is fitted to the narrower stage, and that resize does not make it look busy.
  const session = ((await bridge('term:list')) as Array<{ id: string; cols: number; status: string }>)[0]!;
  await expect.poll(async () => ((await bridge('term:list')) as Array<{ status: string }>)[0]!.status, { timeout: 10_000 }).toBe('idle');
  const narrow = ((await bridge('term:list')) as Array<{ cols: number }>)[0]!.cols;
  // A card has the keyboard after a click on it; the list is not rebuilt under it, so it keeps it.
  const card = chrome.locator('.drawer .agents .session').first();
  await card.focus();
  await bridge('term:write', { sessionId: session.id, data: 'echo one\r' });
  await expect.poll(async () => ((await bridge('term:list')) as Array<{ status: string }>)[0]!.status, { timeout: 10_000 }).toBe('idle');
  await expect(card).toBeFocused();
  // Closing gives the terminal its columns back.
  await chrome.keyboard.press('Escape');
  await expect(drawer()).toBeHidden();
  await expect.poll(async () => ((await bridge('term:list')) as Array<{ cols: number }>)[0]!.cols).toBeGreaterThan(narrow);
  await expect.poll(async () => ((await bridge('term:list')) as Array<{ status: string }>)[0]!.status).toBe('idle');
});

test('a drawer that glides in resizes the terminal beside it once, when the pane has arrived', async () => {
  const { chrome } = mozel;
  const list = () => bridge('term:list') as Promise<Array<{ cols: number; status: string }>>;
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect.poll(async () => (await list())[0]!.status, { timeout: 10_000 }).toBe('idle');
  const wide = (await list())[0]!.cols;
  /** Every width the session has while the panes move (asked once per frame for most of a second). */
  const watch = () =>
    chrome.evaluate(async () => {
      const invoke = (window as unknown as { mozel: { invoke: (c: string) => Promise<Array<{ cols: number }>> } }).mozel.invoke;
      const seen: number[] = [];
      const end = performance.now() + 900;
      while (performance.now() < end) {
        const cols = (await invoke('term:list'))[0]!.cols;
        if (seen[seen.length - 1] !== cols) seen.push(cols);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return seen;
    });
  // Opened with the pointer: the pane glides to its new width (a dozen sizes on the way).
  let seen = watch();
  await chrome.locator('.dock button[title^="History"]').click();
  await expect(drawer()).toBeVisible();
  await expect(drawer()).not.toHaveClass(/instant/);
  const opening = await seen;
  // The terminal had two widths: the one before and the one after. It was not fitted on the way.
  expect(opening.length, JSON.stringify(opening)).toBe(2);
  expect(opening[0]).toBe(wide);
  expect(opening[1]).toBeLessThan(wide);
  // The same on the way back.
  seen = watch();
  await chrome.locator('.drawer .drawer-close').click();
  await expect(drawer()).toBeHidden();
  expect(await seen).toEqual([opening[1], wide]);
});

test('Escape typed into a terminal is the terminal\'s: the drawer stays; one drawer at a time', async () => {
  const { chrome } = mozel;
  await menu('Show All Bookmarks');
  await expect(chrome.locator('.drawer .bookmarks')).toBeVisible();
  // The keyboard goes back to the terminal on stage.
  await chrome.locator('.pane .term .xterm').click();
  await chrome.keyboard.press('Escape');
  await chrome.waitForTimeout(250);
  await expect(drawer()).toBeVisible();
  // Another drawer takes the place of the first.
  await menu('Show All History');
  await expect(chrome.locator('.drawer .history')).toBeVisible();
  await expect(chrome.locator('.drawer .bookmarks')).toBeHidden();
  await expect(chrome.locator('.drawer .panel:visible')).toHaveCount(1);
  // Its button closes it.
  await chrome.locator('.drawer .drawer-close').click();
  await expect(drawer()).toBeHidden();
});

test('Bookmarks beside the page: folders above their pages, and a bookmark opens on the stage', async () => {
  const { chrome } = mozel;
  await bridge('bookmark:add', { url: `${server.url}/three`, folder: 'Reading' });
  await menu('Show All Bookmarks');
  const panel = chrome.locator('.drawer .bookmarks');
  await expect(panel).toBeVisible();
  // One column: the folders stand above the list of pages.
  const tree = (await panel.locator('.bm-tree').boundingBox())!;
  const list = (await panel.locator('.bm-list').boundingBox())!;
  expect(list.y).toBeGreaterThanOrEqual(tree.y + tree.height);
  expect(Math.abs(tree.x - list.x)).toBeLessThan(8);
  await panel.locator('.bm-folder', { hasText: 'Reading' }).click();
  await panel.locator('.bm-row', { hasText: 'Third page' }).click();
  await expect.poll(async () => (await active())?.title).toBe('Third page');
  await expect(drawer()).toBeVisible();
  await expect.poll(async () => (await view('/three'))?.visible).toBe(true);
  await chrome.locator('.drawer .drawer-close').click();
});

test('Settings takes the stage, and steps aside when an item is asked for', async () => {
  const { chrome } = mozel;
  await menu('Settings…');
  await expect(chrome.locator('.panel-layer .settings')).toBeVisible();
  await expect(drawer()).toBeHidden();
  await expect(chrome.locator('.pane')).toHaveCount(0);
  // A row that is not the active one: its item shows, Settings is gone.
  const other = chrome.locator('.list .item:not(.active)').first();
  const otherId = (await other.getAttribute('data-id'))!;
  await other.click();
  await expect(chrome.locator('.panel-layer')).toBeHidden();
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(chrome.locator(`.list .item.active[data-id="${otherId}"]`)).toHaveCount(1);
  await expect.poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.filter((v) => v.getVisible()).length)).toBe(1);
  // The row of the item that already was the active one does the same: it was clicked to be seen.
  await menu('Settings…');
  await expect(chrome.locator('.panel-layer .settings')).toBeVisible();
  await chrome.locator('.list .item.active').click();
  await expect(chrome.locator('.panel-layer')).toBeHidden();
  // Escape closes it from anywhere.
  await menu('Settings…');
  await expect(chrome.locator('.panel-layer .settings')).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.panel-layer')).toBeHidden();

  // A terminal that was on stage comes back at the size it had: it is never fitted to a pane
  // that has no size yet (it would become 2 × 1 for a frame, and its program would redraw three times).
  await chrome.locator('.list .item', { hasText: 'zsh' }).click();
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  const list = () => bridge('term:list') as Promise<Array<{ cols: number; rows: number; status: string; lastOutputAt: number }>>;
  await expect.poll(async () => (await list())[0]!.status, { timeout: 10_000 }).toBe('idle');
  // It was last on stage beside a drawer: shown again, it takes the full width at once (the stage's, between the two
  // sidebars: 720 pt at the default window, 93 columns).
  await expect.poll(async () => (await list())[0]!.cols).toBeGreaterThan(85);
  expect(await chrome.evaluate(() => Math.abs(document.querySelector('.pane .term')!.closest('.pane')!.getBoundingClientRect().width - document.querySelector('.stage')!.getBoundingClientRect().width))).toBeLessThan(20);
  const before = (await list())[0]!;
  await menu('Settings…');
  await expect(chrome.locator('.panel-layer .settings')).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await chrome.waitForTimeout(700);
  const after = (await list())[0]!;
  expect([after.cols, after.rows]).toEqual([before.cols, before.rows]);
  expect(after.lastOutputAt).toBe(before.lastOutputAt);
});

test('History with more pages than its drawer holds: the head keeps its rows, and the list begins under them', async () => {
  const { chrome } = mozel;
  // Forty more visits, in a tab of their own: the list must be longer than the drawer, to show that the head does not
  // give way to a long list (the tabs, the filter and the first pages drawn over each other).
  await bridge('item:create', { kind: 'web', url: `${server.url}/` });
  await mozel.app.evaluate(
    async ({ webContents }, [origin, count]) => {
      const contents = webContents.getAllWebContents().filter((c) => c.getURL() === `${origin}/`).at(-1)!;
      for (let n = 1; n <= count; n += 1) await contents.loadURL(`${origin}/?visit=${n}`).catch(() => undefined);
    },
    [server.url, 40] as const,
  );
  await menu('Show All History');
  await expect(chrome.locator('.drawer .history')).toBeVisible();
  await expect.poll(() => chrome.locator('.drawer .history .entry').count()).toBeGreaterThan(40);
  const seen = await chrome.evaluate(() => {
    const panel = document.querySelector('.drawer .history')!;
    const head = panel.querySelector('.head')!;
    const parts = [...head.children].filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.getBoundingClientRect());
    const list = panel.querySelector('.list-h')!.getBoundingClientRect();
    return { longer: panel.scrollHeight > panel.clientHeight, head: Math.round(head.getBoundingClientRect().height), content: head.scrollHeight, under: Math.round(list.top - Math.max(...parts.map((part) => part.bottom))) };
  });
  expect(seen.longer).toBe(true);
  // The head is as tall as what is in it, and the list begins below its last row.
  expect(seen.head).toBe(seen.content);
  expect(seen.under).toBeGreaterThanOrEqual(8);
  await chrome.keyboard.press('Escape');
});
