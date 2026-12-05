// What a browser's password manager does unasked, from end to end (main/autofill.ts):
// a login sent on a page is offered for saving beside the address, saved, and offered again under the
// field on the next visit; an update; Never for This Site; a login sent by a script; no offer in a
// private space or on an http page; a card on an https page, saved with its last four, filled only
// after a proof, its security code never kept.
//
// Nothing leaves the machine. The pages come from servers of the test: loopback http for logins, and
// for the card a server with a certificate made for the run under a name that the instance is told
// to send to this machine (`shop.test`, `plain.test`). The Keychain is a stand-in
// (`--use-mock-keychain`), and so is Touch ID.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';

let mozel: App;
let plain: http.Server;
let secure: https.Server;
let site = '';
let other = '';
let plainSite = '';
const SHOP = 'https://shop.test';

const LOGIN = (title: string) => `<!doctype html><title>${title}</title><body><h1>${title}</h1>
<form method="post" action="/welcome"><input id="u" name="email" type="email" autocomplete="username" placeholder="Email">
<input id="p" name="password" type="password" autocomplete="current-password" placeholder="Password"><button id="go">Sign in</button></form></body>`;
// A login sent by a script: the form never navigates; once the server says yes it is taken away.
const SCRIPTED = `<!doctype html><title>Scripted sign-in</title><body><div id="box"><input id="u" placeholder="Username"><input id="p" type="password" placeholder="Password">
<button id="go" type="button">Sign in</button></div><p id="said"></p><script>
document.getElementById('go').addEventListener('click', async () => {
  const response = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ u: document.getElementById('u').value }) });
  if (response.ok) { document.getElementById('box').remove(); document.getElementById('said').textContent = 'Signed in'; }
});
</script></body>`;
const PAY = (title: string) => `<!doctype html><title>${title}</title><body><h1>${title}</h1><form method="post" action="/paid">
<input id="number" name="cardnumber" autocomplete="cc-number" inputmode="numeric" placeholder="Card number">
<input id="name" name="ccname" autocomplete="cc-name" placeholder="Name on card">
<input id="exp" name="exp-date" autocomplete="cc-exp" placeholder="MM / YY">
<input id="cvc" name="cvc" autocomplete="cc-csc" placeholder="CVC"><button id="pay">Pay</button></form></body>`;
const DONE = (title: string) => `<!doctype html><title>${title}</title><body><h1>${title}</h1></body>`;
/** A page with a sign-in frame from another site. */
const EMBED = (title: string, frame: string) => `<!doctype html><title>${title}</title><body style="margin:0;padding:40px 60px"><h1>${title}</h1>
<iframe id="signin" src="${frame}" style="width:380px;height:240px;border:1px solid #888;padding:6px"></iframe></body>`;
// A checkout whose card fields are frames of a payment provider (another site, as Stripe's are), beside a frame of a third.
const STRIPE = `<!doctype html><title>Checkout with frames</title><body><h1>Checkout with frames</h1>
<input id="name" autocomplete="cc-name" placeholder="Name on card">
<iframe id="num" src="https://pay.test/card-number" style="width:320px;height:60px;border:0"></iframe>
<iframe id="exp" src="https://pay.test/card-exp" style="width:200px;height:60px;border:0"></iframe>
<iframe id="ad" src="https://ads.test/card-number" style="width:320px;height:60px;border:0"></iframe></body>`;
const FIELD = (id: string, auto: string, placeholder: string) => `<!doctype html><title>${placeholder}</title><body style="margin:8px"><input id="${id}" autocomplete="${auto}" placeholder="${placeholder}"></body>`;

