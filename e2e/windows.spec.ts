// Real windows, as Arc has them: each window shows one space; New Window (⌘N) opens one on a new space with ⌘T's
// palette, New Private Window (⇧⌘N) one on a private space that is erased when it closes; a space another window shows
// is gone to, not shown twice; a window's page cannot act on another window's space.
import http from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let site: { url: string; close: () => Promise<void> };

interface Snap {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string; private: boolean; itemIds: string[] }>;
  items: Record<string, { kind: string; url?: string; title: string }>;
  elsewhere?: string[];
}

/** The state as one window's page sees it (its own space is the active one). */
const snap = (page: Page): Promise<Snap> => page.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<Snap> } }).mozel.invoke('state:get'));
const invoke = (page: Page, channel: string, payload?: unknown): Promise<unknown> =>
  page.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);

/** The chrome windows as main has them: each one's title (its space's name), whether it has the keyboard, and the addresses of the pages standing in it. */
const chromeWindows = (): Promise<Array<{ id: number; title: string; focused: boolean; bounds: { x: number; y: number; width: number; height: number }; pages: string[] }>> =>
  mozel.app.evaluate(({ BrowserWindow, WebContentsView }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed() && win.webContents.getURL().endsWith('/index.html'))
      .map((win) => ({
        id: win.id,
        title: win.getTitle(),
        focused: win.isFocused(),
        bounds: win.getBounds(),
        pages: win.contentView.children.filter((child): child is Electron.WebContentsView => child instanceof WebContentsView && child.getVisible()).map((child) => child.webContents.getURL()).filter((url) => url.startsWith('http')),
      }))
      .sort((a, b) => a.id - b.id),
  );

/** Brings the n-th chrome window to the front (the app first: a window of an app that is not in front takes no focus). */
const focusWindow = (n: number): Promise<void> =>
  mozel.app.evaluate(({ app, BrowserWindow }, index) => {
    const win = BrowserWindow.getAllWindows()
      .filter((one) => !one.isDestroyed() && one.webContents.getURL().endsWith('/index.html'))
      .sort((a, b) => a.id - b.id)[index];
    app.focus({ steal: true });
    win?.focus();
  }, n);

/** Runs a command of the menu bar and waits for the chrome page and the palette of the window it opens. */
async function opened(label: string): Promise<{ chrome: Page; overlay: Page; ask: Page }> {
  const before = new Set(mozel.app.windows());
  await menuCommand(mozel, label);
  const found: { chrome?: Page; overlay?: Page; ask?: Page } = {};
  const started = Date.now();
  const all = () => found.chrome && found.overlay && found.ask;
  while (!all() && Date.now() - started < 20_000) {
    for (const page of mozel.app.windows()) {
      if (before.has(page)) continue;
      if (page.url() === '') await page.waitForLoadState('domcontentloaded').catch(() => undefined);
      if (page.url().endsWith('/index.html')) found.chrome = page;
      if (page.url().endsWith('/overlay.html')) found.overlay = page;
      if (page.url().endsWith('/ask.html')) found.ask = page;
    }
    if (!all()) await mozel.app.waitForEvent('window', { timeout: 2_000 }).catch(() => null);
  }
  if (!found.chrome || !found.overlay || !found.ask) throw new Error(`${label} opened no window`);
  await found.chrome.waitForSelector('.sidebar', { state: 'attached' });
  return { chrome: found.chrome, overlay: found.overlay, ask: found.ask };
}

/** Types an address into a window's palette (open already) and waits for the tab it makes. */
async function typeAddress(overlay: Page, address: string): Promise<void> {
  await expect(overlay.locator('.palette input')).toBeFocused();
  await overlay.keyboard.type(address);
  await overlay.keyboard.press('Enter');
}

test.beforeAll(async () => {
  // A site that sets a cookie and says which cookie it was sent.
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/set') res.setHeader('Set-Cookie', 'secret=private-window; Path=/; Max-Age=3600');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>${path === '/set' ? 'Set' : 'Check'}</title><p id="sent">${req.headers.cookie ?? 'none'}</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = { url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  await mozel?.close();
  await site?.close();
});

