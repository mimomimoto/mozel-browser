// What T3 Code's own chat shows of a request that Mozel's did not, against the stand-in for T3
// (e2e/fixtures/t3-fake.mjs, run3 of the real T3 Code 0.1.11 with the fields of T3's contracts put on): an answer's
// warning and why it asks under full access, a request its provider can no longer take an answer to (its presses off), and
// a question's option preview with the agent's proposed answer, sent as it stands. Pictures go into MOZEL_SHOTS.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
let a = '';
let b = '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const ask = () => conv().locator('.cv-ask');
const responds = () => fake.commands.filter((one) => one['type'] === 'runtime-request.respond');
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};
const open = async (threadId: string): Promise<void> => {
  await row((await itemOf(threadId))!).click();
  await expect(conv()).toBeVisible();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-requests-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 40 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  await mozel.chrome.keyboard.press('Escape');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('an approval says T3’s warning of an answer and why it asks although the conversation has full access', async () => {
  await open(a);
  const options = [{ decision: 'accept', label: 'Approve' }, { decision: 'acceptForSession', label: 'This session', warning: 'Every later edit of this session goes through unasked.' }, { decision: 'decline', label: 'Decline' }];
  void fake.approvalWaits(fake.threadIds.a, 'Write the file, please', { approval: { options, fullAccessOverride: 'provider_check' } });
  await expect(ask()).toBeVisible();
  await expect(ask().locator('.cv-ask-warning')).toHaveText('This session: Every later edit of this session goes through unasked.');
  await ask().locator('.cv-ask-whyasked summary').click();
  await expect(ask().locator('.cv-ask-whyasked p')).toHaveText(/^Full access skips approvals, but the agent still stops for a few safety checks of its own/);
  await shoot('t3-approval-why');
  await ask().locator('button[data-choice="allow"]').first().click();
  await expect.poll(() => responds().length).toBe(1);
  await expect(ask()).toBeHidden();
});

test('a request whose provider is gone says so in T3’s words, and its presses are off', async () => {
  await open(b);
  void fake.approvalWaits(fake.threadIds.b, 'Write the file, please', { request: { responseCapability: { type: 'not_resumable', reason: 'provider session ended' } } });
  await expect(ask()).toBeVisible();
  await expect(ask().locator('.cv-ask-stale')).toHaveText('Provider process is gone. Interrupt or restart the run to respond.');
  const presses = ask().locator('.cv-ask-actions button');
  expect(await presses.count()).toBeGreaterThan(0);
  for (const button of await presses.all()) await expect(button).toBeDisabled();
  await shoot('t3-approval-gone');
  await conv().locator('.cv-stop, button[title^="Stop"]').first().click().catch(() => undefined);
});

test('a question shows what an option would make and stands with the agent’s proposed answer, sent as it stands', async () => {
  await open(a);
  const before = responds().length;
  const questions = [{ id: 'Name?', header: 'Name', question: 'What should the notes file be called?', options: [{ label: 'notes.md', description: 'Markdown', preview: '# Notes\n\n- first line' }, { label: 'notes.txt', description: 'Plain text' }], multiSelect: false, initialAnswer: 'changelog.md' }];
  void fake.questionWaits(fake.threadIds.a, 'Ask me a question, please', { questions });
  await expect(ask().locator('.cv-option')).toHaveCount(2);
  await expect(ask().locator('.cv-option').first().locator('.cv-option-preview')).toHaveText('# Notes\n\n- first line');
  await expect(ask().locator('.cv-other-input')).toHaveValue('changelog.md');
  await shoot('t3-question-preview');
  await ask().locator('.cv-q-next').click();
  await expect.poll(() => responds().length).toBe(before + 1);
  expect(Object.values((responds().at(-1)!['answers'] ?? {}) as Record<string, unknown>)).toEqual(['changelog.md']);
});
