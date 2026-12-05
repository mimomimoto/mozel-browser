// The bar above a page, in the window's top row: targets of 28, the page right under it; at its end the
// same three buttons in the same order (Agent, Share, Copy link), what comes and goes to the left of them; Reader View
// in the View menu, in neither bar. The Agent button opens the send picker (main/send-picker.ts; e2e/send-picker.spec.ts
// holds the rest): it sends the address, a picture, what is selected, or points at parts of the page for a conversation of
// the space, and offers to start one where there is none. Native menus are kept by the test instead of shown (Menu's and
// ShareMenu's popup); the conversation is a thread of T3 Code's (docs/decisions/0015-engine-to-t3.md) on the stand-in
// for its server; the pages are served here.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { launchMozel, menuCommand, paletteShown, pairT3, startServer, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let pageId = '';
let address = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** A picture of the window, light and dark, when MOZEL_SHOTS names a folder. */
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await mozel.chrome.waitForTimeout(400);
};
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-page-bar-')));

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const bar = () => mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"]');
const agent = () => bar().locator('.pane-tools .agent-tool');
/** The native views that show, with their rectangles, by their address. */
const views = () =>
  mozel.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children
      .filter((v) => 'webContents' in v)
      .map((v) => ({ url: (v as unknown as { webContents: Electron.WebContents }).webContents.getURL(), visible: v.getVisible(), ...v.getBounds() })),
  );
/** Whether the palette is on screen. */
const paletteUp = () => paletteShown(mozel);
/** The send picker's page, and whether its view is on screen. */
const pickerPage = (): Page => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
const pickerUp = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html') && v.getVisible()));
/** The Agent button pressed, and the picker under it as it reads: the signs (the chosen one marked), each row, the start row. */
const openAgentMenu = async (): Promise<string[]> => {
  // The page's Agent button is in the bar while the page has the keyboard (one bar, in the top row): a press in a
  // conversation beside it gives that the keyboard. The page takes it back first, and has it (its view focused) before the
  // press, as after a press on it: a focus that arrived after the picker opened would close the picker (its page's blur).
  const snap = (await bridge('state:get')) as { spaces: Array<{ id: string; activeItemId: string | null }>; activeSpaceId: string; items: Record<string, { url?: string }> };
  if (snap.spaces.find((space) => space.id === snap.activeSpaceId)?.activeItemId !== pageId) {
    await bridge('item:activate', { itemId: pageId });
    const url = snap.items[pageId]?.url ?? address;
    await expect.poll(() => mozel.app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)?.isFocused() ?? false, url)).toBe(true);
  }
  await agent().click();
  await expect.poll(pickerUp).toBe(true);
  await expect(pickerPage().locator('.pk-foot')).toBeVisible();
  return pickerPage().evaluate(() => [
    ...[...document.querySelectorAll('.pk-act')].map((el) => `${el.getAttribute('aria-checked') === 'true' ? '* ' : ''}${el.getAttribute('aria-label')}`),
    ...[...document.querySelectorAll('.pk-head .pk-name, .pk-row .pk-t')].map((el) => (el.classList.contains('pk-name') ? `# ${el.textContent}` : (el.textContent ?? ''))),
    document.querySelector('.pk-foot')!.textContent ?? '',
  ]);
};
/** A press in the picker: on one of its signs by its name, then on a conversation by its title, or on the start row. */
const pressPicker = async (sign: string | null, title: string | null): Promise<void> => {
  if (sign) await pickerPage().locator(`.pk-act[aria-label="${sign}"]`).click();
  if (title) await pickerPage().locator('.pk-row', { has: pickerPage().locator('.pk-t', { hasText: title }) }).click();
  else await pickerPage().locator('.pk-foot').click();
  await expect.poll(pickerUp).toBe(false);
};