test('⌘N opens a second window on a space of its own, with the palette; what is typed there opens in that window', async () => {
  const first = await snap(mozel.chrome);
  const { chrome, overlay } = await opened('New Window');
  const second = await snap(chrome);
  expect(second.activeSpaceId).not.toBe(first.activeSpaceId);
  expect(second.spaces.length).toBe(first.spaces.length + 1);
  expect(second.elsewhere).toEqual([first.activeSpaceId]);
  // The first window still shows its own space; each strip rings the disc of the space the other window shows.
  expect((await snap(mozel.chrome)).activeSpaceId).toBe(first.activeSpaceId);
  await expect(mozel.chrome.locator(`.fleet .space.in-window[data-id="${second.activeSpaceId}"]`)).toHaveCount(1);
  await expect(chrome.locator(`.fleet .space.in-window[data-id="${first.activeSpaceId}"]`)).toHaveCount(1);
  await expect(chrome.locator('.fleet .space.in-window')).toHaveCount(1);
  await expect.poll(async () => (await chromeWindows()).length).toBe(2);
  // Its palette is open, as ⌘T opens it; an address typed there makes a tab in this window's space.
  await typeAddress(overlay, `${site.url}/check?w=2`);
  await expect.poll(async () => Object.values((await snap(chrome)).items).some((item) => item.url === `${site.url}/check?w=2`)).toBe(true);
  const after = await snap(chrome);
  const space2 = after.spaces.find((space) => space.id === second.activeSpaceId)!;
  expect(space2.itemIds.some((id) => after.items[id]?.url === `${site.url}/check?w=2`)).toBe(true);
  const space1 = after.spaces.find((space) => space.id === first.activeSpaceId)!;
  expect(space1.itemIds.some((id) => after.items[id]?.url === `${site.url}/check?w=2`)).toBe(false);
  // The page stands in the second window, not in the first.
  await expect.poll(async () => (await chromeWindows()).map((win) => win.pages.some((url) => url.endsWith('/check?w=2')))).toEqual([false, true]);
  // Each window is named after its space.
  const titles = (await chromeWindows()).map((win) => win.title);
  expect(titles).toEqual([first.spaces.find((s) => s.id === first.activeSpaceId)!.name, space2.name]);
  // The send picker of window 2's page (its bar's Agent button) opens in window 2, not in window 1.
  const pageId = space2.itemIds.find((id) => after.items[id]?.url === `${site.url}/check?w=2`)!;
  const pickerIn = (): Promise<boolean[]> =>
    mozel.app.evaluate(({ BrowserWindow, WebContentsView }) =>
      BrowserWindow.getAllWindows()
        .filter((win) => win.webContents.getURL().endsWith('/index.html'))
        .sort((a, b) => a.id - b.id)
        .map((win) => win.contentView.children.some((child) => child instanceof WebContentsView && child.getVisible() && child.webContents.getURL().endsWith('/picker.html'))),
    );
  await invoke(chrome, 'page:agent-menu', { itemId: pageId, x: 600, y: 60 });
  await expect.poll(pickerIn).toEqual([false, true]);
  const picker = mozel.app.windows().find((page) => page.url().endsWith('/picker.html'))!;
  await picker.keyboard.press('Escape');
  await expect.poll(pickerIn).toEqual([false, false]);
});

test('choosing, in window 2, the space window 1 shows brings window 1 forward; window 2 keeps its space', async () => {
  const chrome2 = mozel.app.windows().filter((page) => page.url().endsWith('/index.html'))[1]!;
  const one = await snap(mozel.chrome);
  const two = await snap(chrome2);
  // Window 2 is in front.
  await focusWindow(1);
  await expect.poll(async () => (await chromeWindows()).map((win) => win.focused)).toEqual([false, true]);
  // The disc of window 1's space in window 2's strip.
  const index = two.spaces.findIndex((space) => space.id === one.activeSpaceId);
  await chrome2.locator('.fleet .space').nth(index).click();
  await expect.poll(async () => (await chromeWindows()).map((win) => win.focused)).toEqual([true, false]);
  expect((await snap(chrome2)).activeSpaceId).toBe(two.activeSpaceId);
  expect((await snap(mozel.chrome)).activeSpaceId).toBe(one.activeSpaceId);
});

