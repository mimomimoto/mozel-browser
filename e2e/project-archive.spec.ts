// A project archived, not dissolved: a project's head in the right sidebar has one way out of the list, Archive (as
// in T3 Code and Zed): a project of T3 Code's is archived in T3 (`project.update` with `archived`), any other in
// Mozel's own mark; nothing is closed. The toast's Undo brings it back; at the bottom of the
// projects the Archived rule unfolds to the projects out of the list and the archived conversations, each with Unarchive;
// after a restart too. Against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs) and a seeded project of the cube's.
// Pictures go into MOZEL_SHOTS when it is set.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, question, pairT3, rightSidebarOnGlass, settled, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let base = '';
let userData = '';
let notes = '';
let long = '';
const LONG = 'A project with a name far too long for the right sidebar';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
  archivedProjects?: Array<{ root: string; name: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const right = () => mozel.chrome.locator('.sidebar-right');
/**
 * The project folders by name, top to bottom, the right sidebar's and then the left's (only what is laid out): a project no
 * linked host knows is the left's, with the same Archive on its head.
 */
const folders = () => mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar .list .tab-group:not(.ptray)')].filter((el) => el.getClientRects().length > 0).map((el) => el.querySelector('.tab-group-head .name')?.textContent ?? ''));
const head = (name: string) => mozel.chrome.locator('.sidebar .tab-group:not(.ptray) > .tab-group-head').filter({ has: mozel.chrome.locator('.name', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
const archRule = () => right().locator('.side-rule.parch-rule');
const archSign = () => archRule().locator('.rule-sign');
/** What the Archived shows, top to bottom: a project's line (and whether it offers Unarchive), a conversation a step in. */
const archived = () =>
  mozel.chrome.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.sidebar-right .parch-row')].map((row) => `${row.classList.contains('parch-thread') ? '  ' : ''}${row.querySelector('.label')?.textContent ?? ''}${row.querySelector('.parch-unarchive') ? ' ↺' : ''}`),
  );
const t3Updates = () => fake.commands.filter((one) => one['type'] === 'project.update');
const pointerAway = () => mozel.chrome.mouse.move(700, 400);
const shoot = async (name: string): Promise<void> => {
  const dir = SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await settled(mozel.chrome, '.sidebar-right');
  const box = await right().boundingBox();
  if (box) await mozel.chrome.screenshot({ path: path.join(dir, `${name}.png`), clip: { x: box.x, y: 0, width: box.width, height: box.height } });
};
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-archive-')));
  notes = path.join(base, 'notes');
  long = path.join(base, 'long');
  mkdirSync(notes);
  mkdirSync(long);
  // A project of the cube's (no host knows it): its folder with one page, seeded into the profile.
  userData = path.join(base, 'profile');
  mkdirSync(userData);
  const page = { kind: 'web', id: 'n0', url: 'about:blank', title: 'Notes page', favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null };
  writeFileSync(
    path.join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      spaces: [{ id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds: ['n0'], activeItemId: 'n0', projectRoot: null, splits: [], groups: [{ id: 'g-notes', name: 'notes', collapsed: false, favoriteId: null, root: notes }], groupOf: { n0: 'g-notes' }, lens: null, order: 'arranged' }],
      activeSpaceId: 'space-a',
      items: { n0: page },
      favorites: [],
      archived: [],
      lastActive: {},
      bookmarks: [],
      collapsedFolders: [],
    }),
  );
  // T3's server with its recorded project (proj, two threads) and one more with a long name and no thread.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  fake.addProjectElsewhere({ title: LONG, root: long });
  mozel = await launch();
  await pairT3(mozel, fake, [fake.projectRoot, long], { keepOwn: true });
  await expect.poll(async () => (await itemOf(`t3-${fake.threadIds.a}`)) !== null && (await itemOf(`t3-${fake.threadIds.b}`)) !== null).toBe(true);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a project’s head offers Archive, and no square or ×; the settled sign is not the archive’s box; nothing archived, no Archived rule', async () => {
  await expect.poll(folders).toEqual(expect.arrayContaining(['proj', LONG, 'notes']));
  // notes is no linked host's: on the left with its page, not on the right.
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right) .tab-group[data-group="g-notes"]')).toBeVisible();
  await expect(right().locator('.tab-group[data-group="g-notes"]')).toHaveCount(0);
  // notes, on the left, is an ordinary folder: Dissolve and Close, no Archive.
  await head('notes').hover();
  const notesTitles = await head('notes').locator('.actions button').evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).title));
  expect(notesTitles.some((title) => /^Archive /.test(title))).toBe(false);
  expect(notesTitles.filter((title) => /^Dissolve|^Close the folder/.test(title))).toHaveLength(2);
  await expect(head('notes').locator('.proj-archive')).toHaveCount(0);
  for (const name of ['proj', LONG]) {
    const one = head(name);
    await one.hover();
    const titles = await one.locator('.actions button').evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).title));
    expect(titles.some((title) => /^Archive /.test(title))).toBe(true);
    expect(titles.filter((title) => /^Dissolve|^Close the folder|^Remove the folder/.test(title))).toEqual([]);
    await expect(one.locator('.actions .proj-archive')).toBeVisible();
  }
  await expect(head('proj').locator('.proj-archive')).toHaveAttribute('title', 'Archive proj: it leaves the list, and nothing is closed or deleted (its conversations and files are kept). Archived, at the bottom, brings it back');
  await head(LONG).hover();
  // No shade behind the signs: the head makes room, and the long name ends before them.
  await expect(head(LONG).locator('.actions')).toHaveCSS('opacity', '1');
  expect(await head(LONG).evaluate((el) => {
    const actions = el.querySelector<HTMLElement>('.actions')!;
    const name = el.querySelector<HTMLElement>('.name')!;
    return { shade: getComputedStyle(actions).backgroundImage, clear: name.getBoundingClientRect().right <= actions.getBoundingClientRect().left + parseFloat(getComputedStyle(actions).paddingLeft) };
  })).toEqual({ shade: 'none', clear: true });
  await shoot('head-hover-long');
  await head('proj').hover();
  await shoot('head-hover');
  await pointerAway();
  // A conversation's nest holds no Changes and Agent setup rows: one with nothing of its own has no caret at all.
  await expect(right().locator('.item[data-id]').filter({ hasText: 'spike one' })).toHaveCount(1);
  await expect(right().locator('.nest-caret')).toHaveCount(0);
  await expect(right().locator('.nest-row', { hasText: /^(Changes|Agent setup)$/ })).toHaveCount(0);
  await expect(archRule()).toBeHidden();
});

