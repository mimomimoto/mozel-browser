// Every scrollable surface keeps its place across being hidden and shown, as a conversation does
// (scroll-kept-conversation.spec.ts): the sidebar's list of tabs, Settings, the dashboard and a terminal's scrollback,
// each read in the middle, then something opened over it or beside it and closed again. Each space's list of tabs is
// where it was left when the space comes back; the other cases held already and are kept by these tests.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { UiCommand } from '../src/shared/ipc.ts';
import { launchMozel, seededUserData, type App } from './helpers.ts';
import { expectKept, scrollToShare, settledPlace, type ScrollSurface } from './scroll-kept.ts';

let mozel: App;
let work = '';
let env: Record<string, string> = {};

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snap>;
const command = (name: UiCommand) =>
  mozel.app.evaluate(({ webContents }, command) => {
    const chrome = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/index.html'));
    chrome?.send('ui:command', { command });
  }, name);
const pause = (ms = 400) => mozel.chrome.waitForTimeout(ms);
const windowSize = (width: number, height: number) =>
  mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: w!, height: h! }), [width, height]);

const settingsOpenClose = async (): Promise<void> => {
  await command('toggle-settings');
  await expect(mozel.chrome.locator('.settings')).toBeVisible();
  await pause();
  await command('toggle-settings');
  await expect(mozel.chrome.locator('.settings')).toBeHidden();
};
const dashboardOpenClose = async (): Promise<void> => {
  await command('new-task');
  await expect(mozel.chrome.locator('.dash-layer')).toBeVisible();
  await pause();
  await command('show-stage');
  await expect(mozel.chrome.locator('.dash-layer')).toBeHidden();
};
const spaceAndBack = async (): Promise<void> => {
  const home = (await state()).activeSpaceId;
  await bridge('space:create', { name: 'Elsewhere' });
  await expect.poll(async () => (await state()).activeSpaceId).not.toBe(home);
  await pause();
  await bridge('space:activate', { spaceId: home });
  await expect.poll(async () => (await state()).activeSpaceId).toBe(home);
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-scroll-surfaces-')));
  work = path.join(base, 'work');
  const zdot = path.join(base, 'zdot');
  for (const dir of [work, zdot]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="sk> "', 'RPROMPT=""', 'unset HISTFILE', ''].join('\n'));
  env = { ZDOTDIR: zdot, SHELL: '/bin/zsh' };
  // Two hundred tabs, so that the sidebar's list scrolls well past one view.
  const profile = await seededUserData(['about:blank'], 200);
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env });
  await windowSize(1280, 760);
  await expect(mozel.chrome.locator('.sidebar .list .item')).not.toHaveCount(0);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

const LIST: ScrollSurface = { scroller: '.sidebar .list', items: '.item', key: 'data-id' };

for (const [what, away] of [
  ['Settings', settingsOpenClose],
  ['the dashboard', dashboardOpenClose],
  ['another space', spaceAndBack],
  [
    'the sidebar put away',
    async () => {
      await command('toggle-sidebar');
      await pause(600);
      await command('toggle-sidebar');
      await pause(600);
    },
  ],
] as const) {
  test(`the sidebar's tabs: ${what} and back`, async () => {
    const before = await scrollToShare(mozel.chrome, LIST, 0.5);
    expect(before.top).toBeGreaterThan(200);
    await away();
    expectKept(before, await settledPlace(mozel.chrome, LIST), `the sidebar's tabs, ${what}`);
  });
}

test('Settings: closed and opened again', async () => {
  const PAGE: ScrollSurface = { scroller: '.panel.settings', items: '.section-head, .setting-row' };
  await command('toggle-settings');
  await expect(mozel.chrome.locator('.settings')).toBeVisible();
  await pause(600);
  const before = await scrollToShare(mozel.chrome, PAGE, 0.5);
  expect(before.top).toBeGreaterThan(200);
  await command('toggle-settings');
  await expect(mozel.chrome.locator('.settings')).toBeHidden();
  await pause();
  await command('toggle-settings');
  await expect(mozel.chrome.locator('.settings')).toBeVisible();
  expectKept(before, await settledPlace(mozel.chrome, PAGE), 'Settings');
  await command('toggle-settings');
});

