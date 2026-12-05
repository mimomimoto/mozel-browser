// Local pages an answer names, and a project's tray by days.
// An answer that names a page of its project by a whole path, by a `file:` address in a link and bare, and by a path with
// a space: each is pressable and opens a tab under the project's tray, showing the page, whose own script runs. A page
// outside the project's folder is refused in words and shown in Finder (the stand-in's log), never served; a Markdown file
// outside is shown and nothing beside it runs; a page never goes to another folder's key. The tray draws its pages under
// Today, Yesterday and the dates; its ⚙ keeps 2 days, then 3 pages, and what goes is in History › Archived. Against the
// stand-in for T3's server (e2e/fixtures/t3-fake.mjs). Pictures go into MOZEL_SHOTS when it is set.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, pairT3, settled, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let base = '';
let proj = '';
let outside = '';
let userData = '';
const opened = () => path.join(base, 'opened.log');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const a = () => `t3-${fake.threadIds.a}`;

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; tray?: string; landed?: Record<string, number> }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; url?: string; title?: string; threadId?: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const front = async () => {
  const now = await snap();
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  const item = space.activeItemId ? now.items[space.activeItemId] : undefined;
  const group = item ? space.groups.find((one) => one.id === space.groupOf[item.id]) : undefined;
  return { id: item?.id ?? '', url: item?.url ?? '', title: item?.title ?? '', tray: group?.tray ?? null };
};
/** The page a tab shows, asked of its own page (by the end of its address). */
const shown = (script: string, end: string) =>
  mozel.app.evaluate(async ({ webContents }, [code, tail]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith('mozel-page:') && one.getURL().endsWith(tail));
    return page ? ((await page.executeJavaScript(code)) as unknown) : null;
  }, [script, end] as const);
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const tray = () => left().locator(`.ptray[data-tray="${proj}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const said = () => conv().locator('.cv-turn').last().locator('.cv-said');
const backToChat = async (): Promise<void> => {
  await bridge('item:activate', { itemId: (await itemOf(a()))! });
  await expect(conv()).toBeVisible();
};
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_OPEN_PATH_LOG: opened() } });
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)');
  const box = await left().boundingBox();
  if (box) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: box.x + box.width, height: box.height } });
};
const page = (title: string, extra = '') => `<!doctype html><title>${title}</title><h1>${title}</h1>${extra}`;

test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-local-pages-')));
  proj = path.join(base, 'proj');
  outside = path.join(base, 'outside');
  userData = path.join(base, 'profile');
  for (const dir of [path.join(proj, 'reports'), path.join(proj, 'my dir'), path.join(proj, 'assets'), outside]) mkdirSync(dir, { recursive: true });
  // The page's own script and its stylesheet beside it (`../assets/`): both are the project's, and both are served.
  writeFileSync(path.join(proj, 'assets', 'look.css'), 'h1 { color: rgb(1, 2, 3); }');
  writeFileSync(path.join(proj, 'reports', 'summary.html'), page('Summary', '<link rel="stylesheet" href="../assets/look.css"><script>document.body.dataset.ran = "yes"</script>'));
  writeFileSync(path.join(proj, 'report.html'), page('Report'));
  writeFileSync(path.join(proj, 'my dir', 'space.html'), page('Space'));
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(path.join(proj, 'reports', `day-${n}.html`), page(`Day ${n}`));
  writeFileSync(path.join(outside, 'out.html'), page('Outside', '<script>document.title = "ran"</script>'));
  writeFileSync(path.join(outside, 'notes.md'), '# Notes\n\n[the page beside it](out.html)\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  // The recorded project, at this test's folder: its conversation works there.
  fake.projectElsewhere({ title: 'proj two', workspaceRoot: proj });
  mozel = await launch();
  await pairT3(mozel, fake, [proj], { keepOwn: true });
  await expect.poll(async () => (await itemOf(a())) !== null, { timeout: 30_000 }).toBe(true);
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a()))!}"]`).click();
  await expect(conv()).toBeVisible();
  // (Read from the conversation once it is shown: its folder is the one T3 now names.)
  await expect.poll(async () => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === a())?.cwd, { timeout: 30_000 }).toBe(proj);
  fake.nextAnswer(
    [
      `The summary is at ${path.join(proj, 'reports', 'summary.html')}`,
      `[The report](file://${path.join(proj, 'report.html')}) and a bare address: file://${path.join(proj, 'reports', 'day-1.html')}を開いてください`,
      `With a space: \`${path.join(proj, 'my dir', 'space.html')}\``,
      `Elsewhere: ${path.join(outside, 'out.html')} and ${path.join(outside, 'notes.md')}`,
    ].join('\n\n'),
  );
  await conv().locator('.cv-input').fill('Where are the pages?');
  await conv().locator('.cv-input').press('Enter');
  await expect.poll(async () => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === a())?.status, { timeout: 30_000 }).toBe('idle');
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  await mozel?.close();
  await fake?.stop();
});

