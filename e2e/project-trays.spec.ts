// The projects' trays on the left: under a rule with the tray's sign above the
// bookmarks, one tray a project, holding what its agents made. Open in Mozel from a project's conversation puts the page
// into that project's tray, another project's page into its own; an empty tray waits behind the rule's sign and takes a
// dropped tab; quitting and opening keeps the trays and their tabs; the sweep of untouched tabs (archive after hours)
// leaves the tabs of trays, bookmarks and favorites and takes a loose page. Against the stand-in for T3's server
// (e2e/fixtures/t3-fake.mjs). Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, pairT3, settled, startServer, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: { url: string; close: () => Promise<void> };
let base = '';
let userData = '';
let long = '';
let quiet = '';
let threadB = '';
const LONG = 'A project whose name runs far past the narrowest left sidebar';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** The tabs the tests made, by what they are. */
const made: Record<string, string> = {};

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null; tray?: string; collapsed: boolean }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; url?: string; threadId?: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const front = async () => {
  const now = await snap();
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
/** The tray (its project's root) that holds a tab, or null when it stands in none. */
const trayOf = async (itemId: string): Promise<string | null> => {
  const now = await snap();
  for (const space of now.spaces) {
    const group = space.groups.find((one) => one.id === space.groupOf[itemId]);
    if (group) return group.tray ?? null;
  }
  return null;
};
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const right = () => mozel.chrome.locator('.sidebar-right');
const tray = (root: string) => left().locator(`.ptray[data-tray="${root}"]`);
/** The trays the left list shows, top to bottom, by their names. */
const trayNames = () => mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar:not(.sidebar-right) .list .ptray')].filter((el) => el.getClientRects().length > 0).map((el) => el.querySelector('.tab-group-head .name')?.textContent ?? ''));
const conv = () => mozel.chrome.locator('.pane.active .cv');
const pointerAway = () => mozel.chrome.mouse.move(700, 400);
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)');
  const box = await left().boundingBox();
  if (box) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: box.x + box.width, height: box.height } });
};

// Every step is given room: the suite must hold on a heavily loaded machine.
test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-trays-')));
  long = path.join(base, 'long');
  quiet = path.join(base, 'quiet');
  userData = path.join(base, 'profile');
  for (const dir of [long, quiet, userData]) mkdirSync(dir);
  server = await startServer({
    '/loose': '<!doctype html><title>Loose page</title><p>loose',
    '/kept': '<!doctype html><title>Kept page</title><p>kept',
    '/fav': '<!doctype html><title>Fav page</title><p>fav',
    '/dropped': '<!doctype html><title>Dropped page</title><p>dropped',
    '/front': '<!doctype html><title>Front page</title><p>front',
  });
  // T3's server with its recorded project (proj, two threads) and one more, with a long name and one thread of its own.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  const other = fake.addProjectElsewhere({ title: LONG, root: long });
  threadB = fake.threadElsewhere({ title: 'Long project chat', from: fake.threadIds.a, projectId: other });
  mozel = await launch();
  await pairT3(mozel, fake, [fake.projectRoot, long], { keepOwn: true });
  await expect.poll(async () => (await itemOf(`t3-${fake.threadIds.a}`)) !== null).toBe(true);
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('Open in Mozel from a project’s conversation puts the page into that project’s tray on the left, under the trays’ rule above the bookmarks', async () => {
  const a = `t3-${fake.threadIds.a}`;
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a))!}"]`).click();
  await expect(conv()).toBeVisible();
  fake.pageElsewhere(fake.threadIds.a, { title: 'Eight marks', html: '<!doctype html><title>Eight marks</title><h1>Marks</h1>' });
  const link = conv().locator('.cv-turn').last().locator('.cv-said a.cv-frame-open');
  await expect(link).toBeVisible({ timeout: 20_000 });
  await link.click();
  await expect.poll(async () => (await front())?.title, { timeout: 45_000 }).toBe('Eight marks');
  made['frame'] = (await front())!.id;
  // In the project's tray: a folder with no root of its own, which names the project.
  expect(await trayOf(made['frame'])).toBe(fake.projectRoot);
  const now = await snap();
  const holder = now.spaces.flatMap((space) => space.groups.filter((group) => group.id === space.groupOf[made['frame']!]))[0];
  expect(holder?.root).toBeNull();
  // Drawn on the left, under T3 Code's line (its mark in the middle: the trays' own rule gives way to the hosts'
  // lines while a linked host has a project here); nothing of it on the right.
  await expect(tray(fake.projectRoot).locator(`.item[data-id="${made['frame']}"]`)).toBeVisible();
  await expect(tray(fake.projectRoot).locator('.tab-group-head .name')).toHaveText('proj');
  await expect(right().locator(`.item[data-id="${made['frame']}"]`)).toHaveCount(0);
  const rule = left().locator('.side-rule.left-host[data-host="t3"]');
  await expect(rule).toBeVisible();
  await expect(rule.locator('.rule-sign img.host-mark')).toBeVisible();
  await expect(rule).toHaveAttribute('title', 'T3 Code');
  await expect(left().locator('.side-rule.tray-rule')).toBeHidden();
  // Top to bottom: the line, its tray, then the bookmarks' rule.
  const order = await mozel.chrome.evaluate((root) => {
    const list = document.querySelector('.sidebar:not(.sidebar-right) .list')!;
    const at = (el: Element | null) => (el ? [...list.querySelectorAll('*')].indexOf(el) : -1);
    return [at(list.querySelector('.side-rule.left-host[data-host="t3"]')), at(list.querySelector(`.ptray[data-tray="${CSS.escape(root)}"]`)), at(list.querySelector('.bookmarks-section'))];
  }, fake.projectRoot);
  expect(order[0]).toBeGreaterThanOrEqual(0);
  expect(order[1]).toBeGreaterThan(order[0]!);
  expect(order[2]).toBeGreaterThan(order[1]!);
  // Pressed again: the same tab comes to the front, no second one.
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a))!}"]`).click();
  await conv().locator('.cv-turn').last().locator('.cv-said a.cv-frame-open').click();
  await expect.poll(async () => (await front())?.id, { timeout: 10_000 }).toBe(made['frame']);
  expect(Object.values((await snap()).items).filter((item) => item.title === 'Eight marks')).toHaveLength(1);
});

