// A project's overview, kept to a glance. Against the stand-in for T3's server, seeded with: answers read by nobody
// (in Markdown), three of Mozel's own helper asks, a lead with sub-agents at work, conversations at work, one that
// stopped on an error, an approval and a question.
// The overview holds what waits for the user (asks, approvals, failures; never an unread answer), what is at work (a lead
// and its sub-agents one row), and a short list of the latest; no helper; plain one-line previews; its numbers are the
// Inbox's and the host's.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, settled, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let t3: FakeT3;
let base = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MARKDOWN = '**Done.** I changed `src/renderer/app.ts` and `/Users/someone/work/mozel/src/main/app.ts`.\n\n## Not tried\n- the real T3 Code';
const ANSWERED = ['Fix the toast', 'Tidy the tests', 'Read the logs', 'Rename the page', 'Look at the drawer', 'Write the notes', 'Check the icons'];
const HELPERS = ['Mozel asks: プロジェクト開発', 'Mozel asks: a widget (weather)', 'Mozel asks: a summary'];
const CHILDREN = ['Child that reads', 'Child that writes', 'Child that checks'];
type Snap = { spaces: Array<{ groups: Array<{ id: string; root: string | null }> }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const overview = () => mozel.chrome.locator('.pane.active .pj-home');
/** Every row title on the overview, as the page has it. */
const titles = () => overview().locator('.pj-row-title').allTextContents();

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-project-overview-')));
  mkdirSync(path.join(base, 'home'));
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, t3, [], { keepOwn: true });
  const { a, b } = t3.threadIds;
  // Answers read by nobody, each in Markdown with a path.
  for (const title of ANSWERED) {
    const id = t3.threadElsewhere({ title, from: a });
    t3.markUnreadElsewhere(id);
    await t3.otherClientSends(id, 'Do it', MARKDOWN);
    t3.restsElsewhere(id, MARKDOWN);
  }
  // Mozel's own helper asks, with answers read by nobody.
  for (const title of HELPERS) {
    const id = t3.threadElsewhere({ title, from: a });
    t3.markUnreadElsewhere(id);
    await t3.otherClientSends(id, 'Say', 'Hello.');
    t3.restsElsewhere(id, 'Hello.');
  }
  // A lead at work with three sub-agents of its own (conversations it started), two at work.
  void t3.runHolds(a, 'Lead the work');
  const kids = CHILDREN.map((title) => t3.subagentElsewhere(a, { title, own: true }));
  void t3.runHolds(kids[0]!, 'Read');
  void t3.runHolds(kids[1]!, 'Write');
  // Two more at work.
  for (const title of ['Build the page', 'Run the suite']) void t3.runHolds(t3.threadElsewhere({ title, from: a }), 'Work');
  // One stopped on an error (its words a path and code), one asks a question, one waits for an approval.
  t3.failElsewhere(t3.threadElsewhere({ title: 'Ship the build', from: a }), 'npm ERR! `node scripts/package.mjs` exited 1');
  void t3.questionWaits(t3.threadElsewhere({ title: 'Choose the colour', from: a }), 'Which colour?');
  void t3.approvalWaits(b, 'Write the file, please');
  // Every answer has ended and is unread: the three that wait and the seven answers are the Inbox's.
  await expect.poll(async () => Number((await mozel.chrome.locator('.sidebar-right .host-rule[data-host="t3"] .host-badge').textContent()) ?? '0'), { timeout: 30_000 }).toBeGreaterThanOrEqual(3 + ANSWERED.length - 1);
  await settled(mozel.chrome, '.sidebar-right', 3_000);
  const groupId = ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).find((group) => group.root === t3.projectRoot)!.id;
  await bridge('project:page', { groupId, page: 'home' });
  await expect(overview()).toBeVisible({ timeout: 20_000 });
  await settled(mozel.chrome, '.pane.active .pj-home', 1_000);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
});

test('pictures of the overview, light and dark', async () => {
  test.skip(!SHOTS, 'MOZEL_SHOTS names the folder');
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await settled(mozel.chrome, '.pane.active .pj-home', 800);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `overview-${scheme}.png`) });
    // The whole page, a screen at a time.
    for (let at = 0; at < 4; at += 1) {
      const more = await overview().evaluate((el, step) => {
        let box: Element | null = el;
        while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
        if (!box) return false;
        box.scrollTop = step * box.clientHeight * 0.9;
        return box.scrollTop + box.clientHeight < box.scrollHeight - 1 || step === 0;
      }, at);
      await settled(mozel.chrome, '.pane.active .pj-home', 300);
      await mozel.chrome.screenshot({ path: path.join(SHOTS, `overview-${scheme}-${at}.png`) });
      if (!more) break;
    }
    await overview().evaluate((el) => {
      for (let box: Element | null = el; box; box = box.parentElement) box.scrollTop = 0;
    });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
});

