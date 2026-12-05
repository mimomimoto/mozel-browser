// A project's tray holds its days right under the project: a folder per day (Today, Yesterday, the weekday, the date),
// each with whatever landed in the tray that day, a page, a board and a terminal side by side in the order they
// landed, each row wearing its own kind's sign; no folder per kind. A day the user folded or opened stays so after a
// restart. A profile from when a tray had a Browser and a Board folder, each with days of its own, opens with one
// folder a day, the two kinds' folds merged (open when either was), nothing lost, and reads the same when opened again.
// Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { dayKey, dayName } from '../src/shared/trays.ts';
import { launchMozel, settled, startServer, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let base = '';
let root = '';
let userData = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** The tabs the tests made, by name. */
const tab: Record<string, string> = {};

const DAY = 86_400_000;
const noon = (): number => {
  const at = new Date();
  at.setHours(12, 0, 0, 0);
  return at.getTime();
};
/** The three days the tray's tabs landed on: today, yesterday and the day before. */
const days = () => ({ today: noon(), yesterday: noon() - DAY, before: noon() - 2 * DAY });

type Group = { id: string; name: string; tray?: string; landed?: Record<string, number>; dayFolds?: Record<string, boolean>; kindsFolded?: string[] };
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; groups: Group[]; groupOf: Record<string, string> }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const trayGroup = async (): Promise<Group | undefined> => (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.tray === root);
/** The tabs the tray holds, by id. */
const inTray = async (): Promise<string[]> => {
  const now = await snap();
  const group = now.spaces.flatMap((space) => space.groups).find((one) => one.tray === root);
  return now.spaces.flatMap((space) => Object.entries(space.groupOf).filter(([, groupId]) => groupId === group?.id).map(([id]) => id)).sort();
};
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const tray = () => left().locator(`.ptray[data-tray="${root}"]`);
const dayHead = (at: number) => tray().locator(`.ptray-day[data-day="${dayKey(at)}"]`);
/** The tray's rows top to bottom: a folder's head as `[name]` (and whether it is folded), a tab by its name, one step in. */
const trayRows = () =>
  mozel.chrome.evaluate(
    ([at, names]) => {
      const block = document.querySelector(`.sidebar:not(.sidebar-right) .ptray[data-tray="${CSS.escape(at)}"]`);
      if (!block) return [];
      const byId = new Map(Object.entries(names).map(([name, id]) => [id, name]));
      return [...block.querySelectorAll<HTMLElement>(':scope > .group-head:not(.tab-group-head), :scope > .item, :scope > .panes-row')].map((el) =>
        el.classList.contains('group-head') ? `[${el.querySelector('.name')?.textContent ?? ''}]${el.classList.contains('folded') ? ' folded' : ''}` : `  ${byId.get(el.dataset['id'] ?? '') ?? el.dataset['id']}`,
      );
    },
    [root, tab] as const,
  );
const stateFile = () => path.join(userData, 'state.json');
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'] });
/** Quits, lets `edit` change the state file's tray, and opens again. */
const reopenWith = async (edit: (group: Group) => void): Promise<void> => {
  await mozel.close();
  const saved = JSON.parse(readFileSync(stateFile(), 'utf8')) as { spaces: Array<{ groups: Group[] }> };
  edit(saved.spaces.flatMap((space) => space.groups).find((one) => one.tray === root)!);
  writeFileSync(stateFile(), JSON.stringify(saved));
  mozel = await launch();
  await expect(tray()).toBeVisible({ timeout: 20_000 });
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)');
  const box = await left().boundingBox();
  if (box) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: box.x + box.width, height: box.height } });
};

