// Saved logins from end to end: save from a page, sealed on disk, filled on their own page,
// copied only after the user proved themselves, off the clipboard again, there after a restart.
// The Keychain is a stand-in (`--use-mock-keychain`), and so are Touch ID and the clipboard:
// the suite must not open a system sheet or write over what the user has copied.
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';

const LAUNCH = { args: ['--use-mock-keychain'], env: { MOZEL_CLIPBOARD_CLEAR_MS: '1200' } };
const LOGIN = `<title>Sign in</title><body><form onsubmit="return false">
  <input id="u" name="email" autocomplete="username"><input id="p" type="password" autocomplete="current-password"><button>Sign in</button>
</form></body>`;

let mozel: App;
let server: http.Server;
let site = '';
let other = '';

const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (url: string): Promise<{ itemId: string; page: Page }> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === url), { timeout: 15_000 }).toBe(true);
  return { itemId, page: mozel.app.windows().find((p) => p.url() === url)! };
};
/** Native menus are kept instead of shown, and pressed as the user would press them. */
const menuLabels = () => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((i) => `${i.enabled ? '' : '(off) '}${i.label}`) ?? []);
const press = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((i) => i.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const passwordMenu = async (itemId: string): Promise<string[]> => {
  await mozel.app.evaluate(() => delete (globalThis as unknown as { __menu?: unknown }).__menu);
  await bridge('pw:menu', { itemId, x: 20, y: 60 });
  await expect.poll(async () => (await menuLabels()).length).toBeGreaterThan(0);
  return menuLabels();
};
/**
 * From now on, everything a renderer and main say to each other, as text to look for a secret in: what every call of
 * `ipcMain` asked and answered (the chrome page's, the ask view's, the fill view's), and every message main sends a
 * frame. Returns how many handlers it listens to; `unwatch` puts them back.
 */
const watchRenderers = () =>
  mozel.app.evaluate(({ ipcMain, BrowserWindow }) => {
    type Handler = (event: unknown, ...args: unknown[]) => unknown;
    type Send = (this: unknown, channel: string, ...args: unknown[]) => void;
    const g = globalThis as unknown as { __said: string[]; __unwatch: () => void };
    const said: string[] = [];
    const text = (value: unknown): string => {
      try {
        return JSON.stringify(value ?? null);
      } catch {
        return String(value);
      }
    };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const kept = new Map(handlers);
    for (const [channel, handler] of kept) {
      handlers.set(channel, async (event, ...args) => {
        said.push(`asked ${channel} ${text(args)}`);
        const answered = await handler(event, ...args);
        said.push(`answered ${channel} ${text(answered)}`);
        return answered;
      });
    }
    // A view's `send` and its frame's (either may stand on the other, or neither).
    const contents = BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.webContents;
    const senders = [Object.getPrototypeOf(contents) as { send: Send }, Object.getPrototypeOf(contents.mainFrame) as { send: Send }];
    const sends = senders.map((sender) => sender.send);
    senders.forEach((sender, n) => {
      sender.send = function (channel, ...args) {
        said.push(`sent ${channel} ${text(args)}`);
        sends[n]!.call(this, channel, ...args);
      };
    });
    g.__said = said;
    g.__unwatch = () => {
      for (const [channel, handler] of kept) handlers.set(channel, handler);
      senders.forEach((sender, n) => (sender.send = sends[n]!));
    };
    return handlers.size;
  });
const said = () => mozel.app.evaluate(() => [...(globalThis as unknown as { __said: string[] }).__said]);
const unwatch = () => mozel.app.evaluate(() => (globalThis as unknown as { __unwatch: () => void }).__unwatch());
interface Stand {
  board: string;
  proofs: string[];
  proves: boolean;
}
const stand = () => mozel.app.evaluate(() => ({ ...(globalThis as unknown as { __stand: Stand }).__stand }));
/** Stand-ins inside the app: the menu, Touch ID and the clipboard. Set again after every launch. */
const standIn = () =>
  mozel.app.evaluate(({ Menu, clipboard, systemPreferences }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu; __stand: Stand };
    g.__stand = { board: 'what the user had copied', proofs: [], proves: false };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
    const touch = systemPreferences as unknown as { canPromptTouchID: () => boolean; promptTouchID: (reason: string) => Promise<void> };
    touch.canPromptTouchID = () => true;
    touch.promptTouchID = (reason) => {
      g.__stand.proofs.push(reason);
      return g.__stand.proves ? Promise.resolve() : Promise.reject(new Error('cancelled'));
    };
    const board = clipboard as unknown as { writeText: (text: string) => Promise<void>; readText: () => Promise<string>; clear: () => void };
    board.writeText = (text) => {
      g.__stand.board = text;
      return Promise.resolve();
    };
    board.readText = () => Promise.resolve(g.__stand.board);
    board.clear = () => {
      g.__stand.board = '';
    };
  });

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    res.writeHead(pathname === '/login' ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(pathname === '/login' ? LOGIN : 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  site = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
  mozel = await launchMozel(undefined, LAUNCH);
  // Before anything is saved: the Keychain this app talks to is the stand-in.
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-mock-keychain'))).toBe(true);
  await standIn();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a login typed on a page is saved: asked about first, sealed on disk, listed with its host', async () => {
  const { chrome } = mozel;
  const { itemId, page } = await open(`${site}/login`);
  // No login is saved yet: the menu offers to save one, and nothing to fill.
  expect(await passwordMenu(itemId)).toEqual(['Save Password from This Page', 'Generate a Password (copy)']);
  await page.fill('#u', 'me@example.com');
  await page.fill('#p', 'correct horse battery');
  // The command keeps the password in main, as an offer does (docs/SECURITY.md, "Passwords"): every renderer is listened to.
  expect(await watchRenderers()).toBeGreaterThan(100);
  // "Save this password?" is asked beside the address, and the page stays in use under it: answered with yes.
  await press('Save Password from This Page');
  await expect(question(mozel).locator('.title')).toHaveText('Save this password?');
  await expect(question(mozel).locator('.detail')).toHaveText('me@example.com at 127.0.0.1');
  await expect(question(mozel).getByRole('button', { name: 'Save' })).toBeFocused();
  const view = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.at(-1)!.getBounds());
  expect(view.width).toBeLessThan(420);
  await answer(mozel, 'Save');
  await expect(chrome.locator('.toast')).toHaveText('Saved password for 127.0.0.1');
  const list = (await bridge('pw:list')) as { available: boolean; entries: Array<{ host: string; username: string }> };
  expect(list.available).toBe(true);
  expect(list.entries.map((e) => [e.host, e.username])).toEqual([['127.0.0.1', 'me@example.com']]);
  // No renderer was given the password: no call asked with it or was answered with it, no message carried it.
  const lines = await said();
  await unwatch();
  expect(lines.filter((line) => line.includes('correct horse'))).toEqual([]);
  // It was listening: it heard the question go to the ask view, the toast, and the list the test asked for.
  expect(lines.some((line) => line.startsWith('sent ask:show') && line.includes('Save this password?'))).toBe(true);
  expect(lines.some((line) => line.startsWith('sent toast') && line.includes('Saved password for 127.0.0.1'))).toBe(true);
  expect(lines.some((line) => line.startsWith('answered pw:list'))).toBe(true);
  // Nor can the chrome page ask for it: the channel that read the form for it is gone, from the bridge and from main.
  await expect(bridge('pw:capture', { itemId })).rejects.toThrow(/Unknown IPC channel: pw:capture/);
  expect(await mozel.app.evaluate(({ ipcMain }) => (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers.has('pw:capture'))).toBe(false);
  // On disk: the name and the host can be read, the password cannot, and the file is its owner's.
  const file = path.join(mozel.userData, 'passwords.json');
  const text = await readFile(file, 'utf8');
  expect(text).toContain('me@example.com');
  expect(text).not.toContain('correct horse');
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  // The address field and the page's bar each show the key for a site that has a saved login; the
  // bar's opens the same menu, under it.
  await expect(chrome.locator('.pane-header .chip[title="Saved password: click to fill"]')).toHaveCount(1);
  const key = chrome.locator('.pane-header .pane-chips .chip[title="Saved password: click to fill"]');
  await expect(key).toHaveCount(1);
  await mozel.app.evaluate(() => delete (globalThis as unknown as { __menu?: unknown }).__menu);
  await key.click();
  await expect.poll(menuLabels).toContain('Save Password from This Page');
});

