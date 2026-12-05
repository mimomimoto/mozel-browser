// Orca's bots, against the stand-in for Orca's runtime (e2e/fixtures/orca-fake.mjs and its bots): New bot with one
// sentence, its words its first in its Home Chat, the chips at the last bot's choices; the bot's own head over its chat
// and Orca's start as one line; a write to its soul asked in its words; faces that tell three bots of like names apart;
// a chat's row named by the chat alone; rows that say what each bot does and Orca's rule's summary; New group with
// faces pressed and how it answers; and the room as one thread by post, earlier answers kept, a member that asks shown
// as such.
// Pictures go into MOZEL_SHOTS when it is set (light, then dark).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const KICKOFF = 'Orca: you were just created. Start your first-run setup.';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const rowOf = (botId: string) => right().locator(`.item.obt-bot[data-bot="${botId}"]`);
/** A bot's Settings page, by its row's ⚙ (the row itself opens its Home Chat). */
const pageOf = async (botId: string): Promise<void> => {
  await rowOf(botId).hover();
  await rowOf(botId).locator('.obt-gear').click();
  await expect(page().locator('.obt-settings-head')).toBeVisible();
};
const page = () => mozel.chrome.locator('.obt');
const conv = () => mozel.chrome.locator('.pane.active .cv');
const bar = () => mozel.chrome.locator('.stage-bar .pane-header');
const rule = () => right().locator('.host-rule[data-host="orca"]');
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.waitForTimeout(300);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(400);
};
const ids: Record<string, string> = {};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-picks-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

/** A part's place, size and corners, as the page lays it out. */
const box = (sel: string) =>
  mozel.chrome.evaluate((q) => {
    const el = document.querySelector(q) as HTMLElement;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), radius: getComputedStyle(el).borderRadius, padding: getComputedStyle(el).padding };
  }, sel);

test('New Bot stands as the Agent desk does: its field at the desk field’s place and size, the chips at its foot, the face in the quiet row under it', async () => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  await expect(mozel.chrome.locator('.task-new')).toBeVisible();
  await expect(mozel.chrome.locator('.task-new')).toHaveAttribute('data-sea', /./, { timeout: 10_000 });
  await mozel.chrome.waitForTimeout(400);
  const desk = await box('.task-new .task-composer');
  await mozel.chrome.keyboard.press('Escape');
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  const sheet = page().locator('.obt-new-bot');
  await expect(sheet).toBeVisible();
  // The same sea under it, drawn for this surface.
  await expect(page()).toHaveAttribute('data-sea', /./, { timeout: 10_000 });
  await mozel.chrome.waitForTimeout(400);
  expect(await box('.obt-new-bot .obt-compose')).toEqual(desk);
  // The chips (agent, model, permissions) and Create Bot at the field's foot, where the desk has its chip and Start.
  await expect(sheet.locator('.obt-compose > .stf-foot > .obt-chip')).toHaveCount(3);
  await expect(sheet.locator('.obt-compose > .stf-foot > .obt-create')).toHaveText('Create Bot');
  const start = await box('.obt-new-bot .obt-create');
  expect([start.h, start.radius]).toEqual([32, '9px']);
  // The field's words at the desk prompt's size; the face a quiet row under the field.
  expect(await sheet.locator('.obt-new-purpose').evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
  // (The four team hues; Custom… follows them.)
  await expect(sheet.locator('.obt-quiet .obt-hue[data-hue]')).toHaveCount(4);
  // New Bot Team: the same field, its members and how it answers at its foot.
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await expect(page().locator('.obt-new-group')).toBeVisible();
  const team = await box('.obt-new-group .obt-compose');
  expect([team.x, team.y, team.w, team.radius]).toEqual([desk.x, desk.y, desk.w, desk.radius]);
  await expect(page().locator('.obt-new-group .obt-compose > .stf-foot .obt-modes')).toHaveCount(1);
  await mozel.chrome.keyboard.press('Escape');
});

