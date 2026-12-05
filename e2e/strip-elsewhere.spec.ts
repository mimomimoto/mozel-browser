// A turn that ends while the user is on another page and needs the user (a question in words, a request, a question
// card): the strip under the stage must rise for it. On the T3 Code stand-in.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let a = '';
let page = '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 20_000 }).toBe('idle');
const strip = () => mozel.chrome.locator('.threadbar');
const conv = () => mozel.chrome.locator('.pane.active .cv');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Elsewhere</title><h1>Another page</h1>' });
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-strip-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 400 });
  a = `t3-${fake.threadIds.a}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null).toBe(true);
  await mozel.chrome.keyboard.press('Escape');
  page = ((await bridge('item:open-url', { input: `${server.url}/`, background: true })) as { itemId: string }).itemId;
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('sent from the conversation, answered with a question in words while another page is in front: the strip rises with it', async () => {
  await bridge('item:activate', { itemId: (await itemOf(a))! });
  await expect(conv()).toBeVisible();
  await idle(a);
  fake.nextAnswer('Two ways to go. Which one should I take?');
  await conv().locator('.cv-input').fill('Look into it');
  await conv().locator('.cv-input').press('Enter');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 10_000 }).not.toBe('idle');
  // Off to another page while it works.
  await bridge('item:activate', { itemId: page });
  await expect(conv()).toHaveCount(0);
  await idle(a);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toContainText('Which one should I take?');
  await strip().locator('.reply').fill('The first.');
  await strip().locator('.reply').press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await idle(a);
});

test('a question card (a request) while another page is in front: the strip rises and offers to answer it', async () => {
  await bridge('item:activate', { itemId: page });
  void fake.questionWaits(fake.threadIds.a, 'Ask me while I am away');
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.line')).toContainText(/\?/);
});

test('a page that covers the window (Settings) is in front: the strip rises above it, where it can be pressed', async () => {
  // The question of the test before is still asked: answer it first, from the strip.
  await idle(a).catch(() => undefined);
  await menuCommand(mozel, 'Settings…');
  await expect(mozel.chrome.locator('.settings-nav')).toBeVisible();
  fake.nextAnswer('Done there. Shall I go on with the next file?');
  void fake.otherClientSends(fake.threadIds.a, 'Next step', 'Done there. Shall I go on with the next file?');
  await expect(strip()).toHaveClass(/open/, { timeout: 20_000 });
  await expect(strip()).toBeVisible();
  const box = (await strip().boundingBox())!;
  const top = await mozel.chrome.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.threadbar') !== null, [box.x + box.width / 2, box.y + box.height / 2] as const);
  expect(top, 'the strip is the top thing at its middle').toBe(true);
});


test('T3’s own app has the conversation open and reads the turn as it ends: the strip still rises in Mozel, and stays', async () => {
  // Out of the way: what the tests before left asked or open.
  if (await strip().locator('.reply').isVisible()) {
    await strip().locator('.reply').fill('Fine.');
    await strip().locator('.reply').press('Enter');
  }
  await mozel.chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/open/, { timeout: 20_000 });
  await bridge('item:activate', { itemId: page });
  await idle(a);
  void fake.otherClientSends(fake.threadIds.a, 'Check the build', 'It failed twice. Should I retry or stop here?');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 10_000 }).not.toBe('idle');
  await idle(a);
  // T3's app shows it: visited, read in T3, and T3 tells every client that follows the thread (thread.visit-recorded).
  fake.visitElsewhere(fake.threadIds.a);
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.unseen, { timeout: 15_000 }).toBe(false);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await mozel.chrome.waitForTimeout(1500);
  await expect(strip()).toHaveClass(/open/);
  await expect(strip().locator('.line')).toContainText('Should I retry or stop here?');
});

test('the strip shows what was said last as words to read: a link by its label, no Markdown marks, one line', async () => {
  // The strip shows the agent's last words as plain text, not raw Markdown (`[pull request](https://…)`).
  if (await strip().locator('.reply').isVisible()) {
    await strip().locator('.reply').fill('Fine.');
    await strip().locator('.reply').press('Enter');
  }
  await mozel.chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/open/, { timeout: 20_000 });
  await bridge('item:activate', { itemId: page });
  await idle(a);
  const said = '## Done\n\nI pushed the branch.\n\n- Opened the **draft** [pull request](https://example.com/pr/12) for `fix/strip`.';
  void fake.otherClientSends(fake.threadIds.a, 'Open the PR', said);
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 10_000 }).not.toBe('idle');
  await idle(a);
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.line')).toHaveText('Opened the draft pull request for fix/strip.');
  // One line, cut with an ellipsis where it does not fit.
  expect(await strip().locator('.line').evaluate((el) => [getComputedStyle(el).whiteSpace, getComputedStyle(el).textOverflow])).toEqual(['nowrap', 'ellipsis']);
});

test('an address written bare before Japanese words in an answer is a link to the address alone, and opens it', async () => {
  // A bare address followed directly by Japanese text must link to the address alone.
  if (await strip().locator('.reply').isVisible()) {
    await strip().locator('.reply').fill('Fine.');
    await strip().locator('.reply').press('Enter');
  }
  await mozel.chrome.keyboard.press('Escape');
  await bridge('item:activate', { itemId: (await itemOf(a))! });
  await expect(conv()).toBeVisible();
  await idle(a);
  const address = `${server.url}/`;
  void fake.otherClientSends(fake.threadIds.a, 'Where is it?', `**見るページ:** ${address}（先頭の「8案を見る」から開けます）`);
  const link = conv().locator('a', { hasText: server.url });
  await expect(link).toHaveCount(1, { timeout: 15_000 });
  await expect(link).toHaveText(address);
  await expect(link).toHaveAttribute('title', address);
  await idle(a);
  await link.click();
  await expect.poll(async () => Object.values(((await bridge('state:get')) as { items: Record<string, { kind: string; url?: string }> }).items).filter((item) => item.kind === 'web' && item.url?.startsWith(server.url)).map((item) => item.url)).toContain(address);
  const urls = Object.values(((await bridge('state:get')) as { items: Record<string, { kind: string; url?: string }> }).items).filter((item) => item.kind === 'web').map((item) => item.url ?? '');
  expect(urls.filter((url) => url.includes('%EF%BC%88') || url.includes('（'))).toEqual([]);
});