test('the login fills its own page when asked, and is not offered on another host', async () => {
  const page = mozel.app.windows().find((p) => p.url() === `${site}/login`)!;
  const itemId = Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; url?: string }> }).items).find((i) => i.url === `${site}/login`)!.id;
  await page.reload();
  expect([await page.inputValue('#u'), await page.inputValue('#p')]).toEqual(['', '']);
  // The command from the palette, with nothing typed: main reads the form of the tab in front, finds no password, says so.
  await bridge('palette:run', { mode: 'current', action: { kind: 'command', command: 'tab-save-password' } });
  await expect(mozel.chrome.locator('.toast')).toHaveText('Fill in the login form on the page first, then save');
  await expect(question(mozel)).toHaveCount(0);
  expect(await passwordMenu(itemId)).toEqual(['Fill me@example.com', '', 'Save Password from This Page', 'Generate a Password (copy)']);
  await press('Fill me@example.com');
  await expect.poll(() => page.inputValue('#p')).toBe('correct horse battery');
  expect(await page.inputValue('#u')).toBe('me@example.com');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Filled me@example.com');
  // The same server under another name is another host: nothing is offered, nothing is filled.
  const elsewhere = await open(`${other}/login`);
  expect(await bridge('pw:for-tab', { itemId: elsewhere.itemId })).toEqual([]);
  expect(await passwordMenu(elsewhere.itemId)).toEqual(['Save Password from This Page', 'Generate a Password (copy)']);
  expect(await bridge('pw:fill', { itemId: elsewhere.itemId })).toEqual({ ok: false });
  expect(await elsewhere.page.inputValue('#p')).toBe('');
  await bridge('item:close', { itemId: elsewhere.itemId });
});

