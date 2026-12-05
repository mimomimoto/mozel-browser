// T3 Code's main screen in Mozel: what T3's own row menu offers, done in Mozel as T3's command and shown in Mozel when
// done in T3's other clients, both ways, against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs, extended from
// T3's contracts and its server's reducer): pin, snooze with T3's presets and a time of the user's, wake, mark unread,
// auto-settle, copy, settle, archive and back from the folder's Archived list, delete asked first, and a branch (T3's
// fork). The native menus are read by capturing what main builds (the row's and the folder's context menus are
// Electron menus). e2e/t3-main-real.spec.ts runs the same against a real T3 Code beside its web client.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { t3SnoozeTimes } from '../src/shared/t3-shell.ts';
import { answer, launchMozel, question, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; pinned: boolean; threadId?: string }>;
}
/** A native menu as main built it: labels, checks, and submenus, flattened for reading; a click runs the item's own handler in main. */
interface MenuRow {
  label: string;
  type?: string;
  checked?: boolean;
  enabled?: boolean;
  submenu?: MenuRow[];
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const summary = async (threadId: string) => (await threads()).find((one) => one.id === threadId);
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const item = async (threadId: string) => Object.values((await state()).items).find((one) => one.threadId === threadId) ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const you = () => conv().locator('.cv-you-text');
const commands = (type: string) => fake.commands.filter((one) => one['type'] === type);
const last = (type: string) => commands(type).at(-1);
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const flat = (rows: MenuRow[], prefix = ''): string[] => rows.flatMap((one) => (one.submenu ? [`${prefix}${one.label} ›`, ...flat(one.submenu, `${prefix}${one.label} › `)] : one.type === 'separator' ? [] : [`${prefix}${one.label}`]));
let a = '';
let b = '';
let branch = '';

/** Main's `Menu.buildFromTemplate` is wrapped once: the last template is kept for reading, and no menu pops up. */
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
/** Reads a template in main (sent as source: the function names itself, so its recursion survives the trip). */
const STRIP = `function strip(rows) {
  return rows.map((one) => ({
    label: one.label ?? '',
    ...(one.type ? { type: String(one.type) } : {}),
    ...(one.checked !== undefined ? { checked: one.checked } : {}),
    ...(one.enabled !== undefined ? { enabled: one.enabled } : {}),
    ...(Array.isArray(one.submenu) ? { submenu: strip(one.submenu) } : {}),
  }));
}`;
/** The row's context menu of a tab, as main builds it. */
const rowMenu = async (itemId: string): Promise<MenuRow[]> => {
  await mozel.app.evaluate(() => ((globalThis as unknown as { __menus: unknown[] }).__menus = []));
  await bridge('item:context-menu', { itemId });
  return mozel.app.evaluate((_, read) => {
    const menus = (globalThis as unknown as { __menus: Electron.MenuItemConstructorOptions[][] }).__menus;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return (new Function('rows', `${read}; return strip(rows)`) as (rows: Electron.MenuItemConstructorOptions[]) => MenuRow[])(menus.at(-1) ?? []);
  }, STRIP);
};
/** The folder's context menu, as main builds it. */
const folderMenu = async (groupId: string): Promise<MenuRow[]> => {
  await mozel.app.evaluate(() => ((globalThis as unknown as { __menus: unknown[] }).__menus = []));
  await bridge('group:context-menu', { groupId, x: 40, y: 200 });
  return mozel.app.evaluate((_, read) => {
    const menus = (globalThis as unknown as { __menus: Electron.MenuItemConstructorOptions[][] }).__menus;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return (new Function('rows', `${read}; return strip(rows)`) as (rows: Electron.MenuItemConstructorOptions[]) => MenuRow[])(menus.at(-1) ?? []);
  }, STRIP);
};
/** Presses an item of the last captured menu by its path of labels (a submenu's by its parent's label first). */
const press = (...labels: string[]): Promise<void> =>
  mozel.app.evaluate((_, path) => {
    const menus = (globalThis as unknown as { __menus: Electron.MenuItemConstructorOptions[][] }).__menus;
    let rows = menus.at(-1) ?? [];
    for (const label of path.slice(0, -1)) rows = (rows.find((one) => one.label === label)?.submenu as Electron.MenuItemConstructorOptions[] | undefined) ?? [];
    const found = rows.find((one) => one.label === path.at(-1));
    if (!found?.click) throw new Error(`No menu item ${path.join(' › ')}`);
    (found.click as () => void)();
  }, labels);
const groupOf = async (itemId: string): Promise<string> => {
  const snap = await state();
  return snap.spaces.find((one) => one.id === snap.activeSpaceId)!.groupOf[itemId]!;
};
const nearly = (value: unknown, wanted: number, slackMs = 120_000): boolean => typeof value === 'string' && Math.abs(Date.parse(value) - wanted) <= slackMs;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-main-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await captureMenus();
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('paired, a T3 thread’s row offers what T3’s own row menu offers, where Mozel puts the same ideas', async () => {
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null, { timeout: 15_000 }).toBe(true);
  const menu = flat(await rowMenu((await itemOf(a))!));
  // T3's: pin, snooze with T3's presets and Custom…, auto-settle, copy, settle, archive, delete (Mark as Unread once it is read: below).
  const expectedSnooze = t3SnoozeTimes(undefined, Date.now()).map((time) => `Snooze › ${time.label}  ·  ${time.when}`);
  expect(menu).toEqual(expect.arrayContaining(['Pin', 'Snooze ›', ...expectedSnooze, 'Snooze › Custom…', 'Auto-settle ›', 'Auto-settle › Follow Settings', 'Auto-settle › Never', 'Copy ›', 'Copy › Path', 'Copy › Thread ID', 'Archive', 'Delete…', 'Close']));
  expect(menu).not.toContain('Settle');
  // Not Mozel's own ideas that T3 has no place for.
  expect(menu).not.toEqual(expect.arrayContaining(['Keep as a Resident']));
  expect(menu.some((label) => label.startsWith('Labels') || label.startsWith('Add Labels'))).toBe(false);
  expect(menu).not.toEqual(expect.arrayContaining(['Show Task', 'New Task on Top']));
});