test('1A: New bot asks for a name and what it is for; Create sends that sentence as its first words in its Home Chat, which opens', async () => {
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  const sheet = page().locator('.obt-new-bot');
  await expect(sheet).toBeVisible();
  // One word for its leave, the conversation field's; Look around said to stay off.
  await expect(sheet.locator('.obt-new-access option:checked')).toHaveText('Supervised');
  await expect(sheet.locator('.obt-note')).toHaveText('It starts in its Home Chat with this as its first words. Look around stays off.');
  await sheet.locator('.obt-new-name').fill('Study Critic');
  // The face follows the name as it is typed, in the hue picked.
  await expect(sheet.locator('.obt-new-face .obt-face')).toHaveText('S');
  await sheet.locator('.obt-hue[data-hue="2"]').click();
  await expect(sheet.locator('.obt-new-face .obt-face')).toHaveClass(/obt-h2/);
  await sheet.locator('.obt-new-model').selectOption('claude-haiku-5-5');
  await sheet.locator('.obt-new-purpose').fill('Reads my drafts and tells me plainly what is unclear, wrong or missing. Short points first.');
  await shoot('picks-1a-new-bot');
  await sheet.locator('.obt-create').click();
  // Its Home Chat is on the stage; the page went.
  await expect(conv()).toBeVisible();
  await expect(page()).toBeHidden();
  const made = fake.bots.bot('Study Critic')!;
  ids['critic'] = made.id;
  expect(made['avatarColor']).toBe('#ac78e3');
  expect(made['launch']).toEqual({ model: 'claude-haiku-5-5' });
  const home = fake.bots.homeOf(made.id)!;
  // Orca's start first, then the sentence: the bot's first words from its owner.
  await expect.poll(() => fake.userTexts(home).map((one) => one.text)).toEqual([KICKOFF, 'Reads my drafts and tells me plainly what is unclear, wrong or missing. Short points first.']);
});

test('2A: the chat’s head is the bot’s own (face, name, chat, what it runs on and may do, Memory, Settings); Orca’s start is one line, not a bubble of the user’s', async () => {
  const critic = ids['critic']!;
  await expect(bar().locator('.pane-address.bot-head')).toBeVisible();
  await expect(bar().locator('.pane-address .host')).toHaveText('Study Critic');
  await expect(bar().locator('.pane-address .pane-title')).toHaveText('Home Chat');
  await expect(bar().locator('.pane-address .note')).toHaveText('Claude · Haiku 5.5 · Supervised');
  await expect(bar().locator('.pane-address .lead .obt-face')).toHaveClass(/obt-h2/);
  await expect(bar().locator('.obt-pill-memory')).toHaveText('Memory');
  await expect(bar().locator('.obt-pill-page')).toHaveText('Settings');
  await expect(conv().locator('.cv-made-turn')).toHaveText('Made in Orca · its first-run setup began');
  await expect(conv().locator('.cv-you', { hasText: KICKOFF })).toHaveCount(0);
  // The sentence is the user's own bubble.
  await expect(conv().locator('.cv-you').first()).toContainText('Reads my drafts');
  await shoot('picks-2a-chat-head');
  // Settings opens the bot's Settings page; Memory, at its memory.
  await bar().locator('.obt-pill-page').click();
  await expect(page().locator('.obt-open-chat .obt-back-name')).toHaveText('Study Critic');
  await expect(page().locator('.obt-title')).toHaveText('Settings');
  await expect(rowOf(critic)).toHaveClass(/showing/);
});

test('2A: a write the bot asks to its own SOUL.md is said in its words, with what it would write as text, not JSON; its row asks and counts it', async () => {
  const critic = ids['critic']!;
  // Its row opens its Home Chat.
  await rowOf(critic).click();
  await expect(page()).toBeHidden();
  await expect(conv()).toBeVisible();
  const home = fake.bots.homeOf(critic)!;
  void fake.approvalWaits(home, 'Write down what you are for', 'SOUL.md', 'Critic gives clear, honest feedback on drafts. I check accuracy, clarity and gaps, and report the main points first.');
  await expect(conv().locator('.cv-ask .cv-bot-write strong')).toHaveText('Study Critic wants to write down what it is for');
  await expect(conv().locator('.cv-ask .cv-bot-write-text')).toHaveText('Critic gives clear, honest feedback on drafts. I check accuracy, clarity and gaps, and report the main points first.');
  await expect(conv().locator('.cv-ask .cv-ask-detail')).toHaveCount(0);
  await expect(conv().locator('.cv-ask')).not.toContainText('file_path');
  // Its row asks, counted (Orca's items count stays 0), and Orca's rule sums it up.
  await expect(rowOf(critic).locator('.item-line-text')).toHaveText('Asks: write down what it is for?');
  await expect(rowOf(critic).locator('.obt-needs')).toHaveText('1');
  await expect(rule().locator('.obt-sum-words')).toHaveText('1 at work · 1 ask');
  await expect(bar().locator('.obt-pill-needs')).toContainText('Needs you');
  await shoot('picks-2a-soul-approval');
  await conv().locator('.cv-ask button[data-choice="allow"]').click();
  await expect.poll(() => fake.pendingOf(home)).toBeNull();
  await expect(rowOf(critic).locator('.obt-needs')).toHaveCount(0);
});