const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (url: string): Promise<{ itemId: string; page: Page }> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === url), { timeout: 15_000 }).toBe(true);
  const page = mozel.app.windows().find((p) => p.url() === url)!;
  await page.waitForSelector('#u, #number');
  return { itemId, page };
};
const fillPage = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/fill.html'))!;
/** A page whose fields are in a frame: open when the frame has drawn its form. */
const openFramed = async (url: string, frame: string): Promise<{ itemId: string; page: Page }> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === url), { timeout: 15_000 }).toBe(true);
  const page = mozel.app.windows().find((p) => p.url() === url)!;
  await expect.poll(() => page.frameLocator(`#${frame}`).locator('input').count(), { timeout: 15_000 }).toBeGreaterThan(0);
  return { itemId, page };
};
/** The list under a field, as drawn: its rows' words, while its view is on screen. */
const listed = async (): Promise<string[]> => {
  const up = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/fill.html') && v.getVisible()));
  if (!up) return [];
  return fillPage().evaluate(() => [...document.querySelectorAll('.row')].map((row) => [row.querySelector('.title'), row.querySelector('.detail')].flatMap((el) => (el?.textContent ? [el.textContent] : [])).join(' · ')));
};
interface Stand {
  proofs: string[];
  proves: boolean;
}
const stand = () => mozel.app.evaluate(() => ({ ...(globalThis as unknown as { __stand: Stand }).__stand }));
/** Touch ID is a stand-in: it records what it was asked and proves only when told to. */
const standIn = () =>
  mozel.app.evaluate(({ systemPreferences }) => {
    const g = globalThis as unknown as { __stand: Stand };
    g.__stand = { proofs: [], proves: false };
    const touch = systemPreferences as unknown as { canPromptTouchID: () => boolean; promptTouchID: (reason: string) => Promise<void> };
    touch.canPromptTouchID = () => true;
    touch.promptTouchID = (reason) => {
      g.__stand.proofs.push(reason);
      return g.__stand.proves ? Promise.resolve() : Promise.reject(new Error('cancelled'));
    };
  });
/** Sends a login: typed as a person types (trusted input), then the button pressed. */
const signIn = async (page: Page, username: string, password: string): Promise<void> => {
  await page.click('#u');
  await page.keyboard.type(username);
  await page.click('#p');
  await page.keyboard.type(password);
  await page.click('#go');
};
/** No question comes, at a moment when it would have come by now: the page that answers the form is drawn, and a second has passed. */
const noOffer = async (page: Page, title: string): Promise<void> => {
  await expect(page).toHaveTitle(title);
  await page.waitForTimeout(1_500);
  await expect(question(mozel)).toHaveCount(0);
};

