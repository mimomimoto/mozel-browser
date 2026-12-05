// The stage's glide when a sidebar is pinned, put away or peeks must be smooth. Resizing a page's view at every frame
// from main lags the chrome page and a heavy page cannot keep up; a terminal fitted only after the motion rewraps every
// line in one frame; a page that covers the stage (Settings) must follow the stage's box, not jump to its end.
//
// What is checked, frame by frame in the chrome page and in main's places: a page is a picture in its pane for the glide
// (its view out of the window, given its new place once, and its picture gone after); a terminal has the width it arrives
// at from the first moving frame and its session is resized once, while the pane is still on its way; Settings' far edge
// stays at the stage's.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
let page = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const app = () => mozel.chrome.locator('.app');
const button = () => mozel.chrome.locator('.sidebar:not(.sidebar-right) .titlebar .iconbtn');
const stageBox = () => mozel.chrome.evaluate(() => {
  const r = document.querySelector('.stage')!.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
});
/** The test page's view as main placed it (null when none is visible). */
const view = () =>
  mozel.app.evaluate(({ BrowserWindow }, origin) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const found = win.contentView.children.find((v) => 'webContents' in v && (v as unknown as { webContents: Electron.WebContents }).webContents.getURL().startsWith(origin) && v.getVisible());
    return found ? found.getBounds() : null;
  }, site.url);
/** Every place main gives the test page's view from now on. */
const watchPlaces = () =>
  mozel.app.evaluate(({ WebContentsView }, origin) => {
    const g = globalThis as unknown as { __places?: Electron.Rectangle[]; __placing?: boolean };
    g.__places = [];
    if (g.__placing) return;
    g.__placing = true;
    let proto = WebContentsView.prototype as unknown as Record<string, unknown>;
    while (!Object.prototype.hasOwnProperty.call(proto, 'setBounds')) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
    const original = proto['setBounds'] as (this: Electron.View, bounds: Electron.Rectangle) => void;
    proto['setBounds'] = function (this: Electron.View, bounds: Electron.Rectangle) {
      const contents = (this as Electron.WebContentsView).webContents;
      if (contents && !contents.isDestroyed() && contents.getURL().startsWith(origin)) g.__places?.push({ ...bounds });
      return original.call(this, bounds);
    };
  }, site.url);
