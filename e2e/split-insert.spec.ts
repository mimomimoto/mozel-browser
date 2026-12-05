// A pane put into a split (New Split, ⌘D, then an address from the palette) never lets a page stand over its
// neighbours. If panes were handed out by position, the page after the new pane would get a fresh pane that glides in
// from the stage's left edge, its view over the page before it for the whole glide. Each item keeps its pane
// (`matchPanes` in src/renderer/components/stage.ts), and a fresh pane stands at its place at once.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const overlay = () => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;

/** Every 2 ms, the test pages' visible views as main has placed them, by the path of their address. */
const watch = () =>
  mozel.app.evaluate(({ BrowserWindow }, origin) => {
    const g = globalThis as unknown as { __seen: Array<Array<{ path: string; x: number; width: number }>>; __timer: NodeJS.Timeout };
    g.__seen = [];
    g.__timer = setInterval(() => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
      g.__seen.push(
        win.contentView.children
          .filter((v) => 'webContents' in v && v.getVisible())
          .map((v) => ({ url: (v as unknown as { webContents: Electron.WebContents }).webContents.getURL(), box: v.getBounds() }))
          .filter((v) => v.url.startsWith(origin))
          .map((v) => ({ path: new URL(v.url).pathname, x: v.box.x, width: v.box.width })),
      );
    }, 2);
  }, server.url);
const seen = () =>
  mozel.app.evaluate(() => {
    const g = globalThis as unknown as { __seen: Array<Array<{ path: string; x: number; width: number }>>; __timer: NodeJS.Timeout };
    clearInterval(g.__timer);
    return g.__seen;
  });

test.beforeAll(async () => {
  server = await startServer({ '/one': '<title>One</title>one', '/two': '<title>Two</title>two', '/three': '<title>Three</title>three' });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('New Split and an address from the palette: no page stands over another at any moment, and the page after the new pane stays put', async () => {
  const one = ((await bridge('item:create', { kind: 'web', url: `${server.url}/one` })) as { itemId: string }).itemId;
  const two = ((await bridge('item:create', { kind: 'web', url: `${server.url}/two` })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [one, two] });
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(2);
  // The first pane in front: the new one comes between it and the second.
  await bridge('item:activate', { itemId: one });
  await expect(mozel.chrome.locator('.pane.active')).toHaveAttribute('data-pane', '0');
  await mozel.chrome.waitForTimeout(400);
  const before = (await seenOnce()).find((v) => v.path === '/two')!;

  await watch();
  await menuCommand(mozel, 'New Split');
  const field = overlay().locator('.palette input');
  await expect(field).toBeFocused();
  await field.fill(`${server.url}/three`);
  await expect(overlay().locator('.result').first()).toContainText('/three');
  await field.press('Enter');
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(3);
  await expect.poll(async () => (await seenOnce()).map((v) => v.path).sort()).toEqual(['/one', '/three', '/two']);
  await mozel.chrome.waitForTimeout(600);
  const frames = await seen();
  expect(frames.length).toBeGreaterThan(50);

  const overlaps: string[] = [];
  for (const frame of frames) {
    for (const a of frame)
      for (const b of frame) if (a !== b && a.x < b.x && a.x + a.width > b.x) overlaps.push(`${a.path} ${a.x}+${a.width} over ${b.path} ${b.x}`);
  }
  expect(overlaps.slice(0, 5)).toEqual([]);
  // The second page keeps its place for the whole change.
  const placesOfTwo = [...new Set(frames.flatMap((frame) => frame.filter((v) => v.path === '/two').map((v) => v.x)))];
  expect(placesOfTwo).toEqual([before.x]);
  // The panes stand in the document in the order they are shown.
  expect(await mozel.chrome.locator('.pane').evaluateAll((panes) => panes.map((pane) => (pane as HTMLElement).dataset['pane']))).toEqual(['0', '1', '2']);
});

/** The visible test views now. */
async function seenOnce(): Promise<Array<{ path: string; x: number; width: number }>> {
  return mozel.app.evaluate(({ BrowserWindow }, origin) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    return win.contentView.children
      .filter((v) => 'webContents' in v && v.getVisible())
      .map((v) => ({ url: (v as unknown as { webContents: Electron.WebContents }).webContents.getURL(), box: v.getBounds() }))
      .filter((v) => v.url.startsWith(origin))
      .map((v) => ({ path: new URL(v.url).pathname, x: v.box.x, width: v.box.width }));
  }, server.url);
}

test('the palette over a split opens its address in the pane in front, whichever page had the keyboard before it opened', async () => {
  // A split of two pages; the keyboard in the first page, the second pane brought to the front without it. The palette is
  // a window of its own: as it goes, macOS gives the keyboard back to the page that had it, and that page's focus must not
  // bring its pane to the front (the address would open in the wrong pane, or replace the first pane instead of filling
  // New Split's empty one).
  const a = ((await bridge('item:create', { kind: 'web', url: `${server.url}/one?a` })) as { itemId: string }).itemId;
  const b = ((await bridge('item:create', { kind: 'web', url: `${server.url}/two?b` })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(2);
  await expect.poll(async () => (await seenOnce()).map((v) => v.path).sort()).toEqual(['/one', '/two']);
  const toFront = () =>
    mozel.app.evaluate(({ app, BrowserWindow }) => {
      app.focus({ steal: true });
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.focus();
    });
  const keyboardInFirst = async () => {
    await toFront();
    await mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith('/one?a'))!.focus());
    await bridge('item:activate', { itemId: b });
    await expect.poll(async () => (await front()).active).toBe(b);
  };
  const front = async () => {
    const s = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; layout?: { itemIds: string[] } }>; items: Record<string, { url?: string }> };
    const space = s.spaces.find((one) => one.id === s.activeSpaceId)!;
    const path = (url: string | undefined) => (url ? new URL(url).pathname + new URL(url).search : '');
    return { active: space.activeItemId, urls: (space.layout?.itemIds ?? []).map((id) => path(s.items[id]?.url)) };
  };
  const field = overlay().locator('.palette input');
  // Open Location (this tab): the address goes to the pane in front.
  await keyboardInFirst();
  await bridge('palette:show', { mode: 'current' });
  await expect(field).toBeFocused();
  await field.fill(`${server.url}/three?b`);
  await expect(overlay().locator('.result').first()).toContainText('/three');
  await field.press('Enter');
  await expect.poll(front).toEqual({ active: b, urls: ['/one?a', '/three?b'] });
  // New Split from the second pane: the new pane, right of it, takes the address.
  await keyboardInFirst();
  await menuCommand(mozel, 'New Split');
  await expect(field).toBeFocused();
  await field.fill(`${server.url}/two?new`);
  await expect(overlay().locator('.result').first()).toContainText('/two');
  await field.press('Enter');
  await expect.poll(async () => (await front()).urls).toEqual(['/one?a', '/three?b', '/two?new']);
  // Escape: nothing is chosen, and the pane that was in front stays in front.
  await keyboardInFirst();
  await bridge('palette:show', { mode: 'current' });
  await expect(field).toBeFocused();
  await field.press('Escape');
  await expect.poll(async () => (await front()).active).toBe(b);
});
