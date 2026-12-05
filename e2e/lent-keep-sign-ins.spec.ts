// Keep Sign-ins, per conversation. A tab lent to a conversation lives in a profile of the conversation's own in memory,
// and a sign-in made there is gone after a restart; with Keep Sign-ins (the conversation's More menu, or the globe's)
// the conversation gets a profile on disk of its own, the sign-in survives a restart, and nothing of it is in the
// user's own profile. Turned off, the user is asked first, then it is wiped (the tabs load again signed out, the folder
// goes); a conversation deleted takes it with it.
// Stand-ins: a site on 127.0.0.1 and its provider on localhost (e2e/sign-in-stands.ts), the T3 stand-in and its agent
// through Mozel's bridge; no model runs, no real site is opened.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { press, startSignInStands, type, type SignInStands } from './sign-in-stands.ts';

const run = promisify(execFile);
const AGENT = path.join(import.meta.dirname, 'fixtures', 't3-agent.mjs');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

let mozel: App;
let fake: FakeT3;
let stands: SignInStands;
let profile = '';
let t3home = '';
let lentId = '';
const threadId = () => `t3-${fake.threadIds.a}`;

type Item = { id: string; kind: string; url: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const items = async (): Promise<Item[]> => Object.values(((await bridge('state:get')) as { items: Record<string, Item> }).items);

const tool = async (name: string, args: Record<string, string>): Promise<string> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), T3CODE_THREAD_ID: fake.threadIds.a };
  const { stdout } = await run(process.execPath, [AGENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify([[name, args]])], { env, timeout: 60_000 });
  const answers = JSON.parse(stdout) as Array<{ tool: string; text?: string; error?: string }>;
  const last = answers.at(-1)!;
  return last.text ?? last.error ?? '';
};

const login = () => `${stands.site}/login`;
/** The site's sign-in page in the lent tab: whom it says is signed in, and where its profile is kept ('memory' when nowhere). */
const signedIn = () =>
  mozel.app.evaluate(async ({ webContents }, p) => {
    for (const one of webContents.getAllWebContents()) {
      if (one.isDestroyed() || !one.getURL().startsWith(p)) continue;
      const status = (await Promise.race([one.executeJavaScript(`document.getElementById('status').textContent`) as Promise<unknown>, new Promise((r) => setTimeout(() => r('no answer'), 5000))])) as string;
      return { status, kept: one.session.getStoragePath() ?? 'memory' };
    }
    return null;
  }, login());
/** The record main keeps: the conversation's kept profile, and the folder it would be in. */
const keptRecord = () => {
  const file = path.join(profile, 'kept-sign-ins.json');
  const record = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { kept: Record<string, string>; wipe: string[] }) : { kept: {}, wipe: [] };
  return record;
};
const folderOf = (name: string) => path.join(profile, 'Partitions', name.slice('persist:'.length));
/** The site's sign-in cookie in the user's own profile: never there. */
const usersOwn = () =>
  mozel.app.evaluate(async ({ session }) => (await session.fromPartition('persist:web').cookies.get({})).filter((c) => c.domain === '127.0.0.1' || c.domain === 'localhost').map((c) => c.name));

/** Signs in on the stand-in in the lent tab, as the user does it: the agent goes to the provider, the user takes over and types. */
async function signIn(user: string): Promise<void> {
  expect(await tool('browser_navigate', { tab: lentId, url: `${stands.idp}/authorize?mode=redirect&return=${encodeURIComponent(`${stands.site}/callback`)}` })).toContain('Went to');
  await bridge('agent:take-over', { itemId: lentId, on: true });
  const at = `${stands.idp}/authorize?mode=redirect`;
  await press(mozel, at, '#user');
  await type(mozel, at, user);
  await press(mozel, at, '#go');
  await expect.poll(async () => (await signedIn())?.status, { timeout: 15_000 }).toBe(`code-${user}`);
  await bridge('agent:take-over', { itemId: lentId, on: false });
}

async function launch(): Promise<void> {
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: t3Env(t3home) });
  // A native menu is kept instead of shown.
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
}

