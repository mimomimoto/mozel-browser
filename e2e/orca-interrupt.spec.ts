// Send Now in a chat through Orca while a run works, as T3 Code's chats offer steering: Return
// queues as before; Send Now beside the send button (or ⌘Return) is Orca's steer, which stops the run and makes the
// message the next turn (as the real Orca 1.4.284 does); the stopped turn is drawn as stopped, not failed, and the
// message stands in its own turn with its picture and its long paste. A queued message's Send Now does the same, and a
// bot's chat behaves as any chat. Against the stand-in (e2e/fixtures/orca-fake.mjs). Pictures go into MOZEL_SHOTS when
// it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const STEER = 'Stop this turn and send it now: the agent answers it next';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const turns = () => conv().locator('.cv-turn');
const status = async (threadId: string): Promise<string | undefined> => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === threadId)?.status;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await conv().screenshot({ path: path.join(SHOTS, `orca-interrupt-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

async function open(threadId: string): Promise<void> {
  await expect.poll(() => itemOf(threadId)).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(threadId)}"]`).click();
  await expect(conv()).toBeVisible();
  await expect(field()).toBeEditable();
}

/** A long run at work: the stand-in's story, begun from the field; waited for until Orca has begun its turn. */
async function storyRuns(threadId: string): Promise<void> {
  fake.nextRun({ kind: 'story' });
  await field().fill('Tell a long story');
  await field().press('Enter');
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop');
  // (A bot's chat is not in the list of chats: its turn is shown in the conversation.)
  void threadId;
  await expect(turns().last()).toContainText('Piece 1 of the story');
}

async function dropPicture(): Promise<void> {
  await mozel.chrome.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 3);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((one) => resolve(one!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'dropped.png', { type: 'image/png' }));
    const target = document.querySelector('.pane.active .cv')!;
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
}

async function pasteLong(words: string): Promise<void> {
  await mozel.chrome.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.querySelector('.pane.active .cv .cv-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, words);
}

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-interrupt-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('while a run works, Return queues and Send Now stops the run: the stopped turn says so, the message with its picture and paste stands in its own turn', async () => {
  const b = `orca-${fake.sessionIds.b}`;
  await open(b);
  await storyRuns(b);
  // Return: after the run, as before.
  await field().fill('Afterwards');
  await field().press('Enter');
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Afterwards']);
  // Words, a picture and a long paste; Send Now beside the send button, in Orca's words.
  await field().fill('Stop. What is in these?');
  await dropPicture();
  await pasteLong(Array.from({ length: 60 }, (_, n) => `line ${n + 1} of a long paste`).join('\n'));
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  const now = conv().locator('.cv-steer');
  await expect(now).toBeVisible();
  await expect(now).toHaveText('Send now');
  await expect(now).toHaveAttribute('title', STEER);
  await shoot('send-now');
  await now.click();
  // The run stopped, as a stop is drawn (not a failure); the message its own turn with what went with it; its answer.
  await expect(turns().nth(0).locator('.cv-notice.divider')).toHaveText('Run interrupted · Stopped by user');
  await expect(turns().nth(0).locator('.cv-notice.error')).toHaveCount(0);
  const second = turns().nth(1);
  await expect(second.locator('.cv-you-text')).toHaveText('Stop. What is in these?');
  await expect(second.locator('.cv-you-pics img')).toHaveCount(1);
  await expect(second.locator('.cv-you-pastes .cv-you-paste')).toHaveCount(1);
  // Its answer (the stand-in's agent names the picture it read; the paste makes the answer long, so it is read from the thread).
  await expect.poll(async () => (((await bridge('agent:view', { threadId: b })) as { thread: { entries: Array<{ kind: string; text?: string }> } }).thread.entries.some((one) => one.kind === 'text' && (one.text ?? '').endsWith('I see a picture: 4×3 px.')))).toBe(true);
  expect(fake.steers().map((one) => one.text.split('\n')[0])).toEqual(['Stop. What is in these?']);
  // The queued message after it, as it waited.
  await expect(turns().nth(2).locator('.cv-said').last()).toHaveText('You said: Afterwards');
  await expect.poll(() => status(b)).toBe('idle');
  await turns().nth(0).locator('.cv-notice.divider').scrollIntoViewIfNeeded();
  await shoot('after');
});

test('⌘Return while a run works is Send Now too; at rest Send Now is not offered', async () => {
  const b = `orca-${fake.sessionIds.b}`;
  await open(b);
  await expect(conv().locator('.cv-steer')).toBeHidden();
  await storyRuns(b);
  const before = await turns().count();
  await field().fill('Now instead');
  await field().press('Meta+Enter');
  await expect(turns()).toHaveCount(before + 1);
  await expect(turns().last().locator('.cv-you-text')).toHaveText('Now instead');
  await expect(turns().nth(before - 1).locator('.cv-notice.divider')).toHaveText('Run interrupted · Stopped by user');
  await expect.poll(() => status(b)).toBe('idle');
});

test('a queued message’s Send now, while the run works, stops it and goes next', async () => {
  const b = `orca-${fake.sessionIds.b}`;
  await open(b);
  await storyRuns(b);
  await field().fill('Queued first');
  await field().press('Enter');
  const queued = conv().locator('.cv-queued').first();
  await expect(queued.locator('.cv-queued-text')).toHaveText('Queued first');
  await expect(queued.locator('.cv-queued-now')).toHaveAttribute('title', STEER);
  const before = await turns().count();
  await queued.locator('.cv-queued-now').click();
  await expect(turns()).toHaveCount(before + 1);
  await expect(turns().last().locator('.cv-you-text')).toHaveText('Queued first');
  await expect(turns().nth(before - 1).locator('.cv-notice.divider')).toHaveText('Run interrupted · Stopped by user');
  await expect(conv().locator('.cv-queued')).toHaveCount(0);
  await expect.poll(() => status(b)).toBe('idle');
});

test('a bot’s chat: Send Now stops its run the same way', async () => {
  const botId = fake.bots.make('Scout', { model: 'claude-haiku-5-5' });
  const row = mozel.chrome.locator(`.sidebar-right .list .item.obt-bot[data-bot="${botId}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  const home = (): string => `orca-${fake.bots.homeOf(botId)}`;
  await expect.poll(() => itemOf(home()), { timeout: 15_000 }).not.toBeNull();
  await expect(field()).toBeEditable();
  // The bot's first run (its kickoff) at rest first.
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'send', { timeout: 15_000 });
  await storyRuns(home());
  const before = await turns().count();
  await field().fill('Bot, stop');
  await conv().locator('.cv-steer').click();
  await expect(turns()).toHaveCount(before + 1);
  await expect(turns().last().locator('.cv-you-text')).toHaveText('Bot, stop');
  await expect(turns().nth(before - 1).locator('.cv-notice.divider')).toHaveText('Run interrupted · Stopped by user');
  await expect(turns().last().locator('.cv-said').last()).toHaveText('You said: Bot, stop');
});
