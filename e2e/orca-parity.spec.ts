// A conversation through Orca does what one through T3 Code does wherever Orca offers a way,
// against the stand-in (e2e/fixtures/orca-fake.mjs) with Orca 1.4.284's shapes read from its bundled code: a queued
// message is changed and taken out by Orca's queue verbs; `/compact` and `/clear` are Orca's own commands; the agent's
// own commands and skills are offered after `/` and `$`; More holds what Orca does (branch, make it shorter, close) and
// none of Mozel's own agents' entries; the harness, which is Orca's here, is not offered. Pictures go into MOZEL_SHOTS.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const menuRow = (label: string) => conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await conv().screenshot({ path: path.join(SHOTS, `orca-parity-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-parity-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  const b = `orca-${fake.sessionIds.b}`;
  await expect.poll(() => itemOf(b)).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(b)}"]`).click();
  await expect(field()).toBeEditable();
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a message waiting its turn is changed in the composer and taken out with ×, in Orca too', async () => {
  fake.nextRun({ kind: 'story' });
  await field().fill('Tell a long story');
  await field().press('Enter');
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop');
  for (const words of ['Second', 'Third']) {
    await field().fill(words);
    await field().press('Enter');
  }
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Second', 'Third']);
  // The pencil: the words come into the field; Return keeps the change, in Orca's queue too.
  await conv().locator('.cv-queued').first().locator('.cv-queued-edit').click();
  await expect(field()).toHaveValue('Second');
  await expect(field()).toBeFocused();
  await field().fill('Second, changed');
  await field().press('Enter');
  await expect.poll(() => fake.queuedOf(fake.sessionIds.b).map((one) => one.text)).toEqual(['Second, changed', 'Third']);
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Second, changed', 'Third']);
  // ×: out of the queue, in Orca's too.
  await conv().locator('.cv-queued').nth(1).getByRole('button', { name: 'Remove from queue' }).click();
  await expect.poll(() => fake.queuedOf(fake.sessionIds.b).map((one) => one.text)).toEqual(['Second, changed']);
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Second, changed']);
  expect((await mozel.chrome.locator('.toast').allTextContents()).filter((one) => /queued|Orca/.test(one))).toEqual([]);
  // Stopped: the changed message is the next turn.
  await conv().locator('.cv-send').click();
  await expect(conv().locator('.cv-said').last()).toHaveText('You said: Second, changed');
});

test('/compact and /clear are Orca’s own commands: the chat says each, and nothing goes to the agent as words', async () => {
  const sends = fake.commands.filter((one) => one.method === 'agentSession.send').length;
  await field().fill('/compact');
  await field().press('Escape');
  await field().press('Enter');
  await expect(conv().locator('.cv-notice').last()).toHaveText('Context compacted');
  // Mozel drew no bubble of its own for it, as for a message: Orca's record of the command stands (its turn, as in Orca).
  await expect(conv().locator('.cv-sending')).toHaveCount(0);
  await expect(conv().locator('.cv-turn').last().locator('.cv-you-text')).toHaveText('/compact');
  await field().fill('/clear');
  await field().press('Escape');
  await field().press('Enter');
  await expect(conv().locator('.cv-notice').last()).toHaveText('Context cleared');
  await expect(field()).toHaveValue('');
  expect(fake.conversationCommands().map((one) => one.command)).toEqual(['compact', 'clear']);
  expect(fake.commands.filter((one) => one.method === 'agentSession.send').length).toBe(sends);
});

test('after / the agent’s own commands and Orca’s, after $ its skills; a skill named goes with the message', async () => {
  await field().fill('/');
  await expect(conv().locator('.cv-complete-label')).toContainText(['/clear', '/compact', '/review']);
  const labels = await conv().locator('.cv-complete-label').allTextContents();
  expect(labels.filter((one) => one === '/goal' || one === '/every')).toEqual([]);
  await field().fill('$');
  await expect(conv().locator('.cv-complete-label')).toContainText(['deploy']);
  await shoot('skills');
  await field().fill('$deploy the site');
  await expect(conv().locator('.cv-complete-label')).toHaveCount(0);
  await field().press('Enter');
  await expect(conv().locator('.cv-said').last()).toHaveText('You said: $deploy the site');
  expect(fake.userSkills(fake.sessionIds.b).at(-1)?.map((one) => one.name)).toEqual(['deploy']);
});

test('More holds what Orca does for the chat and none of Mozel’s own agents’ entries; Branch off is Orca’s fork', async () => {
  // The harness is Orca's here: not offered on the bar.
  await expect(conv().locator('.cv-tool[title="The harness: what the agent is given"]')).toHaveCount(0);
  await conv().locator('.cv-more-menu').click();
  const labels = await conv().locator('.cv-menu-row .cv-menu-label').allTextContents();
  expect(labels).toEqual(expect.arrayContaining(['Find in chat', 'Save as Markdown…', 'Branch off', 'Make it shorter', 'Close in Orca', 'Open Orca']));
  expect(labels.filter((one) => ['Run in a Sandbox', 'Token limit…', 'A second opinion', 'Agent setup', 'Give It Another Folder…', 'Save as JSON…'].includes(one))).toEqual([]);
  await shoot('more');
  await menuRow('Branch off').click();
  await expect.poll(() => fake.forks().length).toBe(1);
  const branch = `orca-${fake.forks()[0]!.to}`;
  await expect.poll(() => itemOf(branch)).not.toBeNull();
  await expect(mozel.chrome.locator(`.list .item[data-id="${await itemOf(branch)}"]`)).toContainText('second chat (branch)');
  // In front, holding what was said.
  await expect(conv().locator('.cv-said').last()).toHaveText('You said: $deploy the site');
});
