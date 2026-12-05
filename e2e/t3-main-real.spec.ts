// T3 Code's main screen in Mozel against a real T3 Code, never in a plain run: beside Mozel runs T3's own web client,
// paired with T3 beforehand, and every action is made on one side and looked for on the other: pin, snooze and wake,
// mark unread, auto-settle, copy, a branch (T3's fork), archive and back, settle and back, delete. No agent run is
// started: the thread was made beforehand (T3's command line) and has ended its one run. What it needs (nothing of it
// is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` (a one-time pairing link of T3's, `{ pairUrl }`) and
//                          `web-state.json` (the storage of a T3 web client already paired)
//   MOZEL_T3_REAL_PROJECT  the scratch project's root, as T3 knows it
//   MOZEL_T3_REAL_THREAD   T3's id of a thread of that project with a completed run (`mcp:<uuid>` for one of the CLI's)
//   MOZEL_T3_REAL_TITLE    that thread's title (default "Mozel test main A")
//   MOZEL_T3_HOME          T3's home (default ~/.t3)
//   MOZEL_SHOTS            pictures of both sides at each point
// Tidying (the project, the sessions) is left to whoever ran it; the thread is archived at the end.
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { answer, launchMozel, menuCommand, question, startServer, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const THREAD = process.env['MOZEL_T3_REAL_THREAD'] ?? '';
const TITLE = process.env['MOZEL_T3_REAL_TITLE'] ?? 'Mozel test main A';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

test.skip(!DIR || !ROOT || !THREAD, 'needs a real T3 Code: MOZEL_T3_REAL_DIR, MOZEL_T3_REAL_PROJECT and MOZEL_T3_REAL_THREAD');
test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let base = '';
/** Mozel's id of the thread, and of the branch made from it. */
let a = '';
let branch = '';
const BRANCH_TITLE = `${TITLE} (branch)`;

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; pinned: boolean; threadId?: string }>;
}
interface MenuRow {
  label: string;
  type?: string;
  checked?: boolean;
  submenu?: MenuRow[];
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const summary = async (threadId: string) => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === threadId);
const item = async (threadId: string) => Object.values((await state()).items).find((one) => one.threadId === threadId) ?? null;
const itemOf = async (threadId: string): Promise<string | null> => (await item(threadId))?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const groupOf = async (itemId: string): Promise<string> => {
  const snap = await state();
  return snap.spaces.find((one) => one.id === snap.activeSpaceId)!.groupOf[itemId]!;
};
const flat = (rows: MenuRow[], prefix = ''): string[] => rows.flatMap((one) => (one.submenu ? [`${prefix}${one.label} ›`, ...flat(one.submenu, `${prefix}${one.label} › `)] : one.type === 'separator' ? [] : [`${prefix}${one.label}`]));

// ----- Mozel's native menus, read by capturing what main builds (as e2e/t3-main.spec.ts does) -----
const captureMenus = (): Promise<void> =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menus?: unknown[]; __menuWrapped?: boolean };
    if (g.__menuWrapped) return;
    g.__menuWrapped = true;
    g.__menus = [];
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template: Electron.MenuItemConstructorOptions[]) => {
      g.__menus!.push(template);
      const menu = build(template);
      menu.popup = () => undefined;
      return menu;
    };
  });
const STRIP = `function strip(rows) {
  return rows.map((one) => ({
    label: one.label ?? '',
    ...(one.type ? { type: String(one.type) } : {}),
    ...(one.checked !== undefined ? { checked: one.checked } : {}),
    ...(Array.isArray(one.submenu) ? { submenu: strip(one.submenu) } : {}),
  }));
}`;
const lastMenu = (): Promise<MenuRow[]> =>
  mozel.app.evaluate((_, read) => {
    const menus = (globalThis as unknown as { __menus: Electron.MenuItemConstructorOptions[][] }).__menus;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return (new Function('rows', `${read}; return strip(rows)`) as (rows: Electron.MenuItemConstructorOptions[]) => MenuRow[])(menus.at(-1) ?? []);
  }, STRIP);
const rowMenu = async (itemId: string): Promise<MenuRow[]> => {
  await bridge('item:context-menu', { itemId });
  return lastMenu();
};
const folderMenu = async (groupId: string): Promise<MenuRow[]> => {
  await bridge('group:context-menu', { groupId, x: 40, y: 200 });
  return lastMenu();
};
const press = (...labels: string[]): Promise<void> =>
  mozel.app.evaluate((_, path) => {
    const menus = (globalThis as unknown as { __menus: Electron.MenuItemConstructorOptions[][] }).__menus;
    let rows = menus.at(-1) ?? [];
    for (const label of path.slice(0, -1)) rows = (rows.find((one) => one.label === label)?.submenu as Electron.MenuItemConstructorOptions[] | undefined) ?? [];
    const found = rows.find((one) => one.label === path.at(-1));
    if (!found?.click) throw new Error(`No menu item ${path.join(' › ')}`);
    (found.click as () => void)();
  }, labels);

