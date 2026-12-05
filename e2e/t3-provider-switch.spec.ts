// Another provider from the model's chip, against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs): the chip's
// menu lists Codex's models under Codex's name and mark (T3's composer offers the other provider instances when the
// thread supports a handoff); a pick shows Codex's model on the chip at once, sends nothing until the next message, and
// that message carries Codex's instance; T3 then moves the thread and the chip stays Codex's.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const chip = () => conv().locator('.cv-pick.model');
const menuRow = (label: RegExp) => mozel.chrome.locator('.cv-menu .cv-menu-row').filter({ has: mozel.chrome.locator('.cv-menu-label', { hasText: label }) });
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
let a = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-switch-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 40 });
  a = `t3-${fake.threadIds.a}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null).toBe(true);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('the model chip lists Codex’s models under Codex’s mark; a pick shows on the chip and goes with the next message as Codex’s', async () => {
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  await expect(conv().locator('.cv-turn')).toHaveCount(2);
  await expect(chip()).toHaveText(/^Claude Haiku 5\.5$/);
  await expect(chip().locator('.pvm').first()).toHaveAttribute('data-mark', 'claude');

  await chip().click();
  // Codex's heading row, with its mark, says what happens; its models follow, each with Codex's mark.
  const heading = menuRow(/^Codex$/);
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute('aria-disabled', 'true');
  await expect(heading.locator('.cv-menu-says')).toHaveText('Your next message goes to it, with what was said here');
  await expect(heading.locator('.pvm')).toHaveAttribute('data-mark', 'openai');
  await expect(menuRow(/^GPT-6\.2-Sol$/).locator('.pvm')).toHaveAttribute('data-mark', 'openai');
  await heading.scrollIntoViewIfNeeded();
  await shoot('t3-switch-menu');
  const before = fake.commands.length;
  await menuRow(/^GPT-6\.2-Sol$/).click();

  // The chip is Codex's at once; nothing has gone to T3 yet (T3 takes another provider with a message).
  await expect(chip()).toHaveText(/^GPT-6\.2-Sol/);
  await expect(chip().locator('.pvm').first()).toHaveAttribute('data-mark', 'openai');
  expect(fake.commands.slice(before).filter((one) => one['type'] === 'thread.model-selection.set')).toEqual([]);
  // Its menu now holds Codex's models and offers Claude to go back to.
  await chip().click();
  await expect(menuRow(/^GPT-6-Astra$/)).toBeVisible();
  await expect(menuRow(/^Claude$/)).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');

  await conv().locator('.cv-input').fill('Go on in Codex');
  await conv().locator('.cv-input').press('Enter');
  await expect.poll(() => (dispatches().at(-1)?.['modelSelection'] as { instanceId?: string } | undefined)?.instanceId).toBe('codex');
  expect((dispatches().at(-1)!['modelSelection'] as { model: string }).model).toBe('gpt-6.2-sol');
  // T3 moved the thread: its row runs on Codex, and the chip stays Codex's.
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.runsOn?.agent).toBe('codex');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 20_000 }).toBe('idle');
  // The message stands as the third turn, and the earlier turns keep their model's name (Claude's, not its id).
  await expect(conv().locator('.cv-turn')).toHaveCount(3);
  await expect(conv().locator('.cv-turn').first()).toContainText('Claude Haiku 5.5');
  await expect(chip()).toHaveText(/^GPT-6\.2-Sol/);
  await expect(chip().locator('.pvm').first()).toHaveAttribute('data-mark', 'openai');
  await shoot('t3-switch-after');
});
