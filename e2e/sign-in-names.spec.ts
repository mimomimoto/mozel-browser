// Whose login it is: the name of a sign-in that asks for it on a page of its own, before the
// password (the shape of AWS's, Google's and Microsoft's), a hidden field the page marked as the
// username, an account beside the name (a cloud console's account id), a login kept without a name
// that is given one, the name and site changed in Settings, the hosts of one site (regional sign-in
// hosts) offering each other's logins, and the Passwords app's CSV export imported.
//
// Nothing leaves the machine. The pages come from one https server of the test with a certificate
// made for the run, under names the instance is told to send to this machine. The Keychain is a
// stand-in (`--use-mock-keychain`).
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';

let mozel: App;
let server: https.Server;
let dir = '';

const HOSTS = ['signin.cloud.test', 'us-east-2.signin.cloud.test', 'us-west-2.signin.cloud.test', 'hidden.test', 'console.test', 'named.test'];
const DONE = '<!doctype html><title>Welcome</title><body><h1>Welcome</h1></body>';
const PAGES: Record<string, string> = {
  // The first step: the name alone (an email field with no word that says so), sent to the region's own host.
  'signin.cloud.test/': `<!doctype html><title>Step one</title><body><form method="get" action="https://us-east-2.signin.cloud.test/password">
<input id="u" type="email" name="q1"><button id="next">Next</button></form></body>`,
  // The second step: the name is only shown as text.
  'us-east-2.signin.cloud.test/password': `<!doctype html><title>Step two</title><body><p>Signing in as the one you named</p><form method="post" action="/welcome">
<input id="p" type="password" name="pw"><button id="go">Sign in</button></form></body>`,
  'us-west-2.signin.cloud.test/password': `<!doctype html><title>Step two in the west</title><body><form method="post" action="/welcome">
<input id="p" type="password" name="pw"><button id="go">Sign in</button></form></body>`,
  // A password page that carries the name in a hidden field it marked as the username.
  'hidden.test/login': `<!doctype html><title>Welcome back</title><body><form method="post" action="/welcome"><p>Welcome back</p>
<input type="hidden" name="who" autocomplete="username" value="hid@den.test"><input id="p" type="password" name="pw"><button id="go">Sign in</button></form></body>`,
  // A cloud console: the account, the user's name in it, the password.
  'console.test/login': `<!doctype html><title>Console sign-in</title><body><form method="post" action="/welcome">
<label>Account ID (12 digits) or account alias <input id="account" name="account"></label>
<label>IAM user name <input id="u" name="username"></label>
<label>Password <input id="p" type="password" name="password"></label><button id="go">Sign in</button></form></body>`,
  'console.test/login-again': `<!doctype html><title>Console again</title><body><form method="post" action="/welcome">
<label>Account ID (12 digits) or account alias <input id="account" name="account"></label>
<label>IAM user name <input id="u" name="username"></label>
<label>Password <input id="p" type="password" name="password"></label><button id="go">Sign in</button></form></body>`,
  'named.test/login': `<!doctype html><title>Named sign-in</title><body><form method="post" action="/welcome">
<input id="u" name="email" autocomplete="username"><input id="p" type="password" name="pw"><button id="go">Sign in</button></form></body>`,
};

const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (url: string, ready: string): Promise<Page> => {
  await bridge('item:open-url', { input: url, background: false });
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === url), { timeout: 15_000 }).toBe(true);
  const page = mozel.app.windows().find((p) => p.url() === url)!;
  await page.waitForSelector(ready);
  return page;
};
const fillPage = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/fill.html'))!;
/** The list under a field, as drawn: its rows' words, while its view is on screen. */
const listed = async (): Promise<string[]> => {
  const up = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/fill.html') && v.getVisible()));
  if (!up) return [];
  return fillPage().evaluate(() => [...document.querySelectorAll('.row')].map((row) => [row.querySelector('.title'), row.querySelector('.detail')].flatMap((el) => (el?.textContent ? [el.textContent] : [])).join(' · ')));
};
const typeInto = async (page: Page, selector: string, text: string): Promise<void> => {
  await page.click(selector);
  await page.keyboard.type(text);
};
const entries = async (): Promise<Array<{ host: string; username: string; account?: string }>> =>
  ((await bridge('pw:list')) as { entries: Array<{ host: string; username: string; account?: string }> }).entries.map(({ host, username, account }) => ({ host, username, ...(account ? { account } : {}) }));

