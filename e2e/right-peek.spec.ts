// The right sidebar brought out by the pointer at the window's right edge: the page's view must slide aside with the
// content, as it does for the left one. With the pointer at the right edge the stage may report a box at a negative x:
// the channel must take it, or the web view stays where it was and the right sidebar comes out under the page (web
// views are drawn over the chrome page) and folds again as soon as the pointer moves onto it. Playwright sees the
// chrome page alone, so the view's place is read from the main process.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  site = await startServer({ '/page': '<title>Page</title><body style="background:#c33">page</body>' });
  mozel = await launchMozel();
});
test.afterAll(async () => {
  await mozel?.close();
  await site?.close();
});

/** The web page's view as main has placed it: its left and right edges in the window. */
const pageView = () =>
  mozel.app.evaluate(({ BrowserWindow }, url) => {
    type V = { getBounds: () => { x: number; width: number }; children?: V[]; webContents?: { getURL: () => string } };
    const found: Array<{ left: number; right: number }> = [];
    const walk = (view: V, dx: number) => {
      const b = view.getBounds();
      if (view.webContents?.getURL?.().startsWith(url)) found.push({ left: b.x + dx, right: b.x + dx + b.width });
      for (const child of view.children ?? []) walk(child, dx + b.x);
    };
    for (const w of BrowserWindow.getAllWindows()) for (const child of (w.contentView as unknown as V).children ?? []) walk(child, 0);
    return found[0] ?? null;
  }, site.url);
const rightBox = () => mozel.chrome.evaluate(() => {
  const r = document.querySelector('.sidebar-right')!.getBoundingClientRect();
  return { left: r.left, right: r.right };
});

test('with both sidebars folded, the pointer at the right edge brings the projects out and nothing of the page lies under them', async () => {
  await mozel.chrome.evaluate((u) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url: u }), `${site.url}/page`);
  await expect.poll(pageView).not.toBeNull();
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bsidebar-hidden\b/);
  await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bprojects-hidden\b/);
  const width = await mozel.chrome.evaluate(() => window.innerWidth);
  // Folded: the page reaches nearly to the right edge.
  await expect.poll(async () => (await pageView())!.right).toBeGreaterThan(width - 20);
  await mozel.chrome.mouse.move(width / 2, 300);
  await mozel.chrome.mouse.move(width - 2, 300, { steps: 5 });
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bprojects-peeking\b/);
  // Out (once it has arrived: it slides in for a moment), a floating sheet 8 pt in from the window's edge: nothing of the
  // page lies under it.
  await expect.poll(async () => Math.round((await rightBox()).right), { timeout: 3000 }).toBe(width - 8);
  await expect.poll(async () => (await pageView())!.right - (await rightBox()).left, { timeout: 3000 }).toBeLessThanOrEqual(1);
  // The same with the left one folded and the right one pinned again by the menu: the page ends at its edge.
  await mozel.chrome.mouse.move(width / 2, 300);
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/\bprojects-peeking\b/);
  await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/\bprojects-hidden\b/);
  await expect.poll(async () => (await pageView())!.right - (await rightBox()).left).toBeLessThanOrEqual(1);
});

/** How the window treats a part under the pointer: 'drag' moves the window (and counts as leaving the page). */
const region = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    const style = getComputedStyle(el) as CSSStyleDeclaration & { webkitAppRegion?: string };
    return style.webkitAppRegion ?? style.getPropertyValue('-webkit-app-region');
  }, selector);

