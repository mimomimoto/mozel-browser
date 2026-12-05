// Extensions from the Chrome Web Store (docs/decisions/0002-chrome-web-store.md), against a store of the test's own: a
// local server that hands out a .crx made here (signed by a key of its own and by the test's "store" key) and answers
// about newer versions. Mozel is told of it by two variables that only a build that is not packaged listens to. Nothing
// is fetched from Google, and the extension is the probe in e2e/fixtures/api-ext.
import crypto from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { newSigner, packCrx, packZip, type Signer } from '../tests/helpers/pack.ts';
import { extensionCommand, extensionLabel, launchMozel, namedKeys, question, answer, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';
const store = newSigner();
const probe = newSigner();
/** Two ids the store answers oddly for: one it sends elsewhere, one whose file the store's key did not sign. */
const astray = newSigner();
const plain = newSigner();
let plainFile: Buffer = Buffer.alloc(0);
const fixture = path.resolve(import.meta.dirname, 'fixtures/api-ext');
/** What the store hands out for the probe now, and whether it says there is a newer version. */
const shelf: { file: Buffer; version: string; asked: string[] } = { file: Buffer.alloc(0), version: '1.0', asked: [] };
/** What a plain site's page and its own service worker found under `electron` (the name the package's script uses). */
const found: string[] = [];

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
interface Listed {
  name: string;
  id: string | null;
  version: string;
  storeId: string | null;
  badge: string;
  path: string;
  update: { version: string; more: string[] } | null;
}
const list = (): Promise<Listed[]> => bridge('ext:list') as Promise<Listed[]>;
const webTabs = async (): Promise<string[]> => Object.values(((await bridge('state:get')) as { items: Record<string, { kind: string; url?: string }> }).items).filter((item) => item.kind === 'web').map((item) => item.url ?? '');
const openTab = async (url: string): Promise<string> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect
    .poll(() => mozel.app.evaluate(({ webContents }, page) => webContents.getAllWebContents().some((candidate) => candidate.getURL() === page && !candidate.isLoading()), url)).toBe(true);
  return itemId;
};
/** The store's offer, in the bar of the page. */
const chip = (): Locator => mozel.chrome.locator('.pane-header .chip.store-chip');
/** An extension's item in the menu bar's Extensions menu: its label, its badge after its name ("API Probe — 3"); null when not listed. */
const item = (name: string): Promise<string | null> => extensionLabel(mozel, name);
/** Runs script in the probe's popup, which Mozel draws in a view of its own. */
const inPopup = (code: string): Promise<unknown> =>
  mozel.app.evaluate(async ({ webContents }, script) => {
    const popup = webContents.getAllWebContents().find((candidate) => candidate.getURL().endsWith('/popup.html'));
    if (!popup) throw new Error('no popup');
    return popup.executeJavaScript(script, true) as Promise<unknown>;
  }, code);

/** The probe's popup is up (Mozel puts it away when something else happens, such as a tab the extension opened). */
const popupUp = async (): Promise<void> => {
  const there = (): Promise<boolean> => mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().some((candidate) => candidate.getURL().endsWith('/popup.html')));
  if (!(await there())) {
    // A popup closes when the window is not focused, so the window takes the focus first, as a user's press gives it.
    await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.focus());
    await extensionCommand(mozel, 'API Probe', 'Open Popup');
  }
  await expect.poll(there).toBe(true);
  await expect.poll(() => inPopup('document.getElementById("tabs").textContent !== "…"').catch(() => false)).toBe(true);
};
/**
 * Runs script in the popup, brought up again first. It closes when Mozel's window loses the focus, as Chrome's does,
 * and on a test machine the focus is shared with other windows, so a read right after another may find it gone.
 */
const fromPopup = async (code: string): Promise<unknown> => {
  await popupUp();
  return inPopup(code);
};

