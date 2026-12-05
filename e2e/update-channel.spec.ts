// Settings › About › Updates with the stand-in updater that has a feed (`MOZEL_UPDATER_FEED`, the feed's current
// release; nothing is fetched): the switch for automatic checks and the status with its one button, nothing to choose
// between builds; a profile that followed an alpha feed forgets it on a release build and takes the update; a
// developer's MOZEL_UPDATE_FEED over plain http is refused. (e2e/update-restart.spec.ts follows a restart through.)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

const ALPHA_FEED = 'https://downloads.mozel.dev/mac/alpha/0123456789abcdef0123456789abcdef/feed.json';

let mozel: App;
let base: string;

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-updates-')));
  // This build says 0.1.0 (package.json), and so does the stand-in feed: up to date.
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_UPDATER: path.join(base, 'installed.log'), MOZEL_UPDATER_FEED: '0.1.0' } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close().catch(() => undefined);
  expect(errors, errors.join('\n')).toEqual([]);
});

const call = (app: App, c: string, p?: unknown) => app.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const updatesOf = (chrome: Page) => chrome.locator('.settings section', { has: chrome.locator('.section-head', { hasText: /^Updates/ }) });

async function openAbout(app: App): Promise<void> {
  await app.chrome.locator('.dock button[title^="Settings"]').click();
  await app.chrome.locator('.settings .nav-item', { hasText: /^About$/ }).click();
}

test('Updates holds the automatic switch, on by default, and the status with Check Now; no channel, no feed, no alpha', async () => {
  const { chrome } = mozel;
  expect(((await call(mozel, 'settings:get')) as { updates: unknown }).updates).toEqual({ auto: true, alphaUntilStable: null });
  await openAbout(mozel);
  const updates = updatesOf(chrome);
  await expect(updates.locator('.setting-row > .label')).toHaveText(['Automatic', 'Status']);
  await expect(updates.locator('.toggle-row')).toHaveText('Check for updates automatically');
  await expect(updates.locator('.toggle')).toHaveAttribute('aria-checked', 'true');
  await expect(chrome.locator('.settings .update-channel, .settings .update-feed, .settings .update-stable-feed')).toHaveCount(0);
  expect(await updates.innerText()).not.toMatch(/alpha|channel|feed/i);
  // On by default: the check ran at the start, and this build is the feed's.
  await expect(updates.locator('.update-status')).toHaveText(/^Up to date · checked /);
  await expect(updates.locator('button.update-check')).toHaveText('Check Now');
  await expect(updates.locator('button.update-check')).toBeEnabled();
});

test('the switch turns automatic checks off and on; Check Now checks once either way', async () => {
  const { chrome } = mozel;
  const updates = updatesOf(chrome);
  await updates.locator('.toggle').click();
  await expect(updates.locator('.toggle')).toHaveAttribute('aria-checked', 'false');
  await expect(updates.locator('.update-status')).toHaveText('Automatic checks are off');
  expect(((await call(mozel, 'settings:get')) as { updates: { auto: boolean } }).updates.auto).toBe(false);
  await updates.locator('button.update-check').click();
  await expect(updates.locator('.update-status')).toHaveText(/^Up to date · checked /);
  await updates.locator('.toggle').click();
  await expect(updates.locator('.toggle')).toHaveAttribute('aria-checked', 'true');
  expect(((await call(mozel, 'settings:get')) as { updates: { auto: boolean } }).updates.auto).toBe(true);
  await expect(updates.locator('.update-status')).toHaveText(/^Up to date · checked /);
  await chrome.keyboard.press('Escape');
});

test('a profile that followed an alpha feed forgets it on a release build, takes the update, and Restart to Update installs it', async () => {
  test.setTimeout(90_000);
  // A settings file from a build with channels (form 8), on the alpha channel with automatic checks off, as they were
  // by default then; this build (0.1.0) is a release. The file is read with checks on, the new default.
  const profile = path.join(base, 'profile-alpha');
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 8, updates: { auto: false, channel: 'alpha', feedUrl: ALPHA_FEED } }));
  const installed = path.join(base, 'alpha-installed.log');
  const moved = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { MOZEL_UPDATER: installed, MOZEL_UPDATER_FEED: '0.1.1' } });
  try {
    await expect.poll(async () => ((await call(moved, 'settings:get')) as { updates: unknown }).updates).toEqual({ auto: true, alphaUntilStable: null });
    await expect.poll(() => readFileSync(path.join(profile, 'settings.json'), 'utf8')).not.toContain('mac/alpha');
    await openAbout(moved);
    const updates = updatesOf(moved.chrome);
    await expect(updates.locator('.update-status')).toHaveText('Mozel 0.1.1 is downloaded · restart to update');
    await expect(updates.locator('button.update-check')).toHaveCount(0);
    await expect(updates.locator('button.update-install')).toHaveText('Restart to Update');
    expect(existsSync(installed)).toBe(false);
    const gone = new Promise<void>((resolve) => moved.app.once('close', () => resolve()));
    await updates.locator('button.update-install').click();
    await gone;
    expect(readFileSync(installed, 'utf8')).toBe('installed\n');
  } finally {
    await moved.close().catch(() => undefined);
  }
});

test('a developer’s MOZEL_UPDATE_FEED over plain http is refused, and the status says so', async () => {
  test.setTimeout(60_000);
  const plain = await launchMozel(path.join(base, 'profile-http'), { args: ['--use-mock-keychain'], env: { MOZEL_UPDATER: path.join(base, 'http.log'), MOZEL_UPDATER_FEED: '0.1.1', MOZEL_UPDATE_FEED: 'http://downloads.mozel.dev/mac/alpha/x/feed.json' } });
  try {
    expect(await call(plain, 'update:status')).toEqual({ phase: 'error', message: 'MOZEL_UPDATE_FEED must be an https address' });
    await openAbout(plain);
    await expect(updatesOf(plain.chrome).locator('.update-status')).toHaveText('Error: MOZEL_UPDATE_FEED must be an https address');
    expect(existsSync(path.join(base, 'http.log'))).toBe(false);
  } finally {
    await plain.close();
  }
});