// ----- T3's own web client -----
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nav = () => web.getByRole('navigation', { name: 'Threads' });
/** A row of T3's list by its title (its name is "title, status, project"). */
const webRow = (title: string): Locator => nav().getByRole('button', { name: new RegExp(`^${escapeRe(title)},`) }).first();
/**
 * T3's Snoozed and Settled shelves fold (a folded "Snoozed 1" does not draw its row): a row that is not in sight is
 * looked for with the shelves unfolded, and folded back when that did not help.
 */
const webShow = async (title: string): Promise<Locator> => {
  if (await webRow(title).isVisible().catch(() => false)) return webRow(title);
  // Only a folded shelf is pressed (`aria-expanded` says so): pressing an open one folds it.
  let unfolded = false;
  for (const shelf of await nav().getByRole('button', { name: /^(Snoozed|Settled|Working) \d+/ }).all())
    if ((await shelf.getAttribute('aria-expanded')) === 'false') {
      await shelf.click();
      unfolded = true;
    }
  // (A shelf opens with an animation of its height: a press on a row still moving waits for ever.)
  if (unfolded) await web.waitForTimeout(800);
  await webRow(title).waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
  return webRow(title);
};
/** The row's context menu in T3, opened by a right press. */
const webMenu = async (title: string): Promise<Locator> => {
  await web.keyboard.press('Escape');
  const menu = web.getByRole('menu', { name: 'Context menu' });
  // (A right press while T3's list is still being drawn after a navigation is lost: pressed again.)
  for (let tries = 0; tries < 2 && !(await menu.isVisible().catch(() => false)); tries += 1) {
    const target = await webShow(title);
    if (!(await target.isVisible().catch(() => false))) break;
    await target.scrollIntoViewIfNeeded().catch(() => undefined);
    await target.click({ button: 'right', timeout: 5_000 }).catch(() => undefined);
    await menu.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
  }
  await expect(menu).toBeVisible();
  return menu;
};
/** Whether the row's menu offers this; false while the row is not to be found (a poll asks again). */
const webMenuHas = async (title: string, name: RegExp): Promise<boolean> => {
  const menu = await webMenu(title).catch(() => null);
  if (!menu) return false;
  const has = (await menu.getByRole('menuitem', { name }).count()) > 0;
  await web.keyboard.press('Escape');
  return has;
};
const webMenuPress = async (title: string, name: RegExp): Promise<void> => {
  const menu = await webMenu(title);
  await menu.getByRole('menuitem', { name }).first().click();
};
/** A submenu of T3's row menu (Snooze, Auto-settle behavior), opened by resting on its row. */
const webSubmenu = async (title: string, parent: RegExp, submenuName: string): Promise<Locator> => {
  const menu = await webMenu(title);
  await menu.getByRole('menuitem', { name: parent }).first().hover();
  const sub = web.getByRole('menu', { name: submenuName });
  await expect(sub).toBeVisible();
  return sub;
};
const dumpWeb = async (name: string): Promise<void> => {
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}-t3.aria.txt`), await nav().ariaSnapshot().catch(() => ''));
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3.png`) });
  await dumpWeb(name);
};
/** Mozel's row is read when the window says so; a test window may not have the focus, so the page's word is sent as it would be. */
const readInMozel = async (threadId: string): Promise<void> => {
  await row((await itemOf(threadId))!).click();
  await bridge('agent:seen', { threadId });
  await expect.poll(async () => (await summary(threadId))?.unseen).toBe(false);
};

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { port: number };
  base = `http://127.0.0.1:${runtime.port}`;
  a = mozelThreadId(THREAD);
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME } });
  await captureMenus();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: path.join(DIR, 'web-state.json') });
  web = await context.newPage();
  await web.goto(`${base}/`);
  await expect(nav()).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
});

