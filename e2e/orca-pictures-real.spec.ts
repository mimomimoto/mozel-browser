// Pictures, the queue, Make It Shorter and Branch Off in a chat through Orca, against a real Orca (never in a plain
// run: it starts real agent runs, on Claude Haiku only). A fresh Mozel profile is paired with an access link of Orca's
// for this computer, a scratch project is made and added to Orca (`project:new`, Orca's `repo.add`), and in one chat
// there: a chat begun with a red picture, a blue one dropped on the conversation, a queued message changed and taken
// out while a run works, Make It Shorter (Orca's `/compact`) and Branch Off (Orca's fork). Before each run the model
// Orca reports for the chat is printed, and the run stops when it is not Haiku. What it needs (nothing of it is ever
// printed):
//   MOZEL_ORCA_REAL_DIR     a private folder with `pair-mozel.json` (`{ pairUrl }`, an access link for this computer)
//   MOZEL_ORCA_REAL_PARENT  a scratch folder the test project is made in
//   MOZEL_ORCA_REAL_RUNS    where each run is counted (a log file)
//   MOZEL_ORCA_DATA         Orca's data folder (default ~/Library/Application Support/orca)
//   MOZEL_SHOTS             pictures at each point
//   MOZEL_ORCA_REAL_PROFILE a Mozel profile to use again (else a new one in the parent folder)
//   MOZEL_ORCA_REAL_ROOT    a scratch project Orca knows already (else one is made and added)
//   MOZEL_ORCA_REAL_CHAT    a chat of an earlier run to go on in (the first test is then left out)
//   MOZEL_ORCA_REAL_CLOSE   1: the chats made are closed in Orca at the end (Orca keeps them)
// The scratch project stays in Orca's list (a paired device removes none).
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { crc32 } from '../src/shared/apng.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { launchMozel, type App } from './helpers.ts';

const DIR = process.env['MOZEL_ORCA_REAL_DIR'] ?? '';
const PARENT = process.env['MOZEL_ORCA_REAL_PARENT'] ?? '';
const RUNS = process.env['MOZEL_ORCA_REAL_RUNS'] ?? '';
const DATA = process.env['MOZEL_ORCA_DATA'] ?? path.join(os.homedir(), 'Library/Application Support/orca');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MODEL = 'claude-haiku-5-5';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36);
const PROFILE = process.env['MOZEL_ORCA_REAL_PROFILE'] ?? '';
const ROOT = process.env['MOZEL_ORCA_REAL_ROOT'] ?? '';
const CHAT = process.env['MOZEL_ORCA_REAL_CHAT'] ?? '';

test.skip(!DIR || !PARENT || !RUNS, 'needs a real Orca: MOZEL_ORCA_REAL_DIR, MOZEL_ORCA_REAL_PARENT and MOZEL_ORCA_REAL_RUNS');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let a = CHAT;
const made: string[] = [];

/** A PNG of one colour, `size` × `size`. */
function png(size: number, rgb: [number, number, number]): string {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const line = async (id: string) => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const lastSaid = () => conv().locator('.cv-turn').last().locator('.cv-said').last();
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');
const note = (what: string): void => appendFileSync(RUNS, `${new Date().toISOString()} ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `orca-real-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};
/** The model Orca reports for the chat (its options' current model, then the last turn's), printed; the test stops when it is not Haiku. */
const haikuOrStop = async (id: string, before: string): Promise<void> => {
  const thread = (await view(id))?.thread;
  const said = thread?.turns.at(-1)?.model ?? thread?.runningModel ?? thread?.model ?? null;
  console.log(`[real] model Orca reports ${before}: ${said}`);
  note(`model reported ${before}: ${said}`);
  if (said !== MODEL) {
    await bridge('agent:interrupt', { threadId: id }).catch(() => undefined);
    throw new Error(`Orca reports ${said}, not ${MODEL}: stopped`);
  }
};
async function drop(rgb: string): Promise<void> {
  await mozel.chrome.evaluate(async (fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, 16, 16);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((one) => resolve(one!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'colour.png', { type: 'image/png' }));
    const target = document.querySelector('.pane.active .cv')!;
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, rgb);
}

test.beforeAll(async () => {
  const profile = PROFILE || mkdtempSync(path.join(PARENT, 'profile-'));
  console.log(`[real] profile ${path.basename(profile)}`);
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: DATA } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 30_000 }).toBe('connected');
  if (CHAT) {
    await expect.poll(() => itemOf(CHAT), { timeout: 30_000 }).not.toBeNull();
    await mozel.chrome.locator(`.list .item[data-id="${await itemOf(CHAT)}"]`).click();
    await expect(conv()).toBeVisible();
  }
});

