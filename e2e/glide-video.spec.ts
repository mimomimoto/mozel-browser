// A sidebar folded or unfolded over a page that plays a video must not stutter. Replaced by a picture for the glide,
// the video would stand still for the whole glide and then jump. A page that plays a video stays itself: its view stays
// in the window, following its pane, and no picture stands in for it.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const PAGE = `<title>Playing</title><body style="margin:0;background:#123"><video id="v" muted autoplay playsinline style="display:block;width:100%;height:80vh"></video>
<canvas id="c" width="640" height="360" style="display:none"></canvas>
<script>
const c = document.getElementById('c'), x = c.getContext('2d');
let n = 0;
(function draw() { n += 1; x.fillStyle = 'hsl(' + (n * 3 % 360) + ' 70% 50%)'; x.fillRect(0, 0, 640, 360); x.fillStyle = '#fff'; x.fillRect((n * 7) % 640, 160, 40, 40); window.__frames = n; requestAnimationFrame(draw); })();
document.getElementById('v').srcObject = c.captureStream(30);
</script></body>`;

test.beforeAll(async () => {
  server = await startServer({ '/': PAGE });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', '--autoplay-policy=no-user-gesture-required'] });
});

test.afterAll(async () => {
  await mozel?.close();
  await server?.close();
});

test('a page that plays a video glides as itself: its view stays in the window, no picture stands in for it, and it ends in its pane', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const url = `${server.url}/`;
  await chrome.evaluate((address) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url: address }), url);
  // Main has seen the video play (`video` on its item).
  await expect
    .poll(
      async () => {
        const snap = (await chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('state:get'))) as { items: Record<string, { kind: string; url?: string; video?: boolean }> };
        return Object.values(snap.items).some((item) => item.kind === 'web' && item.url === url && item.video === true);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  // Where the page's view stands, sampled in main every few milliseconds by a timer left running there (one evaluation
  // at a time reaches main: a sampling loop inside one would hold the menu's command back until it ended).
  const startSampling = () =>
    mozel.app.evaluate(({ BaseWindow }, address) => {
      const g = globalThis as unknown as { __places?: Array<{ x: number; width: number; t: number }>; __timer?: ReturnType<typeof setInterval> };
      const views = BaseWindow.getAllWindows().flatMap((win) => win.contentView.children) as Array<{ webContents?: Electron.WebContents; getBounds: () => Electron.Rectangle }>;
      const view = views.find((one) => one.webContents && !one.webContents.isDestroyed() && one.webContents.getURL() === address);
      const t0 = Date.now();
      g.__places = [];
      if (g.__timer) clearInterval(g.__timer);
      g.__timer = setInterval(() => {
        if (view) g.__places!.push({ ...view.getBounds(), t: Date.now() - t0 });
      }, 5);
    }, url);
  const stopSampling = () =>
    mozel.app.evaluate(() => {
      const g = globalThis as unknown as { __places?: Array<{ x: number; width: number; t: number }>; __timer?: ReturnType<typeof setInterval> };
      if (g.__timer) clearInterval(g.__timer);
      return g.__places ?? [];
    });
  // The menu's commands act on the window in use: this test touched nothing in it yet.
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.focus());
  await chrome.waitForTimeout(300);
  for (const command of ['Fold or Unfold Sidebar', 'Fold or Unfold Sidebar', 'Fold or Unfold Projects', 'Fold or Unfold Projects']) {
    await startSampling();
    await chrome.waitForTimeout(30);
    await menuCommand(mozel, command);
    // Mid-glide, the chrome page shows no picture of it.
    await chrome.waitForTimeout(120);
    expect(await chrome.locator('.pane .glide-pic').count(), command).toBe(0);
    await chrome.waitForTimeout(600);
    const places = await stopSampling();
    expect(places.length, command).toBeGreaterThan(20);
    // It never stepped out of the window (a pictured page is parked far to the left).
    expect(Math.min(...places.map((one) => one.x)), command).toBeGreaterThanOrEqual(0);
    // It travelled: more than two places on the way (followed frame by frame, not swapped at the end).
    expect(new Set(places.map((one) => `${one.x}:${one.width}`)).size, command).toBeGreaterThan(3);
    await chrome.waitForTimeout(500);
  }
  // At rest it stands exactly in its pane.
  const pane = await chrome.evaluate(() => {
    const r = document.querySelector('.pane.active')?.getBoundingClientRect();
    return r ? { x: r.x, width: r.width } : null;
  });
  const rest = await mozel.app.evaluate(({ BaseWindow }, address) => {
    const views = BaseWindow.getAllWindows().flatMap((win) => win.contentView.children) as Array<{ webContents?: Electron.WebContents; getBounds: () => Electron.Rectangle }>;
    return views.find((one) => one.webContents?.getURL() === address)?.getBounds() ?? null;
  }, url);
  expect(pane).not.toBeNull();
  expect(rest).not.toBeNull();
  expect(Math.abs(rest!.width - pane!.width)).toBeLessThanOrEqual(2);
});