test('a page of the project named by a whole path, a file: address in a link and bare, or a path with a space opens under the project’s tray', async () => {
  const cases: Array<{ press: () => ReturnType<typeof said>; file: string; title: string }> = [
    { press: () => said().locator('.cv-path', { hasText: /^summary\.html$/ }), file: 'reports/summary.html', title: 'Summary' },
    { press: () => said().locator('a', { hasText: /^The report$/ }), file: 'report.html', title: 'Report' },
    { press: () => said().locator('a', { hasText: /day-1\.html$/ }), file: 'reports/day-1.html', title: 'Day 1' },
    { press: () => said().locator('.cv-path', { hasText: /^space\.html$/ }), file: 'my dir/space.html', title: 'Space' },
  ];
  for (const one of cases) {
    await backToChat();
    await expect(one.press()).toHaveCount(1);
    await one.press().click();
    await expect.poll(async () => (await front()).title, { timeout: 20_000 }).toBe(one.title);
    const now = await front();
    expect(now.url).toMatch(new RegExp(`^mozel-page://[0-9a-f]{32}/${one.file.split('/').map((part) => encodeURIComponent(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/')}$`));
    expect(now.tray, one.file).toBe(proj);
    await expect(tray().locator(`.item[data-id="${now.id}"]`)).toBeVisible();
  }
  // One key for the project: the page's own script ran, and its stylesheet one folder up was served.
  const keys = new Set(Object.values((await snap()).items).filter((item) => item.url?.startsWith('mozel-page:')).map((item) => new URL(item.url!).host));
  expect(keys.size).toBe(1);
  expect(await shown('document.body.dataset.ran ?? ""', '/reports/summary.html')).toBe('yes');
  expect(await shown('getComputedStyle(document.querySelector("h1")).color', '/reports/summary.html')).toBe('rgb(1, 2, 3)');
});

test('a page outside the project’s folder is refused in words and shown in Finder; nothing of it is served', async () => {
  await backToChat();
  const before = Object.keys((await snap()).items).length;
  await said().locator('.cv-path', { hasText: /^out\.html$/ }).click();
  await expect(mozel.chrome.locator('.toast')).toContainText('out.html is outside proj two’s folder: Mozel shows pages only from the project’s own folder');
  await expect.poll(() => (existsSync(opened()) ? readFileSync(opened(), 'utf8') : '')).toContain(`reveal ${path.join(outside, 'out.html')}`);
  expect(Object.keys((await snap()).items).length).toBe(before);
  expect(Object.values((await snap()).items).some((item) => item.url?.endsWith('/out.html'))).toBe(false);
});

test('a Markdown file outside is shown, and the page beside it is not served under its key', async () => {
  await backToChat();
  await said().locator('.cv-path', { hasText: /^notes\.md$/ }).click();
  await expect.poll(async () => (await front()).url, { timeout: 20_000 }).toMatch(/^mozel-page:\/\/[0-9a-f]{32}\/notes\.md$/);
  await expect.poll(() => shown('document.querySelector("h1")?.textContent ?? ""', '/notes.md')).toBe('Notes');
  // Its link to the page beside it, followed: the key answers in words, and nothing runs.
  const noteKey = new URL((await front()).url).host;
  await mozel.app.evaluate(async ({ webContents }) => {
    const notes = webContents.getAllWebContents().find((one) => one.getURL().endsWith('/notes.md'))!;
    await notes.executeJavaScript('document.querySelector("a").click()', true);
  });
  await expect.poll(async () => (await front()).url, { timeout: 15_000 }).toBe(`mozel-page://${noteKey}/out.html`);
  await expect.poll(() => shown('document.body?.innerText ?? ""', `${noteKey}/out.html`)).toContain('Mozel shows pages that run scripts only from the folder of a conversation’s project.');
  expect(await shown('document.title', `${noteKey}/out.html`)).not.toBe('ran');
});

