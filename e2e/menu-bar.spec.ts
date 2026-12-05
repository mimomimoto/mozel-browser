// The menu bar, driven through Menu.getApplicationMenu(): the order browsers share, a private space on ⇧⌘N, the
// Extensions menu (between Agents and Window; a popup from it under the right end of the page's bar, at its page's size
// and following it; what an extension writes on its button after its name; nothing of them left in the sidebar),
// History's Recently Closed and Recently Visited, Check for Updates… reaching the updater (the stand-in,
// `MOZEL_UPDATER`), and a bar built again while the user types without taking the keyboard.
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { EXTENSIONS_MENU, extensionCommand, extensionLabel, launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: { url: string; close: () => Promise<void> };

test.beforeAll(async () => {
  server = await startServer({
    '/a': '<!doctype html><title>Alpha page</title><p>Alpha</p>',
    '/b': '<!doctype html><title>Beta page</title><p>Beta</p>',
    '/c': '<!doctype html><title>Gamma page</title><p>Gamma</p>',
  });
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-menubar-'));
  // One with a popup, one whose button only tells it of the click (it counts the clicks on its badge), and one whose
  // popup grows by itself after it has loaded.
  const entries = ['hello-ext', 'click-ext', 'grow-ext'].map((name) => ({ path: path.resolve(import.meta.dirname, 'fixtures', name), enabled: true }));
  await writeFile(path.join(userData, 'extensions.json'), JSON.stringify({ entries }));
  // The stand-in updater whose feed names this build's own version (0.1.0): a check ends "up to date".
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_UPDATER: path.join(userData, 'installed.log'), MOZEL_UPDATER_FEED: '0.1.0' } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await server?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const activeSpace = async () => {
  const state = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; name: string; private: boolean }> };
  return state.spaces.find((space) => space.id === state.activeSpaceId)!;
};

/** An item of the menu bar by its path of labels ("History", "Recently Closed", "Alpha page"): what it shows. */
interface Seen {
  label: string;
  accelerator: string | null;
  enabled: boolean;
  checked: boolean;
  type: string;
}
const menuAt = (labels: string[]): Promise<{ item: Seen; items: Seen[] } | null> =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let found: Electron.MenuItem | undefined;
    for (const label of wanted) {
      found = items.find((item) => item.label === label && item.visible);
      if (!found) return null;
      items = found.submenu?.items ?? [];
    }
    const seen = (item: Electron.MenuItem) => ({ label: item.type === 'separator' ? '—' : item.label, accelerator: (item.accelerator as string | undefined) ?? null, enabled: item.enabled, checked: item.checked, type: item.type });
    return { item: seen(found!), items: items.filter((item) => item.visible).map(seen) };
  }, labels);
/** The labels of a submenu, '—' for a separator. */
const words = async (labels: string[]): Promise<string[]> => (await menuAt(labels))?.items.map((item) => item.label) ?? [];
/** Presses an item of the menu bar by its path, as a click there would. */
const press = (labels: string[]): Promise<void> =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let found: Electron.MenuItem | undefined;
    for (const label of wanted) {
      found = items.find((item) => item.label === label && item.visible);
      if (!found) throw new Error(`no menu item ${wanted.join(' › ')}`);
      items = found.submenu?.items ?? [];
    }
    (found as unknown as { click: () => void }).click();
  }, labels);