test('a conversation archived in T3 brings the Archived rule, folded; unfolded, it stands under its project, which is still in the list', async () => {
  const b = `t3-${fake.threadIds.b}`;
  fake.archiveElsewhere(fake.threadIds.b);
  await expect.poll(() => itemOf(b)).toBe(null);
  await expect(archRule()).toBeVisible();
  await expect(archSign()).toHaveAttribute('aria-expanded', 'false');
  // At the bottom of the projects: below the last folder.
  const ruleTop = (await archRule().boundingBox())!.y;
  const lastFolder = (await right().locator('.list .tab-group').last().boundingBox())!;
  expect(ruleTop).toBeGreaterThanOrEqual(lastFolder.y + lastFolder.height);
  expect(await archived()).toEqual([]);
  await shoot('archived-folded');
  await archSign().click();
  await expect(archSign()).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(archived).toEqual(['proj', '  spike approval claudeAgent ↺']);
  await pointerAway();
  await shoot('archived-open-thread');
  // Unarchive brings its row back, and the Archived holds nothing more (its rule goes).
  await right().locator('.parch-thread').hover();
  await right().locator('.parch-thread .parch-unarchive').click();
  await expect.poll(() => itemOf(b)).not.toBe(null);
  await expect(archRule()).toBeHidden();
});

