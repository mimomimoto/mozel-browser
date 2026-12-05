// A conversation T3 Code holds, in a window of its own: opened from its menu, drawn there by the same component, written
// in there with the answer in both windows; opened again it is the same window; closing its tab closes it. The
// conversation is a thread of the stand-in for T3's server (e2e/fixtures/t3-fake.mjs), begun from Mozel.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a conversation opens in a window of its own from its menu, is written in there, hands its review back, and closes with its tab', async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-cvwin-')));
  const work = path.join(base, 'work');
  mkdirSync(work);
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  type Snap = { items: Record<string, { id: string; kind: string; title: string; threadId?: string }>; spaces: Array<{ groups: Array<{ root: string | null }> }> };
  fake.addProjectElsewhere({ title: 'work', root: work });
  await expect.poll(async () => ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).some((group) => group.root === work)).toBe(true);
  fake.nextAnswer('Ready.');
  const { taskId: threadId } = (await bridge('task:create', { prompt: 'Are you ready?', presetId: 'shell', cwd: work, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
  expect(threadId).toMatch(/^t3-/);
  const conv = chrome.locator('.pane.active .cv');
  await expect(conv).toBeVisible({ timeout: 30_000 });
  await expect(conv.locator('.cv-said', { hasText: /^Ready\.$/ })).toBeVisible({ timeout: 30_000 });
  const idle = () => expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === threadId)?.status, { timeout: 30_000 }).toBe('idle');
  await idle();
  const item = Object.values(((await bridge('state:get')) as Snap).items).find((one) => one.threadId === threadId)!;
  const windowsOf = () => mozel.app.windows().filter((page) => page.url().includes('/conversation.html'));
  const menu = async (where: Page, label: RegExp) => {
    await where.locator('.cv .cv-more-menu').first().click();
    await where.locator('.cv-menu .cv-menu-row', { has: where.locator('.cv-menu-label', { hasText: label }) }).click();
  };

  // Opened from its menu: a window of its own, titled as its tab, with the conversation as it stands.
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/conversation.html') });
  await menu(chrome, /^Open in New Window$/);
  const own = await opened;
  await expect(own.locator('.cvwin-title')).toHaveText(item.title, { timeout: 20_000 });
  await expect.poll(() => own.title()).toBe(item.title);
  const there = own.locator('.cvwin-body .cv');
  await expect(there).toBeVisible();
  await expect(there.locator('.cv-said', { hasText: /^Ready\.$/ })).toBeVisible();
  // It offers no window of its own again; the rest of T3's More is there.
  await there.locator('.cv-more-menu').click();
  await expect(own.locator('.cv-menu .cv-menu-label', { hasText: /^Save as Markdown…$/ })).toHaveCount(1);
  await expect(own.locator('.cv-menu .cv-menu-label', { hasText: /^Open T3 Code$/ })).toHaveCount(1);
  await expect(own.locator('.cv-menu .cv-menu-label', { hasText: /^Open in New Window$/ })).toHaveCount(0);
  await own.keyboard.press('Escape');

  // Written in there: T3 is sent the message, and the answer stands in both windows.
  const field = there.locator('.cv-input');
  fake.nextAnswer('From the window.');
  await field.fill('Say it from the window');
  await field.press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'message.dispatch').at(-1)?.['text']).toBe('Say it from the window');
  await expect(there.locator('.cv-said', { hasText: /^From the window\.$/ })).toBeVisible({ timeout: 30_000 });
  await expect(conv.locator('.cv-said', { hasText: /^From the window\.$/ })).toBeVisible({ timeout: 30_000 });
  await idle();
  // And the other way round.
  fake.nextAnswer('From the tab.');
  await conv.locator('.cv-input').fill('Say it from the tab');
  await conv.locator('.cv-input').press('Enter');
  await expect(there.locator('.cv-said', { hasText: /^From the tab\.$/ })).toBeVisible({ timeout: 30_000 });
  await idle();

  // Asked again from the tab: the same window, not a second one.
  await menu(chrome, /^Open in New Window$/);
  await expect.poll(() => windowsOf().length).toBe(1);

  // Closing its tab closes its window (and settles the thread in T3, as closing a row does).
  const closed = own.waitForEvent('close');
  await bridge('item:close', { itemId: item.id });
  await closed;
  expect(windowsOf()).toHaveLength(0);
  await expect.poll(() => fake.commands.find((one) => one['type'] === 'thread.settle')?.['threadId']).toBe(threadId.slice(3));
});
