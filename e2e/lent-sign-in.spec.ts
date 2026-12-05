// Signing in on a tab lent to a conversation. Local stand-ins of the common shapes: a site on 127.0.0.1 and an identity
// provider on localhost (another site). A sign-in window the site opens (window.open, the provider posts its answer
// back to `window.opener` and closes itself) opens in the conversation's own profile as a tab of the same lend, with
// its opener, and the sign-in reaches the lent tab; nothing of it lands in the user's own profile. A sign-in that
// leaves for the provider and comes back completes in the lent tab. While the user has taken the tab over, the page is
// theirs as any other tab is (the agent's replacements of alert() and its binding are gone) and what they type lands
// in it; Hand Back puts the agent's back.
// The agent is the stand-in of e2e/fixtures/t3-agent.mjs, through Mozel's bridge; no model runs.
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { TAKEN_OVER } from '../src/shared/agent-cursor.ts';
import { press as pressIn, startSignInStands, type as typeIn, type SignInStands } from './sign-in-stands.ts';

const press = (prefix: string, selector: string) => pressIn(mozel, prefix, selector);
const type = (prefix: string, words: string) => typeIn(mozel, prefix, words);

const run = promisify(execFile);
const AGENT = path.join(import.meta.dirname, 'fixtures', 't3-agent.mjs');

let mozel: App;
let fake: FakeT3;
let stands: SignInStands;
let lentId = '';
const threadId = () => `t3-${fake.threadIds.a}`;

type Item = { id: string; kind: string; url: string; agent?: { threadId: string; lent: boolean } | null };
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, Item> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const webItems = async (): Promise<Item[]> => Object.values((await snap()).items).filter((item) => item.kind === 'web');
const active = async (): Promise<string | null> => {
  const s = await snap();
  return s.spaces.find((space) => space.id === s.activeSpaceId)?.activeItemId ?? null;
};

/** One tool of the agent's, through the bridge: what it said. */
const tool = async (name: string, args: Record<string, string>): Promise<string> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), T3CODE_THREAD_ID: fake.threadIds.a };
  const { stdout } = await run(process.execPath, [AGENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify([[name, args]])], { env, timeout: 60_000 });
  const answers = JSON.parse(stdout) as Array<{ tool: string; text?: string; error?: string }>;
  const last = answers.at(-1)!;
  return last.text ?? last.error ?? '';
};

/** The pages at an address (a prefix): which profile each is in, and what a script read there (no protocol). */
const pages = (prefix: string, code = 'null') =>
  mozel.app.evaluate(
    async ({ webContents, session }, [p, c, t]) => {
      const out: Array<{ profile: string; value: unknown }> = [];
      for (const one of webContents.getAllWebContents()) {
        if (one.isDestroyed() || !one.getURL().startsWith(p)) continue;
        const profile = one.session === session.fromPartition(`agent-${t}`) ? 'agent' : one.session === session.fromPartition('persist:web') ? 'user' : 'other';
        const value: unknown = await Promise.race([(one.executeJavaScript(c, true) as Promise<unknown>).catch((e: unknown) => `error ${String(e)}`), new Promise<string>((r) => setTimeout(() => r('no answer'), 6000))]);
        out.push({ profile, value });
      }
      return out;
    },
    [prefix, code, threadId()] as const,
  );

/** The cookies of the two stand-ins' hosts in the conversation's profile and in the user's own. */
const cookies = () =>
  mozel.app.evaluate(async ({ session }, t) => {
    const of = async (name: string) =>
      (await session.fromPartition(name).cookies.get({}))
        .filter((c) => c.domain === 'localhost' || c.domain === '127.0.0.1')
        .map((c) => `${c.domain} ${c.name}=${c.value}`)
        .sort();
    return { agent: await of(`agent-${t}`), user: await of('persist:web') };
  }, threadId());

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stands = await startSignInStands();
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-lent-sign-in-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
  // A native menu is kept instead of shown.
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  await expect.poll(async () => Object.values((await snap()).items).some((item) => (item as { threadId?: string }).threadId === threadId())).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  // An empty tab lent to the conversation; its agent takes it to the site's sign-in.
  await bridge('agent:lend-menu', { threadId: threadId(), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'An Empty Tab');
    if (!entry) throw new Error('no menu entry An Empty Tab');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(async () => (await webItems()).find((item) => item.agent?.threadId === threadId() && item.agent.lent)?.id ?? '', { timeout: 20_000 }).not.toBe('');
  lentId = (await webItems()).find((item) => item.agent?.threadId === threadId() && item.agent.lent)!.id;
  expect(await tool('browser_navigate', { tab: lentId, url: `${stands.site}/login` })).toContain('Went to');
  await bridge('item:activate', { itemId: lentId });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await stands?.close();
});

const login = () => `${stands.site}/login`;
/** What of Mozel's the page can see on itself: the agent's alert() and the two names its tools put on the window. */
const MARKS = `({ alert: /\\[native code\\]/.test(String(window.alert)), dialogs: typeof window.__mozelDialogs, binding: typeof window.__mozelDialogSaid })`;