const placesSince = () => mozel.app.evaluate(() => (globalThis as unknown as { __places: Electron.Rectangle[] }).__places);
/** Waits until a change of shape has ended (the stage and the view stay where they are, and no picture is left). */
const settled = async () => {
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify([await stageBox(), await view(), await mozel.chrome.locator('.glide-pic').count()]);
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [150] })
    .toBe(true);
};
/** What the chrome page draws at each frame for `ms`: a selector's box (left, right, width), or null. */
const frames = (selectors: string[], ms = 900) =>
  mozel.chrome.evaluate(
    async ([all, span]) => {
      const out: Array<Array<[number, number, number] | null>> = [];
      const end = performance.now() + span;
      while (performance.now() < end) {
        out.push(
          all.map((selector) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return [Math.round(r.left * 10) / 10, Math.round(r.right * 10) / 10, Math.round(r.width * 10) / 10];
          }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return out;
    },
    [selectors, ms] as const,
  );

test.beforeAll(async () => {
  site = await startServer({ '/': '<title>Glide page</title><body style="margin:0;background:#fff"><p style="margin:12px">A page.</p></body>' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  page = ((await bridge('item:open-url', { input: `${site.url}/`, background: false })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Glide page' })).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  await settled();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await site.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a page is a picture in its pane for the glide: drawn with the pane at every frame, its view given its new place once', async () => {
  const { chrome } = mozel;
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  const pinned = (await view())!;
  await watchPlaces();
  const seen = frames(['.panes > .pane', '.pane .glide-pic']);
  await button().click();
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await chrome.mouse.move(700, 400);
  const drawn = await seen;
  await settled();
  const hidden = (await view())!;
  const places = await placesSince();
  // Out of the window while it is a picture (not hidden: a hidden page comes back blank for two frames), then its new place,
  // once: no place on the way.
  expect(places.some((b) => b.x + b.width <= 0), JSON.stringify(places)).toBe(true);
  expect(places.filter((b) => b.x + b.width > 0), JSON.stringify(places)).toEqual([hidden]);
  expect(hidden).toEqual({ x: pinned.x - 272, y: pinned.y, width: pinned.width + 272, height: pinned.height });
  // The picture travelled with its pane, frame by frame: at least six places, each nearer the end, and in every frame at
  // the pane's own edge (inside its ring), never a frame behind.
  const withPicture = drawn.filter((frame) => frame[1] !== null) as Array<[[number, number, number], [number, number, number]]>;
  const xs = [...new Set(withPicture.map(([, pic]) => pic[0]))];
  expect(xs.length, JSON.stringify(xs)).toBeGreaterThanOrEqual(6);
  for (let i = 1; i < xs.length; i += 1) expect(xs[i]!).toBeLessThan(xs[i - 1]!);
  for (const [pane, pic] of withPicture) expect(Math.abs(pic[0] - (pane[0] + 1)), JSON.stringify([pane, pic])).toBeLessThan(0.6);
  // Its own size (never stretched) while the pane grew.
  expect(new Set(withPicture.map(([, pic]) => pic[2]))).toEqual(new Set([pinned.width]));
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(0);
  // And back by the menu (a key): it glides as from the button, a picture on the way (Reduce Motion has it at once).
  await watchPlaces();
  const back = frames(['.pane .glide-pic'], 500);
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  expect((await back).some(([pic]) => pic !== null)).toBe(true);
  await settled();
  // As on the way out: out of the window while it is a picture, then its place, once.
  const again = await placesSince();
  expect(again.some((b) => b.x + b.width <= 0), JSON.stringify(again)).toBe(true);
  expect(again.filter((b) => b.x + b.width > 0), JSON.stringify(again)).toEqual([pinned]);
  expect(await view()).toEqual(pinned);
});

test('a terminal has the width it arrives at from the first moving frame, and its session is resized once, on the way', async () => {
  const { chrome } = mozel;
  const term = ((await bridge('item:create', { kind: 'terminal' })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [page, term] });
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  const list = () => bridge('term:list') as Promise<Array<{ cols: number; rows: number; status: string }>>;
  await expect.poll(async () => (await list())[0]!.status, { timeout: 10_000 }).toBe('idle');
  await chrome.mouse.move(700, 400);
  await settled();
  const before = (await list())[0]!;
  // The session's size and the terminal's box, at every frame of the glide.
  const watch = chrome.evaluate(async () => {
    const invoke = (window as unknown as { mozel: { invoke: (c: string) => Promise<Array<{ cols: number; rows: number }>> } }).mozel.invoke;
    const out: Array<{ t: number; size: string; term: number; pane: number }> = [];
    const t0 = performance.now();
    while (performance.now() < t0 + 900) {
      const one = (await invoke('term:list'))[0]!;
      const pane = document.querySelector('.pane[data-kind="terminal"]')!.getBoundingClientRect();
      const box = document.querySelector('.pane[data-kind="terminal"] .term')!.getBoundingClientRect();
      out.push({ t: performance.now() - t0, size: `${one.cols}x${one.rows}`, term: Math.round(box.width), pane: Math.round(pane.width) });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return out;
  });
  await button().click();
  const seen = await watch;
  await settled();
  const moving = seen.filter((one, i) => i > 0 && one.pane !== seen[i - 1]!.pane);
  expect(moving.length, JSON.stringify(seen)).toBeGreaterThanOrEqual(4);
  const final = seen.at(-1)!;
  // The box: the final width in every frame in which the pane moves (never the old one, never one on the way).
  expect(new Set(moving.map((one) => one.term)), JSON.stringify(seen)).toEqual(new Set([final.term]));
  // The session: two sizes, the one before and the one after, and the new one while the pane is still moving.
  const sizes = seen.map((one) => one.size).filter((size, i, all) => i === 0 || size !== all[i - 1]);
  expect(sizes, JSON.stringify(sizes)).toEqual([`${before.cols}x${before.rows}`, final.size]);
  const resizedAt = seen.find((one) => one.size === final.size)!.t;
  expect(resizedAt, JSON.stringify(seen)).toBeLessThan(moving.at(-1)!.t);
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await settled();
  await bridge('layout:set', { kind: 'single', itemIds: [page] });
  await bridge('item:activate', { itemId: page });
  await settled();
});

test('Settings travel with the stage: their far edge stays at the stage’s, the near one travels with the stage', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await menuCommand(mozel, 'Settings…');
  await expect(chrome.locator('.panel-layer')).toBeVisible();
  await chrome.mouse.move(700, 400);
  await settled();
  const right = (await stageBox()).x + (await stageBox()).width;
  // Pinned by a peek and its button: the stage's left edge glides from the window's edge to the sidebar's (the peek itself
  // lies over the stage and moves nothing).
  await chrome.mouse.move(2, 400);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(120, 400);
  await chrome.waitForTimeout(300);
  const seen = frames(['.panel-layer', '.stage'], 700);
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar .iconbtn').first().click();
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  const drawn = await seen;
  const moving = drawn.filter(([layer], i) => i > 0 && layer != null && layer[0] !== drawn[i - 1]![0]?.[0]);
  expect(moving.length, JSON.stringify(drawn)).toBeGreaterThanOrEqual(4);
  for (const [layer, stage] of moving) {
    expect(Math.abs(layer![1] - right), JSON.stringify([layer, stage])).toBeLessThan(1);
    expect(Math.abs(layer![0] - stage![0]), JSON.stringify([layer, stage])).toBeLessThan(1);
  }
  await chrome.mouse.move(700, 400);
  await expect(app()).not.toHaveClass(/peeking/);
  await settled();
  await menuCommand(mozel, 'Settings…');
  await settled();
});