test('pinned in Mozel, the thread is pinned in T3; pinned or unpinned in T3’s client, the row follows', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Pin');
  await expect.poll(() => last('thread.pin')?.['threadId']).toBe(fake.threadIds.a);
  await expect.poll(async () => (await item(a))?.pinned).toBe(true);
  expect(fake.shellOf(fake.threadIds.a)?.thread['pinnedAt']).toEqual(expect.any(String));
  // Pinned, it stands under the pin's rule at the top of the right sidebar, and only there (what is pinned leaves the
  // host lists; the left's pin section is the browsing tabs').
  await expect(mozel.chrome.locator(`.sidebar-right .pb-pin .item[data-id="${itemId}"]`)).toHaveCount(1);
  await expect(mozel.chrome.locator(`.sidebar-right .tab-group .item[data-id="${itemId}"]`)).toHaveCount(0);
  await shoot('t3-main-pinned');
  // Mozel has read T3's list that says so (its row's time is the list's) before T3's client changes it.
  const said = Date.parse(String(fake.shellOf(fake.threadIds.a)!.thread['updatedAt']));
  await expect.poll(async () => (await summary(a))?.updatedAt ?? 0).toBeGreaterThanOrEqual(said);
  // In T3's own client.
  fake.pinElsewhere(fake.threadIds.a, false);
  await expect.poll(async () => (await item(a))?.pinned).toBe(false);
  await expect(mozel.chrome.locator(`.sidebar-right .pb-pin .item[data-id="${itemId}"]`)).toHaveCount(0);
  await expect(mozel.chrome.locator(`.sidebar-right .tab-group .item[data-id="${itemId}"]`)).toHaveCount(1);
  fake.pinElsewhere(fake.threadIds.a, true);
  await expect.poll(async () => (await item(a))?.pinned).toBe(true);
  // Unpinned from the row's menu: T3's unpin, and nothing pinned it again.
  const before = commands('thread.pin').length;
  await rowMenu(itemId);
  await press('Unpin');
  await expect.poll(() => last('thread.unpin')?.['threadId']).toBe(fake.threadIds.a);
  await expect.poll(async () => (await item(a))?.pinned).toBe(false);
  await mozel.chrome.waitForTimeout(600);
  expect(commands('thread.pin').length).toBe(before);
});