/** Quits and starts again on the same profile; the lent tab in front, its page loaded. */
async function restart(): Promise<void> {
  await mozel.close();
  await launch();
  await expect.poll(async () => (await items()).some((item) => item.id === lentId), { timeout: 15_000 }).toBe(true);
  await bridge('item:activate', { itemId: lentId });
  await expect.poll(async () => (await signedIn())?.status ?? null, { timeout: 20_000 }).not.toBeNull();
  await expect.poll(async () => (await signedIn())?.status, { timeout: 10_000 }).not.toBe('…');
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stands = await startSignInStands();
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-keep-sign-ins-')));
  profile = path.join(base, 'profile');
  t3home = path.join(base, 't3home');
  fake = await startFakeT3({ home: t3home, delayMs: 5 });
  await launch();
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await items()).some((item) => item.threadId === threadId())).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await bridge('agent:lend-menu', { threadId: threadId(), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'An Empty Tab');
    if (!entry) throw new Error('no menu entry An Empty Tab');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(async () => (await items()).find((item) => item.agent?.threadId === threadId() && item.agent.lent)?.id ?? '', { timeout: 20_000 }).not.toBe('');
  lentId = (await items()).find((item) => item.agent?.threadId === threadId() && item.agent.lent)!.id;
  expect(await tool('browser_navigate', { tab: lentId, url: login() })).toContain('Went to');
  await bridge('item:activate', { itemId: lentId });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await stands?.close();
});

test('by default a lent tab’s sign-in lives in memory: gone after a restart', async () => {
  test.setTimeout(120_000);
  await signIn('erin');
  expect((await signedIn())?.kept).toBe('memory');
  await restart();
  expect(await signedIn()).toEqual({ status: 'signed out', kept: 'memory' });
  expect(keptRecord().kept).toEqual({});
  expect(await usersOwn()).toEqual([]);
});

test('Keep Sign-ins from the conversation’s More menu: the tab moves to a profile of the conversation’s own on disk, signed in, and stays signed in after a restart', async () => {
  test.setTimeout(150_000);
  await signIn('dave');
  // The conversation's More menu: the switch, off, with what it means.
  const conversation = (await items()).find((item) => item.kind === 'agent' && item.threadId === threadId())!;
  await bridge('item:activate', { itemId: conversation.id });
  const more = mozel.chrome.locator('.cv-more-menu:visible').first();
  await more.click();
  const row = mozel.chrome.locator('.cv-menu .cv-menu-row', { hasText: /^Keep Sign-ins/ });
  await expect(row).toHaveAttribute('aria-checked', 'false');
  await expect(row).toContainText('the agent can use them while you are away');
  await row.click();
  await expect.poll(() => keptRecord().kept[threadId()] ?? '', { timeout: 10_000 }).toMatch(/^persist:agent-t3-[0-9a-f-]+-[0-9a-f]{8}$/);
  const name = keptRecord().kept[threadId()]!;
  // The tab's page moved there (loaded again), still signed in: what it had signed in to came along.
  await bridge('item:activate', { itemId: lentId });
  await expect.poll(async () => (await signedIn())?.kept, { timeout: 15_000 }).toBe(`${folderOf(name)}`);
  await expect.poll(async () => (await signedIn())?.status, { timeout: 10_000 }).toBe('code-dave');
  expect(existsSync(folderOf(name))).toBe(true);
  // The lent tab's chip says so while the user has it, and the conversation's row of it.
  await bridge('agent:take-over', { itemId: lentId, on: true });
  await tool('browser_snapshot', { tab: lentId });
  const chip = mozel.chrome.locator(`.pane-header[data-item="${lentId}"] .drive-chip`);
  await expect(chip.locator('.drive-chip-kept')).toHaveCount(1);
  await expect(chip.locator('.drive-chip-who')).toHaveAttribute('title', /keeps its sign-ins on this Mac/);
  await pictures(conversation.id, chip);
  await bridge('agent:take-over', { itemId: lentId, on: false });
  // Over a restart: signed in, in the same profile; nothing in the user's own.
  await restart();
  expect(await signedIn()).toEqual({ status: 'code-dave', kept: folderOf(name) });
  expect(await usersOwn()).toEqual([]);
  expect(mozel.errors()).toEqual([]);
});