test('a peeked sidebar is no drag region, so the way to its own button does not fold it again; pinned, its title row moves the window', async () => {
  // The peeked sidebar must stay out while the pointer travels to its own open button.
  const width = await mozel.chrome.evaluate(() => window.innerWidth);
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/\bprojects-hidden\b/);
  expect(await region('.sidebar-right .titlebar')).toBe('drag');
  await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bprojects-hidden\b/);
  await mozel.chrome.mouse.move(width / 2, 300);
  await mozel.chrome.mouse.move(width - 2, 300, { steps: 5 });
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bprojects-peeking\b/);
  expect(await region('.sidebar-right')).toBe('no-drag');
  expect(await region('.sidebar-right .titlebar')).toBe('no-drag');
  // The sidebar's own button pins it.
  const button = mozel.chrome.locator('.sidebar-right .titlebar .iconbtn');
  await expect.poll(async () => Math.round((await rightBox()).right), { timeout: 3000 }).toBe(width - 8);
  await button.click();
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/\bprojects-(hidden|peeking)\b/);
  expect(await region('.sidebar-right .titlebar')).toBe('drag');
  // The left one alike (it is folded since the first test).
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bsidebar-hidden\b/);
  await mozel.chrome.mouse.move(width / 2, 300);
  await mozel.chrome.mouse.move(1, 300, { steps: 5 });
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bpeeking\b/);
  expect(await region('.sidebar:not(.sidebar-right) .titlebar')).toBe('no-drag');
});

test('⌘K folds and unfolds the projects; Clear Terminal has no key', async () => {
  const keys = await mozel.app.evaluate(({ Menu }) => {
    const out: Record<string, string | null> = {};
    const walk = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        if (item.label === 'Fold or Unfold Projects' || item.label === 'Clear Terminal') out[item.label] = item.accelerator ? String(item.accelerator) : null;
        if (item.submenu) walk(item.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  expect(keys).toEqual({ 'Fold or Unfold Projects': 'CommandOrControl+K', 'Clear Terminal': null });
});

test('with the left sidebar pinned, the right one comes out over the stage: the stage keeps its box, the page its size, and nothing of it lies under the sheet', async () => {
  // The right sidebar comes out over the stage instead of squeezing the stage or sliding the content aside.
  const app = mozel.chrome.locator('.app');
  if (!(await pageView())) {
    await mozel.chrome.evaluate((u) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url: u }), `${site.url}/page`);
    await expect.poll(pageView).not.toBeNull();
  }
  // Nothing out for a peek from the test before: the pointer in the middle, both sidebars where they stand.
  const middle = await mozel.chrome.evaluate(() => window.innerWidth / 2);
  await mozel.chrome.mouse.move(middle, 300);
  await expect(app).not.toHaveClass(/\bpeeking\b/);
  await expect(app).not.toHaveClass(/\bprojects-peeking\b/);
  if (await app.evaluate((el) => el.classList.contains('sidebar-hidden'))) await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app).not.toHaveClass(/\bsidebar-hidden\b/);
  if (!(await app.evaluate((el) => el.classList.contains('projects-hidden')))) await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(app).toHaveClass(/\bprojects-hidden\b/);
  const stage = () => mozel.chrome.evaluate(() => { const r = document.querySelector('.stage')!.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; });
  const leftEdge = () => mozel.chrome.evaluate(() => Math.round(document.querySelector('.sidebar:not(.sidebar-right)')!.getBoundingClientRect().right));
  await expect.poll(async () => (await stage()).left - (await leftEdge())).toBe(0);
  const folded = await stage();
  // A glide set off by the pointer moving to the middle may still be under way: its page is a picture and its view out of
  // the window until it ends. The page's place is read once it stands in the window.
  await expect.poll(async () => (await pageView())!.left, { timeout: 3000 }).toBeGreaterThanOrEqual(0);
  const page = (await pageView())!;
  const width = await mozel.chrome.evaluate(() => window.innerWidth);
  await mozel.chrome.mouse.move(width / 2, 300);
  await mozel.chrome.mouse.move(width - 2, 300, { steps: 5 });
  await expect(app).toHaveClass(/\bprojects-peeking\b/);
  await expect.poll(async () => Math.round((await rightBox()).left), { timeout: 3000 }).toBe(width - 8 - 280);
  // Arrived: the stage never moved; the page waits out of the window at its own width while the sheet is out.
  expect(await stage()).toEqual(folded);
  await expect.poll(async () => (await pageView())!.right, { timeout: 3000 }).toBeLessThanOrEqual(0);
  expect((await pageView())!.right - (await pageView())!.left).toBe(page.right - page.left);
  await mozel.chrome.mouse.move(width / 2, 300);
  await expect(app).not.toHaveClass(/\bprojects-peeking\b/);
  // It comes back where it was.
  await expect.poll(pageView, { timeout: 3000 }).toEqual(page);
});