test('faces: three bots of like names each wear their own face (Sc, Sr, C) in their own hue, everywhere one stands', async () => {
  ids['scout'] = fake.bots.make('Study Scout', { model: 'claude-haiku-5-5' });
  ids['scribe'] = fake.bots.make('Study Scribe', { model: 'claude-haiku-5-5' });
  await expect(right().locator('.item.obt-bot[data-bot]')).toHaveCount(3, { timeout: 15_000 });
  const faces = await right().evaluate((list) => [...list.querySelectorAll('.item.obt-bot[data-bot] .obt-ico .obt-face')].map((el) => [el.textContent, [...el.classList].find((one) => /^obt-h\d$/.test(one))]));
  expect(faces).toEqual([
    ['C', 'obt-h2'],
    ['Sc', 'obt-h0'],
    ['Sr', 'obt-h1'],
  ]);
  // The page's head wears the same face.
  await pageOf(ids['scout']);
  await expect(page().locator('.obt-head .obt-face')).toHaveText('Sc');
  await shoot('picks-faces');
});

test('a bot’s Home Chat is its row, never a row under it; no row says the bot’s name twice', async () => {
  const critic = ids['critic']!;
  await expect(right().locator(`.obt-nest[data-of="${critic}"] .item`)).toHaveCount(0);
  await expect(right().locator('.label', { hasText: /Home Chat/ })).toHaveCount(0);
});

test('4A: a working bot’s row says what it does with a line in its colour; one that waits says what for; Orca’s rule: “2 at work · 1 ask”', async () => {
  const scout = ids['scout']!;
  const scribe = ids['scribe']!;
  // Each Home Chat opened once (Orca makes it on first use), then one tells a long story, the other asks to write.
  await bridge('orca-bots:chat', { botId: scout, which: 'home' });
  await bridge('orca-bots:chat', { botId: scribe, which: 'home' });
  const scoutHome = fake.bots.homeOf(scout)!;
  const scribeHome = fake.bots.homeOf(scribe)!;
  await expect.poll(() => fake.sessionOf(scoutHome)?.turn ?? true, { timeout: 15_000 }).toBe(false);
  await expect.poll(() => fake.sessionOf(scribeHome)?.turn ?? true, { timeout: 15_000 }).toBe(false);
  void fake.approvalWaits(scribeHome, 'Remember that drafts live in notes/', 'MEMORY.md', '- Drafts live in notes/');
  await fake.storyRuns(scoutHome);
  await expect(rowOf(scout)).toHaveClass(/working/);
  await expect(rowOf(scout).locator('.item-line-text')).toHaveText(/^Replying/);
  await expect(rowOf(scribe).locator('.item-line-text')).toHaveText('Asks: write down what it remembers?');
  await expect(rowOf(scribe)).toHaveClass(/asks/);
  await expect(rule().locator('.obt-sum-words')).toHaveText('2 at work · 1 ask');
  await expect(rule().locator('.obt-sum-faces .obt-face')).toHaveText(['Sc', 'Sr']);
  // The order of the rows did not move.
  expect(await right().evaluate((list) => [...list.querySelectorAll('.item.obt-bot[data-bot] .label')].map((el) => el.textContent))).toEqual(['Study Critic', 'Study Scout', 'Study Scribe']);
  await shoot('picks-4a-rows');
  await fake.answeredElsewhere(scribeHome, 'allow');
  await expect(rule().locator('.obt-sum')).not.toContainText('ask', { timeout: 15_000 });
});

test('1G: New group: members chosen by pressing their faces, how it answers chosen there (Everyone, One answers, When named), as Orca keeps it', async () => {
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  // New bot starts from the last bot's choices (1A): Claude, Haiku 5.5, Supervised; nothing forced.
  await expect(page().locator('.obt-new-bot .obt-new-model option:checked')).toHaveText('Haiku 5.5');
  await expect(page().locator('.obt-new-bot .obt-new-agent option:checked')).toHaveText('Claude');
  await page().locator('.obt-to-group').click();
  const sheet = page().locator('.obt-new-group');
  await expect(sheet.locator('.obt-modes .seg')).toHaveText(['Everyone', 'One answers', 'When named']);
  await sheet.locator('.obt-new-name').fill('Review Room');
  for (const name of ['Study Scout', 'Study Scribe', 'Study Critic']) await sheet.locator('.obt-pick-face', { hasText: name }).click();
  await expect(sheet.locator('.obt-pick-face[aria-pressed="true"]')).toHaveCount(3);
  await sheet.locator('.obt-modes .seg[data-mode="all"]').click();
  await shoot('picks-1g-new-group');
  await sheet.locator('.obt-create-group').click();
  await expect(page().locator('.obt-title')).toHaveText('Review Room');
  await expect.poll(() => fake.bots.groups().find((one) => one.group.name === 'Review Room')?.group.replyMode).toEqual({ kind: 'all' });
  await expect(page().locator('.obt-room-head .obt-where')).toHaveText('Study Critic, Study Scout, Study Scribe · Everyone answers');
  await expect(right().locator('.item.obt-group-row .item-line-text')).toHaveText('Everyone answers');
  // When named is Orca's `mentions`.
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await page().locator('.obt-new-group .obt-new-name').fill('Quiet Room');
  await page().locator('.obt-new-group .obt-pick-face', { hasText: 'Study Scout' }).click();
  await page().locator('.obt-new-group .obt-modes .seg[data-mode="mentions"]').click();
  await page().locator('.obt-new-group .obt-create-group').click();
  await expect(page().locator('.obt-title')).toHaveText('Quiet Room');
  await expect.poll(() => fake.bots.groups().find((one) => one.group.name === 'Quiet Room')?.group.replyMode).toEqual({ kind: 'mentions' });
  await expect(page().locator('.obt-room-head .obt-where')).toHaveText('Study Scout · Answers when named');
});

