// The Git panel's width: its left edge is a grip, dragged with the pointer or moved by the arrow keys (a separator that
// says its value), kept by main in the shell's settings and given back after a restart; a double press gives the panel
// back the width the window gives it. The panel is opened from the menu here (no task in front: its empty state), as its
// width does not depend on what it shows. Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let profile = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const SIZE = [1600, 1000] as const;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const kept = async (): Promise<number | null> => ((await bridge('settings:get')) as { shell: { reviewWidth: number | null } }).shell.reviewWidth;
const drawer = () => mozel.chrome.locator('.drawer');
const grip = () => mozel.chrome.locator('.drawer > .gp-grip');
/** The drawer's width as laid out, read in one call (the page is redrawn as the width moves). */
const width = (): Promise<number> => mozel.chrome.evaluate(() => Math.round(document.querySelector('.drawer')!.getBoundingClientRect().width));
const sized = async (): Promise<void> => {
  await mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 32, width: w, height: h }), SIZE);
  await expect.poll(() => mozel.chrome.evaluate(() => window.innerWidth)).toBe(SIZE[0]);
};
const openPanel = async (): Promise<void> => {
  await menuCommand(mozel, 'Review the Task');
  await expect(mozel.chrome.locator('.task-review')).toBeVisible();
  await expect(grip()).toBeVisible();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  profile = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-git-panel-')));
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'] });
  await sized();
});

test.afterAll(async () => {
  await mozel?.close();
});

test('the grip on the panel’s left edge is a separator; dragged leftwards the panel grows, and main keeps the width', async () => {
  await openPanel();
  expect(await kept()).toBe(null);
  const before = await width();
  await expect(grip()).toHaveAttribute('role', 'separator');
  await expect(grip()).toHaveAttribute('aria-orientation', 'vertical');
  await expect(grip()).toHaveAttribute('aria-valuenow', String(before));
  await expect(grip()).toHaveAttribute('aria-valuemin', '320');
  // What is under the grip is the grip (not a part of the stage over it).
  const box = (await grip().boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  expect(await mozel.chrome.evaluate(([px, py]) => document.elementFromPoint(px, py)?.classList.contains('gp-grip') ?? false, [x, y] as const)).toBe(true);
  await mozel.chrome.mouse.move(x, y);
  await mozel.chrome.mouse.down();
  for (let step = 1; step <= 6; step += 1) await mozel.chrome.mouse.move(x - step * 20, y);
  await mozel.chrome.mouse.up();
  await expect.poll(width).toBe(before + 120);
  await expect.poll(kept).toBe(before + 120);
  await expect(grip()).toHaveAttribute('aria-valuenow', String(before + 120));
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, 'git-panel-01-wide.png') });
  // Rightwards, narrower; never under the least width.
  const at = (await grip().boundingBox())!;
  await mozel.chrome.mouse.move(at.x + at.width / 2, y);
  await mozel.chrome.mouse.down();
  for (let step = 1; step <= 10; step += 1) await mozel.chrome.mouse.move(at.x + at.width / 2 + step * 60, y);
  await mozel.chrome.mouse.up();
  await expect.poll(width).toBe(320);
  await expect.poll(kept).toBe(320);
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, 'git-panel-02-narrow.png') });
});

test('the arrow keys on the grip move the edge by 16 points (Shift: 64), Home and End go to the bounds; each is kept', async () => {
  await grip().focus();
  await expect(grip()).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(336);
  await expect(grip()).toHaveAttribute('aria-valuenow', '336');
  await expect.poll(kept).toBe(336);
  await mozel.chrome.keyboard.press('Shift+ArrowLeft');
  await expect.poll(width).toBe(400);
  await mozel.chrome.keyboard.press('ArrowRight');
  await expect.poll(width).toBe(384);
  await expect.poll(kept).toBe(384);
  await mozel.chrome.keyboard.press('Home');
  await expect.poll(width).toBe(320);
  // The widest the window gives: the stage keeps room for a page.
  await mozel.chrome.keyboard.press('End');
  const max = Number(await grip().getAttribute('aria-valuemax'));
  expect(max).toBeGreaterThan(400);
  await expect.poll(width).toBe(max);
  await expect.poll(kept).toBe(max);
  // The keyboard stayed on the grip, and nothing closed the panel.
  await expect(grip()).toBeFocused();
  await expect(drawer()).toBeVisible();
  await mozel.chrome.keyboard.press('Home');
  await mozel.chrome.keyboard.press('Shift+ArrowLeft');
  await mozel.chrome.keyboard.press('Shift+ArrowLeft');
  await expect.poll(width).toBe(448);
  await expect.poll(kept).toBe(448);
});

test('the width outlives a restart: the panel opens as wide as it was left; a double press gives back its own width', async () => {
  await mozel.close();
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'] });
  await sized();
  expect(await kept()).toBe(448);
  await openPanel();
  await expect.poll(width).toBe(448);
  await expect(grip()).toHaveAttribute('aria-valuenow', '448');
  // A double press: the width the window gives a review, and nothing kept.
  await grip().dblclick();
  await expect.poll(kept).toBe(null);
  await expect.poll(width).not.toBe(448);
  expect(mozel.errors()).toEqual([]);
});

test('while the edge is dragged, what the pane holds keeps its width and is laid out once at the end', async () => {
  // A terminal in front: its box fits its rows to its width, the work a drag did at every frame.
  await bridge('palette:run', { action: { kind: 'command', command: 'new-terminal' }, mode: 'new' });
  const held = () => mozel.chrome.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".pane[data-kind='terminal']")!;
    const child = pane.querySelector<HTMLElement>('.pane-body > :not(.pchat)')!;
    return { child: Math.round(child.getBoundingClientRect().width), body: Math.round(pane.querySelector<HTMLElement>('.pane-body')!.clientWidth) };
  });
  await expect(mozel.chrome.locator(".pane[data-kind='terminal']")).toBeVisible();
  await expect.poll(async () => (await held()).child).toBeGreaterThan(200);
  const before = await held();
  const box = (await grip().boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await mozel.chrome.mouse.move(x, y);
  await mozel.chrome.mouse.down();
  for (let step = 1; step <= 6; step += 1) await mozel.chrome.mouse.move(x - step * 20, y);
  await mozel.chrome.waitForTimeout(200);
  // Mid-drag: the pane is narrower, what it holds is not.
  const during = await held();
  expect(during.body).toBeLessThan(before.body);
  expect(during.child).toBe(before.child);
  await mozel.chrome.mouse.up();
  await expect.poll(async () => (await held()).child).toBeLessThan(before.child);
});
