// The search row under the favorites: a search field always there, the magnifier at its end; the modes Browsing and
// Projects left (the sections fold instead). The focus on one project entered from its folder's menu and ended by its
// lock at the start of the row (or Escape in the list, or Show Everything); a broom that closes the ordinary pages the
// list shows, with an Undo that puts them back where they stood; and the list's order (as arranged, newest first, oldest
// first, by kind), a view over the arranged order, which a drag on the list's top level returns to. No counts anywhere.
// Remembered across a restart. The project's conversation is a thread of T3 Code's
// (docs/decisions/0015-engine-to-t3.md) on the stand-in for its server, whose recorded approval makes it wait for the
// user.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { t3Monogram } from '../src/shared/t3-shell.ts';
import { answer, launchMozel, menuCommand, pairT3, question, settled, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;
let base: string;
let repo: string;
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV } });
const launch = () => launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...GIT_ENV, ...t3Env(path.join(base, 't3home')) } });

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; lens: unknown; order: string; itemIds: string[]; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; url?: string; cwd?: string; title: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const space = async () => (await snap()).spaces[0]!;
/** The tab at this address (the first one). */
const tab = async (end: string) => Object.values((await snap()).items).find((item) => item.url?.endsWith(end))!;
/** The space's tabs in their arranged order, by address (or kind): what a sort must never change. */
const arranged = async () => {
  const s = await snap();
  return s.spaces[0]!.itemIds.map((id) => s.items[id]?.url?.replace(/^.*\//, '/') ?? s.items[id]?.kind ?? id);
};

/** Native menus cannot be pressed from here: main keeps the menu it built instead of showing it (strip.spec.ts). */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const menus = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    const g = globalThis as unknown as { __popup?: unknown; __menu?: Electron.Menu };
    g.__popup ??= menus.popup;
    menus.popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const menuLabels = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => item.label));
const press = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);

const row = () => mozel.chrome.locator('.space-open .search-row');
/** The broom and the order stand at the right end of the ordinary section's rule. */
const restRule = () => mozel.chrome.locator('.space-open .side-rule.rest-rule');
const broom = () => restRule().locator('.lens-sweep');
const sorter = () => restRule().locator('.lens-sort');
/** The tabs the left list shows outside the pinned part: rows, and the panes of a split's row (the project's conversation, page and terminal stand in the right sidebar: nine of the twelve). */
const rows = () => mozel.chrome.locator('.space-open .list:not(.pinned) :is(.item, .pane-cell):not(.list.pinned *)');
const folders = () => mozel.chrome.locator('.space-open .list .tab-group');
/** The row of the tab with this title. */
const rowOf = (title: string) => rows().filter({ has: mozel.chrome.locator('.label', { hasText: new RegExp(`^${title}$`) }) });
/** The titles of the list's rows as drawn, top to bottom. */
const titles = () => mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.space-open .list:not(.pinned) .item:not(.list.pinned *) .label')].map((el) => el.textContent?.trim() ?? ''));
/** Everything shows: no focus, its lock gone from the row. */
const everything = async () => {
  await expect(row().locator('.lens-focus')).toHaveCount(0);
};
/** The words the row shows (none: no counts, no mode names); a project's mark on the lock is its picture, not a word (T3's letters, a glyph of the user's). */
const rowWords = () =>
  row().evaluate((el) =>
    [...el.children]
      .flatMap((child) => [child, ...child.querySelectorAll('*')].filter((part) => part.children.length === 0 && !part.closest('[data-project-mark]')).flatMap((part) => (part.textContent ?? '').split(/\s+/)))
      .filter((word) => word !== ''),
  );
let atlas: { id: string; name: string };