test('a password is copied only after the user proved themselves, and leaves the clipboard again', async () => {
  const { chrome } = mozel;
  const id = ((await bridge('pw:list')) as { entries: Array<{ id: string }> }).entries[0]!.id;
  // The name is no secret: it is copied as it is.
  await bridge('pw:copy', { id, what: 'username' });
  expect((await stand()).board).toBe('me@example.com');
  expect((await stand()).proofs).toEqual([]);
  // The password: the system asks who is there. Refused: nothing is copied.
  await bridge('pw:copy', { id, what: 'password' });
  expect((await stand()).proofs).toEqual(['copy the password for me@example.com at 127.0.0.1']);
  expect((await stand()).board).toBe('me@example.com');
  await expect(chrome.locator('.toast')).toHaveText('Not copied');
  // Proved: copied, and said for how long.
  await mozel.app.evaluate(() => ((globalThis as unknown as { __stand: Stand }).__stand.proves = true));
  await bridge('pw:copy', { id, what: 'password' });
  expect((await stand()).board).toBe('correct horse battery');
  await expect(chrome.locator('.toast')).toHaveText('Password copied for 1 s');
  expect((await stand()).proofs).toHaveLength(2);
  // A second copy within the minute does not ask again.
  await bridge('pw:copy', { id, what: 'password' });
  expect((await stand()).proofs).toHaveLength(2);
  // The screen locks, or the Mac sleeps: the proof was the person's who left, and the next copy asks again.
  await mozel.app.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'));
  await bridge('pw:copy', { id, what: 'password' });
  expect((await stand()).proofs).toHaveLength(3);
  await mozel.app.evaluate(({ powerMonitor }) => powerMonitor.emit('suspend'));
  await bridge('pw:copy', { id, what: 'password' });
  expect((await stand()).proofs).toHaveLength(4);
  // Its time is up (1.2 s here, a minute in use): the clipboard is empty.
  await expect.poll(async () => (await stand()).board, { timeout: 5_000 }).toBe('');
  // Something the user copied after the password is theirs and stays.
  await bridge('pw:copy', { id, what: 'password' });
  await mozel.app.evaluate(() => ((globalThis as unknown as { __stand: Stand }).__stand.board = 'a phone number'));
  await chrome.waitForTimeout(1_800);
  expect((await stand()).board).toBe('a phone number');
  // A generated password is taken off again like a saved one.
  const itemId = ((await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string }> }).spaces[0]!.activeItemId;
  await passwordMenu(itemId);
  await press('Generate a Password (copy)');
  await expect.poll(async () => (await stand()).board.length).toBeGreaterThan(15);
  await expect.poll(async () => (await stand()).board, { timeout: 5_000 }).toBe('');
});

