// Bringing what another browser had, from profiles of the test's own in a home of its own
// (MOZEL_TEST_BROWSERS_HOME; tests/helpers/browser-profiles.ts), never the machine's: Arc's sidebar comes as Arc had it
// (its spaces, folders and favorites, not Arc's leftover "Imported from Chrome / Bookmarks bar"), Chrome's bookmarks with
// the bar at the top, every page wearing the icon its browser kept for it (not the bookmark sign); the extensions of a
// profile are listed and Add All goes through Mozel's own store flow, one question each, against a store of the test's
// own (a local server, as e2e/webstore.spec.ts has it): nothing is fetched from Google or from any site.
import crypto from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { EXT_IDS, writeArcProfile, writeChromeProfile } from '../tests/helpers/browser-profiles.ts';
import { newSigner, packCrx, packZip } from '../tests/helpers/pack.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { answer, launchMozel, menuCommand, question, wordsOnGlass, type App } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let server: http.Server;
const store = newSigner();
/** The one extension the test's store has; another that it answers "no such extension" for. */
const reader = newSigner();
const gone = newSigner();
/** Where the pictures go when a run asks for them (MOZEL_IMPORT_SHOTS: a folder). */
const shots = process.env['MOZEL_IMPORT_SHOTS'] ?? '';
const asked: string[] = [];

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
interface Shown {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string }>;
  bookmarks: Array<{ title: string; folder: string | null; favicon: string | null; spaceId: string }>;
  favorites: Array<{ title: string; favicon: string | null; spaceId: string | null }>;
}
const shown = () => bridge('state:get') as Promise<Shown>;
const spaceId = async (name: string): Promise<string> => (await shown()).spaces.find((one) => one.name === name)?.id ?? '';
/** A space's bookmarks (the state shows the bookmarks of the space in front): that space comes to the front. */
const bookmarksOf = async (name: string) => {
  const id = await spaceId(name);
  if ((await shown()).activeSpaceId !== id) await bridge('space:activate', { spaceId: id });
  const state = await shown();
  return state.bookmarks.filter((one) => one.spaceId === id).map((one) => [one.title, one.folder, one.favicon?.startsWith('data:image/png;base64,') ?? false]);
};

/** Settings' own scroller brings this into sight, its top a little under the page's top (`scrollIntoView` would move every box around it that clips). */
async function inSight(selector: string): Promise<void> {
  await mozel.chrome.evaluate((which) => {
    const el = document.querySelector(which);
    const scroller = el?.closest<HTMLElement>('.panel');
    if (el && scroller) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 160;
  }, selector);
}