test('snoozed from the row with one of T3’s presets, it sleeps in T3 and here; woken here, it wakes in T3; snoozed or woken in T3, the row follows', async () => {
  const itemId = (await itemOf(a))!;
  const menu = await rowMenu(itemId);
  const first = menu.find((one) => one.label === 'Snooze')!.submenu![0]!;
  expect(first.label).toMatch(/^In 1 hour {2}· /);
  const at = Date.now();
  await press('Snooze', first.label);
  await expect.poll(() => last('thread.snooze')?.['threadId']).toBe(fake.threadIds.a);
  expect(nearly(last('thread.snooze')!['snoozedUntil'], at + 3_600_000)).toBe(true);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).not.toBe(null);
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(1);
  await shoot('t3-main-asleep');
  // Asleep, the row's menu offers Wake, and Wake is T3's unsnooze.
  const asleep = flat(await rowMenu(itemId));
  expect(asleep).toContain('Wake');
  expect(asleep).not.toContain('Snooze ›');
  await press('Wake');
  await expect.poll(() => last('thread.unsnooze')?.['threadId']).toBe(fake.threadIds.a);
  expect(last('thread.unsnooze')!['reason']).toBe('user');
  await expect.poll(async () => (await summary(a))?.snooze ?? null).toBe(null);
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(0);
  // In T3's own client.
  const until = new Date(Date.now() + 2 * 3_600_000).toISOString();
  fake.snoozeElsewhere(fake.threadIds.a, until);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).toBe(Date.parse(until));
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(1);
  fake.snoozeElsewhere(fake.threadIds.a, null);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).toBe(null);
  await expect(row(itemId).locator('[data-bead="asleep"]')).toHaveCount(0);
});

test('Custom… opens the conversation’s own field; a time written there is T3’s snooze; More offers T3’s presets and Wake', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Snooze', 'Custom…');
  await expect(conv()).toBeVisible();
  const field = conv().locator('.cv-menu-field');
  await expect(field).toBeVisible();
  // (The tab came to the front a moment ago and its own redraw may take the keyboard: the field is pressed, as a person would.)
  await field.click();
  await expect(field).toBeFocused();
  // T3's presets stand above the field, as its menu shows them.
  await expect(conv().locator('.cv-menu-row .cv-menu-label').first()).toHaveText('In 1 hour');
  await shoot('t3-main-custom');
  const at = Date.now();
  await field.fill('in 2 hours');
  await field.press('Enter');
  await expect.poll(() => commands('thread.snooze').length).toBe(2);
  expect(nearly(last('thread.snooze')!['snoozedUntil'], at + 2 * 3_600_000)).toBe(true);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).not.toBe(null);
  // More › Snooze… while it sleeps: Wake first; pressed, T3 wakes it.
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Snooze…$/ }) }).click();
  await expect(conv().locator('.cv-menu-row .cv-menu-label').first()).toHaveText('Wake');
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Wake$/ }) }).click();
  await expect.poll(() => commands('thread.unsnooze').length).toBe(2);
  await expect.poll(async () => (await summary(a))?.snooze ?? null).toBe(null);
  // Words that are not a time are refused in words, and nothing is sent.
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Snooze…$/ }) }).click();
  await conv().locator('.cv-menu-field').fill('whenever');
  await conv().locator('.cv-menu-field').press('Enter');
  await expect(mozel.chrome.locator('.toast')).toContainText('A time after now');
  expect(commands('thread.snooze').length).toBe(2);
});

