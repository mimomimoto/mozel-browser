// A sidebar folded or unfolded over a busy page. A glide covers the page, inside its own document, with its picture
// while it takes its new size. Main waits 400 ms for that cover; on a page with a busy main thread the script runs later,
// so the cover could go up after main had given up on it and stay over the page (which then looked frozen) until the
// next glide. It must never outlast the glide.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  // A page that keeps its main thread busy 700 ms of every 900 (as a heavy site does while it loads).
  server = await startServer({ '/': '<title>Busy</title><body style="background:#3b6;height:4000px"><h1>A busy page</h1><script>setInterval(() => { const end = Date.now() + 700; while (Date.now() < end) {} }, 900);</script></body>' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  await mozel?.close();
  await server?.close();
});

test('no cover is left over a busy page after a sidebar glides', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  await chrome.evaluate((url) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('item:create', { kind: 'web', url }), `${server.url}/`);
  await chrome.waitForTimeout(2500);
  const covers = () =>
    mozel.app.evaluate(async ({ webContents }) => {
      let n = 0;
      for (const wc of webContents.getAllWebContents()) {
        if (!wc.getURL().startsWith('http://127.0.0.1')) continue;
        n += (await wc.executeJavaScript('document.querySelectorAll("mozel-glide-cover").length').catch(() => 0)) as number;
      }
      return n;
    });
  for (let round = 0; round < 6; round += 1) {
    await menuCommand(mozel, round % 2 === 0 ? 'Fold or Unfold Sidebar' : 'Fold or Unfold Projects');
    // A glide and its cover's fade are over in well under a second, however busy the page.
    await chrome.waitForTimeout(1200);
    await expect.poll(covers, { timeout: 4000, message: `round ${round}` }).toBe(0);
  }
});
