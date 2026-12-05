// The sidebar put away whole, and its motion. Folding puts everything away (no rail, no strip above the stage: the
// stage keeps its top and only its left edge moves); the left edge brings the sidebar out over the content as a sheet,
// the stage keeping its box; a press on its button travels, a key does not; a page is a picture in its pane for the
// glide and its view ends exactly in its pane; a terminal is resized once; the window's own buttons go with the sidebar
// (macOS); find and toasts live in the bar of the page's pane meanwhile.
import { expect, test } from '@playwright/test';
import { answer, launchMozel, menuCommand, question, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let page = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const menu = (label: string) => menuCommand(mozel, label);
const app = () => mozel.chrome.locator('.app');
const button = () => mozel.chrome.locator('.sidebar:not(.sidebar-right) .titlebar .iconbtn');
/** The stage's box as drawn (a travel included). */
const stageBox = () => mozel.chrome.evaluate(() => {
  const r = document.querySelector('.stage')!.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
});
/** The native view of the test page: where main put it. */
const view = () =>
  mozel.app.evaluate(({ BrowserWindow }, origin) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const found = win.contentView.children.find((v) => 'webContents' in v && (v as unknown as { webContents: Electron.WebContents }).webContents.getURL().startsWith(origin) && v.getVisible());
    return found ? found.getBounds() : null;
  }, server.url);
/** Every place main gives the test page's view from now on (each setBounds), read back by `placesSince`. */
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
  }, server.url);
const placesSince = () => mozel.app.evaluate(() => (globalThis as unknown as { __places: Electron.Rectangle[] }).__places);
/** Waits until a change of shape has ended (the views stay where they are for a while). */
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

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Hello Mozel</title><h1>Hello</h1><p>Find me here.</p><button id="geo" onclick="navigator.geolocation.getCurrentPosition(()=>{document.title=\'geo-ok\'},()=>{document.title=\'geo-denied\'})">geo</button>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  page = ((await bridge('item:open-url', { input: `${server.url}/`, background: false })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Hello Mozel' })).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  await settled();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('folded, the sidebar is away whole: no rail and no strip above the stage, whose top never moves', async () => {
  const { chrome } = mozel;
  const pinned = await stageBox();
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await expect(chrome.locator('.rail')).toBeHidden();
  // No strip with the address above the page: the page's own bar says it.
  await expect(chrome.locator('.island')).toHaveCount(0);
  await settled();
  const hidden = await stageBox();
  // The window's left edge, with the same gap as at the top; the right and bottom edges and the top where they were.
  expect(hidden.x).toBe(8);
  expect(hidden.y).toBe(pinned.y);
  expect(hidden.x + hidden.width).toBe(pinned.x + pinned.width);
  expect(hidden.height).toBe(pinned.height);
  // The page's view stands in its pane, under its bar.
  const v = (await view())!;
  expect(v.x).toBe(hidden.x + 1);
  expect(v.x + v.width).toBe(hidden.x + hidden.width - 1);
  // The same command brings it back as it was, the rail never.
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await expect(chrome.locator('.rail')).toBeHidden();
  await settled();
  expect(await stageBox()).toEqual(pinned);
});