test.beforeAll(async () => {
  site = await startServer({
    '/inbox': '<title>Inbox</title><p>mail</p>',
    '/news': '<title>News</title><p>news</p>',
    '/dev': '<title>Atlas dev</title><p>dev</p>',
    '/later': '<title>Later</title><p>later</p>',
    '/docs': '<title>Docs</title><p>docs</p>',
    '/read1': '<title>Read one</title><p>1</p>',
    '/read2': '<title>Read two</title><p>2</p>',
    '/left': '<title>Left</title><p>l</p>',
    '/right': '<title>Right</title><p>r</p>',
  });
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-lenses-')));
  repo = path.join(base, 'atlas');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  // T3's server, with no threads and one project: atlas.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'atlas', root: repo });
  mozel = await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await pairT3(mozel, fake, [repo]);
  const page = async (end: string) => ((await bridge('item:create', { kind: 'web', url: `${site.url}${end}`, background: true })) as { itemId: string }).itemId;
  const made = async (kind: string) => ((await bridge('item:create', { kind })) as { itemId: string }).itemId;
  // Browsing: pages, a pinned page, a folder of the user's own, a split, a terminal and a board.
  for (const end of ['/inbox', '/news', '/later', '/docs']) await page(end);
  await bridge('item:pin', { itemId: (await tab('/news')).id, pinned: true });
  const read1 = await page('/read1');
  const { groupId: reading } = (await bridge('group:create', { itemId: read1, name: 'Reading' })) as { groupId: string };
  await bridge('group:add', { itemId: await page('/read2'), groupId: reading });
  await bridge('layout:set', { kind: 'columns', itemIds: [await page('/left'), await page('/right')] });
  await made('terminal');
  await bridge('board:new');
  // A project: a conversation that waits for the user, its dev page, its terminal.
  const { taskId } = (await bridge('task:create', { prompt: 'say The parser keeps the query.', presetId: 'claude', cwd: repo, isolation: 'local', start: { access: 'supervised', behind: true } })) as { taskId: string };
  // The conversation waits for the user: an approval asked in T3 (the stand-in's recorded one) stands on its row. Asked
  // once the stand-in has played the launch's run to its end (its shell line says idle before its last thread events).
  const t3id = taskId.replace(/^t3-/, '');
  await expect.poll(() => fake.log(t3id).some((one) => one.event.type === 'run.updated' && one.event.payload['status'] === 'completed'), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === taskId)?.status, { timeout: 30_000 }).toBe('idle');
  void fake.approvalWaits(t3id, 'Write the file, please');
  await expect(mozel.chrome.locator('.item .pball[data-bead="waits"]')).toHaveCount(1, { timeout: 30_000 });
  atlas = (await space()).groups.find((group) => group.name === 'atlas')!;
  await bridge('group:add', { itemId: await page('/dev'), groupId: atlas.id });
  const term = ((await bridge('item:create', { kind: 'terminal', groupId: atlas.id })) as { itemId: string }).itemId;
  await bridge('group:add', { itemId: term, groupId: atlas.id });
  // Each page in front once, in this order: Docs is the newest of them, Inbox the oldest.
  for (const end of ['/inbox', '/later', '/docs']) {
    await bridge('item:activate', { itemId: (await tab(end)).id });
    await mozel.chrome.waitForTimeout(40);
  }
  // The pointer rests on the stage, away from the list.
  await mozel.chrome.mouse.move(900, 400);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await site?.close();
});

