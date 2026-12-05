// A page's own conversation as a thread of T3 Code's (docs/decisions/0015-engine-to-t3.md), against the stand-in for
// T3's server (e2e/fixtures/t3-fake.mjs): opened, the thread stands idle in T3's "No
// project", tagged mozel:page, with the page's title; the first question carries the page as T3's SnapShot (its picture,
// the page's text as the window's text) and names it; a second question on the same page carries nothing more; the
// selection goes with any question; closing the tab settles the thread in T3 (one that asked nothing is deleted).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PAGE_CHAT_INSTRUCTIONS } from '../src/shared/page-chat.ts';
import { launchMozel, startServer, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Web = { id: string; kind: string; url: string; title: string; pageChat?: { threadId: string; open: boolean; about: string } | null };
const item = async (itemId: string) => ((await bridge('state:get')) as { items: Record<string, Web> }).items[itemId];
const panel = () => mozel.chrome.locator('.pane[data-kind="web"] .pchat:not([hidden])');
const field = () => panel().locator('.cv-input');
const loaded = (url: string) => expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().some((c) => c.getURL() === address && !c.isLoading()), url), { timeout: 15_000 }).toBe(true);
const open = async (url: string): Promise<string> => {
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await loaded(url);
  return itemId;
};
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
/** The one record of Mozel's context a message carried (T3's `context.records`). */
type Told = { version: number; contextId: string; kind: string; label: string; payload: { text: string } };
const told = (sent: Record<string, unknown>): Told => {
  const records = (sent['context'] as { version: number; records: Told[] } | undefined)?.records ?? [];
  expect(records).toHaveLength(1);
  return records[0]!;
};
const uploads = () => fake.commands.filter((one) => one['type'] === 'persistChatAttachments');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const articleOf = (title: string, word: string, more = '') =>
  `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;font:16px Georgia,serif"><article style="max-width:640px;margin:40px auto;padding:0 24px"><h1>${title}</h1>${Array.from(
    { length: 8 },
    (_, n) => `<p>Paragraph ${n + 1} of ${title.toLowerCase()}: the long walk from the harbour to the hill takes the better part of a morning, and the word to remember here is ${word}, which this paragraph says once.</p>`,
  ).join('')}${more}</article></body></html>`;
let article = '';
let articleTab = '';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-pchat-t3-')));
  server = await startServer({
    '/article': articleOf('The Long Article', 'MARMALADE-17', '<p id="pick">The sentence to select is about quinces and pears.</p>'),
    '/other': articleOf('The Other Page', 'QUINCE-42'),
    '/blank': '<!doctype html><title>Asked nothing</title><body><p>Nothing is asked here.</p></body>',
  });
  article = `${server.url}/article`;
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  articleTab = await open(article);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('opened, the page’s conversation is an idle thread in T3’s "No project", named after the page and tagged mozel:page', async () => {
  expect(fake.scratch()).toBe(null);
  const { threadId } = (await bridge('pagechat:open', { itemId: articleTab })) as { threadId: string };
  expect(threadId).toMatch(/^t3-/);
  const scratch = fake.scratch()!;
  const launched = launches().at(-1)!;
  expect(launched['projectId']).toBe(scratch.projectId);
  expect(launched['title']).toBe('The Long Article');
  expect(launched['generateTitle']).toBe(false);
  expect(launched['runtimeMode']).toBe('approval-required');
  expect(launched['initialMessage']).toBeUndefined();
  await expect.poll(() => fake.shellOf(threadId.slice(3))?.thread['tags']).toEqual(['mozel:page']);
  await expect(panel()).toBeVisible();
  await expect(field()).toBeVisible();
  expect((await item(articleTab))?.pageChat).toEqual({ threadId, open: true, about: '' });
  await shoot('pchat-t3-open');
});