test.beforeAll(async () => {
  const pages: Record<string, string> = {
    '/login': LOGIN('Sign in'),
    '/login-again': LOGIN('Sign in again'),
    '/login-update': LOGIN('Sign in with a new password'),
    '/login-never': LOGIN('Sign in elsewhere'),
    '/login-private': LOGIN('Sign in privately'),
    '/login-plain': LOGIN('Sign in on http'),
    '/scripted': SCRIPTED,
    '/scripted-press': SCRIPTED,
    '/scripted-tab': SCRIPTED,
    '/pay': PAY('Checkout'),
    '/pay-again': PAY('Checkout again'),
    '/frame-login': LOGIN('Sign in in a frame'),
    '/frame-login-again': LOGIN('Sign in in a frame again'),
    '/stripe': STRIPE,
    '/card-number': FIELD('number', 'cc-number', 'Card number'),
    '/card-exp': FIELD('exp', 'cc-exp', 'MM / YY'),
  };
  const serve = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    // What a form sends is read and dropped: nothing of it is kept or answered back.
    req.resume();
    if (req.method === 'POST' && pathname === '/api/login') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    const embed = pathname === '/embed' ? EMBED('A page with a sign-in frame', `${other}/frame-login`) : pathname === '/embed-again' ? EMBED('The same page again', `${other}/frame-login-again`) : undefined;
    const body = req.method === 'POST' && pathname === '/welcome' ? DONE('Welcome') : req.method === 'POST' && pathname === '/paid' ? DONE('Paid') : (embed ?? pages[pathname]);
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  };
  plain = http.createServer(serve);
  await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
  const port = (plain.address() as AddressInfo).port;
  site = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
  plainSite = 'http://plain.test';
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-autofill-')));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=shop.test', '-addext', 'subjectAltName=DNS:shop.test,DNS:pay.test,DNS:ads.test'], { stdio: 'ignore' });
  secure = https.createServer({ key: await readFile(path.join(dir, 'key.pem')), cert: await readFile(path.join(dir, 'cert.pem')) }, serve);
  await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve));
  const securePort = (secure.address() as AddressInfo).port;
  // One element of the argument list: the two names go to this machine, nowhere else.
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain', `--host-resolver-rules=MAP shop.test:443 127.0.0.1:${securePort}, MAP pay.test:443 127.0.0.1:${securePort}, MAP ads.test:443 127.0.0.1:${securePort}, MAP plain.test:80 127.0.0.1:${port}`, '--ignore-certificate-errors'] });
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-mock-keychain'))).toBe(true);
  // Before any page is opened: the names go where they should (main's own request, answered by the test's server).
  expect(await mozel.app.evaluate(async ({ net }, url) => (await net.fetch(url)).status, `${plainSite}/login-plain`)).toBe(200);
  await standIn();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  plain.closeAllConnections();
  secure.closeAllConnections();
  await new Promise<void>((resolve) => plain.close(() => resolve()));
  await new Promise<void>((resolve) => secure.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a login sent on a page is offered beside the address without taking the keyboard; Save keeps it sealed', async () => {
  const { page } = await open(`${site}/login`);
  await signIn(page, 'me@example.com', 'correct horse battery');
  await expect(page).toHaveTitle('Welcome');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for 127.0.0.1?');
  await expect(question(mozel).locator('.detail')).toHaveText('me@example.com · ••••••••');
  await expect(question(mozel).getByRole('button')).toHaveText(['Never for This Site', 'Not Now', 'Save']);
  // An offer: the page keeps the keyboard; the card stands beside the address, not over the whole window.
  expect(await mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith('/ask.html'))!.isFocused())).toBe(false);
  await expect(question(mozel).getByRole('button', { name: 'Save' })).not.toBeFocused();
  const view = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/ask.html'))!.getBounds());
  expect(view.width).toBeLessThan(420);
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved password for 127.0.0.1');
  const list = (await bridge('pw:list')) as { entries: Array<{ host: string; username: string }> };
  expect(list.entries.map((e) => [e.host, e.username])).toEqual([['127.0.0.1', 'me@example.com']]);
  const text = await readFile(path.join(mozel.userData, 'passwords.json'), 'utf8');
  expect(text).toContain('me@example.com');
  expect(text).not.toContain('correct horse');
});

test('on the next visit the login is offered under the field it belongs in; picking it fills the form', async () => {
  const { page } = await open(`${site}/login-again`);
  await page.click('#u');
  await expect.poll(listed).toEqual(['me@example.com']);
  // Shown, the list has not taken the keyboard.
  expect(await mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith('/fill.html'))!.isFocused())).toBe(false);
  // Under the field, in the page's own column: the list's top is the field's bottom and a little.
  const [field, list] = await Promise.all([
    page.evaluate(() => document.getElementById('u')!.getBoundingClientRect().toJSON() as DOMRect),
    mozel.app.evaluate(({ BrowserWindow }) => {
      const children = BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children;
      const fill = children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/fill.html'))!;
      const tab = children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/login-again'))!;
      return { fill: fill.getBounds(), tab: tab.getBounds() };
    }),
  ]);
  // Its place as laid out (the card comes in with a transform, which a box measured mid-way would carry).
  const card = await fillPage().evaluate(() => {
    const el = document.querySelector<HTMLElement>('.card')!;
    return { x: el.offsetLeft, y: el.offsetTop };
  });
  expect(Math.abs(list.fill.y + card.y - (list.tab.y + field.bottom + 4))).toBeLessThanOrEqual(2);
  expect(Math.abs(list.fill.x + card.x - (list.tab.x + field.x))).toBeLessThanOrEqual(2);
  // Nothing is filled before a pick.
  expect(await page.inputValue('#p')).toBe('');
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => page.inputValue('#p')).toBe('correct horse battery');
  expect(await page.inputValue('#u')).toBe('me@example.com');
  await expect.poll(listed).toEqual([]);
  // The keys work as browsers have them: down to the row, Return fills. (Sent as the system sends a key:
  // Playwright's own keys reach the page past the main process, where the list hears them.)
  await page.evaluate(() => {
    (document.getElementById('p') as HTMLInputElement).value = '';
    (document.getElementById('u') as HTMLInputElement).blur();
  });
  await page.click('#p');
  await expect.poll(listed).toEqual(['me@example.com']);
  const key = (keyCode: string) =>
    mozel.app.evaluate(({ webContents }, [code, url]) => {
      const tab = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
      tab.sendInputEvent({ type: 'keyDown', keyCode: code });
      tab.sendInputEvent({ type: 'keyUp', keyCode: code });
    }, [keyCode, `${site}/login-again`] as const);
  await key('Down');
  await expect(fillPage().locator('.row[aria-selected="true"]')).toHaveCount(1);
  await key('Return');
  await expect.poll(() => page.inputValue('#p')).toBe('correct horse battery');
  // Return went to the list, not to the form: the page is still the one with the form.
  await expect(page).toHaveTitle('Sign in again');
  // A fill is not a typed login: sending it offers nothing.
  await page.click('#go');
  await noOffer(page, 'Welcome');
});

