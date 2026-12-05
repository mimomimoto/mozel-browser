// Pictures in a conversation through Orca: dropped on the conversation or pasted into the field,
// they wait beside it as they do for T3 Code, and go with the message into the chat's attachment store by Orca's own
// upload methods (the stand-in, e2e/fixtures/orca-fake.mjs, takes them as Orca 1.4.284's bundled store does); the agent
// sees them and the sent message shows them. A chat whose agent Orca says takes no pictures says so at the drop. Pictures
// of the screen go into MOZEL_SHOTS when it is set.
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
const shoot = async (name: string, what: () => ReturnType<typeof conv>): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await what().screenshot({ path: path.join(SHOTS, `orca-pictures-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

async function open(sessionId: string): Promise<void> {
  const threadId = `orca-${sessionId}`;
  const itemOf = async (): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
  await expect.poll(itemOf).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf()}"]`).click();
  await expect(conv()).toBeVisible();
  await expect(field()).toBeEditable();
}

/** A picture of `width` × `height` in one colour, made by the page, dropped on the conversation as a file from the Finder would be. */
async function drop(width: number, height: number, colour: string): Promise<void> {
  await mozel.chrome.evaluate(
    async ([w, h, fill]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d')!;
      context.fillStyle = fill;
      context.fillRect(0, 0, w, h);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'dropped.png', { type: 'image/png' }));
      const target = document.querySelector('.pane.active .cv')!;
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    [width, height, colour] as const,
  );
}

/** A picture pasted into the field, as ⌘V gives one copied from a page. */
async function paste(width: number, height: number, colour: string): Promise<void> {
  await mozel.chrome.evaluate(
    async ([w, h, fill]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d')!;
      context.fillStyle = fill;
      context.fillRect(0, 0, w, h);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'image.png', { type: 'image/png' }));
      document.querySelector('.pane.active .cv .cv-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [width, height, colour] as const,
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-pictures-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  fake.takesNoPictures(fake.sessionIds.a);
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a picture dropped on an Orca chat and one pasted wait beside the field; sent, Orca keeps them in the chat’s store, the agent sees them, the message shows them', async () => {
  await open(fake.sessionIds.b);
  await drop(4, 3, '#d81e1e');
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  await paste(2, 2, '#1e4fd8');
  await expect(conv().locator('.cv-pic img')).toHaveCount(2);
  // Drawn from their own bytes, both, beside the field.
  await expect.poll(() => mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.pane.active .cv-pic img')].map((img) => img.naturalWidth))).toEqual([4, 2]);
  const toasts = await mozel.chrome.locator('.toast').allTextContents();
  expect(toasts.filter((one) => /picture/i.test(one))).toEqual([]);
  await field().fill('What colours are these?');
  await shoot('waiting', () => conv().locator('.cv-composer'));
  await field().press('Enter');
  // The answer of the stand-in's agent names what it read from the stored files.
  await expect(conv().locator('.cv-said').last()).toHaveText('You said: What colours are these?. I see 2 pictures: 4×3 px, 2×2 px.');
  const stored = fake.stored();
  expect(stored.map((one) => [one.sessionId, one.byteLength > 0])).toEqual([
    [fake.sessionIds.b, true],
    [fake.sessionIds.b, true],
  ]);
  expect(fake.userBlocks(fake.sessionIds.b).at(-1)).toEqual([{ type: 'text', text: 'What colours are these?' }, { type: 'image-ref', path: stored[0]!.path }, { type: 'image-ref', path: stored[1]!.path }]);
  // The sent message shows both, read back from Orca's store; nothing waits beside the field any more.
  const sent = conv().locator('.cv-you').last();
  await expect(sent.locator('.cv-you-pics img')).toHaveCount(2);
  await expect.poll(() => sent.evaluate((el) => [...el.querySelectorAll<HTMLImageElement>('.cv-you-pics img')].map((img) => img.naturalWidth))).toEqual([4, 2]);
  await expect(conv().locator('.cv-pic')).toHaveCount(0);
  await shoot('sent', () => conv());
});

test('a picture alone goes as a message of its own', async () => {
  await open(fake.sessionIds.b);
  await drop(3, 3, '#1ed84f');
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  await field().press('Enter');
  await expect(conv().locator('.cv-said').last()).toHaveText('I see a picture: 3×3 px.');
  expect(fake.userBlocks(fake.sessionIds.b).at(-1)?.map((one) => one.type)).toEqual(['image-ref']);
});

test('a chat begun from Mozel with a picture, Orca slow to begin its turn: the first message stands with its picture, and the answer after it', async () => {
  fake.turnsStartAfter(1500);
  const data = await mozel.chrome.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 5;
    canvas.height = 5;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#d8b41e';
    context.fillRect(0, 0, 5, 5);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const { taskId } = (await bridge('task:create', { prompt: 'What is this?', presetId: 'claude', cwd: fake.projectRoot, isolation: 'local', title: 'Begun with a picture', start: { access: 'supervised' }, images: [{ mediaType: 'image/png', data }] })) as { taskId: string };
  const item = async (): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((one) => one.threadId === taskId)?.id ?? null;
  await expect.poll(item).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await item()}"]`).click();
  // (Mozel's hidden note of what it is rides after the first words of a chat it begins: the stand-in says it back.)
  await expect(conv().locator('.cv-said').last()).toHaveText(/^You said: What is this\?[\s\S]*I see a picture: 5×5 px\.$/);
  const first = conv().locator('.cv-you').first();
  await expect(first.locator('.cv-you-text')).toHaveText('What is this?');
  await expect(first.locator('.cv-you-pics img')).toHaveCount(1);
  await expect.poll(() => first.evaluate((el) => el.querySelector<HTMLImageElement>('.cv-you-pics img')?.naturalWidth ?? 0)).toBe(5);
  fake.turnsStartAfter(0);
  await shoot('begun', () => conv());
});

test('a picture dropped on a chat whose agent Orca says takes none is said so, and nothing waits beside the field', async () => {
  await open(fake.sessionIds.a);
  await expect.poll(() => bridge('agent:view', { threadId: `orca-${fake.sessionIds.a}` }).then((view) => (view as { capabilities: { images: boolean } }).capabilities.images)).toBe(false);
  await drop(4, 3, '#d81e1e');
  await expect(mozel.chrome.locator('.toast')).toContainText('This chat’s agent takes no pictures in Orca: only words go to it');
  await expect(conv().locator('.cv-pic')).toHaveCount(0);
  expect(fake.stored().length).toBe(4);
  if (SHOTS) {
    for (const scheme of ['light', 'dark'] as const) {
      await mozel.chrome.emulateMedia({ colorScheme: scheme });
      await drop(4, 3, '#d81e1e');
      await mozel.chrome.waitForTimeout(300);
      await mozel.chrome.screenshot({ path: path.join(SHOTS, `orca-pictures-refused-${scheme}.png`) });
    }
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  }
});
