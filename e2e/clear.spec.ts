// While the desktop shows through Mozel's window, a page shown in it keeps its own frosted glass
// (shared/clear-window.ts). A page with a frosted bar makes Chromium compose the window into one
// picture, and in a window made opaque first that picture is never cleared: the sidebar's glass is
// drawn over itself at every frame. Rather than telling every page to draw no backdrop filter, the
// window is made transparent from the start and pages are left as they are. Asked here: what such a
// page's bar computes to, in the page, in a frame of another site, after a navigation, in a window of
// its own and in an extension's popup. (That the glass holds still beside such a page is photographed
// in e2e/alpha-video.spec.ts.) Since the one glass (docs/decisions/0008-one-glass.md) the window is
// clear from the start wherever macOS can blur behind it, which is where these tests run.
import { mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { extensionCommand, launchMozel, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';
let other = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const READ = `document.getElementById('bar') ? getComputedStyle(document.getElementById('bar')).backdropFilter : 'no bar yet'`;
/** What the bar of the page at an address computes to, asked from the main process. */
const inPage = (address: string, code = READ) =>
  mozel.app.evaluate(({ webContents }, [url, script]) => webContents.getAllWebContents().find((c) => c.getURL() === url)?.executeJavaScript(script, true) ?? null, [address, code] as const);
/** The same for the bar of the page inside the first frame of the page at an address. */
const inFrame = (address: string) =>
  mozel.app.evaluate(
    ({ webContents }, [url, code]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === url);
      const frame = contents?.mainFrame.frames[0];
      return frame ? frame.executeJavaScript(code, true) : null;
    },
    [address, READ] as const,
  );
const clear = () => mozel.chrome.evaluate(() => document.documentElement.classList.contains('blur'));

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (url.pathname === '/opener') return void res.end(`<!doctype html><title>Opener</title><body style="margin:0"><a id="go" href="/frosted?n=4" target="_blank" style="display:block;width:240px;height:90px">a new tab</a>`);
    if (url.pathname === '/framed') return void res.end(`<!doctype html><title>Framed</title><body style="margin:0"><iframe src="${other}/frosted?in=frame" style="border:0;width:100%;height:300px"></iframe>`);
    // A bar of frosted glass at the top of the page, as many sites have; its own rule says "important".
    res.end(`<!doctype html><title>Frosted ${url.search}</title><style>#bar { position: fixed; inset: 0 0 auto 0; height: 56px; background: rgba(255, 255, 255, 0.6); backdrop-filter: blur(12px) !important; }</style><div id="bar"></div><p style="margin: 90px 30px">text</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  base = `http://127.0.0.1:${port}`;
  // The same server under another name: another site, a process of its own for its frame.
  other = `http://localhost:${port}`;
  mozel = await launchMozel();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the window is clear from the start, and a page in it keeps its frosted glass: the page that is open, the next one, a frame of another site, a tab a page opens', async () => {
  const { chrome } = mozel;
  // No setting makes it so: the glass is the app's only one.
  expect(await clear()).toBe(true);
  await bridge('item:create', { kind: 'web', url: `${base}/frosted` });
  await expect(chrome.locator('.list .item', { hasText: 'Frosted' })).toBeVisible();
  await expect.poll(() => inPage(`${base}/frosted`)).toBe('blur(12px)');
  // A page that comes after, in the same tab and in a new one.
  await mozel.app.evaluate(({ webContents }, [from, to]) => void webContents.getAllWebContents().find((c) => c.getURL() === from)!.loadURL(to), [`${base}/frosted`, `${base}/frosted?n=2`] as const);
  await expect(chrome.locator('.list .item', { hasText: 'Frosted ?n=2' })).toBeVisible();
  await expect.poll(() => inPage(`${base}/frosted?n=2`)).toBe('blur(12px)');
  await bridge('item:create', { kind: 'web', url: `${base}/frosted?n=3` });
  await expect(chrome.locator('.list .item', { hasText: 'Frosted ?n=3' })).toBeVisible();
  await expect.poll(() => inPage(`${base}/frosted?n=3`)).toBe('blur(12px)');
  // A frame of another site inside a page: its bar too.
  await bridge('item:create', { kind: 'web', url: `${base}/framed` });
  await expect(chrome.locator('.list .item', { hasText: 'Framed' })).toBeVisible();
  await expect.poll(() => inFrame(`${base}/framed`)).toBe('blur(12px)');
  // A tab that a page opens (a link for a new tab: the engine has made its page before Mozel is given it).
  await bridge('item:create', { kind: 'web', url: `${base}/opener` });
  await expect(chrome.locator('.list .item', { hasText: 'Opener' })).toBeVisible();
  // (Pressed as a person would: Mozel lets a page open a tab only right after such a press.)
  await mozel.app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
    contents.sendInputEvent({ type: 'mouseDown', x: 40, y: 30, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x: 40, y: 30, button: 'left', clickCount: 1 });
  }, `${base}/opener`);
  await expect(chrome.locator('.list .item', { hasText: 'Frosted ?n=4' })).toBeVisible();
  await expect.poll(() => inPage(`${base}/frosted?n=4`)).toBe('blur(12px)');
});