test('Archive on a T3 project’s head is T3’s own archive: it leaves the list, nothing is closed, and the toast’s Undo brings it back', async () => {
  const a = `t3-${fake.threadIds.a}`;
  const tabsBefore = Object.keys((await snap()).items).length;
  await head('proj').hover();
  await head('proj').locator('.proj-archive').click();
  await expect.poll(() => t3Updates().length).toBe(1);
  expect(t3Updates()[0]).toMatchObject({ type: 'project.update', archived: true });
  expect(Object.keys(t3Updates()[0]!).sort()).toEqual(['archived', 'commandId', 'projectId', 'type']);
  await expect.poll(folders).not.toContain('proj');
  // Nothing was closed: its conversations' tabs are kept (out of sight with their folder), and T3 still has them active.
  expect(Object.keys((await snap()).items).length).toBe(tabsBefore);
  expect(await itemOf(a)).not.toBe(null);
  expect((await snap()).archivedProjects ?? []).toEqual([]);
  const toast = mozel.chrome.locator('.toast');
  await expect(toast.locator('.toast-words')).toHaveText('“proj” is archived: nothing was closed or deleted. Archived, at the bottom of the projects, brings it back');
  await expect(archRule()).toBeVisible();
  await toast.locator('.toast-undo').click();
  await expect.poll(() => t3Updates().length).toBe(2);
  expect(t3Updates()[1]).toMatchObject({ type: 'project.update', archived: false });
  await expect.poll(folders).toContain('proj');
  await expect(archRule()).toBeHidden();
});

test('the Archived lists every host’s project out of the list with its Unarchive; a folder no host knows is never in it', async () => {
  expect(t3Updates().length).toBe(2);
  await head('proj').hover();
  await head('proj').locator('.proj-archive').click();
  await head(LONG).hover();
  await head(LONG).locator('.proj-archive').click();
  await expect.poll(folders).toEqual(['notes']);
  if ((await archSign().getAttribute('aria-expanded')) !== 'true') await archSign().click();
  // The newest first: each with Unarchive.
  await expect.poll(archived).toEqual([`${LONG} ↺`, 'proj ↺']);
  await pointerAway();
  await shoot('archived-open');
  await right().locator('.parch-project').first().hover();
  await shoot('archived-open-hover-long');
  await pointerAway();
});

test('after a restart the archived stay archived; Unarchive from the Archived puts each folder back with its tabs', async () => {
  await mozel.close();
  mozel = await launch();
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await expect(archRule()).toBeVisible();
  // Folded again in a new window (the fold is the window's).
  await expect(archSign()).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(folders).toEqual(['notes']);
  await archSign().click();
  await expect.poll(archived).toEqual([`${LONG} ↺`, 'proj ↺']);
  const press = async (name: string) => {
    const row = right().locator('.parch-project').filter({ has: mozel.chrome.locator('.label', { hasText: new RegExp(`^${name}$`) }) });
    await row.hover();
    await row.locator('.parch-unarchive').click();
  };
  await press('proj');
  await expect.poll(() => t3Updates().filter((one) => one['archived'] === false).length).toBe(2);
  await expect.poll(folders).toEqual(expect.arrayContaining(['proj', 'notes']));
  expect(await itemOf(`t3-${fake.threadIds.a}`)).not.toBe(null);
  expect((await snap()).archivedProjects ?? []).toEqual([]);
  expect((await snap()).spaces[0]!.groupOf['n0']).toBe('g-notes');
  // By the keyboard: the list's cursor reaches the Archived row, and Return is its Unarchive.
  await right().locator('.list').focus();
  await expect.poll(async () => {
    await mozel.chrome.keyboard.press('ArrowDown');
    return mozel.chrome.evaluate(() => document.querySelector('.sidebar-right .parch-row.kbd')?.textContent ?? '');
  }).toContain(LONG);
  await mozel.chrome.keyboard.press('Enter');
  await expect.poll(folders).toEqual(expect.arrayContaining(['proj', 'notes', LONG]));
  await expect(archRule()).toBeHidden();
});