test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-day-folders-')));
  root = path.join(base, 'atlas');
  userData = path.join(base, 'profile');
  mkdirSync(root, { recursive: true });
  server = await startServer(Object.fromEntries(['older', 'notes', 'spec', 'pricing', 'front'].map((name) => [`/${name}`, `<!doctype html><title>${name[0]!.toUpperCase()}${name.slice(1)} page</title><body style="font:16px sans-serif"><h1>${name}</h1>`])));
  mozel = await launch();
  const space = (await snap()).activeSpaceId;
  const open = async (name: string): Promise<string> => ((await bridge('item:open-url', { input: `${server.url}/${name}`, background: true })) as { itemId: string }).itemId;
  // In the order they land in the tray: the list's order, the order each day draws them in.
  tab['older'] = await open('older');
  tab['sketch'] = ((await bridge('board:new')) as { itemId: string }).itemId;
  tab['notes'] = await open('notes');
  tab['spec'] = await open('spec');
  tab['plan'] = ((await bridge('board:new')) as { itemId: string }).itemId;
  tab['shell'] = ((await bridge('item:create', { kind: 'terminal', background: true })) as { itemId: string }).itemId;
  tab['pricing'] = await open('pricing');
  for (const name of ['older', 'sketch', 'notes', 'spec', 'plan', 'shell', 'pricing']) await bridge('tray:add', { itemId: tab[name], root, spaceId: space });
  // The tab in front stands outside the tray: no day is lit for it.
  tab['front'] = ((await bridge('item:open-url', { input: `${server.url}/front`, background: false })) as { itemId: string }).itemId;
  await expect.poll(inTray).toEqual(['older', 'sketch', 'notes', 'spec', 'plan', 'shell', 'pricing'].map((name) => tab[name]!).sort());
  // The day each landed: the older page and the sketch the day before yesterday, the notes yesterday, the rest today.
  const at = days();
  await reopenWith((group) => {
    group.landed = { ...group.landed, [tab['older']!]: at.before, [tab['sketch']!]: at.before + 60_000, [tab['notes']!]: at.yesterday };
    for (const name of ['spec', 'plan', 'shell', 'pricing']) group.landed[tab[name]!] = at.today;
  });
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await mozel?.close();
  await server?.close();
});

