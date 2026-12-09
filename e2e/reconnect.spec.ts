// A page that could not be loaded because the network was gone loads again by itself once the network is back, as in
// Chrome (main/reconnect.ts): before, Mozel's "Can't reach" card stayed after the connection had returned until the
// user pressed Retry. Offline is the DevTools protocol's (`Network.emulateNetworkConditions`) on the tab's own page, so
// the system's word (`net.isOnline()`) stays "online", as it does in a network change or a resolver not ready after a
// wake: the retries follow Chrome's schedule (1 s, then 5 s). The pages are on this machine.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';
const hits: string[] = [];

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Item = { title: string; url: string; loading: boolean; error: { code: number; url: string } | null };
const item = async (itemId: string) => ((await bridge('state:get')) as { items: Record<string, Item> }).items[itemId]!;

/** The id of the web contents that shows `address`. */
const contentsOf = (address: string) => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.id, address);
/** Takes a tab's page off the network, or puts it back, through the DevTools protocol. */
const offline = (contentsId: number, off: boolean) =>
  mozel.app.evaluate(
    async ({ webContents }, [id, value]) => {
      const contents = webContents.fromId(id)!;
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Network.enable');
      }
      await contents.debugger.sendCommand('Network.emulateNetworkConditions', { offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    },
    [contentsId, off] as const,
  );
/** Runs a script in the page that shows `address`, as a press of the user's would (a link, a form). */
const inPage = (address: string, code: string) => mozel.app.evaluate(({ webContents }, [url, script]) => void webContents.getAllWebContents().find((c) => c.getURL() === url)!.executeJavaScript(script, true), [address, code] as const);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    if (pathname.startsWith('/from'))
      return void res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(`<!doctype html><title>From ${pathname}</title><a id="go" href="/to${pathname.slice(5)}">on</a><form id="send" method="post" action="/posted"><input name="x" value="1"></form>`);
    if (pathname.startsWith('/to') || pathname === '/posted') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>Arrived ${pathname}</title><p>here</p>`);
    if (pathname === '/other') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Another page</title><p>other</p>');
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

/** A tab on `/from<name>` whose link is followed while it is offline: the card says so. */
async function failedOffline(name: string, press: 'link' | 'form' = 'link'): Promise<{ id: string; contents: number }> {
  const from = `${base}/from${name}`;
  const { itemId } = (await bridge('item:create', { kind: 'web', url: from })) as { itemId: string };
  await expect.poll(async () => (await item(itemId)).title).toBe(`From /from${name}`);
  const contents = await contentsOf(from);
  await offline(contents, true);
  await inPage(from, press === 'link' ? `document.getElementById('go').click()` : `document.getElementById('send').submit()`);
  await expect.poll(async () => (await item(itemId)).error?.code ?? null).toBe(-106);
  await expect(mozel.chrome.locator('.state .card h3', { hasText: /^Can’t reach / })).toBeVisible();
  return { id: itemId, contents };
}

test('a link followed while offline loads by itself, once, when the network is back', async () => {
  const { id, contents } = await failedOffline('1');
  await offline(contents, false);
  // No press of Retry: the page comes by itself, and the card goes.
  await expect.poll(async () => (await item(id)).title, { timeout: 8_000 }).toBe('Arrived /to1');
  expect((await item(id)).error).toBeNull();
  await expect(mozel.chrome.locator('.state .card h3', { hasText: /^Can’t reach / })).toHaveCount(0);
  // Once: a page that is there is not loaded again.
  await mozel.chrome.waitForTimeout(6_500);
  expect(hits.filter((hit) => hit === 'GET /to1')).toHaveLength(1);
});

test('a tab out of sight waits until it is shown', async () => {
  const { id, contents } = await failedOffline('2');
  // The user goes to another tab; the network comes back meanwhile.
  const other = (await bridge('item:create', { kind: 'web', url: `${base}/other` })) as { itemId: string };
  await expect.poll(async () => (await item(other.itemId)).title).toBe('Another page');
  await offline(contents, false);
  await mozel.chrome.waitForTimeout(2_500);
  expect(hits).not.toContain('GET /to2');
  expect((await item(id)).error?.code).toBe(-106);
  // Shown again: it loads.
  await bridge('item:activate', { itemId: id });
  await expect.poll(async () => (await item(id)).title, { timeout: 8_000 }).toBe('Arrived /to2');
});

test('a form posted while offline is never sent again by itself', async () => {
  const { id, contents } = await failedOffline('3', 'form');
  await offline(contents, false);
  await mozel.chrome.waitForTimeout(7_000);
  expect(hits).not.toContain('POST /posted');
  expect((await item(id)).error?.code).toBe(-106);
  await expect(mozel.chrome.locator('.state .card h3', { hasText: /^Can’t reach / })).toBeVisible();
});