test('Settings lists the login; after a restart it is still there, still fills, and can be deleted', async () => {
  await mozel.chrome.locator('.dock button[title^="Settings"]').click();
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: 'Passwords' }).click();
  const row = mozel.chrome.locator('.pw-row');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.origin')).toHaveText('127.0.0.1');
  await expect(row.locator('.decisions')).toContainText('me@example.com');
  // The row's own button copies through the same proof.
  await mozel.app.evaluate(() => ((globalThis as unknown as { __stand: Stand }).__stand.board = ''));
  await row.getByRole('button', { name: 'Password' }).click();
  await expect.poll(async () => (await stand()).board).toBe('correct horse battery');
  const userData = mozel.userData;
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
  mozel = await launchMozel(userData, LAUNCH);
  await standIn();
  const list = (await bridge('pw:list')) as { entries: Array<{ id: string; host: string; username: string }> };
  expect(list.entries.map((e) => [e.host, e.username])).toEqual([['127.0.0.1', 'me@example.com']]);
  const tabs = ((await bridge('state:get')) as { items: Record<string, { id: string; url?: string }> }).items;
  const itemId = Object.values(tabs).find((i) => i.url === `${site}/login`)!.id;
  await bridge('item:activate', { itemId });
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === `${site}/login`), { timeout: 15_000 }).toBe(true);
  const page = mozel.app.windows().find((p) => p.url() === `${site}/login`)!;
  await page.waitForSelector('#p');
  expect(await bridge('pw:fill', { itemId })).toEqual({ ok: true });
  expect(await page.inputValue('#p')).toBe('correct horse battery');
  // Deleted (the chrome page asks first), it is offered no more.
  await mozel.chrome.locator('.dock button[title^="Settings"]').click();
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: 'Passwords' }).click();
  // Where Touch ID is not at hand, a question stands before the copy: under the button that was
  // pressed, with the keyboard on Cancel.
  await mozel.app.evaluate(({ systemPreferences }) => {
    (systemPreferences as unknown as { canPromptTouchID: () => boolean }).canPromptTouchID = () => false;
    (globalThis as unknown as { __stand: Stand }).__stand.board = '';
  });
  const copy = mozel.chrome.locator('.pw-row').getByRole('button', { name: 'Password' });
  await copy.click();
  await expect(question(mozel).locator('.title')).toHaveText('Copy the password?');
  await expect(question(mozel).locator('.notch.up')).toBeVisible();
  const [button, card] = await Promise.all([copy.boundingBox(), question(mozel).boundingBox()]);
  expect(card!.y).toBeGreaterThanOrEqual(button!.y + button!.height);
  expect(card!.x).toBeLessThan(button!.x + button!.width / 2);
  await expect(question(mozel).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await mozel.ask.keyboard.press('Enter');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Not copied');
  expect((await stand()).board).toBe('');
  await copy.click();
  await answer(mozel, 'Copy');
  await expect.poll(async () => (await stand()).board).toBe('correct horse battery');
  await expect(question(mozel)).toHaveCount(0);
  await mozel.chrome.locator('.pw-row .iconbtn[title="Delete"]').click();
  await expect(question(mozel).locator('.title')).toHaveText('Delete this saved password?');
  // The keyboard starts on Cancel: Enter keeps the password.
  await expect(question(mozel).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await mozel.ask.keyboard.press('Enter');
  await expect(question(mozel)).toHaveCount(0);
  await expect(mozel.chrome.locator('.pw-row')).toHaveCount(1);
  await mozel.chrome.locator('.pw-row .iconbtn[title="Delete"]').click();
  await answer(mozel, 'Delete Password');
  await expect(mozel.chrome.locator('.pw-row')).toHaveCount(0);
  expect(await bridge('pw:for-tab', { itemId })).toEqual([]);
  expect(await readFile(path.join(userData, 'passwords.json'), 'utf8')).not.toContain('me@example.com');
});