test('a page keeps its glass in a window of its own and when it comes back to the clear window', async () => {
  const snap = (await bridge('state:get')) as { items: Record<string, { url?: string }> };
  const itemId = Object.entries(snap.items).find(([, entry]) => entry.url === `${base}/frosted?n=3`)![0];
  expect(await clear()).toBe(true);
  await expect.poll(() => inPage(`${base}/frosted?n=3`)).toBe('blur(12px)');
  // Out: that window has a ground of its own.
  await bridge('item:popout', { itemId });
  await expect.poll(() => inPage(`${base}/frosted?n=3`)).toBe('blur(12px)');
  // A page it goes to while it is there keeps its glass too.
  await mozel.app.evaluate(({ webContents }, [from, to]) => void webContents.getAllWebContents().find((c) => c.getURL() === from)!.loadURL(to), [`${base}/frosted?n=3`, `${base}/frosted?n=5`] as const);
  await expect.poll(() => inPage(`${base}/frosted?n=5`)).toBe('blur(12px)');
  // Back in the main window, which is still clear.
  await bridge('item:popin', { itemId });
  await expect.poll(() => inPage(`${base}/frosted?n=5`)).toBe('blur(12px)');
});

test("an extension's popup is a view of the same window: in a clear window its page keeps its frosted glass too", async () => {
  const fixture = path.resolve(import.meta.dirname, 'fixtures/hello-ext');
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-clear-'));
  await writeFile(path.join(userData, 'extensions.json'), JSON.stringify({ entries: [{ path: fixture, enabled: true }] }));
  const second = await launchMozel(userData);
  try {
    // What the heading of the popup that is open computes to (the fixture's is frosted).
    const frost = async (): Promise<string> => {
      const popups = second.app.windows().filter((page) => page.url().startsWith('chrome-extension://') && page.url().endsWith('/popup.html'));
      if (popups.length !== 1) return `${popups.length} popups`;
      return popups[0]!.evaluate(() => getComputedStyle(document.querySelector('h1')!).backdropFilter).catch(() => 'gone');
    };
    // Loaded: its item in the menu bar's Extensions menu can open its popup.
    const openPopup = (): Promise<boolean> =>
      second.app.evaluate(({ Menu }) => {
        const ext = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Extensions')?.submenu?.items.find((item) => item.label === 'Mozel Hello');
        return ext?.submenu?.items.find((item) => item.label === 'Open Popup')?.enabled ?? false;
      });
    await expect.poll(openPopup).toBe(true);
    expect(await second.chrome.evaluate(() => document.documentElement.classList.contains('blur'))).toBe(true);
    // Opened in the clear window: the fixture's frosted heading keeps its filter.
    await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.focus());
    await extensionCommand(second, 'Mozel Hello', 'Open Popup');
    await expect.poll(frost).toBe('blur(6px)');
  } finally {
    await second.close();
  }
});

