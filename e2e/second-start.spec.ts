// The default browser's path: a link clicked in another app reaches the Mozel that runs, in a
// little window in front of everything. Two real starts on one test profile, the lock applied to it
// (MOZEL_TEST_SINGLE_INSTANCE): the second one is given links, on its command line or as macOS gives them (open-url,
// before and after `ready`: e2e/fixtures/open-url-at-launch.cjs), hands every one to the first, and ends.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

const tree = path.resolve(import.meta.dirname, '..');
const electronBinary = createRequire(import.meta.url)('electron') as string;
const pages = ['one', 'two', 'three', 'cold'].map((name) => [`/${name}`, `<!doctype html><title>Handed ${name}</title><p>${name}</p>`] as const);
let site: { url: string; close: () => Promise<void> };
let mozel: App | null = null;

test.beforeAll(async () => {
  site = await startServer(Object.fromEntries(pages));
});
test.afterEach(async () => {
  await mozel?.close();
  mozel = null;
});
test.afterAll(async () => {
  await site.close();
});

/** A second start of Mozel on `userData`, as the system launches one; resolves with its exit code (null: still running after 20 s, then stopped). */
async function secondStart(userData: string, options: { args?: string[]; env?: Record<string, string> } = {}): Promise<number | null> {
  const logDir = path.join(userData, 'agent-log-second');
  await mkdir(logDir, { recursive: true });
  const child = spawn(electronBinary, [tree, '--use-mock-keychain', ...(options.args ?? [])], {
    cwd: tree,
    stdio: 'ignore',
    env: { ...process.env, MOZEL_USER_DATA: userData, MOZEL_TEST_SINGLE_INSTANCE: '1', MOZEL_DEV: '1', ELECTRON_ENABLE_LOGGING: '0', MOZEL_AGENT_LOG_DIR: logDir, MOZEL_GH: 'none', MOZEL_OP: 'none', MOZEL_GLAB: 'none', MOZEL_TEA: 'none', MOZEL_AZ: 'none', MOZEL_VAULTS: 'none', MOZEL_QUIT_ASK: 'none', MOZEL_AGENT_LOGS: 'none', ...options.env },
  });
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 20_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/** The little windows of the first start: the page each one holds. */
const littlePages = (app: App): Promise<string[]> =>
  app.app.evaluate(({ BrowserWindow, WebContentsView }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed() && win.webContents.getURL().includes('/little.html'))
      .flatMap((win) => win.contentView.children.filter((child): child is Electron.WebContentsView => child instanceof WebContentsView).map((child) => child.webContents.getURL())),
  );

/**
 * The system's word on which of the app's windows stands in front: Mozel's windows on screen, front to back, named
 * by their page (index.html: a chrome window, little.html: a little window). Read from the window server
 * (CGWindowList), which knows the order whatever app is active.
 */
async function frontToBack(app: App): Promise<string[]> {
  const ids = await app.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed() && win.isVisible())
      .map((win) => ({ id: Number(win.getMediaSourceId().split(':')[1]), page: /\/(\w+)\.html/.exec(win.webContents.getURL())?.[1] ?? '?' })),
  );
  const js = 'ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))).map((w) => w.kCGWindowNumber))';
  const order = JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', js]).toString()) as number[];
  return order.flatMap((number) => ids.filter((win) => win.id === number).map((win) => win.page));
}

/** The first start, holding the lock on its own profile. */
async function firstStart(): Promise<App> {
  const app = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_TEST_SINGLE_INSTANCE: '1' } });
  expect(await app.app.evaluate(({ app: electronApp }) => electronApp.hasSingleInstanceLock())).toBe(true);
  return app;
}

test.skip(process.platform !== 'darwin', 'the window server is asked for the order of windows (Mac first)');

test('a second start given a link on its command line hands it over and ends; the little window stands in front', async () => {
  mozel = await firstStart();
  expect(await secondStart(mozel.userData, { args: [`${site.url}/one`] })).toBe(0);
  await expect.poll(() => littlePages(mozel!)).toEqual([`${site.url}/one`]);
  await expect.poll(async () => (await frontToBack(mozel!))[0]).toBe('little');
  expect(mozel.errors()).toEqual([]);
});

test('links macOS gives a second start (open-url) before and after ready all reach the first start; the second ends', async () => {
  mozel = await firstStart();
  const code = await secondStart(mozel.userData, {
    env: { NODE_OPTIONS: `--require=${path.join(tree, 'e2e/fixtures/open-url-at-launch.cjs')}`, MOZEL_TEST_OPEN_URL_BEFORE: `${site.url}/two`, MOZEL_TEST_OPEN_URL_AFTER: `${site.url}/three` },
  });
  expect(code).toBe(0);
  await expect.poll(async () => (await littlePages(mozel!)).sort()).toEqual([`${site.url}/three`, `${site.url}/two`]);
  await expect.poll(async () => (await frontToBack(mozel!))[0]).toBe('little');
  // The pages are tabs of the first start's own list (popped out into their little windows).
  await expect(mozel.chrome.locator('.list .item', { hasText: /^Handed (two|three)$/ })).toHaveCount(2);
  expect(mozel.errors()).toEqual([]);
});

test('a hand-over the lock answered without sending (Chromium forwarded a waiting Apple Event instead) still arrives, once', async () => {
  mozel = await firstStart();
  const code = await secondStart(mozel.userData, {
    env: { NODE_OPTIONS: `--require=${path.join(tree, 'e2e/fixtures/open-url-at-launch.cjs')}`, MOZEL_TEST_OPEN_URL_BEFORE: `${site.url}/one`, MOZEL_TEST_LOCK_EATS_FIRST: '1' },
  });
  expect(code).toBe(0);
  await expect.poll(() => littlePages(mozel!)).toEqual([`${site.url}/one`]);
  expect(mozel.errors()).toEqual([]);
});

test('a cold start with a link opens its little window in front of the window the start brings back', async () => {
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', `${site.url}/cold`] });
  await expect.poll(() => littlePages(mozel!)).toEqual([`${site.url}/cold`]);
  // Both windows have shown, the little one last (the first window shows when its page is ready).
  await expect.poll(async () => (await frontToBack(mozel!)).join(' ')).toBe('little index');
  expect(mozel.errors()).toEqual([]);
});
