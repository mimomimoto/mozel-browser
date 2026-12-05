// The Dock badge. Against the stand-in for T3's server, seeded as a long-used T3 is: a few conversations that wait in a
// listed project, and many that the right sidebar does not list (sub-agents that ended with their last words, Mozel's
// own helper asks, quick chats, an archived or settled one, a project archived in T3, a project never opened here),
// each with an answer nobody has read. The badge is what the Inbox counts, read from main as macOS shows it: it goes
// down when a conversation is looked at or answered, comes back the same after a restart, and is empty when nothing
// waits.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let base = '';
const made: Record<string, string> = {};

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
/** The badge as macOS shows it on Mozel's icon: its words, and the number main last set. */
const dock = () => mozel.app.evaluate(({ app }) => ({ text: app.dock?.getBadge() ?? '', count: app.getBadgeCount() }));
/** The Inbox's count beside its tray, the number alone (0 when it is hidden). */
const inboxCount = () => mozel.chrome.evaluate(() => Number(document.querySelector<HTMLElement>('.sidebar-right .rsw-count')?.dataset['n'] ?? '0'));
/** The badge and the Inbox count together, for a poll. */
const both = async () => {
  const shown = await dock();
  return { badge: shown.text, count: shown.count, inbox: await inboxCount() };
};
/** The Inbox list's cards: each conversation's title. */
const inboxTitles = async (): Promise<string[]> => {
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  const titles = await mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar-right .ib-card .ib-title')].map((el) => el.textContent ?? ''));
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  return titles.sort();
};
/** How many the Inbox held once everything seeded had come. */
let waiting = 0;
const agree = (n: number) => ({ badge: n > 0 ? String(n) : '', count: n, inbox: n });
const itemOf = async (threadId: string): Promise<string | null> =>
  Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;

/** Seeds T3 as a long-used one is: what the right sidebar lists, and much that it does not. */
async function seed(): Promise<void> {
  // In the listed project: one with an unread answer, one archived with one, one settled with one.
  const listed = t3.threadElsewhere({ title: 'Listed, an unread answer', from: t3.threadIds.a });
  const archived = t3.threadElsewhere({ title: 'Archived, an unread answer', from: t3.threadIds.a });
  const settledOne = t3.threadElsewhere({ title: 'Settled, an unread answer', from: t3.threadIds.a });
  mkdirSync(path.join(base, 'old'));
  const old = t3.addProjectElsewhere({ title: 'old', root: path.join(base, 'old') });
  const old1 = t3.threadElsewhere({ title: 'In an archived project', from: t3.threadIds.a, projectId: old });
  for (const id of [listed, archived, settledOne, old1]) t3.markUnreadElsewhere(id);
  t3.archiveElsewhere(archived);
  t3.settleElsewhere(settledOne, true);
  t3.archiveProjectElsewhere(old);
  // Twelve sub-agents of the first conversation that ended, each with its last words read by nobody.
  for (let n = 1; n <= 12; n += 1) {
    const child = t3.subagentElsewhere(t3.threadIds.a, { title: `A helper that ended ${n}`, status: 'completed' });
    t3.restsElsewhere(child, `Helper ${n} is done.`);
  }
  // Mozel's own helper asks, a project never opened here, quick chats: each with an answer read by nobody.
  const helper1 = t3.threadElsewhere({ title: 'Mozel asks: a widget (weather)', from: t3.threadIds.a });
  const helper2 = t3.threadElsewhere({ title: 'Mozel asks: a summary', from: t3.threadIds.a });
  mkdirSync(path.join(base, 'elsewhere'));
  const elsewhere = t3.addProjectElsewhere({ title: 'elsewhere', root: path.join(base, 'elsewhere') });
  const far = t3.threadElsewhere({ title: 'In a project never opened here', from: t3.threadIds.a, projectId: elsewhere });
  mkdirSync(path.join(base, 'scratch'));
  const noProject = t3.addProjectElsewhere({ title: 'No project', root: path.join(base, 'scratch') });
  const quick = ['A quick chat 1', 'A quick chat 2'].map((title) => t3.threadElsewhere({ title, from: t3.threadIds.a, projectId: noProject }));
  // The second conversation asks for an approval.
  void t3.approvalWaits(t3.threadIds.b, 'Write the file, please');
  await Promise.all([helper1, helper2, far, listed, ...quick].map((id) => t3.otherClientSends(id, 'Say hello', 'Hello.')));
  // Each run over, as T3's shell says it once it is (the replayed shell may lag): unread.
  for (const id of [helper1, helper2, far, listed, ...quick]) t3.restsElsewhere(id, 'Hello.');
  Object.assign(made, { listed });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dock-badge-')));
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
});

