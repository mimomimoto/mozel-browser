// The first-run sheet: one sheet over the first window of a new profile, every choice made already.
// On a fresh profile with MOZEL_ONBOARDING=1 (a run from source shows it only when asked, so that no other suite meets
// it): the look, the colour and the dashboard's look apply to the window as they are chosen; a browser found on this
// Mac says what it would bring in counts and is brought on Start Browsing; the default browser is asked on Start
// (macOS stood in for by MOZEL_TEST_DEFAULT_BROWSER); T3 Code pairs on its press through its own command and Orca turns
// on (stand-ins for both); the line on what leaves this Mac is in sight; every word keeps 4.5 to 1 by night and by day;
// a restart does not bring it back and Settings › About does; a key brings it with no motion. Later puts the look
// back and brings nothing. A profile that ended the Welcome before it never sees it; one quit in the middle does.
// What this Mac has is said by stand-ins (MOZEL_TEST_HOST_APPS, a Chrome profile in a home of the test's own): never
// the machine's own. Pictures go into MOZEL_SHOTS when it is set.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { bookmarksIn, launchMozel, menuCommand, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
let mozel: App;
let base = '';
let home = '';
let t3: FakeT3;
let orca: FakeOrca;
let hostEnv: Record<string, string> = {};

type Bridge = (c: string, p?: unknown) => Promise<unknown>;
const bridgeOf =
  (app: App): Bridge =>
  (c, p) =>
    app.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const settingsOf = async (app: App) => (await bridgeOf(app)('settings:get')) as { theme: string; dashboardStyle: string };
const spaceColour = async (app: App): Promise<string | null> => {
  const state = (await bridgeOf(app)('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; colour: string | null }> };
  return state.spaces.find((one) => one.id === state.activeSpaceId)?.colour ?? null;
};
const sheet = (app: App) => app.chrome.locator('.frs-sheet');
const record = (profile: string) => JSON.parse(readFileSync(path.join(profile, 'setup.json'), 'utf8')) as { shownAt: number; endedAt: number | null; ended: string | null };
const env = (extra: Record<string, string> = {}): Record<string, string> => ({ MOZEL_ONBOARDING: '1', MOZEL_TEST_BROWSERS_HOME: home, MOZEL_TEST_DEFAULT_BROWSER: 'stand-in', ...hostEnv, ...extra });
const launch = (profile: string, extra: Record<string, string> = {}) => launchMozel(profile, { args: ['--use-mock-keychain'], env: env(extra) });
const size = (app: App, width: number, height: number) => app.app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: s.w, height: s.h }), { w: width, h: height });
const closeOpen = async (): Promise<void> => {
  if (!mozel) return;
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
};
const still = (app: App) => app.chrome.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-first-run-')));
  // A Chrome profile of the test's own: two bookmarks in a folder, and a History with a real Chrome's large times.
  home = path.join(base, 'home');
  const chrome = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(chrome, { recursive: true });
  writeFileSync(
    path.join(chrome, 'Bookmarks'),
    JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'folder', name: 'Reading', children: [{ type: 'url', name: 'Example', url: 'https://example.com/' }, { type: 'url', name: 'Example Org', url: 'https://example.org/' }] }] }, other: { type: 'folder', children: [] } } }),
  );
  const db = new DatabaseSync(path.join(chrome, 'History'));
  db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)');
  const insert = db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, 0)');
  for (let i = 0; i < 3; i += 1) insert.run(`https://example.net/${i}`, `Page ${i}`, 2, 13_440_312_190_580_000n + BigInt(i) * 1_000_000n);
  db.close();
  // The hosts: T3 Code's server and its own `t3` command (which prints a code the stand-in takes), and Orca's.
  const t3Home = path.join(base, 't3home');
  t3 = await startFakeT3({ home: t3Home, delayMs: 25 });
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  const code = new URLSearchParams(new URL(t3.pairingLink()).hash.slice(1)).get('token') ?? '';
  mkdirSync(path.join(t3Home, 'bin'), { recursive: true });
  const command = path.join(t3Home, 'bin', 't3');
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' '{"id":"pl_e2e","credential":"${code}","scopes":[]}'\n`);
  chmodSync(command, 0o755);
  hostEnv = { MOZEL_TEST_HOST_APPS: 't3,orca', MOZEL_T3_HOME: t3Home, MOZEL_T3_RETRY_MS: '200', MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' };
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a first start shows the sheet, everything chosen already; the profile notes that it was shown', async () => {
  const profile = path.join(base, 'first');
  mozel = await launch(profile);
  await size(mozel, 1512, 820);
  const { chrome } = mozel;
  await expect(sheet(mozel)).toBeVisible();
  expect(record(profile)).toMatchObject({ ended: null, endedAt: null });
  await expect(chrome.locator('.frs-title')).toHaveText('Set up Mozel');
  await expect(chrome.getByRole('button', { name: 'Start Browsing' })).toBeFocused();
  // The line on what leaves this Mac is in sight from the start, and says what is sent by itself.
  const privacy = chrome.locator('.frs-privacy');
  await expect(privacy).toBeVisible();
  await expect(privacy).toContainText('go to Google for suggestions');
  await expect(privacy).toContainText('its own updates every six hours');
  await expect(privacy).toContainText('Chrome Web Store');
  await expect(privacy).toContainText('No telemetry, no crash reports');
  // A browser found here says what an import brings, counted; the first one found is on.
  const found = chrome.locator('.frs-browser[data-browser="Google Chrome"]');
  await expect(found.locator('.frs-counts')).toHaveText('2 bookmarks · 3 pages of history');
  await expect(found.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await expect(chrome.locator('.frs-browser')).toHaveCount(1);
  // The rows are headed by signs, not words: no heading in letters stands in the rows.
  await expect(chrome.locator('.frs-rows :is(h1, h2, h3, h4)')).toHaveCount(0);
  // Nothing on it shows a key.
  expect(await sheet(mozel).innerText()).not.toMatch(/[⌘⌥⇧⌃]/);
});

