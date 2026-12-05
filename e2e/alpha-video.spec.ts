// Whatever a page in a tab draws, the clear window's glass holds still. A frame that Chromium cannot hand to macOS part
// by part is composed into one picture; in a window made opaque and turned clear afterwards, that picture is never
// cleared, and the sidebars' translucent glass piles up over the last frames (brighter, nothing of the desktop through
// it, jumping frame by frame). Pages that do it: a video with alpha, a video under a rotation or a 3D transform, a page
// with many layers of its own, a frosted bar (`backdrop-filter`). The window is made transparent from the start
// (shared/clear-window.ts), and the pages keep their own styles. Photographed here: the window of this test alone
// (`screencapture -l<id>`), with a patterned window of the test's own behind it, so that what shows through is known.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

const ALPHA = readFileSync(path.resolve(import.meta.dirname, 'fixtures/alpha.webm'));
const OPAQUE = readFileSync(path.resolve(import.meta.dirname, 'fixtures/opaque.webm'));

let mozel: App;
let server: http.Server;
let base = '';
let other = '';

const video = (src: string, style = '') => `<video id="v" src="${src}" autoplay loop muted playsinline style="display:block;width:640px;height:360px;${style}"></video>`;
/** One page per suspect, each with nothing else of note; all but the first two play an opaque video, so that they draw all the time. */
const PAGES: Record<string, string> = {
  '/plain': video('/opaque.webm'),
  '/alpha': video('/alpha.webm'),
  '/rotate': `<div style="padding:40px">${video('/opaque.webm', 'transform:rotate(3deg)')}</div>`,
  '/3d': `<div style="perspective:800px;padding:40px">${video('/opaque.webm', 'transform:rotateY(20deg)')}</div>`,
  '/layers': `${video('/opaque.webm')}<div style="display:flex;flex-wrap:wrap;width:640px">${Array.from({ length: 200 }, (_, i) => `<div style="width:30px;height:30px;margin:1px;background:hsl(${i * 7},60%,60%);will-change:transform"></div>`).join('')}</div>`,
  // A bar of frosted glass over the video, as many sites have; its own rule says "important".
  '/frosted': `<div style="position:relative;width:640px">${video('/opaque.webm')}<div id="bar" style="position:absolute;left:0;right:0;top:0;height:56px;background:rgba(255,255,255,.5);backdrop-filter:blur(12px) !important"></div></div>`,
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname === '/alpha.webm' || url.pathname === '/opaque.webm') {
      res.writeHead(200, { 'Content-Type': 'video/webm' });
      res.end(url.pathname === '/alpha.webm' ? ALPHA : OPAQUE);
      return;
    }
    // A frame of another site (`localhost` beside `127.0.0.1`) with the video with alpha.
    const body = url.pathname === '/frame' ? `<iframe src="${other}/alpha" style="border:0;width:700px;height:400px"></iframe>` : (PAGES[url.pathname] ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Glass</title><style>body{margin:0;background:#fff}</style><body>${body}</body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  base = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', '--autoplay-policy=no-user-gesture-required'] });
  if (process.platform !== 'darwin') return;
  // A patterned window of the test's own behind Mozel's, the same size and place.
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const back = new BrowserWindow({ ...win.getBounds(), show: false, frame: false, title: 'alpha-backdrop', backgroundColor: '#333' });
    const html = '<body style="margin:0;background:repeating-linear-gradient(45deg,#e33 0 40px,#3a3 40px 80px,#33e 80px 120px,#ee3 120px 160px)"></body>';
    void back.loadURL('data:text/html,' + encodeURIComponent(html));
    back.showInactive();
    win.moveTop();
    win.focus();
  });
  // One tab, taken from page to page: the sidebar keeps one row, so that its brightness is comparable from page to page.
  await mozel.chrome.evaluate((address) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url: address }), `${base}/plain`);
});

