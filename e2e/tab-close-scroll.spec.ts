// A tab closed with its × in the left sidebar leaves the list where it was scrolled: the rows below the closed one move
// up into its place and nothing else moves. The × keeps the keyboard after the press, and Chromium put the scroller back
// at its top when that button was taken out with the rows drawn anew (the list jumped to its first tab). Closed while it
// is in front, closed inside a folder, and closed from the menu, the same.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, seededUserData, type App } from './helpers.ts';

let mozel: App;

const LIST = '.sidebar .list';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Ninety tabs, so that the list scrolls well past one view; twelve of them in a plain folder of the user's.
  const profile = await seededUserData(['about:blank'], 90);
  const file = path.join(profile, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as { spaces: Array<{ groups: unknown[]; groupOf: Record<string, string> }> };
  state.spaces[0]!.groups = [{ id: 'g-plain', name: 'Reading', collapsed: false, favoriteId: null, root: null }];
  for (let i = 40; i < 52; i += 1) state.spaces[0]!.groupOf[`seed-${i}`] = 'g-plain';
  writeFileSync(file, JSON.stringify(state));
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'] });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1280, height: 760 }));
  await expect(mozel.chrome.locator(`${LIST} .item`)).toHaveCount(90);
  await expect(mozel.chrome.locator(`${LIST} .tab-group[data-group="g-plain"] .item`)).toHaveCount(12);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

/** The list's top once it has stopped moving: no row glides any more and two reads agree. */
async function settledTop(): Promise<number> {
  let last = -1;
  for (let i = 0; i < 40; i += 1) {
    await mozel.chrome.waitForTimeout(100);
    const now = await mozel.chrome.evaluate((selector) => {
      const list = document.querySelector<HTMLElement>(selector)!;
      return list.getAnimations({ subtree: true }).some((one) => one.playState === 'running') ? -1 : Math.round(list.scrollTop);
    }, LIST);
    if (now !== -1 && now === last) return now;
    last = now;
  }
  throw new Error('the list did not settle');
}

/**
 * Scrolls the list so that the row stands a few rows above the bottom of the view (its place read from the layout, not
 * from where it is painted), and returns the list's top, the row's height, the id of the row after it and the middle
 * of its × (shown while the pointer is on the row).
 */
async function bringNearBottom(id: string): Promise<{ top: number; rowHeight: number; next: string; x: number; y: number }> {
  await mozel.chrome.mouse.move(900, 400);
  await mozel.chrome.evaluate(
    ([selector, wanted]) => {
      const list = document.querySelector<HTMLElement>(selector)!;
      const row = list.querySelector<HTMLElement>(`.item[data-id="${wanted}"]`)!;
      let top = 0;
      for (let el: HTMLElement | null = row; el && el !== list; el = el.offsetParent instanceof HTMLElement ? el.offsetParent : null) top += el.offsetTop;
      list.scrollTop = top + row.offsetHeight * 4 - list.clientHeight;
    },
    [LIST, id] as const,
  );
  const top = await settledTop();
  expect(top).toBeGreaterThan(600);
  // On the row first, so that its × shows; then the × is read where it now stands, all in one go.
  const rowBox = await mozel.chrome.evaluate(([selector, wanted]) => {
    const r = document.querySelector<HTMLElement>(`${selector} .item[data-id="${wanted}"]`)!.getBoundingClientRect();
    return { x: r.left + r.width / 3, y: r.top + r.height / 2 };
  }, [LIST, id] as const);
  await mozel.chrome.mouse.move(rowBox.x, rowBox.y, { steps: 4 });
  await mozel.chrome.waitForTimeout(250);
  const at = await mozel.chrome.evaluate(([selector, wanted]) => {
    const list = document.querySelector<HTMLElement>(selector)!;
    const rows = [...list.querySelectorAll<HTMLElement>('.item[data-id]')];
    const index = rows.findIndex((one) => one.dataset['id'] === wanted);
    const close = rows[index]!.querySelector<HTMLElement>(':scope .close')!.getBoundingClientRect();
    return { rowHeight: rows[index]!.offsetHeight, next: rows[index + 1]!.dataset['id']!, x: close.left + close.width / 2, y: close.top + close.height / 2 };
  }, [LIST, id] as const);
  // The × is what lies there: the press goes to it.
  expect(await mozel.chrome.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.close') !== null, [at.x, at.y] as const)).toBe(true);
  return { top, ...at };
}

/** Presses the × with the real pointer, and checks that the list stayed and the next row came up under the pointer. */
async function closeWithX(id: string): Promise<void> {
  const before = await bringNearBottom(id);
  await mozel.chrome.mouse.move(before.x, before.y, { steps: 3 });
  await mozel.chrome.mouse.down();
  await mozel.chrome.mouse.up();
  await expect(mozel.chrome.locator(`${LIST} .item[data-id="${id}"]`)).toHaveCount(0);
  const after = await settledTop();
  expect(Math.abs(after - before.top), `the list stood at ${before.top} and stands at ${after} after ${id} was closed`).toBeLessThanOrEqual(before.rowHeight);
  const under = await mozel.chrome.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest<HTMLElement>('.item')?.dataset['id'] ?? null, [before.x, before.y] as const);
  expect(under).toBe(before.next);
}

const frontOf = (): Promise<string | null> => mozel.chrome.evaluate(() => document.querySelector<HTMLElement>('.sidebar .list .item.active')?.dataset['id'] ?? null);

test('a tab behind, closed with its × near the bottom of the list', async () => {
  expect(await frontOf()).toBe('seed-0');
  await closeWithX('seed-80');
  expect(await frontOf()).toBe('seed-0');
});

test('the tab in front, closed with its ×', async () => {
  // Brought to the front with the pointer, where it stands near the bottom of the view.
  const near = await bringNearBottom('seed-75');
  await mozel.chrome.mouse.move(near.x - 120, near.y, { steps: 3 });
  await mozel.chrome.mouse.down();
  await mozel.chrome.mouse.up();
  await expect.poll(frontOf).toBe('seed-75');
  await closeWithX('seed-75');
});

test('a tab inside a folder, closed with its ×', async () => {
  await closeWithX('seed-48');
});

test('the tab in front, closed from the menu', async () => {
  const near = await bringNearBottom('seed-70');
  await mozel.chrome.mouse.move(near.x - 120, near.y, { steps: 3 });
  await mozel.chrome.mouse.down();
  await mozel.chrome.mouse.up();
  await expect.poll(frontOf).toBe('seed-70');
  await mozel.chrome.mouse.move(900, 400);
  const before = await settledTop();
  await menuCommand(mozel, 'Close Tab');
  await expect(mozel.chrome.locator(`${LIST} .item[data-id="seed-70"]`)).toHaveCount(0);
  const after = await settledTop();
  expect(Math.abs(after - before), `the list stood at ${before} and stands at ${after}`).toBeLessThanOrEqual(near.rowHeight);
});