test('the look, the colour and the dashboard’s look apply to the window as they are chosen', async () => {
  const { chrome } = mozel;
  const before = await chrome.evaluate(() => document.documentElement.style.getPropertyValue('--g1'));
  await chrome.getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(async () => (await settingsOf(mozel)).theme).toBe('dark');
  await chrome.getByRole('radio', { name: 'Teal' }).click();
  await expect.poll(() => spaceColour(mozel)).toBe('#237a7a');
  await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--g1'))).not.toBe(before);
  await chrome.getByRole('radio', { name: /Mission/ }).click();
  await expect.poll(async () => (await settingsOf(mozel)).dashboardStyle).toBe('mission');
  await expect(chrome.getByRole('radio', { name: /Mission/ })).toHaveAttribute('aria-checked', 'true');
  // Arrows move a choice, and the keyboard follows it.
  await chrome.getByRole('radio', { name: /Mission/ }).focus();
  await chrome.keyboard.press('ArrowRight');
  await expect(chrome.getByRole('radio', { name: /Morning Paper/ })).toBeFocused();
  await expect.poll(async () => (await settingsOf(mozel)).dashboardStyle).toBe('morning-paper');
  await chrome.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await settingsOf(mozel)).dashboardStyle).toBe('mission');
});

test('T3 Code pairs on its press through its own command; Orca turns on; the default browser is a switch', async () => {
  const { chrome } = mozel;
  const bridge = bridgeOf(mozel);
  const t3Tile = chrome.locator('.frs-host[data-host="t3"]');
  await expect(t3Tile.locator('.frs-host-said')).toHaveText('Detected');
  await t3Tile.getByRole('button', { name: 'Pair' }).click();
  await expect(t3Tile.locator('.frs-host-said')).toHaveText('Connected', { timeout: 20_000 });
  expect(((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  const orcaTile = chrome.locator('.frs-host[data-host="orca"]');
  await orcaTile.getByRole('button', { name: 'Turn On' }).click();
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; enabled: boolean }>).find((one) => one.hostId === 'orca')?.enabled).toBe(true);
  const makeDefault = chrome.getByRole('switch', { name: 'Make Mozel the default browser' });
  await expect(makeDefault).toHaveAttribute('aria-checked', 'false');
  await makeDefault.click();
  await expect(makeDefault).toHaveAttribute('aria-checked', 'true');
  // Asked of macOS only on Start Browsing.
  expect(((await bridge('app:default-browser', { set: false })) as { isDefault: boolean }).isDefault).toBe(false);
});

test('every word of the sheet keeps 4.5 to 1, by night and by day', async () => {
  const { chrome } = mozel;
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await chrome.getByRole('radio', { name: scheme === 'dark' ? 'Dark' : 'Light' }).click();
    await still(mozel);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `first-run-${scheme}.png`) });
    const read = await wordsOnGlass(chrome, '.frs-sheet', BEHIND_GROUNDS[scheme]);
    expect(read.lines).toBeGreaterThan(12);
    expect(read.low, read.which).toBeGreaterThanOrEqual(4.5);
  }
  await chrome.getByRole('radio', { name: 'Dark' }).click();
  await chrome.emulateMedia({ colorScheme: 'dark' });
});

test('Start Browsing keeps what was chosen, brings the browser in and asks to be the default; never again after a restart', async () => {
  const profile = path.join(base, 'first');
  const { chrome } = mozel;
  const bridge = bridgeOf(mozel);
  const before = await bookmarksIn(mozel);
  await chrome.getByRole('button', { name: 'Start Browsing' }).click();
  await expect(sheet(mozel)).toBeHidden();
  await expect.poll(() => bookmarksIn(mozel), { timeout: 15_000 }).toBe(before + 2);
  await expect.poll(async () => ((await bridge('history:search', { query: 'example.net', limit: 10 })) as unknown[]).length).toBe(3);
  await expect(chrome.locator('.toast')).toContainText('From Google Chrome: 2 bookmarks and 3 pages of history in');
  await expect.poll(async () => ((await bridge('app:default-browser', { set: false })) as { isDefault: boolean }).isDefault).toBe(true);
  expect(await settingsOf(mozel)).toMatchObject({ theme: 'dark', dashboardStyle: 'mission' });
  expect(await spaceColour(mozel)).toBe('#237a7a');
  expect(record(profile)).toMatchObject({ ended: 'started' });
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
  mozel = await launch(profile);
  await mozel.chrome.waitForFunction(() => document.querySelector('.sidebar') !== null);
  await mozel.chrome.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
  await expect(sheet(mozel)).toBeHidden();
});

