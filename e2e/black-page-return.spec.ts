// A page left for something else while a peeking sidebar's sheet lay over it, and gone back to: it must stand in its
// pane again. Under a sheet the page is a picture and its view waits out of the window until the sheet goes; when another
// item took its pane meanwhile, the chrome page let the picture go and never asked for the page back, so main kept the
// view out of the window for good and the pane stayed dark, a reload included.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
/** The test page's tab, made by the first test. */
let pageId = '';

test.beforeAll(async () => {
  site = await startServer({ '/page': '<title>Page</title><body style="background:#c33">page</body>' });
  mozel = await launchMozel();
});
test.afterAll(async () => {
  await mozel?.close();
  await site?.close();
});

type Invoke = { mozel: { invoke: (c: string, p?: unknown) => Promise<{ itemId: string }> } };

/** The web page's view as main has placed it: its box in the window and whether it is shown. */
const pageView = () =>
  mozel.app.evaluate(({ BrowserWindow }, url) => {
    type V = { getBounds: () => { x: number; y: number; width: number; height: number }; getVisible?: () => boolean; children?: V[]; webContents?: { getURL: () => string } };
    const found: Array<{ x: number; y: number; width: number; height: number; visible: boolean }> = [];
    const walk = (view: V, dx: number) => {
      const b = view.getBounds();
      if (view.webContents?.getURL?.().startsWith(url)) found.push({ x: b.x + dx, y: b.y, width: b.width, height: b.height, visible: view.getVisible?.() ?? true });
      for (const child of view.children ?? []) walk(child, dx + b.x);
    };
    for (const w of BrowserWindow.getAllWindows()) for (const child of (w.contentView as unknown as V).children ?? []) walk(child, 0);
    return found[0] ?? null;
  }, site.url);

/** The page's pane in the chrome page, in window points. */
const paneBox = () =>
  mozel.chrome.evaluate(() => {
    const r = document.querySelector('.stage .pane[data-kind="web"]')?.getBoundingClientRect();
    return r ? { left: r.left, right: r.right } : null;
  });

test('a page whose pane another item took while a sheet lay over it stands in its pane again when it comes back', async () => {
  const app = mozel.chrome.locator('.app');
  ({ itemId: pageId } = await mozel.chrome.evaluate((u) => (window as unknown as Invoke).mozel.invoke('item:create', { kind: 'web', url: u }), `${site.url}/page`));
  await expect.poll(async () => (await pageView())?.visible ?? false).toBe(true);
  if (!(await app.evaluate((el) => el.classList.contains('projects-hidden')))) await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(app).toHaveClass(/\bprojects-hidden\b/);
  const width = await mozel.chrome.evaluate(() => window.innerWidth);
  await mozel.chrome.mouse.move(width / 2, 300);
  await expect.poll(async () => (await pageView())!.x, { timeout: 3000 }).toBeGreaterThanOrEqual(0);
  // The fold's glide has ended in the chrome page too: its picture is gone.
  await expect(mozel.chrome.locator('.stage .glide-pic')).toHaveCount(0);
  // The sheet comes out over the page: the page becomes a picture and its view steps out of the window.
  await mozel.chrome.mouse.move(width - 2, 300, { steps: 5 });
  await expect(app).toHaveClass(/\bprojects-peeking\b/);
  await expect.poll(async () => (await pageView())!.x, { timeout: 3000 }).toBeLessThan(-1000);
  // Something else takes the stage while the sheet is out (a conversation chosen from it does the same).
  await mozel.chrome.evaluate(() => (window as unknown as Invoke).mozel.invoke('item:create', { kind: 'terminal' }));
  await expect(mozel.chrome.locator('.stage .pane[data-kind="terminal"]')).toHaveCount(1);
  // The sheet goes, and the page is chosen again.
  await mozel.chrome.mouse.move(width / 2, 300, { steps: 5 });
  await expect(app).not.toHaveClass(/\bprojects-peeking\b/);
  await mozel.chrome.evaluate((id) => (window as unknown as Invoke).mozel.invoke('item:activate', { itemId: id }), pageId);
  await expect(mozel.chrome.locator('.stage .pane[data-kind="web"]')).toHaveCount(1);
  // The view stands in the window, over its pane, and is shown.
  await expect.poll(async () => {
    const view = await pageView();
    const pane = await paneBox();
    return view !== null && pane !== null && view.visible && view.x >= pane.left && view.x + view.width <= pane.right + 1;
  }, { timeout: 5000 }).toBe(true);
});