/** The probe as a .crx of this version; `more`: what its manifest asks for besides. */
async function pack(version: string, signer: Signer = probe, more: { permissions?: string[] } = {}): Promise<Buffer> {
  const manifest = JSON.parse(await readFile(path.join(fixture, 'manifest.json'), 'utf8')) as { version: string; permissions: string[] };
  manifest.version = version;
  manifest.permissions = [...manifest.permissions, ...(more.permissions ?? [])];
  const entries = [{ name: 'manifest.json', data: JSON.stringify(manifest) }];
  for (const name of ['worker.js', 'popup.html', 'popup.js']) entries.push({ name, data: await readFile(path.join(fixture, name), 'utf8') });
  // The store's own bookkeeping, as its files carry it: Mozel leaves it out.
  entries.push({ name: '_metadata/verified_contents.json', data: '[]' });
  return packCrx(packZip(entries), signer, { others: [store] });
}

test.beforeAll(async () => {
  shelf.file = await pack('1.0');
  plainFile = packCrx(packZip([{ name: 'manifest.json', data: '{"name":"Plain","version":"1.0","manifest_version":3}' }]), plain);
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    shelf.asked.push(url.pathname + url.search);
    if (url.pathname === '/service/update2/crx' && url.searchParams.get('response') === 'updatecheck') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<gupdate><app appid="${probe.id}" status="ok"><updatecheck status="ok" version="${shelf.version}"/></app></gupdate>`);
    } else if (url.pathname === '/service/update2/crx') {
      // As the real service does: it sends the request on to where the file lies.
      const id = /id=([a-p]{32})/.exec(url.searchParams.get('x') ?? '')?.[1];
      if (id === probe.id) res.writeHead(302, { Location: `/files/${id}.crx` }).end();
      // One id is sent on to an address that is neither https nor this store.
      else if (id === astray.id) res.writeHead(302, { Location: 'http://127.0.0.1:9/elsewhere.crx' }).end();
      else if (id === plain.id) res.writeHead(200, { 'Content-Type': 'application/x-chrome-extension' }).end(plainFile);
      else res.writeHead(204).end();
    } else if (url.pathname === `/files/${probe.id}.crx`) {
      res.writeHead(200, { 'Content-Type': 'application/x-chrome-extension' });
      res.end(shelf.file);
    } else if (url.pathname === '/site/found') {
      found.push(`${url.searchParams.get('by') ?? ''}: ${url.searchParams.get('electron') ?? ''}`);
      res.writeHead(204).end();
    } else if (url.pathname === '/site/worker.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end("fetch('/site/found?by=worker&electron=' + typeof globalThis.electron);");
    } else if (url.pathname === '/site/') {
      // A site like any other, with a service worker of its own.
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end("<!doctype html><title>A site with a worker</title><h1>A site with a worker</h1><script>fetch('/site/found?by=page&electron=' + typeof globalThis.electron); navigator.serviceWorker.register('/site/worker.js');</script>");
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>${url.pathname.startsWith('/detail/') ? 'API Probe - the store' : 'The store'}</title><h1>${url.pathname}</h1><p>Add to Chrome</p>`);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, { env: { MOZEL_STORE_URL: base, MOZEL_STORE_KEY: crypto.createHash('sha256').update(store.key).digest('hex') } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the page of an extension in the store offers it; it is added after a yes, and not before', async () => {
  const { chrome } = mozel;
  // The store's front page offers nothing; an extension's page and its tabs (its reviews) offer it.
  await openTab(`${base}/`);
  await expect(chip()).toHaveCount(0);
  await openTab(`${base}/detail/api-probe/${probe.id}/reviews`);
  await expect(chip()).toHaveText('Add to Mozel');
  // In the page's bar while the sidebar is pinned: the sidebar has no address field to carry it.
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/sidebar-hidden/);
  await expect(mozel.chrome.locator('.sidebar .store-chip')).toHaveCount(0);
  const detail = `${base}/detail/api-probe/${probe.id}`;
  await openTab(detail);
  await expect(chip()).toHaveText('Add to Mozel');
  expect(await namedKeys(chrome)).toEqual([]);

  // Asked first, with what it can do in words. Nothing of it is loaded while the question is up.
  await chip().click();
  await expect(question(mozel)).toBeVisible();
  await expect(question(mozel)).toContainText('Add API Probe to Mozel?');
  await expect(question(mozel)).toContainText('Read and change everything on every site you visit');
  await expect(question(mozel)).toContainText('read and change cookies');
  await expect(question(mozel)).toContainText('from the Chrome Web Store');
  expect(await list()).toEqual([]);
  expect(await item('API Probe')).toBeNull();
  // The file was asked for by its id, and the request was sent on to where it lies.
  expect(shelf.asked.some((asked) => asked.startsWith('/service/update2/crx?response=redirect') && decodeURIComponent(asked).includes(`id=${probe.id}`))).toBe(true);
  expect(shelf.asked).toContain(`/files/${probe.id}.crx`);

  // No: nothing is added and nothing of it stays on disk.
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  await expect(chip()).toHaveText('Add to Mozel');
  expect(await list()).toEqual([]);
  expect(await readdir(path.join(mozel.userData, 'extensions-store', probe.id)).catch(() => [])).toEqual([]);

  // Yes: it is there, under the id it has in the store.
  await chip().click();
  await expect(question(mozel)).toBeVisible();
  await answer(mozel, 'Add');
  await expect(chrome.locator('.toast', { hasText: 'Added API Probe' })).toBeVisible();
  await expect.poll(async () => (await list()).map((entry) => [entry.name, entry.version, entry.storeId, entry.id])).toEqual([['API Probe', '1.0', probe.id, probe.id]]);
  await expect(chip()).toHaveText('In Mozel');
  expect(await readdir(path.join(mozel.userData, 'extensions-store', probe.id))).toEqual(['1.0']);
  expect(await readdir(path.join(mozel.userData, 'extensions-store', probe.id, '1.0'))).not.toContain('_metadata');
});

