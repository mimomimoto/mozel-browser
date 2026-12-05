// What the sidebar says of a page by itself, and when: a tab shows as "loading" while the page itself is on its way,
// not a frame inside it, so pages that keep loading frames (a sign-in frame, an embed, an ad) do not make the tab's
// row, the address field and the page's bar blink at every one. The pages here are on this
// machine: one that loads a frame every moment, one whose frame is held, one that comes slowly.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const item = async (itemId: string) => ((await bridge('state:get')) as { items: Record<string, { title: string; loading: boolean }> }).items[itemId]!;
/** Asked of the page that shows an address, from the main process. */
const inPage = (address: string, code: string) =>
  mozel.app.evaluate(({ webContents }, [url, script]) => webContents.getAllWebContents().find((c) => c.getURL() === url)?.executeJavaScript(script, true) ?? null, [address, code] as const);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    const send = (body: string, after = 0): void => void setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body), after);
    if (pathname === '/frames')
      return send(`<!doctype html><title>Frames come and go</title><h1>Frames</h1><script>
        window.loaded = 0;
        addEventListener('load', () => setInterval(() => {
          const frame = document.createElement('iframe');
          frame.src = '/frame?' + Date.now();
          frame.addEventListener('load', () => { window.loaded += 1; setTimeout(() => frame.remove(), 150); });
          document.body.append(frame);
        }, 350));
      </script>`);
    if (pathname === '/frame') return send('<!doctype html><title>frame</title><p>frame</p>', 80);
    if (pathname === '/host')
      return send(`<!doctype html><title>Holds a frame</title><h1>Host</h1><script>
        window.held = false;
        addEventListener('load', () => setTimeout(() => { const frame = document.createElement('iframe'); frame.src = '/held'; document.body.append(frame); window.held = true; }, 200));
      </script>`);
    if (pathname === '/held') return send('<!doctype html><title>held</title><p>held</p>', 6000);
    if (pathname === '/slow') return send('<!doctype html><title>Slow page</title><p>slow</p>', 1200);
    if (pathname === '/links')
      return send(
        `<!doctype html><title>Links</title><body style="margin:0"><a id="link" href="/target" style="position:fixed;left:0;top:0;width:24px;height:24px;overflow:hidden">A</a><a id="other" href="/other" style="position:fixed;left:0;top:40px;width:24px;height:24px;overflow:hidden">B</a><p style="margin:120px">a page</p><script>addEventListener('load', () => document.getElementById('link').focus());</script>`,
      );
    if (pathname === '/titles') return send(`<!doctype html><title>Title 0</title><p>titles</p><script>let n = 0; setInterval(() => { document.title = 'Title ' + (++n % 10); }, 250);</script>`);
    res.writeHead(404).end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a frame that loads inside a page is not the page loading: the row, the address field and the page\'s bar stay as they are', async () => {
  const { chrome } = mozel;
  const { itemId } = (await bridge('item:create', { kind: 'web', url: `${base}/frames` })) as { itemId: string };
  await expect(chrome.locator('.list .item', { hasText: 'Frames come and go' })).toBeVisible();
  await expect.poll(async () => (await item(itemId)).loading).toBe(false);
  // From here on: every moment in which something says "loading", and every time the rows are made anew.
  await chrome.evaluate(() => {
    const seen = { loading: 0, rows: 0 };
    (window as unknown as { seen: typeof seen }).seen = seen;
    new MutationObserver((records) => {
      if (document.querySelector('.item.loading, .loading-bar.on, .pane-nav button[data-does="stop"], .pane-address .lead.loading')) seen.loading += 1;
      for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement && node.classList.contains('item')) seen.rows += 1;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-does'] });
  });
  const before = (await inPage(`${base}/frames`, 'window.loaded')) as number;
  await expect.poll(async () => ((await inPage(`${base}/frames`, 'window.loaded')) as number) - before, { timeout: 15_000 }).toBeGreaterThanOrEqual(5);
  expect(await chrome.evaluate(() => (window as unknown as { seen: { loading: number; rows: number } }).seen)).toEqual({ loading: 0, rows: 0 });
  expect((await item(itemId)).loading).toBe(false);
  await expect(chrome.locator('.stage-bar .pane-nav button').last()).toHaveAttribute('title', 'Reload');
});