test('the menus stand as browsers have them, and File › New Private Space (⌥⇧⌘N) opens a private space', async () => {
  const tops = await mozel.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((item) => item.label));
  // Extensions has a menu of its own, beside Window as Arc has it.
  expect(tops.slice(1)).toEqual(['File', 'Edit', 'View', 'History', 'Bookmarks', 'Spaces', 'Agents', 'Extensions', 'Window', 'Help']);
  // Windows as browsers have them (⌘N, ⇧⌘N), then Mozel's spaces.
  expect((await words(['File'])).slice(0, 6)).toEqual(['New Tab', 'New Window', 'New Private Window', '—', 'New Space', 'New Private Space']);
  expect((await menuAt(['File', 'New Window']))?.item.accelerator).toBe('CommandOrControl+N');
  expect((await menuAt(['File', 'New Private Window']))?.item.accelerator).toBe('Shift+CommandOrControl+N');
  expect((await menuAt(['File', 'Close Window']))?.item.accelerator).toBe('Shift+CommandOrControl+W');
  expect((await menuAt(['File', 'New Private Space']))?.item.accelerator).toBe('Alt+Shift+CommandOrControl+N');
  expect((await menuAt(['File', 'New Board']))?.item.accelerator).toBe('Control+Command+N');
  expect(await words(['Window'])).toContain('Downloads');
  expect(await words(['Window'])).not.toContain('Extensions');
  expect(await words(['Window'])).not.toContain('Performance');
  expect(await words(['Help'])).toEqual(['Keyboard Shortcuts', 'Show Crash Log in Finder']);

  const home = await activeSpace();
  expect(home.private).toBe(false);
  await press(['File', 'New Private Space']);
  await expect.poll(async () => (await activeSpace()).private).toBe(true);
  // Spaces lists both, the private one checked (the bar is built again a moment after the change).
  await expect.poll(() => words(['Spaces'])).toEqual(['Next Space', 'Previous Space', '—', home.name, 'Private']);
  expect((await menuAt(['Spaces', 'Private']))?.item.checked).toBe(true);
  await press(['Spaces', home.name]);
  await expect.poll(async () => (await activeSpace()).id).toBe(home.id);

  // Where a space is made, the private one is offered too: the + of the spaces has it on a right click.
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
  await mozel.chrome.locator('.fleet .space-add').click({ button: 'right' });
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((item) => item.label) ?? [])).toEqual(['New Space', 'New Private Space']);
  await mozel.app.evaluate(() => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((entry) => entry.label === 'New Private Space');
    (item as unknown as { click: () => void }).click();
  });
  await expect.poll(async () => (await activeSpace()).private).toBe(true);
  await press(['Spaces', home.name]);
  await expect.poll(async () => (await activeSpace()).id).toBe(home.id);
});

test('on macOS every item of every menu that can be chosen carries an SF Symbol this Mac draws, as Apple’s apps have them', async () => {
  test.skip(process.platform !== 'darwin', 'the signs are macOS’s own');
  const { missing, read } = await mozel.app.evaluate(({ Menu }) => {
    const out: string[] = [];
    let seen = 0;
    const walk = (items: Electron.MenuItem[], path: string): void => {
      for (const item of items) {
        if (item.type === 'separator' || !item.visible) continue;
        const name = `${path} › ${item.label || item.role}`;
        // A heading or a placeholder ("Recently Visited", "Nothing Closed Yet") is not chosen.
        const chosen = item.enabled || item.type === 'submenu';
        const icon = item.icon;
        const drawn = typeof icon === 'object' && icon !== null && !icon.isEmpty();
        if (chosen) seen += 1;
        if (chosen && !drawn) out.push(name);
        if (item.submenu) walk(item.submenu.items, name);
      }
    };
    for (const top of Menu.getApplicationMenu()!.items) walk(top.submenu?.items ?? [], top.label);
    return { missing: out, read: seen };
  });
  expect(missing).toEqual([]);
  // Every menu was read: about a hundred items (the commands of the table, the system's own, the lists).
  expect(read).toBeGreaterThan(90);
});

test('File › New Space with a Tab (no key since ⌘D went to New Split): a new space in front, with the palette open for its first tab; Favorite is ⌥⌘F', async () => {
  // ⌘D is New Split, so New Space with a Tab has no key.
  expect((await menuAt(['File', 'New Space with a Tab']))?.item.accelerator ?? null).toBeNull();
  expect((await menuAt(['View', 'Layout', 'New Split']))?.item.accelerator).toBe('CommandOrControl+D');
  expect((await menuAt(['Bookmarks', 'Add / Remove Favorite']))?.item.accelerator).toBe('Alt+CommandOrControl+F');
  const before = await activeSpace();
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.evaluate(() => {
    const w = window as unknown as { mozel: { on: (c: string, f: (p: unknown) => void) => void }; opened: string[] };
    w.opened = [];
    w.mozel.on('palette:open', (p) => w.opened.push((p as { mode: string }).mode));
  });
  await press(['File', 'New Space with a Tab']);
  await expect.poll(async () => (await activeSpace()).id).not.toBe(before.id);
  const made = await activeSpace();
  expect(made.private).toBe(false);
  await expect.poll(() => overlay.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['new']);
  await overlay.keyboard.press('Escape');
  await press(['Spaces', before.name]);
  await expect.poll(async () => (await activeSpace()).id).toBe(before.id);
});