test('Settings › About brings it again; a key brings it with no motion, and Escape is Later', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^About$/ }).click();
  const again = chrome.getByRole('button', { name: 'Show Setup Again' });
  await again.focus();
  await chrome.keyboard.press('Enter');
  await expect(sheet(mozel)).toBeVisible();
  expect(await chrome.evaluate(() => document.querySelector('.frs')!.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(chrome.locator('.settings-nav')).toBeHidden();
  await chrome.keyboard.press('Escape');
  await expect(sheet(mozel)).toBeHidden();
});

test('Later puts the look back as the sheet showed it, and brings nothing in', async () => {
  await closeOpen();
  const profile = path.join(base, 'later');
  mozel = await launch(profile);
  const { chrome } = mozel;
  await expect(sheet(mozel)).toBeVisible();
  const start = await settingsOf(mozel);
  // Pictures of the sheet as a first start shows it (Mozel's own colours), when a run asks for them.
  if (SHOTS) {
    await size(mozel, 1512, 820);
    for (const scheme of ['light', 'dark'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await still(mozel);
      await chrome.screenshot({ path: path.join(SHOTS, `first-start-${scheme}.png`) });
    }
  }
  await expect(chrome.locator('.frs-browser')).toHaveCount(1);
  await chrome.getByRole('radio', { name: 'Light' }).click();
  await chrome.getByRole('radio', { name: 'Rose' }).click();
  await chrome.getByRole('radio', { name: /Sumi Night/ }).click();
  await expect.poll(async () => (await settingsOf(mozel)).dashboardStyle).toBe('sumi-night');
  await expect.poll(() => spaceColour(mozel)).not.toBeNull();
  const before = await bookmarksIn(mozel);
  await chrome.getByRole('button', { name: 'Later' }).click();
  await expect(sheet(mozel)).toBeHidden();
  await expect.poll(async () => (await settingsOf(mozel)).theme).toBe(start.theme);
  await expect.poll(async () => (await settingsOf(mozel)).dashboardStyle).toBe(start.dashboardStyle);
  await expect.poll(() => spaceColour(mozel)).toBeNull();
  await mozel.chrome.evaluate(() => new Promise((resolve) => setTimeout(resolve, 800)));
  expect(await bookmarksIn(mozel)).toBe(before);
  expect(((await bridgeOf(mozel)('history:search', { query: 'example.net', limit: 10 })) as unknown[]).length).toBe(0);
  expect(record(profile)).toMatchObject({ ended: 'later' });
});

test('a profile that ended the Welcome never sees the sheet; one quit in the middle of it does', async () => {
  await closeOpen();
  const ended = path.join(base, 'welcome-ended');
  mkdirSync(ended, { recursive: true });
  writeFileSync(path.join(ended, 'welcome.json'), JSON.stringify({ shownAt: 1, endedAt: 2, ended: 'finished', reached: 'done' }));
  mozel = await launch(ended);
  await mozel.chrome.waitForFunction(() => document.querySelector('.sidebar') !== null);
  await mozel.chrome.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
  await expect(sheet(mozel)).toBeHidden();
  expect(() => readFileSync(path.join(ended, 'setup.json'))).toThrow();
  await mozel.close();
  const halfway = path.join(base, 'welcome-halfway');
  mkdirSync(halfway, { recursive: true });
  writeFileSync(path.join(halfway, 'welcome.json'), JSON.stringify({ shownAt: 1, endedAt: null, ended: null, reached: null }));
  mozel = await launch(halfway);
  await expect(sheet(mozel)).toBeVisible();
  // Nothing found on this Mac: no browser row, and the hosts say where to get them.
  await mozel.close();
  const bare = path.join(base, 'bare');
  mozel = await launch(bare, { MOZEL_TEST_BROWSERS_HOME: path.join(base, 'empty-home'), MOZEL_TEST_HOST_APPS: '' });
  await expect(sheet(mozel)).toBeVisible();
  await expect(mozel.chrome.locator('.frs-row-hosts')).toBeVisible();
  await expect(mozel.chrome.locator('.frs-row-bring')).toHaveCount(0);
  await expect(mozel.chrome.locator('.frs-host[data-host="t3"] .frs-host-said')).toHaveText('Not on this Mac');
  await expect(mozel.chrome.locator('.frs-host[data-host="t3"]').getByRole('button', { name: 'Get' })).toBeVisible();
});