test('a window’s page cannot act on what another window shows: the call is refused', async () => {
  const chrome2 = mozel.app.windows().filter((page) => page.url().endsWith('/index.html'))[1]!;
  // A tab in window 1's space.
  await invoke(mozel.chrome, 'item:open-url', { input: `${site.url}/check?w=1`, background: false });
  await expect.poll(async () => Object.values((await snap(mozel.chrome)).items).some((item) => item.url === `${site.url}/check?w=1`)).toBe(true);
  const one = await snap(mozel.chrome);
  const tabOfOne = one.spaces.find((space) => space.id === one.activeSpaceId)!.itemIds.find((id) => one.items[id]?.url === `${site.url}/check?w=1`)!;
  const refused = (channel: string, payload: unknown) => invoke(chrome2, channel, payload).then(() => 'done', (error: Error) => error.message);
  expect(await refused('item:close', { itemId: tabOfOne })).toContain('shown in another window');
  expect(await refused('nav:reload', { itemId: tabOfOne })).toContain('shown in another window');
  expect(await refused('space:remove', { spaceId: one.activeSpaceId })).toContain('shown in another window');
  expect(await refused('space:rename', { spaceId: one.activeSpaceId, name: 'Taken' })).toContain('shown in another window');
  // Nothing of it happened.
  const still = await snap(mozel.chrome);
  expect(still.items[tabOfOne]).toBeDefined();
  expect(still.spaces.find((space) => space.id === one.activeSpaceId)?.name).not.toBe('Taken');
  // Its own tab it may close; window 1 may act on its own.
  expect(await invoke(mozel.chrome, 'item:close', { itemId: tabOfOne }).then(() => 'done')).toBe('done');
});

test('⇧⌘W closes the window: a space New Window made with no tab goes with it, one with a tab stays', async () => {
  // Window 2 holds a tab (the first test's): it stays when the window closes.
  const chrome2 = mozel.app.windows().filter((page) => page.url().endsWith('/index.html'))[1]!;
  const kept = (await snap(chrome2)).activeSpaceId;
  await focusWindow(1);
  await expect.poll(async () => (await chromeWindows()).map((win) => win.focused)).toEqual([false, true]);
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  const afterKept = await snap(mozel.chrome);
  expect(afterKept.spaces.some((space) => space.id === kept)).toBe(true);
  expect(afterKept.elsewhere ?? []).toEqual([]);
  // A new window, closed with nothing in it: its space goes, and nothing of the window is left (its page, its palette,
  // its ask view, its list under a field: every webContents it brought is gone with it).
  const count = afterKept.spaces.length;
  const contentsCount = (): Promise<number> => mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((one) => !one.isDestroyed()).length);
  const contentsBefore = await contentsCount();
  const { chrome } = await opened('New Window');
  expect(await contentsCount()).toBeGreaterThanOrEqual(contentsBefore + 4);
  const made = (await snap(chrome)).activeSpaceId;
  expect((await snap(mozel.chrome)).spaces.length).toBe(count + 1);
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  await expect.poll(async () => (await snap(mozel.chrome)).spaces.length).toBe(count);
  expect((await snap(mozel.chrome)).spaces.some((space) => space.id === made)).toBe(false);
  await expect.poll(contentsCount).toBe(contentsBefore);
  // The space that stayed can be shown from the window that is left, with its page.
  await invoke(mozel.chrome, 'space:activate', { spaceId: kept });
  await expect.poll(async () => (await snap(mozel.chrome)).activeSpaceId).toBe(kept);
  await expect.poll(async () => (await chromeWindows())[0]?.pages.some((url) => url.endsWith('/check?w=2'))).toBe(true);
});

