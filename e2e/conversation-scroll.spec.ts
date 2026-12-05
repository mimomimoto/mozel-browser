// A conversation keeps its place when another tab comes to the front and it comes back: read at its end, it is at its
// end again; read in the middle, it is at that line again (not at its oldest part). Against the stand-in for T3's
// server (e2e/fixtures/t3-fake.mjs).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let a = '';
let b = '';

type Snap = { items: Record<string, { id: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
/** Where the active conversation stands: its top, and how far its end is below the view. */
const place = () =>
  mozel.chrome.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.pane.active .cv .cv-scroll')!;
    return { top: Math.round(el.scrollTop), below: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight), height: el.scrollHeight };
  });
/** To the other conversation and back, by their rows, as a person does. */
const away = async (): Promise<void> => {
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(b))!}"]`).click();
  await expect.poll(async () => (await bridge('state:get')) as { spaces: Array<{ activeItemId: string }> }).toBeTruthy();
  await expect(conv()).toBeVisible();
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a))!}"]`).click();
  await expect(conv()).toBeVisible();
  // Two frames for whatever puts it back, then a moment for anything that would move it after.
  await mozel.chrome.waitForTimeout(400);
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-cv-scroll-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  // A long answer in a, so that it scrolls well past one view.
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a))!}"]`).click();
  await expect(conv()).toBeVisible();
  fake.nextAnswer(Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of a long answer that runs on.`).join('\n\n'));
  await conv().locator('.cv-input').fill('Write a long answer');
  await conv().locator('.cv-input').press('Enter');
  await expect(conv().locator('.cv-turn').last()).toContainText('Line 120 of a long answer', { timeout: 30_000 });
  await expect.poll(async () => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === a)?.status, { timeout: 20_000 }).toBe('idle');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('read at its end, it is at its end again after another conversation was in front', async () => {
  await expect.poll(async () => (await place()).below).toBeLessThan(48);
  const before = await place();
  expect(before.height).toBeGreaterThan(3000);
  await away();
  expect(await place()).toMatchObject({ below: expect.any(Number) });
  expect((await place()).below, JSON.stringify(await place())).toBeLessThan(48);
});

test('read in the middle, it is at that line again after another conversation was in front', async () => {
  await mozel.chrome.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.pane.active .cv .cv-scroll')!;
    el.scrollTop = Math.round(el.scrollHeight / 2);
  });
  await mozel.chrome.waitForTimeout(300);
  const before = await place();
  expect(before.below).toBeGreaterThan(400);
  await away();
  const after = await place();
  expect(Math.abs(after.top - before.top), `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`).toBeLessThanOrEqual(4);
});
