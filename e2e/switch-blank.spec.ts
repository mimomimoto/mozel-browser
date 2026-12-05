// No blank frame between two pages. If main took the page before out of the window at once while the next page waited
// for the chrome to report its pane, the stage's solid ground would show for a frame or two. The page before now stays
// until the next is placed, at most 200 ms (`STAY_MS` in src/main/tabs.ts).
import { expect, test } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
const ids: string[] = [];

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

/** Every millisecond, the test pages main shows, by their path; a change is kept with its time. */
const watch = () =>
  mozel.app.evaluate(({ BrowserWindow }, origin) => {
    const g = globalThis as unknown as { __shown: string[]; __timer: NodeJS.Timeout };
    g.__shown = [];
    let last = '';
    g.__timer = setInterval(() => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
      const now = win.contentView.children
        .filter((v) => 'webContents' in v && v.getVisible())
        .map((v) => (v as unknown as { webContents: Electron.WebContents }).webContents.getURL())
        .filter((url) => url.startsWith(origin))
        .map((url) => new URL(url).pathname)
        .sort()
        .join(' ');
      if (now !== last) g.__shown.push(now === '' ? '(nothing)' : now);
      last = now;
    }, 1);
  }, server.url);
const shown = () =>
  mozel.app.evaluate(() => {
    const g = globalThis as unknown as { __shown: string[]; __timer: NodeJS.Timeout };
    clearInterval(g.__timer);
    return g.__shown;
  });

test.beforeAll(async () => {
  server = await startServer({ '/a': '<title>A</title>a', '/b': '<title>B</title>b', '/c': '<title>C</title>c' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  for (const name of ['a', 'b', 'c']) ids.push(((await bridge('item:create', { kind: 'web', url: `${server.url}/${name}` })) as { itemId: string }).itemId);
  // Every page has drawn once (a page on its way stays out of the window by design).
  await expect.poll(() => mozel.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().filter((c) => c.getURL().startsWith(origin) && !c.isLoading()).length, server.url)).toBe(3);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a switch of tabs, into a split and out of it never leaves the stage without a page, not for a millisecond', async () => {
  const steps: Array<[string, () => Promise<unknown>, string]> = [
    ['to a', () => bridge('item:activate', { itemId: ids[0] }), '/a'],
    ['to b', () => bridge('item:activate', { itemId: ids[1] }), '/b'],
    ['to a again', () => bridge('item:activate', { itemId: ids[0] }), '/a'],
    ['into a split', () => bridge('layout:set', { kind: 'columns', itemIds: [ids[0], ids[1]] }), '/a /b'],
    ['out to c', () => bridge('item:activate', { itemId: ids[2] }), '/c'],
    ['back into the split', () => bridge('item:activate', { itemId: ids[0] }), '/a /b'],
  ];
  for (const [label, act, end] of steps) {
    await mozel.chrome.waitForTimeout(300);
    await watch();
    await act();
    await expect.poll(async () => mozel.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown.at(-1))).toBe(end);
    await mozel.chrome.waitForTimeout(250);
    const seen = await shown();
    expect(seen.filter((one) => one === '(nothing)'), `${label}: ${seen.join(' → ')}`).toEqual([]);
    expect(seen.at(-1), label).toBe(end);
  }
});