test.beforeAll(async () => {
  server = await startServer({
    '/': '<!doctype html><title>Front</title><body style="margin:0"><h1>Front</h1><p id="words">Words to ask about</p></body>',
    '/marks':
      '<!doctype html><title>Marks</title><body style="margin:0;font:16px sans-serif"><button id="buy" style="position:absolute;left:40px;top:40px;width:160px;height:48px">Buy</button><a id="more" href="/served" style="position:absolute;left:40px;top:140px">More about it</a><form id="f" style="position:absolute;left:200px;top:280px;width:120px;height:40px"><input name="q"></form></body>',
  });
  // T3's server, with no threads; its project is the work folder, paired in the test that needs a conversation.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  // Native menus are kept instead of shown: the test reads and presses them from the main process.
  await mozel.app.evaluate(({ Menu, ShareMenu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu; __shares: Array<{ x?: number; y?: number }> };
    g.__shares = [];
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
    (ShareMenu.prototype as unknown as { popup: (options?: { x?: number; y?: number }) => void }).popup = (options) => {
      g.__shares.push({ ...(options?.x !== undefined ? { x: options.x } : {}), ...(options?.y !== undefined ? { y: options.y } : {}) });
    };
  });
  address = `${server.url}/`;
  pageId = ((await bridge('item:open-url', { input: address, background: false })) as { itemId: string }).itemId;
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), address)).toBe(true);
  await expect(agent()).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await fake?.stop();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the bar stands in the window\'s top row, 40 points with targets of 28; the page begins right under it, at its pane\'s top', async () => {
  const header = (await bar().boundingBox())!;
  // The row's own height, at the window's top.
  expect([header.y, header.height]).toEqual([0, 40]);
  for (const button of await bar().locator('.pane-nav button, .pane-tools > button').all()) {
    const box = (await button.boundingBox())!;
    expect([box.width, box.height]).toEqual([28, 28]);
    expect(await button.locator('svg').getAttribute('width')).toBe('14');
  }
  // No gap and no overlap: the pane's top is the row's foot, and the view keeps clear of the pane's ring on every side.
  const pane = (await mozel.chrome.locator('.pane[data-kind="web"]').boundingBox())!;
  expect(pane.y).toBe(header.y + header.height);
  await expect.poll(async () => (await views()).find((v) => v.visible && v.url === address)).toMatchObject({ x: pane.x + 1, y: pane.y + 1, width: pane.width - 2, height: pane.height - 2 });
});

test('the end of the bar is Ask, Agent, Share, Copy link, in that order; what comes and goes stands left of them', async () => {
  const tools = () => bar().locator('.pane-tools > button').evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).className.split(' ').find((name) => ['ask-tool', 'agent-tool', 'share-tool', 'copy-link'].includes(name))));
  expect(await tools()).toEqual(['ask-tool', 'agent-tool', 'share-tool', 'copy-link']);
  // Named for what they do; the Agent opens a menu.
  await expect(agent()).toHaveAttribute('aria-label', 'Send this page to an agent');
  await expect(agent()).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(agent().locator('svg')).toHaveAttribute('data-icon', 'spark');
  await expect(bar().locator('.share-tool')).toHaveAttribute('aria-label', 'Share');
  // Ask about the page: a button of its own, opening the page's panel and closing it again; the picker does not offer it.
  const ask = bar().locator('.ask-tool');
  await expect(ask).toHaveAttribute('aria-label', 'Ask about this page');
  await expect(ask.locator('svg')).toHaveAttribute('data-icon', 'bubble');
  // Sound brings no mark; a zoom comes, left of the three, which keep their order and place.
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.emit('audio-state-changed', { audible: true }), address);
  await bridge('nav:zoom', { itemId: pageId, action: 'in' });
  await expect(bar().locator('.pane-chips .chip')).toHaveCount(1);
  expect(await bar().locator('.pane-chips .chip').evaluateAll((chips) => chips.map((chip) => (chip as HTMLElement).title))).toEqual(['Reset zoom']);
  // The tab's row says nothing of the sound either (and the sidebar has no address field).
  await expect(mozel.chrome.locator('.sidebar .chip[title="Mute"]')).toHaveCount(0);
  await expect(mozel.chrome.locator('.list .item .chip[title="Mute"]')).toHaveCount(0);
  expect(await tools()).toEqual(['ask-tool', 'agent-tool', 'share-tool', 'copy-link']);
  const places = await bar().evaluate((el) => ({ chips: el.querySelector('.pane-chips')!.getBoundingClientRect().right, tools: el.querySelector('.pane-tools')!.getBoundingClientRect().left, end: el.getBoundingClientRect().right }));
  expect(places.chips).toBeLessThan(places.tools);
  expect(places.end - places.tools).toBeLessThan(4 * 28 + 3 * 2 + 10);
  await bridge('nav:zoom', { itemId: pageId, action: 'reset' });
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.emit('audio-state-changed', { audible: false }), address);
  await expect(bar().locator('.pane-chips .chip')).toHaveCount(0);
});

