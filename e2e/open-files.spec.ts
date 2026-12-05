// Files a conversation names, opened in Mozel itself: a whole path written as plain words is
// pressable; pressed, a Markdown file opens as its rendering, a film plays in a tab and can be sought (it is served in
// parts), data files open in a tab; all with no network. A PDF still opens in the app the Mac has for it. Against the
// stand-in for T3's server.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let dir = '';
const a = () => `t3-${fake.threadIds.a}`;

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { id: string; kind: string; url?: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const frontUrl = async (): Promise<string> => {
  const now = await snap();
  const id = now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId;
  return (id && now.items[id]?.url) || '';
};
/** What the tab in front shows, asked of its own page. */
const shown = (script: string, file: string) =>
  mozel.app.evaluate(async ({ webContents }, [code, name]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith('mozel-page:') && one.getURL().endsWith(`/${name}`));
    return page ? ((await page.executeJavaScript(code)) as unknown) : null;
  }, [script, file] as const);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const pathLink = (name: string) => conv().locator('.cv-path', { hasText: name });
/** Back to the conversation, whose tab another page took the front from. */
const backToChat = async (): Promise<void> => {
  await bridge('item:activate', { itemId: (await itemOf(a()))! });
  await expect(conv()).toBeVisible();
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-open-files-')));
  dir = path.join(base, 'made');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'notes.md'), '# Plan\n\n- **one**\n- two\n\n<script>document.title = "ran"</script>\n');
  writeFileSync(path.join(dir, 'data.json'), '{"a": 1}\n');
  // A film of two seconds (ffmpeg's test pattern).
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x90:rate=10', '-pix_fmt', 'yuv420p', path.join(dir, 'clip.mp4')]);
  // A PDF made by the system's own print filter from two lines of text.
  writeFileSync(path.join(dir, 'paper.txt'), 'Hello from a PDF\nSecond line\n');
  writeFileSync(path.join(dir, 'paper.pdf'), execFileSync('/usr/sbin/cupsfilter', [path.join(dir, 'paper.txt')], { stdio: ['ignore', 'pipe', 'ignore'] }));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await itemOf(a())) !== null).toBe(true);
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a()))!}"]`).click();
  // An answer that names them as plain words, one of them inside a Japanese sentence.
  fake.nextAnswer(`Here they are.\n\nThe film is at ${path.join(dir, 'clip.mp4')}\n\n構成表: ${path.join(dir, 'notes.md')}\n\nAlso ${path.join(dir, 'paper.pdf')} and ${path.join(dir, 'data.json')}.`);
  await conv().locator('.cv-input').fill('Where are the files?');
  await conv().locator('.cv-input').press('Enter');
  await expect.poll(async () => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === a())?.status, { timeout: 30_000 }).toBe('idle');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a whole path written as plain words can be pressed, and says it opens in Mozel', async () => {
  for (const name of ['clip.mp4', 'notes.md', 'data.json']) {
    await expect(pathLink(name)).toHaveCount(1);
    await expect(pathLink(name)).toHaveAttribute('title', /opens in Mozel, with no network/);
  }
  await expect(pathLink('paper.pdf')).toHaveCount(1);
});

test('a Markdown file opens as its rendering, and nothing in it runs', async () => {
  await pathLink('notes.md').click();
  await expect.poll(frontUrl).toMatch(/^mozel-page:\/\/[0-9a-f]{32}\/notes\.md$/);
  await expect.poll(() => shown('document.querySelector("h1")?.textContent ?? ""', 'notes.md')).toBe('Plan');
  expect(await shown('document.querySelector("li strong")?.textContent ?? ""', 'notes.md')).toBe('one');
  expect(await shown('document.title', 'notes.md')).toBe('notes.md');
  expect(await shown('document.querySelectorAll("script").length', 'notes.md')).toBe(0);
});

test('a film plays in a tab and can be sought (it is served in parts)', async () => {
  await backToChat();
  await pathLink('clip.mp4').click();
  await expect.poll(frontUrl).toMatch(/\/clip\.mp4$/);
  await expect.poll(() => shown('(document.querySelector("video")?.duration ?? 0) > 1.5', 'clip.mp4')).toBe(true);
  expect(await shown('new Promise((ok) => { const v = document.querySelector("video"); v.addEventListener("seeked", () => ok(Math.round(v.currentTime)), { once: true }); v.currentTime = 1.5; })', 'clip.mp4')).toBeGreaterThanOrEqual(1);
});

test('a data file opens in a tab of its own; a PDF opens in the app the Mac has for it (not yet in Mozel)', async () => {
  await backToChat();
  await pathLink('data.json').click();
  await expect.poll(frontUrl).toMatch(/\/data\.json$/);
  await expect.poll(() => shown('document.querySelector("pre")?.textContent ?? ""', 'data.json')).toContain('"a": 1');
  await backToChat();
  await expect(pathLink('paper.pdf')).toHaveAttribute('title', /opens in the app your Mac has for it$/);
});