async function picture(name: string): Promise<void> {
  if (!shots) return;
  for (const look of ['light', 'dark'] as const) {
    await bridge('settings:set', { theme: look });
    await mozel.chrome.emulateMedia({ colorScheme: look });
    // The colours ease for a moment after the change.
    await mozel.chrome.waitForTimeout(600);
    await mozel.chrome.screenshot({ path: path.join(shots, `${name}-${look}.png`) });
  }
  await bridge('settings:set', { theme: 'system' });
}

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-import-')));
  const home = path.join(base, 'home');
  mkdirSync(home);
  writeChromeProfile(home, { reader: reader.id });
  writeArcProfile(home, { reader: reader.id, missing: gone.id });
  const file = packCrx(packZip([{ name: 'manifest.json', data: JSON.stringify({ name: 'Reader Mode', version: '1.0', manifest_version: 3 }) }]), reader, { others: [store] });
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    asked.push(url.pathname + url.search);
    const id = /id=([a-p]{32})/.exec(url.searchParams.get('x') ?? '')?.[1];
    if (url.pathname === '/service/update2/crx' && id === reader.id) res.writeHead(200, { 'Content-Type': 'application/x-chrome-extension' }).end(file);
    // As the update service does for an id it does not have.
    else res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const storeUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, {
    args: ['--use-mock-keychain'],
    env: { MOZEL_TEST_BROWSERS_HOME: home, MOZEL_STORE_URL: storeUrl, MOZEL_STORE_KEY: crypto.createHash('sha256').update(store.key).digest('hex') },
  });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Arc comes as Arc had it: its spaces, folders and favorites, each page with its site’s icon, nothing of Arc’s “Imported from Chrome”', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Import from Another Browser…');
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('General');
  // The browsers of the test's home, each on a row of its own, without a file dialog.
  await expect(chrome.locator('.imp-row')).toHaveCount(2);
  const arc = chrome.locator('.imp-row[data-browser="Arc"]');
  await arc.getByRole('button', { name: 'Bookmarks', exact: true }).click();
  await expect(chrome.locator('.toast')).toHaveText('From Arc: 6 bookmarks in, in 3 folders and 2 favorites; new spaces Personal and Work');
  // Arc's two spaces are spaces here; the space in use stays in front.
  const before = await shown();
  expect(before.spaces.map((one) => one.name)).toEqual(['Home', 'Personal', 'Work']);
  expect(before.spaces.find((one) => one.id === before.activeSpaceId)?.name).toBe('Home');
  expect(await bookmarksOf('Personal')).toEqual([
    ['News', null, true],
    ['Docs', 'Reading', true],
    ['Plain', 'Reading/Later', false],
    ['Code', null, true],
    ['Shop', null, true],
  ]);
  expect(await bookmarksOf('Work')).toEqual([['Mail', 'Projects', true]]);
  expect(await bookmarksOf('Home')).toEqual([]);
  const state = await shown();
  expect(state.favorites.map((one) => [one.title, one.spaceId, one.favicon?.startsWith('data:image/png') ?? false])).toEqual([
    ['Mail', null, true],
    ['Cart', null, true],
  ]);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings-nav')).toBeHidden();

  // In the sidebar: Arc's folders, and each row wears its site's picture; only the page no browser had an icon for
  // shows the bookmark sign. Nothing of Arc's leftover "Imported from Chrome" in any space.
  for (const name of ['Work', 'Home', 'Personal']) {
    await bridge('space:activate', { spaceId: await spaceId(name) });
    expect((await shown()).bookmarks.some((one) => /Imported from|Bookmarks bar/i.test(one.folder ?? ''))).toBe(false);
  }
  const rows = chrome.locator('.bookmarks-section .bmk');
  await expect(rows).toHaveCount(5);
  await expect(chrome.locator('.bookmarks-section .bmk-folder[data-path="Reading"]')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk-folder[data-path="Reading/Later"]')).toHaveCount(1);
  await expect(rows.locator('.ico img')).toHaveCount(4);
  expect(await rows.locator('.ico img').evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([32, 32, 32, 32]);
  await expect(rows.filter({ hasText: /^Plain$/ }).locator('.ico svg')).toHaveCount(1);
  await expect(chrome.locator('.favorites .fav img')).toHaveCount(2);
  await picture('arc-bookmarks');
});

test('Chrome’s bookmarks: the bar at the top, Other bookmarks as one folder, icons from Chrome’s own file; a second press brings nothing new', async () => {
  const { chrome } = mozel;
  await bridge('space:activate', { spaceId: await spaceId('Home') });
  await menuCommand(mozel, 'Import from Another Browser…');
  const row = chrome.locator('.imp-row[data-browser="Google Chrome"]');
  await row.getByRole('button', { name: 'Bookmarks', exact: true }).click();
  await expect(chrome.locator('.toast')).toHaveText('From Google Chrome: 4 bookmarks in, in 2 folders');
  expect(await bookmarksOf('Home')).toEqual([
    ['News', null, true],
    ['Docs', 'Work', true],
    ['Mail', 'Work', true],
    // Its site had no icon in Chrome's file: none until a page of the site is opened.
    ['Plain', 'Other bookmarks', false],
  ]);
  await row.getByRole('button', { name: 'Bookmarks', exact: true }).click();
  await expect(chrome.locator('.toast')).toHaveText('From Google Chrome: no new bookmarks: they are here already');
  expect((await bookmarksOf('Home')).length).toBe(4);
  await chrome.keyboard.press('Escape');
});