test('the same name with another password is offered as an update, and the saved one is replaced', async () => {
  const { page } = await open(`${site}/login-update`);
  await signIn(page, 'me@example.com', 'a newer password');
  await expect(question(mozel).locator('.title')).toHaveText('Update password for 127.0.0.1?');
  await expect(question(mozel).getByRole('button')).toHaveText(['Not Now', 'Update']);
  await answer(mozel, 'Update');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Updated password for 127.0.0.1');
  const list = (await bridge('pw:list')) as { entries: Array<{ id: string; username: string }> };
  expect(list.entries.map((e) => e.username)).toEqual(['me@example.com']);
  const again = await open(`${site}/login-again`);
  expect(await bridge('pw:fill', { itemId: again.itemId })).toEqual({ ok: true });
  expect(await again.page.inputValue('#p')).toBe('a newer password');
});

test('Never for This Site: that host is asked no more, and Settings can take it back', async () => {
  const first = await open(`${other}/login-never`);
  await signIn(first.page, 'me@example.com', 'elsewhere');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for localhost?');
  await answer(mozel, 'Never for This Site');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Mozel won’t offer to save passwords for localhost');
  expect(await bridge('pw:never')).toEqual({ hosts: ['localhost'] });
  const second = await open(`${other}/login-never`);
  await signIn(second.page, 'someone@example.com', 'another');
  await noOffer(second.page, 'Welcome');
  expect(((await bridge('pw:list')) as { entries: Array<{ host: string }> }).entries.map((e) => e.host)).toEqual(['127.0.0.1']);
  await bridge('pw:never-remove', { host: 'localhost' });
  expect(await bridge('pw:never')).toEqual({ hosts: [] });
});

test('a login sent by a script, with no navigation, is offered once its form is gone', async () => {
  const { page } = await open(`${site}/scripted`);
  await signIn(page, 'script-user', 'sent by fetch');
  await expect(page.locator('#said')).toHaveText('Signed in');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for 127.0.0.1?');
  await expect(question(mozel).locator('.detail')).toHaveText('script-user · ••••••••');
  await answer(mozel, 'Not Now');
  await expect(question(mozel)).toHaveCount(0);
  expect(((await bridge('pw:list')) as { entries: unknown[] }).entries).toHaveLength(1);
});

test('an offer goes when the user goes on: a press in the page a moment after it came, another tab in front', async () => {
  const first = await open(`${site}/scripted-press`);
  await signIn(first.page, 'goes-on', 'pressed away');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for 127.0.0.1?');
  // Right after it came, a press is still the sign-in's own: the offer stays.
  await first.page.waitForTimeout(1_700);
  await first.page.click('#said');
  await expect(question(mozel)).toHaveCount(0);
  const second = await open(`${site}/scripted-tab`);
  await signIn(second.page, 'goes-on', 'tab away');
  await expect(question(mozel).locator('.title')).toHaveText('Save password for 127.0.0.1?');
  await open(`${site}/login-again`);
  await expect(question(mozel)).toHaveCount(0);
  // Back on its tab, it is not asked again: what was not answered is not kept.
  await bridge('item:activate', { itemId: second.itemId });
  await second.page.waitForTimeout(800);
  await expect(question(mozel)).toHaveCount(0);
  expect(((await bridge('pw:list')) as { entries: Array<{ username: string }> }).entries.map((e) => e.username)).toEqual(['me@example.com']);
});

