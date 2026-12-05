// The window's size. The projects' sidebar at the right takes 280 pt from the stage, so a first run opens a window of
// 1560 × 820 (within the screen's work area), and no window can be made narrower than 1000 (the stage between the two
// sidebars is then 440 pt). A window the last run left is brought back as it was; one smaller than the minimum grows to
// it where it stood.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App | null = null;
type Area = { x: number; y: number; width: number; height: number };
type Seen = { bounds: Area; least: number[]; area: Area; stage: number };
const seen = async (app: App): Promise<Seen> => {
  const window = await app.app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    return { bounds: win.getBounds(), least: win.getMinimumSize(), area: screen.getDisplayMatching(win.getBounds()).workArea };
  });
  const stage = await app.chrome.evaluate(() => Math.round(document.querySelector('.stage')!.getBoundingClientRect().width));
  return { ...window, stage };
};
/** The windows the profile keeps for the next start, with the first one's place changed to `bounds`. */
const keepWindowAt = (userData: string, bounds: Area): void => {
  const file = path.join(userData, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as { windows: Array<{ bounds: Area | null }> };
  expect(state.windows.length).toBeGreaterThan(0);
  state.windows[0]!.bounds = bounds;
  writeFileSync(file, JSON.stringify(state));
};

test.afterEach(async () => {
  await mozel?.close();
  mozel = null;
});

test('a first run opens a window as wide as the stage was beside one sidebar plus the right one, within the screen; none can be narrower than 1000; a remembered window comes back as it was, a small one grown to the least', async () => {
  test.setTimeout(120_000);
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  const userData = mozel.userData;
  const first = await seen(mozel);
  // 1560 × 820, or the screen's work area where that is smaller (a 14-inch MacBook Pro: 1512 wide).
  expect(first.bounds.width).toBe(Math.min(1560, first.area.width));
  expect(first.bounds.height).toBe(Math.min(820, first.area.height));
  expect(first.least).toEqual([Math.min(1000, first.area.width), Math.min(480, first.area.height)]);
  // Asked to be smaller than the minimum, the window stays at the minimum: the stage between the two sidebars is 440 pt.
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setSize(700, 400));
  await expect.poll(async () => (await seen(mozel!)).bounds.width).toBe(1000);
  const least = await seen(mozel);
  expect([least.bounds.width, least.bounds.height]).toEqual([1000, 480]);
  expect(least.stage).toBe(440);
  await mozel.close();

  // An older minimum window (720 × 480), kept by an earlier run: it grows to 1000 where it stood.
  const { area } = first;
  const small = { x: area.x + 100, y: area.y + 60, width: 720, height: 480 };
  keepWindowAt(userData, small);
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'] });
  expect((await seen(mozel)).bounds).toEqual({ ...small, width: 1000 });
  await mozel.close();

  // An older default window (1280 × 820), kept: it comes back as it was, not grown to the new default.
  const kept = { x: area.x + 40, y: area.y + 20, width: 1280, height: 820 };
  keepWindowAt(userData, kept);
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'] });
  expect((await seen(mozel)).bounds).toEqual(kept);
});