test('paired from Settings; the scratch project’s thread stands in its folder in Mozel and in T3’s list', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  await mozel.chrome.locator('.st-t3-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 20_000 });
  await expect.poll(async () => (await summary(a)) !== undefined, { timeout: 20_000 }).toBe(true);
  // (Settled by an earlier run, it stands on the project's shelf: brought back first, which is T3's unsettle.)
  if ((await summary(a))?.settled !== null) {
    const snap = await state();
    const group = snap.spaces.find((one) => one.id === snap.activeSpaceId)!.groups.find((one) => one.root === ROOT)!;
    const shelf = (await folderMenu(group.id)).find((one) => one.label === 'Settled')?.submenu ?? [];
    await press('Settled', shelf.find((one) => one.label.startsWith(TITLE))!.label);
  }
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  expect((await item(a))!.title).toBe(TITLE);
  await expect(await webShow(TITLE)).toBeVisible();
  // The row's menu is T3's, in Mozel's places. (Awake first, whatever an earlier run left.)
  if (flat(await rowMenu((await itemOf(a))!)).includes('Wake')) {
    await press('Wake');
    await expect.poll(async () => (await summary(a))?.snooze ?? null, { timeout: 20_000 }).toBe(null);
  }
  const menu = flat(await rowMenu((await itemOf(a))!));
  expect(menu).toEqual(expect.arrayContaining(['Pin', 'Snooze ›', 'Snooze › Custom…', 'Auto-settle ›', 'Copy › Thread ID', 'Archive', 'Delete…']));
  await shoot('m01-paired');
});

test('pinned in Mozel, T3’s client offers Unpin; unpinned there, Mozel’s row follows; and the other way round', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Pin');
  await expect.poll(() => webMenuHas(TITLE, /^Unpin thread$/), { timeout: 60_000 }).toBe(true);
  await expect.poll(async () => (await item(a))?.pinned).toBe(true);
  await shoot('m02-pinned-in-mozel');
  await webMenuPress(TITLE, /^Unpin thread$/);
  await expect.poll(async () => (await item(a))?.pinned, { timeout: 20_000 }).toBe(false);
  await webMenuPress(TITLE, /^Pin thread$/);
  await expect.poll(async () => (await item(a))?.pinned, { timeout: 20_000 }).toBe(true);
  await shoot('m03-pinned-in-t3');
  await rowMenu(itemId);
  await press('Unpin');
  await expect.poll(() => webMenuHas(TITLE, /^Pin thread$/), { timeout: 60_000 }).toBe(true);
  await expect.poll(async () => (await item(a))?.pinned).toBe(false);
});

test('snoozed in Mozel with T3’s first preset, T3’s client offers Wake; woken there, Mozel’s row wakes; snoozed there, Mozel sleeps; woken here, T3 wakes', async () => {
  const itemId = (await itemOf(a))!;
  // (Awake first, whatever an earlier run left.)
  if (flat(await rowMenu(itemId)).includes('Wake')) {
    await press('Wake');
    await expect.poll(async () => (await summary(a))?.snooze ?? null, { timeout: 20_000 }).toBe(null);
  }
  const menu = await rowMenu(itemId);
  const first = menu.find((one) => one.label === 'Snooze')!.submenu![0]!;
  expect(first.label).toMatch(/^In 1 hour {2}· /);
  await press('Snooze', first.label);
  // T3's list says so first (what Mozel refused is in its toast), then T3's own client.
  await expect
    .poll(async () => (await summary(a))?.snooze ?? (await mozel.chrome.locator('.toast').allInnerTexts()).join(' | ') ?? null, { timeout: 20_000 })
    .toEqual(expect.any(Number));
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(1);
  await expect.poll(() => webMenuHas(TITLE, /^Wake thread$/), { timeout: 60_000 }).toBe(true);
  await shoot('m04-asleep-from-mozel');
  await webMenuPress(TITLE, /^Wake thread$/);
  await expect.poll(async () => (await summary(a))?.snooze ?? null, { timeout: 20_000 }).toBe(null);
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(0);
  // T3's own Snooze › its first preset.
  const sub = await webSubmenu(TITLE, /^Snooze$/, 'Snooze');
  await sub.getByRole('menuitem').first().click();
  await expect.poll(async () => (await summary(a))?.snooze ?? null, { timeout: 20_000 }).not.toBe(null);
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(1);
  await shoot('m05-asleep-from-t3');
  await rowMenu(itemId);
  await press('Wake');
  await expect.poll(() => webMenuHas(TITLE, /^Snooze$/), { timeout: 60_000 }).toBe(true);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).toBe(null);
});