test('Take Over gives the user the page as any tab: what they type lands, and the agent’s marks are off it until Hand Back', async () => {
  test.setTimeout(90_000);
  await expect.poll(async () => (await pages(login(), 'document.readyState'))[0]?.value, { timeout: 15_000 }).toBe('complete');
  // Held by the agent: its alert() stands in for the page's, its binding on the window.
  expect((await pages(login(), MARKS))[0]?.value).toEqual({ alert: false, dialogs: 'object', binding: 'function' });
  await bridge('agent:take-over', { itemId: lentId, on: true });
  // The user's: the page's own alert(), nothing of Mozel's on its window.
  await expect.poll(async () => (await pages(login(), MARKS))[0]?.value, { timeout: 10_000 }).toEqual({ alert: true, dialogs: 'undefined', binding: 'undefined' });
  expect(await tool('browser_snapshot', { tab: lentId })).toBe(TAKEN_OVER);
  // What the user types lands in the page.
  await press(login(), '#own');
  await type(login(), 'alice');
  await expect.poll(async () => (await pages(login(), `document.getElementById('own').value`))[0]?.value).toBe('alice');
  // Hand Back: the agent's are put back, and its tools act again.
  await bridge('agent:take-over', { itemId: lentId, on: false });
  expect(await tool('browser_snapshot', { tab: lentId })).toContain('Continue with the provider');
  expect((await pages(login(), MARKS))[0]?.value).toEqual({ alert: false, dialogs: 'object', binding: 'function' });
  expect(mozel.errors()).toEqual([]);
});

test('a sign-in window from a lent tab is a tab of the same lend, in the conversation’s profile, with its opener; the sign-in reaches the lent tab', async () => {
  test.setTimeout(90_000);
  await bridge('agent:take-over', { itemId: lentId, on: true });
  const before = new Set((await webItems()).map((item) => item.id));
  await press(login(), '#popup');
  await expect.poll(async () => (await webItems()).filter((item) => !before.has(item.id)).length, { timeout: 10_000 }).toBe(1);
  const popup = (await webItems()).find((item) => !before.has(item.id))!;
  // The conversation's, lent as its opener is; in front, as a window of its own would be.
  expect(popup.agent).toEqual({ threadId: threadId(), lent: true });
  expect(await active()).toBe(popup.id);
  const authorize = `${stands.idp}/authorize?mode=popup`;
  await expect.poll(async () => (await pages(authorize, 'document.readyState'))[0]?.value, { timeout: 15_000 }).toBe('complete');
  // Its page is in the conversation's profile, and the page that opened it is its opener.
  expect(await pages(authorize, 'window.opener !== null')).toEqual([{ profile: 'agent', value: true }]);
  // Opened while the user has the lent tab: it is theirs too, and the agent waits.
  expect(await tool('browser_snapshot', { tab: popup.id })).toBe(TAKEN_OVER);
  // The user signs in there: the provider answers the opener and closes itself; the user is back on the lent tab, signed in.
  await press(authorize, '#user');
  await type(authorize, 'bob');
  await press(authorize, '#go');
  await expect.poll(async () => (await webItems()).some((item) => item.id === popup.id), { timeout: 10_000 }).toBe(false);
  await expect.poll(active).toBe(lentId);
  await expect.poll(async () => (await pages(login(), `document.getElementById('status').textContent`))[0]?.value, { timeout: 10_000 }).toBe('code-bob');
  // Every cookie of it is in the conversation's profile; none in the user's own.
  expect(await cookies()).toEqual({ agent: ['127.0.0.1 sid=code-bob', 'localhost idp_user=bob'], user: [] });
  await bridge('agent:take-over', { itemId: lentId, on: false });
  expect(mozel.errors()).toEqual([]);
});

test('a tab a lent page opens without an opener is the conversation’s too, never the user’s', async () => {
  test.setTimeout(60_000);
  await bridge('agent:take-over', { itemId: lentId, on: true });
  const before = new Set((await webItems()).map((item) => item.id));
  await press(login(), '#noopener');
  await expect.poll(async () => (await webItems()).filter((item) => !before.has(item.id)).length, { timeout: 10_000 }).toBe(1);
  const opened = (await webItems()).find((item) => !before.has(item.id))!;
  expect(opened.agent).toEqual({ threadId: threadId(), lent: true });
  const at = `${stands.idp}/authorize?mode=popup&tab`;
  await expect.poll(async () => (await pages(at, 'document.readyState'))[0]?.value, { timeout: 15_000 }).toBe('complete');
  expect(await pages(at, 'window.opener === null')).toEqual([{ profile: 'agent', value: true }]);
  await bridge('item:close', { itemId: opened.id });
  await bridge('agent:take-over', { itemId: lentId, on: false });
  expect(mozel.errors()).toEqual([]);
});

test('a sign-in that leaves for the provider and comes back completes in the lent tab, in the conversation’s profile', async () => {
  test.setTimeout(60_000);
  await mozel.app.evaluate(async ({ session }, t) => session.fromPartition(`agent-${t}`).clearStorageData({ storages: ['cookies'] }), threadId());
  expect(await tool('browser_navigate', { tab: lentId, url: login() })).toContain('Went to');
  await bridge('agent:take-over', { itemId: lentId, on: true });
  await expect.poll(async () => (await pages(login(), `document.getElementById('status').textContent`))[0]?.value, { timeout: 10_000 }).toBe('signed out');
  await press(login(), '#redirect');
  const at = `${stands.idp}/authorize?mode=redirect`;
  await expect.poll(async () => (await pages(at, 'document.readyState'))[0]?.value, { timeout: 15_000 }).toBe('complete');
  expect((await pages(at))[0]?.profile).toBe('agent');
  await press(at, '#user');
  await type(at, 'carol');
  await press(at, '#go');
  await expect.poll(async () => (await pages(login(), `document.getElementById('status').textContent`))[0]?.value, { timeout: 15_000 }).toBe('code-carol');
  expect((await webItems()).find((item) => item.id === lentId)?.url).toBe(login());
  expect(await cookies()).toEqual({ agent: ['127.0.0.1 sid=code-carol', 'localhost idp_user=carol'], user: [] });
  await bridge('agent:take-over', { itemId: lentId, on: false });
  expect(mozel.errors()).toEqual([]);
});