test('nothing is offered in a private space, nor on an http page of another machine', async () => {
  const home = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await bridge('space:create', { name: 'Secret', private: true });
  const secret = await open(`${site}/login-private`);
  await signIn(secret.page, 'private@example.com', 'in private');
  await noOffer(secret.page, 'Welcome');
  await bridge('space:activate', { spaceId: home });
  const insecure = await open(`${plainSite}/login-plain`);
  await signIn(insecure.page, 'plain@example.com', 'on http');
  await noOffer(insecure.page, 'Welcome');
  expect(((await bridge('pw:list')) as { entries: unknown[] }).entries).toHaveLength(1);
});

test('a card sent on an https page is offered and kept by its last four; its security code never; filling it asks for a proof', async () => {
  const { page } = await open(`${SHOP}/pay`);
  await page.click('#number');
  await page.keyboard.type('4242 4242 4242 4242');
  await page.click('#name');
  await page.keyboard.type('Mina Sato');
  await page.click('#exp');
  await page.keyboard.type('12/34');
  await page.click('#cvc');
  await page.keyboard.type('987');
  await page.click('#pay');
  await expect(page).toHaveTitle('Paid');
  await expect(question(mozel).locator('.title')).toHaveText('Save this card?');
  await expect(question(mozel).locator('.detail')).toHaveText('Visa •••• 4242 · expires 12/34');
  await expect(question(mozel).locator('.note')).toHaveText('The number is sealed with your Keychain. The security code is never kept.');
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved Visa •••• 4242');
  const cards = (await bridge('card:list')) as { cards: Array<{ brand: string; last4: string; expMonth: number; expYear: number }> };
  expect(cards.cards.map((c) => [c.brand, c.last4, c.expMonth, c.expYear])).toEqual([['Visa', '4242', 12, 2034]]);
  // On disk: the last four and the expiry can be read; the number, the name and the security code cannot.
  const text = await readFile(path.join(mozel.userData, 'cards.json'), 'utf8');
  expect(text).toContain('"4242"');
  for (const secret of ['4242424242424242', '4242 4242', 'Mina', '987', 'cvc', 'csc']) expect(text).not.toContain(secret);

  // Under the number field of the next checkout: the card, by its network and last four. A pick asks for the proof first.
  const next = await open(`${SHOP}/pay-again`);
  await next.page.click('#number');
  await expect.poll(listed).toEqual(['Visa •••• 4242 · 12/34']);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(async () => (await stand()).proofs).toEqual(['fill in the Visa card ending in 4242']);
  // Refused: nothing is filled.
  await next.page.waitForTimeout(300);
  expect(await next.page.inputValue('#number')).toBe('');
  await mozel.app.evaluate(() => ((globalThis as unknown as { __stand: Stand }).__stand.proves = true));
  await next.page.click('#name');
  await next.page.click('#number');
  await expect.poll(listed).toEqual(['Visa •••• 4242 · 12/34']);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => next.page.inputValue('#number')).toBe('4242424242424242');
  expect([await next.page.inputValue('#name'), await next.page.inputValue('#exp'), await next.page.inputValue('#cvc')]).toEqual(['Mina Sato', '12/34', '']);
  expect((await stand()).proofs).toHaveLength(2);

  // Settings › Passwords lists it in its Cards part: the network, the last four, the expiry.
  await mozel.chrome.locator('.dock button[title^="Settings"]').click();
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: 'Passwords' }).click();
  const row = mozel.chrome.locator('.card-row');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.origin')).toHaveText('Visa •••• 4242');
  await expect(row.locator('.decisions')).toContainText('12/34');

  // The export of Mozel's data carries neither the card nor a password.
  const file = path.join(mozel.userData, 'export.json');
  await mozel.app.evaluate(({ dialog }, to) => {
    (dialog as unknown as { showSaveDialog: () => Promise<{ canceled: boolean; filePath: string }> }).showSaveDialog = () => Promise.resolve({ canceled: false, filePath: to });
  }, file);
  await bridge('data:export');
  const exported = await readFile(file, 'utf8');
  for (const secret of ['4242424242424242', 'Mina Sato', 'a newer password', 'correct horse']) expect(exported).not.toContain(secret);
  await mozel.chrome.keyboard.press('Escape');
});