test('marked unread from the row, the thread is unread in T3 and the row calls; marked unread in T3’s client, the row calls here', async () => {
  // Thread A is read (what the page says when it is in view of a focused window: a test window may not be), then B comes
  // in front, so that A can be unread without being seen again at once.
  const itemId = (await itemOf(a))!;
  await row(itemId).click();
  await bridge('agent:seen', { threadId: a });
  await expect.poll(async () => (await summary(a))?.unseen).toBe(false);
  await row((await itemOf(b))!).click();
  const menu = flat(await rowMenu(itemId));
  expect(menu).toContain('Mark as Unread');
  await press('Mark as Unread');
  await expect.poll(() => last('thread.mark-unread')?.['threadId']).toBe(fake.threadIds.a);
  await expect.poll(async () => (await summary(a))?.unseen).toBe(true);
  // T3 moved its last visit to before its last run's end: every client reads it unread.
  const shell = fake.shellOf(fake.threadIds.a)!.thread;
  expect(Date.parse(String(shell['lastVisitedAt']))).toBeLessThan(Date.parse(String(shell['latestRunCompletedAt'])));
  await shoot('t3-main-unread');
  // Read again (T3's visit); marked unread in T3's client while B is in front, it calls here.
  await row(itemId).click();
  await bridge('agent:seen', { threadId: a });
  await expect.poll(async () => (await summary(a))?.unseen).toBe(false);
  await expect.poll(() => commands('thread.visit').length).toBeGreaterThan(0);
  await row((await itemOf(b))!).click();
  fake.markUnreadElsewhere(fake.threadIds.a);
  await expect.poll(async () => (await summary(a))?.unseen).toBe(true);
  await row(itemId).click();
  await bridge('agent:seen', { threadId: a });
  await expect.poll(async () => (await summary(a))?.unseen).toBe(false);
});

test('auto-settle: Never from the row is T3’s, and the row’s menu reads the choice back; changed in T3’s client, the menu follows', async () => {
  const itemId = (await itemOf(a))!;
  let menu = await rowMenu(itemId);
  let auto = menu.find((one) => one.label === 'Auto-settle')!.submenu!;
  expect(auto.map((one) => [one.label, one.checked])).toEqual([
    ['Follow Settings', true],
    ['Never', false],
  ]);
  await press('Auto-settle', 'Never');
  await expect.poll(() => last('thread.auto-settle.set')?.['enabled']).toBe(false);
  await expect.poll(async () => (await rowMenu(itemId)).find((one) => one.label === 'Auto-settle')!.submenu!.find((one) => one.label === 'Never')!.checked).toBe(true);
  fake.autoSettleElsewhere(fake.threadIds.a, true);
  await expect.poll(async () => (await rowMenu(itemId)).find((one) => one.label === 'Auto-settle')!.submenu!.find((one) => one.label === 'Follow Settings')!.checked).toBe(true);
  menu = await rowMenu(itemId);
  auto = menu.find((one) => one.label === 'Auto-settle')!.submenu!;
  expect(auto.find((one) => one.label === 'Never')!.checked).toBe(false);
});

test('Copy › Thread ID and Path put T3’s own id and the project’s folder on the clipboard', async () => {
  const itemId = (await itemOf(a))!;
  await rowMenu(itemId);
  await press('Copy', 'Thread ID');
  expect(await mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(fake.threadIds.a);
  await rowMenu(itemId);
  await press('Copy', 'Path');
  expect(await mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(fake.projectRoot);
  // From the conversation's More menu as well.
  await row(itemId).click();
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Copy Thread ID$/ }) }).click();
  expect(await mozel.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(fake.threadIds.a);
});