test('no helper thread of Mozel’s stands anywhere on the overview', async () => {
  const all = await titles();
  console.log('ROWS', JSON.stringify(all));
  expect(all.filter((title) => title.startsWith('Mozel asks'))).toEqual([]);
});

test('what waits for the user is only what asks or stopped: never an answer read by nobody', async () => {
  // The first part after the field is what waits for the user.
  const first = overview().locator('.pj-shelf').first();
  await expect(first.locator('.pj-shelf-head')).toHaveText(/^Waiting for you\s*3$/);
  expect((await first.locator('.pj-row-title').allTextContents()).sort()).toEqual(['Choose the colour', 'Ship the build', t3TitleB()].sort());
  for (const line of await first.locator('.pj-row-line').allTextContents()) expect(line).not.toMatch(/^Answered/);
});

test('a lead and its sub-agents are one row under At work, with their count', async () => {
  const all = await titles();
  for (const child of CHILDREN) expect(all).not.toContain(child);
  const working = overview().locator('.pj-shelf.pj-works');
  await expect(working.locator('.pj-shelf-head')).toHaveText(/^At work\s*3$/);
  const lead = working.locator('.pj-row', { has: mozel.chrome.locator('.pj-row-title', { hasText: new RegExp(`^${escape(t3TitleA())}$`) }) });
  await expect(lead.locator('.pj-row-kids')).toHaveText('3 sub-agents');
});

test('previews are one plain line: no Markdown marks, no paths', async () => {
  const lines = await overview().locator('.pj-row-line').allTextContents();
  console.log('LINES', JSON.stringify(lines));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line).not.toMatch(/`|\*\*|^#|\n/);
    expect(line).not.toMatch(/\/Users\//);
  }
  // Each stays on one line.
  const tall = await overview().locator('.pj-row-line').evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5).length);
  expect(tall).toBe(0);
});

test('the latest are a short list: five, the rest behind Show All; unread ones are marked there', async () => {
  const recent = overview().locator('.pj-shelf.pj-recent');
  await expect(recent.locator('.pj-row')).toHaveCount(5);
  await expect(recent.locator('.pj-row[data-unread]')).toHaveCount(5);
  const more = recent.getByRole('button', { name: /^Show All/ });
  await expect(more).toHaveText(`Show All ${ANSWERED.length}`);
  await more.click();
  await expect(recent.locator('.pj-row')).toHaveCount(ANSWERED.length);
  await recent.getByRole('button', { name: 'Show Fewer' }).click();
  await expect(recent.locator('.pj-row')).toHaveCount(5);
});

test('its numbers are the Inbox’s and the host’s: what waits and what was answered unread, together', async () => {
  const waiting = await overview().locator('.pj-shelf').first().locator('.pj-row').count();
  const unread = Number((await overview().locator('.pj-shelf.pj-recent').getAttribute('data-unread')) ?? '-1');
  const badge = Number((await mozel.chrome.locator('.sidebar-right .host-rule[data-host="t3"] .host-badge').textContent()) ?? '0');
  const inbox = Number((await mozel.chrome.locator('.sidebar-right .rsw-count').textContent()) ?? '0');
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  const cards = await mozel.chrome.locator('.sidebar-right .ib-card .ib-title').allTextContents();
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  console.log('COUNTS', JSON.stringify({ waiting, unread, badge, inbox, cards }));
  expect(waiting + unread).toBe(inbox);
  expect(badge).toBe(inbox);
});

test('the head is the name alone: the folder’s path only under the pointer', async () => {
  await expect(overview().locator('.pj-head .pj-where')).toHaveCount(0);
  await expect(overview().locator('.pj-head .pj-title')).toHaveAttribute('title', /\//);
  await expect(overview().locator('.pj-hint')).toHaveCount(0);
});

function t3TitleA(): string {
  return t3Title('a');
}
function t3TitleB(): string {
  return t3Title('b');
}
/** The recorded threads' titles, as the stand-in's shell has them. */
function t3Title(which: 'a' | 'b'): string {
  const title = t3.shellOf(t3.threadIds[which])?.thread['title'];
  return typeof title === 'string' ? title : '';
}
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('its words hold the floor on the glass in both appearances', async () => {
  const { chrome } = mozel;
  await chrome.mouse.move(2, 2);
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['light', 'dark'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await chrome.waitForTimeout(300);
    lowest[scheme] = await wordsOnGlass(chrome, '.pane.active .pj-home .pj-body', BEHIND_GROUNDS[scheme]);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, [Number(low.low.toFixed(2)), low.which, low.lines]])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(5);
});
