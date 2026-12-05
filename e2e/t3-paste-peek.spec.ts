// A paste shown shortened opens where it stands: beside the field before it is sent, and in the user's message after,
// its words are a press that opens what was pasted in a box twelve of its lines high, which scrolls by itself and never
// the transcript past it. A press of the pointer leaves the keyboard in the field and reveals the box softly; a key
// opens it at once; Escape and the press close it. Against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs), on
// a thread it holds. Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX } from '../src/shared/material.ts';
import { launchMozel, menuCommand, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const chip = () => conv().locator('.cv-pics .cv-paste-words');
const fieldBox = () => conv().locator('.cv-pics > .cv-peek');
const sentChip = () => conv().locator('.cv-you-paste').last();
const sentBox = () => conv().locator('.cv-you-pastes > .cv-peek').last();
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 30_000 }).toBe('idle');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const mainWindow = (width: number, height = 900) =>
  mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 32, width: w, height: h }), [width, height] as const);
/** Pastes `text` into the field as the clipboard would; true when the field took it itself. */
const paste = (text: string) =>
  mozel.chrome.evaluate((words) => {
    const data = new DataTransfer();
    data.setData('text/plain', words);
    return document.querySelector('.pane.active .cv-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
/** Where the keyboard is: the field, a paste's press, a box, or something else. */
const keyboardAt = () =>
  mozel.chrome.evaluate(() => {
    const el = document.activeElement;
    return el?.classList.contains('cv-input') ? 'field' : el?.classList.contains('cv-peek-words') ? 'press' : el?.classList.contains('cv-peek') ? 'box' : (el?.tagName ?? 'none');
  });
/** What a box is: its height, the twelve lines of its own type with its padding, how far its words reach, and the page's own reach. */
const measure = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const boxes = document.querySelectorAll<HTMLElement>(sel);
    const box = boxes[boxes.length - 1]!;
    const style = getComputedStyle(box);
    const twelve = 12 * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    return { height: box.getBoundingClientRect().height, twelve, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight, scrollWidth: box.scrollWidth, clientWidth: box.clientWidth, font: style.fontFamily, white: style.whiteSpace, pageWide: document.documentElement.scrollWidth - document.documentElement.clientWidth, animations: box.getAnimations().length };
  }, selector);
const scrolls = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const boxes = document.querySelectorAll<HTMLElement>(sel);
    const box = boxes[boxes.length - 1]!;
    return { box: box.scrollTop, transcript: document.querySelector<HTMLElement>('.pane.active .cv-scroll')!.scrollTop };
  }, selector);
/** The pointer over the middle of an element. */
const over = async (selector: string): Promise<void> => {
  const r = await mozel.chrome.evaluate((sel) => {
    const boxes = document.querySelectorAll<HTMLElement>(sel);
    const rect = boxes[boxes.length - 1]!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, selector);
  await mozel.chrome.mouse.move(r.x, r.y);
};

// The tight cases at once: ten thousand lines, tabs, Japanese, and one line far longer than any box.
const LONG_LINE = `${'長い行'.repeat(40)}${'x'.repeat(1600)}`;
const BIG = ['First\tline\twith tabs', '日本語の行：貼り付けた内容', LONG_LINE, ...Array.from({ length: 9997 }, (_, i) => `${i + 4}`)].join('\n');
let a = '';
let b = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-paste-peek-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  await idle(a);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('beside the field: a press opens the paste in a box of twelve lines that scrolls by itself, and the field keeps the keyboard', async () => {
  await mainWindow(1280);
  await field().click();
  expect(await paste(BIG)).toBe(false);
  await expect(chip()).toHaveText('Pasted · 10,000 lines');
  await expect(chip()).toHaveAttribute('aria-expanded', 'false');
  await expect(fieldBox()).toBeHidden();
  await shoot('paste-peek-field-closed');
  // A press of the pointer: open, softly (a reveal under way), and the keyboard is still in the field.
  await chip().click();
  await expect(chip()).toHaveAttribute('aria-expanded', 'true');
  await expect(fieldBox()).toBeVisible();
  expect((await measure('.pane.active .cv-pics > .cv-peek')).animations).toBe(1);
  expect(await keyboardAt()).toBe('field');
  await expect.poll(async () => (await measure('.pane.active .cv-pics > .cv-peek')).animations).toBe(0);
  const box = await measure('.pane.active .cv-pics > .cv-peek');
  // Twelve of its own lines high, whatever it holds; the rest scrolls inside it; its lines keep their tabs and break inside it.
  expect(Math.abs(box.height - box.twelve)).toBeLessThan(1);
  expect(box.twelve).toBeGreaterThan(200);
  expect(box.twelve).toBeLessThan(280);
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight * 100);
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  expect(box.pageWide).toBe(0);
  expect(box.white).toBe('pre-wrap');
  expect(await fieldBox().evaluate((el) => el.textContent)).toBe(BIG);
  await shoot('paste-peek-field-open');
  // The wheel over the box moves the box; at its end, the wheel goes no further than it.
  await over('.pane.active .cv-pics > .cv-peek');
  const before = await scrolls('.pane.active .cv-pics > .cv-peek');
  await mozel.chrome.mouse.wheel(0, 600);
  await expect.poll(async () => (await scrolls('.pane.active .cv-pics > .cv-peek')).box).toBeGreaterThan(0);
  await fieldBox().evaluate((el) => (el.scrollTop = el.scrollHeight));
  await mozel.chrome.mouse.wheel(0, -1);
  await mozel.chrome.mouse.wheel(0, 2000);
  await mozel.chrome.waitForTimeout(400);
  expect((await scrolls('.pane.active .cv-pics > .cv-peek')).transcript).toBe(before.transcript);
  // Typed meanwhile, the words go into the field.
  await mozel.chrome.keyboard.type('Typed.');
  await expect(field()).toHaveValue('Typed.');
  // Escape in the field closes the box, and the field keeps the keyboard.
  await field().press('Escape');
  await expect(chip()).toHaveAttribute('aria-expanded', 'false');
  await expect(fieldBox()).toBeHidden();
  expect(await keyboardAt()).toBe('field');
});