test('the search row: its field always there, the magnifier at its end, no modes and no numbers; the broom and the order on the ordinary section’s rule, each named in full', async () => {
  await everything();
  expect(await rowWords()).toEqual([]);
  const field = row().locator('.filter-input');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('placeholder', 'Search tabs');
  await expect(field).toHaveAttribute('aria-label', 'Search tabs');
  await expect(row()).toHaveAttribute('role', 'search');
  // The magnifier at the row's right end, and nothing between it and the field, also while a conversation waits here.
  expect(await row().evaluate((el) => [...el.children].filter((child) => (child as HTMLElement).getClientRects().length > 0).map((child) => child.className))).toEqual(['filter-input', 'iconbtn search-btn']);
  await expect(row().locator('.search-btn svg')).toHaveAttribute('data-icon', 'search');
  await expect(row().locator('.search-btn')).toHaveAttribute('aria-label', 'Search tabs');
  // No mode: no Browsing, no Projects, no sign of everything.
  await expect(mozel.chrome.locator('.sidebar :is(.lens-chip[data-lens="browsing"], .lens-chip[data-lens="projects"], [data-lens="all"], .lens-row, .newfilter)')).toHaveCount(0);
  await expect(rows()).toHaveCount(9);
  // Signs: the broom, the sign of sorting, each named for what it does, no number.
  await expect(broom().locator('svg')).toHaveAttribute('data-icon', 'broom');
  await expect(sorter().locator('svg')).toHaveAttribute('data-icon', 'sort');
  await expect(broom()).toHaveAttribute('aria-label', 'Close the ordinary pages');
  await expect(broom()).toHaveAttribute('title', /^Close the ordinary pages · /);
  await expect(broom().locator('.n')).toHaveCount(0);
  await expect(sorter()).toHaveAttribute('aria-label', 'Sort: As arranged');
  await expect(sorter()).toHaveAttribute('aria-haspopup', 'menu');
  // Show Browsing and Show Projects left the View menu and the palette with the modes.
  const viewMenu = await mozel.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!.submenu!.items.map((item) => item.label));
  expect(viewMenu).not.toContain('Show Browsing');
  expect(viewMenu).not.toContain('Show Projects');
  expect(viewMenu).toContain('Focus on a Project…');
  expect(viewMenu).toContain('Show Everything');
});

test('focus from a project folder’s menu narrows nothing now: the projects stand in the right sidebar, the list shows everything and no lock is drawn', async () => {
  // The projects live in the right sidebar, so a focus on one project has no list to narrow. Its commands are still
  // offered (main keeps the lens) and set a state the left draws nothing of.
  const { chrome } = mozel;
  await keepMenus();
  const before = await rows().count();
  await bridge('group:context-menu', { groupId: atlas.id, x: 40, y: 300 });
  expect(await menuLabels()).toContain('Focus on This Project');
  await press('Focus on This Project');
  await chrome.waitForTimeout(300);
  await everything();
  await expect(rows()).toHaveCount(before);
  // The left list's one folder is the user's own (Reading); the project's folder is the right sidebar's.
  await expect(folders()).toHaveCount(1);
  await expect(folders().locator('.tab-group-head .name')).toHaveText('Reading');
  // The project's folder stands in the right sidebar, and its head wears the project's mark: for a project of T3's without
  // an icon, T3's two letters.
  const head = chrome.locator('.sidebar-right .list .tab-group-head').filter({ has: chrome.locator('.name', { hasText: /^atlas$/ }) });
  await expect(head).toHaveCount(1);
  await expect(head.locator('[data-project-mark="glyph"]')).toHaveText(t3Monogram('atlas'));
  expect(await rowWords()).toEqual([]);
  await menuCommand(mozel, 'Show Everything');
  await everything();
});