test('nothing waits: no badge; once linked, the badge is what the Inbox counts', async () => {
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(0));
  await pairT3(mozel, t3, [], { keepOwn: true });
  await expect.poll(async () => { const now = await both(); return now.inbox > 0 && now.count === now.inbox && now.badge === String(now.inbox); }, { timeout: 20_000 }).toBe(true);
});

test('the badge is the Inbox count: what the right sidebar lists as waiting, nothing it does not list', async () => {
  await seed();
  // Everything seeded has come (the approval asks, the quick chats have answered), and the Inbox has settled.
  await expect.poll(async () => (await threads()).find((one) => one.id === `t3-${t3.threadIds.b}`)?.ask?.kind ?? null, { timeout: 40_000 }).toBe('permission');
  await expect.poll(async () => (await threads()).filter((one) => one.title.startsWith('A quick chat') && one.unseen).length, { timeout: 20_000 }).toBe(2);
  await expect.poll(async () => (await threads()).filter((one) => one.title.startsWith('A helper that ended')).length, { timeout: 20_000 }).toBe(12);
  await expect.poll(inboxTitles, { timeout: 40_000 }).toContain('Listed, an unread answer');
  const inbox = await inboxTitles();
  const calling = (await threads()).filter((one) => one.unseen || one.ask !== null).map((one) => one.title);
  console.log('COUNTS', JSON.stringify({ ...(await both()), inbox, calling }));
  // Much more holds an unread answer than the Inbox shows.
  expect(calling.length).toBeGreaterThan(inbox.length + 3);
  for (const title of ['Archived, an unread answer', 'Settled, an unread answer', 'In an archived project', 'Mozel asks: a widget (weather)', 'Mozel asks: a summary', 'A quick chat 1', 'A quick chat 2', 'A helper that ended 1', 'A helper that ended 12']) expect(inbox).not.toContain(title);
  waiting = inbox.length;
  expect(waiting).toBeGreaterThanOrEqual(2);
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(waiting));
});

test('each space’s mark counts what of the Inbox stands in it: together, the Inbox count', async () => {
  // What the discs of the spaces say ("2 sessions wait for you"), added up.
  const marks = () =>
    mozel.chrome.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.sidebar:not(.sidebar-right) .space[data-id]')].reduce((n, el) => {
        const said = /(\d+) (?:session waits|sessions wait) for you/.exec(el.getAttribute('aria-label') ?? '');
        return n + (said ? Number(said[1]) : 0);
      }, 0),
    );
  await expect.poll(async () => ({ marks: await marks(), inbox: await inboxCount() }), { timeout: 15_000 }).toEqual({ marks: waiting, inbox: waiting });
});

test('looked at, a finished answer leaves the badge; answered, an approval does', async () => {
  const itemId = await itemOf(`t3-${made['listed']!}`);
  expect(itemId).not.toBeNull();
  await bridge('item:activate', { itemId });
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(waiting - 1));
  // The approval answered where it stands, in the Inbox.
  const card = mozel.chrome.locator(`.sidebar-right .ib-card[data-thread="t3-${t3.threadIds.b}"]`);
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  await expect(card).toHaveCount(1, { timeout: 15_000 });
  await expect(card.locator('.ib-kind')).toHaveText('Approval');
  await card.locator('.ib-chip.primary').click();
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(waiting - 2));
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  waiting -= 2;
});

test('after a restart the badge is what waits now, and new answers count again', async () => {
  const profile = mozel.userData;
  // Another conversation in front, so that the next answer is not seen as it comes.
  const front = await itemOf(`t3-${t3.threadIds.a}`);
  await bridge('item:activate', { itemId: front });
  // The conversation in front, by its thread (its item is made anew after a restart).
  const inFront = async () => {
    const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { threadId?: string }> };
    const id = snap.spaces.find((space) => space.id === snap.activeSpaceId)?.activeItemId ?? null;
    return id === null ? null : (snap.items[id]?.threadId ?? null);
  };
  await expect.poll(inFront, { timeout: 10_000 }).toBe(`t3-${t3.threadIds.a}`);
  await t3.otherClientSends(made['listed']!, 'Once more', 'Another answer.');
  t3.restsElsewhere(made['listed']!, 'Another answer.');
  await expect.poll(inboxTitles, { timeout: 40_000 }).toContain('Listed, an unread answer');
  await expect.poll(async () => { const now = await both(); return now.count === now.inbox && now.badge === String(now.inbox); }, { timeout: 15_000 }).toBe(true);
  await mozel.close();
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await expect.poll(inboxTitles, { timeout: 40_000 }).toContain('Listed, an unread answer');
  // Still only what the Inbox lists: the unread answers of sub-agents, helpers and quick chats did not come back with it.
  const inbox = await inboxTitles();
  const calling = (await threads()).filter((one) => one.unseen || one.ask !== null).map((one) => one.title);
  console.log('AFTER RESTART', JSON.stringify({ ...(await both()), front: await inFront(), inbox, calling }));
  expect(calling.length).toBeGreaterThan(inbox.length);
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(inbox.length));
  // Put away from the Inbox: seen, and the badge goes down with it.
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  await mozel.chrome.locator('.sidebar-right .ib-card', { hasText: 'Listed, an unread answer' }).locator('.ib-dismiss').click();
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(inbox.length - 1));
  // Everything put away: no badge at all.
  for (let left = inbox.length - 1; left > 0; left -= 1) {
    const dismiss = mozel.chrome.locator('.sidebar-right .ib-card .ib-dismiss').first();
    if ((await dismiss.count()) === 0) break;
    await dismiss.click();
    await expect.poll(async () => (await both()).inbox, { timeout: 15_000 }).toBe(left - 1);
  }
  await expect.poll(both, { timeout: 15_000 }).toEqual(agree(0));
});