test('Branch off is T3’s fork: a new thread of T3’s in the same folder, with what was said; off a turn, from the run before it', async () => {
  const itemId = (await itemOf(a))!;
  await row(itemId).click();
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Branch off$/ }) }).click();
  await expect.poll(() => last('thread.fork')?.['sourceThreadId']).toBe(fake.threadIds.a);
  const fork = last('thread.fork')!;
  expect(fork['sourcePoint']).toEqual({ type: 'latest_stable' });
  expect(fork['title']).toBe('spike one (branch)');
  expect([fork['createdBy'], fork['creationSource']]).toEqual(['user', 'web']);
  branch = `t3-${String(fork['targetThreadId'])}`;
  await expect.poll(() => itemOf(branch), { timeout: 10_000 }).not.toBe(null);
  const made = (await item(branch))!;
  expect(made.title).toBe('spike one (branch)');
  expect(await groupOf(made.id)).toBe(await groupOf(itemId));
  // In front, with the source's words.
  await expect
    .poll(async () => {
      const snap = await state();
      return snap.spaces.find((one) => one.id === snap.activeSpaceId)!.activeItemId;
    })
    .toBe(made.id);
  await expect(you().first()).toHaveText('Count from 1 to 40, one number per line. Then write the single word: done.');
  await shoot('t3-main-branch');
  // Off the second turn of A: the branch holds what was said before it (the first run).
  await row(itemId).click();
  const view = (await bridge('agent:view', { threadId: a })) as AgentView;
  const second = view.thread.turns[1]!;
  await bridge('agent:fork', { threadId: a, turnId: second.id });
  await expect.poll(() => commands('thread.fork').length).toBe(2);
  const offTurn = last('thread.fork')!;
  expect((offTurn['sourcePoint'] as { type: string }).type).toBe('run');
  const offId = `t3-${String(offTurn['targetThreadId'])}`;
  await expect.poll(() => itemOf(offId), { timeout: 10_000 }).not.toBe(null);
  await expect.poll(async () => you().count()).toBe(1);
  // Tidied: deleted in T3's client, it leaves.
  fake.deleteElsewhere(String(offTurn['targetThreadId']));
  await expect.poll(() => itemOf(offId)).toBe(null);
});

test('archived from the row, the thread is in T3’s Archived list; the folder’s menu brings it back (T3’s unarchive); archived or unarchived in T3’s client, the row follows', async () => {
  const itemId = (await itemOf(branch))!;
  const groupId = await groupOf(itemId);
  await rowMenu(itemId);
  await press('Archive');
  await expect.poll(() => last('thread.archive')?.['threadId']).toBe(fake.threadIds.a.replace(fake.threadIds.a, branch.slice(3)));
  await expect.poll(() => itemOf(branch)).toBe(null);
  expect(fake.shellOf(branch.slice(3))?.location).toBe('archive');
  await expect(mozel.chrome.locator('.toast')).toContainText('archived in T3 Code');
  // Where it is found again: the folder's menu, Archived.
  await expect.poll(async () => flat(await folderMenu(groupId)).some((label) => label.startsWith('Archived › spike one (branch)'))).toBe(true);
  await shoot('t3-main-archived');
  const archived = (await folderMenu(groupId)).find((one) => one.label === 'Archived')!.submenu!;
  await press('Archived', archived[0]!.label);
  await expect.poll(() => last('thread.unarchive')?.['threadId']).toBe(branch.slice(3));
  await expect.poll(() => itemOf(branch), { timeout: 10_000 }).not.toBe(null);
  expect(fake.shellOf(branch.slice(3))?.location).toBe('active');
  // In T3's own client.
  fake.archiveElsewhere(branch.slice(3));
  await expect.poll(() => itemOf(branch)).toBe(null);
  fake.unarchiveElsewhere(branch.slice(3));
  await expect.poll(() => itemOf(branch), { timeout: 10_000 }).not.toBe(null);
});