test('⇧⌘N opens a private window; its cookies are gone once it closes, and no other window sends them', async () => {
  const { chrome, overlay } = await opened('New Private Window');
  const secret = await snap(chrome);
  const space = secret.spaces.find((one) => one.id === secret.activeSpaceId)!;
  expect(space.private).toBe(true);
  // The chrome says it is private, as a private space does (the open space's pill, striped), and so does its title.
  await expect(chrome.locator('.fleet .space.active.private')).toHaveCount(1);
  await expect.poll(async () => (await chromeWindows()).at(-1)?.title).toBe('Private');
  await typeAddress(overlay, `${site.url}/set`);
  await expect.poll(async () => Object.values((await snap(chrome)).items).some((item) => item.url === `${site.url}/set`)).toBe(true);
  // The page of the same window is sent the cookie (it is there while the window is).
  const partition = `private-${space.id}`;
  const cookies = (): Promise<number> => mozel.app.evaluate(async ({ session }, name) => (await session.fromPartition(name).cookies.get({})).length, partition);
  await expect.poll(cookies).toBe(1);
  // Nothing at work in it: it closes without a question, and its space and its session's memory go.
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  await expect.poll(cookies).toBe(0);
  expect((await snap(mozel.chrome)).spaces.some((one) => one.id === space.id)).toBe(false);
  // A new private window, and the ordinary one, are sent no cookie.
  const again = await opened('New Private Window');
  await typeAddress(again.overlay, `${site.url}/check?again`);
  const page = (suffix: string): Page | undefined => mozel.app.windows().find((one) => one.url().endsWith(suffix));
  await expect.poll(async () => (await page('/check?again')?.locator('#sent').textContent()) ?? '').toBe('none');
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  await invoke(mozel.chrome, 'item:open-url', { input: `${site.url}/check?plain`, background: false });
  await expect.poll(async () => (await page('/check?plain')?.locator('#sent').textContent()) ?? '').toBe('none');
});

test('a private window with a terminal at work asks once before it goes; Cancel keeps it, Close Window ends it all', async () => {
  const { chrome, overlay, ask } = await opened('New Private Window');
  await expect(overlay.locator('.palette input')).toBeFocused();
  await overlay.keyboard.press('Escape');
  const { itemId } = (await invoke(chrome, 'item:create', { kind: 'terminal' })) as { itemId: string };
  const spaceId = (await snap(chrome)).activeSpaceId;
  const sessionId = ((await snap(chrome)).items[itemId] as unknown as { sessionId: string }).sessionId;
  const running = (page: Page): Promise<boolean> =>
    page.evaluate(async (id) => ((await (window as unknown as { mozel: { invoke: (c: string) => Promise<Array<{ id: string; status: string }>> } }).mozel.invoke('term:list')) ?? []).some((one) => one.id === id && one.status === 'running'), sessionId);
  await expect.poll(() => running(chrome)).toBe(true);
  await menuCommand(mozel, 'Close Window');
  await expect(ask.locator('.card .title')).toHaveText('Close Private Window?');
  await expect(ask.locator('.card')).toContainText('erases everything in it');
  await ask.locator('.card').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(ask.locator('.card')).toHaveCount(0);
  expect((await chromeWindows()).length).toBe(2);
  expect(await running(chrome)).toBe(true);
  // Asked again, by its own close button while the other window is in front (as a click on an inactive window's
  // button does): the question stands in the window that closes. Let go this time: the window, its space and its
  // terminal's program are gone.
  await focusWindow(0);
  await expect.poll(async () => (await chromeWindows()).map((win) => win.focused)).toEqual([true, false]);
  await mozel.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .filter((one) => one.webContents.getURL().endsWith('/index.html'))
      .sort((a, b) => a.id - b.id)[1]
      ?.close();
  });
  await expect(ask.locator('.card .title')).toHaveText('Close Private Window?');
  await expect(mozel.ask.locator('.card')).toHaveCount(0);
  await ask.locator('.card').getByRole('button', { name: 'Close Window', exact: true }).click();
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  const left = await snap(mozel.chrome);
  expect(left.spaces.some((space) => space.id === spaceId)).toBe(false);
  expect(left.items[itemId]).toBeUndefined();
  await expect.poll(() => running(mozel.chrome)).toBe(false);
});

