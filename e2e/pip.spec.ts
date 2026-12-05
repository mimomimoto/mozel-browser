// Picture in picture: a page's video goes into a small window of its own
// and comes back. The pages are served here; their video is drawn on a canvas, so nothing is
// fetched and nothing sounds (a tab is told to be "audible" by the test where that matters).
// The small window is Chromium's own and is not looked at: what is tested is what the page says
// (its video is out, or not) and what Mozel shows.
import http from 'node:http';
import { expect, test, type Locator } from '@playwright/test';
import { launchMozel, menuCommand, namedKeys, type App } from './helpers.ts';

let mozel: App;
let site: { url: string; close: () => Promise<void> };
let other: { url: string; close: () => Promise<void> };

const VIDEO = (muted: boolean): string => `<canvas id="c" width="640" height="360" hidden></canvas>
<video id="v" width="640" height="360" ${muted ? 'muted' : ''} playsinline></video>
<script>
  const c = document.getElementById('c');
  const g = c.getContext('2d');
  let n = 0;
  setInterval(() => { g.fillStyle = 'hsl(' + (n++ % 360) + ' 60% 40%)'; g.fillRect(0, 0, 640, 360); }, 50);
  const v = document.getElementById('v');
  v.srcObject = c.captureStream(20);
</script>`;

function serve(pages: (url: string) => Record<string, string>): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const address = server.address();
      const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
      const body = pages(base)[new URL(req.url ?? '/', base).pathname];
      res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body ?? 'not found');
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
const items = async (): Promise<Record<string, { kind: string; url?: string; video?: boolean; pip?: boolean; audible?: boolean }>> =>
  ((await bridge('state:get')) as { items: Record<string, { kind: string; url?: string; video?: boolean; pip?: boolean; audible?: boolean }> }).items;
/** The address of the tab in front, without the server's part. */
const active = async (): Promise<string | null> => {
  const state = (await bridge('state:get')) as { spaces: Array<{ id: string; activeItemId: string | null }>; activeSpaceId: string; items: Record<string, { url?: string }> };
  const id = state.spaces.find((space) => space.id === state.activeSpaceId)?.activeItemId;
  return id ? (state.items[id]?.url ?? '').replace(site.url, '') : null;
};
/** Opens a page in a tab in front, waits until the page is there, and returns the tab's id. */
const openTab = async (url: string): Promise<string> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect
    .poll(() => mozel.app.evaluate(({ webContents }, page) => webContents.getAllWebContents().some((candidate) => candidate.getURL() === page && !candidate.isLoading()), url))
    .toBe(true);
  return itemId;
};
/** Runs script in the frame of a tab whose address begins with `frameUrl` (the page itself, or a frame in it), as a click in it would. */
const inFrame = (pageUrl: string, frameUrl: string, code: string): Promise<unknown> =>
  mozel.app.evaluate(
    async ({ webContents }, [page, frame, script]) => {
      const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === page);
      if (!contents) throw new Error(`no page ${page}`);
      const target = contents.mainFrame.framesInSubtree.find((candidate) => candidate.url.startsWith(frame));
      if (!target) throw new Error(`no frame ${frame}`);
      return target.executeJavaScript(script, true);
    },
    [pageUrl, frameUrl, code] as const,
  );
const play = (pageUrl: string, frameUrl = pageUrl): Promise<unknown> => inFrame(pageUrl, frameUrl, 'document.getElementById("v").play().then(() => true)');
const pause = (pageUrl: string, frameUrl = pageUrl): Promise<unknown> => inFrame(pageUrl, frameUrl, 'document.getElementById("v").pause()');
const out = (pageUrl: string, frameUrl = pageUrl): Promise<unknown> => inFrame(pageUrl, frameUrl, 'document.pictureInPictureElement !== null');
/** The page's chip for its video, in the bar of its pane. */
const chip = (): Locator => mozel.chrome.locator('.pane-header .chip[title="Picture in picture"], .pane-header .chip[title="Back into the page"]');
/** Stands in for sound: Chromium tells Mozel a tab is audible only when something really sounds. */
const audible = (pageUrl: string, on: boolean): Promise<void> =>
  mozel.app.evaluate(
    ({ webContents }, [page, value]) => {
      webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL() === page)!
        .emit('audio-state-changed', { audible: value });
    },
    [pageUrl, on] as const,
  );