test('the page itself on its way shows as loading, also when it sets off while a frame inside it loads', async () => {
  const { chrome } = mozel;
  const { itemId } = (await bridge('item:create', { kind: 'web', url: `${base}/host` })) as { itemId: string };
  await expect(chrome.locator('.list .item', { hasText: 'Holds a frame' })).toBeVisible();
  // The page is there, and a frame inside it is on its way for seconds (asked at once, not waited for: a wait
  // would outlast the frame): the tab is not loading.
  await expect.poll(() => inPage(`${base}/host`, 'window.held')).toBe(true);
  await chrome.waitForTimeout(600);
  expect(await inPage(`${base}/host`, `performance.getEntriesByType('resource').some((entry) => entry.name.endsWith('/held'))`)).toBe(false);
  expect((await item(itemId)).loading).toBe(false);
  expect(await chrome.locator('.list .item.loading').count()).toBe(0);
  // Now the page goes elsewhere, while that frame still loads: the tab says so, and the bar offers to stop.
  await mozel.app.evaluate(({ webContents }, [from, to]) => void webContents.getAllWebContents().find((c) => c.getURL() === from)!.loadURL(to), [`${base}/host`, `${base}/slow`] as const);
  await expect.poll(async () => (await item(itemId)).loading).toBe(true);
  await expect(chrome.locator('.list .item.loading')).toHaveCount(1);
  await expect(chrome.locator('.stage-bar .pane-nav button').last()).toHaveAttribute('title', 'Stop');
  // And when it is there, no more.
  await expect(chrome.locator('.list .item', { hasText: 'Slow page' })).toBeVisible();
  await expect.poll(async () => (await item(itemId)).loading).toBe(false);
  await expect(chrome.locator('.stage-bar .pane-nav button').last()).toHaveAttribute('title', 'Reload');
});