test('the broom closes only the ordinary section’s pages (a project’s stay), at once, and Undo puts them back where they stood', async () => {
  const { chrome } = mozel;
  const before = await arranged();
  const readingBefore = (await space()).groupOf[(await tab('/read1')).id];
  // The three loose pages go; the project's page, the pinned page, the folder's and the split's pages, the conversation,
  // the terminals and the board stay. It asks first; Cancel leaves every page where it is.
  await broom().click();
  await expect(question(mozel)).toContainText('Close 3 ordinary pages?');
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  expect(await arranged()).toEqual(before);
  await broom().click();
  await answer(mozel, 'Close 3 Pages');
  await expect(chrome.locator('.toast .toast-words')).toHaveText('Closed 3 pages');
  await expect.poll(async () => Object.values((await snap()).items).filter((item) => item.kind === 'web').map((item) => item.url!.replace(/^.*\//, '/')).sort()).toEqual(['/dev', '/left', '/news', '/read1', '/read2', '/right']);
  expect(Object.values((await snap()).items).filter((item) => item.kind !== 'web').map((item) => item.kind).sort()).toEqual(['agent', 'board', 'terminal', 'terminal']);
  // Nothing left to close here: the broom says so, and stays where the keyboard can reach it.
  await expect(broom()).toHaveAttribute('aria-disabled', 'true');
  await expect(broom()).toHaveAttribute('aria-label', 'No ordinary pages to close here');
  await broom().click({ force: true });
  await expect(chrome.locator('.toast .toast-words')).toHaveText('Closed 3 pages');
  // Undo: all three come back where they stood, as one change.
  await chrome.locator('.toast .toast-undo').click();
  await expect.poll(arranged).toEqual(before);
  expect((await space()).groupOf[(await tab('/read1')).id]).toBe(readingBefore);
  // The project's page stayed in its folder (the broom stands on the ordinary section's rule).
  expect((await space()).groupOf[(await tab('/dev')).id]).toBe(atlas.id);
  await expect(rows()).toHaveCount(9);
});

test('each order: newest first, oldest first, by kind; a view over the arranged order, still under the pointer', async () => {
  const { chrome } = mozel;
  const before = await arranged();
  // Each page in front once more, Inbox first: Docs is the newest, Inbox the oldest.
  for (const end of ['/inbox', '/later', '/docs']) {
    await bridge('item:activate', { itemId: (await tab(end)).id });
    await chrome.waitForTimeout(40);
  }
  await chrome.mouse.move(900, 400);
  const at = async (title: string) => (await titles()).indexOf(title);
  // The menu: four shapes, no words, the one in force checked and the keyboard on it.
  await sorter().click();
  const menu = mozel.chrome.locator('.sidebar .order-pop');
  await expect(menu).toHaveAttribute('role', 'menu');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(4);
  expect(await menu.getByRole('menuitemradio').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['As arranged', 'Newest first', 'Oldest first', 'By kind']);
  await expect(menu.getByRole('menuitemradio', { name: 'As arranged' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: 'As arranged' })).toBeFocused();
  expect(await rowWords()).toEqual([]);
  await menu.getByRole('menuitemradio', { name: 'Newest first' }).click();
  await expect(menu).toHaveCount(0);
  await expect(sorter()).toHaveClass(/\bon\b/);
  await expect(sorter().locator('svg')).toHaveAttribute('data-icon', 'newest');
  await expect(sorter()).toHaveAttribute('aria-label', 'Sort: Newest first. Dragging a row returns to As arranged');
  await chrome.mouse.move(900, 400);
  await expect.poll(async () => [await at('Docs'), await at('Later'), await at('Inbox')].every((index, i, all) => index >= 0 && (i === 0 || all[i - 1]! < index))).toBe(true);
  // The project's shelf stays above the rest.
  expect((await titles()).indexOf('Atlas dev')).toBeLessThan(await at('Docs'));
  expect(await arranged()).toEqual(before);
  // A row pressed under the pointer stays where it is until the pointer leaves the list.
  const inboxAt = await at('Inbox');
  await rowOf('Inbox').click();
  await expect.poll(async () => (await snap()).spaces[0]!.activeItemId).toBe((await tab('/inbox')).id);
  await chrome.waitForTimeout(300);
  expect(await at('Inbox')).toBe(inboxAt);
  await chrome.mouse.move(900, 400);
  await expect.poll(async () => (await at('Inbox')) < (await at('Docs'))).toBe(true);

  // Oldest first: the other way round (Inbox is the newest now).
  await bridge('space:order', { spaceId: (await space()).id, order: 'oldest' });
  await expect(sorter().locator('svg')).toHaveAttribute('data-icon', 'oldest');
  await expect.poll(async () => (await at('Later')) < (await at('Docs')) && (await at('Docs')) < (await at('Inbox'))).toBe(true);

  // By kind: pages, terminals, boards, splits, folders, each led by its sign, no word and no number. The pages come first,
  // right under the ordinary section's rule, whose globe stands for them: no second globe.
  await sorter().click();
  await mozel.chrome.locator('.sidebar .order-pop').getByRole('menuitemradio', { name: 'By kind' }).click();
  const heads = chrome.locator('.space-open .list .kind-head');
  await expect.poll(() => heads.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['kind']))).toEqual(['terminal', 'board', 'split', 'folder']);
  await expect(heads.first()).toHaveAttribute('aria-label', 'Terminals');
  expect(await heads.evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText.trim()))).toEqual(['', '', '', '']);
  // The ordinary section's rule stands above the kinds' heads (it holds the order and the broom), and a page's row is
  // the next thing under it; one globe in the list's signs, the rule's.
  await expect(chrome.locator('.space-open .list .side-rule.rest-rule')).toBeVisible();
  expect(await chrome.evaluate(() => (document.querySelector('.space-open .list .side-rule.rest-rule')!.nextElementSibling as HTMLElement).className)).toMatch(/\bitem\b/);
  await expect(chrome.locator('.space-open .list :is(.side-rule, .kind-head) svg[data-icon="globe"]')).toHaveCount(1);
  expect(await arranged()).toEqual(before);

  // As arranged again, by the keyboard: the list is the arranged order, and nothing moved underneath.
  await sorter().click();
  await chrome.keyboard.press('Home');
  await expect(mozel.chrome.locator('.sidebar .order-pop').getByRole('menuitemradio', { name: 'As arranged' })).toBeFocused();
  await chrome.keyboard.press('Enter');
  await expect(sorter()).toHaveAttribute('aria-label', 'Sort: As arranged');
  await expect(sorter()).toBeFocused();
  await expect(heads).toHaveCount(0);
  expect(await arranged()).toEqual(before);
  await expect.poll(async () => (await titles()).indexOf('Inbox') < (await titles()).indexOf('Later')).toBe(true);
});