test('the first question carries the page as T3’s SnapShot (picture, title, text) and names it; the second carries nothing more', async () => {
  await field().fill('What is the word to remember?');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(1);
  const sent = dispatches()[0]!;
  // The words go as typed, after a link that names the page; the page's words ride as T3's structured context.
  const record = told(sent);
  expect(sent['text']).toBe(`[Page “The Long Article”](t3-context://v1/mozel-page/${record.contextId})\n\nWhat is the word to remember?`);
  expect(record.kind).toBe('mozel-page');
  const text = record.payload.text;
  expect(text.startsWith(PAGE_CHAT_INSTRUCTIONS)).toBe(true);
  expect(text).toContain(`About: The Long Article — ${article}`);
  expect((sent['attachments'] as unknown[]).length).toBe(1);
  const kept = uploads().at(-1)!;
  const picture = (kept['attachments'] as Array<Record<string, unknown>>)[0]!;
  expect(picture['name']).toBe('page.jpg');
  expect(picture['mimeType']).toBe('image/jpeg');
  expect(picture['dataUrl']).toMatch(/^data:image\/jpeg;base64,/);
  // T3's SnapShot source: the app's name, the page's title, its readable text as the window's text.
  const source = picture['source'] as Record<string, unknown>;
  expect(source['kind']).toBe('snap-shot');
  expect(source['appName']).toBe('Mozel');
  expect(source['windowTitle']).toBe('The Long Article');
  expect(source['accessibleText']).toContain('the word to remember here is MARMALADE-17');
  expect((await item(articleTab))?.pageChat?.about).toBe(article);
  await expect(panel().locator('.cv-said').last()).toBeVisible({ timeout: 30_000 });
  // The user's bubble shows what was typed, nothing of the page.
  await expect(panel().locator('.cv-you-text')).toHaveText(['What is the word to remember?']);
  await shoot('pchat-t3-asked');
  // The same page again: the words alone.
  await field().fill('And again?');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(2);
  expect(dispatches()[1]!['text']).toBe('And again?');
  expect((dispatches()[1]!['attachments'] as unknown[]).length).toBe(0);
});

test('the words selected on the page go with a question, fenced as the page’s own; the page itself is not sent again', async () => {
  const page = mozel.app.windows().find((one) => one.url() === article)!;
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#pick')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await field().fill('Explain the selection.');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(3);
  expect(dispatches()[2]!['text']).toMatch(/\)\n\nExplain the selection\.$/);
  const text = told(dispatches()[2]!).payload.text;
  expect(text).toContain('The words the user selected on the page');
  expect(text).toContain('The sentence to select is about quinces and pears.');
  expect(text).not.toContain('About:');
  expect(text).not.toContain(PAGE_CHAT_INSTRUCTIONS);
  expect((dispatches()[2]!['attachments'] as unknown[]).length).toBe(0);
  await expect(panel().locator('.cv-you-text').last()).toHaveText('Explain the selection.', { timeout: 30_000 });
  await page.evaluate(() => getSelection()!.removeAllRanges());
});

test('closing the tab settles the thread in T3; a page conversation that asked nothing is deleted there', async () => {
  const threadId = (await item(articleTab))!.pageChat!.threadId;
  await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === threadId)?.status, { timeout: 30_000 }).toBe('idle');
  await bridge('item:close', { itemId: articleTab });
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.settle').map((one) => one['threadId']), { timeout: 20_000 }).toContain(threadId.slice(3));
  expect(fake.shellOf(threadId.slice(3))?.thread['settledOverride']).toBe('settled');
  // Opened and never asked: nothing to keep, T3's Delete.
  const blank = await open(`${server.url}/blank`);
  const { threadId: silent } = (await bridge('pagechat:open', { itemId: blank })) as { threadId: string };
  await expect.poll(() => fake.shellOf(silent.slice(3))).not.toBe(null);
  await bridge('item:close', { itemId: blank });
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.delete').map((one) => one['threadId'])).toContain(silent.slice(3));
  await expect.poll(() => fake.shellOf(silent.slice(3))).toBe(null);
});
