// What plays: the strip at the foot of the left sidebar while a tab plays. The page here makes its
// own sound (a quiet tone in a WAV it builds itself; nothing is fetched) and names it through the Media Session API, so
// Chromium really tells Mozel the tab is audible. The page's element is read back in its main world by the test only.
import { expect, test, type Locator, type Page } from '@playwright/test';
import http from 'node:http';
import { launchMozel, menuCommand, wordsOnGlass, type App } from './helpers.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';

let mozel: App;
let site: { url: string; close: () => Promise<void> };

// 40 seconds of a 220 Hz tone at about -50 dBFS: heard by Chromium's meter (its floor is -72), hardly by a person.
const SONG = `<!doctype html><title>Song tab</title><link rel="icon" href="/icon.svg"><body><h1>Song</h1><audio id="a" loop></audio><script>
  const rate = 8000, n = rate * 40, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, Math.sin(i * 2 * Math.PI * 220 / rate) * 100, true);
  document.getElementById('a').src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Test Song', artist: 'Test Band' });
  window.actions = [];
  for (const k of ['nexttrack', 'previoustrack']) navigator.mediaSession.setActionHandler(k, () => window.actions.push(k));
</script></body>`;

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#c2410c"/><path d="M6 4v8l6-4z" fill="#fff"/></svg>';

/** The pages, by path (a query is the same page), each with its own type: the icon must come as a picture. */
function serve(pages: Record<string, [string, string]>): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const page = pages[new URL(req.url ?? '/', 'http://x').pathname];
      res.writeHead(page ? 200 : 404, { 'Content-Type': page ? page[0] : 'text/plain' });
      res.end(page ? page[1] : 'not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const strip = (): Locator => mozel.chrome.locator('.sidebar:not(.sidebar-right) .nowp');
/** The song page's element, read in its own world by the test. */
const song = <T>(code: string): Promise<T> =>
  mozel.app.evaluate(
    ({ webContents }, [page, script]) => webContents.getAllWebContents().find((candidate) => candidate.getURL() === page)!.executeJavaScript(script, true) as Promise<T>,
    [`${site.url}/song`, code] as const,
  );
const activeId = async (): Promise<string | null> => {
  const state = (await bridge('state:get')) as { spaces: Array<{ id: string; activeItemId: string | null }>; activeSpaceId: string };
  return state.spaces.find((space) => space.id === state.activeSpaceId)?.activeItemId ?? null;
};
const openTab = async (url: string): Promise<string> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, page) => webContents.getAllWebContents().some((candidate) => candidate.getURL() === page && !candidate.isLoading()), url)).toBe(true);
  return itemId;
};
const playSong = async (): Promise<string> => {
  const itemId = await openTab(`${site.url}/song`);
  await song('document.getElementById("a").play().then(() => true)');
  return itemId;
};