test('Reader View is in neither bar; it is in View in the menu bar, and goes there and back', async () => {
  await expect(mozel.chrome.locator('.pane-header .chip[title="Reader view"], .sidebar .chip[title="Reader view"]')).toHaveCount(0);
  await expect(mozel.chrome.locator('.sidebar .chip svg[data-icon="reader"], .pane-header svg[data-icon="reader"]')).toHaveCount(0);
  const view = await mozel.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!.submenu!.items.map((item) => item.label));
  expect(view).toContain('Reader View');
  await menuCommand(mozel, 'Reader View');
  await expect(mozel.chrome.locator('.pane .state.reader')).toBeVisible();
  await menuCommand(mozel, 'Reader View');
  await expect(mozel.chrome.locator('.pane .state.reader')).toHaveCount(0);
});

test('the sidebar has no address field in any shape: the page’s bar is the address, with its site, its chips and its find', async () => {
  const { chrome } = mozel;
  const app = chrome.locator('.app');
  const noField = async (): Promise<void> => {
    await expect(chrome.locator('.sidebar :is(input.address, .address-wrap, .site-info, .loading-bar)')).toHaveCount(0);
    await expect(chrome.locator('.sidebar .chip')).toHaveCount(0);
  };
  // Pinned: under the window's own row the sidebar begins with the spaces.
  await expect(app).not.toHaveClass(/sidebar-hidden/);
  await noField();
  expect(await chrome.evaluate(() => [...document.querySelector('.sidebar')!.children].filter((el) => (el as HTMLElement).getClientRects().length > 0).slice(0, 2).map((el) => el.classList[0]))).toEqual(['titlebar', 'fleet']);
  // The page's site at the start of its address in the bar; a zoom's chip beside it, in the bar, while the sidebar is pinned.
  const site = bar().locator('.pane-site');
  await expect(site).toBeVisible();
  await expect(site).toHaveAttribute('title', 'Site information');
  await expect(site.locator('svg[data-icon="globe"], img')).toHaveCount(1);
  const [siteBox, addressBox] = await Promise.all([site.boundingBox(), bar().locator('.pane-address').boundingBox()]);
  expect(siteBox!.x).toBeGreaterThan(addressBox!.x);
  expect(siteBox!.x + siteBox!.width).toBeLessThan(addressBox!.x + 40);
  await bridge('nav:zoom', { itemId: pageId, action: 'in' });
  await expect(bar().locator('.pane-chips .chip[title="Reset zoom"]')).toBeVisible();
  await noField();
  await bridge('nav:zoom', { itemId: pageId, action: 'reset' });
  await expect(bar().locator('.pane-chips .chip')).toHaveCount(0);
  // Pressed: what the sidebar's card said, as a menu under the button; the palette does not open.
  await mozel.app.evaluate(() => {
    delete (globalThis as unknown as { __menu?: Electron.Menu }).__menu;
  });
  await site.click();
  const said = () =>
    mozel.app.evaluate(() => {
      const menu = (globalThis as unknown as { __menu?: Electron.Menu }).__menu;
      return menu ? menu.items.map((item) => (item.type === 'separator' ? '-' : `${item.enabled ? '' : '(off) '}${item.type === 'checkbox' && item.checked ? '✓ ' : ''}${item.label}`)) : null;
    });
  await expect.poll(said).toEqual([`(off) ${new URL(address).origin}`, '(off) Connection Not Encrypted', '(off) Trackers Blocked: 0', '-', 'Allow Trackers on This Site (Reloads)', 'Force Dark on This Site', '-', '(off) No Remembered Permissions']);
  expect(await paletteUp()).toBe(false);
  // Its context menu: what the address field's offered, then the pane's.
  await mozel.app.evaluate(() => {
    delete (globalThis as unknown as { __menu?: Electron.Menu }).__menu;
  });
  await bar().locator('.pane-address').click({ button: 'right' });
  await expect.poll(async () => (await said())?.slice(0, 7)).toEqual(['Copy Address', 'Copy as Markdown Link', 'Paste and Go', '-', 'Bookmark This Page', 'Add to Favorites', 'Save as PDF…']);
  // Away and peeking: no field either; the bar is the same.
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app).toHaveClass(/sidebar-hidden/);
  await noField();
  await expect(site).toBeVisible();
  await chrome.mouse.move(400, 300);
  await chrome.mouse.move(2, 300);
  await expect(app).toHaveClass(/peeking/);
  await noField();
  await chrome.mouse.move(700, 300);
  await expect(app).not.toHaveClass(/peeking/, { timeout: 3000 });
  await menuCommand(mozel, 'Fold or Unfold Sidebar');
  await expect(app).not.toHaveClass(/sidebar-hidden/);
});