test('Delete… asks first in Mozel’s own question; Cancel sends nothing; Delete removes the thread from T3 for good', async () => {
  const itemId = (await itemOf(branch))!;
  await rowMenu(itemId);
  await press('Delete…');
  await expect(question(mozel)).toContainText('Delete “spike one (branch)”?');
  await shoot('t3-main-delete-asks');
  await answer(mozel, 'Cancel');
  await mozel.chrome.waitForTimeout(400);
  expect(commands('thread.delete').length).toBe(0);
  expect(await itemOf(branch)).toBe(itemId);
  await rowMenu(itemId);
  await press('Delete…');
  await answer(mozel, 'Delete');
  await expect.poll(() => last('thread.delete')?.['threadId']).toBe(branch.slice(3));
  await expect.poll(() => itemOf(branch)).toBe(null);
  expect(fake.shellOf(branch.slice(3))).toBe(null);
});

test('settled by T3 (its own client, or its auto-settle), the thread stands on the project’s shelf; unsettled there, the row comes back (Mozel itself only archives)', async () => {
  const itemId = (await itemOf(a))!;
  const groupId = await groupOf(itemId);
  fake.settleElsewhere(fake.threadIds.a, true);
  await expect.poll(() => itemOf(a)).toBe(null);
  await expect.poll(async () => (await summary(a))?.settled ?? null).not.toBe(null);
  expect(flat(await folderMenu(groupId)).some((label) => label.startsWith('Settled › spike one'))).toBe(true);
  // In T3's own client: unsettled, the row is back; settled, it goes.
  fake.settleElsewhere(fake.threadIds.a, false);
  await expect.poll(() => itemOf(a), { timeout: 10_000 }).not.toBe(null);
  await expect.poll(async () => (await summary(a))?.settled ?? null).toBe(null);
  fake.settleElsewhere(fake.threadIds.a, true);
  await expect.poll(() => itemOf(a)).toBe(null);
  // Brought back from the shelf: T3's unsettle.
  await folderMenu(groupId);
  const shelf = (await folderMenu(groupId)).find((one) => one.label === 'Settled')!.submenu!;
  await press('Settled', shelf[0]!.label);
  await expect.poll(() => last('thread.unsettle')?.['threadId']).toBe(fake.threadIds.a);
  await expect.poll(() => itemOf(a), { timeout: 10_000 }).not.toBe(null);
  expect(mozel.errors()).toEqual([]);
});

test('the folder’s Archived stands in one place, on the folder’s menu, also while something of the project is settled', async () => {
  // With a settled thread in the project, Archived is not nested under Settled (nor on the shelf's menu), and stands on
  // the folder's menu whether or not anything is settled.
  const groupId = await groupOf((await itemOf(a))!);
  const title = (await state()).items[(await itemOf(b))!]!.title;
  fake.archiveElsewhere(fake.threadIds.b);
  await expect.poll(() => itemOf(b)).toBe(null);
  fake.settleElsewhere(fake.threadIds.a, true);
  await expect.poll(() => itemOf(a)).toBe(null);
  await expect.poll(async () => (await folderMenu(groupId)).map((one) => one.label)).toEqual(expect.arrayContaining(['Settled', 'Archived']));
  const menu = await folderMenu(groupId);
  expect(menu.find((one) => one.label === 'Archived')!.submenu!.some((one) => one.label.startsWith(title))).toBe(true);
  expect(flat(menu.find((one) => one.label === 'Settled')!.submenu!)).not.toContain('Archived ›');
  fake.settleElsewhere(fake.threadIds.a, false);
  fake.unarchiveElsewhere(fake.threadIds.b);
  await expect.poll(() => itemOf(a), { timeout: 10_000 }).not.toBe(null);
  await expect.poll(() => itemOf(b), { timeout: 10_000 }).not.toBe(null);
});