test.afterAll(async () => {
  await mozel?.close();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

/** Runs code in the page of the test's tab (in its frame at `frameUrl`, when given). */
function inPage<T>(code: string, frameUrl?: string): Promise<T> {
  return mozel.app.evaluate(
    async ({ BaseWindow }, [where, script, frame]) => {
      for (const win of BaseWindow.getAllWindows()) {
        for (const child of win.contentView.children as Array<{ webContents?: Electron.WebContents }>) {
          const contents = child.webContents;
          if (!contents || contents.isDestroyed() || !contents.getURL().startsWith(where)) continue;
          const target = frame ? contents.mainFrame.framesInSubtree.find((one) => one.url === frame) : contents.mainFrame;
          return target ? await target.executeJavaScript(script) : null;
        }
      }
      return null;
    },
    [base, code, frameUrl ?? ''] as const,
  ) as Promise<T>;
}

/** The test's tab goes to `pathname`, and its video (in the frame at `frameUrl`, when given) plays. */
async function show(pathname: string, frameUrl?: string): Promise<void> {
  await mozel.app.evaluate(async ({ BaseWindow }, [from, to]) => {
    for (const win of BaseWindow.getAllWindows())
      for (const child of win.contentView.children as Array<{ webContents?: Electron.WebContents }>)
        if (child.webContents && !child.webContents.isDestroyed() && child.webContents.getURL().startsWith(from)) return void (await child.webContents.loadURL(to).catch(() => undefined));
  }, [base, `${base}${pathname}`] as const);
  await expect.poll(() => inPage<number>("document.getElementById('v')?.currentTime ?? 0", frameUrl), { timeout: 20_000 }).toBeGreaterThan(0.3);
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

/** The brightness of the left sidebar's tab list in each of `count` captures of the chrome window (by its id, nothing else). */
async function sidebarBrightness(count: number): Promise<number[]> {
  const id = await mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'));
    return win ? Number(win.getMediaSourceId().split(':')[1]) : 0;
  });
  expect(id).toBeGreaterThan(0);
  const files: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const file = test.info().outputPath(`frame-${String(files.length).padStart(2, '0')}-${Date.now()}.png`);
    execFileSync('screencapture', ['-x', '-o', `-l${id}`, file]);
    files.push(file);
  }
  return mozel.app.evaluate(({ nativeImage }, paths) => {
    return paths.map((file) => {
      const image = nativeImage.createFromPath(file);
      const { width, height } = image.getSize();
      const bitmap = image.toBitmap(); // BGRA
      let sum = 0;
      let n = 0;
      // The tab list: the left sidebar, below its head and above its foot.
      for (let y = Math.round(height * 0.15); y < height * 0.85; y += 6) {
        for (let x = Math.round(width * 0.02); x < width * 0.14; x += 6) {
          const at = (y * width + x) * 4;
          sum += 0.0722 * bitmap[at]! + 0.7152 * bitmap[at + 1]! + 0.2126 * bitmap[at + 2]!;
          n += 1;
        }
      }
      return sum / n;
    });
  }, files);
}

const jumps = (values: number[]) => values.slice(1).filter((value, i) => Math.abs(value - values[i]!) > 2).length;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const listed = (values: number[]) => values.map((v) => v.toFixed(1)).join(' ');

/** The glass at rest: the sidebar's brightness with a page that hands macOS its video as a layer of its own. */
let rest = 0;
async function holdsStill(what: string): Promise<void> {
  const values = await sidebarBrightness(40);
  expect(jumps(values), `${what}: the left sidebar's brightness in 40 captures: ${listed(values)}`).toBe(0);
  // Not brighter either: a picture that piled up for good stands still at its brightest.
  expect(Math.abs(mean(values) - rest), `${what}: ${listed(values)} against ${rest.toFixed(1)} at rest`).toBeLessThan(3);
}

test.describe('the clear window', () => {
  test.skip(process.platform !== 'darwin', 'the clear window and the capture of one window are macOS');

  test('a video under a rotation or a 3D transform, and a page with many layers, leave the glass still', async () => {
    test.setTimeout(180_000);
    await show('/plain');
    rest = mean(await sidebarBrightness(10));
    expect(rest).toBeGreaterThan(0);
    for (const page of ['/rotate', '/3d', '/layers']) {
      await show(page);
      await holdsStill(page);
    }
  });

  test('a video with alpha plays with no style of Mozel\'s, in the page and in a frame of another site, and the glass holds still', async () => {
    test.setTimeout(150_000);
    if (rest === 0) {
      await show('/plain');
      rest = mean(await sidebarBrightness(10));
    }
    await show('/alpha');
    // The page's video is as the page made it: no filter of Mozel's.
    expect(await inPage<string>("getComputedStyle(document.getElementById('v')).filter")).toBe('none');
    await holdsStill('a video with alpha');
    const inner = `${other}/alpha`;
    await show('/frame', inner);
    expect(await inPage<string>("getComputedStyle(document.getElementById('v')).filter", inner)).toBe('none');
    await holdsStill('a video with alpha in a frame of another site');
  });

  test('a page keeps its own frosted glass, and the glass holds still while it plays under it', async () => {
    test.setTimeout(120_000);
    if (rest === 0) {
      await show('/plain');
      rest = mean(await sidebarBrightness(10));
    }
    await show('/frosted');
    expect(await inPage<string>("getComputedStyle(document.getElementById('bar')).backdropFilter")).toBe('blur(12px)');
    await holdsStill('a frosted bar over a video');
  });
});