test('the left edge brings the sidebar out over the stage, which keeps its box; the page waits out of the window at its size and comes back where it was; it goes when the pointer leaves', async () => {
  const { chrome } = mozel;
  await menu('Fold or Unfold Sidebar');
  await settled();
  const hidden = await stageBox();
  const before = (await view())!;
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  // Over the stage: the stage keeps its box (it does not shrink at each peek); the page is a picture in its pane under
  // the sheet, its view out of the window at its own size.
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(1);
  await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
  const peeking = await stageBox();
  const sidebar = (await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!;
  expect(sidebar.x).toBe(8);
  expect(peeking).toEqual(hidden);
  const during = (await view())!;
  expect(during.x + during.width).toBeLessThanOrEqual(0);
  expect([during.y, during.width, during.height]).toEqual([before.y, before.width, before.height]);
  // A real pointer crosses the sidebar on its way out.
  await chrome.mouse.move(120, 300);
  await chrome.mouse.move(700, 300);
  await expect(app()).not.toHaveClass(/peeking/);
  await settled();
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  expect(await stageBox()).toEqual(hidden);
  await expect.poll(view).toEqual(before);
  // A pointer that runs past the sidebar while it is still on its way in: once it has arrived, it goes again.
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(700, 300);
  await expect(app()).not.toHaveClass(/peeking/, { timeout: 3000 });
  await settled();
  // Pinned from a peek by its button: it stays, and the page takes the rest of the width.
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(120, 300);
  await chrome.waitForTimeout(450);
  await button().click();
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  await expect(app()).not.toHaveClass(/peeking/);
  await chrome.mouse.move(700, 300);
  await settled();
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  expect((await stageBox()).x).toBe(sidebar.width);
});

/** The left edges the chrome page draws at each frame for `ms`: the first pane's, and its page's picture's (null when none). */
const paneFrames = (ms = 900) =>
  mozel.chrome.evaluate(async (span) => {
    const out: Array<{ pane: number; picture: number | null }> = [];
    const end = performance.now() + span;
    while (performance.now() < end) {
      const pane = document.querySelector('.panes > .pane')!.getBoundingClientRect().left;
      const picture = document.querySelector('.pane .glide-pic')?.getBoundingClientRect().left ?? null;
      out.push({ pane: Math.round(pane * 10) / 10, picture: picture === null ? null : Math.round(picture * 10) / 10 });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return out;
  }, ms);

test('a key glides as a press does; a press on the button travels, the page as a picture in step, and ends exactly in its pane', async () => {
  const { chrome } = mozel;
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  const pinned = (await view())!;
  // By the menu (a key's other face, ⌘S): it glides too: the page is a picture that travels through its pane frame by
  // frame, and the view is given its new place once.
  await watchPlaces();
  const keyed = paneFrames();
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  const keyFrames = await keyed;
  await settled();
  const hidden = (await view())!;
  const keyXs = [...new Set(keyFrames.filter((f) => f.picture !== null).map((f) => f.picture!))];
  expect(keyXs.length, JSON.stringify(keyXs)).toBeGreaterThanOrEqual(6);
  for (let i = 1; i < keyXs.length; i += 1) expect(keyXs[i]!).toBeLessThan(keyXs[i - 1]!);
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(0);
  await watchPlaces();
  await menu('Fold or Unfold Sidebar');
  await settled();
  expect(await view()).toEqual(pinned);

  // By the button: the page is a picture in its pane, drawn with it at every frame; the view waits out of the window and
  // is given its new place once (it is not moved at every frame).
  await watchPlaces();
  const drawn = paneFrames();
  await button().click();
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await chrome.mouse.move(700, 400);
  const frames = await drawn;
  await settled();
  const places = await placesSince();
  expect(places.some((b) => b.x + b.width <= 0), JSON.stringify(places)).toBe(true);
  expect(places.filter((b) => b.x + b.width > 0), JSON.stringify(places)).toEqual([hidden]);
  const xs = [...new Set(frames.filter((f) => f.picture !== null).map((f) => f.picture!))];
  expect(xs.length, JSON.stringify(xs)).toBeGreaterThanOrEqual(6);
  expect(xs[0]).toBeLessThanOrEqual(pinned.x);
  // Each place is nearer the end than the one before (a press is not a jump), and the picture is at its pane's edge.
  for (let i = 1; i < xs.length; i += 1) expect(xs[i]!).toBeLessThan(xs[i - 1]!);
  for (const f of frames) if (f.picture !== null) expect(Math.abs(f.picture - (f.pane + 1))).toBeLessThan(0.6);
  // At the end the view is the pane's: no gap and no overlap with the stage; no picture is left.
  const stage = await stageBox();
  expect(await view()).toEqual({ x: stage.x + 1, y: pinned.y, width: stage.width - 2, height: pinned.height });
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(0);
  // And back, the same way.
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(120, 300);
  await chrome.waitForTimeout(450);
  await button().click();
  await chrome.mouse.move(700, 400);
  await settled();
  expect(await view()).toEqual(pinned);
});

test('a press in the middle turns it round from where it is', async () => {
  const { chrome } = mozel;
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  const pinned = (await view())!;
  await watchPlaces();
  const drawn = paneFrames(1100);
  await button().click();
  // A third of the way out (the glide sets off once the page's picture is in: a few frames after the press).
  await chrome.waitForFunction((from) => document.querySelector('.panes > .pane')!.getBoundingClientRect().left < from - 90, pinned.x);
  // The button is on its way out under the pointer: the press reaches it where it is.
  await button().dispatchEvent('click');
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  await chrome.mouse.move(700, 400);
  const frames = await drawn;
  await settled();
  const xs = frames.map((f) => f.pane).filter((x, i, all) => i === 0 || x !== all[i - 1]);
  const turn = xs.indexOf(Math.min(...xs));
  // Out part of the way, never as far as the window's edge, and back from there: no jump to either end.
  expect(turn, JSON.stringify(xs)).toBeGreaterThanOrEqual(3);
  expect(xs[turn]!).toBeGreaterThan(9);
  const steps = xs.slice(1).map((x, i) => Math.abs(x - xs[i]!));
  expect(Math.max(...steps), JSON.stringify(xs)).toBeLessThan(160);
  for (let i = 1; i <= turn; i += 1) expect(xs[i]!).toBeLessThan(xs[i - 1]!);
  for (let i = turn + 1; i < xs.length; i += 1) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
  // The page was a picture all the way (taken once), and its view is back where it was.
  expect((await placesSince()).filter((b) => b.x + b.width <= 0).length).toBe(1);
  expect(await view()).toEqual(pinned);
});

test('Reduce Motion: the press changes the shape at once', async () => {
  const { chrome } = mozel;
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => chrome.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await watchPlaces();
  await button().click();
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await chrome.mouse.move(700, 400);
  await settled();
  const hidden = (await view())!;
  expect([...new Set((await placesSince()).map((b) => b.x))].filter((x) => x !== hidden.x).length).toBeLessThanOrEqual(1);
  expect((await placesSince()).every((b) => b.x === hidden.x || b.x === hidden.x + 272)).toBe(true);
  await menu('Fold or Unfold Sidebar');
  await settled();
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

test('a terminal beside the page is resized once: to the size its pane arrives at, as the glide sets off', async () => {
  const { chrome } = mozel;
  const term = ((await bridge('item:create', { kind: 'terminal' })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [page, term] });
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  const list = () => bridge('term:list') as Promise<Array<{ cols: number; rows: number; status: string }>>;
  await expect.poll(async () => (await list())[0]!.status, { timeout: 10_000 }).toBe('idle');
  await chrome.mouse.move(700, 400);
  await settled();
  /** Every size the session has while the panes move (asked once a frame for most of a second). */
  const watch = () =>
    chrome.evaluate(async () => {
      const invoke = (window as unknown as { mozel: { invoke: (c: string) => Promise<Array<{ cols: number; rows: number }>> } }).mozel.invoke;
      const seen: string[] = [];
      const end = performance.now() + 1100;
      while (performance.now() < end) {
        const one = (await invoke('term:list'))[0]!;
        const size = `${one.cols}x${one.rows}`;
        if (seen[seen.length - 1] !== size) seen.push(size);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return seen;
    });
  const pinned = await list();
  let seen = watch();
  await button().click();
  const hiding = await seen;
  // Two sizes: the one before and the one after; the rows stay (only the width changed).
  expect(hiding.length, JSON.stringify(hiding)).toBe(2);
  expect(hiding[0]).toBe(`${pinned[0]!.cols}x${pinned[0]!.rows}`);
  const [cols, rows] = hiding[1]!.split('x').map(Number);
  expect(cols).toBeGreaterThan(pinned[0]!.cols);
  expect(rows).toBe(pinned[0]!.rows);
  // A peek's sheet lies over the stage: the terminal keeps its size (it is not resized at each peek).
  seen = watch();
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(120, 300);
  expect(await seen).toEqual([hiding[1]]);
  // Pinned from the peek: the stage gives it room now, and the terminal is resized once, to the pinned size.
  seen = watch();
  await button().click();
  await chrome.mouse.move(700, 400);
  expect(await seen).toEqual([hiding[1], hiding[0]]);
  await settled();
  await bridge('layout:set', { kind: 'single', itemIds: [page] });
  await bridge('item:activate', { itemId: page });
});

test('the window’s own buttons go with the sidebar and come back when it peeks or is pinned (macOS)', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the caption buttons of Windows and Linux stay');
  const { chrome } = mozel;
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __buttons?: boolean[]; __watchingButtons?: boolean };
    g.__buttons = [];
    if (g.__watchingButtons) return;
    g.__watchingButtons = true;
    let proto = BrowserWindow.prototype as unknown as Record<string, unknown>;
    while (!Object.prototype.hasOwnProperty.call(proto, 'setWindowButtonVisibility')) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
    const original = proto['setWindowButtonVisibility'] as (this: Electron.BrowserWindow, visible: boolean) => void;
    proto['setWindowButtonVisibility'] = function (this: Electron.BrowserWindow, visible: boolean) {
      g.__buttons?.push(visible);
      return original.call(this, visible);
    };
  });
  const shown = () => mozel.app.evaluate(() => (globalThis as unknown as { __buttons: boolean[] }).__buttons.at(-1) ?? null);
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  await menu('Fold or Unfold Sidebar');
  await expect.poll(shown).toBe(false);
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/peeking/);
  await expect.poll(shown).toBe(true);
  await chrome.mouse.move(120, 300);
  await chrome.mouse.move(700, 300);
  await expect(app()).not.toHaveClass(/peeking/);
  await expect.poll(shown).toBe(false);
  await menu('Fold or Unfold Sidebar');
  await expect.poll(shown).toBe(true);
});

