// A video playing in a tab is seen to play on while a folded sidebar peeks out over it (the user, 2026-12-05: the
// pointer at the right edge brought the projects out and the video stopped). Under the sheet the page's view waits out
// of the window (a native view is drawn over the chrome page) and its picture stands in its pane: the page itself plays
// on and is never told it is hidden, but a still picture was a video that stopped, its sound going on. The picture now
// follows the page's frames for as long as the sheet is out. Read from the page itself (its own record of
// `visibilitychange`, `pause`, `document.hidden`), through main (Playwright sees the chrome page alone), and from the
// picture in the pane.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

const VIDEO = readFileSync(path.resolve(import.meta.dirname, 'fixtures/opaque.webm'));

const PAGE = `<!doctype html><title>Playing video</title><body style="margin:0;background:#123">
<video id="v" src="/opaque.webm" autoplay loop playsinline style="display:block;width:100%;height:80vh"></video>
<script>
window.__log = [];
const v = document.getElementById('v');
const note = (what) => window.__log.push({ what, hidden: document.hidden, state: document.visibilityState, t: Math.round(performance.now()) });
document.addEventListener('visibilitychange', () => note('visibilitychange'));
v.addEventListener('pause', () => note('pause'));
v.addEventListener('play', () => note('play'));
</script></body>`;

let mozel: App;
let server: http.Server;
let base = '';

const app = () => mozel.chrome.locator('.app');

/** What the test page says of itself now: its video, whether it is hidden, and what it noted since it loaded. */
const looks = () =>
  mozel.app.evaluate(async ({ webContents }, address) => {
    const contents = webContents.getAllWebContents().find((one) => !one.isDestroyed() && one.getURL() === address);
    if (!contents) return null;
    return (await contents.executeJavaScript(
      `({ paused: document.getElementById('v').paused, time: document.getElementById('v').currentTime, hidden: document.hidden, state: document.visibilityState, log: window.__log })`,
    )) as { paused: boolean; time: number; hidden: boolean; state: string; log: Array<{ what: string; hidden: boolean; state: string; t: number }> };
  }, `${base}/`);

/** Plays on: not paused, its time moves, and nothing in it was ever hidden or paused since `from` entries of its log. */
const playsOn = async (from: number, why: string) => {
  const a = (await looks())!;
  await mozel.chrome.waitForTimeout(600);
  const b = (await looks())!;
  const since = b.log.slice(from);
  expect(b.paused, `${why}: paused (${JSON.stringify(since)})`).toBe(false);
  expect(b.hidden, `${why}: document.hidden (${JSON.stringify(since)})`).toBe(false);
  // (The fixture loops every 2 s: a time that went back went round.)
  expect(b.time !== a.time, `${why}: currentTime ${a.time} then ${b.time}`).toBe(true);
  expect(since.filter((one) => one.what !== 'play'), `${why}: what the page noted`).toEqual([]);
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname === '/opaque.webm') {
      res.writeHead(200, { 'Content-Type': 'video/webm' });
      res.end(VIDEO);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', '--autoplay-policy=no-user-gesture-required'] });
  await mozel.chrome.evaluate((u) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url: u }), `${base}/`);
  // Main has seen the video play (`video` on its item), and the page says it plays.
  await expect
    .poll(
      async () => {
        const snap = (await mozel.chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('state:get'))) as { items: Record<string, { kind: string; url?: string; video?: boolean }> };
        return Object.values(snap.items).some((item) => item.kind === 'web' && item.url === `${base}/` && item.video === true);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await expect.poll(async () => (await looks())?.paused).toBe(false);
  if (!(await app().evaluate((el) => el.classList.contains('sidebar-hidden')))) await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/\bsidebar-hidden\b/);
  if (!(await app().evaluate((el) => el.classList.contains('projects-hidden')))) await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(app()).toHaveClass(/\bprojects-hidden\b/);
});

test.afterAll(async () => {
  await mozel?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

for (const side of ['right', 'left'] as const) {
  test(`the ${side} sidebar peeking out over a playing video leaves it playing and visible, and it plays on when the sheet goes`, async () => {
    const { chrome } = mozel;
    const peeking = side === 'right' ? /\bprojects-peeking\b/ : /\bpeeking\b/;
    const sheet = side === 'right' ? '.sidebar-right' : '.sidebar:not(.sidebar-right)';
    const width = await chrome.evaluate(() => innerWidth);
    await chrome.mouse.move(width / 2, 300);
    await chrome.waitForTimeout(500);
    await playsOn(0, 'before');
    const from = (await looks())!.log.length;
    await chrome.mouse.move(side === 'right' ? width - 2 : 2, 300, { steps: 5 });
    await expect(app()).toHaveClass(peeking);
    await expect.poll(() => chrome.evaluate((sel) => Number(getComputedStyle(document.querySelector(sel)!).opacity), sheet)).toBe(1);
    // Out for a while, as a person reads the sheet: what stands in the page's pane is its picture, and it moves.
    await expect(chrome.locator('.pane .glide-pic')).toHaveCount(1);
    const seen = new Set<string>();
    for (let i = 0; i < 15; i += 1) {
      seen.add(await chrome.locator('.pane .glide-pic').evaluate((img: HTMLImageElement) => `${img.src.length}:${img.src.slice(-96)}`));
      await chrome.waitForTimeout(100);
    }
    expect(seen.size, 'pictures of the page seen in its pane in 1.5 s').toBeGreaterThanOrEqual(8);
    await playsOn(from, 'under the sheet');
    await chrome.mouse.move(width / 2, 320, { steps: 5 });
    await expect(app()).not.toHaveClass(peeking);
    await chrome.waitForTimeout(500);
    await playsOn(from, 'after the sheet');
  });
}
