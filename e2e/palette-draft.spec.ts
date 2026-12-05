// ⌘T keeps what was typed when it goes without being used. A click elsewhere, another window or ⌘T
// again puts the palette away and keeps its text; the next ⌘T in that space opens on it, selected, with its rows. A run
// (Return on a row) or Escape ends it: the next ⌘T is empty. Each space keeps its own; a private space's text is never
// shown in another space, and a private window's goes with the window.
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, menuCommand, paletteShown, startServer, type App } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let server: { url: string; close: () => Promise<void> };

interface Snap {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null }>;
  items: Record<string, { url?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = () => bridge('state:get') as Promise<Snap>;
const frontUrl = async () => {
  const s = await snap();
  const id = s.spaces.find((one) => one.id === s.activeSpaceId)!.activeItemId;
  return id ? s.items[id]?.url : undefined;
};
/** The main window's palette (the first overlay page). */
const overlay = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
const shown = (): Promise<boolean> => paletteShown(mozel);
/** The field's text and selection, as the page has it. */
const field = (page: Page = overlay()) =>
  page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('.palette input')!;
    return { value: input.value, start: input.selectionStart, end: input.selectionEnd };
  });

/** The test app in front, its chrome window the key window. */
const toFront = () =>
  mozel.app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.focus();
  });

async function open(page: Page = overlay()): Promise<void> {
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(true);
  await expect(page.locator('.palette input')).toBeFocused();
}

/** Another window takes the keyboard (the palette goes), and the test app comes back to the front. */
async function awayToAnotherWindow(): Promise<void> {
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const other = new BrowserWindow({ width: 200, height: 120, show: false });
    (globalThis as unknown as { otherWin: Electron.BrowserWindow }).otherWin = other;
    other.show();
    other.focus();
  });
  await expect.poll(shown).toBe(false);
  await mozel.app.evaluate(() => (globalThis as unknown as { otherWin: Electron.BrowserWindow }).otherWin.destroy());
  await toFront();
}

test.beforeAll(async () => {
  server = await startServer({ '/hello': '<title>Hello Draft</title><p>Hello' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  // The search engine's suggestions, answered here, so that nothing typed leaves this machine.
  await mozel.app.evaluate(({ session }) => {
    session.fromPartition('service').protocol.handle('https', (request) => {
      const q = new URL(request.url).searchParams.get('q') ?? '';
      return new Response(JSON.stringify([q, [`${q} idea`]]), { headers: { 'content-type': 'application/json' } });
    });
  });
  // An empty window opens ⌘T's palette by itself once its page has started: put it away before the first ⌘T, which
  // would otherwise put it away.
  await expect.poll(shown, { timeout: 20_000 }).toBe(true);
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
  await toFront();
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await server?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('text left when another window takes the keyboard, the chrome window is clicked or ⌘T is pressed again comes back selected, with its rows', async () => {
  await open();
  await overlay().keyboard.type('kept words', { delay: 5 });
  await expect(overlay().locator('.result').first()).toContainText('kept words');
  await awayToAnotherWindow();
  // ⌘T: the same text, selected whole (a key starts anew), and the same rows from the first frame.
  await open();
  expect(await field()).toEqual({ value: 'kept words', start: 0, end: 10 });
  await expect(overlay().locator('.result').first()).toContainText('kept words');
  // → goes on with it.
  await overlay().keyboard.press('ArrowRight');
  await overlay().keyboard.type(' more', { delay: 5 });
  await expect(overlay().locator('.result').first()).toContainText('kept words more');
  // The chrome window takes the keyboard back (a click on the sidebar or a page): kept.
  await toFront();
  await expect.poll(shown).toBe(false);
  await open();
  expect(await field()).toEqual({ value: 'kept words more', start: 0, end: 15 });
  // ⌘T again puts it away: kept.
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  await open();
  expect((await field()).value).toBe('kept words more');
  // A key replaces the selected text.
  await overlay().keyboard.type('new', { delay: 5 });
  expect((await field()).value).toBe('new');
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
});

test('Escape puts the text away: the next ⌘T is empty', async () => {
  await open();
  // (A text kept from before is selected: the keys replace it.)
  await overlay().keyboard.type('escape me', { delay: 5 });
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  await open();
  expect((await field()).value).toBe('escape me');
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
  await open();
  expect(await field()).toEqual({ value: '', start: 0, end: 0 });
  await expect(overlay().locator('.lt-tile')).toHaveCount(4);
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
});

test('Return on a row runs it: the next ⌘T is empty', async () => {
  await open();
  await overlay().keyboard.type(`${server.url}/hello`, { delay: 2 });
  await awayToAnotherWindow();
  await open();
  expect((await field()).value).toBe(`${server.url}/hello`);
  await expect(overlay().locator('.result').first()).toContainText('/hello');
  await overlay().keyboard.press('Enter');
  await expect.poll(frontUrl).toBe(`${server.url}/hello`);
  await expect.poll(shown).toBe(false);
  await toFront();
  await open();
  expect((await field()).value).toBe('');
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
});

test('each space keeps its own text; a private space’s is never shown in another; a private window’s goes with it', async () => {
  const plain = (await snap()).activeSpaceId;
  await open();
  await overlay().keyboard.type('plain draft', { delay: 5 });
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  // A private space in this window: its ⌘T opens empty, and keeps its own text.
  const { spaceId: secret } = (await bridge('space:create', { private: true })) as { spaceId: string };
  await expect.poll(async () => (await snap()).activeSpaceId).toBe(secret);
  await open();
  expect((await field()).value).toBe('');
  await overlay().keyboard.type('secret draft', { delay: 5 });
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  await open();
  expect((await field()).value).toBe('secret draft');
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  // Back in the first space: the page no longer holds the private text while it is away, and ⌘T has the first space's.
  await bridge('space:activate', { spaceId: plain });
  await expect.poll(async () => (await field()).value).toBe('');
  await open();
  expect((await field()).value).toBe('plain draft');
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
  await bridge('space:remove', { spaceId: secret });
  await expect.poll(async () => (await snap()).activeSpaceId).toBe(plain);

  // A private window: its palette keeps its text while the window is there.
  const before = new Set(mozel.app.windows());
  await menuCommand(mozel, 'New Private Window');
  await expect.poll(() => mozel.app.windows().some((p) => !before.has(p) && p.url().endsWith('/overlay.html')), { timeout: 20_000 }).toBe(true);
  const own = mozel.app.windows().find((p) => !before.has(p) && p.url().endsWith('/overlay.html'))!;
  await expect(own.locator('.palette input')).toBeFocused();
  await own.keyboard.type('private window words', { delay: 5 });
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  await open(own);
  expect((await field(own)).value).toBe('private window words');
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  await menuCommand(mozel, 'Close Window');
  await expect.poll(() => mozel.app.windows().filter((p) => p.url().endsWith('/overlay.html')).length).toBe(1);
  // The ordinary window's ⌘T never shows it.
  await toFront();
  await open();
  expect((await field()).value).toBe('');
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
});