test('marked unread in Mozel, T3’s row says Done; opened in T3, Mozel’s row is read; marked unread in T3, Mozel’s row calls', async () => {
  // A page of Mozel's in front, so that the thread's own pane does not read it again at once.
  const site = await startServer({ '/': '<!doctype html><title>Aside</title><body>aside</body>' });
  try {
    await readInMozel(a);
    await expect.poll(async () => ((await webRow(TITLE).getAttribute('aria-label')) ?? (await webRow(TITLE).textContent()) ?? '').includes(', Done,'), { timeout: 20_000 }).toBe(false);
    await bridge('item:open-url', { input: site.url, background: false });
    const itemId = (await itemOf(a))!;
    const menu = flat(await rowMenu(itemId));
    expect(menu).toContain('Mark as Unread');
    await press('Mark as Unread');
    await expect.poll(async () => (await summary(a))?.unseen).toBe(true);
    await expect(nav().getByRole('button', { name: new RegExp(`^${escapeRe(TITLE)}, Done,`) })).toBeVisible({ timeout: 20_000 });
    await shoot('m06-unread-from-mozel');
    // Opened in T3's client: its visit, read in Mozel too.
    await webRow(TITLE).click();
    await expect.poll(async () => (await summary(a))?.unseen, { timeout: 20_000 }).toBe(false);
    await web.goto(`${base}/`);
    await expect(nav()).toBeVisible({ timeout: 30_000 });
    await expect(await webShow(TITLE)).toBeVisible();
    await webMenuPress(TITLE, /^Mark unread$/);
    await expect.poll(async () => (await summary(a))?.unseen, { timeout: 20_000 }).toBe(true);
    await shoot('m07-unread-from-t3');
    await readInMozel(a);
  } finally {
    await site.close();
  }
});

test('Auto-settle › Never in Mozel is checked in T3’s menu; Follow settings pressed in T3 is read back in Mozel’s menu', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Auto-settle', 'Never');
  const checkedIn = async (label: string): Promise<string | null> => {
    const sub = await webSubmenu(TITLE, /^Auto-settle behavior$/, 'Auto-settle behavior');
    const option = sub.getByRole('menuitemcheckbox', { name: label }).or(sub.getByRole('menuitemradio', { name: label })).or(sub.getByRole('menuitem', { name: label })).first();
    const checked = (await option.getAttribute('aria-checked')) ?? (await option.getAttribute('data-state'));
    if (SHOTS) writeFileSync(path.join(SHOTS, 'm08-auto-settle-t3.aria.txt'), await sub.ariaSnapshot());
    await web.keyboard.press('Escape');
    return checked;
  };
  await expect.poll(() => checkedIn('Never'), { timeout: 20_000 }).toMatch(/true|checked/);
  await shoot('m08-auto-settle-never');
  const sub = await webSubmenu(TITLE, /^Auto-settle behavior$/, 'Auto-settle behavior');
  await sub.getByText('Follow settings', { exact: true }).click();
  await expect.poll(async () => (await rowMenu(itemId)).find((one) => one.label === 'Auto-settle')!.submenu!.find((one) => one.label === 'Follow Settings')!.checked, { timeout: 20_000 }).toBe(true);
});

test('Copy › Thread ID is T3’s own id; Copy › Path is the project’s folder', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Copy', 'Thread ID');
  expect(await mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(THREAD);
  await rowMenu(itemId);
  await press('Copy', 'Path');
  expect(await mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(ROOT);
});

test('Branch off in Mozel is T3’s fork: the branch stands in T3’s list and in Mozel’s folder, with the thread’s words', async () => {
  const itemId = (await itemOf(a))!;
  // (A branch an earlier run left is deleted first, so that the title names one thread.)
  for (const left of Object.values((await state()).items).filter((one) => one.title === BRANCH_TITLE)) {
    await rowMenu(left.id);
    await press('Delete…');
    await answer(mozel, 'Delete');
    await expect.poll(() => itemOf(left.threadId!), { timeout: 20_000 }).toBe(null);
  }
  await expect(webRow(BRANCH_TITLE)).toHaveCount(0, { timeout: 20_000 });
  await row(itemId).click();
  await expect(conv()).toBeVisible();
  // The branch carries the thread's words up to where it was made (T3's client shows the parent's history): its first.
  const first = ((await conv().locator('.cv-you-text').first().textContent()) ?? '').trim();
  expect(first).not.toBe('');
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Branch off$/ }) }).click();
  await expect(webRow(BRANCH_TITLE)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => Object.values((await state()).items).find((one) => one.title === BRANCH_TITLE)?.threadId ?? '', { timeout: 20_000 }).not.toBe('');
  branch = Object.values((await state()).items).find((one) => one.title === BRANCH_TITLE)!.threadId!;
  expect(await groupOf((await itemOf(branch))!)).toBe(await groupOf(itemId));
  await expect(conv().locator('.cv-you-text').first()).toHaveText(first);
  await shoot('m09-branch');
});

