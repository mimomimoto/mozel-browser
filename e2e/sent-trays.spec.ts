// What is sent to a project's conversation goes into that project's tray on the left: a page sent from its bar's Agent
// picker lands under the tray's Today, a board too, each row wearing the figure of the conversation it was
// sent to (a press opens it); sent again, nothing is made twice; taken out by hand, a later send leaves it where it is;
// quitting and opening keeps it all. One project and two conversations, threads of the stand-in for T3 Code's server
// (e2e/fixtures/t3-fake.mjs). Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { dayKey } from '../src/shared/trays.ts';
import { launchMozel, menuCommand, pairT3, settled, startServer, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let base = '';
let userData = '';
let root = '';
let pageId = '';
let docsId = '';
let boardId = '';
const LONG = 'みんなの銀行 — Open an account in minutes, with a title that runs far past the row';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** The conversations, by title: their tab and their thread. */
const conv: Record<string, { tabId: string; threadId: string }> = {};

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null; tray?: string; dayFolds?: Record<string, boolean> }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string; sent?: { threadId: string; title: string } | null; stayPut?: boolean }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const tray = () => left().locator(`.ptray[data-tray="${root}"]`);
const today = () => tray().locator(`.ptray-day[data-day="${dayKey(Date.now())}"]`);
const rowOf = (itemId: string) => left().locator(`.item[data-id="${itemId}"]`);
const mark = (itemId: string) => rowOf(itemId).locator('.sent-mark');
/** The tray (its project's root) that holds a tab, or null when it stands in none. */
const trayOf = async (itemId: string): Promise<string | null> => {
  const now = await snap();
  for (const space of now.spaces) {
    const group = space.groups.find((one) => one.id === space.groupOf[itemId]);
    if (group) return group.tray ?? `folder:${group.name}`;
  }
  return null;
};
/** The rows of the tray as the list draws them, top to bottom: a day's head by its name, a tab by its id. */
const trayRows = () =>
  mozel.chrome.evaluate((at) => {
    const block = document.querySelector(`.sidebar:not(.sidebar-right) .ptray[data-tray="${CSS.escape(at)}"]`);
    if (!block) return [];
    return [...block.querySelectorAll<HTMLElement>(':scope > .group-head:not(.tab-group-head), :scope > .item')].map((el) => (el.classList.contains('group-head') ? `[${el.querySelector('.name')?.textContent ?? ''}]` : `${el.classList.contains('in-day') ? '  ' : ''}${el.dataset['id'] ?? ''}`));
  }, root);
const pickerPage = (): Page => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
const pickerUp = () =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const view = win.contentView.children.find((one) => (one as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html'));
    return view?.getVisible() === true;
  });
/** Sends the tab in front to a conversation through its bar's Agent button and the picker's row for it. */
const sendFront = async (kind: 'web' | 'board', title: string): Promise<void> => {
  await mozel.chrome.locator(`.stage-bar .pane-header[data-kind="${kind}"] .agent-tool`).click();
  await expect.poll(pickerUp).toBe(true);
  const picker = pickerPage();
  await expect(picker.locator('.pk-card')).toBeVisible();
  await picker.locator('.pk-row', { has: picker.locator('.pk-t', { hasText: new RegExp(`^${title}$`) }) }).click();
  await expect.poll(pickerUp).toBe(false);
};
const front = async (itemId: string) => {
  await bridge('item:activate', { itemId });
  await expect.poll(async () => {
    const now = await snap();
    return now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId;
  }).toBe(itemId);
};
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)');
  const box = await left().boundingBox();
  if (box) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: box.x + box.width, height: box.height } });
};