test('Open Location (⌘L) opens the palette on the page in front, its address in the field and chosen', async () => {
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await bridge('item:activate', { itemId: pageId });
  await menuCommand(mozel, 'Open Location');
  const field = overlay.locator('.palette input');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(address);
  expect(await field.evaluate((el) => [(el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd, (el as HTMLInputElement).value.length])).toEqual([0, address.length, address.length]);
  expect(await paletteUp()).toBe(true);
  await field.press('Escape');
  await expect.poll(paletteUp).toBe(false);
  // A press on the address in the bar does the same.
  await bar().locator('.pane-address').click();
  await expect.poll(paletteUp).toBe(true);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(address);
  await field.press('Escape');
  await expect.poll(paletteUp).toBe(false);
});

test('while a page loads, its address in the bar sweeps along its foot; loaded, it stops', async () => {
  // A page that answers after a second and a half.
  let release = (): void => undefined;
  const slow = http.createServer((_req, res) => {
    release = () => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>Slow</title><p>at last</p>');
    };
  });
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
  const port = (slow.address() as AddressInfo).port;
  const { itemId } = (await bridge('item:open-url', { input: `http://127.0.0.1:${port}/`, background: false })) as { itemId: string };
  const sweep = mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"] .pane-address .loading-bar');
  await expect(sweep).toHaveClass(/\bon\b/);
  await expect(mozel.chrome.locator('.sidebar .loading-bar')).toHaveCount(0);
  release();
  await expect(sweep).not.toHaveClass(/\bon\b/);
  await bridge('item:close', { itemId });
  slow.closeAllConnections();
  await new Promise<void>((resolve) => slow.close(() => resolve()));
  await bridge('item:activate', { itemId: pageId });
});

test('Share: the system’s share menu under the button, for the address main reads from the tab', async () => {
  const share = bar().locator('.share-tool');
  await mozel.app.evaluate(() => {
    (globalThis as unknown as { __shares: unknown[] }).__shares = [];
  });
  await share.click();
  const box = (await share.boundingBox())!;
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __shares: unknown[] }).__shares)).toEqual([{ x: Math.round(box.x), y: Math.round(box.y + box.height + 4) }]);
  // What is shared is the tab's own address; an address from the page is not taken, nor a tab that is not a page.
  expect(await bridge('page:share', { itemId: pageId, x: 0, y: 0 })).toEqual({ shared: address });
  await expect(bridge('page:share', { itemId: pageId, x: 0, y: 0, url: 'https://elsewhere.example/' })).rejects.toThrow();
  expect(await bridge('page:share', { itemId: 'no-such-tab', x: 0, y: 0 })).toEqual({ shared: null });
});