test('a drag on the list while it is sorted returns it to As arranged, with the row where it was dropped', async () => {
  const { chrome } = mozel;
  const spaceId = (await space()).id;
  await bridge('space:order', { spaceId, order: 'oldest' });
  await expect(sorter()).toHaveAttribute('title', 'Sort: Oldest first · dragging a row returns to As arranged');
  await chrome.mouse.move(900, 400);
  // Both rows in sight before the press (they are the last two): a list that scrolls while the drag is aimed takes the
  // press to the next row.
  await chrome.locator('.space-open .list:not(.pinned)').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await settled(chrome, '.sidebar');
  const docs = rowOf('Docs');
  const inbox = rowOf('Inbox');
  // Onto the top of Inbox's row: just before it.
  await docs.dragTo(inbox, { targetPosition: { x: 30, y: 3 } });
  await expect.poll(async () => (await space()).order).toBe('arranged');
  const s = await space();
  expect(s.itemIds.indexOf((await tab('/docs')).id) + 1).toBe(s.itemIds.indexOf((await tab('/inbox')).id));
  await expect.poll(async () => (await titles()).indexOf('Docs') + 1 === (await titles()).indexOf('Inbox')).toBe(true);
  await expect(sorter()).toHaveAttribute('aria-label', 'Sort: As arranged');
});

test('a restart keeps the order and the focus (the focus is kept as a state; no lock is drawn for it)', async () => {
  const spaceId = (await space()).id;
  await bridge('space:order', { spaceId, order: 'kind' });
  await bridge('space:lens', { spaceId, lens: { kind: 'project', groupId: atlas.id } });
  await everything();
  await mozel.close();
  mozel = await launch();
  await expect(sorter()).toBeVisible({ timeout: 20_000 });
  expect(await space()).toMatchObject({ order: 'kind', lens: { kind: 'project', groupId: atlas.id } });
  await everything();
  await menuCommand(mozel, 'Show Everything');
  await expect.poll(async () => (await space()).lens).toBeNull();
  await expect(mozel.chrome.locator('.space-open .list .kind-head').first()).toBeVisible();
  await expect(sorter().locator('svg')).toHaveAttribute('data-icon', 'kinds');
});