test('beside the field: a key opens and closes it at once; the cross still takes it out; one paste is open at a time', async () => {
  await chip().focus();
  await chip().press('Enter');
  await expect(fieldBox()).toBeVisible();
  expect((await measure('.pane.active .cv-pics > .cv-peek')).animations).toBe(0);
  expect(await keyboardAt()).toBe('press');
  await chip().press(' ');
  await expect(fieldBox()).toBeHidden();
  await chip().press('Enter');
  // From inside the box, Escape closes it and gives the keyboard back to its press.
  await fieldBox().focus();
  await fieldBox().press('Escape');
  await expect(fieldBox()).toBeHidden();
  expect(await keyboardAt()).toBe('press');
  // A second paste: opening it closes the first.
  await field().focus();
  expect(await paste(Array.from({ length: 40 }, (_, i) => `second ${i}`).join('\n'))).toBe(false);
  await expect(chip()).toHaveText(['Pasted · 10,000 lines', 'Pasted · 40 lines']);
  await chip().first().click();
  await chip().last().click();
  await expect(chip().first()).toHaveAttribute('aria-expanded', 'false');
  await expect(chip().last()).toHaveAttribute('aria-expanded', 'true');
  await expect(conv().locator('.cv-pics > .cv-peek:visible')).toHaveCount(1);
  await expect(conv().locator('.cv-pics > .cv-peek:visible')).toHaveText(/^second 0\n/);
  // Open, its cross takes it out: the box goes with it, and the other paste is still there, closed.
  await conv().locator('.cv-paste').last().getByTitle('Take it out').click();
  await expect(chip()).toHaveText(['Pasted · 10,000 lines']);
  await expect(conv().locator('.cv-pics > .cv-peek:visible')).toHaveCount(0);
  await expect(chip()).toHaveAttribute('aria-expanded', 'false');
  // Under Reduce Motion a press of the pointer opens it at once too.
  await mozel.chrome.emulateMedia({ reducedMotion: 'reduce' });
  await chip().click();
  await expect(fieldBox()).toBeVisible();
  expect((await measure('.pane.active .cv-pics > .cv-peek')).animations).toBe(0);
  await chip().click();
  await expect(fieldBox()).toBeHidden();
  await mozel.chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

test('in the sent message: the paste is a chip under the words, and its press opens the same box there', async () => {
  test.setTimeout(90_000);
  await field().fill('Typed.');
  await field().press('Enter');
  await expect.poll(() => (dispatches().at(-1)?.['text'] as string | undefined)?.startsWith('Typed.\n\n```\nFirst\tline')).toBe(true);
  await idle(a);
  await expect(conv().locator('.cv-pics .cv-paste')).toHaveCount(0);
  const you = conv().locator('.cv-you').last();
  await expect(you.locator('.cv-you-text')).toHaveText('Typed.');
  await expect(sentChip()).toHaveText('Pasted · 10,000 lines');
  await expect(sentChip()).toHaveAttribute('aria-expanded', 'false');
  // Nothing of the paste is laid out while it is closed.
  expect(await sentBox().evaluate((el) => el.textContent)).toBe('');
  await sentChip().scrollIntoViewIfNeeded();
  await shoot('paste-peek-sent-closed');
  await sentChip().click();
  await expect(sentBox()).toBeVisible();
  await expect.poll(async () => (await measure('.pane.active .cv-you-pastes > .cv-peek')).animations).toBe(0);
  const box = await measure('.pane.active .cv-you-pastes > .cv-peek');
  expect(Math.abs(box.height - box.twelve)).toBeLessThan(1);
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight * 100);
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  expect(box.pageWide).toBe(0);
  expect(await sentBox().evaluate((el) => el.textContent)).toBe(BIG);
  await sentBox().scrollIntoViewIfNeeded();
  await shoot('paste-peek-sent-open');
  // The wheel over the box moves the box, and at its end not the transcript.
  await over('.pane.active .cv-you-pastes > .cv-peek');
  await mozel.chrome.mouse.wheel(0, 600);
  await expect.poll(async () => (await scrolls('.pane.active .cv-you-pastes > .cv-peek')).box).toBeGreaterThan(0);
  await sentBox().evaluate((el) => (el.scrollTop = el.scrollHeight));
  await mozel.chrome.waitForTimeout(200);
  const before = await scrolls('.pane.active .cv-you-pastes > .cv-peek');
  await mozel.chrome.mouse.wheel(0, 2000);
  await mozel.chrome.waitForTimeout(400);
  expect((await scrolls('.pane.active .cv-you-pastes > .cv-peek')).transcript).toBe(before.transcript);
  // The press, and Escape from the press or the box, close it; a key opens it at once.
  await sentChip().click();
  await expect(sentBox()).toBeHidden();
  await sentChip().focus();
  await sentChip().press('Enter');
  await expect(sentBox()).toBeVisible();
  expect((await measure('.pane.active .cv-you-pastes > .cv-peek')).animations).toBe(0);
  await sentChip().press('Escape');
  await expect(sentBox()).toBeHidden();
  expect(await keyboardAt()).toBe('press');
  // The page stays where it was: Escape went no further than the box (no panel closed, no conversation left).
  await expect(conv()).toBeVisible();
});

test('the boxes at the narrowest and the widest conversation, by night and by day, keep their words readable on the glass', async () => {
  test.setTimeout(180_000);
  const { chrome } = mozel;
  const lowest: Record<string, WordsOnGlass> = {};
  const items = [(await itemOf(a))!, (await itemOf(b))!];
  // The narrowest: two conversations side by side in the narrowest window; the widest: one alone in a window of 2400 px.
  for (const [name, width] of [['narrow', 1010], ['wide', 2400]] as const) {
    if (name === 'narrow') {
      await bridge('item:activate', { itemId: items[0] });
      await bridge('layout:set', { kind: 'columns', itemIds: items });
      await expect(mozel.chrome.locator('.pane')).toHaveCount(2);
    } else {
      const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; splits: Array<{ id: string }> }> };
      await bridge('split:dissolve', { splitId: snap.spaces.find((space) => space.id === snap.activeSpaceId)!.splits[0]!.id });
      await expect(mozel.chrome.locator('.pane')).toHaveCount(1);
      await bridge('item:activate', { itemId: items[0] });
    }
    await mainWindow(width, 900);
    await expect(sentChip()).toBeVisible();
    await expect.poll(async () => (await measure('.pane.active .cv-you-pastes > .cv-peek')).pageWide).toBe(0);
    await sentChip().click();
    await expect(sentBox()).toBeVisible();
    await field().focus();
    expect(await paste(BIG)).toBe(false);
    await chip().click();
    await expect(fieldBox()).toBeVisible();
    await chrome.waitForTimeout(500);
    console.log(`${name}: ${JSON.stringify(await chrome.evaluate(() => Object.fromEntries(['.pane.active', '.pane.active .cv-you-pastes > .cv-peek', '.pane.active .cv-pics > .cv-peek'].map((sel) => [sel, ((r) => `${Math.round(r.width)} x ${r.height.toFixed(1)}`)([...document.querySelectorAll(sel)].at(-1)!.getBoundingClientRect())]))))}`);
    for (const scheme of ['dark', 'light'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      // The sent message's chip and box both in sight, between the pane's bar and the field.
      await conv().locator('.cv-you-pastes').last().evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await chrome.mouse.move(2, 450);
      await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length), { timeout: 15_000 }).toBeLessThanOrEqual(1);
      await chrome.waitForTimeout(300);
      for (const selector of ['.cv-pics > .cv-peek', '.cv-you-pastes > .cv-peek'] as const) {
        const box = await measure(`.pane.active ${selector}`);
        expect(Math.abs(box.height - box.twelve), `${name} ${scheme} ${selector}`).toBeLessThan(1);
        expect(box.scrollWidth, `${name} ${scheme} ${selector}`).toBeLessThanOrEqual(box.clientWidth);
        expect(box.pageWide).toBe(0);
      }
      await shoot(`paste-peek-${name}-${scheme}`);
      for (const through of [DEFAULT_MATERIAL.through, THROUGH_MAX]) {
        await bridge('settings:set', { material: { through } });
        await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
        await chrome.waitForTimeout(400);
        for (const selector of ['.cv-pics > .cv-peek', '.cv-you-pastes > .cv-peek', '.cv-pics .cv-paste', '.cv-you-paste']) lowest[`${name} ${scheme} ${through} ${selector}`] = await wordsOnGlass(chrome, `.pane.active ${selector}`, BEHIND_GROUNDS[scheme]);
      }
      await bridge('settings:set', { material: { through: DEFAULT_MATERIAL.through } });
    }
    await sentChip().click();
    await conv().locator('.cv-pics .cv-paste').getByTitle('Take it out').click();
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, [Number(low.low.toFixed(2)), low.lines]])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(0);
});