test('a folder taken out before (dissolved while the head still had the square) stands in the Archived and comes back with its Unarchive', async () => {
  const group = (await snap()).spaces[0]!.groups.find((one) => one.name === LONG)!;
  await bridge('group:ungroup', { groupId: group.id });
  await expect.poll(folders).not.toContain(LONG);
  await expect(archRule()).toBeVisible();
  if ((await archSign().getAttribute('aria-expanded')) !== 'true') await archSign().click();
  await expect.poll(archived).toEqual([`${LONG} ↺`]);
  const row = right().locator('.parch-project');
  await expect(row).toHaveAttribute('title', `${LONG}: its folder was taken out of the list before. Unarchive gives it back`);
  await row.hover();
  await row.locator('.parch-unarchive').click();
  await expect.poll(folders).toContain(LONG);
  await expect(archRule()).toBeHidden();
});

test('the Archived’s words hold the floor on the right sidebar’s glass, in both appearances, every colour and share, narrow and wide', async () => {
  test.setTimeout(240_000);
  // A project of T3's, and an archived conversation under a project still in the list.
  await head(LONG).hover();
  await head(LONG).locator('.proj-archive').click();
  fake.archiveElsewhere(fake.threadIds.b);
  if ((await archSign().getAttribute('aria-expanded')) !== 'true') await archSign().click();
  await expect.poll(archived).toEqual([`${LONG} ↺`, 'proj', '  spike approval claudeAgent ↺']);
  await pointerAway();
  const read = await rightSidebarOnGlass(mozel.chrome, '.sidebar-right .parch-row', '.sidebar-right .parch-row .label');
  const lows = Object.values(read);
  expect(lows.every((one) => one.lines >= 3)).toBe(true); // (three rows: a folder no host knows is never archived)
  const weakest = lows.reduce((a, b) => (b.low < a.low ? b : a));
  console.log(`archived: lowest ${weakest.low} (${weakest.which})`);
  expect(weakest.low).toBeGreaterThanOrEqual(4.5);
});

test('Delete on an archived project asks first; a T3 project leaves Mozel’s Archived only; no folder on disk is touched', async () => {
  // Archived again: the long T3 project.
  for (const name of [LONG]) {
    if (!(await folders()).includes(name)) continue;
    await head(name).hover();
    await head(name).locator('.proj-archive').click();
    await expect.poll(folders).not.toContain(name);
  }
  if ((await archSign().getAttribute('aria-expanded')) !== 'true') await archSign().click();
  const row = (name: string) => right().locator('.parch-project').filter({ has: mozel.chrome.locator('.label', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
  await expect(row(LONG).locator('.parch-delete')).toHaveAttribute('title', /^Delete .*asks first; its folder on disk is not touched/);
  // Asked first: Cancel keeps it.
  await row(LONG).hover();
  await row(LONG).locator('.parch-delete').click();
  await answer(mozel, 'Cancel');
  expect(fake.commands.filter((one) => one['type'] === 'project.delete')).toEqual([]);
  await expect(row(LONG)).toHaveCount(1);
  // A T3 project leaves Mozel's Archived only: T3 keeps it and its conversations; nothing is deleted there.
  await row(LONG).hover();
  await row(LONG).locator('.parch-delete').click();
  await expect(question(mozel).locator('.title')).toHaveText(`Remove “${LONG}” from Mozel?`);
  await answer(mozel, 'Remove');
  await expect(row(LONG)).toHaveCount(0);
  expect(fake.commands.filter((one) => one['type'] === 'project.delete')).toEqual([]);
  expect(existsSync(long)).toBe(true);
  // The folder no host knows was never archived: still on the left with its page, its folder on disk untouched.
  await expect(row('notes')).toHaveCount(0);
  expect(await folders()).toContain('notes');
  expect(existsSync(notes)).toBe(true);
  expect(mozel.errors()).toEqual([]);
});