test('a page goes on to pages of its own folder only: another folder’s key is refused', async () => {
  // Opened as the answer's names open (main's own bridge), so that this test stands by itself: the project's page and the
  // Markdown file outside, each under its folder's key.
  const opened = async (file: string, end: string): Promise<string> => {
    if (!Object.values((await snap()).items).some((item) => item.url?.endsWith(end))) await bridge('agent:open-page', { threadId: a(), path: file });
    await expect.poll(async () => Object.values((await snap()).items).find((item) => item.url?.endsWith(end))?.url ?? '', { timeout: 20_000 }).toMatch(/^mozel-page:/);
    return new URL(Object.values((await snap()).items).find((item) => item.url?.endsWith(end))!.url!).host;
  };
  const projectKey = await opened(path.join(proj, 'reports', 'summary.html'), '/reports/summary.html');
  const notesKey = await opened(path.join(outside, 'notes.md'), '/notes.md');
  // The project's page in front, its view loaded.
  await bridge('item:activate', { itemId: Object.values((await snap()).items).find((item) => item.url?.endsWith('/reports/summary.html'))!.id });
  await expect.poll(() => shown('document.title', '/reports/summary.html'), { timeout: 15_000 }).toBe('Summary');
  // The project's page asks to go to the notes' key: it stays where it is.
  const stays = await mozel.app.evaluate(async ({ webContents }, [to]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().endsWith('/reports/summary.html'))!;
    await page.executeJavaScript(`location.href = ${JSON.stringify(to)}`, true);
    await new Promise((done) => setTimeout(done, 1500));
    return page.getURL();
  }, [`mozel-page://${notesKey}/notes.md`] as const);
  expect(stays).toBe(`mozel-page://${projectKey}/reports/summary.html`);
  // To a page of its own folder: it goes.
  const goes = await mozel.app.evaluate(async ({ webContents }, [to]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().endsWith('/reports/summary.html'))!;
    await page.executeJavaScript(`location.href = ${JSON.stringify(to)}`, true);
    await new Promise((done) => setTimeout(done, 1500));
    return page.getURL();
  }, [`mozel-page://${projectKey}/report.html`] as const);
  expect(goes).toBe(`mozel-page://${projectKey}/report.html`);
});