test('with the sidebar away, the page’s bar finds, says a toast, and is what a question hangs from; pinned, it still finds', async () => {
  const { chrome } = mozel;
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await settled();
  // Find: at the end of the page's bar, with the keyboard in it; nothing comes out.
  await menu('Find…');
  const find = chrome.locator('.stage-bar .pane-header .pane-find .findbar');
  await expect(find).toBeVisible();
  await expect(find.locator('input')).toBeFocused();
  await chrome.keyboard.type('Find me');
  await expect(find.locator('.count')).toContainText('/');
  await expect(app()).not.toHaveClass(/peeking/);
  // Inside the bar, and clear of the address.
  const [bar, box, address] = await Promise.all([chrome.locator('.stage-bar .pane-header').boundingBox(), find.boundingBox(), chrome.locator('.stage-bar .pane-address').boundingBox()]);
  expect(box!.y).toBeGreaterThanOrEqual(bar!.y);
  expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + bar!.height);
  expect(box!.x + box!.width).toBeLessThanOrEqual(bar!.x + bar!.width);
  expect(address!.x).toBeLessThan(box!.x);
  await chrome.keyboard.press('Escape');
  await expect(find).toBeHidden();
  // A toast: the address says it, a status reads it out, and then the page's line is back.
  await menu('Reply to Waiting AI');
  const says = chrome.locator('.stage-bar .pane-address .says');
  await expect(says).toHaveText('No AI session to reply to');
  await expect(chrome.locator('.stage-bar .pane-address')).toHaveClass(/speaking/);
  await expect(chrome.locator('.app > [role="status"]')).toHaveText('No AI session to reply to');
  await expect(says).toBeHidden({ timeout: 8000 });
  await expect(chrome.locator('.stage-bar .pane-address .pane-title')).toHaveText('Hello Mozel');
  // A page asks for the location: the question hangs from the address in the page's bar; the sidebar stays away.
  const web = mozel.app.windows().find((p) => p.url() === `${server.url}/`)!;
  await web.click('#geo');
  const prompt = question(mozel);
  await expect(prompt).toContainText('know your location');
  await expect(chrome.locator('.stage-bar .pane-address')).toHaveClass(/asked/);
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  const [anchor, card] = await Promise.all([chrome.locator('.stage-bar .pane-address').boundingBox(), prompt.boundingBox()]);
  const ask = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.at(-1)!.getBounds());
  expect(ask.y + card!.y).toBeGreaterThanOrEqual(anchor!.y + anchor!.height);
  await answer(mozel, 'Block');
  await expect(prompt).toHaveCount(0);
  await expect.poll(() => web.title()).toBe('geo-denied');
  // Pinned, the find bar stays at the end of the page's bar (the sidebar has no address field for it to stand under).
  await menu('Fold or Unfold Sidebar');
  await menu('Find…');
  await expect(chrome.locator('.stage-bar .pane-header .pane-find .findbar')).toBeVisible();
  await expect(chrome.locator('.sidebar .findbar')).toHaveCount(0);
  await chrome.keyboard.press('Escape');
});

test('the shape is kept: hidden comes back hidden, and a rail kept from before comes back hidden too', async () => {
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect.poll(async () => ((await bridge('settings:get')) as { shell: { sidebar: string } }).shell.sidebar).toBe('hidden');
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  mozel = await launchMozel(userData);
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await expect(mozel.chrome.locator('.rail')).toBeHidden();
  // The old rail: a shape nothing reaches.
  await bridge('shell:set', { sidebar: 'rail' });
  await mozel.close();
  mozel = await launchMozel(userData);
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(app()).not.toHaveClass(/rail-on/);
  await expect(mozel.chrome.locator('.rail')).toBeHidden();
  await expect.poll(async () => ((await bridge('settings:get')) as { shell: { sidebar: string } }).shell.sidebar).toBe('hidden');
});
