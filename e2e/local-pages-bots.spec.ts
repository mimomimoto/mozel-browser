// A bot's links to local pages: a bot's Home Chat works in the bot's home, which is no project; a page it
// names in a repository Mozel shows (Orca's project) opens in Mozel under that project's tray on the left, and a page
// outside every project is refused in words and shown in Finder (the stand-in's log). Against Orca's stand-in.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
let base = '';
let repo = '';
let outside = '';
let botId = '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const conv = () => mozel.chrome.locator('.pane.active .cv');
const said = () => conv().locator('.cv-turn').last().locator('.cv-said');
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; tray?: string }>; groupOf: Record<string, string> }>; items: Record<string, { id: string; url?: string; title?: string }> };
const front = async () => {
  const now = (await bridge('state:get')) as Snap;
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  const item = space.activeItemId ? now.items[space.activeItemId] : undefined;
  const group = item ? space.groups.find((one) => one.id === space.groupOf[item.id]) : undefined;
  return { url: item?.url ?? '', title: item?.title ?? '', tray: group?.tray ?? null };
};

test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-local-bots-')));
  repo = path.join(base, 'repo');
  outside = path.join(base, 'outside');
  for (const dir of [path.join(repo, 'out'), outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(repo, 'out', 'report.html'), '<!doctype html><title>Bot report</title><h1>Bot report</h1>');
  writeFileSync(path.join(outside, 'stray.html'), '<!doctype html><title>Stray</title><h1>Stray</h1>');
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), projectRoot: repo, delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200', MOZEL_OPEN_PATH_LOG: path.join(base, 'opened.log') } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  botId = fake.bots.make('Scout', { model: 'claude-haiku-5-5' });
  // A bot's row opens its Home Chat itself; its Settings are behind its ⚙ (e2e/orca-bots-settings.spec.ts).
  await right().locator(`.item.obt-bot[data-bot="${botId}"]`).click();
  await expect(conv()).toBeVisible();
  fake.nextRun({ kind: 'answer', text: `I wrote the report: ${path.join(repo, 'out', 'report.html')}\n\nAn old one: ${path.join(outside, 'stray.html')}` });
  await conv().locator('.cv-input').fill('Where is the report?');
  await conv().locator('.cv-input').press('Enter');
  await expect(said().locator('.cv-path')).toHaveCount(2, { timeout: 30_000 });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a page a bot names in a repository Mozel shows opens in Mozel, under that project’s tray on the left', async () => {
  await said().locator('.cv-path', { hasText: /^report\.html$/ }).click();
  await expect.poll(async () => (await front()).title, { timeout: 20_000 }).toBe('Bot report');
  const now = await front();
  // Under the project's tray (a bot's chat has no project of its own), served from the project's folder.
  expect(now.tray).toBe(repo);
  expect(now.url).toMatch(/^mozel-page:\/\/[0-9a-f]{32}\/out\/report\.html$/);
  await expect(mozel.chrome.locator(`.sidebar:not(.sidebar-right) .ptray[data-tray="${repo}"] .item`)).toHaveCount(1);
});

test('a page a bot names outside every project is refused in words and shown in Finder', async () => {
  // The bot's row is its Home Chat; no Home Chat row stands under it.
  await right().locator(`.item.obt-bot[data-bot="${botId}"]`).click();
  await expect(conv()).toBeVisible();
  await said().locator('.cv-path', { hasText: /^stray\.html$/ }).click();
  await expect(mozel.chrome.locator('.toast')).toContainText('stray.html is outside the folders of your projects: Mozel shows pages only from a project’s own folder');
  const log = path.join(base, 'opened.log');
  await expect.poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : '')).toContain(`reveal ${path.join(outside, 'stray.html')}`);
});