test('4B: the room is one thread by post; each member’s answer under its post, earlier ones kept; a member that asks says so with Show', async () => {
  const group = fake.bots.groups().find((one) => one.group.name === 'Review Room')!.group;
  await right().locator(`.item.obt-group-row[data-group="${group.id}"]`).click();
  await expect(page().locator('.obt-title')).toHaveText('Review Room');
  const field = page().locator('.obt-field');
  await field.fill('Each of you: say hello in one sentence.');
  await page().locator('.obt-group-post').click();
  const said = () => page().locator('.obt-said.bot:not(.writing):not(.asks) .obt-said-text');
  await expect(said()).toHaveText(['Study Critic answered “Each of you: say hello in one sentence.”', 'Study Scout answered “Each of you: say hello in one sentence.”', 'Study Scribe answered “Each of you: say hello in one sentence.”'], { timeout: 20_000 });
  // A second post: the first post's answers stay under it; Critic asks to write something this time.
  fake.bots.nextInRoom(ids['critic']!, { kind: 'approval', file: 'review.txt' });
  await field.fill('Now one more line each.');
  await page().locator('.obt-group-post').click();
  await expect(page().locator('.obt-said.asks')).toHaveText(/Study Critic asks you\s*Show/, { timeout: 20_000 });
  await expect(said()).toHaveText(
    [
      'Study Critic answered “Each of you: say hello in one sentence.”',
      'Study Scout answered “Each of you: say hello in one sentence.”',
      'Study Scribe answered “Each of you: say hello in one sentence.”',
      'Study Scout answered “Now one more line each.”',
      'Study Scribe answered “Now one more line each.”',
    ],
    { timeout: 20_000 },
  );
  await expect(page().locator('.obt-said', { hasText: 'No word yet' })).toHaveCount(0);
  await shoot('picks-4b-room');
  // Show opens Critic's own turn, where its question waits.
  await page().locator('.obt-said.asks .obt-said-show').click();
  await expect(conv().locator('.cv-ask')).toBeVisible();
  await expect(bar().locator('.pane-address .host')).toHaveText('Study Critic');
});

test('every bot screen keeps its words over the glass and the sea, by night and by day: New Bot, New Bot Team, a bot’s page at its head and its settings, a room', async () => {
  const lowest: Record<string, WordsOnGlass> = {};
  const read = async (name: string, scope = '.obt'): Promise<void> => {
    for (const which of ['dark', 'light'] as const) {
      await mozel.chrome.emulateMedia({ colorScheme: which });
      await bridge('settings:set', { theme: which });
      await expect(page()).toHaveAttribute('data-sea', which, { timeout: 10_000 });
      await mozel.chrome.mouse.move(5, 5);
      await mozel.chrome.waitForTimeout(500);
      lowest[`${name} ${which}`] = await wordsOnGlass(mozel.chrome, scope, BEHIND_GROUNDS[which]);
    }
  };
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  await page().locator('.obt-new-bot .obt-new-name').fill('Study Scholar');
  await read('new bot');
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await page().locator('.obt-new-group .obt-pick-face').first().click();
  await read('new team');
  await pageOf(ids['critic']!);
  await expect(page().locator('.obt-shelf[data-shelf="This bot"]')).toBeVisible();
  await read('bot page');
  await page().evaluate((el) => (el.scrollTop = (el.querySelector('.obt-shelf[data-shelf="Tools"]') as HTMLElement).offsetTop - 24));
  await read('bot settings');
  const group = fake.bots.groups().find((one) => one.group.name === 'Review Room')!.group;
  await right().locator(`.item.obt-group-row[data-group="${group.id}"]`).click();
  await expect(page().locator('.obt-room-head')).toBeVisible();
  await read('room');
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(0);
});
