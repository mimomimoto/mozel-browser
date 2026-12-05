// A peek's sheet over the stage. A hidden sidebar brought out by the pointer at its edge comes out over the stage,
// without shrinking it: the stage keeps its box at every frame, the page under the sheet keeps its size (its view is
// never resized: it waits out of the window while its picture stands in its pane, and comes back to the very place it
// left), nothing of a page's view lies where the sheet is (a native view is drawn over the chrome page: proven from
// main's views, not from Playwright's DOM), leaving the sheet's rectangle puts it away, and the words on it stay
// readable over a white and a black page. Pinned, a sidebar still takes its room.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, wordsOnGlass, type App } from './helpers.ts';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX } from '../src/shared/material.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const app = () => mozel.chrome.locator('.app');
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const right = () => mozel.chrome.locator('.sidebar-right');

/** Every web view in the main window, as main placed it (window points), with the address it shows. */
const views = () =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const content = win.getContentBounds();
    return {
      width: content.width,
      height: content.height,
      views: win.contentView.children
        .filter((v) => 'webContents' in v && v.getVisible())
        .map((v) => ({ url: (v as Electron.WebContentsView).webContents.getURL(), ...v.getBounds() })),
    };
  });
/** The test page's view (by its address), where main put it. */
const pageView = async (path: string) => (await views()).views.find((v) => v.url === `${server.url}${path}`) ?? null;

/**
 * From now on, every setBounds main gives a view showing the test pages, and in each test page its width at every frame
 * and how many times it was resized. Read back by `watched`.
 */
const watch = async () => {
  await mozel.app.evaluate(({ WebContentsView }, origin) => {
    const g = globalThis as unknown as { __peekPlaces?: Array<{ url: string; x: number; y: number; width: number; height: number }>; __peekWatching?: boolean };
    g.__peekPlaces = [];
    if (g.__peekWatching) return;
    g.__peekWatching = true;
    let proto = WebContentsView.prototype as unknown as Record<string, unknown>;
    while (!Object.prototype.hasOwnProperty.call(proto, 'setBounds')) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
    const original = proto['setBounds'] as (this: Electron.View, bounds: Electron.Rectangle) => void;
    proto['setBounds'] = function (this: Electron.View, bounds: Electron.Rectangle) {
      const contents = (this as Electron.WebContentsView).webContents;
      if (contents && !contents.isDestroyed() && contents.getURL().startsWith(origin)) g.__peekPlaces?.push({ url: contents.getURL(), ...bounds });
      return original.call(this, bounds);
    };
  }, server.url);
  await mozel.app.evaluate(async ({ webContents }, origin) => {
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.getURL().startsWith(origin)) continue;
      await contents.executeJavaScript(`(() => {
        const g = window;
        g.__widths = []; g.__resizes = 0;
        if (g.__peekWatch) return;
        g.__peekWatch = true;
        addEventListener('resize', () => { g.__resizes += 1; });
        const frame = () => { g.__widths.push(innerWidth); requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
      })()`);
    }
  }, server.url);
};
const watched = (path: string) =>
  mozel.app.evaluate(async ({ webContents }, [origin, url]) => {
    const g = globalThis as unknown as { __peekPlaces: Array<{ url: string; x: number; y: number; width: number; height: number }> };
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
    const page = (await contents.executeJavaScript('({ widths: window.__widths, resizes: window.__resizes })')) as { widths: number[]; resizes: number };
    return { places: g.__peekPlaces.filter((p) => p.url === url), ...page, origin };
  }, [server.url, `${server.url}${path}`] as const);

