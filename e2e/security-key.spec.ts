// Security keys. Chrome shows its own sheet while a page waits for a security key ("Use your security key… touch it");
// Electron gives none and tells the app nothing. Mozel's card says it beside the tab's address while Chromium waits
// for the touch.
//
// The keys are Chromium's virtual authenticators (the DevTools protocol's WebAuthn domain, on the
// tab's own web contents): a key that is not touched waits as a real one does, and "touching" is a
// second key, plugged in and touched at once (a virtual key that waits cannot be touched later: the
// protocol's presence switch does not reach a request already sent). The site is a page of
// this machine (`localhost` is a relying party WebAuthn accepts); no real key, no real site.
// Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let site = '';
let count = 0;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);

/** The site's page. Its buttons are the page's own calls; what it heard is in #said. */
const PAGE = `<!doctype html><title>Keys</title><body style="font:16px system-ui;margin:40px"><h1>Keys</h1><p id="said">nothing yet</p><script>
const rp = { name: 'Keys', id: location.hostname };
const said = (text) => { document.getElementById('said').textContent = text; return text; };
window.ids = {};
window.register = (name, o = {}) => navigator.credentials.create({ publicKey: {
  rp, user: { id: new TextEncoder().encode(name), name: name.toLowerCase() + '@keys.test', displayName: name },
  challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
  timeout: o.timeout || 60000,
  authenticatorSelection: { authenticatorAttachment: 'cross-platform', residentKey: o.resident ? 'required' : 'discouraged', userVerification: o.uv || 'preferred' } } })
  .then((c) => { window.ids[name] = c.id; return said('registered ' + c.id); }, (e) => said(e.name));
window.signIn = (o = {}) => navigator.credentials.get({ publicKey: {
  rpId: rp.id, challenge: crypto.getRandomValues(new Uint8Array(32)), timeout: o.timeout || 60000, userVerification: o.uv || 'preferred',
  allowCredentials: o.passkey ? [] : [{ type: 'public-key', id: new Uint8Array([7, 7, 7, 7]) }] } })
  .then((c) => said('signed in ' + c.id), (e) => said(e.name));
window.quiet = () => navigator.credentials.get({ mediation: 'conditional', publicKey: { challenge: new Uint8Array(32) } }).then(() => said('quiet ok'), (e) => said(e.name));
</script>`;

/** A page of the site in a tab of its own (an address of its own: the keys belong to that tab's web contents). */
const keysPage = async (): Promise<{ page: Page; address: string }> => {
  count += 1;
  const address = `${site}/keys?tab=${count}`;
  await bridge('item:open-url', { input: address, background: false });
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === address), { timeout: 15_000 }).toBe(true);
  const page = mozel.app.windows().find((p) => p.url() === address)!;
  await expect(page.locator('#said')).toHaveText('nothing yet');
  await devtools(address, 'WebAuthn.enable', { enableUI: false });
  return { page, address };
};

/** A command of the DevTools protocol, sent by the main process to the tab that shows `address`. */
const devtools = (address: string, method: string, params: object): Promise<Record<string, unknown>> =>
  mozel.app.evaluate(
    async ({ webContents }, [at, name, values]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === at);
      if (!contents) throw new Error(`no tab shows ${at}`);
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
      return (await contents.debugger.sendCommand(name, values)) as Record<string, unknown>;
    },
    [address, method, params] as const,
  );

/** A virtual key on USB, CTAP 2.1; `touched`: it is touched as soon as it is asked. */
const plugIn = async (address: string, key: { touched: boolean; verifies?: boolean }): Promise<string> => {
  const options = { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: key.verifies ?? true, isUserVerified: key.verifies ?? true, automaticPresenceSimulation: key.touched };
  return (await devtools(address, 'WebAuthn.addVirtualAuthenticator', { options }))['authenticatorId'] as string;
};