test('archived in Mozel, the branch leaves T3’s list; brought back from the folder’s Archived, it is in both; archived in T3, Mozel’s row goes', async () => {
  const itemId = (await itemOf(branch))!;
  const groupId = await groupOf(itemId);
  await rowMenu(itemId);
  await press('Archive');
  await expect.poll(() => itemOf(branch)).toBe(null);
  await expect(webRow(BRANCH_TITLE)).toHaveCount(0, { timeout: 20_000 });
  await shoot('m10-archived-from-mozel');
  const menu = await folderMenu(groupId);
  const archived = menu.find((one) => one.label === 'Archived')?.submenu ?? [];
  expect(archived.some((one) => one.label.startsWith(BRANCH_TITLE)), `the folder's menu: ${JSON.stringify(menu.map((one) => [one.label, (one.submenu ?? []).map((sub) => sub.label)]))}`).toBe(true);
  await press('Archived', archived.find((one) => one.label.startsWith(BRANCH_TITLE))!.label);
  await expect.poll(() => itemOf(branch), { timeout: 20_000 }).not.toBe(null);
  await expect(webRow(BRANCH_TITLE)).toBeVisible({ timeout: 20_000 });
  // In T3's client.
  await webMenuPress(BRANCH_TITLE, /^Archive thread$/);
  const confirm = web.getByRole('button', { name: /^Archive$/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect.poll(() => itemOf(branch), { timeout: 20_000 }).toBe(null);
  await shoot('m11-archived-from-t3');
  const again = (await folderMenu(groupId)).find((one) => one.label === 'Archived')?.submenu ?? [];
  await press('Archived', again.find((one) => one.label.startsWith(BRANCH_TITLE))!.label);
  await expect.poll(() => itemOf(branch), { timeout: 20_000 }).not.toBe(null);
  await expect(webRow(BRANCH_TITLE)).toBeVisible({ timeout: 20_000 });
});

// Mozel itself only archives, it does not settle: this case is to be rewritten from T3's own Settle before the next
// real run.
test.skip('settled in Mozel, T3’s client offers Un-settle; un-settled there, Mozel’s row is back; settled there, the row goes to the shelf; brought back, T3 offers Settle', async () => {
  const itemId = (await itemOf(a))!;
  const groupId = await groupOf(itemId);
  await rowMenu(itemId);
  await press('Settle');
  await expect.poll(() => itemOf(a)).toBe(null);
  await expect.poll(() => webMenuHas(TITLE, /^Un-settle thread$/), { timeout: 60_000 }).toBe(true);
  await webShow(TITLE);
  await shoot('m12-settled-from-mozel');
  await webMenuPress(TITLE, /^Un-settle thread$/);
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  await webMenuPress(TITLE, /^Settle thread$/);
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).toBe(null);
  await expect.poll(async () => (await summary(a))?.settled ?? null).not.toBe(null);
  const shelf = (await folderMenu(groupId)).find((one) => one.label === 'Settled')?.submenu ?? [];
  expect(shelf.some((one) => one.label.startsWith(TITLE))).toBe(true);
  await shoot('m13-settled-from-t3');
  await press('Settled', shelf.find((one) => one.label.startsWith(TITLE))!.label);
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  await expect.poll(() => webMenuHas(TITLE, /^Settle thread$/), { timeout: 60_000 }).toBe(true);
});

test('Delete… in Mozel asks first; Delete removes the branch from T3; at the end the thread is archived from Mozel', async () => {
  const itemId = (await itemOf(branch))!;
  await rowMenu(itemId);
  await press('Delete…');
  await expect(question(mozel)).toContainText(`Delete “${BRANCH_TITLE}”?`);
  await shoot('m14-delete-asks');
  await answer(mozel, 'Delete');
  await expect.poll(() => itemOf(branch), { timeout: 20_000 }).toBe(null);
  await expect(webRow(BRANCH_TITLE)).toHaveCount(0, { timeout: 20_000 });
  // Tidied: the thread archived from Mozel (T3's Archived keeps it).
  await rowMenu((await itemOf(a))!);
  await press('Archive');
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).toBe(null);
  await expect(webRow(TITLE)).toHaveCount(0, { timeout: 20_000 });
  await shoot('m15-end');
  expect(mozel.errors()).toEqual([]);
});
