// A lead's sub-agents in the right sidebar, on the T3 Code stand-in, which makes a child as the real T3 does
// (`subagentElsewhere`: a thread of its own whose lineage names the lead). A helper (a provider's own, with no
// transcript of its own) has no row: its lead's row twinkles, its figure carries the grain, and the lead's conversation
// has the helper line. A helper that asks the user stands under its lead and in the Inbox until answered, and pressed it
// opens the lead at its call, never an empty conversation. A child with words of its own (T3's delegate_task) has a row
// and opens its own conversation. Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
let a = '';
let lead = '';
let asker = '';

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null }>;
  items: Record<string, { id: string; kind: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snapshot = () => bridge('state:get') as Promise<Snapshot>;
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const statusOf = async (id: string) => (await threads()).find((one) => one.id === id)?.status;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snapshot()).items).find((item) => item.threadId === threadId)?.id ?? null;
const activeItem = async (): Promise<string | null> => {
  const s = await snapshot();
  return s.spaces.find((space) => space.id === s.activeSpaceId)?.activeItemId ?? null;
};
const right = () => mozel.chrome.locator('.sidebar-right');
const rowOf = (itemId: string) => right().locator(`.item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await right().screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-subagents-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  a = `t3-${fake.threadIds.a}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(() => itemOf(a)).not.toBe(null);
  lead = (await itemOf(a))!;
  await mozel.chrome.keyboard.press('Escape');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a helper at work has no row: its lead twinkles and carries its grain, and the lead’s conversation has its line', async () => {
  void fake.runHolds(fake.threadIds.a, 'Plan the parser');
  await expect.poll(() => statusOf(a), { timeout: 15_000 }).toBe('working');
  const child = mozelThreadId(fake.subagentElsewhere(fake.threadIds.a, { title: 'Look into the parser' }));
  // Known to Mozel (a tab of its own), at work as its lead says, and counted as its lead's helper.
  await expect.poll(() => itemOf(child)).not.toBe(null);
  await expect.poll(() => statusOf(child)).toBe('working');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.helpers).toBe(1);
  await expect(rowOf((await itemOf(child))!)).toHaveCount(0);
  await expect(right().locator('.item', { hasText: 'Look into the parser' })).toHaveCount(0);
  // The lead: no caret and no small balls (nothing to unfold), its twinkle, one grain beside its figure.
  await expect(rowOf(lead).locator('.nest-caret')).toHaveCount(0);
  await expect(rowOf(lead).locator('.nest-minis')).toHaveCount(0);
  await expect(rowOf(lead).locator('.ico .pball.twinkling > .twk')).toHaveCount(1);
  await expect(rowOf(lead).locator('.pb-sat')).toHaveCount(1);
  // The helper's work is read in the lead's conversation.
  await rowOf(lead).click();
  await expect.poll(activeItem).toBe(lead);
  await expect(conv().locator('.cv-helper-row .cv-helper-title')).toHaveText(['Look into the parser']);
});