test.beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-names-')));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=signin.cloud.test', '-addext', `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(',')}`], { stdio: 'ignore' });
  server = https.createServer({ key: await readFile(path.join(dir, 'key.pem')), cert: await readFile(path.join(dir, 'cert.pem')) }, (req, res) => {
    // What a form sends is read and dropped: nothing of it is kept or answered back.
    req.resume();
    const url = new URL(req.url ?? '/', `https://${req.headers.host ?? 'none'}`);
    const body = req.method === 'POST' && url.pathname === '/welcome' ? DONE : PAGES[`${url.hostname}${url.pathname}`];
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  // One element of the argument list: the names go to this machine, nowhere else.
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', `--host-resolver-rules=${HOSTS.map((h) => `MAP ${h}:443 127.0.0.1:${port}`).join(', ')}`, '--ignore-certificate-errors'] });
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-mock-keychain'))).toBe(true);
  // Before any page is opened: the names go where they should (main's own request, answered by the test's server).
  expect(await mozel.app.evaluate(async ({ net }, url) => (await net.fetch(url)).status, 'https://hidden.test/login')).toBe(200);
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a sign-in that asks for the name on a page of its own: the password on the next host of the site is saved with that name', async () => {
  const first = await open('https://signin.cloud.test/', '#u');
  await typeInto(first, '#u', 'me@cloud.test');
  await first.click('#next');
  await expect(first).toHaveTitle('Step two');
  await typeInto(first, '#p', 'two steps up');
  await first.click('#go');
  await expect(first).toHaveTitle('Welcome');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for us-east-2.signin.cloud.test?');
  await expect(question(mozel).locator('.detail')).toHaveText('me@cloud.test · ••••••••');
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved password for us-east-2.signin.cloud.test');
  expect(await entries()).toEqual([{ host: 'us-east-2.signin.cloud.test', username: 'me@cloud.test' }]);
});

test('another region’s host of the same site offers that login under its field, marked; the first step offers the name', async () => {
  // The login of the test before, kept again here (the same one: a host and a name are one login) so that this test stands alone.
  await bridge('pw:save', { host: 'us-east-2.signin.cloud.test', username: 'me@cloud.test', password: 'two steps up' });
  const west = await open('https://us-west-2.signin.cloud.test/password', '#p');
  await west.click('#p');
  await expect.poll(listed).toEqual(['me@cloud.test · Saved for us-east-2.signin.cloud.test']);
  // Nothing is filled before a pick.
  expect(await west.inputValue('#p')).toBe('');
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => west.inputValue('#p')).toBe('two steps up');
  // The step that asks for the name alone: the list stands under it, and a pick puts the name in.
  const first = await open('https://signin.cloud.test/', '#u');
  await first.click('#u');
  await expect.poll(listed).toEqual(['me@cloud.test · Saved for us-east-2.signin.cloud.test']);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => first.inputValue('#u')).toBe('me@cloud.test');
});

test('a password page that keeps the name in a hidden field marked as the username is saved with it', async () => {
  const page = await open('https://hidden.test/login', '#p');
  await typeInto(page, '#p', 'hidden in plain sight');
  await page.click('#go');
  await expect(page).toHaveTitle('Welcome');
  await expect(question(mozel).locator('.detail')).toHaveText('hid@den.test · ••••••••');
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved password for hidden.test');
  expect(await entries()).toContainEqual({ host: 'hidden.test', username: 'hid@den.test' });
});

test('a cloud console’s account beside the name is kept with the login and filled again', async () => {
  const page = await open('https://console.test/login', '#p');
  await typeInto(page, '#account', '123456789012');
  await typeInto(page, '#u', 'deploy');
  await typeInto(page, '#p', 'in the account');
  await page.click('#go');
  await expect(page).toHaveTitle('Welcome');
  await expect(question(mozel).locator('.detail')).toHaveText('deploy · account 123456789012 · ••••••••');
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved password for console.test');
  expect(await entries()).toContainEqual({ host: 'console.test', username: 'deploy', account: '123456789012' });
  const again = await open('https://console.test/login-again', '#p');
  await again.click('#u');
  await expect.poll(listed).toEqual(['deploy · Account 123456789012']);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => again.inputValue('#p')).toBe('in the account');
  expect(await again.inputValue('#u')).toBe('deploy');
  expect(await again.inputValue('#account')).toBe('123456789012');
});

