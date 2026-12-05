// What the stage shows while a tab's page is on its way: the glass the sidebar is made of, never a slab of the
// palette's deepest colour; after 250 ms the name of where it goes, faded in (at once when a key opened it); nothing at
// all for a page that draws sooner. A tab a page opens names its address from the start. The pages are on this
// machine: one held until the test lets it go, one that answers at once, one with a link that opens a new tab.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { launchMozel, wordsOnGlass, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';
let port = 0;
/** Requests held open (a page on its way) until `release` answers them. */
const held: http.ServerResponse[] = [];
/** How often each held address was asked for (the second visit of `/known` is held, the first answers). */
const asked = new Map<string, number>();

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const release = (): void => {
  for (const res of held.splice(0)) res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Arrived</title><p>arrived</p>');
};
const placeholder = () => mozel.chrome.locator('.stage .pane .state.placeholder');
/** The page opens a tab by real input (a page may open one only right after it): a press of its link, or Enter on it. */
const pressLink = (needle: string) =>
  mozel.app.evaluate(({ webContents }, n) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().includes(n))!;
    contents.sendInputEvent({ type: 'mouseDown', x: 20, y: 12, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x: 20, y: 12, button: 'left', clickCount: 1 });
  }, needle);
const enterOnLink = (needle: string) =>
  mozel.app.evaluate(async ({ webContents }, n) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().includes(n))!;
    await contents.executeJavaScript(`document.getElementById('out').focus()`);
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    contents.sendInputEvent({ type: 'char', keyCode: '\r' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  }, needle);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const send = (body: string): void => void res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
    if (url.pathname === '/hold') return void held.push(res);
    if (url.pathname === '/fast') return send('<!doctype html><title>Fast page</title><p>fast</p>');
    if (url.pathname === '/known') {
      const n = (asked.get('/known') ?? 0) + 1;
      asked.set('/known', n);
      return n === 1 ? send('<!doctype html><title>A known place</title><p>known</p>') : void held.push(res);
    }
    if (url.pathname === '/links')
      return send(
        `<!doctype html><title>Links</title><body style="margin:0"><a id="out" target="_blank" href="/hold?${url.searchParams.get('to') ?? 'link'}" style="position:fixed;left:0;top:0;width:60px;height:30px;display:block">out</a></body>`,
      );
    res.writeHead(404).end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  base = `http://127.0.0.1:${port}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  release();
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test.afterEach(() => release());

test('a link opened in a new tab names its address from the start, and the stage offers no empty tab’s buttons', async () => {
  const { chrome } = mozel;
  await bridge('item:open-url', { input: `${base}/links?to=link`, background: false });
  await expect(chrome.locator('.list .item.active', { hasText: 'Links' })).toBeVisible();
  await pressLink('/links?to=link');
  // The new tab is in front at once, its page held: every look below is taken while it is on its way.
  await expect.poll(() => chrome.evaluate(() => document.querySelector('.stage .stage-bar .pane-address')?.textContent ?? '')).toContain(`127.0.0.1:${port}`);
  const state = (await bridge('state:get')) as { items: Record<string, { url: string; loading: boolean }>; spaces: Array<{ id: string; activeItemId: string }>; activeSpaceId: string };
  const front = state.spaces.find((s) => s.id === state.activeSpaceId)!.activeItemId;
  expect(state.items[front]!.url).toBe(`${base}/hold?link`);
  expect(state.items[front]!.loading).toBe(true);
  await expect(chrome.locator('.list .item.active')).not.toContainText('New Tab');
  expect(await chrome.locator('.stage .pane .state .starts').count()).toBe(0);
  expect(await chrome.locator('.stage .pane .state[data-key="empty"]').count()).toBe(0);
});

test('while a page is on its way the stage is the sidebar’s glass, and its host comes after 250 ms', async () => {
  const { chrome } = mozel;
  await chrome.evaluate(() => {
    const w = window as unknown as { shownAt: number | null; openedAt: number };
    w.shownAt = null;
    new MutationObserver(() => {
      if (w.shownAt === null && document.querySelector('.stage .pane.active .state.placeholder.shown')) w.shownAt = performance.now();
    }).observe(document.querySelector('.stage')!, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
    w.openedAt = performance.now();
  });
  await bridge('item:open-url', { input: `${base}/hold?slow`, background: false });
  await expect(placeholder()).toHaveClass(/\bshown\b/);
  const waited = await chrome.evaluate(() => {
    const w = window as unknown as { shownAt: number; openedAt: number };
    return w.shownAt - w.openedAt;
  });
  expect(waited).toBeGreaterThanOrEqual(240);
  await expect(placeholder().locator('.ph-host')).toHaveText(new RegExp(`127\\.0\\.0\\.1:${port}$`));
  // The page has drawn nothing: main keeps its view out of the window, so what is seen is the chrome's own stage.
  const unbornShown = await mozel.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((win) => win.contentView.children.some((v) => v.getVisible() && (v as Electron.WebContentsView).webContents?.getURL?.() === '')),
  );
  expect(unbornShown).toBe(false);
  // And that stage is the glass the sidebar is made of: nothing of its own over the gutter's glass, which is the sidebar's.
  const ground = await chrome.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.stage .pane.active')!;
    const body = pane.querySelector<HTMLElement>('.pane-body')!;
    const content = getComputedStyle(document.querySelector('.content')!);
    const side = getComputedStyle(document.querySelector('.sidebar')!, '::before');
    return { pane: getComputedStyle(pane).backgroundColor, body: getComputedStyle(body).backgroundColor, bodyImage: getComputedStyle(body).backgroundImage, contentColor: content.backgroundColor, sideColor: side.backgroundColor, contentImage: content.backgroundImage, sideImage: side.backgroundImage };
  });
  expect(ground.pane).toBe('rgba(0, 0, 0, 0)');
  expect(ground.body).toBe('rgba(0, 0, 0, 0)');
  expect(ground.bodyImage).toBe('none');
  expect(ground.contentColor).toBe(ground.sideColor);
  expect(ground.contentImage).toContain(ground.sideImage);
  // In the picture of the chrome page, the inside of the stage is the gutter beside it.
  const box = await chrome.evaluate(() => {
    const r = document.querySelector('.stage .pane.active .pane-body')!.getBoundingClientRect();
    return { x: r.right, y: r.top + r.height * 0.75, k: devicePixelRatio };
  });
  const png = (await chrome.screenshot()).toString('base64');
  const [inside, gutter] = await chrome.evaluate(
    async ([data, b]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const k = img.naturalWidth / innerWidth;
      const at = (x: number) => [...g.getImageData(Math.round(x * k), Math.round(b.y * k), 1, 1).data];
      return [at(b.x - 6), at(b.x + 4)];
    },
    [png, box] as const,
  );
  for (let i = 0; i < 4; i += 1) expect(Math.abs((inside[i] ?? 0) - (gutter[i] ?? 0)), `${inside.join()} against ${gutter.join()}`).toBeLessThanOrEqual(6);
  // When the page comes, the name goes.
  release();
  await expect(placeholder()).not.toHaveClass(/\bshown\b/);
  // Once the page is there the body under it is solid again: the chrome does not paint the glass under every page.
  await expect.poll(() => chrome.evaluate(() => getComputedStyle(document.querySelector('.stage .pane.active .pane-body')!).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

test('a page that draws within 250 ms shows no name and no slab of another colour on the way', async () => {
  const { chrome } = mozel;
  // The name of the test before has gone (it fades for a moment).
  await expect.poll(() => chrome.evaluate(() => [...document.querySelectorAll('.stage .state.placeholder')].every((el) => getComputedStyle(el).opacity === '0'))).toBe(true);
  await chrome.evaluate(() => {
    const w = window as unknown as { seen: { shown: number; slab: number; frames: number }; sampling: boolean };
    w.seen = { shown: 0, slab: 0, frames: 0 };
    w.sampling = true;
    const sample = () => {
      const pane = document.querySelector<HTMLElement>('.stage .pane.active');
      const ph = pane?.querySelector<HTMLElement>('.pane-body > .state.placeholder');
      // Every frame while the page is on its way (the run of its bar, in the window's top row, is on); once it is there, the
      // body under it is solid again.
      if (ph && document.querySelector('.stage-bar .loading-bar.on')) {
        w.seen.frames += 1;
        if (Number(getComputedStyle(ph).opacity) > 0 || ph.classList.contains('shown')) w.seen.shown += 1;
        if (getComputedStyle(pane!.querySelector('.pane-body')!).backgroundColor !== 'rgba(0, 0, 0, 0)') w.seen.slab += 1;
      }
      if (w.sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await bridge('item:open-url', { input: `${base}/fast?a`, background: false });
  await expect(mozel.chrome.locator('.list .item.active', { hasText: 'Fast page' })).toBeVisible();
  await chrome.waitForTimeout(500);
  const seen = await chrome.evaluate(() => {
    const w = window as unknown as { seen: { shown: number; slab: number; frames: number }; sampling: boolean };
    w.sampling = false;
    return w.seen;
  });
  expect(seen.frames).toBeGreaterThan(0);
  expect(seen).toEqual({ shown: 0, slab: 0, frames: seen.frames });
});

test('a tab opened by a key shows the name without a fade, and the name is drawn again for each tab', async () => {
  const { chrome } = mozel;
  // What Mozel knows of an address (its title from history) stands with the host.
  await bridge('item:open-url', { input: `${base}/known`, background: false });
  await expect(chrome.locator('.list .item.active', { hasText: 'A known place' })).toBeVisible();
  await bridge('item:open-url', { input: `${base}/links?to=keyed`, background: false });
  await expect(chrome.locator('.list .item.active', { hasText: 'Links' })).toBeVisible();
  await enterOnLink('/links?to=keyed');
  await expect(placeholder()).toHaveClass(/\bshown\b/);
  await expect(placeholder()).toHaveClass(/\binstant\b/);
  expect(await placeholder().evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  const keyed = (await bridge('state:get')) as { spaces: Array<{ id: string; activeItemId: string }>; activeSpaceId: string };
  const keyedId = keyed.spaces.find((s) => s.id === keyed.activeSpaceId)!.activeItemId;
  // Another tab on its way, whose title Mozel knows: the same pane names it, then the first again.
  const { itemId: knownId } = (await bridge('item:open-url', { input: `${base}/known`, background: false })) as { itemId: string };
  await expect(placeholder().locator('.ph-title')).toHaveText('A known place');
  await expect(placeholder()).toHaveClass(/\bshown\b/);
  await bridge('item:activate', { itemId: keyedId });
  await expect(placeholder().locator('.ph-title')).toBeHidden();
  await expect(placeholder().locator('.ph-host')).toHaveText(new RegExp(`127\\.0\\.0\\.1:${port}$`));
  await bridge('item:activate', { itemId: knownId });
  await expect(placeholder().locator('.ph-title')).toHaveText('A known place');
});

test('the name on the glass keeps 4.5 to 1 in both appearances at every share of the glass', async () => {
  const { chrome } = mozel;
  await bridge('item:open-url', { input: `${base}/known`, background: false });
  await expect(placeholder()).toHaveClass(/\bshown\b/);
  await expect(placeholder().locator('.ph-title')).toHaveText('A known place');
  const read: Record<string, { low: number; which: string; lines: number }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    const cases: Array<[number, readonly string[]]> = [[DEFAULT_MATERIAL.through, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, ['#ffffff', '#000000']]];
    for (const [through, grounds] of cases) {
      await bridge('settings:set', { material: { through } });
      await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
      // The colours ease for a moment after a change: read when they stand still.
      let before = '';
      await expect
        .poll(
          async () => {
            const now = await chrome.evaluate(() => {
              const ph = document.querySelector('.stage .state.placeholder')!;
              return `${getComputedStyle(document.querySelector('.content')!).backgroundColor} ${getComputedStyle(ph.querySelector('.ph-host')!).color} ${getComputedStyle(ph.querySelector('.ph-title')!).color} ${getComputedStyle(ph).opacity}`;
            });
            const same = now === before;
            before = now;
            return same;
          },
          { intervals: [350] },
        )
        .toBe(true);
      read[`${scheme} at ${through} %`] = await wordsOnGlass(chrome, '.stage .state.placeholder', grounds);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  await test.info().attach('contrast', { body: JSON.stringify(read, null, 1), contentType: 'application/json' });
  for (const [where, words] of Object.entries(read)) {
    expect(words.lines, `${where}: lines read`).toBeGreaterThanOrEqual(2);
    expect(words.low, `${where}: ${words.which}`).toBeGreaterThanOrEqual(4.5);
  }
});