test('another project’s page goes into its own tray, the trays in the projects’ order; a press on a tray’s head folds it', async () => {
  const attachment = fake.pageElsewhere(threadB, { title: 'Long marks', html: '<!doctype html><title>Long marks</title><h1>Long</h1>' });
  await bridge('agent:open-frame', { threadId: `t3-${threadB}`, id: attachment });
  await expect.poll(async () => (await front())?.title, { timeout: 45_000 }).toBe('Long marks');
  made['frameB'] = (await front())!.id;
  expect(await trayOf(made['frameB'])).toBe(long);
  await expect(tray(long).locator(`.item[data-id="${made['frameB']}"]`)).toBeVisible();
  await expect.poll(trayNames).toEqual(['proj', LONG]);
  // A head folds and unfolds at a press, as a folder's.
  const head = tray(fake.projectRoot).locator('.tab-group-head');
  await head.locator('.name').click();
  await expect(tray(fake.projectRoot).locator(`.item[data-id="${made['frame']}"]`)).toHaveCount(0);
  await head.locator('.name').click();
  await expect(tray(fake.projectRoot).locator(`.item[data-id="${made['frame']}"]`)).toBeVisible();
  // The tray's head is not renamed by a double-click (it is its project's name), and is left as it was.
  await head.locator('.name').dblclick();
  await expect(head.locator('input.rename')).toHaveCount(0);
  await expect.poll(async () => (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.tray === fake.projectRoot)?.collapsed).toBe(false);
  await expect(tray(fake.projectRoot).locator(`.item[data-id="${made['frame']}"]`)).toBeVisible();
});

test('an empty tray waits behind the rule’s sign; shown, it takes a dropped tab', async () => {
  fake.addProjectElsewhere({ title: 'quiet', root: quiet });
  await expect.poll(async () => (await snap()).spaces.flatMap((space) => space.groups).some((group) => group.root === quiet), { timeout: 15_000 }).toBe(true);
  made['dropped'] = ((await bridge('item:open-url', { input: `${server.url}/dropped`, background: false })) as { itemId: string }).itemId;
  await expect(left().locator(`.item[data-id="${made['dropped']}"]`)).toBeVisible();
  const more = left().locator('.side-rule .ptray-more');
  // A sign, no number (no counts in the sidebar); its words say how many.
  await expect(more).toHaveAttribute('aria-label', 'Show the 1 empty tray, to drop a page into one');
  await expect(more).toHaveText('');
  await expect(left().locator(`.ptray[data-tray="${quiet}"]`)).toHaveCount(0);
  await more.click();
  const empty = left().locator(`.ptray.ptray-virtual[data-tray="${quiet}"]`);
  await expect(empty).toBeVisible();
  await expect(empty.locator('.name')).toHaveText('quiet');
  await shoot('trays-empty-shown');
  // Carried onto the empty tray's head and let go there: the tray is made and holds it. (Measured once the page has
  // loaded and the list stands still: its rows are drawn again when the page's load ends.)
  await expect(left().locator(`.item[data-id="${made['dropped']}"]`)).not.toHaveClass(/\bloading\b/);
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)');
  const from = (await left().locator(`.item[data-id="${made['dropped']}"]`).boundingBox())!;
  const to = (await empty.locator('.tab-group-head').boundingBox())!;
  const { chrome } = mozel;
  await chrome.mouse.move(from.x + 40, from.y + from.height / 2);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 46, from.y + from.height / 2 + 6, { steps: 3 });
  await chrome.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(to.x + 60 + nudge, to.y + to.height / 2);
      return chrome.locator(`.ptray-virtual[data-tray="${quiet}"] .tab-group-head.drop`).count();
    })
    .toBe(1);
  await chrome.mouse.up();
  await pointerAway();
  await expect.poll(() => trayOf(made['dropped']!), { timeout: 10_000 }).toBe(quiet);
  await expect(tray(quiet).locator(`.item[data-id="${made['dropped']}"]`)).toBeVisible();
  await expect(left().locator('.ptray-virtual')).toHaveCount(0);
  await expect(more).toHaveCount(0);
});