// Orca, with a bot: an item the bot set to Needs you is counted on the bot's row and on Orca's mark (the bot's page
// answers it). The Dock shows the Inbox's count.
test.describe('with Orca and a bot', () => {
  let orca: FakeOrca;
  let orcaApp: App;
  const orcaBridge = (c: string, p?: unknown) => orcaApp.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const orcaBoth = async () => {
    const shown = await orcaApp.app.evaluate(({ app }) => ({ text: app.dock?.getBadge() ?? '', count: app.getBadgeCount() }));
    return { badge: shown.text, count: shown.count, inbox: await orcaApp.chrome.evaluate(() => Number(document.querySelector<HTMLElement>('.sidebar-right .rsw-count')?.dataset['n'] ?? '0')) };
  };

  test.beforeAll(async () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dock-badge-orca-')));
    orca = await startFakeOrca({ dataDir: path.join(root, 'orca'), delayMs: 25 });
    orcaApp = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(root, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
    await orcaBridge('hosts:enable', { hostId: 'orca', on: true });
    await orcaBridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
    await expect.poll(async () => ((await orcaBridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  });

  test.afterAll(async () => {
    await orcaApp?.close();
    await orca?.stop();
  });

  test('a bot that needs you is on its row, in the Inbox with its face, and counted once everywhere: Orca’s mark, the Inbox, the Dock', async () => {
    const botId = orca.bots.make('Scout', { model: 'claude-haiku-5-5' });
    orca.bots.asks(botId, { title: 'Pick a colour', question: 'Which colour should the test use?', replies: ['Red', 'Blue'] });
    const row = orcaApp.chrome.locator(`.sidebar-right .list .item.obt-bot[data-bot="${botId}"]`);
    await expect(row.locator('.item-line-text')).toHaveText('Needs you · 1', { timeout: 15_000 });
    const hostBadge = async () => Number((await orcaApp.chrome.locator('.sidebar-right .host-rule[data-host="orca"] .host-badge').textContent()) || '0');
    const all = async () => ({ ...(await orcaBoth()), host: await hostBadge() });
    console.log('ORCA', JSON.stringify(await all()));
    await expect.poll(async () => { const one = await all(); return one.host > 0 && one.host === one.inbox && one.count === one.inbox && one.badge === String(one.inbox); }, { timeout: 15_000 }).toBe(true);
    // In the Inbox: a card with the bot's face and what it waits on; its press opens the bot's Home Chat.
    await orcaApp.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
    const card = orcaApp.chrome.locator(`.sidebar-right .ib-card.bot[data-bot="${botId}"]`);
    await expect(card).toHaveCount(1);
    await expect(card.locator('.ib-face .obt-face')).toHaveCount(1);
    await expect(card.locator('.ib-title')).toHaveText('Scout');
    await expect(card.locator('.ib-kind')).toHaveText('Needs you');
    await card.locator('.ib-chip.primary').click();
    await expect(orcaApp.chrome.locator('.pane.active .cv')).toBeVisible({ timeout: 15_000 });
    const home = orca.bots.homeOf(botId);
    expect(home).not.toBeNull();
    await expect.poll(async () => {
      const snap = (await orcaBridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { threadId?: string }> };
      const id = snap.spaces.find((space) => space.id === snap.activeSpaceId)?.activeItemId ?? null;
      return id === null ? null : (snap.items[id]?.threadId ?? null);
    }, { timeout: 15_000 }).toBe(`orca-${home}`);
    await orcaApp.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  });
});
