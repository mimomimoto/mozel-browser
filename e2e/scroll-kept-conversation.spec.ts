// A conversation keeps its place whatever was opened over it or beside it and closed again: Settings, History, the
// downloads, the palette, the dashboard, a project page, another tab, another space, a split, the sidebars, a quick
// chat, a narrower window, a window of its own. Read at its end it is at its end again (also after turns came while it
// was out of sight); read in the middle, the same turn stands at the same height. Against the stand-in for T3's server
// (e2e/fixtures/t3-fake.mjs), with a long conversation: answers with code, and runs of calls folded under their heading.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { UiCommand } from '../src/shared/ipc.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { expectKept, scrollToShare, settledPlace, type ScrollSurface } from './scroll-kept.ts';

let mozel: App;
let fake: FakeT3;
let a = '';
let b = '';
let itemA = '';
let itemB = '';

type Snap = { items: Record<string, { id: string; threadId?: string }>; spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string }>; groupOf: Record<string, string> }>; activeSpaceId: string };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snap>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const idle = (id: string) => expect.poll(async () => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === id)?.status, { timeout: 30_000 }).toBe('idle');
const conv = () => mozel.chrome.locator(`.pane .cv:has(.cv-turn)`).first();
const SURFACE: ScrollSurface = { scroller: `.pane[data-item] .cv .cv-scroll`, items: '.cv-turn', key: 'data-turn' };
const surfaceOf = (itemId: string): ScrollSurface => ({ ...SURFACE, scroller: `.pane[data-item="${itemId}"] .cv .cv-scroll` });
/** A command of the chrome page, as its menu item or key sends it. */
const command = (name: UiCommand) =>
  mozel.app.evaluate(({ webContents }, command) => {
    const chrome = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/index.html'));
    chrome?.send('ui:command', { command });
  }, name);
const front = async (itemId: string) => {
  await bridge('item:activate', { itemId });
  await expect(mozel.chrome.locator(`.pane[data-item="${itemId}"]`)).toBeVisible();
};
const pause = (ms = 400) => mozel.chrome.waitForTimeout(ms);