test('what a file that is not the store’s own is refused, in words', async () => {
  const { chrome } = mozel;
  const other = newSigner();
  // An id the store does not have.
  await openTab(`${base}/detail/nothing/${other.id}`);
  await expect(chip()).toHaveText('Add to Mozel');
  await chip().click();
  await expect(chrome.locator('.toast', { hasText: 'The store has no such extension' })).toBeVisible();
  await expect(chip()).toHaveText('Add to Mozel');
  await expect(chip()).toBeEnabled();
  // A request that is sent on to somewhere it may not go is not followed there.
  await openTab(`${base}/detail/astray/${astray.id}`);
  await chip().click();
  await expect(chrome.locator('.toast', { hasText: 'sent the request on to somewhere that is not https' })).toBeVisible();
  // A file that only its own key signed: it is that extension, but not the store's copy of it.
  await openTab(`${base}/detail/plain/${plain.id}`);
  await chip().click();
  await expect(chrome.locator('.toast', { hasText: 'not signed by the Chrome Web Store' })).toBeVisible();
  // Nothing was added and nothing of the three stays on disk.
  expect((await list()).map((entry) => entry.storeId)).toEqual([probe.id]);
  expect(await readdir(path.join(mozel.userData, 'extensions-store'))).toEqual([probe.id]);
});

test('its button, its badge, its popup: an extension sees the tabs and adds to the menu of a page', async () => {
  const { chrome } = mozel;
  // The badge the extension set stands after its name, in its item of the Extensions menu.
  await expect.poll(() => item('API Probe')).toBe('API Probe — 3');
  const page = `${base}/a-page`;
  await openTab(page);
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.focus());
  await extensionCommand(mozel, 'API Probe', 'Open Popup');
  await expect.poll(() => inPopup('document.getElementById("tabs").textContent').catch(() => '')).toContain(page);
  // More of chrome.* than Electron has by itself, in the popup and in the worker.
  const apis = String(await fromPopup('document.getElementById("apis").textContent')).split(' ');
  for (const name of ['tabs', 'windows', 'contextMenus', 'cookies', 'notifications', 'webNavigation', 'action', 'storage', 'scripting']) expect(apis, name).toContain(name);
  await expect.poll(() => fromPopup('document.getElementById("worker").textContent').catch(() => '')).toContain('contextMenus');
  // The tab in front is the page, not the popup.
  expect(await fromPopup('document.getElementById("active").textContent')).toBe(page);

  // chrome.tabs.create: an address a tab may show opens as a tab behind; one it may not is refused.
  // (The tab it gets back has a number and, this early, no address yet.)
  expect(await inPopup(`chrome.runtime.sendMessage({ what: 'open', url: '${base}/opened-by-the-extension' })`)).toMatchObject({ id: expect.any(Number) });
  await expect.poll(webTabs).toContain(`${base}/opened-by-the-extension`);
  for (const refused of ['file:///etc/passwd', 'mozel://app/index.html', 'javascript:alert(1)']) {
    await popupUp();
    const before = (await webTabs()).length;
    expect(await inPopup(`chrome.runtime.sendMessage({ what: 'open', url: '${refused}' })`), refused).toMatchObject({ refused: true });
    expect((await webTabs()).length, refused).toBe(before);
  }
  // A badge changed while it runs shows in its item.
  await popupUp();
  await inPopup(`chrome.runtime.sendMessage({ what: 'badge', text: '12' })`);
  await expect.poll(() => item('API Probe')).toBe('API Probe — 12');
  await chrome.keyboard.press('Escape');

  // The menu of a page: Mozel's own entries, then what the extension added.
  await mozel.app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  await mozel.app.evaluate(({ webContents }, target) => {
    const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === target)!;
    contents.sendInputEvent({ type: 'mouseDown', button: 'right', x: 200, y: 200, clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', button: 'right', x: 200, y: 200, clickCount: 1 });
  }, page);
  const labels = (): Promise<string[]> => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((entry) => entry.label));
  await expect.poll(labels).toContain('Probe this page');
  expect((await labels()).indexOf('Probe this page')).toBeGreaterThan((await labels()).indexOf('Inspect Element'));
});