test.afterAll(async () => {
  // The chats made here are closed in Orca when asked (Orca keeps them); the project stays.
  for (const id of process.env['MOZEL_ORCA_REAL_CLOSE'] === '1' ? [...made, ...(CHAT ? [CHAT] : [])] : []) {
    const item = await itemOf(id).catch(() => null);
    if (item) await bridge('t3:thread', { itemId: item, action: 'archive' }).catch(() => undefined);
  }
  await mozel?.close();
});

test('a scratch project Orca knows, a chat begun on Haiku with a red picture: the agent names its colour, the message shows it', async () => {
  test.skip(CHAT !== '', 'goes on in the chat of an earlier run');
  let root = ROOT;
  if (!root || !existsSync(root)) {
    const name = `mozel-pictures-${TAG}`;
    await bridge('project:new', { name, parent: PARENT, git: true, hostIds: ['orca'] });
    root = path.join(PARENT, name);
  }
  console.log(`[real] project ${path.basename(root)}`);
  // Orca offers Haiku on its Claude agent: else nothing runs.
  const offered = async (): Promise<string[]> => ((await bridge('hosts:catalog')) as Array<{ hostId: string; providers: Array<{ models: Array<{ id: string }> }> }>).find((one) => one.hostId === 'orca')?.providers.flatMap((one) => one.models.map((m) => m.id)) ?? [];
  await expect.poll(offered, { timeout: 60_000 }).toContain(MODEL);
  console.log(`[real] Orca offers ${MODEL}: true`);
  note('RUN 1: launch with a red picture');
  const { taskId } = (await bridge('task:create', { prompt: 'What colour is this picture? Reply with only the colour’s name in English, one word.', presetId: 'claude', cwd: root, isolation: 'local', title: `Mozel pictures ${TAG}`, start: { model: MODEL, access: 'supervised' }, images: [{ mediaType: 'image/png', data: png(16, [220, 20, 20]) }] })) as { taskId: string };
  a = taskId;
  made.push(a);
  console.log(`[real] chat ${a}`);
  await expect.poll(() => itemOf(a), { timeout: 30_000 }).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(a)}"]`).click();
  await expect(conv()).toBeVisible();
  await expect.poll(async () => (await view(a))?.thread.turns.length ?? 0, { timeout: 60_000 }).toBeGreaterThan(0);
  await haikuOrStop(a, 'in run 1');
  await idle(a);
  await expect(lastSaid()).toHaveText(/red/i);
  console.log(`[real] run 1 answer: ${await lastSaid().textContent()}`);
  const users = ((await view(a))?.thread.entries ?? []).filter((one) => one.kind === 'user').map((one) => ({ text: (one as { text: string }).text.slice(0, 80), images: (one as { images: string[] }).images.length }));
  console.log(`[real] the chat's messages as Mozel holds them: ${JSON.stringify(users)}`);
  await shoot('01-launched-red');
  await expect(conv().locator('.cv-you').first().locator('.cv-you-pics img')).toHaveCount(1);
});