/** Opens and closes something with the conversation in front, read in the middle and then at its end. */
const kept = async (what: string, away: () => Promise<void>, ends = true): Promise<void> => {
  await front(itemA);
  const surface = surfaceOf(itemA);
  for (const share of ends ? [0.45, 1] : [0.45]) {
    const before = await scrollToShare(mozel.chrome, surface, share);
    await away();
    await expect(mozel.chrome.locator(surface.scroller)).toBeVisible();
    const after = await settledPlace(mozel.chrome, surface);
    expectKept(before, after, `${what} (${share === 1 ? 'at its end' : 'in the middle'})`);
  }
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(400_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-scroll-kept-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 2 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.setSize(1280, 860));
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  itemA = (await itemOf(a))!;
  itemB = (await itemOf(b))!;
  await front(itemA);
  await expect(conv()).toBeVisible();
  // A long conversation: answers of many paragraphs with code in them, and runs of calls (the recorded command run).
  for (let round = 0; round < 8; round += 1) {
    const input = mozel.chrome.locator(`.pane[data-item="${itemA}"] .cv-input`);
    if (round % 3 === 2) {
      await input.fill(`Run the command again, round ${round + 1}`);
    } else {
      const paragraphs = Array.from({ length: 40 }, (_, i) => (i % 10 === 5 ? `\`\`\`ts\nconst round${round}line${i} = ${i};\nconsole.log(round${round}line${i});\n\`\`\`` : `Round ${round + 1}, line ${i + 1} of a long answer that runs on and on.`));
      fake.nextAnswer(paragraphs.join('\n\n'));
      await input.fill(`Write a long answer, round ${round + 1}`);
    }
    await input.press('Enter');
    await idle(a);
  }
  await expect.poll(async () => (await settledPlace(mozel.chrome, surfaceOf(itemA))).height, { timeout: 20_000 }).toBeGreaterThan(8_000);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('another tab and back', async () => {
  await kept('another tab', async () => {
    await front(itemB);
    await pause();
    await front(itemA);
  });
});

test('Settings opened and closed', async () => {
  await kept('Settings', async () => {
    await command('toggle-settings');
    await expect(mozel.chrome.locator('.settings')).toBeVisible();
    await pause();
    await command('toggle-settings');
    await expect(mozel.chrome.locator('.settings')).toBeHidden();
  });
});

test('History opened and closed beside it', async () => {
  await kept('History', async () => {
    await command('toggle-history');
    await expect(mozel.chrome.locator('.history')).toBeVisible();
    await pause();
    await command('toggle-history');
    await expect(mozel.chrome.locator('.history')).toBeHidden();
  });
});

test('the downloads unfolded in the sidebar', async () => {
  await kept('the downloads', async () => {
    await command('show-downloads');
    await pause();
  });
});

test('the palette opened and closed', async () => {
  await kept('the palette', async () => {
    await bridge('palette:show', { mode: 'new' });
    await pause();
    await bridge('palette:close');
  });
});

test('the dashboard opened and closed', async () => {
  await kept('the dashboard', async () => {
    await command('new-task');
    await expect(mozel.chrome.locator('.dash-layer')).toBeVisible();
    await pause();
    await command('show-stage');
    await expect(mozel.chrome.locator('.dash-layer')).toBeHidden();
  });
});

test('a project page and back', async () => {
  const snap = await state();
  const space = snap.spaces.find((one) => one.groupOf[itemA]) ?? snap.spaces[0]!;
  const groupId = space.groupOf[itemA] ?? space.groups[0]!.id;
  await kept('a project page', async () => {
    await bridge('project:page', { groupId, page: 'home' });
    await expect(mozel.chrome.locator('.pane.active .pj-home')).toBeVisible();
    await pause();
    await front(itemA);
  });
});

test('a project page keeps its own place behind another tab', async () => {
  const snap = await state();
  const space = snap.spaces.find((one) => one.groupOf[itemA]) ?? snap.spaces[0]!;
  const groupId = space.groupOf[itemA] ?? space.groups[0]!.id;
  const size = (height: number) => mozel.app.evaluate(({ BrowserWindow }, height) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.setSize(1280, height), height);
  // A low window, so that the overview scrolls.
  await size(420);
  await bridge('project:page', { groupId, page: 'home' });
  await expect(mozel.chrome.locator('.pane.active .pj-home')).toBeVisible();
  await pause(600);
  const surface: ScrollSurface = { scroller: '.pane.active .pj', items: '.pj-row, .pj-shelf-head' };
  const before = await scrollToShare(mozel.chrome, surface, 0.7);
  expect(before.top, JSON.stringify(before)).toBeGreaterThan(40);
  const now = await state();
  const pageItem = now.spaces.find((one) => one.id === now.activeSpaceId)!.activeItemId!;
  await front(itemB);
  await pause();
  await front(pageItem);
  expectKept(before, await settledPlace(mozel.chrome, surface), 'a project page behind another tab');
  await size(860);
});

test('another space and back', async () => {
  const home = (await state()).activeSpaceId;
  await kept('another space', async () => {
    await bridge('space:create', { name: 'Elsewhere' });
    await expect.poll(async () => (await state()).activeSpaceId).not.toBe(home);
    await pause();
    await bridge('space:activate', { spaceId: home });
    await expect.poll(async () => (await state()).activeSpaceId).toBe(home);
  });
});

test('a split and back to one pane', async () => {
  await kept('a split', async () => {
    await bridge('layout:set', { kind: 'columns', itemIds: [itemA, itemB] });
    await expect(mozel.chrome.locator('.pane')).toHaveCount(2);
    await pause();
    await bridge('layout:set', { kind: 'single', itemIds: [itemA] });
    await expect(mozel.chrome.locator('.pane')).toHaveCount(1);
  });
});

test('the left sidebar put away and back', async () => {
  await kept('the left sidebar', async () => {
    await command('toggle-sidebar');
    await pause(600);
    await command('toggle-sidebar');
    await pause(600);
  });
});

test('the right sidebar, its Inbox and back', async () => {
  await kept('the Inbox', async () => {
    await command('show-projects');
    const right = mozel.chrome.locator('.sidebar-right');
    await right.getByRole('tab', { name: /^Inbox/ }).click();
    await pause();
    await right.getByRole('tab', { name: 'Projects', exact: true }).click();
    await command('hide-projects');
    await pause(600);
  });
});

test('a quick chat and back', async () => {
  await kept('a quick chat', async () => {
    await command('new-quick-chat');
    await expect(mozel.chrome.locator('.pane.active .cv-draft')).toBeVisible();
    await pause();
    await front(itemA);
  });
});

test('a narrower window and back', async () => {
  const size = (width: number) => mozel.app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.setSize(width, 860), width);
  await kept('a narrower window', async () => {
    await size(900);
    await pause(600);
    await size(1280);
    await pause(600);
  });
});

test('a window of its own and back', async () => {
  await kept('a window of its own', async () => {
    const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/conversation.html') });
    await bridge('conversation:window', { itemId: itemA });
    const own = await opened;
    await expect(own.locator('.cvwin-body .cv')).toBeVisible();
    await pause();
    await own.close();
    await pause();
  });
});

test('turns that came while another tab was in front: still at its end', async () => {
  await front(itemA);
  const surface = surfaceOf(itemA);
  await scrollToShare(mozel.chrome, surface, 1);
  const input = mozel.chrome.locator(`.pane[data-item="${itemA}"] .cv-input`);
  fake.nextAnswer(Array.from({ length: 30 }, (_, i) => `Late line ${i + 1}, written while nobody looked.`).join('\n\n'));
  await input.fill('One more long answer');
  await input.press('Enter');
  await front(itemB);
  await idle(a);
  await front(itemA);
  const after = await settledPlace(mozel.chrome, surface);
  expect(after.below, JSON.stringify(after)).toBeLessThanOrEqual(8);
  await expect(mozel.chrome.locator(`.pane[data-item="${itemA}"] .cv-turn`).last()).toContainText('Late line 30');
});
