// A bot's card against a real Orca, never in a plain run: it starts real agent runs, on Claude Haiku
// only. A fresh Mozel profile is paired with an access link of Orca's for this computer; a bot is made from Mozel (Haiku,
// Ask first: its first-run turn is run 1), and in its Home Chat it is asked to propose, not create, a helper bot (run 2;
// its `orca` commands are allowed in Mozel's conversation as they are asked). The card it leaves must stand in Mozel's
// conversation; Create Bot is pressed there, and the helper must be in Orca's list of bots (its own first-run turn is run
// 3). The model Orca reports is printed before each run, and the test stops unless it is Haiku. What Orca journalled for the
// card (its item's body) is printed, to keep as the stand-in's shape. What it needs (nothing of it is ever printed):
//   MOZEL_ORCA_REAL_DIR     a private folder with `pair-mozel.json` (`{ pairUrl }`, an access link for this computer)
//   MOZEL_ORCA_REAL_RUNS    where each run is counted (a log file)
//   MOZEL_ORCA_DATA         Orca's data folder (default ~/Library/Application Support/orca)
//   MOZEL_SHOTS             pictures, light and dark
//   MOZEL_ORCA_FRAMES       a file for the frames that hold the card (`bot-create-offer`), and nothing else of Orca's
// The two bots are left in Orca (named "Mozel card <tag>" and "Card helper <tag>"), for whoever ran it to delete.
import { appendFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { AgentView } from '../src/shared/ipc.ts';
import { launchMozel, type App } from './helpers.ts';

const DIR = process.env['MOZEL_ORCA_REAL_DIR'] ?? '';
const RUNS = process.env['MOZEL_ORCA_REAL_RUNS'] ?? '';
const DATA = process.env['MOZEL_ORCA_DATA'] ?? path.join(os.homedir(), 'Library/Application Support/orca');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MODEL = 'claude-haiku-5-5';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36).slice(-5);
const NAME = `Mozel card ${TAG}`;
const HELPER = `Card helper ${TAG}`;

test.skip(!DIR || !RUNS, 'needs a real Orca: MOZEL_ORCA_REAL_DIR and MOZEL_ORCA_REAL_RUNS');
test.describe.configure({ mode: 'serial', timeout: 15 * 60_000 });

let mozel: App;
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const card = () => conv().locator('.cv-ask .cv-hc-proposal');
const bots = async () => ((await bridge('orca-bots:view')) as { bots: Array<{ id: string; name: string; homeSessionId: string | null; model: string | null }> }).bots;
const counted = (what: string): void => appendFileSync(RUNS, `${new Date().toISOString()} cards-real: ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};
/** The model Orca reports for the chat's latest turn (or the chat), printed and counted before a run goes on. */
const modelOf = async (threadId: string, what: string): Promise<void> => {
  const model = await expect
    .poll(async () => {
      const view = (await bridge('agent:view', { threadId })) as AgentView | null;
      return view?.thread.turns.at(-1)?.model ?? view?.thread.model ?? null;
    }, { timeout: 120_000 })
    .not.toBeNull()
    .then(async () => {
      const view = (await bridge('agent:view', { threadId })) as AgentView | null;
      return view?.thread.turns.at(-1)?.model ?? view?.thread.model ?? null;
    });
  console.log(`[real] model Orca reports ${what}: ${model}`);
  counted(`model reported ${what}: ${model}`);
  if (model !== MODEL) throw new Error(`not Haiku (${model}): stopped`);
};
/** Allows each approval of the chat (its `orca` commands) until `done` says so; a card of a bot's is not one of them. */
const allowUntil = async (done: () => Promise<boolean>, ms = RUN_MS): Promise<void> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await done()) return;
    const button = conv().locator('.cv-ask button[data-choice="allow"]');
    if (await button.isVisible().catch(() => false)) await button.click().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('waited in vain');
};

test.beforeAll(async () => {
  // The frames of the test's own card only (`MOZEL_ORCA_FRAMES_ONLY`), when a file is named: what Orca really sent for it.
  const frames = process.env['MOZEL_ORCA_FRAMES'] ? { MOZEL_ORCA_FRAMES: process.env['MOZEL_ORCA_FRAMES'], MOZEL_ORCA_FRAMES_ONLY: 'bot-create-offer' } : {};
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: DATA, ...frames } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((one) => one.hostId === 'orca')?.kind, { timeout: 30_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
});

test('a bot asked to propose a helper leaves a card in Mozel’s conversation; Create Bot there makes the helper in Orca', async () => {
  const made = (await bridge('orca-bots:create', { name: NAME, agent: 'claude', model: MODEL, access: 'ask' })) as { bot: { id: string }; threadId: string | null };
  counted('RUN 1: the bot’s first-run turn (Orca’s kickoff)');
  const botId = made.bot.id;
  const home = async () => `orca-${(await bots()).find((one) => one.id === botId)?.homeSessionId ?? ''}`;
  await expect.poll(async () => (await bots()).find((one) => one.id === botId)?.homeSessionId ?? null, { timeout: 60_000 }).not.toBeNull();
  await mozel.chrome.locator(`.sidebar-right .item.obt-bot[data-bot="${botId}"]`).click();
  await expect(conv()).toBeVisible();
  await modelOf(await home(), 'before run 1');
  // Its first-run turn ends (its commands allowed here), then the ask.
  await allowUntil(async () => ((await bridge('agent:view', { threadId: await home() })) as AgentView | null)?.thread.status === 'idle');
  await conv().locator('.cv-input').fill(`For a test of my client: with your Orca CLI, PROPOSE (do not create) a new bot named "${HELPER}" whose purpose is "Keeps a short changelog", using \`orca bot create --offer\`. Do nothing else, then reply with the single word done.`);
  counted('RUN 2: asked to propose a helper bot');
  await conv().locator('.cv-input').press('Enter');
  await modelOf(await home(), 'before run 2');
  await allowUntil(async () => card().isVisible());
  // What Orca journalled for it (Mozel's view of the request, and the line it stands under).
  const view = (await bridge('agent:view', { threadId: await home() })) as AgentView | null;
  console.log(`[real] the card: ${JSON.stringify(view?.thread.requests.find((one) => one.kind === 'proposal')).slice(0, 1200)}`);
  await expect(card().locator('.cv-ask-head strong')).toHaveText(`New bot: ${HELPER}`);
  await shoot('real-card');
  await card().locator('.cv-pc-act').click();
  counted('RUN 3: Create Bot pressed in Mozel (the helper’s first-run turn)');
  await expect.poll(async () => (await bots()).some((one) => one.name === HELPER), { timeout: 60_000 }).toBe(true);
  // The helper takes its proposer's model (Mozel's rule for a bot made from a card): what Orca keeps for it, printed.
  const helper = (await bots()).find((one) => one.name === HELPER);
  console.log(`[real] the helper's model as Orca keeps it (its first-run turn, run 3): ${helper?.model ?? 'none'}`);
  counted(`model of run 3 as Orca keeps it: ${helper?.model ?? 'none'}`);
  expect(helper?.model).toBe(MODEL);
  await expect(card()).toHaveCount(0, { timeout: 60_000 });
  await expect(conv().locator('.cv-notice', { hasText: new RegExp(`${HELPER} was created$`) })).toBeVisible({ timeout: 60_000 });
  await shoot('real-card-created');
});