test('Copy link still copies the page’s address', async () => {
  await mozel.app.evaluate(({ clipboard }) => clipboard.writeText('something else'));
  await bar().locator('.copy-link').click();
  await expect.poll(() => mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(address);
  await expect(bar().locator('.copy-link')).toHaveAttribute('aria-label', 'Link copied');
});

test('with no conversation in the space the Agent button offers to start one about the page, the page a chip above the empty field', async () => {
  expect(await openAgentMenu()).toEqual(['Start a conversation about this page']);
  await pressPicker(null, null);
  await expect(mozel.chrome.locator('.task-prompt')).toBeVisible();
  // The page is one chip that says what and from where; the field is the user's, empty.
  await expect(mozel.chrome.locator('.task-prompt')).toHaveValue('');
  const chip = mozel.chrome.locator('.task-clips .cv-clip');
  await expect(chip).toHaveCount(1);
  await expect(chip.locator('.cv-peek-words')).toHaveText(`Page · ${server.url} — Front`);
  // A press opens what it holds, a second closes it.
  const box = mozel.chrome.locator('.task-clips > .cv-peek');
  await expect(box).toBeHidden();
  await chip.locator('.cv-peek-words').click();
  await expect(chip.locator('.cv-peek-words')).toHaveAttribute('aria-expanded', 'true');
  await expect(box).toHaveText(`Front (${address})`);
  await chip.locator('.cv-peek-words').click();
  await expect(box).toBeHidden();
  await chip.getByRole('button', { name: /^Take it out/ }).click();
  await expect(chip).toHaveCount(0);
  // Nothing has started: no conversation yet.
  expect(Object.values(((await bridge('state:get')) as { items: Record<string, { kind: string }> }).items).filter((item) => item.kind === 'agent')).toHaveLength(0);
  await mozel.chrome.locator('.task-prompt').fill('');
  await mozel.chrome.keyboard.press('Escape');
  await expect(mozel.chrome.locator('.task-prompt')).toBeHidden();
});

test('with a conversation: the address and what is selected go into its message; pointing at parts shows on the Agent button, counted, and Escape or the menu ends it', async () => {
  test.setTimeout(120_000);
  const work = path.join(base, 'work');
  mkdirSync(work, { recursive: true });
  fake.addProjectElsewhere({ title: 'work', root: work });
  await pairT3(mozel, fake, [work]);
  fake.nextAnswer('Ready.');
  await bridge('task:create', { prompt: 'say Ready.', presetId: 'claude', cwd: work, isolation: 'local', start: { access: 'supervised' } });
  const conv = mozel.chrome.locator('.pane .cv');
  await expect(conv.locator('.cv-said', { hasText: /^Ready\.$/ })).toBeVisible({ timeout: 30_000 });
  const tab = Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; kind: string }> }).items).find((item) => item.kind === 'agent')!;
  await bridge('layout:set', { kind: 'columns', itemIds: [tab.id, pageId] });
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(2);
  // The page's tools are in the bar while the page has the keyboard (one bar, in the top row).
  await bridge('item:activate', { itemId: pageId });
  await expect(agent()).toBeVisible();
  const field = conv.locator('.cv-input');
  await field.fill('');

  // One conversation: under its project, by its title; what goes is chosen above it, the address first.
  expect(await openAgentMenu()).toEqual(['* Send the address', 'Send a picture of the page', 'Point at parts of the page: each press on the page marks one', '# work', 'say Ready.', 'Start a conversation about this page']);
  await pressPicker(null, 'say Ready.');
  // A chip beside the field, not the address in it.
  const chips = conv.locator('.cv-pics .cv-clip');
  await expect(chips).toHaveCount(1);
  await expect(chips.locator('.cv-peek-words')).toHaveText(`Page · ${server.url} — Front`);
  await expect(field).toHaveValue('');
  await chips.getByRole('button', { name: /^Take it out/ }).click();
  await expect(chips).toHaveCount(0);

  // What is selected on the page adds its own act, and goes as a quote of the page.
  const page = () => mozel.app.windows().find((candidate) => candidate.url() === address)!;
  await page().evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#words')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  expect(await openAgentMenu()).toContain('Ask about the selection');
  await pressPicker('Ask about the selection', 'say Ready.');
  await expect(chips.locator('.cv-peek-words')).toHaveText([`Selection · 4 words · ${server.url}`]);
  await expect(field).toHaveValue('');
  await chips.getByRole('button', { name: /^Take it out/ }).click();
  await expect(chips).toHaveCount(0);

  // Pointing at parts: the Agent button wears the pointer's sign and the look of what is on, and counts the marks.
  const marks = `${server.url}/marks`;
  await bridge('item:open-url', { input: marks, itemId: pageId });
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), marks)).toBe(true);
  await openAgentMenu();
  await pressPicker('Point at parts of the page: each press on the page marks one', 'say Ready.');
  await expect(agent()).toHaveClass(/\bon\b/);
  await expect(agent().locator('svg')).toHaveAttribute('data-icon', 'inspect');
  await expect(agent()).toHaveAttribute('aria-label', 'Send this page to an agent: pointing at parts');
  const press = (x: number, y: number) =>
    mozel.app.evaluate(
      async ({ webContents }, [url, at]) => {
        const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === url)!;
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp'] as const) {
          contents.sendInputEvent({ type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      },
      [marks, [x, y]] as const,
    );
  await press(120, 64);
  await expect(agent().locator('.task-chip-count')).toHaveText('1', { timeout: 10_000 });
  await press(60, 148);
  await expect(agent().locator('.task-chip-count')).toHaveText('2', { timeout: 10_000 });
  // (Inside the page's left half: in a split beside the projects' sidebar, the page is 355 px wide.)
  await press(230, 300);
  await expect(agent().locator('.task-chip-count')).toHaveText('3', { timeout: 10_000 });
  await expect(agent()).toHaveAttribute('aria-label', 'Send this page to an agent: pointing at parts, 3 marked');

  // Escape with the keyboard on the bar (where the press left it) puts the pointer away; the marks wait for the message.
  await agent().focus();
  await mozel.chrome.keyboard.press('Escape');
  await expect(agent()).not.toHaveClass(/\bon\b/);
  await expect(agent().locator('svg')).toHaveAttribute('data-icon', 'spark');
  await expect(agent().locator('.task-chip-count')).toHaveText('3');
  await expect(agent()).toHaveAttribute('aria-label', 'Send this page to an agent: 3 marked');
  // The picker takes it up again for its conversation, and ends it.
  expect(await openAgentMenu()).toContain('Point at more parts for “say Ready.”');
  await pressPicker('Point at more parts for “say Ready.”', 'say Ready.');
  await expect(agent()).toHaveClass(/\bon\b/);
  expect(await openAgentMenu()).toContain('* Stop pointing at parts for “say Ready.”');
  await pressPicker(null, 'say Ready.');
  await expect(agent()).not.toHaveClass(/\bon\b/);
  await expect(agent().locator('.task-chip-count')).toHaveText('3');
});