test('the tray draws its pages under their days; its ⚙ keeps 2 days, then 3 pages, and what goes is in History › Archived', async () => {
  test.setTimeout(300_000);
  // More pages of the project, opened as the answer's names open (main's own bridge).
  for (const n of [2, 3, 4, 5]) {
    await bridge('agent:open-page', { threadId: a(), path: path.join(proj, 'reports', `day-${n}.html`) });
    await expect.poll(async () => (await front()).title, { timeout: 20_000 }).toBe(`Day ${n}`);
  }
  const ids = async (): Promise<Record<string, string>> => Object.fromEntries(Object.values((await snap()).items).filter((item) => item.url?.startsWith('mozel-page:')).map((item) => [decodeURIComponent(new URL(item.url!).pathname.slice(1)), item.id]));
  const before = await ids();
  // Quit, and say in the state file that some pages landed days ago: yesterday, three days ago, eight days ago.
  await mozel.close();
  const file = path.join(userData, 'state.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { spaces: Array<{ groups: Array<{ tray?: string; landed?: Record<string, number> }> }> };
  const group = saved.spaces.flatMap((space) => space.groups).find((one) => one.tray === proj)!;
  const day = 86_400_000;
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  group.landed = { ...group.landed, [before['reports/day-2.html']!]: noon.getTime() - day, [before['reports/day-3.html']!]: noon.getTime() - 3 * day, [before['reports/day-4.html']!]: noon.getTime() - 8 * day };
  writeFileSync(file, JSON.stringify(saved));
  mozel = await launch();
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 20_000 }).toBe('connected');
  await expect(tray()).toBeVisible({ timeout: 15_000 });
  // Right under the project: Today, Yesterday open; the older days folded (by their dates).
  const days = () => tray().evaluate((block) => [...block.querySelectorAll<HTMLElement>(':scope > .ptray-day')].map((el) => `${el.querySelector('.name')?.textContent}${el.classList.contains('folded') ? ' (folded)' : ''}`));
  const named = (at: number): string => {
    const when = new Date(at);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[when.getMonth()]} ${when.getDate()}`;
  };
  await expect.poll(days, { timeout: 15_000 }).toEqual(['Today', 'Yesterday', expect.stringMatching(new RegExp(`^[A-Z][a-z]{2}, ${named(noon.getTime() - 3 * day)} \\(folded\\)$`)), `${named(noon.getTime() - 8 * day)} (folded)`]);
  for (const name of ['reports/day-2.html', 'reports/day-5.html']) await expect(tray().locator(`.item.in-day[data-id="${before[name]}"]`)).toBeVisible();
  await expect(tray().locator(`.item[data-id="${before['reports/day-3.html']}"]`)).toHaveCount(0);
  // A press on a folded day opens it, and it is kept.
  await tray().locator('.ptray-day').nth(2).locator('.name').click();
  await expect(tray().locator(`.item[data-id="${before['reports/day-3.html']}"]`)).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    await shoot(`tray-days-${scheme}`);
  }
  // The tray's ⚙ (it comes with the pointer on the head): the card of what it keeps.
  const head = tray().locator(':scope > .tab-group-head');
  await head.hover();
  await head.locator('.tray-keep').click();
  const card = left().locator('.tkeep');
  await expect(card).toBeVisible();
  await expect(card.locator('.tkeep-title')).toHaveText('What “proj two” keeps');
  await expect(card.locator('.seg.on')).toHaveText(['All', 'All']);
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    await shoot(`tray-keep-${scheme}`);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  const archived = async () => ((await bridge('archive:list')) as Array<{ url: string }>).map((tab) => decodeURIComponent(new URL(tab.url).pathname.slice(1))).sort();
  // Keep 2 days: the pages of three and eight days ago go to History › Archived.
  const pagesInTray = async (): Promise<string[]> => {
    const now = await snap();
    const space = now.spaces.find((one) => one.groups.some((group) => group.tray === proj))!;
    const trayId = space.groups.find((group) => group.tray === proj)!.id;
    return Object.entries(space.groupOf).filter(([id, groupId]) => groupId === trayId && now.items[id]?.kind === 'web').map(([id]) => id);
  };
  const all = (await pagesInTray()).length;
  await card.locator('.tkeep-row').nth(0).locator('.seg[data-value="2"]').click();
  await expect.poll(archived, { timeout: 10_000 }).toEqual(['reports/day-3.html', 'reports/day-4.html']);
  await expect(mozel.chrome.locator('.toast')).toContainText('2 older pages of “proj two” went to History › Archived');
  expect(await pagesInTray()).toHaveLength(all - 2);
  await expect(card.locator('.seg.on')).toHaveText(['2', 'All']);
  // And 3 pages: the newest three stay (the one in front among them); the rest go too.
  await card.locator('.tkeep-row').nth(1).locator('.seg[data-value="3"]').click();
  await expect.poll(async () => (await pagesInTray()).length, { timeout: 10_000 }).toBe(3);
  expect(await archived()).toHaveLength(2 + (all - 2 - 3));
  expect(await pagesInTray()).toContain((await front()).id);
  await shoot('tray-kept-3');
  // Escape closes the card, and the keyboard goes back to the ⚙; the keep is the project's, in the settings.
  await card.press('Escape');
  await expect(card).toHaveCount(0);
  const kept = ((await bridge('settings:get')) as { trayKeep: Array<{ root: string; days: number | null; items: number | null }> }).trayKeep;
  expect(kept).toEqual([{ root: proj, days: 2, items: 3 }]);
  // A new page that lands pushes the oldest out: the tray still holds three.
  const archivedBefore = (await archived()).length;
  await bridge('agent:open-page', { threadId: a(), path: path.join(proj, 'reports', 'day-1.html') });
  await expect.poll(async () => (await archived()).length, { timeout: 10_000 }).toBe(archivedBefore + 1);
  expect(await pagesInTray()).toHaveLength(3);
  // History brings a page back.
  const restorable = ((await bridge('archive:list')) as Array<{ id: string; url: string }>).find((tab) => tab.url.endsWith('/day-3.html'))!;
  await bridge('archive:restore', { id: restorable.id });
  await expect.poll(async () => Object.values((await snap()).items).some((item) => item.url?.endsWith('/day-3.html')), { timeout: 10_000 }).toBe(true);
});