test('a login kept without a name is given the name of the next sign-in with its password', async () => {
  await bridge('pw:save', { host: 'named.test', username: '', password: 'nameless so far' });
  const page = await open('https://named.test/login', '#p');
  await typeInto(page, '#u', 'who@named.test');
  await typeInto(page, '#p', 'nameless so far');
  await page.click('#go');
  await expect(page).toHaveTitle('Welcome');
  await expect(question(mozel).locator('.title')).toHaveText('Save the username for named.test?');
  await expect(question(mozel).locator('.detail')).toHaveText('who@named.test · ••••••••');
  await expect(question(mozel).getByRole('button')).toHaveText(['Not Now', 'Update']);
  await answer(mozel, 'Update');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved the username for named.test');
  expect((await entries()).filter((e) => e.host === 'named.test')).toEqual([{ host: 'named.test', username: 'who@named.test' }]);
});

test('Settings changes a saved login’s site, username and account; the password stays', async () => {
  await bridge('pw:save', { host: 'edit.test', username: '', password: 'kept as it was' });
  await mozel.chrome.locator('.dock button[title^="Settings"]').click();
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: 'Passwords' }).click();
  const row = mozel.chrome.locator('.pw-row', { has: mozel.chrome.locator('.origin', { hasText: /^edit\.test$/ }) });
  await expect(row.locator('.decisions')).toContainText('(no username)');
  await row.getByRole('button', { name: 'Edit site and username' }).click();
  const edit = mozel.chrome.locator('.pw-edit');
  // The keyboard is in the username's field, where the change is wanted most.
  await expect(edit.getByRole('textbox', { name: 'Username' })).toBeFocused();
  await mozel.chrome.keyboard.type('found@edit.test');
  await edit.getByRole('textbox', { name: 'Site' }).fill('login.edit.test');
  await edit.getByRole('textbox', { name: 'Account' }).fill('team-7');
  await edit.getByRole('textbox', { name: 'Account' }).press('Enter');
  await expect(edit).toHaveCount(0);
  const changed = mozel.chrome.locator('.pw-row', { has: mozel.chrome.locator('.origin', { hasText: /^login\.edit\.test$/ }) });
  await expect(changed.locator('.decisions')).toContainText('found@edit.test · account team-7');
  expect(await entries()).toContainEqual({ host: 'login.edit.test', username: 'found@edit.test', account: 'team-7' });
  // The same password, unopened: what Show or a fill gives is what was kept.
  const id = ((await bridge('pw:list')) as { entries: Array<{ id: string; host: string }> }).entries.find((e) => e.host === 'login.edit.test')!.id;
  const kept = JSON.parse(await readFile(path.join(mozel.userData, 'passwords.json'), 'utf8')) as { entries: Array<{ id: string; secret: string }> };
  const secret = kept.entries.find((e) => e.id === id)!.secret;
  expect(await mozel.app.evaluate(({ safeStorage }, sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')), secret)).toBe('kept as it was');
  // Escape leaves a change unmade; a second login under the same three is refused.
  await changed.getByRole('button', { name: 'Edit site and username' }).click();
  await mozel.chrome.keyboard.press('Escape');
  await expect(mozel.chrome.locator('.pw-edit')).toHaveCount(0);
  await expect(bridge('pw:edit', { id, host: 'named.test', username: 'who@named.test', account: '' })).rejects.toThrow(/already saved/);
});

test('the Passwords app’s CSV export is imported; where the file is is said, and it can go to the Trash', async () => {
  const csv = path.join(dir, 'Passwords.csv');
  const bom = String.fromCharCode(0xfeff);
  await writeFile(csv, `${bom}Title,URL,Username,Password,Notes,OTPAuth\r\nimported.test (me),https://imported.test/,me@imported.test,"from, the app",,\r\n`);
  await mozel.app.evaluate(({ dialog, shell }, file) => {
    const g = globalThis as unknown as { __trashed: string[] };
    g.__trashed = [];
    (dialog as unknown as { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> }).showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [file] });
    // The test's file is not put in the user's Trash: the call is recorded instead.
    (shell as unknown as { trashItem: (p: string) => Promise<void> }).trashItem = (p) => {
      g.__trashed.push(p);
      return Promise.resolve();
    };
  }, csv);
  expect(await bridge('pw:import-csv')).toEqual({ imported: 1, skipped: 0 });
  expect(await entries()).toContainEqual({ host: 'imported.test', username: 'me@imported.test' });
  await expect(question(mozel).locator('.title')).toHaveText('The CSV file still holds every password in clear text');
  await expect(question(mozel).locator('.detail')).toHaveText(`It is at ${csv}. Mozel read it and kept no copy.`);
  await answer(mozel, 'Move to Trash');
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __trashed: string[] }).__trashed)).toEqual([csv]);
  // Nothing of the file is kept in the profile but the sealed login.
  const kept = await readFile(path.join(mozel.userData, 'passwords.json'), 'utf8');
  expect(kept).toContain('me@imported.test');
  expect(kept).not.toContain('from, the app');
});
