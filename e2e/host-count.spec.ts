// What a host's count and the Inbox count say. Against the stand-in for T3's server, seeded as a long-used T3 is:
// conversations that wait or hold an unread answer in a listed project, and others that Mozel's right sidebar does not
// list (in an archived project, archived themselves, settled, a helper below a lead). The host's count and the Inbox
// count must be what the right sidebar lists as waiting, and the Inbox list and its count must agree.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, settled, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let t3: FakeT3;
let base = '';
const made: Record<string, string> = {};
const badge = () => mozel.chrome.locator('.sidebar-right .host-rule[data-host="t3"] .host-badge');
const inboxCount = () => mozel.chrome.locator('.sidebar-right .rsw-count');
/** What the right sidebar lists of T3's: each row's title. */
const listedTitles = () => mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar-right .list .tab-group[data-host="t3"] .item .label')].filter((el) => el.getClientRects().length > 0).map((el) => el.textContent ?? ''));
/** The Inbox list's cards: each conversation's title. */
const inboxTitles = async (): Promise<string[]> => {
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  const titles = await mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar-right .ib-card .ib-title')].map((el) => el.textContent ?? ''));
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  return titles.sort();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-count-')));
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, t3, [], { keepOwn: true });
  // In the listed project (proj): one more with an unread answer, one archived with one, one settled with one.
  const listed = t3.threadElsewhere({ title: 'Listed, an unread answer', from: t3.threadIds.a });
  const archived = t3.threadElsewhere({ title: 'Archived, an unread answer', from: t3.threadIds.a });
  const settledOne = t3.threadElsewhere({ title: 'Settled, an unread answer', from: t3.threadIds.a });
  // A project archived in T3 with two conversations holding unread answers.
  mkdirSync(path.join(base, 'old'));
  const old = t3.addProjectElsewhere({ title: 'old', root: path.join(base, 'old') });
  const old1 = t3.threadElsewhere({ title: 'In an archived project 1', from: t3.threadIds.a, projectId: old });
  const old2 = t3.threadElsewhere({ title: 'In an archived project 2', from: t3.threadIds.a, projectId: old });
  for (const id of [listed, archived, settledOne, old1, old2]) t3.markUnreadElsewhere(id);
  t3.archiveElsewhere(archived);
  t3.settleElsewhere(settledOne, true);
  t3.archiveProjectElsewhere(old);
  // A helper below the first conversation that asks.
  t3.subagentElsewhere(t3.threadIds.a, { title: 'A helper that asks', asks: true });
  // Helpers below it that ended, each with its last words: they stand under their lead, not as rows of their own.
  for (const title of ['A helper that ended 1', 'A helper that ended 2', 'A helper that ended 3']) t3.subagentElsewhere(t3.threadIds.b, { title, status: 'completed' });
  // Two of Mozel's own helper asks (a widget's, a summary's), each with its answer read by nobody (they run in T3 too).
  const helper1 = t3.threadElsewhere({ title: 'Mozel asks: a widget (weather)', from: t3.threadIds.a });
  const helper2 = t3.threadElsewhere({ title: 'Mozel asks: a summary', from: t3.threadIds.a });
  // A project of T3's with a conversation that has an answer, never opened in Mozel.
  mkdirSync(path.join(base, 'elsewhere'));
  const elsewhere = t3.addProjectElsewhere({ title: 'elsewhere', root: path.join(base, 'elsewhere') });
  const far = t3.threadElsewhere({ title: 'In a project never opened here', from: t3.threadIds.a, projectId: elsewhere });
  // Quick chats (T3's "No project"): three, each with an answer read by nobody. They stand on the left among the tabs.
  mkdirSync(path.join(base, 'scratch'));
  const noProject = t3.addProjectElsewhere({ title: 'No project', root: path.join(base, 'scratch') });
  const quick = ['A quick chat 1', 'A quick chat 2', 'A quick chat 3'].map((title) => t3.threadElsewhere({ title, from: t3.threadIds.a, projectId: noProject }));
  for (const id of [helper1, helper2, far, listed, ...quick]) t3.otherClientSends(id, 'Say hello', 'Hello.');
  // The second conversation asks for an approval.
  void t3.approvalWaits(t3.threadIds.b, 'Write the file, please');
  Object.assign(made, { listed, archived, settledOne, old1, old2 });
  await expect(badge()).toBeVisible({ timeout: 20_000 });
  await settled(mozel.chrome, '.sidebar-right', 1_500);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
});

test('T3 Code’s count is what the right sidebar lists as waiting, the Inbox count is its list, and both agree', async () => {
  const listed = await listedTitles();
  const inbox = await inboxTitles();
  const count = Number((await badge().textContent()) ?? '0');
  const label = (await mozel.chrome.locator('.sidebar-right .host-rule[data-host="t3"] > .rule-sign').getAttribute('aria-label')) ?? '';
  console.log('COUNTS', JSON.stringify({ count, inboxCount: await inboxCount().textContent(), label, listed, inbox }));
  // What waits, listed: every Inbox card is a row the right sidebar lists, and nothing else is counted.
  expect(inbox.every((title) => listed.includes(title)), `inbox ${JSON.stringify(inbox)} listed ${JSON.stringify(listed)}`).toBe(true);
  expect(inbox).not.toContain('Archived, an unread answer');
  expect(inbox).not.toContain('Settled, an unread answer');
  expect(inbox).not.toContain('In an archived project 1');
  expect(inbox).not.toContain('In an archived project 2');
  for (const title of ['A helper that ended 1', 'A helper that ended 2', 'A helper that ended 3']) expect(inbox).not.toContain(title);
  for (const title of ['A quick chat 1', 'A quick chat 2', 'A quick chat 3']) expect(inbox).not.toContain(title);
  // Mozel's own helper asks are plumbing: no row on either side, no tab, not counted.
  for (const title of ['Mozel asks: a widget (weather)', 'Mozel asks: a summary']) {
    expect(listed).not.toContain(title);
    expect(inbox).not.toContain(title);
  }
  await expect(mozel.chrome.locator('.sidebar .item .label', { hasText: /^Mozel asks/ })).toHaveCount(0);
  expect(Object.values(((await mozel.chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('state:get'))) as { items: Record<string, { title: string }> }).items).filter((item) => item.title.startsWith('Mozel asks'))).toEqual([]);
  expect(inbox).toContain('Listed, an unread answer');
  expect(count).toBe(inbox.length);
  await expect(inboxCount()).toHaveText(String(inbox.length));
  expect(label).toMatch(new RegExp(`· ${inbox.length} waiting`));
  await expect(mozel.chrome.locator('.sidebar-right .host-rule[data-host="t3"]')).toHaveAttribute('title', `T3 Code · ${inbox.length} waiting`);
});