test('the left sidebar with trays, light and dark, wide and narrow, a long project name: every word at 4.5 : 1 or more', async () => {
  const { chrome } = mozel;
  await pointerAway();
  const lowest: Record<string, WordsOnGlass> = {};
  for (const width of [320, 220]) {
    await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-w', `${w}px`), width);
    await expect.poll(async () => Math.round((await left().boundingBox())!.width), { timeout: 10_000 }).toBeLessThanOrEqual(width + 2);
    for (const scheme of ['light', 'dark'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
      await chrome.waitForTimeout(300);
      // The long name is cut with an ellipsis inside its row, never wrapped.
      const name = tray(long).locator('.tab-group-head .name');
      const fits = await name.evaluate((el) => ({ height: el.getBoundingClientRect().height, wraps: getComputedStyle(el).whiteSpace }));
      expect(fits.wraps).toBe('nowrap');
      expect(fits.height).toBeLessThan(24);
      await shoot(`trays-${scheme}-${width}`);
      lowest[`${scheme} ${width}`] = await wordsOnGlass(chrome, '.sidebar:not(.sidebar-right) .list', BEHIND_GROUNDS[scheme]);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(3);
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
});

test('quit and open keeps the trays and their tabs; the sweep after hours takes a loose page and leaves tray, bookmark and favorite tabs', async () => {
  test.setTimeout(300_000);
  const open = async (where: string, background: boolean) => ((await bridge('item:open-url', { input: `${server.url}${where}`, background })) as { itemId: string }).itemId;
  made['kept'] = await open('/kept', false);
  await expect.poll(async () => (await snap()).items[made['kept']!]?.title, { timeout: 15_000 }).toBe('Kept page');
  await bridge('bookmark:add', { url: `${server.url}/kept`, title: 'Kept page', itemId: made['kept'] });
  made['fav'] = await open('/fav', false);
  await expect.poll(async () => (await snap()).items[made['fav']!]?.title, { timeout: 15_000 }).toBe('Fav page');
  await bridge('favorite:add', { url: `${server.url}/fav`, title: 'Fav page', itemId: made['fav'] });
  made['loose'] = await open('/loose', true);
  made['front'] = await open('/front', false);
  await bridge('settings:set', { archiveAfterHours: 1 });
  await mozel.close();
  // Every tab untouched for three hours, as if the Mac had slept (the file's shape: `lastActive` by tab id).
  const file = path.join(userData, 'state.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { items: Record<string, unknown>; lastActive?: Record<string, number> };
  for (const id of Object.values(made)) expect(id in saved.items, `${id} was saved`).toBe(true);
  saved.lastActive = Object.fromEntries(Object.keys(saved.items).map((id) => [id, Date.now() - 3 * 3_600_000]));
  writeFileSync(file, JSON.stringify(saved));
  mozel = await launch();
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 20_000 }).toBe('connected');
  // The trays and what they hold are back, drawn under their rule.
  expect(await trayOf(made['frame']!)).toBe(fake.projectRoot);
  expect(await trayOf(made['frameB']!)).toBe(long);
  expect(await trayOf(made['dropped']!)).toBe(quiet);
  await expect.poll(trayNames, { timeout: 15_000 }).toEqual(['proj', LONG, 'quiet']);
  // The sweep runs 20 s after a start: the loose page goes, the rest stays.
  await expect.poll(async () => made['loose']! in (await snap()).items, { timeout: 90_000, intervals: [2_000] }).toBe(false);
  const items = (await snap()).items;
  for (const kept of ['frame', 'frameB', 'dropped', 'kept', 'fav', 'front']) expect(made[kept]! in items, `${kept} stays`).toBe(true);
  // The page an agent showed, opened again after the restart, is found (its key is kept).
  await mozel.chrome.locator(`.item[data-id="${made['frame']}"]`).click();
  const shown = () =>
    mozel.app.evaluate(async ({ webContents }) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith('mozel-page:') && !one.getURL().includes('mozel://app'));
      return page ? ((await page.executeJavaScript('document.body ? document.body.innerText : ""')) as string) : '';
    });
  await expect.poll(shown, { timeout: 15_000 }).toContain('Marks');
  await bridge('settings:set', { archiveAfterHours: 0 });
});