test('turning it off asks first: Cancel keeps it; Sign Out wipes it, the tab loads signed out and the folder goes', async () => {
  test.setTimeout(150_000);
  const name = keptRecord().kept[threadId()]!;
  expect(name).toBeTruthy();
  const off = () => bridge('agent:keep-sign-ins', { threadId: threadId(), on: false }) as Promise<{ keep: boolean }>;
  let firstSaid = 'nothing yet';
  const first = off();
  void first.then((v) => (firstSaid = JSON.stringify(v)), (e: unknown) => (firstSaid = String(e)));
  // (Should the first question after a restart not be drawn, e.g. the ask page's "ready" arriving before main listens,
  // what the call said and the window's views are printed.)
  await expect(question(mozel).locator('.title'))
    .toHaveText('Sign out of the sites this conversation’s tabs used?')
    .catch(async (error: unknown) => {
      const views = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => (w.contentView.children as Electron.WebContentsView[]).map((v) => `${v.webContents?.getURL() ?? ''} ${v.getVisible()}`)));
      throw new Error(`${String(error)}\nthe call said: ${firstSaid}\nviews: ${JSON.stringify(views)}`);
    });
  await answer(mozel, 'Cancel');
  expect(await first).toEqual({ keep: true });
  expect(keptRecord().kept[threadId()]).toBe(name);
  const second = off();
  await expect(question(mozel).locator('.title')).toHaveText('Sign out of the sites this conversation’s tabs used?');
  await answer(mozel, 'Sign Out');
  expect(await second).toEqual({ keep: false });
  expect(keptRecord().kept).toEqual({});
  await bridge('item:activate', { itemId: lentId });
  await expect.poll(async () => await signedIn(), { timeout: 15_000 }).toEqual({ status: 'signed out', kept: 'memory' });
  await expect.poll(() => existsSync(folderOf(name)), { timeout: 10_000 }).toBe(false);
  // Not back after a restart either.
  await restart();
  expect(await signedIn()).toEqual({ status: 'signed out', kept: 'memory' });
  expect(existsSync(folderOf(name))).toBe(false);
  expect(keptRecord()).toEqual({ kept: {}, wipe: [] });
  expect(mozel.errors()).toEqual([]);
});

test('a conversation deleted for good in T3 takes its kept sign-ins with it: the profile is wiped and its folder goes', async () => {
  test.setTimeout(120_000);
  await pairT3(mozel, fake, [], { keepOwn: true });
  expect(await bridge('agent:keep-sign-ins', { threadId: threadId(), on: true })).toEqual({ keep: true });
  const name = keptRecord().kept[threadId()]!;
  await signIn('frank');
  expect((await signedIn())?.kept).toBe(folderOf(name));
  expect(existsSync(folderOf(name))).toBe(true);
  // Deleted for good in T3 (its own client, or Mozel's Delete, which asks T3 to): Mozel hears it and wipes.
  fake.deleteForGood(fake.threadIds.a);
  await expect.poll(() => keptRecord().kept, { timeout: 15_000 }).toEqual({});
  await expect.poll(() => existsSync(folderOf(name)), { timeout: 10_000 }).toBe(false);
  await expect.poll(async () => (await bridge('agent:kept-sign-ins')) as string[]).toEqual([]);
});

/** The switch and the chip, by day and by night (MOZEL_SHOTS names the folder; nothing is taken without it). */
async function pictures(conversationId: string, chip: ReturnType<App['chrome']['locator']>): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const theme = ((await bridge('settings:get')) as { theme: string }).theme;
  for (const look of ['light', 'dark'] as const) {
    await bridge('settings:set', { theme: look });
    await mozel.chrome.emulateMedia({ colorScheme: look });
    await mozel.chrome.waitForTimeout(400);
    await chip.screenshot({ path: path.join(SHOTS, `keep-chip-${look}.png`) });
    await bridge('item:activate', { itemId: conversationId });
    await mozel.chrome.locator('.cv-more-menu:visible').first().click();
    const menu = mozel.chrome.locator('.cv-menu');
    await expect(menu.locator('.cv-menu-row', { hasText: /^Keep Sign-ins/ })).toHaveAttribute('aria-checked', 'true');
    await mozel.chrome.waitForTimeout(300);
    await menu.screenshot({ path: path.join(SHOTS, `keep-menu-${look}.png`) });
    // Put away as a press beside it does (the menu takes no Escape of its own).
    await mozel.chrome.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await mozel.chrome.locator('.cv-lents').first().screenshot({ path: path.join(SHOTS, `keep-row-${look}.png`) }).catch(() => undefined);
    await bridge('item:activate', { itemId: lentId });
  }
  await bridge('settings:set', { theme });
  await mozel.chrome.emulateMedia({ colorScheme: null });
}