test('closing the last window keeps Mozel running; ⌘N or the Dock’s icon opens a window again', async () => {
  const spaceBefore = (await snap(mozel.chrome)).activeSpaceId;
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(0);
  // Still running: main answers, and ⌘N opens a window on a new space.
  const { chrome } = await opened('New Window');
  expect((await snap(chrome)).activeSpaceId).not.toBe(spaceBefore);
  await menuCommand(mozel, 'Close Window');
  await expect.poll(async () => (await chromeWindows()).length).toBe(0);
  // The Dock's icon (macOS's `activate`): a window on the space the last one showed.
  const before = new Set(mozel.app.windows());
  await mozel.app.evaluate(({ app }) => app.emit('activate'));
  await expect.poll(async () => (await chromeWindows()).length).toBe(1);
  const back = await (async () => {
    for (;;) {
      const page = mozel.app.windows().find((one) => !before.has(one) && one.url().endsWith('/index.html'));
      if (page) return page;
      await mozel.app.waitForEvent('window', { timeout: 2_000 }).catch(() => null);
    }
  })();
  await back.waitForSelector('.sidebar', { state: 'attached' });
  expect((await snap(back)).activeSpaceId).toBe(spaceBefore);
  // The Dock's menu has New Window and New Private Window.
  const dock = await mozel.app.evaluate(({ app }) => app.dock?.getMenu()?.items.map((item) => item.label) ?? []);
  expect(dock.slice(0, 2)).toEqual(['New Window', 'New Private Window']);
});

test('a restart brings the ordinary windows back, on their spaces and where they stood; never the private one', async () => {
  await mozel.close();
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  const userData = mozel.userData;
  const one = (await snap(mozel.chrome)).activeSpaceId;
  const two = await opened('New Window');
  await typeAddress(two.overlay, `${site.url}/check?kept`);
  await expect.poll(async () => Object.values((await snap(two.chrome)).items).some((item) => item.url === `${site.url}/check?kept`)).toBe(true);
  const made = (await snap(two.chrome)).activeSpaceId;
  const secret = await opened('New Private Window');
  const hidden = (await snap(secret.chrome)).activeSpaceId;
  // (No narrower than the minimum window width, 1000 pt.)
  const places = [
    { x: 60, y: 80, width: 1000, height: 700 },
    { x: 300, y: 180, width: 1100, height: 640 },
    { x: 200, y: 120, width: 1050, height: 600 },
  ];
  await mozel.app.evaluate(({ BrowserWindow }, bounds) => {
    const chrome = BrowserWindow.getAllWindows()
      .filter((win) => win.webContents.getURL().endsWith('/index.html'))
      .sort((a, b) => a.id - b.id);
    chrome.forEach((win, index) => win.setBounds(bounds[index]!));
  }, places);
  await expect.poll(async () => (await chromeWindows()).map((win) => win.bounds)).toEqual(places);
  await mozel.close();
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'] });
  await expect.poll(async () => (await chromeWindows()).length).toBe(2);
  expect((await chromeWindows()).map((win) => win.bounds)).toEqual(places.slice(0, 2));
  const pages = mozel.app.windows().filter((page) => page.url().endsWith('/index.html'));
  for (const page of pages) await page.waitForSelector('.sidebar', { state: 'attached' });
  const shown = await Promise.all(pages.map(async (page) => (await snap(page)).activeSpaceId));
  expect(shown.sort()).toEqual([one, made].sort());
  const now = await snap(mozel.chrome);
  expect(now.spaces.some((space) => space.id === hidden)).toBe(false);
  const space2 = now.spaces.find((space) => space.id === made)!;
  expect(space2.itemIds.some((id) => now.items[id]?.url === `${site.url}/check?kept`)).toBe(true);
  expect((await chromeWindows()).map((win) => win.title)).not.toContain('Private');
});