test('a message to the extension API is passed on only when it comes from that extension', async () => {
  // The package's channel, asked as a web page's process would if it could: with the address of a page that is not the extension's.
  const ask = (url: string, args: unknown[]): Promise<string> =>
    mozel.app.evaluate(
      async ({ ipcMain }, [sender, rest]) => {
        const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers.get('crx-msg');
        if (!handler) return 'no handler';
        try {
          await handler({ senderFrame: { url: sender }, sender: { session: null } }, ...rest);
          return 'passed on';
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      },
      [url, args] as const,
    );
  expect(await ask('https://example.com/', [probe.id, 'cookies.getAll', {}])).toBe('Rejected: not sent by that extension');
  expect(await ask(`chrome-extension://${'a'.repeat(32)}/popup.html`, [probe.id, 'tabs.query', {}])).toBe('Rejected: not sent by that extension');
  expect(await ask('mozel://app/index.html', [probe.id, 'tabs.query', {}])).toBe('Rejected: not sent by that extension');
  const remote = await mozel.app.evaluate(async ({ ipcMain }) => {
    const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers.get('crx-msg-remote');
    try {
      await handler?.({ senderFrame: { url: 'mozel://app/index.html' } }, 'persist:web', 'browserAction.getState');
      return 'passed on';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  });
  expect(remote).toBe('Rejected: not from a page');
  // An extension's own service worker speaks on a channel of its own. There too: not in another extension's name, and not on the channel of the package's toolbar element.
  const fromWorker = (channel: string, args: unknown[]): Promise<string> =>
    mozel.app.evaluate(
      async ({ session }, [id, name, rest]) => {
        const worker = await session.fromPartition('persist:web').serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`);
        const handler = (worker.ipc as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers.get(name);
        if (!handler) return 'no handler';
        try {
          await handler({ type: 'service-worker', session: null, serviceWorker: worker }, ...rest);
          return 'passed on';
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      },
      [probe.id, channel, args] as const,
    );
  expect(await fromWorker('crx-msg', ['a'.repeat(32), 'cookies.getAll', {}])).toBe('Rejected: not sent by that extension');
  expect(await fromWorker('crx-msg-remote', ['persist:web', 'browserAction.getState'])).toBe('Rejected: not from a page');
});

test('the script that comes with the package gives a site nothing: not its pages, not its own service worker', async () => {
  // The package's script is registered for every frame and every service worker of the session. In an
  // extension's it sets up `electron`, the way to the package's channel (and cannot take it away again).
  found.length = 0;
  await openTab(`${base}/site/`);
  await expect.poll(() => found.length).toBe(2);
  expect([...found].sort()).toEqual(['page: undefined', 'worker: undefined']);
});

test('a newer version takes its place; one that asks for more waits for a yes in Settings', async () => {
  const { chrome } = mozel;
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Extensions' }).click();
  const row = chrome.locator('.ext-row', { hasText: 'API Probe' });
  await expect(row).toContainText('v1.0');
  await expect(row).toContainText('From the Chrome Web Store');
  await expect(row).toContainText('Read and change everything on every site you visit');
  expect(await namedKeys(chrome)).toEqual([]);
  // 1.1 asks for the same.
  shelf.file = await pack('1.1');
  shelf.version = '1.1';
  await chrome.locator('.settings .btn', { hasText: 'Check for Updates' }).click();
  await expect(chrome.locator('.toast', { hasText: 'Updated 1 extension' })).toBeVisible();
  await expect(row).toContainText('v1.1');
  expect(await readdir(path.join(mozel.userData, 'extensions-store', probe.id))).toEqual(['1.1']);
  expect(shelf.asked.some((asked) => asked.includes('response=updatecheck') && decodeURIComponent(asked).includes(`id=${probe.id}&v=1.0&uc`))).toBe(true);
  // 2.0 wants the history too: the version in use stays, and the row says what the new one asks for.
  shelf.file = await pack('2.0', probe, { permissions: ['history'] });
  shelf.version = '2.0';
  await chrome.locator('.settings .btn', { hasText: 'Check for Updates' }).click();
  await expect(row.locator('.ext-update')).toContainText('Version 2.0 asks for more: Read and change your history.');
  await expect(row).toContainText('v1.1');
  expect((await list())[0]).toMatchObject({ version: '1.1', update: { version: '2.0' } });
  await row.locator('.ext-update .btn', { hasText: 'Update' }).click();
  await expect(row).toContainText('v2.0');
  await expect(row.locator('.ext-update')).toHaveCount(0);
  // It asks for a part of Chrome that Mozel lacks, and the row says so.
  await expect(row).toContainText('Uses parts of Chrome that Mozel does not have: history');
  // The extension is still the same one, under the same id.
  expect((await list()).map((entry) => [entry.version, entry.id])).toEqual([['2.0', probe.id]]);
});

test('Settings open the store, and removing an extension takes its files away', async () => {
  const { chrome } = mozel;
  // (Settings are open on Extensions from the test before.)
  const search = chrome.locator('.settings input[name="store-search"]');
  await search.fill('dark mode');
  await search.press('Enter');
  await expect.poll(webTabs).toContain(`${base}/search/dark%20mode`);
  // Settings stepped aside for the page.
  await expect(chrome.locator('.settings')).toBeHidden();
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Extensions' }).click();
  await chrome.locator('.settings .btn', { hasText: 'Open the Store' }).click();
  await expect.poll(webTabs).toContain(`${base}/`);
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Extensions' }).click();
  await chrome.locator('.ext-row', { hasText: 'API Probe' }).locator('button[title="Remove"]').click();
  await expect(chrome.locator('.ext-row')).toHaveCount(0);
  expect(await list()).toEqual([]);
  expect(await readdir(path.join(mozel.userData, 'extensions-store')).catch(() => [])).toEqual([]);
  await expect.poll(() => item('API Probe')).toBeNull();
});

test('a button without a popup tells its extension of the click', async () => {
  const { chrome } = mozel;
  // Added from its folder, as an unpacked extension is.
  await bridge('ext:add', { path: path.resolve(import.meta.dirname, 'fixtures/click-ext') });
  await expect.poll(() => item('Click Probe')).toBe('Click Probe');
  // The tab in front is what the extension is told the click was on.
  await openTab(`${base}/clicked-here`);
  await expect.poll(async () => (await list()).find((entry) => entry.name === 'Click Probe')?.id ?? null).not.toBeNull();
  await extensionCommand(mozel, 'Click Probe', 'Run');
  await expect.poll(() => item('Click Probe')).toBe('Click Probe — 1');
  await extensionCommand(mozel, 'Click Probe', 'Run');
  await expect.poll(() => item('Click Probe')).toBe('Click Probe — 2');
  // No popup came up for it.
  expect(await mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((candidate) => candidate.getURL().startsWith('chrome-extension://') && candidate.getType() === 'window').length)).toBe(0);
  expect(await namedKeys(chrome)).toEqual([]);
  await bridge('ext:remove', { path: path.resolve(import.meta.dirname, 'fixtures/click-ext') });
  await expect.poll(() => item('Click Probe')).toBeNull();
});