test('the days stand right under the project, each with what landed that day, a page, a board and a terminal side by side', async () => {
  const at = days();
  const before = dayName(at.before, Date.now());
  await expect.poll(trayRows, { timeout: 15_000 }).toEqual(['[Today]', '  spec', '  plan', '  shell', '  pricing', '[Yesterday]', '  notes', `[${before}] folded`]);
  // No folder per kind: the first row under the project's head is a day.
  const first = await tray().evaluate((block) => block.querySelector(':scope > .tab-group-head')?.nextElementSibling?.className ?? '');
  expect(first).toMatch(/\bptray-day\b/);
  await expect(tray().locator('.ptray-kind')).toHaveCount(0);
  await expect(tray().locator('.group-head .name', { hasText: /^(Browser|Board)$/ })).toHaveCount(0);
  // Each row wears its own kind's sign: the board's tile, the terminal's tile, the page's own icon.
  await expect(tray().locator(`.item[data-id="${tab['plan']}"] .kind.k-board`)).toHaveCount(1);
  await expect(tray().locator(`.item[data-id="${tab['shell']}"] .kind.k-terminal`)).toHaveCount(1);
  await expect(tray().locator(`.item[data-id="${tab['spec']}"] .kind`)).toHaveCount(0);
  // The rows of a day stand half a step further in than its head, every kind alike.
  const steps = await tray().evaluate((block) => {
    const x = (el: Element | null): number => Math.round(el?.getBoundingClientRect().left ?? -1);
    return [x(block.querySelector('.ptray-day')), ...['.item.in-day'].flatMap((sel) => [...block.querySelectorAll(sel)].map((el) => x(el)))];
  });
  expect(new Set(steps.slice(1)).size).toBe(1);
  expect(steps[1]! - steps[0]!).toBe(9);
  // The folded day opens by a press on its head, and shows its page and its board.
  await dayHead(at.before).locator('.name').click();
  await expect.poll(trayRows).toEqual(['[Today]', '  spec', '  plan', '  shell', '  pricing', '[Yesterday]', '  notes', `[${before}]`, '  older', '  sketch']);
  await mozel.chrome.mouse.move(700, 400);
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect.poll(() => mozel.chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await mozel.chrome.waitForTimeout(300);
    await shoot(`day-folders-${scheme}`);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
});

test('a day’s head lights when the tab in front is folded inside it', async () => {
  await bridge('item:activate', { itemId: tab['notes'] });
  await dayHead(days().yesterday).locator('.name').click();
  await expect(dayHead(days().yesterday)).toHaveClass(/\bfolded\b/);
  await expect(dayHead(days().yesterday)).toHaveClass(/\bholds-front\b/);
  await expect(dayHead(days().yesterday).locator('.chev')).toHaveAttribute('aria-expanded', 'false');
  await expect(dayHead(days().yesterday).locator('.chev')).toHaveAttribute('aria-label', /^Yesterday in atlas$/);
  await bridge('item:activate', { itemId: tab['front'] });
  await expect(dayHead(days().yesterday)).not.toHaveClass(/\bholds-front\b/);
});

test('a folded and an opened day stay so after a restart, kept by the day alone', async () => {
  const at = days();
  const before = dayName(at.before, Date.now());
  await reopenWith(() => undefined);
  await expect.poll(trayRows, { timeout: 15_000 }).toEqual(['[Today]', '  spec', '  plan', '  shell', '  pricing', '[Yesterday] folded', `[${before}]`, '  older', '  sketch']);
  expect((await trayGroup())?.dayFolds).toEqual({ [dayKey(at.yesterday)]: true, [dayKey(at.before)]: false });
});

test('a profile from when a tray had a Browser and a Board folder opens with one folder a day, folds merged, nothing lost', async () => {
  const at = days();
  const before = dayName(at.before, Date.now());
  const all = await inTray();
  const landed = (await trayGroup())?.landed;
  // As a tray of that time kept them: the folded Board, and its days by kind. The day before yesterday: the pages
  // opened by hand, the boards folded by hand (open: either was). Yesterday: its one kind folded (folded). Today: the
  // pages and the boards folded by hand, the terminal in the tray itself (open, as it was).
  await reopenWith((group) => {
    group.kindsFolded = ['board'];
    group.dayFolds = {
      [`browser:${dayKey(at.before)}`]: false,
      [`board:${dayKey(at.before)}`]: true,
      [`browser:${dayKey(at.yesterday)}`]: true,
      [`browser:${dayKey(at.today)}`]: true,
      [`board:${dayKey(at.today)}`]: true,
    };
  });
  const merged = ['[Today]', '  spec', '  plan', '  shell', '  pricing', '[Yesterday] folded', `[${before}]`, '  older', '  sketch'];
  await expect.poll(trayRows, { timeout: 15_000 }).toEqual(merged);
  expect((await trayGroup())?.dayFolds).toEqual({ [dayKey(at.before)]: false, [dayKey(at.yesterday)]: true });
  expect(await inTray()).toEqual(all);
  expect((await trayGroup())?.landed).toEqual(landed);
  // Opened again: the same, and the file keeps days only.
  await reopenWith(() => undefined);
  await expect.poll(trayRows, { timeout: 15_000 }).toEqual(merged);
  const saved = readFileSync(stateFile(), 'utf8');
  expect(saved).not.toMatch(/"(browser|board):\d{4}/);
  expect(saved).not.toContain('kindsFolded');
  expect(await inTray()).toEqual(all);
});

test('every word of the tray’s days at 4.5 : 1 or more, light and dark, wide and narrow', async () => {
  const { chrome } = mozel;
  await chrome.mouse.move(700, 400);
  const lowest: Record<string, WordsOnGlass> = {};
  for (const width of [320, 220]) {
    await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-w', `${w}px`), width);
    await expect.poll(async () => Math.round((await left().boundingBox())!.width), { timeout: 10_000 }).toBeLessThanOrEqual(width + 2);
    for (const scheme of ['light', 'dark'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
      await chrome.waitForTimeout(300);
      lowest[`${scheme} ${width}`] = await wordsOnGlass(chrome, `.sidebar:not(.sidebar-right) .ptray[data-tray="${root}"]`, BEHIND_GROUNDS[scheme]);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(5);
});