test.beforeAll(async () => {
  const html = 'text/html; charset=utf-8';
  site = await serve({ '/icon.svg': ['image/svg+xml', ICON], '/song': [html, SONG], '/text': [html, '<!doctype html><title>Words only</title><body><h1>No sound here</h1></body>'] });
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await site.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test.describe.configure({ mode: 'serial' });

test('nothing plays: no strip; a tab that sounds shows what plays and where, with its controls', async () => {
  await openTab(`${site.url}/text`);
  await expect(strip()).toBeHidden();
  await playSong();
  await expect(strip()).toBeVisible({ timeout: 10_000 });
  await expect(strip().locator('.nowp-title')).toHaveText('Test Song');
  await expect(strip().locator('.nowp-sub')).toHaveText('Test Band');
  // The site's own icon, as its tab shows it.
  // The dot equalizer stands where the icon stood, moving while it plays.
  await expect(strip().locator('.nowp-eq i')).toHaveCount(4);
  expect(await strip().locator('.nowp-eq i').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('nowp-eq');
  // One place per thing: the lone pause button of the dock is gone.
  await expect(mozel.chrome.locator('.iconbtn.media')).toHaveCount(0);
  await expect(strip().locator('button[title="Pause"]')).toBeVisible();
  await expect(strip().locator('button[title="Back 10 seconds"]')).toBeEnabled();
  await expect(strip().locator('button[title="Forward 10 seconds"]')).toBeEnabled();
});

test('pause and play reach the page, and the button says what it will do', async () => {
  await strip().locator('button[title="Pause"]').click();
  await expect.poll(() => song<boolean>('document.getElementById("a").paused')).toBe(true);
  await expect(strip().locator('button[title="Play"]')).toBeVisible();
  // Paused, the strip stays: the tab is still there and so is what it played.
  await mozel.chrome.waitForTimeout(600);
  await expect(strip()).toBeVisible();
  await strip().locator('button[title="Play"]').click();
  await expect.poll(() => song<boolean>('document.getElementById("a").paused')).toBe(false);
  await expect(strip().locator('button[title="Pause"]')).toBeVisible();
});

test('the outer buttons move 10 seconds and do not pass for previous and next track', async () => {
  await song('(document.getElementById("a").currentTime = 15, true)');
  await strip().locator('button[title="Forward 10 seconds"]').click();
  await expect.poll(() => song<number>('document.getElementById("a").currentTime')).toBeGreaterThanOrEqual(24.5);
  const after = await song<number>('document.getElementById("a").currentTime');
  await strip().locator('button[title="Back 10 seconds"]').click();
  await expect.poll(() => song<number>('document.getElementById("a").currentTime')).toBeLessThan(after - 8);
  expect(await song<string[]>('window.actions')).toEqual([]);
});

test('the volume is eight dots: a press sets the page’s volume, the arrows step it, paused the equalizer rests', async () => {
  const dots = strip().locator('.nowp-dots');
  await expect(dots).toHaveAttribute('role', 'slider');
  await expect(dots.locator('i.on')).toHaveCount(8);
  // A press on the third dot: three of eight.
  const box = (await dots.locator('i').nth(2).boundingBox())!;
  await mozel.chrome.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(dots.locator('i.on')).toHaveCount(3);
  await expect.poll(() => song<number>('document.getElementById("a").volume')).toBeCloseTo(3 / 8, 2);
  await expect(dots).toHaveAttribute('aria-valuenow', '38');
  // The arrows step it by one dot.
  await dots.focus();
  await mozel.chrome.keyboard.press('ArrowRight');
  await expect(dots.locator('i.on')).toHaveCount(4);
  await expect.poll(() => song<number>('document.getElementById("a").volume')).toBeCloseTo(0.5, 2);
  // Paused, the dots keep their level and the equalizer stands still.
  await strip().locator('button[title="Pause"]').click();
  await expect(strip().locator('button[title="Play"]')).toBeVisible();
  await expect(dots.locator('i.on')).toHaveCount(4);
  expect(await strip().locator('.nowp-eq i').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await strip().locator('button[title="Play"]').click();
  await expect(strip().locator('button[title="Pause"]')).toBeVisible();
  // Back to the full volume for the tests after.
  await dots.focus();
  await mozel.chrome.keyboard.press('End');
  await expect.poll(() => song<number>('document.getElementById("a").volume')).toBeCloseTo(1, 2);
});

test('pressing what plays brings its tab to the front', async () => {
  const songId = (Object.entries(((await bridge('state:get')) as { items: Record<string, { url?: string }> }).items).find(([, item]) => item.url === `${site.url}/song`) ?? [''])[0];
  await openTab(`${site.url}/text?other`);
  expect(await activeId()).not.toBe(songId);
  await expect(strip()).toBeVisible();
  await strip().locator('.nowp-head').click();
  await expect.poll(activeId).toBe(songId);
});

test('the words on the strip hold 4.5 to 1 on the glass in both appearances; pictures of both', async () => {
  const lowest: Record<string, { low: number; which: string; lines: number }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect.poll(() => mozel.chrome.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await mozel.chrome.waitForTimeout(300);
    lowest[scheme] = await wordsOnGlass(mozel.chrome, '.sidebar:not(.sidebar-right) .nowp', BEHIND_GROUNDS[scheme]);
    const shot = process.env['NOWP_SHOTS'];
    if (shot) await mozel.chrome.locator('.sidebar:not(.sidebar-right) .footer').screenshot({ path: `${shot}/now-playing-${scheme}.png` });
  }
  // The tight case: the narrowest sidebar and a long name, which ends in an ellipsis and leaves the controls whole.
  await song('(navigator.mediaSession.metadata = new MediaMetadata({ title: "A very long title of a song that will never fit in the sidebar", artist: "Test Band" }), document.title = "Song tab, renamed", true)');
  await expect(strip().locator('.nowp-title')).toHaveText(/^A very long title/);
  await mozel.chrome.evaluate(() => document.documentElement.style.setProperty('--sidebar-w', '220px'));
  await mozel.chrome.waitForTimeout(300);
  const fits = await mozel.chrome.evaluate(() => {
    const title = document.querySelector<HTMLElement>('.sidebar:not(.sidebar-right) .nowp-title')!;
    const row = document.querySelector<HTMLElement>('.sidebar:not(.sidebar-right) .nowp-controls')!.getBoundingClientRect();
    const dots = document.querySelector<HTMLElement>('.sidebar:not(.sidebar-right) .nowp-dots')!.getBoundingClientRect();
    return { cut: title.scrollWidth > title.clientWidth, sliderIn: dots.right <= row.right + 0.5 && dots.width >= 40, oneLine: title.getBoundingClientRect().height < 20 };
  });
  expect(fits).toEqual({ cut: true, sliderIn: true, oneLine: true });
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    const shot = process.env['NOWP_SHOTS'];
    if (shot) await mozel.chrome.locator('.sidebar:not(.sidebar-right) .footer').screenshot({ path: `${shot}/now-playing-narrow-${scheme}.png` });
  }
  await mozel.chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(lowest)}`);
  for (const [name, low] of Object.entries(lowest)) {
    expect(low.low, `${name}: ${low.which}`).toBeGreaterThanOrEqual(4.5);
    expect(low.lines, name).toBeGreaterThanOrEqual(2);
  }
});

test('the strip leaves when its tab goes to another document, and when it closes', async () => {
  const songId = (Object.entries(((await bridge('state:get')) as { items: Record<string, { url?: string }> }).items).find(([, item]) => item.url === `${site.url}/song`) ?? [''])[0];
  await mozel.app.evaluate(({ webContents }, page) => void webContents.getAllWebContents().find((c) => c.getURL() === page)!.loadURL(page.replace('/song', '/text?after')), `${site.url}/song`);
  await expect.poll(async () => ((await bridge('state:get')) as { items: Record<string, { url?: string }> }).items[songId]?.url).toBe(`${site.url}/text?after`);
  await expect(strip()).toBeHidden({ timeout: 10_000 });
  const again = await playSong();
  await expect(strip()).toBeVisible({ timeout: 10_000 });
  await bridge('item:close', { itemId: again });
  await expect(strip()).toBeHidden({ timeout: 10_000 });
});

test('what plays in a private window is never shown: the strip is sent to every window', async () => {
  const before = new Set(mozel.app.windows());
  await menuCommand(mozel, 'New Private Window');
  let secret: Page | undefined;
  await expect.poll(() => (secret = mozel.app.windows().find((one) => !before.has(one) && one.url().endsWith('/index.html'))) !== undefined, { timeout: 20_000 }).toBe(true);
  await secret!.waitForSelector('.sidebar', { state: 'attached' });
  const page = `${site.url}/song?private`;
  const { itemId } = (await secret!.evaluate(
    (input) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:open-url', { input, background: false }),
    page,
  )) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), page)).toBe(true);
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.executeJavaScript('document.getElementById("a").play().then(() => true)', true), page);
  // Chromium has said the private tab sounds; the strip's read settles 120 ms after that, so 1.5 s is well past it.
  await expect.poll(async () => ((await bridge('state:get')) as { items: Record<string, { audible?: boolean }> }).items[itemId]?.audible, { timeout: 10_000 }).toBe(true);
  await mozel.chrome.waitForTimeout(1500);
  expect(await strip().isVisible()).toBe(false);
  expect(await bridge('media:now')).toBeNull();
  await menuCommand(mozel, 'Close Window');
});