test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-sent-trays-')));
  root = path.join(base, 'mozel');
  userData = path.join(base, 'profile');
  mkdirSync(root, { recursive: true });
  server = await startServer({
    '/bank': `<!doctype html><meta charset="utf-8"><title>${LONG}</title><body style="font:16px sans-serif"><h1>Bank</h1>`,
    '/docs': '<!doctype html><title>T3 docs</title><body style="font:16px sans-serif"><h1>Docs</h1>',
  });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'mozel', root });
  mozel = await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await pairT3(mozel, fake, [root]);
  for (const title of ['Build onboarding', 'Board AI']) {
    fake.nextAnswer('Ready.');
    const { taskId } = (await bridge('task:create', { prompt: 'Say Ready.', presetId: 'claude', cwd: root, isolation: 'local', title, start: { access: 'supervised' } })) as { taskId: string };
    await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; lastSaid: string }>).find((thread) => thread.id === taskId)?.lastSaid, { timeout: 30_000 }).toBe('Ready.');
  }
  for (const item of Object.values((await snap()).items)) if (item.kind === 'agent') conv[item.title] = { tabId: item.id, threadId: item.threadId! };
  expect(Object.keys(conv).sort()).toEqual(['Board AI', 'Build onboarding']);
  pageId = ((await bridge('item:open-url', { input: `${server.url}/bank`, background: false })) as { itemId: string }).itemId;
  await expect.poll(async () => (await snap()).items[pageId]?.title, { timeout: 15_000 }).toBe(LONG);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('the picker names the right sidebar’s rows only: a sub-agent nested under its lead is not offered', async () => {
  const leadThread = conv['Build onboarding']!.threadId.replace(/^t3-/, '');
  fake.subagentElsewhere(leadThread, { title: 'Look into the parser', status: 'completed' });
  await expect.poll(async () => Object.values((await snap()).items).some((item) => item.kind === 'agent' && item.title === 'Look into the parser'), { timeout: 15_000 }).toBe(true);
  await front(pageId);
  await mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"] .agent-tool').click();
  await expect.poll(pickerUp).toBe(true);
  const picker = pickerPage();
  await expect(picker.locator('.pk-card')).toBeVisible();
  expect(await picker.locator('.pk-t').allTextContents()).not.toContain('Look into the parser');
  expect((await picker.locator('.pk-t').allTextContents()).sort()).toEqual(['Board AI', 'Build onboarding']);
  // Each ball wears the colour its figure wears in the right sidebar, at rest too (never grey).
  const sidebarTone = await mozel.chrome.evaluate(() => {
    const row = [...document.querySelectorAll<HTMLElement>('.sidebar-right .item[data-id]')].find((el) => el.querySelector('.pball') && el.textContent?.includes('Build onboarding'));
    return row?.querySelector<HTMLElement>('.pball')?.dataset['tone'] ?? null;
  });
  expect(sidebarTone).not.toBe(null);
  const pickerTone = await picker.locator('.pk-row', { has: picker.locator('.pk-t', { hasText: /^Build onboarding$/ }) }).locator('.pball').first().getAttribute('data-tone');
  expect(pickerTone).toBe(sidebarTone);
  await picker.keyboard.press('Escape');
  await expect.poll(pickerUp).toBe(false);
});

test('a page sent to a project’s conversation moves into the project’s tray, under Today, wearing that conversation’s figure', async () => {
  expect(await trayOf(pageId)).toBe(null);
  await sendFront('web', 'Build onboarding');
  await expect(mozel.chrome.locator('.toast')).toHaveText(/^Sent to “Build onboarding”/);
  await expect.poll(() => trayOf(pageId)).toBe(root);
  await expect(today()).toBeVisible();
  await expect(today().locator('.name')).toHaveText('Today');
  // Right under the project: no folder per kind.
  await expect.poll(trayRows).toEqual(['[Today]', `  ${pageId}`]);
  await expect(rowOf(pageId)).toHaveClass(/\bin-day\b/);
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Build onboarding”. Open it');
  await expect(mark(pageId).locator('.sent-to')).toHaveText('Build onboarding');
  await expect(mark(pageId).locator('.pball')).toHaveCount(1);
  // The page stays in front.
  const now = await snap();
  expect(now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId).toBe(pageId);
});

test('a board sent to the other conversation lands under Today beside the page; a page put there by hand stands there with no mark', async () => {
  await menuCommand(mozel, 'New Board');
  await expect.poll(async () => Object.values((await snap()).items).find((one) => one.kind === 'board')?.id ?? '').not.toBe('');
  boardId = Object.values((await snap()).items).find((one) => one.kind === 'board')!.id;
  await expect(mozel.chrome.locator('.board .board-view')).toBeVisible();
  await sendFront('board', 'Board AI');
  await expect(mozel.chrome.locator('.toast')).toHaveText(/^Sent to “Board AI”/);
  await expect.poll(() => trayOf(boardId)).toBe(root);
  await expect(rowOf(boardId)).toHaveClass(/\bin-day\b/);
  await expect(mark(boardId)).toHaveAttribute('title', 'Sent to “Board AI”. Open it');
  // The second page of the preview: kept in the tray by hand (a drop on it), never sent.
  docsId = ((await bridge('item:open-url', { input: `${server.url}/docs`, background: true })) as { itemId: string }).itemId;
  await expect.poll(async () => (await snap()).items[docsId]?.title, { timeout: 15_000 }).toBe('T3 docs');
  const trayId = (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.tray === root)!.id;
  await bridge('group:add', { itemId: docsId, groupId: trayId });
  await expect.poll(trayRows).toEqual(['[Today]', `  ${pageId}`, `  ${boardId}`, `  ${docsId}`]);
  await expect(mark(docsId)).toHaveCount(0);
  await front(pageId);
  await mozel.chrome.mouse.move(700, 400);
  await shoot('sent-trays-01-both');
});

test('sent again, to either conversation, nothing is made twice: one tray, one row, the last conversation’s mark', async () => {
  await front(pageId);
  await sendFront('web', 'Build onboarding');
  await front(pageId);
  await sendFront('web', 'Board AI');
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Board AI”. Open it');
  const now = await snap();
  expect(now.spaces.flatMap((space) => space.groups).filter((group) => group.tray === root)).toHaveLength(1);
  expect(Object.values(now.items).filter((item) => item.kind === 'web' && item.title === LONG)).toHaveLength(1);
  await expect.poll(trayRows).toEqual(['[Today]', `  ${pageId}`, `  ${boardId}`, `  ${docsId}`]);
  // Back to the first, for the pictures.
  await front(pageId);
  await sendFront('web', 'Build onboarding');
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Build onboarding”. Open it');
});