const card = (): ReturnType<typeof question> => question(mozel);
const host = (): string => new URL(site).host;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('while a key waits to be touched, the card beside the address says so and has the keyboard; a key that is touched ends the request and the card', async () => {
  const { page, address } = await keysPage();
  await plugIn(address, { touched: false });
  await page.evaluate(() => void (window as unknown as { register: (name: string) => Promise<string> }).register('Mina'));
  await expect(card()).toContainText('Touch your security key');
  await expect(card()).toContainText(`http://${host()} wants to register your security key. Insert it and touch it when it blinks.`);
  await expect(card().getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await expect(page.locator('#said')).toHaveText('nothing yet');
  await picture('waiting');
  // A key is plugged in and touched: the request ends with its answer, and so does the card.
  await plugIn(address, { touched: true });
  await expect(page.locator('#said')).toHaveText(/^registered /);
  await expect(card()).toHaveCount(0);
});

test('Cancel, or Escape from the keyboard the card took, ends the request: the page is told it was not allowed, and nothing more is said', async () => {
  const { page, address } = await keysPage();
  await plugIn(address, { touched: false });
  const signIn = (): Promise<void> => page.evaluate(() => void (window as unknown as { signIn: () => Promise<string> }).signIn());
  await signIn();
  await expect(card()).toContainText(`http://${host()} asks for your security key.`);
  await answer(mozel, 'Cancel');
  await expect(page.locator('#said')).toHaveText('NotAllowedError');
  await expect(card()).toHaveCount(0);
  await page.evaluate(() => (document.getElementById('said')!.textContent = 'again'));
  await signIn();
  await expect(card().getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await mozel.ask.keyboard.press('Escape');
  await expect(page.locator('#said')).toHaveText('NotAllowedError');
  await expect(card()).toHaveCount(0);
});

test('a key with several accounts for the site: the card lists them by name, the keyboard is on the first, and the one chosen signs in', async () => {
  const { page, address } = await keysPage();
  await plugIn(address, { touched: true });
  const long = 'Alexandra Konstantinopoulou-Whitfield of the Northern Accounts';
  for (const name of ['Ren', long, 'Mina']) {
    await page.evaluate((who) => (window as unknown as { register: (n: string, o: object) => Promise<string> }).register(who, { resident: true, uv: 'required' }), name);
    await expect(page.locator('#said')).toHaveText(/^registered /);
  }
  const ren = await page.evaluate(() => (window as unknown as { ids: Record<string, string> }).ids['Ren']!);
  await page.evaluate(() => void (window as unknown as { signIn: (o: object) => Promise<string> }).signIn({ passkey: true, uv: 'required' }));
  await expect(card()).toContainText('Choose an account');
  await expect(card()).toContainText(`Your security key keeps more than one for http://${host()}.`);
  await expect(card().locator('.choice')).toHaveText([`${long}${long.toLowerCase()}@keys.test`, 'Minamina@keys.test', 'Renren@keys.test']);
  await expect(card().locator('.choice').first()).toBeFocused();
  // The longest name is cut in its row, and the card keeps its width.
  const fit = await mozel.ask.evaluate(() => {
    const name = document.querySelector<HTMLElement>('.choice .choice-name')!;
    return { cut: name.scrollWidth > name.clientWidth, card: document.querySelector<HTMLElement>('.card')!.offsetWidth };
  });
  expect(fit).toEqual({ cut: true, card: 340 });
  await mozel.ask.keyboard.press('ArrowDown');
  await expect(card().locator('.choice').nth(1)).toBeFocused();
  await picture('accounts');
  await card().locator('.choice', { hasText: /^Ren/ }).click();
  await expect(page.locator('#said')).toHaveText(`signed in ${ren}`);
  await expect(card()).toHaveCount(0);
});

test('a request that ends without the key is said after: time ran out, a key that could not verify, a key that wanted its PIN', async () => {
  const elsewhere = await mozel.app.evaluate(({ app }) => !(app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https')));
  const dismiss = elsewhere ? 'Not Now' : 'OK';
  // Time ran out (the testing API keeps the page's own time; a real key is given three minutes at least).
  {
    const { page, address } = await keysPage();
    await plugIn(address, { touched: false });
    await page.evaluate(() => void (window as unknown as { signIn: (o: object) => Promise<string> }).signIn({ timeout: 2500 }));
    await expect(card()).toContainText('Touch your security key');
    await expect(page.locator('#said')).toHaveText('NotAllowedError', { timeout: 8_000 });
    await expect(card()).toContainText('Time ran out');
    await expect(card()).toContainText(`http://${host()} stopped waiting for your security key.`);
    await answer(mozel, 'OK');
    await expect(card()).toHaveCount(0);
  }
  // A passkey asked of a key that cannot verify its user (as a key with a PIN only, in Electron): it fails after the touch.
  {
    const { page, address } = await keysPage();
    await plugIn(address, { touched: false, verifies: false });
    await page.evaluate(() => void (window as unknown as { signIn: (o: object) => Promise<string> }).signIn({ passkey: true }));
    await expect(card()).toContainText(`http://${host()} asks for a passkey on your security key.`);
    await expect(card()).toContainText('Keys that ask for a PIN, and passkeys on this Mac or a phone, can’t be used in Mozel yet.');
    await plugIn(address, { touched: true, verifies: false });
    await expect(page.locator('#said')).toHaveText('NotAllowedError');
    await expect(card()).toContainText('Your security key couldn’t verify you here');
    await expect(card()).toContainText(`It may need its PIN, which Mozel can’t ask for yet, or it isn’t registered with http://${host()}.`);
    await expect(card().getByRole('button', { name: dismiss, exact: true })).toBeFocused();
    if (elsewhere) await expect(card().getByRole('button', { name: 'Open in Default Browser', exact: true })).toBeVisible();
    await picture('could-not-verify');
    await answer(mozel, dismiss);
    await expect(card()).toHaveCount(0);
  }
  // Electron's own warning that the key wants its PIN (it cancels such a request): played here by the test, in
  // the page's console, word for word, since only a debug build of Electron has a key that asks for one.
  {
    const { page, address } = await keysPage();
    await plugIn(address, { touched: false });
    await page.evaluate(() => void (window as unknown as { signIn: (o: object) => Promise<string> }).signIn({ timeout: 2500 }));
    await expect(card()).toContainText('Touch your security key');
    await mozel.app.evaluate(({ webContents }, at) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === at)!;
      return contents.mainFrame.executeJavaScript(
        "console.warn('The security key needs its PIN to continue, but Electron does not support WebAuthn PIN entry (https://github.com/electron/electron/issues/24573). The request was cancelled.')",
      );
    }, address);
    await expect(page.locator('#said')).toHaveText('NotAllowedError', { timeout: 8_000 });
    await expect(card()).toContainText('This security key needs its PIN');
    await expect(card()).toContainText(`Mozel can’t ask for a security key’s PIN yet, so http://${host()} got no answer.`);
    await answer(mozel, dismiss);
    await expect(card()).toHaveCount(0);
  }
});

test('a request the page makes quietly (passkeys offered in the autofill) shows nothing', async () => {
  const { page, address } = await keysPage();
  await plugIn(address, { touched: false });
  await page.evaluate(() => void (window as unknown as { quiet: () => Promise<string> }).quiet());
  // Longer than the card waits before it shows.
  await page.waitForTimeout(1_200);
  await expect(card()).toHaveCount(0);
  await expect(page.locator('#said')).toHaveText('nothing yet');
});

// ----- pictures ------------------------------------------------------------------------------------

/**
 * The window as it is seen, composed from its layers (the chrome page, the tab's page, the ask view each
 * draw into a view of their own), over a plain ground, in the appearance the test is in; then the other
 * appearance. Only when MOZEL_SHOTS is set.
 */
async function picture(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await bridge('settings:set', { theme: scheme });
    for (const page of [mozel.chrome, mozel.ask]) await page.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(500);
    const layers = await mozel.app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
      const size = win.getContentSize();
      const views = win.contentView.children.filter((v): v is InstanceType<typeof WebContentsView> => v instanceof WebContentsView && v.getVisible());
      const shots = [{ bounds: { x: 0, y: 0, width: size[0]!, height: size[1]! }, image: await win.webContents.capturePage() }];
      for (const view of views) {
        const bounds = view.getBounds();
        if (bounds.width > 0 && bounds.height > 0) shots.push({ bounds, image: await view.webContents.capturePage() });
      }
      return shots.map((s) => ({ bounds: s.bounds, png: s.image.toPNG().toString('base64') }));
    });
    const scale = await mozel.app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
    const ground = scheme === 'light' ? '#ece8e1' : '#1d2226';
    const page = mozel.app.windows().find((p) => p.url().startsWith(`${site}/keys`))!;
    const png = await page.evaluate(
      async ([all, k, fill]) => {
        const first = all[0]!.bounds;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(first.width * k);
        canvas.height = Math.round(first.height * k);
        const g = canvas.getContext('2d')!;
        g.fillStyle = fill;
        g.fillRect(0, 0, canvas.width, canvas.height);
        for (const layer of all) {
          const image = new Image();
          image.src = `data:image/png;base64,${layer.png}`;
          await image.decode();
          g.drawImage(image, layer.bounds.x * k, layer.bounds.y * k, layer.bounds.width * k, layer.bounds.height * k);
        }
        return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
      },
      [layers, scale, ground] as const,
    );
    writeFileSync(path.join(SHOTS, `${name}-${scheme}.png`), Buffer.from(png, 'base64'));
  }
  await bridge('settings:set', { theme: 'system' });
}