test('the rows are drawn again whenever a tab changes; what the resting pointer is on does not blink for it, and a page brings up no preview', async () => {
  const { chrome } = mozel;
  // A page in front that changes its title four times a second: every change draws the rows again.
  await bridge('item:create', { kind: 'web', url: `${base}/titles` });
  await expect(chrome.locator('.list .item.active', { hasText: /^Title \d$/ })).toBeVisible();
  // The pointer comes to rest on another tab's row.
  const place = await chrome.evaluate(() => {
    const row = [...document.querySelectorAll<HTMLElement>('.list .item')].find((el) => el.textContent?.includes('Frames come and go'))!;
    const rect = row.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await chrome.mouse.move(place.x - 40, place.y - 2, { steps: 3 });
  await chrome.mouse.move(place.x, place.y, { steps: 3 });
  // No preview comes up for a page, however long the pointer rests.
  await chrome.waitForTimeout(900);
  await expect(chrome.locator('.tab-preview')).toHaveCount(0);
  // At every frame of two seconds: the row has its hovered ground and its close button in full, nothing in between.
  const seen = await chrome.evaluate(
    () =>
      new Promise<{ frames: number; rowsMade: number; grounds: string[]; closes: string[]; previews: number[] }>((resolve) => {
        const out = { frames: 0, rowsMade: 0, grounds: new Set<string>(), closes: new Set<string>(), previews: new Set<number>() };
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement && node.classList.contains('item')) out.rowsMade += 1;
        }).observe(document.querySelector('.sidebar')!, { subtree: true, childList: true });
        const started = performance.now();
        const tick = (): void => {
          const row = [...document.querySelectorAll<HTMLElement>('.list .item')].find((el) => el.textContent?.includes('Frames come and go'));
          out.frames += 1;
          out.grounds.add(row ? getComputedStyle(row).backgroundColor : 'no row');
          out.closes.add(row ? getComputedStyle(row.querySelector('.close')!).opacity : 'no row');
          out.previews.add(document.querySelectorAll('.tab-preview').length);
          if (performance.now() - started < 2000) requestAnimationFrame(tick);
          else resolve({ frames: out.frames, rowsMade: out.rowsMade, grounds: [...out.grounds], closes: [...out.closes], previews: [...out.previews] });
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(seen.frames).toBeGreaterThan(30);
  expect(seen.rowsMade).toBeGreaterThan(8);
  expect(seen.grounds).toHaveLength(1);
  expect(seen.closes).toEqual(['1']);
  expect(seen.previews).toEqual([0]);
  await chrome.mouse.move(700, 500, { steps: 4 });
});

test('the foot of the sidebar names the link the pointer is on: not one that merely has the keyboard, wherever the pointer is', async () => {
  const { chrome } = mozel;
  const status = chrome.locator('.status-url');
  // A page that gives one of its links the keyboard as it loads (as a page may when it is shown again: the link must not
  // be named at the foot of the sidebar). The link is a small one in the corner: the real pointer may rest anywhere over
  // a test's window.
  await bridge('item:create', { kind: 'web', url: `${base}/links` });
  await expect(chrome.locator('.list .item', { hasText: 'Links' })).toBeVisible();
  await expect.poll(() => inPage(`${base}/links`, 'document.activeElement && document.activeElement.id')).toBe('link');
  await chrome.waitForTimeout(400);
  await expect(status).toHaveText('');
  await expect(status).not.toHaveClass(/\bon\b/);
  const pointer = (type: 'mouseMove' | 'mouseLeave', x: number, y: number) =>
    mozel.app.evaluate(({ webContents }, [url, kind, px, py]) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.sendInputEvent({ type: kind, x: px, y: py }), [`${base}/links`, type, x, y] as const);
  // The pointer comes over the page (sent to it as the user's own), beside the link: still nothing is named.
  await pointer('mouseMove', 300, 200);
  await pointer('mouseMove', 304, 202);
  await chrome.waitForTimeout(400);
  await expect(status).toHaveText('');
  // On the link: it is named.
  await pointer('mouseMove', 10, 10);
  await pointer('mouseMove', 12, 12);
  await expect(status).toHaveText(`${base}/target`);
  await expect(status).toHaveClass(/\bon\b/);
  // On another link, which does not have the keyboard: that one is named.
  await pointer('mouseMove', 10, 50);
  await pointer('mouseMove', 12, 52);
  await expect(status).toHaveText(`${base}/other`);
  // Off it again: the line is empty, though the first link still has the keyboard. And out of the page.
  await pointer('mouseMove', 300, 200);
  await expect(status).toHaveText('');
  await pointer('mouseMove', 12, 12);
  await expect(status).toHaveText(`${base}/target`);
  await pointer('mouseLeave', 12, 12);
  await expect(status).toHaveText('');
  expect(await inPage(`${base}/links`, 'document.activeElement && document.activeElement.id')).toBe('link');
});

test('and it is named again when its tab comes back to the front with the pointer still on the link', async () => {
  const { chrome } = mozel;
  const status = chrome.locator('.status-url');
  const pointer = (x: number, y: number) =>
    mozel.app.evaluate(({ webContents }, [url, px, py]) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.sendInputEvent({ type: 'mouseMove', x: px, y: py }), [`${base}/links`, x, y] as const);
  const snap = (await bridge('state:get')) as { items: Record<string, { url?: string }> };
  const links = Object.entries(snap.items).find(([, entry]) => entry.url === `${base}/links`)![0];
  const other = Object.entries(snap.items).find(([, entry]) => entry.url !== undefined && entry.url !== `${base}/links`)![0];
  await pointer(10, 10);
  await pointer(12, 12);
  await expect(status).toHaveText(`${base}/target`);
  // Another tab comes to the front by a command (the pointer does not move): the line is that tab's, and empty.
  await bridge('item:activate', { itemId: other });
  await expect(status).toHaveText('');
  // This one again, and the pointer stirs where it was: the page says nothing new (the link is the same one),
  // and the line names it all the same.
  await bridge('item:activate', { itemId: links });
  await pointer(13, 12);
  await expect(status).toHaveText(`${base}/target`);
});

test('in a split the link under the pointer is named in whichever pane it is, the one in front or the other', async () => {
  const { chrome } = mozel;
  const status = chrome.locator('.status-url');
  const snap = (await bridge('state:get')) as { items: Record<string, { url?: string }> };
  const first = Object.entries(snap.items).find(([, entry]) => entry.url === `${base}/links`)![0];
  // The same page under an address of its own, beside the first.
  const { itemId: second } = (await bridge('item:create', { kind: 'web', url: `${base}/links?two` })) as { itemId: string };
  await expect.poll(() => inPage(`${base}/links?two`, 'document.readyState')).toBe('complete');
  await bridge('layout:set', { kind: 'columns', itemIds: [first, second] });
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  const pointer = (address: string, type: 'mouseMove' | 'mouseLeave', x: number, y: number) =>
    mozel.app.evaluate(({ webContents }, [url, kind, px, py]) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.sendInputEvent({ type: kind, x: px, y: py }), [address, type, x, y] as const);
  // The first page is the pane in front; the pointer is on a link of the other.
  await bridge('item:activate', { itemId: first });
  await pointer(`${base}/links?two`, 'mouseMove', 10, 50);
  await pointer(`${base}/links?two`, 'mouseMove', 12, 52);
  await expect(status).toHaveText(`${base}/other`);
  // It goes over to a link of the page in front. The page it left says "nothing", which does not take the new one away.
  await pointer(`${base}/links?two`, 'mouseLeave', 12, 52);
  await pointer(`${base}/links`, 'mouseMove', 10, 10);
  await pointer(`${base}/links`, 'mouseMove', 12, 12);
  await expect(status).toHaveText(`${base}/target`);
  await chrome.waitForTimeout(300);
  await expect(status).toHaveText(`${base}/target`);
  // And off the pages: empty.
  await pointer(`${base}/links`, 'mouseLeave', 12, 12);
  await expect(status).toHaveText('');
});