/**
 * Where the extension popup's view stands in its window, whether it has the keyboard, and the window's content box; null
 * when none is open. The keyboard: the popup says it is focused, and it is the one contents the app names as focused (the
 * chrome page's own `isFocused()` stayed true beside it in a fresh app, so it tells nothing).
 */
const popupSeen = (): Promise<{ bounds: Electron.Rectangle; focused: boolean; content: Electron.Rectangle; last: boolean } | null> =>
  mozel.app.evaluate(({ BrowserWindow, webContents }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const views = win.contentView.children;
      for (const view of views) {
        const contents = (view as Electron.WebContentsView).webContents as Electron.WebContents | undefined;
        if (!contents || contents.isDestroyed() || !contents.getURL().endsWith('/popup.html')) continue;
        const content = win.getContentBounds();
        const focused = contents.isFocused() && webContents.getFocusedWebContents()?.id === contents.id;
        return { bounds: view.getBounds(), focused, content: { ...content, x: 0, y: 0 }, last: views.at(-1) === view };
      }
    }
    return null;
  });
/** The bar in the window's top row, in the window's points: its right end, and the foot of its last button. */
const topRightBar = (): Promise<{ right: number; bottom: number }> =>
  mozel.chrome.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('.stage-bar .pane-header:not([hidden])')!;
    const buttons = [...bar.querySelectorAll<HTMLElement>('button')].filter((button) => button.getClientRects().length > 0).map((button) => button.getBoundingClientRect());
    const last = buttons.sort((a, b) => b.right - a.right)[0]!;
    return { right: bar.getBoundingClientRect().right, bottom: last.bottom };
  });
/** Whether Mozel's main window is the key window (the one the system gives the keyboard to). */
const windowKey = (): Promise<boolean> => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.isFocused() ?? false);
/**
 * The window takes the focus first, as it has when the user opens a menu of the bar (the bar acts on the key window). Says
 * whether it became the key window: while another app is in front macOS may keep it from that (the window may resign
 * by itself shortly after a start, and `focus()` does not always bring it back).
 */
const focusWindow = async (): Promise<boolean> => {
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.focus());
  for (let i = 0; i < 10; i++) {
    if (await windowKey()) return true;
    await mozel.chrome.waitForTimeout(100);
  }
  return false;
};
/**
 * Escape, sent to the popup as the system sends a key (through the page's input, where the popup's `before-input-event`
 * hears it). Playwright's own keys go past that event: pressed on the popup's page they left it open with the window key.
 */
const escapePopup = (): Promise<void> =>
  mozel.app.evaluate(({ webContents }) => {
    const popup = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().endsWith('/popup.html'));
    popup?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    popup?.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  });