test('the page and its selection go as chips with the user’s words: T3 gets them as its context records, the bubble shows the chips, each opens and closes', async () => {
  test.setTimeout(90_000);
  const conv = mozel.chrome.locator('.pane .cv');
  const field = conv.locator('.cv-input');
  const chips = conv.locator('.cv-pics .cv-clip');
  // The marks of the test before go: this message is about the page and its words alone.
  const crosses = conv.locator('.cv-spot .iconbtn[aria-label^="Take mark"]');
  while ((await crosses.count()) > 0) await crosses.first().click();
  await bridge('item:open-url', { input: address, itemId: pageId });
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), address)).toBe(true);
  await openAgentMenu();
  await pressPicker('Send the address', 'say Ready.');
  const page = () => mozel.app.windows().find((candidate) => candidate.url() === address)!;
  await page().evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#words')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await openAgentMenu();
  await pressPicker('Ask about the selection', 'say Ready.');
  await expect(chips.locator('.cv-peek-words')).toHaveText([`Page · ${server.url} — Front`, `Selection · 4 words · ${server.url}`]);
  await expect(field).toHaveValue('');
  await field.fill('What is on this page?');
  await shoot('composer-chips');
  // In the composer a press opens what a chip holds under the row, a second closes it; the keyboard stays in the field.
  await field.focus();
  const first = chips.first().locator('.cv-peek-words');
  await first.click();
  await expect(conv.locator('.cv-pics > .cv-peek:not([hidden])')).toHaveText(`Front (${address})`);
  await expect(field).toBeFocused();
  await mozel.chrome.waitForTimeout(400);
  await shoot('composer-chip-open');
  await first.click();
  await expect(conv.locator('.cv-pics > .cv-peek:not([hidden])')).toHaveCount(0);

  const before = fake.commands.filter((one) => one['type'] === 'message.dispatch').length;
  fake.nextAnswer('It is the front page.');
  await field.press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'message.dispatch').length).toBe(before + 1);
  const sent = fake.commands.filter((one) => one['type'] === 'message.dispatch').at(-1)!;
  // T3 is given the user's words, then a link for each chip; the chips' whole contents ride as its context records.
  expect(sent['text']).toMatch(/^What is on this page\?\n\n\[Page · http:\/\/127\.0\.0\.1:\d+ — Front\]\(t3-context:\/\/v1\/mozel-clip\/page-[0-9a-f]{8}-1-1\) \[Selection · 4 words · http:\/\/127\.0\.0\.1:\d+\]\(t3-context:\/\/v1\/mozel-clip\/selection-[0-9a-f]{8}-2-1\)$/);
  const records = (sent['context'] as { records: Array<{ kind: string; label: string; payload: { text: string; clip: string } }> }).records;
  expect(records.map((one) => [one.kind, one.payload.clip, one.payload.text])).toEqual([
    ['mozel-clip', 'page', `Front (${address})`],
    ['mozel-clip', 'selection', `> Words to ask about\n\nFrom Front (${address}).`],
  ]);
  await expect(chips).toHaveCount(0);
  // The bubble: the words, and the same chips under them; nothing of the raw data.
  const bubble = conv.locator('.cv-you').last();
  await expect(bubble.locator('.cv-you-text')).toHaveText('What is on this page?', { timeout: 20_000 });
  const sentChips = bubble.locator('.cv-you-clips .cv-clip');
  await expect(sentChips).toHaveText([`Page · ${server.url} — Front`, `Selection · 4 words · ${server.url}`]);
  await expect(bubble).not.toContainText('Context from Mozel');
  await expect(bubble).not.toContainText('t3-context');
  await expect(bubble).not.toContainText('Words to ask about');
  await shoot('bubble-chips');
  await sentChips.nth(1).click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toHaveText(`> Words to ask about\n\nFrom Front (${address}).`);
  await expect(sentChips.nth(1)).toHaveAttribute('aria-expanded', 'true');
  await mozel.chrome.waitForTimeout(400);
  await shoot('bubble-chip-open');
  await sentChips.nth(1).click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toHaveCount(0);
  // By the keyboard: Enter opens it, Space closes it.
  await sentChips.first().focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(sentChips.first()).toHaveAttribute('aria-expanded', 'true');
  await mozel.chrome.keyboard.press('Space');
  await expect(sentChips.first()).toHaveAttribute('aria-expanded', 'false');
});

