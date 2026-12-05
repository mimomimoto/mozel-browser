// Send Now in a chat through a real Orca, never in a plain run: it starts real agent runs, on Claude
// Haiku only. A fresh Mozel profile is paired with an access link of Orca's for this computer; a chat is begun on Haiku in
// a scratch project Orca knows with a long count (the model Orca reports is printed as soon as the turn runs, and the run
// stops unless it is Haiku; a chat begun without words is not used: Mozel's hidden note alone would start a run of its
// own), and while it runs a message with a picture goes with Send Now (Orca's steer). What Orca did with the run at work
// and with the message is printed and photographed. What it needs (nothing of it is ever printed):
//   MOZEL_ORCA_REAL_DIR     a private folder with `pair-mozel.json` (`{ pairUrl }`, an access link for this computer)
//   MOZEL_ORCA_REAL_PARENT  a scratch folder for the profile (and a project, when none is named)
//   MOZEL_ORCA_REAL_RUNS    where each run is counted (a log file)
//   MOZEL_ORCA_REAL_ROOT    a scratch project Orca knows already (else one is made and added)
//   MOZEL_ORCA_DATA         Orca's data folder (default ~/Library/Application Support/orca)
//   MOZEL_SHOTS             pictures, light and dark
// The chat is left open in Orca (MOZEL_ORCA_REAL_CLOSE=1 closes it at the end; Orca keeps it).
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { AgentView } from '../src/shared/ipc.ts';
import { launchMozel, type App } from './helpers.ts';

const DIR = process.env['MOZEL_ORCA_REAL_DIR'] ?? '';
const PARENT = process.env['MOZEL_ORCA_REAL_PARENT'] ?? '';
const RUNS = process.env['MOZEL_ORCA_REAL_RUNS'] ?? '';
const ROOT = process.env['MOZEL_ORCA_REAL_ROOT'] ?? '';
const DATA = process.env['MOZEL_ORCA_DATA'] ?? path.join(os.homedir(), 'Library/Application Support/orca');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MODEL = 'claude-haiku-5-5';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36);

test.skip(!DIR || !PARENT || !RUNS, 'needs a real Orca: MOZEL_ORCA_REAL_DIR, MOZEL_ORCA_REAL_PARENT and MOZEL_ORCA_REAL_RUNS');
test.describe.configure({ mode: 'serial', timeout: 10 * 60_000 });

let mozel: App;
let a = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const note = (what: string): void => appendFileSync(RUNS, `${new Date().toISOString()} ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `orca-interrupt-real-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};
/** The model Orca reports for the chat, printed; the test stops when it is not Haiku. */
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
/** What the chat holds now, as Mozel shows it: each turn's state, and the words and pictures of its messages and answers. */
const print = async (when: string): Promise<void> => {
  const thread = (await view(a))?.thread;
  const turns = (thread?.turns ?? []).map((turn) => ({
    status: turn.status,
    said: (thread?.entries ?? []).filter((entry) => entry.turn === turn.id && (entry.kind === 'user' || entry.kind === 'text' || entry.kind === 'notice')).map((entry) => `${entry.kind}: ${('text' in entry ? entry.text : '').slice(0, 60).replace(/\s+/g, ' ')}${entry.kind === 'user' && entry.images.length > 0 ? ` [${entry.images.length} picture]` : ''}`),
  }));
  console.log(`[real] ${when}: ${JSON.stringify(turns)}`);
};

test.beforeAll(async () => {
  mozel = await launchMozel(mkdtempSync(path.join(PARENT, 'profile-')), { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: DATA } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 30_000 }).toBe('connected');
});

test.afterAll(async () => {
  if (process.env['MOZEL_ORCA_REAL_CLOSE'] === '1' && a) {
    const item = await itemOf(a).catch(() => null);
    if (item) await bridge('t3:thread', { itemId: item, action: 'archive' }).catch(() => undefined);
  }
  await mozel?.close();
});

test('while a long count runs, Send Now takes a message with a picture into the chat at once', async () => {
  let root = ROOT;
  if (!root || !existsSync(root)) {
    const name = `mozel-interrupt-${TAG}`;
    await bridge('project:new', { name, parent: PARENT, git: true, hostIds: ['orca'] });
    root = path.join(PARENT, name);
  }
  note('RUN 1: a chat begun on Haiku with a long count');
  const { taskId } = (await bridge('task:create', { prompt: 'Count from 1 to 500 in English words, one number per line. No tools, no other words.', presetId: 'claude', cwd: root, isolation: 'local', title: `Mozel interrupt ${TAG}`, start: { model: MODEL, access: 'supervised' } })) as { taskId: string };
  a = taskId;
  console.log(`[real] chat ${a}`);
  await expect.poll(() => itemOf(a), { timeout: 30_000 }).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(a)}"]`).click();
  await expect(field()).toBeEditable();
  await expect.poll(async () => (await view(a))?.thread.turns.at(-1)?.status ?? null, { timeout: 60_000 }).toBe('running');
  await haikuOrStop(a, 'in run 1');
  await expect.poll(async () => {
    const thread = (await view(a))?.thread;
    return (thread?.entries ?? []).filter((entry) => entry.kind === 'text' && entry.turn === thread?.turns.at(-1)?.id).length;
  }, { timeout: 120_000 }).toBeGreaterThan(0);
  // A green picture and the words, then Send Now beside the send button (the same as T3's steer).
  await mozel.chrome.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#14c83c';
    context.fillRect(0, 0, 16, 16);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((one) => resolve(one!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'colour.png', { type: 'image/png' }));
    const target = document.querySelector('.pane.active .cv')!;
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  await field().fill('Stop counting. What colour is this picture? Reply with only the colour’s name in English, one word.');
  await expect(conv().locator('.cv-steer')).toBeVisible();
  await shoot('01-send-now');
  note('RUN 2: Send Now with a green picture while the count runs');
  await conv().locator('.cv-steer').click();
  await print('right after Send Now');
  // Waited for by its answer, not by the line's state: between the stopped run and the new turn the chat is at rest a moment.
  await expect.poll(async () => ((await view(a))?.thread.turns ?? []).length, { timeout: RUN_MS }).toBeGreaterThan(1);
  await expect.poll(async () => (await view(a))?.thread.turns.at(-1)?.status, { timeout: RUN_MS }).toBe('completed');
  await print('at rest');
  await shoot('02-after');
  const thread = (await view(a))?.thread;
  const answers = (thread?.entries ?? []).filter((entry) => entry.kind === 'text').map((entry) => ('text' in entry ? entry.text : ''));
  console.log(`[real] last answer: ${answers.at(-1)?.slice(-80)}`);
  expect(answers.join(' ')).toMatch(/green/i);
});