test('a press on the mark opens the conversation it names', async () => {
  await mark(boardId).click();
  await expect.poll(async () => {
    const now = await snap();
    return now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId;
  }).toBe(conv['Board AI']!.tabId);
  // The board is still where it was.
  expect(await trayOf(boardId)).toBe(root);
});

test('a press on Today’s head folds it, the page and the board with it; again, they are back', async () => {
  await today().locator('.name').click();
  await expect(today()).toHaveClass(/\bfolded\b/);
  await expect(rowOf(boardId)).toHaveCount(0);
  await expect(rowOf(docsId)).toHaveCount(0);
  await expect(today().locator('.chev')).toHaveAttribute('aria-expanded', 'false');
  await today().locator('.chev').click();
  await expect(rowOf(boardId)).toBeVisible();
  await expect(rowOf(docsId)).toBeVisible();
});

test('taken out of the tray by hand, the page loses its mark; a later send leaves it where the user put it', async () => {
  // The drop among the loose tabs, as the list's drop sends it (`list:drop`, the one path every drop of a row takes).
  await bridge('list:drop', { kind: 'item', id: pageId, anchor: null, after: true, groupId: null, pinned: false });
  await expect.poll(() => trayOf(pageId)).toBe(null);
  await expect(mark(pageId)).toHaveCount(0);
  expect((await snap()).items[pageId]?.stayPut).toBe(true);
  await front(pageId);
  await sendFront('web', 'Board AI');
  await expect(mozel.chrome.locator('.toast')).toHaveText(/^Sent to “Board AI”/);
  // Given time to move, it does not: it says where it was sent, where the user put it.
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Board AI”. Open it');
  expect(await trayOf(pageId)).toBe(null);
  await expect.poll(trayRows).toEqual(['[Today]', `  ${boardId}`, `  ${docsId}`]);
  // Today folded, for the restart.
  await today().locator('.name').click();
  await expect(rowOf(boardId)).toHaveCount(0);
});

test('quit and open keeps the tray, the board under its folded day, the marks, and the page the user took out', async () => {
  test.setTimeout(240_000);
  await mozel.close();
  mozel = await launch();
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 20_000 }).toBe('connected');
  expect(await trayOf(boardId)).toBe(root);
  expect(await trayOf(docsId)).toBe(root);
  expect(await trayOf(pageId)).toBe(null);
  const now = await snap();
  expect(now.spaces.flatMap((space) => space.groups).find((group) => group.tray === root)?.dayFolds).toEqual({ [dayKey(Date.now())]: true });
  expect(now.items[boardId]?.sent?.threadId).toBe(conv['Board AI']!.threadId);
  expect(now.items[pageId]?.stayPut).toBe(true);
  await expect.poll(trayRows, { timeout: 15_000 }).toEqual(['[Today]']);
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Board AI”. Open it', { timeout: 15_000 });
  // Sent again after the restart, it still stays where the user put it.
  await front(pageId);
  await sendFront('web', 'Build onboarding');
  await expect(mark(pageId)).toHaveAttribute('title', 'Sent to “Build onboarding”. Open it');
  expect(await trayOf(pageId)).toBe(null);
});

test('the left sidebar with the tray’s day and the marks, light and dark, wide and narrow: every word at 4.5 : 1 or more', async () => {
  const { chrome } = mozel;
  // Today unfolded, and the long page back in the tray by hand (as it stood before it was taken out), for the pictures.
  await today().locator('.name').click();
  await expect(rowOf(boardId)).toBeVisible();
  const trayId = (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.tray === root)!.id;
  await bridge('list:drop', { kind: 'item', id: pageId, anchor: boardId, after: false, groupId: trayId, pinned: false });
  await expect.poll(trayRows).toEqual(['[Today]', `  ${pageId}`, `  ${boardId}`, `  ${docsId}`]);
  await front(docsId);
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
      // The page's title keeps room for its first words; the mark's name is whole, cut after words, or not shown (no stub),
      // and its figure always is. One line each.
      const sizes = await rowOf(pageId).evaluate((row) => {
        const name = row.querySelector<HTMLElement>('.sent-mark .sent-to')!;
        return {
          label: row.querySelector('.label')!.getBoundingClientRect().width,
          name: getComputedStyle(name).display === 'none' ? 0 : name.getBoundingClientRect().width,
          ball: row.querySelector('.sent-mark .pball')!.getBoundingClientRect().width,
          height: row.getBoundingClientRect().height,
        };
      });
      console.log(`${scheme} ${width}: ${JSON.stringify(sizes)}`);
      expect(sizes.label).toBeGreaterThanOrEqual(60);
      expect(sizes.name === 0 || sizes.name >= 40, `name ${sizes.name}`).toBe(true);
      expect(sizes.ball).toBe(12);
      expect(sizes.height).toBeLessThan(34);
      await shoot(`sent-trays-${scheme}-${width}`);
      lowest[`${scheme} ${width}`] = await wordsOnGlass(chrome, '.sidebar:not(.sidebar-right) .list', BEHIND_GROUNDS[scheme]);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(3);
});