test.beforeAll(async () => {
  other = await serve(() => ({ '/player': `<!doctype html><title>Player</title><body style="margin:0">${VIDEO(false)}</body>` }));
  site = await serve(() => ({
    '/video': `<!doctype html><title>Video page</title><body><h1>Video</h1>${VIDEO(false)}</body>`,
    '/muted': `<!doctype html><title>Muted video</title><body><h1>Muted</h1>${VIDEO(true)}</body>`,
    '/text': '<!doctype html><title>Words only</title><body><h1>No video here</h1></body>',
    '/embed': `<!doctype html><title>Embedded</title><body><h1>A player from elsewhere</h1><iframe src="${other.url}/player" width="660" height="380" allow="picture-in-picture"></iframe></body>`,
  }));
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

// Each test leaves no tab behind: a video that still played in one would take part in the next (there is one window for all).
test.afterEach(async () => {
  for (const [id, item] of Object.entries(await items())) {
    if (item.kind === 'web' && (item.url ?? '').startsWith('http://127.0.0.1')) await bridge('item:close', { itemId: id });
  }
  await expect.poll(async () => Object.values(await items()).filter((item) => item.kind === 'web' && (item.url ?? '').startsWith('http://127.0.0.1')).length).toBe(0);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await site.close();
  await other.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a video that plays can go into its own window and come back, from the control beside the address and from the menu bar', async () => {
  const { chrome } = mozel;
  const url = `${site.url}/video`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  // Nothing plays yet: no control.
  await expect(chip()).toHaveCount(0);
  await play(url);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  expect((await items())[id]).toMatchObject({ video: true, pip: false });
  expect(await namedKeys(chrome)).toEqual([]);

  await chip().click();
  await expect.poll(() => out(url)).toBe(true);
  await expect(chip()).toHaveAttribute('title', 'Back into the page');
  await expect(chip()).toHaveClass(/on/);
  expect((await items())[id]).toMatchObject({ pip: true });
  await chip().click();
  await expect.poll(() => out(url)).toBe(false);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');

  // The command of the menu bar does the same for the tab in front.
  await menuCommand(mozel, 'Picture in Picture');
  await expect.poll(() => out(url)).toBe(true);
  await menuCommand(mozel, 'Picture in Picture');
  await expect.poll(() => out(url)).toBe(false);
  // Paused, the control goes; the command still takes the video that is there.
  await pause(url);
  await expect(chip()).toHaveCount(0);
  await menuCommand(mozel, 'Picture in Picture');
  await expect.poll(() => out(url)).toBe(true);
  await menuCommand(mozel, 'Picture in Picture');
  await expect.poll(() => out(url)).toBe(false);
});

test('a page without a video says so; a video in a frame of another site goes out like any other', async () => {
  const { chrome } = mozel;
  await openTab(`${site.url}/text`);
  await expect(chip()).toHaveCount(0);
  await menuCommand(mozel, 'Picture in Picture');
  await expect(chrome.locator('.toast', { hasText: 'No video on this page' })).toBeVisible();

  const url = `${site.url}/embed`;
  const frame = `${other.url}/player`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  await expect.poll(() => inFrame(url, frame, 'document.getElementById("v").readyState >= 0').catch(() => false)).toBe(true);
  await play(url, frame);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await chip().click();
  await expect.poll(() => out(url, frame)).toBe(true);
  expect(await out(url, url)).toBe(false);
  await expect(chip()).toHaveClass(/on/);
  await chip().click();
  await expect.poll(() => out(url, frame)).toBe(false);
});

test('a tab that is left while its video plays with sound sends the video out, and takes it back when it is in front again', async () => {
  const url = `${site.url}/video?leave`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  await play(url);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await audible(url, true);
  await expect.poll(async () => (await items())[id]?.audible).toBe(true);
  // Another tab comes to the front.
  const elsewhere = await openTab(`${site.url}/text?elsewhere`);
  await expect.poll(() => out(url)).toBe(true);
  expect((await items())[id]).toMatchObject({ pip: true });
  // It goes on playing in its window.
  const before = (await inFrame(url, url, 'document.getElementById("v").currentTime')) as number;
  await expect.poll(async () => ((await inFrame(url, url, 'document.getElementById("v").currentTime')) as number) > before).toBe(true);
  // Back to the tab: the video is in the page again.
  await bridge('item:activate', { itemId: id });
  await expect.poll(() => out(url)).toBe(false);
  expect((await items())[id]).toMatchObject({ pip: false });

  // Put out by hand, it stays out when the tab comes back: that was the user's choice.
  await chip().click();
  await expect.poll(() => out(url)).toBe(true);
  await bridge('item:activate', { itemId: elsewhere });
  await bridge('item:activate', { itemId: id });
  await mozel.chrome.waitForTimeout(600);
  expect(await out(url)).toBe(true);
  await chip().click();
  await expect.poll(() => out(url)).toBe(false);
});

test('a video without sound stays in its tab, and so does every video when Settings say so', async () => {
  // Muted (an advert, a clip that plays by itself): the tab is audible to no one.
  const muted = `${site.url}/muted`;
  const mutedId = await openTab(muted);
  await expect.poll(async () => (await items())[mutedId]?.url).toBe(muted);
  await play(muted);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await audible(muted, true);
  const elsewhere = await openTab(`${site.url}/text?quiet`);
  await mozel.chrome.waitForTimeout(700);
  expect(await out(muted)).toBe(false);

  // With sound, but the setting is off.
  await bridge('settings:set', { autoPip: false });
  const url = `${site.url}/video?off`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  await play(url);
  await audible(url, true);
  await expect.poll(async () => (await items())[id]?.audible).toBe(true);
  await bridge('item:activate', { itemId: elsewhere });
  await mozel.chrome.waitForTimeout(700);
  expect(await out(url)).toBe(false);
  await bridge('settings:set', { autoPip: true });
});

test('when the video’s window sends the user back to its tab, the tab comes to the front; closed, it does not', async () => {
  const url = `${site.url}/video?back`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  await play(url);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await chip().click();
  await expect.poll(() => out(url)).toBe(true);
  const elsewhere = await openTab(`${site.url}/text?back`);
  expect(await active()).toBe('/text?back');
  // "Back to tab" in the window: the video is in the page again and goes on playing.
  await inFrame(url, url, 'document.exitPictureInPicture().then(() => true)');
  await expect.poll(async () => (await items())[id]?.pip, { timeout: 5000 }).toBe(false);
  await expect.poll(active).toBe('/video?back');

  // The window's close button stops the video: the tab stays where it is.
  await chip().click();
  await expect.poll(() => out(url)).toBe(true);
  await bridge('item:activate', { itemId: elsewhere });
  await inFrame(url, url, 'document.getElementById("v").pause(); document.exitPictureInPicture().then(() => true)');
  await expect.poll(async () => (await items())[id]?.pip, { timeout: 5000 }).toBe(false);
  await mozel.chrome.waitForTimeout(400);
  expect(await active()).toBe('/text?back');
});

test('the menu of a video offers it, for the video that was pointed at', async () => {
  const url = `${site.url}/video?menu`;
  const id = await openTab(url);
  await expect.poll(async () => (await items())[id]?.url).toBe(url);
  await play(url);
  // The native menu is not opened: what it would hold is kept, to be read and chosen from.
  await mozel.app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  const place = (await inFrame(url, url, '(() => { const r = document.getElementById("v").getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; })()')) as [number, number];
  await mozel.app.evaluate(
    ({ webContents }, [page, x, y]) => {
      const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === page)!;
      contents.sendInputEvent({ type: 'mouseDown', button: 'right', x, y, clickCount: 1 });
      contents.sendInputEvent({ type: 'mouseUp', button: 'right', x, y, clickCount: 1 });
    },
    [url, place[0], place[1]] as const,
  );
  const labels = (): Promise<string[]> => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((entry) => entry.label));
  await expect.poll(labels).toContain('Picture in Picture');
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu: Electron.Menu }).__menu.items.find((candidate) => candidate.label === 'Picture in Picture')!;
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(() => out(url)).toBe(true);
  await expect.poll(async () => (await items())[id]?.pip).toBe(true);
  await chip().click();
  await expect.poll(() => out(url)).toBe(false);
});

test('there is one window for all: another tab’s video takes it, and the first tab stays where it is', async () => {
  const first = `${site.url}/video?first`;
  const second = `${site.url}/video?second`;
  const a = await openTab(first);
  await play(first);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await chip().click();
  await expect.poll(() => out(first)).toBe(true);
  const b = await openTab(second);
  await play(second);
  await expect(chip()).toHaveAttribute('title', 'Picture in picture');
  await chip().click();
  await expect.poll(() => out(second)).toBe(true);
  // The first video is back in its page and goes on playing; nobody asked to go back to its tab.
  expect(await out(first)).toBe(false);
  await expect.poll(async () => (await items())[a]?.pip).toBe(false);
  expect((await items())[b]).toMatchObject({ pip: true });
  await mozel.chrome.waitForTimeout(1200);
  expect(await active()).toBe('/video?second');
  await chip().click();
  await expect.poll(() => out(second)).toBe(false);

  // Sent out by the page's own button, Mozel's control takes it back all the same.
  await inFrame(second, second, 'document.getElementById("v").requestPictureInPicture().then(() => true)');
  await expect.poll(() => out(second)).toBe(true);
  await menuCommand(mozel, 'Picture in Picture');
  await expect.poll(() => out(second)).toBe(false);
});
