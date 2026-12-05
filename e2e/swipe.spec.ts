// Two fingers moved sideways over a page take it back or forward (shared/page-swipe.ts). The wheel events are sent to
// the page from the main process as the system sends them (`sendInputEvent`): a run of them, 16 ms apart. No trackpad
// is driven: the shape of a real swipe's momentum is the one the sidebar's swipe uses.
import { expect, test } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const page = (title: string, more = ''): string => `<!doctype html><title>${title}</title><body style="margin:0"><h1>${title}</h1>${more}<p style="height:1500px">tall</p>`;
/** Where the tab stands: the path of its address. */
const at = (): Promise<string> =>
  mozel.app.evaluate(({ webContents }, origin) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin));
    return contents ? new URL(contents.getURL()).pathname : '';
  }, server.url);
const load = (path: string): Promise<unknown> =>
  mozel.app.evaluate(({ webContents }, [origin, to]) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.loadURL(to), [server.url, `${server.url}${path}`] as const);
/** A run of wheel events over the page. Chromium counts a wheel's way to the left and up as positive: fingers that go right give positive steps. */
const wheel = (dx: number, dy: number, y = 200, count = 8): Promise<unknown> =>
  mozel.app.evaluate(
    async ({ webContents }, [origin, stepX, stepY, py, n]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!;
      for (let i = 0; i < (n); i += 1) {
        contents.sendInputEvent({ type: 'mouseWheel', x: 300, y: py, deltaX: stepX, deltaY: stepY, hasPreciseScrollingDeltas: true, canScroll: true });
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
    },
    [server.url, dx, dy, y, count] as const,
  );
const scrolledTo = (): Promise<number> =>
  mozel.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.executeJavaScript('Math.round(scrollX)') as Promise<number>, server.url);
/** A new run begins after a pause; and the page has had the time to answer. */
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 500));

test.beforeAll(async () => {
  server = await startServer({
    '/one': page('One'),
    '/two': page('Two'),
    '/three': page('Three'),
    '/wide': page('Wide', '<div style="width:3000px;height:60px;background:linear-gradient(90deg,#fc0,#06c)"></div>'),
    '/map': page('Map', '<script>addEventListener("wheel", (event) => event.preventDefault(), { passive: false })</script>'),
  });
  mozel = await launchMozel();
  await bridge('item:open-url', { input: `${server.url}/one`, background: false });
  await expect.poll(at).toBe('/one');
  await load('/two');
  await load('/three');
  await expect.poll(at).toBe('/three');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('two fingers to the right go back one page, to the left forward one, however long the run of wheel events is', async () => {
  await pause();
  // Eight events of 40: three would do. The rest of the run arrives at the page the swipe led to, and is not a swipe there.
  await wheel(40, 0);
  await expect.poll(at).toBe('/two');
  await pause();
  expect(await at()).toBe('/two');
  await wheel(40, 0);
  await expect.poll(at).toBe('/one');
  await pause();
  // Nothing before the first page: the swipe does nothing.
  await wheel(40, 0);
  await pause();
  expect(await at()).toBe('/one');
  await wheel(-40, 0);
  await expect.poll(at).toBe('/two');
  await pause();
  // The bar of the page says the same: back and forward are both to be had here.
  const nav = mozel.chrome.locator('.stage-bar .pane-header .pane-nav');
  await expect(nav.locator('button[title="Back"]')).toBeEnabled();
  await expect(nav.locator('button[title="Forward"]')).toBeEnabled();
});

test('a swipe that is the page\'s own business stays in the page: a scroll up or down, something that scrolls sideways, a page that takes the wheel', async () => {
  await pause();
  // Up and down, with a little drift sideways.
  await wheel(6, -60);
  await pause();
  expect(await at()).toBe('/two');
  // Too short to be meant.
  await wheel(40, 0, 200, 2);
  await pause();
  expect(await at()).toBe('/two');
  // A page that is wider than its window scrolls; at its left edge the same swipe goes back.
  await load('/wide');
  await expect.poll(at).toBe('/wide');
  await pause();
  await wheel(-40, 0, 110);
  await pause();
  expect([await at(), await scrolledTo()]).toEqual(['/wide', 320]);
  await wheel(40, 0, 110);
  await pause();
  expect([await at(), await scrolledTo()]).toEqual(['/wide', 0]);
  await wheel(40, 0, 110);
  await expect.poll(at).toBe('/two');
  await pause();
  // Wheel events that a page makes up are not a swipe: the next real one does not take the tab anywhere.
  await mozel.app.evaluate(
    ({ webContents }, origin) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.executeJavaScript('for (let i = 0; i < 8; i += 1) dispatchEvent(new WheelEvent("wheel", { deltaX: -60, bubbles: true }))'),
    server.url,
  );
  await wheel(0, -3, 200, 1);
  await pause();
  expect(await at()).toBe('/two');
  // A page that refuses the wheel its default (a map, a drawing) keeps every swipe.
  await load('/map');
  await expect.poll(at).toBe('/map');
  await pause();
  await wheel(40, 0);
  await pause();
  expect(await at()).toBe('/map');
});