/** The popup stands whole inside the window, its right edge lined up with the bar's last button (5 pt in from the bar's end), its top 6 pt under the bar's line, drawn above the page. */
const placed = (seen: NonNullable<Awaited<ReturnType<typeof popupSeen>>>, bar: { right: number; bottom: number }) => {
  const { bounds, content } = seen;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(content.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(content.height);
  expect(Math.abs(bounds.x + bounds.width - bar.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(bounds.y - (bar.bottom + 6))).toBeLessThanOrEqual(1);
  expect(seen.last).toBe(true);
};

test('the Extensions menu lists the extensions: a popup opens from there, one is turned off and on, and Manage Extensions… opens Settings › Extensions', async () => {
  const { chrome } = mozel;
  await expect.poll(() => words([...EXTENSIONS_MENU])).toEqual(['Mozel Hello', 'Click Probe', 'Mozel Grow', '—', 'Manage Extensions…', 'Chrome Web Store']);
  // The first fixture has a popup and no options page; the second a button without a popup.
  expect(await words([...EXTENSIONS_MENU, 'Mozel Hello'])).toEqual(['Open Popup', '—', 'Enabled']);
  expect(await words([...EXTENSIONS_MENU, 'Click Probe'])).toEqual(['Run', '—', 'Enabled']);
  expect((await menuAt([...EXTENSIONS_MENU, 'Mozel Hello', 'Enabled']))?.item.checked).toBe(true);
  await expect.poll(async () => (await menuAt([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']))?.item.enabled).toBe(true);

  await focusWindow();
  await press([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']);
  await expect.poll(async () => (await popupSeen()) !== null).toBe(true);

  await press([...EXTENSIONS_MENU, 'Mozel Hello', 'Enabled']);
  await expect.poll(async () => ((await bridge('ext:list')) as Array<{ enabled: boolean }>)[0]?.enabled).toBe(false);
  // (A pressed checkbox shows its new state at once; the item beside it shows the bar built again.)
  await expect.poll(async () => (await menuAt([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']))?.item.enabled).toBe(false);
  expect((await menuAt([...EXTENSIONS_MENU, 'Mozel Hello', 'Enabled']))?.item.checked).toBe(false);
  await press([...EXTENSIONS_MENU, 'Mozel Hello', 'Enabled']);
  await expect.poll(async () => ((await bridge('ext:list')) as Array<{ enabled: boolean }>)[0]?.enabled).toBe(true);
  await expect.poll(async () => (await menuAt([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']))?.item.enabled).toBe(true);

  await press([...EXTENSIONS_MENU, 'Manage Extensions…']);
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Extensions');
  await expect(chrome.locator('.ext-row .name')).toHaveText(['Mozel Hello', 'Click Probe', 'Mozel Grow']);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.panel.settings')).toBeHidden();
});

test('History › Recently Closed lists a closed tab and reopens it; Recently Visited lists the pages seen', async () => {
  const { chrome } = mozel;
  for (const name of ['a', 'b']) {
    await bridge('item:open-url', { input: `${server.url}/${name}`, background: false });
  }
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Beta page');
  await menuCommand(mozel, 'Close Tab');
  await expect(chrome.locator('.list .item .label', { hasText: 'Beta page' })).toHaveCount(0);
  await expect.poll(() => words(['History', 'Recently Closed'])).toEqual(['Beta page']);
  // What was visited, newest first, under its heading.
  await expect.poll(async () => {
    const history = await words(['History']);
    const at = history.indexOf('Recently Visited');
    return at === -1 ? [] : history.slice(at + 1, at + 3);
  }).toEqual(['Beta page', 'Alpha page']);
  expect((await menuAt(['History', 'Recently Visited']))?.item.enabled).toBe(false);

  await press(['History', 'Recently Closed', 'Beta page']);
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Beta page');
  await expect.poll(() => words(['History', 'Recently Closed'])).toEqual(['Nothing Closed Yet']);
});

test('Mozel › Check for Updates… opens Settings at Updates and runs the updater’s check', async () => {
  const { chrome } = mozel;
  expect(await bridge('update:status')).toEqual({ phase: 'off' });
  await press(['Mozel', 'Check for Updates…']);
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('About');
  await expect(chrome.locator('.settings .section-head h3', { hasText: /^Updates$/ })).toBeInViewport();
  await expect.poll(async () => ((await bridge('update:status')) as { phase: string; checkedAt?: number | null }).checkedAt ?? null).not.toBeNull();
  expect(((await bridge('update:status')) as { phase: string }).phase).toBe('idle');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.panel.settings')).toBeHidden();
});

test('the bar is built again while the user types: nothing takes the keyboard, and the field gets every key', async () => {
  const { app, chrome } = mozel;
  // A page seen, so that History lists it.
  await bridge('item:open-url', { input: `${server.url}/c`, background: true });
  await expect.poll(() => words(['History'])).toContain('Gamma page');
  // A field of the chrome (the sidebar's filter; there is no address field).
  await chrome.locator('.search-row .search-btn').click();
  const address = chrome.locator('.filter-input');
  await expect(address).toBeFocused();
  await address.pressSequentially('gam', { delay: 10 });
  // From here every way main could hand the keyboard on is counted (whether the window is the key window
  // is the system's to say, and other apps on this machine take it at any time: it proves nothing here).
  await app.evaluate(({ BrowserWindow, webContents }) => {
    const g = globalThis as unknown as { __focusCalls: string[] };
    g.__focusCalls = [];
    const contents = Object.getPrototypeOf(webContents.getAllWebContents()[0]) as { focus: (this: Electron.WebContents) => void };
    const focusContents = contents.focus;
    contents.focus = function (this: Electron.WebContents) {
      g.__focusCalls.push(`contents ${this.getURL()}`);
      focusContents.call(this);
    };
    const windows = BrowserWindow.prototype as unknown as { focus: (this: Electron.BrowserWindow) => void };
    const focusWindow = windows.focus;
    windows.focus = function (this: Electron.BrowserWindow) {
      g.__focusCalls.push('window');
      focusWindow.call(this);
    };
  });
  // The history is cleared behind the field: Recently Visited goes, so the bar is built again.
  await bridge('history:clear');
  await expect.poll(() => words(['History'])).not.toContain('Recently Visited');
  expect(await app.evaluate(() => (globalThis as unknown as { __focusCalls: string[] }).__focusCalls)).toEqual([]);
  await expect(address).toBeFocused();
  await address.pressSequentially('ma', { delay: 10 });
  await expect(address).toHaveValue(/gamma$/);
  await address.press('Escape');
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
});

test('a menu that is open is not replaced under the pointer: what changed is shown once it closes', async () => {
  const { app } = mozel;
  // What Electron tells the bar's own Menu when the user opens one of its menus, and when it closes.
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.emit('menu-will-show'));
  const { itemId } = (await bridge('item:open-url', { input: `${server.url}/a`, background: true })) as { itemId: string };
  await expect.poll(async () => (await bridge('state:get')) as { items: Record<string, { title: string }> }).toHaveProperty(['items', itemId, 'title'], 'Alpha page');
  await bridge('item:close', { itemId });
  // Asked once, past the bar's own delay (400 ms) and its retry (1 s), while the menu is still open.
  await mozel.chrome.waitForTimeout(2000);
  expect(await words(['History', 'Recently Closed'])).not.toContain('Alpha page');
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.emit('menu-will-close'));
  await expect.poll(() => words(['History', 'Recently Closed'])).toContain('Alpha page');
});

test('nothing of the extensions stands in the sidebar: no buttons at its foot', async () => {
  const { chrome } = mozel;
  // Both are loaded (the renderer has been told: Settings lists them) and have buttons.
  await expect.poll(async () => ((await bridge('ext:list')) as Array<{ id: string | null; hasAction: boolean }>).map((ext) => ext.id !== null && ext.hasAction)).toEqual([true, true, true]);
  await expect.poll(async () => (await menuAt([...EXTENSIONS_MENU, 'Click Probe', 'Run']))?.item.enabled).toBe(true);
  await expect(chrome.locator('.sidebar .dock button[title="Settings"]')).toBeVisible();
  await expect(chrome.locator('.ext-dock')).toHaveCount(0);
  await expect(chrome.locator('.sidebar .iconbtn.ext')).toHaveCount(0);
  const titles = await chrome.locator('.sidebar .dock button').evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).title));
  expect(titles).not.toContain('Mozel Hello');
  expect(titles).not.toContain('Click Probe');
  expect(titles).not.toContain('Mozel Grow');
});

test('a popup from the menu stands inside the window under the right end of the page bar (in a split, of the pane at the top right), is handed the keyboard, and closes on Escape', async () => {
  const { app, chrome } = mozel;
  const { itemId: alpha } = (await bridge('item:open-url', { input: `${server.url}/a`, background: false })) as { itemId: string };
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Alpha page');
  await expect(chrome.locator('.stage-bar .pane-header')).toBeVisible();
  // Which contents was last told to take the keyboard (by its id: a view's first focus may come before it has an address).
  await app.evaluate(({ app: electronApp, webContents }) => {
    const g = globalThis as unknown as { __lastFocus: number };
    g.__lastFocus = -1;
    const watch = (contents: Electron.WebContents) => contents.on('focus', () => (g.__lastFocus = contents.id));
    for (const contents of webContents.getAllWebContents()) watch(contents);
    electronApp.on('web-contents-created', (_event, contents) => watch(contents));
  });
  const lastFocusIsPopup = () =>
    app.evaluate(({ webContents }) => {
      const popup = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().endsWith('/popup.html'));
      return popup !== undefined && (globalThis as unknown as { __lastFocus: number }).__lastFocus === popup.id;
    });
  /** Opens the popup from the menu and waits until its bounds stop changing (a size its page asks for comes a moment later); then reads where it stands against the bar. */
  const open = async () => {
    await focusWindow();
    await press([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']);
    let before = '';
    await expect
      .poll(async () => {
        const now = JSON.stringify((await popupSeen())?.bounds ?? null);
        const still = now !== 'null' && now === before;
        before = now;
        return still;
      }, { intervals: [250] })
      .toBe(true);
    return { seen: (await popupSeen())!, bar: await topRightBar() };
  };
  const first = await open();
  placed(first.seen, first.bar);
  // At the stage's top right: the bar's end is the stage's, a few points from its edge. The stage ends where the projects'
  // sidebar begins, at the window's edge when that one is folded away.
  const stageRight = await mozel.chrome.evaluate(() => document.querySelector('.stage')!.getBoundingClientRect().right);
  const projectsLeft = await mozel.chrome.evaluate(() => { const r = document.querySelector('.sidebar-right')!.getBoundingClientRect(); return r.width > 0 ? r.left : innerWidth; });
  expect(Math.abs(stageRight - projectsLeft)).toBeLessThan(10);
  expect(stageRight - (first.seen.bounds.x + first.seen.bounds.width)).toBeLessThan(24);
  // Mozel hands it the keyboard (whether the system lets the window be the key window now or not; the next test reads the keyboard itself).
  await expect.poll(lastFocusIsPopup).toBe(true);
  await escapePopup();
  await expect.poll(popupSeen).toBeNull();

  // In a split it stands under the same bar's end: there is one bar, in the top row.
  const { itemId: beta } = (await bridge('item:open-url', { input: `${server.url}/b`, background: true })) as { itemId: string };
  await bridge('layout:set', { kind: 'columns', itemIds: [alpha, beta] });
  await expect(chrome.locator('.stage .pane-header:visible')).toHaveCount(1);
  await expect(chrome.locator('.stage-bar .split-map .map-cell')).toHaveCount(2);
  const split = await open();
  placed(split.seen, split.bar);
  expect(split.bar.right - (await chrome.locator('.stage').evaluate((stage) => stage.getBoundingClientRect().right))).toBeLessThanOrEqual(1);
  await escapePopup();
  await expect.poll(popupSeen).toBeNull();
  await bridge('layout:set', { kind: 'single' });
});

test('a popup from the menu takes the keyboard, and closes when the page takes it back', async () => {
  const { app, chrome } = mozel;
  test.skip(!(await focusWindow()), 'Another app is in front and macOS keeps Mozel’s window from being the key window: there is no keyboard to read');
  await bridge('item:open-url', { input: `${server.url}/c`, background: false });
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Gamma page');
  await press([...EXTENSIONS_MENU, 'Mozel Hello', 'Open Popup']);
  await expect.poll(async () => (await popupSeen())?.focused ?? false).toBe(true);
  // The page takes the keyboard (what a click on it does: its view becomes the window's first responder; a press sent
  // with sendInputEvent does not move it): the popup goes.
  await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((contents) => contents.getURL() === url)!.focus(), `${server.url}/c`);
  await expect.poll(popupSeen).toBeNull();
});

test('a popup takes its page’s size and follows it as the page grows by itself: no box of another size before it, inside the window, under the bar’s end', async () => {
  const { app, chrome } = mozel;
  await bridge('item:open-url', { input: `${server.url}/a`, background: false });
  await expect(chrome.locator('.list .item.active .label')).toHaveText('Alpha page');
  await expect(chrome.locator('.stage-bar .pane-header')).toBeVisible();
  // Every 16 ms from the press on, in main: the bounds of each view made after it, whether it shows, and whether its page is being captured.
  await app.evaluate(({ BrowserWindow, webContents }) => {
    const g = globalThis as unknown as { __frames: Array<{ id: number; url: string; width: number; height: number; visible: boolean; captured: boolean }>; __framer?: ReturnType<typeof setInterval> };
    const before = new Set(webContents.getAllWebContents().map((contents) => contents.id));
    g.__frames = [];
    clearInterval(g.__framer);
    g.__framer = setInterval(() => {
      for (const win of BrowserWindow.getAllWindows()) {
        for (const view of win.contentView.children) {
          const contents = (view as Electron.WebContentsView).webContents as Electron.WebContents | undefined;
          if (!contents || contents.isDestroyed() || before.has(contents.id)) continue;
          const { width, height } = view.getBounds();
          g.__frames.push({ id: contents.id, url: contents.getURL(), width, height, visible: view.getVisible(), captured: contents.isBeingCaptured() });
        }
      }
    }, 16);
  });
  const near = (size: { width: number; height: number }, width: number, height: number) => Math.abs(size.width - width) <= 1 && Math.abs(size.height - height) <= 1;
  const sized = (width: number, height: number) => async () => {
    const seen = await popupSeen();
    return seen !== null && near(seen.bounds, width, height);
  };
  await focusWindow();
  await press([...EXTENSIONS_MENU, 'Mozel Grow', 'Open Popup']);
  // Its page's size first, 272 by 90 ...
  await expect.poll(sized(272, 90), { intervals: [50] }).toBe(true);
  placed((await popupSeen())!, await topRightBar());
  // ... then the size the page grows to by itself, 400 by 300: still whole inside the window, under the bar's end.
  await expect.poll(sized(400, 300), { intervals: [50] }).toBe(true);
  placed((await popupSeen())!, await topRightBar());
  const frames = await app.evaluate(() => {
    const g = globalThis as unknown as { __frames: Array<{ id: number; url: string; width: number; height: number; visible: boolean; captured: boolean }>; __framer?: ReturnType<typeof setInterval> };
    clearInterval(g.__framer);
    return g.__frames;
  });
  // The popup's own view from the moment it was made: nothing shown before its page's size was known, then only those two sizes, in that order.
  const popupId = frames.find((frame) => frame.url.endsWith('/popup.html'))?.id;
  const shown = frames.filter((frame) => frame.id === popupId && frame.visible && frame.width > 0 && frame.height > 0);
  expect(shown.length).toBeGreaterThan(0);
  expect(near(shown[0]!, 272, 90), `first shown at ${shown[0]!.width} by ${shown[0]!.height}`).toBe(true);
  expect(shown.filter((frame) => !near(frame, 272, 90) && !near(frame, 400, 300)).map((frame) => `${frame.width}x${frame.height}`)).toEqual([]);
  expect(near(shown.at(-1)!, 400, 300)).toBe(true);
  // Under Playwright the page is being captured (its focus emulation), so Chromium's own size never comes and the page is
  // asked for it; started without a DevTools client the popup hears Chromium.
  test.info().annotations.push({ type: 'size from', description: shown.some((frame) => frame.captured) ? 'the page (it is being captured)' : 'Chromium' });
  await escapePopup();
  await expect.poll(popupSeen).toBeNull();
});

test('what an extension writes on its button stands after its name in its item, and many changes build the bar again a few times', async () => {
  const label = () => extensionLabel(mozel, 'Click Probe');
  await expect.poll(label).toBe('Click Probe');
  await bridge('item:open-url', { input: `${server.url}/b`, background: false });
  await expect.poll(() => words(['History'])).toContain('Beta page');
  await extensionCommand(mozel, 'Click Probe', 'Run');
  await expect.poll(label).toBe('Click Probe — 1');
  // Its submenu keeps what the button does.
  expect(await words([...EXTENSIONS_MENU, 'Click Probe — 1'])).toEqual(['Run', '—', 'Enabled']);
  // Ten more presses in a row: the label follows, and the bar is built again at most a few times (changes within
  // MENU_REFRESH_MS make one build).
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __builds: number; __setMenu: typeof Menu.setApplicationMenu };
    g.__builds = 0;
    const set = Menu.setApplicationMenu.bind(Menu);
    g.__setMenu = set;
    Menu.setApplicationMenu = (menu) => {
      g.__builds += 1;
      set(menu);
    };
  });
  for (let i = 0; i < 10; i++) await extensionCommand(mozel, 'Click Probe', 'Run');
  await expect.poll(label).toBe('Click Probe — 11');
  // (Past the bar's own delay, so that a build still on its way is counted.)
  await mozel.chrome.waitForTimeout(600);
  const builds = await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __builds: number; __setMenu: typeof Menu.setApplicationMenu };
    Menu.setApplicationMenu = g.__setMenu;
    return g.__builds;
  });
  expect(builds).toBeGreaterThanOrEqual(1);
  expect(builds).toBeLessThanOrEqual(3);
});