test('the bar’s words keep their contrast in the top row, by night and by day, on every share of the glass and on the flat colour, alone and in splits, narrow and at the screen’s size', async () => {
  test.setTimeout(420_000);
  const { chrome, app } = mozel;
  const two = ((await bridge('item:create', { kind: 'web', url: `${server.url}/` })) as { itemId: string }).itemId;
  const three = ((await bridge('item:create', { kind: 'web', url: `${server.url}/marks` })) as { itemId: string }).itemId;
  // A terminal's bar has the quietest words (the note: where its session runs).
  const term = ((await bridge('item:create', { kind: 'terminal' })) as { itemId: string }).itemId;
  await bridge('nav:zoom', { itemId: pageId, action: 'in' });
  const size = (width: number, height: number) =>
    app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: w!, height: h! }), [width, height]);
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.getBounds());
  // The screen's size stands for full screen (entering the system's full screen would take over the screen of whoever
  // runs the suite): the row is the same there; only the window's own buttons go, and they are the sidebar's.
  const screen = await app.evaluate(({ screen: s }) => s.getPrimaryDisplay().workAreaSize);
  const configs = [
    { name: 'single 1440', kind: 'single', ids: [pageId], front: pageId, w: 1440, h: 900, words: 3 },
    { name: 'triple 1440', kind: 'triple', ids: [pageId, two, three], front: pageId, w: 1440, h: 900, words: 3 },
    { name: 'triple 1000', kind: 'triple', ids: [pageId, two, three], front: pageId, w: 1000, h: 720, words: 2 },
    { name: 'terminal 1440', kind: 'columns', ids: [pageId, term], front: term, w: 1440, h: 900, words: 2 },
    { name: 'single screen', kind: 'single', ids: [pageId], front: pageId, w: screen.width, h: screen.height, words: 3 },
  ] as const;
  const lowest: Record<string, WordsOnGlass> = {};
  const settle = async (): Promise<void> => {
    // Colours ease for a moment after a change: read once the bar's words and the glass stand still.
    let last = '';
    await expect
      .poll(async () => {
        const now = await chrome.evaluate(() => [...document.querySelectorAll('.stage-bar .pane-header :is(.host, .pane-title, .note)')].map((el) => getComputedStyle(el).color).join() + getComputedStyle(document.documentElement).getPropertyValue('--mat-see') + document.documentElement.dataset['material']);
        const still = now === last;
        last = now;
        return still;
      }, { intervals: [350] })
      .toBe(true);
  };
  for (const config of configs) {
    await size(config.w, config.h);
    await bridge('layout:set', { kind: config.kind, itemIds: [...config.ids] });
    await bridge('item:activate', { itemId: config.front });
    await expect(chrome.locator('.stage-bar .pane-header:visible')).toHaveCount(1);
    await expect(chrome.locator('.pane .pane-header')).toHaveCount(0);
    // A neutral spot for the pointer: nothing of the bar is hovered.
    await chrome.mouse.move(4, config.h - 40);
    for (const scheme of ['dark', 'light'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme, contrast: 'no-preference' });
      await bridge('settings:set', { theme: scheme });
      const cases: Array<[number, readonly string[]]> = [[DEFAULT_MATERIAL.through, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, ['#ffffff', '#000000']]];
      for (const [through, grounds] of cases) {
        await bridge('settings:set', { material: { through } });
        await settle();
        lowest[`${config.name} ${scheme} at ${through} %`] = await wordsOnGlass(chrome, '.stage-bar', grounds);
      }
      // The flat colour: no glass where the system asks for more contrast.
      if (config.name.startsWith('single 1440') || config.name.startsWith('terminal')) {
        await chrome.emulateMedia({ colorScheme: scheme, contrast: 'more' });
        await expect.poll(() => chrome.evaluate(() => document.documentElement.dataset['material'] ?? null)).toBeNull();
        await settle();
        lowest[`${config.name} ${scheme} flat`] = await wordsOnGlass(chrome, '.stage-bar', BEHIND_GROUNDS[scheme]);
        await chrome.emulateMedia({ colorScheme: scheme, contrast: 'no-preference' });
      }
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light', contrast: null });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  await bridge('nav:zoom', { itemId: pageId, action: 'reset' });
  await bridge('layout:set', { kind: 'single', itemIds: [pageId] });
  await bridge('item:close', { itemId: term });
  await size(before.width, before.height);
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  // Words were read in every case: a page's host, title and zoom; a terminal's name and folder (narrow, a page's title may go).
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThanOrEqual(configs.find((config) => name.startsWith(config.name))!.words);
});