/** The stage's box and the sheet's box at every frame for `ms` (chrome page coordinates), and whether a picture stood in. */
const frames = (ms: number) =>
  mozel.chrome.evaluate(async (span) => {
    const out: Array<{ stage: string; sheet: string | null; opacity: number; pic: boolean }> = [];
    const end = performance.now() + span;
    const box = (el: Element | null): string | null => {
      if (!el || getComputedStyle(el).display === 'none') return null;
      const r = el.getBoundingClientRect();
      return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
    };
    while (performance.now() < end) {
      const sheet = document.querySelector('.app.peeking > .sidebar:not(.sidebar-right), .app.projects-peeking > .sidebar-right') ?? document.querySelector('.app.sidebar-hidden > .sidebar:not(.sidebar-right)');
      out.push({ stage: box(document.querySelector('.stage'))!, sheet: box(sheet), opacity: sheet ? Number(getComputedStyle(sheet).opacity) : 0, pic: document.querySelector('.pane .glide-pic') !== null });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return out;
  }, ms);

/**
 * The sheet's four corners are rounded: its radius is the palette's (12 px), and a pixel just inside each corner of its box
 * shows what lies behind the sheet (it is near the pixel just outside the box), not the sheet's own ground (the pixel 16 px
 * further in along the diagonal), read from a picture of the chrome page (the page under the sheet is a picture in it).
 */
const corners = async (selector: string) => {
  const { chrome } = mozel;
  expect(await chrome.locator(selector).evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('12px');
  const box = (await chrome.locator(selector).boundingBox())!;
  const png = (await chrome.screenshot()).toString('base64');
  const read = await chrome.evaluate(
    async ([data, b]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.fillStyle = '#808080';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(img, 0, 0);
      const k = img.naturalWidth / innerWidth;
      const at = (x: number, y: number): number[] => [...context.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
      const near = (p: number[], q: number[]): number => Math.max(...p.map((v, i) => Math.abs(v - q[i]!)));
      const out: Array<{ corner: string; toOutside: number; toInside: number }> = [];
      for (const [name, sx, sy] of [['top left', 1, 1], ['top right', -1, 1], ['bottom left', 1, -1], ['bottom right', -1, -1]] as const) {
        const x = sx > 0 ? b.x + 1 : b.x + b.width - 2;
        const y = sy > 0 ? b.y + 1 : b.y + b.height - 2;
        const corner = at(x, y);
        const outside = at(x - sx * 3, y);
        const inside = at(x + sx * 16, y + sy * 16);
        out.push({ corner: name, toOutside: near(corner, outside), toInside: near(corner, inside) });
      }
      return out;
    },
    [png, { x: box.x, y: box.y, width: box.width, height: box.height }] as const,
  );
  for (const one of read) expect(one.toOutside, JSON.stringify(read)).toBeLessThan(one.toInside);
};

/** Waits until nothing moves: the stage, the page's view (back in the window), the pictures (none). */
const settled = async (path: string) => {
  await expect.poll(async () => ((await pageView(path))?.x ?? -1) >= 0 && (await mozel.chrome.locator('.glide-pic').count()) === 0, { timeout: 5000 }).toBe(true);
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify([await mozel.chrome.locator('.stage').boundingBox(), await pageView(path), await mozel.chrome.locator('.glide-pic').count()]);
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [150] })
    .toBe(true);
};

/** The left sidebar put away (each test can run alone). */
const foldLeft = async () => {
  if (!(await app().evaluate((el) => el.classList.contains('sidebar-hidden')))) await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
};

test.beforeAll(async () => {
  server = await startServer({
    '/white': '<title>White page</title><body style="margin:0;background:#fff;color:#000"><h1>White</h1></body>',
    '/black': '<title>Black page</title><body style="margin:0;background:#000;color:#fff"><h1>Black</h1></body>',
    '/notes': '<title>Notes on the glass</title><p>notes</p>',
    '/reading': '<title>A longer title to read on the sheet</title><p>reading</p>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  // More rows on the sheet to read its words by (they are never shown: opened behind).
  for (const path of ['/notes', '/reading']) await bridge('item:open-url', { input: `${server.url}${path}`, background: true });
  await bridge('item:open-url', { input: `${server.url}/white`, background: false });
  await expect(mozel.chrome.locator('.list .item', { hasText: 'White page' })).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  await expect.poll(() => pageView('/white')).not.toBeNull();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the left edge brings the sidebar out over the stage: the stage and the page keep their size at every frame, the page stands nowhere under it, and leaving puts it away', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await settled('/white');
  const stageBefore = (await chrome.locator('.stage').boundingBox())!;
  const before = (await pageView('/white'))!;
  expect(before.x).toBeGreaterThanOrEqual(0);
  await watch();
  // Recorded from before the pointer reaches the edge until well after the sheet has come out.
  const recording = frames(900);
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  const seen = await recording;
  // The stage never moved nor changed size, at any frame; the sheet came out (fading in) while a picture stood in the pane.
  const stageKey = `${Math.round(stageBefore.x)},${Math.round(stageBefore.y)},${Math.round(stageBefore.width)},${Math.round(stageBefore.height)}`;
  expect(new Set(seen.map((f) => f.stage))).toEqual(new Set([stageKey]));
  const out = seen.filter((f) => f.sheet !== null);
  expect(out.length).toBeGreaterThan(3);
  expect(out.every((f) => f.pic), 'the page is a picture for as long as the sheet is drawn').toBe(true);
  expect(out[0]!.opacity).toBeLessThan(1);
  await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
  const sheet = (await left().boundingBox())!;
  // A floating sheet: in from the window's edges by 8 points, its corners rounded.
  expect([sheet.x, sheet.y]).toEqual([8, 8]);
  expect(sheet.width).toBeGreaterThan(200);
  await corners('.sidebar:not(.sidebar-right)');

  // Above the page: no web view of the window stands anywhere in the sheet's rectangle (and its shadow's reach); the page's
  // view waits out of the window at its own size, and its picture stands in its pane under the sheet.
  const during = await views();
  for (const v of during.views) {
    const overlaps = v.x < sheet.x + sheet.width + 28 && v.x + v.width > 0 && v.y < during.height && v.y + v.height > 0;
    expect(overlaps, `${v.url} at ${JSON.stringify(v)}`).toBe(false);
  }
  const aside = (await pageView('/white'))!;
  expect(aside.x + aside.width).toBeLessThanOrEqual(0);
  expect([aside.width, aside.height, aside.y]).toEqual([before.width, before.height, before.y]);
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(1);
  const hit = await chrome.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.sidebar') !== null, [sheet.width - 30, 300] as const);
  expect(hit, 'the sheet is what is under the pointer over the stage').toBe(true);
  const stillStage = (await chrome.locator('.stage').boundingBox())!;
  expect(stillStage).toEqual(stageBefore);

  // Its rectangle is left: it goes, and the page comes back to the very place it left, at the same size.
  await chrome.mouse.move(sheet.width - 30, 320);
  await chrome.mouse.move(sheet.width + 200, 320);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await expect(left()).toBeHidden();
  await expect.poll(() => pageView('/white')).toEqual(before);
  await expect(chrome.locator('.glide-pic')).toHaveCount(0);
  const record = await watched('/white');
  // Never resized: every place main gave it has its size, and the page saw one width at every frame and no resize.
  expect(record.places.length).toBeGreaterThan(0);
  for (const place of record.places) expect([place.width, place.height], JSON.stringify(place)).toEqual([before.width, before.height]);
  expect(record.places.at(-1)).toEqual(before);
  expect(new Set(record.widths).size, `widths ${[...new Set(record.widths)].join(', ')}`).toBe(1);
  expect(record.resizes).toBe(0);
  expect((await chrome.locator('.stage').boundingBox())!).toEqual(stageBefore);
});

test('a sheet that came out under a pointer at rest goes when the pointer moves past it, and pinned from a peek the stage gives it room', async () => {
  const { chrome } = mozel;
  await foldLeft();
  await settled('/white');
  const stageBefore = (await chrome.locator('.stage').boundingBox())!;
  // The pointer rests at the edge until the sheet has come out under it, then goes straight to the stage.
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
  await chrome.waitForTimeout(150);
  await chrome.mouse.move(700, 300);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await settled('/white');
  // Pinned from a peek by its button: it stays, and now it takes its room (the stage begins at its edge).
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await chrome.mouse.move(120, 300);
  await chrome.waitForTimeout(300);
  await left().locator('.titlebar .iconbtn').first().click();
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  await chrome.mouse.move(700, 300);
  await settled('/white');
  const width = (await left().boundingBox())!.width;
  const pinned = (await chrome.locator('.stage').boundingBox())!;
  expect(pinned.x).toBeGreaterThanOrEqual(width);
  expect(pinned.x + pinned.width).toBe(stageBefore.x + stageBefore.width);
  const page = (await pageView('/white'))!;
  expect(page.x).toBeGreaterThan(width);
  expect(page.x + page.width).toBeLessThanOrEqual(stageBefore.x + stageBefore.width);
  // Back as it was for the tests after this one.
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await settled('/white');
});

test('the right edge brings the projects out over the stage the same way: nothing resized, no view under the sheet', async () => {
  const { chrome } = mozel;
  if (!(await app().evaluate((el) => el.classList.contains('projects-hidden')))) await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(app()).toHaveClass(/projects-hidden/);
  await settled('/white');
  const stageBefore = (await chrome.locator('.stage').boundingBox())!;
  const before = (await pageView('/white'))!;
  const inner = await chrome.evaluate(() => innerWidth);
  await watch();
  const recording = frames(900);
  await chrome.mouse.move(inner / 2, 300);
  await chrome.mouse.move(inner - 2, 300);
  await expect(app()).toHaveClass(/\bprojects-peeking\b/);
  const seen = await recording;
  const stageKey = `${Math.round(stageBefore.x)},${Math.round(stageBefore.y)},${Math.round(stageBefore.width)},${Math.round(stageBefore.height)}`;
  expect(new Set(seen.map((f) => f.stage))).toEqual(new Set([stageKey]));
  await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar-right')!).opacity))).toBe(1);
  const sheet = (await right().boundingBox())!;
  expect(Math.round(sheet.x + sheet.width)).toBe(inner - 8);
  await corners('.sidebar-right');
  const during = await views();
  for (const v of during.views) {
    const overlaps = v.x + v.width > sheet.x - 28 && v.x < during.width && v.y < during.height && v.y + v.height > 0;
    expect(overlaps, `${v.url} at ${JSON.stringify(v)}`).toBe(false);
  }
  await chrome.mouse.move(sheet.x + 30, 320);
  await chrome.mouse.move(sheet.x - 200, 320);
  await expect(app()).not.toHaveClass(/\bprojects-peeking\b/);
  await expect.poll(() => pageView('/white')).toEqual(before);
  const record = await watched('/white');
  for (const place of record.places) expect([place.width, place.height], JSON.stringify(place)).toEqual([before.width, before.height]);
  expect(new Set(record.widths).size).toBe(1);
  expect(record.resizes).toBe(0);
  expect((await chrome.locator('.stage').boundingBox())!).toEqual(stageBefore);
});

test('a tab chosen from the peeking sheet comes into its pane as a picture under the sheet; the page stands there when it goes', async () => {
  const { chrome } = mozel;
  await foldLeft();
  await bridge('item:open-url', { input: `${server.url}/black`, background: true });
  await expect(chrome.locator('.list .item', { hasText: 'Black page' })).toHaveCount(1);
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(2, 300);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
  const row = left().locator('.list .item', { hasText: 'Black page' });
  const box = (await row.boundingBox())!;
  await chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await chrome.mouse.down();
  await chrome.mouse.up();
  await expect(app()).toHaveClass(/\bpeeking\b/);
  // The page that came is never over the sheet: out of the window while the sheet is out, then a picture in its pane.
  const sheet = (await left().boundingBox())!;
  for (let i = 0; i < 12; i += 1) {
    const v = await pageView('/black');
    // (One point inside the window's edge, for a few frames, is how a page that never stood in the window draws its picture.)
    if (v) expect(v.x >= sheet.width + 28 || v.x + v.width <= 1, JSON.stringify(v)).toBe(true);
    await chrome.waitForTimeout(50);
  }
  await expect(chrome.locator('.pane .glide-pic')).toHaveCount(1);
  await chrome.mouse.move(sheet.width + 300, 300);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await expect.poll(async () => (await pageView('/black'))?.x ?? -1).toBeGreaterThanOrEqual(0);
  await expect(chrome.locator('.glide-pic')).toHaveCount(0);
});

for (const [path, name] of [['/white', 'a white page'], ['/black', 'a black page']] as const) {
  test(`the words on the sheet are readable over ${name}, at the share Mozel starts with and at the whole`, async () => {
    const { chrome } = mozel;
    await chrome.mouse.move(700, 300);
    await expect(app()).not.toHaveClass(/\bpeeking\b/);
    await foldLeft();
    if (path === '/black' && (await chrome.locator('.list .item', { hasText: 'Black page' }).count()) === 0) await bridge('item:open-url', { input: `${server.url}/black`, background: true });
    const row = chrome.locator('.list .item', { hasText: path === '/white' ? 'White page' : 'Black page' });
    await row.evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => pageView(path).then((v) => (v?.x ?? -1) >= 0)).toBe(true);
    const lows: string[] = [];
    for (const scheme of ['dark', 'light'] as const) {
      await bridge('settings:set', { theme: scheme });
      await chrome.emulateMedia({ colorScheme: scheme });
      for (const through of [DEFAULT_MATERIAL.through, THROUGH_MAX]) {
        await bridge('settings:set', { material: { through } });
        await chrome.mouse.move(700, 300);
        await chrome.mouse.move(2, 300);
        await expect(app()).toHaveClass(/\bpeeking\b/);
        await expect.poll(() => chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
        await expect(chrome.locator('.pane .glide-pic')).toHaveCount(1);
        await chrome.mouse.move(150, 300);
        const read = await wordsOnGlass(chrome, '.sidebar:not(.sidebar-right)', BEHIND_GROUNDS[scheme]);
        lows.push(`${scheme} ${through}: ${read.low.toFixed(2)} (${read.which}; ${read.lines} lines)`);
        expect(read.lines).toBeGreaterThan(3);
        expect(read.low, lows.join('\n')).toBeGreaterThanOrEqual(4.5);
        await chrome.mouse.move(700, 300);
        await expect(app()).not.toHaveClass(/\bpeeking\b/);
      }
    }
    console.log(`${name} (clear window: ${await chrome.evaluate(() => document.documentElement.classList.contains('blur'))}):\n${lows.join('\n')}`);
    await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
    await chrome.emulateMedia({ colorScheme: null });
  });
}

// ----- a forgiving edge (at full screen, the pointer need not hit the edge exactly) -----

/** The white page's view sent mouse events as the real pointer over it sends them (main sees each first: `before-mouse-event`). */
const overPage = (events: Array<{ type: 'mouseMove' | 'mouseDown' | 'mouseUp' | 'mouseLeave'; x: number; held?: boolean }>, gapMs = 10) =>
  mozel.app.evaluate(
    async ({ webContents }, [url, list, gap]) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
      for (const one of list) {
        const event: Electron.MouseInputEvent = { type: one.type, x: one.x, y: 300 };
        if (one.type === 'mouseDown' || one.type === 'mouseUp') Object.assign(event, { button: 'left', clickCount: 1 });
        else if (one.held) Object.assign(event, { button: 'left', modifiers: ['leftButtonDown'] });
        page.sendInputEvent(event);
        await new Promise((resolve) => setTimeout(resolve, gap));
      }
    },
    [`${server.url}/white`, events, gapMs] as const,
  );
/** Where main is to find the real pointer (window points), in place of the pointer of whoever runs the test. */
const cursorAt = (x: number, y = 300) =>
  mozel.app.evaluate(
    ({ screen, BrowserWindow }, [cx, cy]) => {
      const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
      const content = win.getContentBounds();
      (screen as unknown as { getCursorScreenPoint: () => Electron.Point }).getCursorScreenPoint = () => ({ x: content.x + cx, y: content.y + cy });
    },
    [x, y] as const,
  );
/** The chrome page loses the pointer, as it does when the pointer goes over a page's view (Chromium tells it `mouseleave`). */
const ontoPage = () => mozel.chrome.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')));
const sheetOut = async () => {
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await expect.poll(() => mozel.chrome.evaluate(() => Number(getComputedStyle(document.querySelector('.sidebar:not(.sidebar-right)')!).opacity))).toBe(1);
};
/** The white page in front, the sidebar away (the contrast tests before these leave the black page in front). */
const whiteInFront = async () => {
  await foldLeft();
  // The row found and pressed in one go, again until the page is in front: the list is drawn anew while the settings the
  // contrast tests put back arrive, and a row found a moment before is gone by then.
  await expect(async () => {
    await mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.list .item')].find((el) => el.textContent?.includes('White page'))?.click());
    await expect.poll(() => pageView('/white').then((v) => (v?.x ?? -1) >= 0), { timeout: 3_000 }).toBe(true);
  }).toPass({ timeout: 20_000 });
  await settled('/white');
};
const putAway = async () => {
  await mozel.chrome.mouse.move(400, 320);
  await mozel.chrome.mouse.move(700, 320);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await settled('/white');
};

test('the pointer resting over the page in the band beside the edge brings the sheet out, and it stays there while the pointer does', async () => {
  const { chrome } = mozel;
  await whiteInFront();
  const page = (await pageView('/white'))!;
  // 3 points into the page: 11 from the window's edge, past the chrome page's strip.
  await ontoPage();
  await cursorAt(page.x + 3);
  await overPage([{ type: 'mouseMove', x: 300 }, { type: 'mouseMove', x: 3 }]);
  await sheetOut();
  // Arrived with the chrome page not having seen the pointer since: main says it is over the sheet, and it stays.
  await chrome.waitForTimeout(900);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await putAway();
  // Passing through the band without resting brings nothing.
  await ontoPage();
  await overPage([{ type: 'mouseMove', x: 3 }, { type: 'mouseMove', x: 60 }], 30);
  await chrome.waitForTimeout(400);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
});

test('a pointer flung at the edge brings the sheet out though no move of it fell in the band; not with a button held, nor past an edge the desktop lies beyond', async () => {
  const { chrome } = mozel;
  await whiteInFront();
  const was = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.getBounds());
  const place = (x: number) => mozel.app.evaluate(({ BrowserWindow }, [left, bounds]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ ...bounds, x: left }), [x, was] as const);
  const fling = [{ type: 'mouseMove' as const, x: 300 }, { type: 'mouseMove' as const, x: 200 }, { type: 'mouseMove' as const, x: 110 }, { type: 'mouseMove' as const, x: 40 }, { type: 'mouseLeave' as const, x: 0 }];
  // A selection dragged to the edge (the button held all the way): nothing.
  await ontoPage();
  await cursorAt(3);
  await overPage([{ type: 'mouseDown', x: 300 }, ...fling.slice(1, 4).map((one) => ({ ...one, held: true })), { type: 'mouseMove', x: 2, held: true }]);
  await chrome.waitForTimeout(500);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await overPage([{ type: 'mouseUp', x: 2 }, { type: 'mouseMove', x: 300 }]);
  // Flung, and the pointer is in the gap beside the stage: the sheet, and it stays.
  await ontoPage();
  await overPage(fling);
  await sheetOut();
  await chrome.waitForTimeout(900);
  await expect(app()).toHaveClass(/\bpeeking\b/);
  await putAway();
  // The window's left edge against the display's: flung on to the next display, the sheet comes all the same.
  await place(0);
  await settled('/white');
  await ontoPage();
  await cursorAt(-40);
  await overPage(fling);
  await sheetOut();
  await putAway();
  // The window away from the display's edge: past its edge is the desktop, and the pointer simply left.
  await place(160);
  await settled('/white');
  await ontoPage();
  await cursorAt(-40);
  await overPage(fling);
  await chrome.waitForTimeout(500);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await mozel.app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds(bounds), was);
  await settled('/white');
});

test('the chrome page’s own strip at the edge is the whole gap beside the stage (8 points), and a selection dragged over it brings nothing', async () => {
  const { chrome } = mozel;
  await whiteInFront();
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(7, 300);
  await sheetOut();
  await putAway();
  await chrome.mouse.move(400, 300);
  await chrome.mouse.down();
  await chrome.mouse.move(3, 300);
  await chrome.waitForTimeout(500);
  await expect(app()).not.toHaveClass(/\bpeeking\b/);
  await chrome.mouse.up();
  await chrome.mouse.move(700, 300);
});