test('a sign-in frame of another site is covered: its login is offered under its own host and offered again under its field', async () => {
  const embed = await openFramed(`${site}/embed`, 'signin');
  const frame = embed.page.frameLocator('#signin');
  await frame.locator('#u').click();
  await embed.page.keyboard.type('framed@example.com');
  await frame.locator('#p').click();
  await embed.page.keyboard.type('a framed secret');
  await frame.locator('#go').click();
  await expect(frame.locator('h1')).toHaveText('Welcome');
  // The frame's own host, not the page's: the login belongs to the site the frame is from.
  await expect(question(mozel).locator('.title')).toHaveText('Save password for localhost?');
  await expect(question(mozel).locator('.detail')).toHaveText('framed@example.com · ••••••••');
  await answer(mozel, 'Save');
  await expect(mozel.chrome.locator('.toast')).toHaveText('Saved password for localhost');
  // Again: under the frame's field, where the frame stands in the page.
  const again = await openFramed(`${site}/embed-again`, 'signin');
  const inner = again.page.frameLocator('#signin');
  await inner.locator('#u').click();
  await expect.poll(listed).toEqual(['framed@example.com']);
  const [frameBox, fieldBox, views] = await Promise.all([
    again.page.evaluate(() => {
      const f = document.getElementById('signin')!;
      const r = f.getBoundingClientRect();
      return { x: r.x + f.clientLeft + 6, y: r.y + f.clientTop + 6 };
    }),
    inner.locator('#u').evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect),
    mozel.app.evaluate(({ BrowserWindow }) => {
      const children = BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children;
      const find = (end: string) => children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith(end))!.getBounds();
      return { fill: find('/fill.html'), tab: find('/embed-again') };
    }),
  ]);
  const card = await fillPage().evaluate(() => {
    const el = document.querySelector<HTMLElement>('.card')!;
    return { x: el.offsetLeft, y: el.offsetTop };
  });
  expect(Math.abs(views.fill.y + card.y - (views.tab.y + frameBox.y + fieldBox.bottom + 4))).toBeLessThanOrEqual(2);
  expect(Math.abs(views.fill.x + card.x - (views.tab.x + frameBox.x + fieldBox.x))).toBeLessThanOrEqual(2);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => inner.locator('#p').inputValue()).toBe('a framed secret');
  expect(await inner.locator('#u').inputValue()).toBe('framed@example.com');
});

test('a card goes into the payment provider’s frame the user focused, its name into the page, and nothing into a third site’s frame', async () => {
  const { page } = await openFramed(`${SHOP}/stripe`, 'num');
  for (const id of ['exp', 'ad']) await expect.poll(() => page.frameLocator(`#${id}`).locator('input').count()).toBe(1);
  await page.frameLocator('#num').locator('#number').click();
  await expect.poll(listed).toEqual(['Visa •••• 4242 · 12/34']);
  await fillPage().locator('.row').first().dispatchEvent('mousedown', { button: 0 });
  await expect.poll(() => page.frameLocator('#num').locator('#number').inputValue()).toBe('4242424242424242');
  expect(await page.frameLocator('#exp').locator('#exp').inputValue()).toBe('12/34');
  expect(await page.inputValue('#name')).toBe('Mina Sato');
  expect(await page.frameLocator('#ad').locator('#number').inputValue()).toBe('');
});