test('a helper that asks stands under its lead and in the Inbox; pressed, it opens the lead at its call; answered, both go', async () => {
  asker = mozelThreadId(fake.subagentElsewhere(fake.threadIds.a, { title: 'Check the grammar', asks: true }));
  await expect.poll(() => statusOf(asker)).toBe('waiting');
  await expect.poll(() => itemOf(asker)).not.toBe(null);
  const askerItem = (await itemOf(asker))!;
  // Under its lead, in the lead's nest (opened by itself while it asks), with the caret to fold it.
  await expect(right().locator(`.agent-nest[data-of="${lead}"] .item[data-id="${askerItem}"]`)).toBeVisible();
  await expect(rowOf(lead).locator('.nest-caret')).toHaveCount(1);
  // A helper is no member of a team: no Team row for it.
  await expect(right().locator(`.agent-nest[data-of="${lead}"] .nest-team`)).toHaveCount(0);
  // The helper at work beside it still has no row.
  await expect(right().locator('.item', { hasText: 'Look into the parser' })).toHaveCount(0);
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    await shoot(`subagents-waiting-${scheme}`);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  // In the Inbox, as a card of its own.
  await right().getByRole('tab', { name: /^Inbox/ }).click();
  await expect(right().locator(`.ib-card[data-thread="${asker}"]`)).toBeVisible();
  await right().getByRole('tab', { name: 'Projects', exact: true }).click();
  // Pressed: the lead's conversation, at that helper's call, never an empty conversation of its own.
  await bridge('item:activate', { itemId: (await itemOf(`t3-${fake.threadIds.b}`))! });
  await expect.poll(activeItem).not.toBe(lead);
  await rowOf(askerItem).click();
  await expect.poll(activeItem).toBe(lead);
  // Its call opened where it stands in the lead's turn (as the helper line's Show opens it), and in view.
  const call = conv().locator('.cv-call.open', { has: mozel.chrome.locator('.cv-call-title', { hasText: 'Check the grammar' }) });
  await expect(call).toHaveCount(1);
  await expect(call).toBeInViewport();
  await expect(conv().locator('.cv-call.open .cv-call-title')).toHaveText(['Check the grammar']);
  // Answered (in T3's own client): its row, the caret and its card go.
  fake.subagentElsewhere(fake.threadIds.a, { title: 'Check the grammar', asks: false });
  await expect.poll(() => statusOf(asker)).not.toBe('waiting');
  await expect(rowOf(askerItem)).toHaveCount(0);
  await expect(rowOf(lead).locator('.nest-caret')).toHaveCount(0);
  await right().getByRole('tab', { name: /^Inbox/ }).click();
  await expect(right().locator(`.ib-card[data-thread="${asker}"]`)).toHaveCount(0);
  await right().getByRole('tab', { name: 'Projects', exact: true }).click();
});

test('a child with words of its own (T3’s delegate_task) has a row under its lead and opens its own conversation', async () => {
  const own = fake.subagentElsewhere(fake.threadIds.a, { title: 'Write the docs', own: true, status: 'completed' });
  await fake.otherClientSends(own, 'Write the docs for the parser');
  await expect.poll(() => itemOf(mozelThreadId(own))).not.toBe(null);
  const ownItem = (await itemOf(mozelThreadId(own)))!;
  // At rest (its run over), where a helper would have no row.
  await expect.poll(() => statusOf(mozelThreadId(own)), { timeout: 15_000 }).toBe('idle');
  // A row in its lead's nest: the caret unfolds it.
  const caret = rowOf(lead).locator('.nest-caret');
  await expect(caret).toHaveCount(1);
  if ((await caret.getAttribute('aria-expanded')) !== 'true') await caret.click();
  const ownRow = right().locator(`.agent-nest[data-of="${lead}"] .item[data-id="${ownItem}"]`);
  await expect(ownRow).toBeVisible();
  await ownRow.click();
  await expect.poll(activeItem).toBe(ownItem);
  await expect(conv().locator('.cv-you-text').last()).toHaveText('Write the docs for the parser');
});

test('the lead’s run ends: its helpers end, its grain and twinkle go', async () => {
  fake.subagentElsewhere(fake.threadIds.a, { title: 'Look into the parser', status: 'completed' });
  fake.subagentElsewhere(fake.threadIds.a, { title: 'Check the grammar', status: 'completed' });
  await fake.runEnds(fake.threadIds.a);
  await expect.poll(() => statusOf(a), { timeout: 15_000 }).toBe('idle');
  await expect(rowOf(lead).locator('.pb-sat')).toHaveCount(0);
  await expect(rowOf(lead).locator('.ico .pball.twinkling > .twk')).toHaveCount(0);
  await expect(right().locator('.item', { hasText: /Look into the parser|Check the grammar/ })).toHaveCount(0);
});
