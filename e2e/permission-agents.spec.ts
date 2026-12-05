// Allow where an agent's conversation is: dictation in a conversation's field (in the main window, and in a window of
// its own) after macOS's own answer, and a page's request in a tab lent to a conversation. Against the stand-in for
// T3's server (e2e/fixtures/t3-fake.mjs). The microphone is a made-up one (`--use-fake-device-for-media-stream`), and
// macOS's answers are stood in for (`MOZEL_SYSTEM_ACCESS`): no test brings macOS's question up on this Mac.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, question, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

const TRANSCRIBER = path.join(import.meta.dirname, 'fixtures', 'fake-transcriber.mjs');
const HEARD = 'Heard 1 channel at 16000 hertz, and wrote it down. ';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;
const thread = (key: 'a' | 'b') => `t3-${fake.threadIds[key]}`;

type Item = { id: string; kind: string; title?: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const items = async (): Promise<Item[]> => Object.values(((await bridge('state:get')) as { items: Record<string, Item> }).items);
const itemOf = async (threadId: string): Promise<string | null> => (await items()).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const setAccess = (text: string) => mozel.app.evaluate((_electron, value) => void (process.env['MOZEL_SYSTEM_ACCESS'] = value), text);
const card = () => question(mozel);

const PAGE = `<!doctype html><title>Lent page</title><body><script>
window.run = async () => {
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); return (document.title = 'mic ' + s.getAudioTracks()[0].readyState); }
  catch (e) { return (document.title = 'mic ' + e.name); }
};
</script></body>`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-perm-agents-')));
  site = await startServer({ '/lent': PAGE });
  mkdirSync(path.join(base, 'claude'), { recursive: true });
  writeFileSync(path.join(base, 'claude', '.claude.json'), '{}\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), {
    args: ['--use-mock-keychain', '--use-fake-device-for-media-stream'],
    env: { ...t3Env(path.join(base, 't3home')), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex'), MOZEL_SYSTEM_ACCESS: 'microphone=denied' },
  });
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream'))).toBe(true);
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await itemOf(thread('a'))) !== null && (await itemOf(thread('b'))) !== null, { timeout: 20_000 }).toBe(true);
  await bridge('settings:set', { dictation: `node "${TRANSCRIBER}" -f {file}` });
  await mozel.app.evaluate(({ shell, Menu }) => {
    const g = globalThis as unknown as { __opened: string[]; __menu: Electron.Menu };
    g.__opened = [];
    (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = (url) => {
      g.__opened.push(url);
      return Promise.resolve();
    };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
  await bridge('item:activate', { itemId: (await itemOf(thread('a')))! });
  await expect(conv()).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await site?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('dictation: macOS refuses the microphone, nothing is recorded, and a card says where to allow it with a press that opens it', async () => {
  const sign = conv().locator('.cv-voice');
  await expect(sign).not.toHaveClass(/\bunset\b/);
  await sign.click();
  await expect(card().locator('.title')).toHaveText('macOS does not let Mozel use the microphone');
  await expect(sign).toHaveAttribute('aria-pressed', 'false');
  await card().getByRole('button', { name: 'Open System Settings' }).click();
  await expect(card()).toHaveCount(0);
  expect(await mozel.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone']);
  await expect(sign).toHaveAttribute('aria-pressed', 'false');
});

test('dictation: asked for the first time, macOS’s yes comes before the recording, and the words stand in the field', async () => {
  await setAccess('microphone=ask:granted');
  const sign = conv().locator('.cv-voice');
  const field = conv().locator('.cv-input');
  await field.fill('');
  await sign.click();
  await expect(sign).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(sign.locator('.cv-voice-time')).toHaveText(/^0:0[1-9]$/, { timeout: 15_000 });
  await sign.click();
  await expect(field).toHaveValue(HEARD, { timeout: 30_000 });
  await expect(card()).toHaveCount(0);
});

test('dictation in a conversation in a window of its own: the microphone is given to that window’s page, and the words stand in its field', async () => {
  await setAccess('microphone=granted');
  const itemId = (await itemOf(thread('a')))!;
  await bridge('conversation:window', { itemId });
  await expect.poll(() => mozel.app.windows().some((page) => page.url().includes('/conversation.html'))).toBe(true);
  const own = mozel.app.windows().find((page) => page.url().includes('/conversation.html'))!;
  const sign = own.locator('.cv-voice');
  const field = own.locator('.cv-input');
  await expect(sign).not.toHaveClass(/\bunset\b/);
  await field.fill('');
  await sign.click();
  await expect(sign).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(sign.locator('.cv-voice-time')).toHaveText(/^0:0[1-9]$/, { timeout: 15_000 });
  // The main window's page is not the one listening: it is refused the microphone meanwhile.
  expect(await mozel.chrome.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => (s.getTracks().forEach((t) => t.stop()), 'allowed'), (e: DOMException) => e.name))).toBe('NotAllowedError');
  await sign.click();
  await expect(field).toHaveValue(HEARD, { timeout: 30_000 });
  await own.close();
});

test('a page in a tab lent to a conversation asks beside its address, and Allow gives it the microphone', async () => {
  await setAccess('microphone=granted');
  await bridge('item:create', { kind: 'web', url: `${site.url}/lent` });
  await expect.poll(async () => (await items()).some((item) => item.title === 'Lent page'), { timeout: 15_000 }).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
  await bridge('agent:lend-menu', { threadId: thread('a'), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Lent page');
    if (!entry) throw new Error('no menu entry Lent page');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(async () => (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === thread('a') && item.agent.lent)?.id ?? null, { timeout: 15_000 }).not.toBeNull();
  const lent = (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === thread('a') && item.agent.lent)!.id;
  // The conversation got a tab of its own, in its own profile: the user's tab of the same page is closed, so that the
  // page at that address is the lent one.
  const mine = (await items()).find((item) => item.kind === 'web' && item.title === 'Lent page' && item.id !== lent)?.id;
  if (mine) await bridge('item:close', { itemId: mine });
  await bridge('item:activate', { itemId: lent });
  const url = `${site.url}/lent`;
  await expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().filter((one) => one.getURL() === address).length, url)).toBe(1);
  const got = mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.executeJavaScript('run()', true) as Promise<string>, url);
  await expect(card().locator('.title')).toHaveText(`${site.url} wants to use your camera or microphone (microphone)`);
  // A conversation's tab keeps nothing: the card offers no Remember.
  await expect(card().getByRole('checkbox')).toHaveCount(0);
  await card().getByRole('button', { name: 'Allow', exact: true }).click();
  expect(await got).toBe('mic live');
});