test('a browser’s extensions are listed with what cannot come and why; Add All asks for each through the store flow, and says what could not be added', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Import from Another Browser…');
  const arc = chrome.locator('.imp-row[data-browser="Arc"]');
  await arc.getByRole('button', { name: 'Extensions (2)' }).click();
  const list = chrome.locator('.bx[data-browser="Arc"]');
  await expect(list.locator('.bx-note').first()).toHaveText('Each comes from the Chrome Web Store and asks before it is added. What an extension kept in Arc (its settings, sign-ins and data) stays there: in Mozel it starts fresh.');
  await expect(list.locator('.bx-name')).toHaveText(['Gone From The Store', 'Reader Mode']);
  // Nothing went to the store by listing them.
  expect(asked).toEqual([]);
  await inSight('.settings .imp-row[data-browser="Arc"]');
  await picture('arc-extensions');
  // Its words keep at least 4.5:1 on Settings' page, in dark and in light.
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await chrome.waitForTimeout(400);
    const read = await wordsOnGlass(chrome, '.settings .bx', BEHIND_GROUNDS[scheme]);
    expect(read.lines).toBeGreaterThanOrEqual(5);
    expect(read.low, read.which).toBeGreaterThanOrEqual(4.5);
  }
  await bridge('settings:set', { theme: 'system' });
  await chrome.emulateMedia({ colorScheme: 'light' });
  await list.getByRole('button', { name: 'Add All (2)' }).click();
  // The store has no file for the first: its row says so, and the next one is asked about.
  await expect(list.locator(`.bx-row[data-id="${gone.id}"] .bx-said`)).toHaveText('The store has no such extension for this version of Mozel');
  await expect(question(mozel)).toContainText('Add Reader Mode to Mozel?');
  await answer(mozel, 'Add');
  await expect(list.locator(`.bx-row[data-id="${reader.id}"] .bx-said`)).toHaveText('Added');
  await expect(list.locator('.bx-summary')).toHaveText('Added 1 of 2. 1 extension could not be added: its row says why.');
  await expect(list.getByRole('button', { name: 'Add All' })).toBeDisabled();
  const installed = (await bridge('ext:list')) as Array<{ name: string; storeId: string | null }>;
  expect(installed.map((one) => [one.name, one.storeId])).toEqual([['Reader Mode', reader.id]]);
  expect(asked.map((one) => /id%3D([a-p]{32})/.exec(one)?.[1])).toEqual([gone.id, reader.id]);
  await list.getByRole('button', { name: 'Close' }).click();
  await expect(list).toHaveCount(0);
  await chrome.keyboard.press('Escape');

  // Chrome's, from Settings › Extensions: what Mozel has now, what is off there, what comes from elsewhere; what Chrome
  // put there by itself and its own parts are not listed.
  await menuCommand(mozel, 'Manage Extensions…');
  await chrome.locator('.imp-browsers').getByRole('button', { name: 'Google Chrome (3)' }).click();
  const chromeList = chrome.locator('.bx[data-browser="Google Chrome"]');
  await expect(chromeList.locator('.bx-row')).toHaveCount(4);
  const said = (id: string) => chromeList.locator(`.bx-row[data-id="${id}"] .bx-said`);
  await expect(said(reader.id)).toHaveText('In Mozel');
  await expect(said(EXT_IDS.sleeping)).toHaveText('Off in Google Chrome');
  await expect(said(EXT_IDS.edge)).toHaveText('From Microsoft Edge Add-ons, not the Chrome Web Store');
  await expect(chromeList.getByRole('button', { name: 'Add All (1)' })).toBeEnabled();
  await inSight('.settings .imp-browsers');
  await picture('chrome-extensions');
  await chrome.keyboard.press('Escape');
});
