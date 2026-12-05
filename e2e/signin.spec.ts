// Signing in on the web. Mozel has no chooser of its own for the browser's sign-in (FedCM), so pages are not offered
// it and fall back to what works: a window on the provider's site, a password. Passkeys and security keys (WebAuthn)
// are offered, with Mozel's card while a key waits (e2e/security-key.spec.ts). A local stand-in plays a shop and its
// identity provider on two sites; no real provider is asked and no account is named.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, namedKeys, question, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let shop = '';
let provider = '';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
interface Snapshot {
  spaces: Array<{ activeItemId: string | null; itemIds: string[] }>;
  items: Record<string, { title: string; url?: string }>;
}
const snapshot = async (): Promise<Snapshot> => (await bridge('state:get')) as Snapshot;
const titles = async (): Promise<{ front: string; tabs: string[] }> => {
  const state = await snapshot();
  const space = state.spaces[0]!;
  return { front: space.activeItemId ? state.items[space.activeItemId]!.title : '', tabs: space.itemIds.map((id) => state.items[id]!.title) };
};
/** The Playwright page of the tab whose address begins with `address`. */
const tab = async (address: string): Promise<Page> => {
  await expect.poll(() => mozel.app.windows().some((p) => p.url().startsWith(address)), { timeout: 15_000 }).toBe(true);
  return mozel.app.windows().find((p) => p.url().startsWith(address))!;
};
/** The shop's page, in front: opened when no tab shows it yet (each test stands by itself). */
const shopPage = async (): Promise<Page> => {
  if (!mozel.app.windows().some((p) => p.url().startsWith(`${shop}/shop`))) await bridge('item:open-url', { input: `${shop}/shop`, background: false });
  return tab(`${shop}/shop`);
};
/** What a page finds of the two interfaces. */
const offered = (page: Page): Promise<string[]> =>
  page.evaluate(() => [typeof (globalThis as { IdentityCredential?: unknown }).IdentityCredential, typeof (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential]);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (pathname === '/shop')
      return res.end(`<!doctype html><title>Shop</title><body style="font:16px system-ui;margin:40px"><h1>Shop</h1>
        <button id="go">Sign in with Provider</button><p id="said">not signed in</p>
        <script>
          addEventListener('message', (e) => { document.getElementById('said').textContent = 'signed in: ' + e.data.token + ' from ' + e.origin; document.title = 'Shop (signed in)'; });
          document.getElementById('go').onclick = () => { const w = window.open('${provider}/signin?client=shop', 'signin', 'width=480,height=620'); document.getElementById('said').textContent = w ? 'window opened' : 'window refused'; };
        </script>`);
    if (pathname === '/signin')
      return res.end(`<!doctype html><title>Provider</title><body style="font:16px system-ui;margin:40px"><h1>Provider</h1><p id="who"></p>
        <button id="ok">Continue as Mina</button>
        <script>
          document.getElementById('who').textContent = window.opener ? 'opened by a page' : 'no opener';
          document.getElementById('ok').onclick = () => { window.opener.postMessage({ token: 't-123' }, '*'); window.close(); };
        </script>`);
    res.end(`<!doctype html><title>Other</title><body><h1>Other</h1></body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  shop = `http://127.0.0.1:${port}`;
  provider = `http://localhost:${port}`;
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a page is not offered the browser\'s own sign-in, for which Mozel has no chooser, and falls back; WebAuthn is offered (Mozel\'s card)', async () => {
  const page = await shopPage();
  expect(await offered(page)).toEqual(['undefined', 'function']);
  // Asked all the same, the browser says no at once: nothing waits unseen.
  const asked = await page.evaluate(async () => {
    const started = performance.now();
    const how = await (navigator.credentials.get({ identity: { providers: [{ configURL: `${location.origin}/fedcm.json`, clientId: 'shop' }] } } as CredentialRequestOptions) as Promise<unknown>).then(
      () => 'resolved',
      (error: Error) => error.name,
    );
    return { how, quick: performance.now() - started < 1000 };
  });
  expect(asked).toEqual({ how: 'NotSupportedError', quick: true });
});

test('a sign-in that opens a window on the provider\'s site gets its answer from that window, and the page that asked is in front again when it closes', async () => {
  // Another tab stands beside the shop: the tab that closes must not leave the view to it.
  const page = await shopPage();
  await bridge('item:open-url', { input: `${shop}/other`, background: true });
  await expect.poll(titles).toEqual({ front: 'Shop', tabs: ['Shop', 'Other'] });
  await page.click('#go');
  const popup = await tab(`${provider}/signin`);
  // A tab in front, beside the page that asked, and it knows who opened it.
  await expect.poll(titles).toEqual({ front: 'Provider', tabs: ['Shop', 'Provider', 'Other'] });
  await expect(page.locator('#said')).toHaveText('window opened');
  await expect(popup.locator('#who')).toHaveText('opened by a page');
  // The provider answers the page and closes its window (the click may end with the page it closed).
  await popup.click('#ok').catch(() => undefined);
  await expect(page.locator('#said')).toHaveText(`signed in: t-123 from ${provider}`);
  await expect.poll(titles).toEqual({ front: 'Shop (signed in)', tabs: ['Shop (signed in)', 'Other'] });
});

test('where Google refuses the browser, Mozel says so beside the address and offers the page in the default browser: the site that asked, or the page the sign-in was for', async () => {
  // No request goes to Google: its sign-in site is played by this test inside the web session, and
  // the default browser is a list that this test reads (nothing is opened on this Mac).
  await mozel.app.evaluate(({ session, shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { __opened: string[] }).__opened = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
    session.fromPartition('persist:web').protocol.handle('https', (request) => {
      const { hostname, pathname } = new URL(request.url);
      if (hostname === 'accounts.google.com' && pathname === '/v3/signin/rejected')
        return new Response('<!doctype html><title>Couldn’t sign you in</title><h1>Couldn’t sign you in</h1><p>This browser or app may not be secure.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
      return new Response('', { status: 404 });
    });
  });
  const opened = (): Promise<string[]> => mozel.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.slice());
  const refused = 'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&dsh=S1';
  // Come to directly (typed, a bookmark, a link of Google's own).
  const { itemId } = (await bridge('item:open-url', { input: refused, background: false })) as { itemId: string };
  await expect(question(mozel)).toContainText('Google turned this sign-in away');
  await expect(question(mozel)).toContainText('mail.google.com can be opened in your default browser instead.');
  expect(await namedKeys(mozel.chrome)).toEqual([]);
  await answer(mozel, 'Not Now');
  await expect(question(mozel)).toHaveCount(0);
  expect(await opened()).toEqual([]);
  // Arrived there again: said again, and this time the page the sign-in was for goes to the default browser.
  await bridge('nav:reload', { itemId });
  await expect(question(mozel)).toContainText('Google turned this sign-in away');
  await answer(mozel, 'Open in Default Browser');
  await expect.poll(opened).toEqual(['https://mail.google.com/mail/']);
  await bridge('item:close', { itemId });
  // A site's own "Sign in with Google": the window it opened is refused, and what is offered is the site.
  const page = await shopPage();
  await bridge('item:activate', { itemId: (await snapshot()).spaces[0]!.itemIds.find((id) => id !== itemId)! });
  await page.evaluate((address) => {
    document.getElementById('go')!.onclick = () => window.open(address, 'signin', 'width=480,height=620');
  }, refused);
  await page.click('#go');
  await expect(question(mozel)).toContainText(`${new URL(shop).host} can be opened in your default browser instead.`);
  await answer(mozel, 'Open in Default Browser');
  await expect.poll(opened).toEqual(['https://mail.google.com/mail/', `${shop}/shop`]);
});

test('passkeys and the browser\'s own sign-in are no settings: Passwords has no switch for them, and a file that said yes is not read', async () => {
  const { chrome } = mozel;
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Passwords$/ }).click();
  await expect(chrome.locator('.settings h2', { hasText: /^Passwords$/ })).toBeVisible();
  for (const label of [/^Offer to pages$/, /^Browser sign-in$/]) await expect(chrome.locator('.setting-row .label', { hasText: label })).toHaveCount(0);
  await expect(chrome.locator('.settings h2', { hasText: /Passkeys/ })).toHaveCount(0);
  expect(await namedKeys(chrome)).toEqual([]);
  await expect(bridge('settings:set', { securityKeys: true })).rejects.toThrow();
  await expect(bridge('settings:set', { browserSignIn: true })).rejects.toThrow();
  // A settings file that says yes to both (an older form of the choice) changes nothing after a start.
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  const file = path.join(userData, 'settings.json');
  // (A run that changed no setting has written no file yet.)
  const kept = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(file, JSON.stringify({ ...kept, version: 5, securityKeys: true, browserSignIn: true }));
  mozel = await launchMozel(userData);
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
  // The browser's sign-in stays away although the file said yes; WebAuthn is there whatever it says.
  expect(await offered(await shopPage())).toEqual(['undefined', 'function']);
});