/** The middle pixel of the page as its view draws it now ('red' for the test's page; colour management moves it a step), or null when it gives no frame. */
const pageColour = () =>
  mozel.app.evaluate(async ({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((one) => one.getURL().startsWith(url));
    if (!contents || contents.isCrashed()) return null;
    // A frame asked for while the page is being drawn anew may be refused: asked again by the poll.
    const image = await contents.capturePage().catch(() => null);
    if (!image || image.isEmpty()) return null;
    const { width, height } = image.getSize();
    const px = image.crop({ x: Math.floor(width / 2), y: Math.floor(height / 2), width: 1, height: 1 }).toBitmap();
    const [b = 0, g = 0, r = 0] = px;
    return r > 180 && g < 90 && b < 90 ? 'red' : `${r},${g},${b}`;
  }, site.url);

/** Kills a process of this test instance: the page's renderer, or the GPU process. */
const kill = (which: 'page' | 'gpu') =>
  mozel.app.evaluate(({ app, webContents }, { which, url }) => {
    const pid = which === 'page' ? webContents.getAllWebContents().find((one) => one.getURL().startsWith(url))?.getOSProcessId() : app.getAppMetrics().find((one) => one.type === 'GPU')?.pid;
    if (!pid) return false;
    process.kill(pid, 'SIGKILL');
    return true;
  }, { which, url: site.url });

/** The test page's tab, made here when the first test did not (run alone). */
const ensurePage = async () => {
  if (pageId) return;
  ({ itemId: pageId } = await mozel.chrome.evaluate((u) => (window as unknown as Invoke).mozel.invoke('item:create', { kind: 'web', url: u }), `${site.url}/page`));
};

/** Something else takes the stage, `meanwhile` happens, and the page is chosen again. */
const awayAndBack = async (meanwhile: () => Promise<void>) => {
  await mozel.chrome.evaluate(() => (window as unknown as Invoke).mozel.invoke('item:create', { kind: 'terminal' }));
  await expect(mozel.chrome.locator('.stage .pane[data-kind="terminal"]')).toHaveCount(1);
  await meanwhile();
  await mozel.chrome.evaluate((id) => (window as unknown as Invoke).mozel.invoke('item:activate', { itemId: id }), pageId);
  await expect(mozel.chrome.locator('.stage .pane[data-kind="web"]')).toHaveCount(1);
};

test('a page whose renderer died while it was out of sight says so when it comes back, and Reload brings it back drawn', async () => {
  await ensurePage();
  await expect.poll(pageColour).toBe('red');
  await awayAndBack(async () => expect(await kill('page')).toBe(true));
  const card = mozel.chrome.locator('.stage .pane[data-kind="web"] .card', { hasText: /^This page crashed/ });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Reload' }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await pageView())?.visible ?? false).toBe(true);
  await expect.poll(pageColour).toBe('red');
});

test('a page shown again after the GPU process died draws itself, and so does a reload', async () => {
  await ensurePage();
  await expect.poll(pageColour).toBe('red');
  await awayAndBack(async () => expect(await kill('gpu')).toBe(true));
  await expect.poll(async () => (await pageView())?.visible ?? false).toBe(true);
  await expect.poll(pageColour, { timeout: 10_000 }).toBe('red');
  await mozel.chrome.evaluate((id) => (window as unknown as Invoke).mozel.invoke('nav:reload', { itemId: id }), pageId);
  await expect.poll(pageColour, { timeout: 10_000 }).toBe('red');
});
