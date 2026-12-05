// A trackpad pinch: on a web page it is Chrome's visual zoom (the page is magnified, its layout
// and the zoom that ⌘+ / ⌘− set stay as they are); on a board it is the board's own zoom, about the fingers; Mozel's own
// chrome page never zooms. A real trackpad cannot be driven: the pinch is Chromium's own synthetic one
// (`Input.synthesizePinchGesture` from a mouse source, which is a touchpad pinch), sent through the same input pipeline.
import { expect, test, type CDPSession } from '@playwright/test';
import { launchMozel, menuCommand, startServer, typeAddress, type App } from './helpers.ts';

let mozel: App;
let server: { url: string; close: () => Promise<void> };

const body = '<div style="width:2400px;height:2400px;background:linear-gradient(135deg,#c33,#33c)"></div>';
const page = (title: string, meta = ''): string => `<!doctype html><html><head><meta charset="utf-8">${meta}<title>${title}</title></head><body style="margin:0">${body}</body></html>`;

test.beforeAll(async () => {
  server = await startServer({
    '/a': page('Pinch A'),
    '/b': page('Pinch B'),
    // A page that asks not to be scaled: Chrome on the desktop magnifies it anyway (the viewport tag is a phone's).
    '/fixed': page('Pinch fixed', '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">'),
  });
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

/** Opens an address in the active tab and waits until its page is there. */
const open = async (address: string, title: string): Promise<void> => {
  await typeAddress(mozel, address);
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), address)).toBe(true);
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right) .item.active')).toContainText(title);
};

/** Pinches the page at `address` by `scaleFactor` (above 1 in, below 1 out) and returns what it says of itself afterwards. */
const pinchPage = (address: string, scaleFactor: number): Promise<{ scale: number; zoom: number; width: number }> =>
  mozel.app.evaluate(async ({ webContents }, { url, scaleFactor }) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Input.synthesizePinchGesture', { x: 240, y: 200, scaleFactor, relativeSpeed: 800, gestureSourceType: 'mouse' });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const read = (await contents.executeJavaScript('({ scale: visualViewport.scale, width: innerWidth })')) as { scale: number; width: number };
    contents.debugger.detach();
    return { ...read, zoom: contents.getZoomFactor() };
  }, { url: address, scaleFactor });

const chromeScale = (): Promise<number> => mozel.chrome.evaluate(() => visualViewport!.scale);

test('a pinch on a web page magnifies it as Chrome does, without the page zoom; again after a navigation and on a page that asks not to be scaled', async () => {
  const a = `${server.url}/a`;
  await open(a, 'Pinch A');
  const layout = (await pinchPage(a, 1)).width;
  const pinched = await pinchPage(a, 2);
  expect(pinched.scale).toBeGreaterThan(1.8);
  // Visual zoom only: the page keeps its layout and the zoom ⌘+ sets.
  expect(pinched.zoom).toBe(1);
  expect(pinched.width).toBe(layout);
  expect(await chromeScale()).toBe(1);
  expect((await pinchPage(a, 0.25)).scale).toBe(1);

  // ⌘+ and ⌘0 are the page zoom still, and say so on the tab's state.
  await menuCommand(mozel, 'Zoom In');
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.getZoomFactor(), a)).toBeCloseTo(1.1, 5);
  await menuCommand(mozel, 'Actual Size');
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.getZoomFactor(), a)).toBe(1);

  // Another document, another origin: the limits are the contents', not the document's.
  const b = `${server.url.replace('127.0.0.1', 'localhost')}/b`;
  await open(b, 'Pinch B');
  expect((await pinchPage(b, 2)).scale).toBeGreaterThan(1.8);
  const fixed = `${server.url}/fixed`;
  await open(fixed, 'Pinch fixed');
  expect((await pinchPage(fixed, 2)).scale).toBeGreaterThan(1.8);
  expect(await chromeScale()).toBe(1);
});

test('a pinch on a board zooms the board about the fingers, never the chrome page; Zoom In, Zoom Out and Actual Size zoom the board', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Board');
  const view = chrome.locator('.board .board-view');
  await expect(view).toBeFocused();
  const words = chrome.locator('.board-zoom-words');
  const zoomOf = (): Promise<{ zoom: number; x: number; y: number }> =>
    chrome.evaluate(() => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.board-world')!).transform);
      return { zoom: matrix.a, x: matrix.e, y: matrix.f };
    });
  await expect(words).toHaveText('100%');

  // The menu's zoom (⌘+ / ⌘− / ⌘0) is the board's while a board is in front, in its buttons' steps.
  await menuCommand(mozel, 'Zoom In');
  await expect(words).toHaveText('125%');
  await menuCommand(mozel, 'Zoom Out');
  await menuCommand(mozel, 'Zoom Out');
  await expect(words).toHaveText('80%');
  await menuCommand(mozel, 'Actual Size');
  await expect(words).toHaveText('100%');
  expect((await zoomOf()).zoom).toBe(1);

  // The pinch: what was under the fingers is under them still.
  const box = (await view.boundingBox())!;
  const at = { x: Math.round(box.x + box.width / 2 + 120), y: Math.round(box.y + box.height / 2 - 60) };
  const before = await zoomOf();
  const boardPoint = (z: { zoom: number; x: number; y: number }) => ({ x: (at.x - box.x - z.x) / z.zoom, y: (at.y - box.y - z.y) / z.zoom });
  const cdp: CDPSession = await chrome.context().newCDPSession(chrome);
  await cdp.send('Input.synthesizePinchGesture', { x: at.x, y: at.y, scaleFactor: 2, relativeSpeed: 800, gestureSourceType: 'mouse' });
  await expect.poll(async () => (await zoomOf()).zoom).toBeGreaterThan(1.8);
  const after = await zoomOf();
  expect(after.zoom).toBeLessThanOrEqual(3);
  expect(boardPoint(after).x).toBeCloseTo(boardPoint(before).x, 0);
  expect(boardPoint(after).y).toBeCloseTo(boardPoint(before).y, 0);
  expect(await chromeScale()).toBe(1);
  await expect(words).toHaveText(`${Math.round(after.zoom * 100)}%`);

  // Out again, down to the board's own floor and no further; the chrome page still at 1.
  await cdp.send('Input.synthesizePinchGesture', { x: at.x, y: at.y, scaleFactor: 0.05, relativeSpeed: 1600, gestureSourceType: 'mouse' });
  await expect.poll(async () => (await zoomOf()).zoom).toBeCloseTo(0.2, 5);
  expect(await chromeScale()).toBe(1);
  await cdp.detach();
});

test('a pinch works in a private space too', async () => {
  await menuCommand(mozel, 'New Private Space');
  const a = `${server.url}/b`;
  await open(a, 'Pinch B');
  expect((await pinchPage(a, 2)).scale).toBeGreaterThan(1.8);
});