test('a blue picture dropped on the conversation goes with the next message, and the agent names its colour', async () => {
  // The first message stands with its red picture, read back from Orca's store.
  await expect(conv().locator('.cv-you').first().locator('.cv-you-pics img')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => conv().locator('.cv-you').first().evaluate((el) => el.querySelector<HTMLImageElement>('.cv-you-pics img')?.naturalWidth ?? 0)).toBe(16);
  await haikuOrStop(a, 'before run 2');
  await drop('#1438dc');
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  await field().fill('And this one? Reply with only the colour’s name in English, one word.');
  await shoot('02-dropped-blue');
  note('RUN 2: a dropped blue picture');
  await field().press('Enter');
  await expect.poll(async () => (await line(a))?.status, { timeout: 60_000 }).not.toBe('idle');
  await idle(a);
  await expect(lastSaid()).toHaveText(/blue/i);
  console.log(`[real] run 2 answer: ${await lastSaid().textContent()}`);
  // The message stands in its own turn, above its answer, with its picture.
  await expect(conv().locator('.cv-turn').last().locator('.cv-you .cv-you-pics img')).toHaveCount(1);
  await shoot('03-answered-blue');
});

test('while a run works, a queued message is changed and taken out in Orca’s queue; then the run is stopped', async () => {
  await haikuOrStop(a, 'before run 3');
  note('RUN 3: a long answer with a dropped green picture, stopped (queue edit and delete meanwhile)');
  await drop('#14c83c');
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  await field().fill('Name the colour of this picture in one word, then count from 1 to 400 in words, one number per line. No tools.');
  await field().press('Enter');
  await expect.poll(async () => (await line(a))?.status, { timeout: 60_000 }).toBe('working');
  // While it works, the message stands in its own turn with its picture (Orca begins the turn seconds after the message).
  await expect(conv().locator('.cv-turn').last().locator('.cv-you .cv-you-pics img')).toHaveCount(1, { timeout: 60_000 });
  await expect(conv().locator('.cv-turn').last().locator('.cv-you-text')).toContainText('Name the colour of this picture');
  await field().fill('Reply with only the word: first');
  await field().press('Enter');
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Reply with only the word: first'], { timeout: 30_000 });
  await conv().locator('.cv-queued').first().locator('.cv-queued-edit').click();
  await expect(field()).toBeFocused();
  await field().fill('Reply with only the word: changed');
  await field().press('Enter');
  // Orca tells its queue again with the new words.
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['Reply with only the word: changed'], { timeout: 30_000 });
  await shoot('04-queued-changed');
  await conv().locator('.cv-queued').first().getByRole('button', { name: 'Remove from queue' }).click();
  await expect(conv().locator('.cv-queued')).toHaveCount(0, { timeout: 30_000 });
  await conv().locator('.cv-send').click();
  await idle(a);
  // Nothing more ran: the taken-out message was never said.
  await expect(conv().locator('.cv-you-text', { hasText: 'changed' })).toHaveCount(0);
});

test('Make It Shorter is Orca’s /compact, and Branch Off is Orca’s fork: a new chat that knows what was said', async () => {
  await haikuOrStop(a, 'before run 4');
  note('RUN 4: Make it shorter (Orca’s /compact)');
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Make it shorter$/ }) }).click();
  // Orca journals the command as a message, a turn of its own and its status ("Context compacted").
  await expect.poll(async () => ((await view(a))?.thread.entries ?? []).some((one) => one.kind === 'notice' && /compacted/i.test((one as { text: string }).text)), { timeout: RUN_MS }).toBe(true);
  await idle(a);
  const notices = ((await view(a))?.thread.entries ?? []).filter((one) => one.kind === 'notice').map((one) => (one as { text: string }).text);
  console.log(`[real] notices after compact: ${JSON.stringify(notices)}`);
  await shoot('05-compacted');
  const had = new Set(((await bridge('agent:list')) as ThreadSummary[]).map((one) => one.id));
  await conv().locator('.cv-more-menu').click();
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Branch off$/ }) }).click();
  let branch = '';
  await expect.poll(async () => {
    branch = ((await bridge('agent:list')) as ThreadSummary[]).find((one) => !had.has(one.id) && one.title.endsWith('(branch)'))?.id ?? '';
    return branch;
  }, { timeout: 60_000 }).not.toBe('');
  made.push(branch);
  await expect.poll(async () => (await view(branch))?.thread.turns.length ?? 0, { timeout: 60_000 }).toBeGreaterThan(0);
  console.log(`[real] branch turns: ${(await view(branch))?.thread.turns.length}; first chat turns: ${(await view(a))?.thread.turns.length}`);
  await shoot('06-branch');
});