test('the dashboard: closed and opened again', async () => {
  const DASH: ScrollSurface = { scroller: '.dash', items: '.wg, .dash-block, section' };
  await windowSize(1280, 520);
  await command('new-task');
  await expect(mozel.chrome.locator('.dash-layer')).toBeVisible();
  await pause(800);
  const before = await scrollToShare(mozel.chrome, DASH, 0.6);
  expect(before.top, JSON.stringify(before)).toBeGreaterThan(40);
  await command('show-stage');
  await expect(mozel.chrome.locator('.dash-layer')).toBeHidden();
  await pause();
  await command('new-task');
  await expect(mozel.chrome.locator('.dash-layer')).toBeVisible();
  expectKept(before, await settledPlace(mozel.chrome, DASH), 'the dashboard');
  await command('show-stage');
  await windowSize(1280, 760);
});

// The terminal's own scrollback (Keep sessions off), and tmux's (on, the default), where the wheel scrolls tmux's history
// and its first row carries tmux's place, `[195/2969]`.
for (const keep of [false, true]) test(`a terminal's scrollback${keep ? ' inside tmux' : ''}: another tab, Settings and the dashboard, and back`, async () => {
  const settings = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...settings, persistSessions: keep } });
  const term = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: term });
  const rows = () => mozel.chrome.locator(`.pane[data-item="${term}"] .xterm-rows > div`);
  await expect.poll(async () => (await rows().allInnerTexts()).some((row) => row.startsWith('sk>')), { timeout: 60_000 }).toBe(true);
  await mozel.chrome.keyboard.type('seq 1 3000');
  await mozel.chrome.keyboard.press('Enter');
  await expect.poll(async () => (await rows().allInnerTexts()).some((row) => row.trim() === '3000'), { timeout: 30_000 }).toBe(true);
  // Up into the scrollback by the wheel, as a reader does.
  const box = (await mozel.chrome.locator(`.pane[data-item="${term}"] .xterm-screen`).boundingBox())!;
  await mozel.chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40; i += 1) await mozel.chrome.mouse.wheel(0, -1000);
  await pause(400);
  const firstRow = async () => String(parseInt((await rows().first().innerText()).trim(), 10));
  const viewportTop = () => mozel.chrome.evaluate((id) => Math.round(document.querySelector<HTMLElement>(`.pane[data-item="${id}"] .xterm-viewport`)?.scrollTop ?? -1), term);
  const before = { row: await firstRow(), top: await viewportTop() };
  expect(Number(before.row), JSON.stringify(before)).toBeLessThan(2900);
  for (const [what, away] of [
    [
      'another tab',
      async () => {
        await bridge('item:activate', { itemId: 'seed-3' });
        await pause();
        await bridge('item:activate', { itemId: term });
      },
    ],
    ['Settings', settingsOpenClose],
    ['the dashboard', dashboardOpenClose],
  ] as const) {
    await away();
    await expect(rows().first()).toBeVisible();
    await pause(500);
    const after = { row: await firstRow(), top: await viewportTop() };
    expect.soft(after, `a terminal, ${what}: before ${JSON.stringify(before)}`).toEqual(before);
    // The wheel goes on from there, not from the top of the scrollback.
    await mozel.chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await mozel.chrome.mouse.wheel(0, 100);
    await pause(300);
    const moved = Number(await firstRow());
    expect.soft(Math.abs(moved - Number(before.row)), `a terminal, ${what}: one turn of the wheel went from ${before.row} to ${moved}`).toBeLessThan(40);
    await mozel.chrome.mouse.wheel(0, -100);
    await pause(300);
    before.row = await firstRow();
    before.top = await viewportTop();
  }
});
