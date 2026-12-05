// Orca's bots in Mozel, against the stand-in for Orca's runtime (e2e/fixtures/orca-fake.mjs and its
// bots, e2e/fixtures/orca-bots-fake.mjs, built from Orca's contracts and frames recorded against the real one): a bot made
// from Mozel's New bot (Look around off, Ask first, the model chosen), standing first under Orca's rule in the right
// sidebar; an item the bot sets to Needs you, counted on its row and answered from its page with a quick reply; Up next new
// and seen, Start and Dismiss; its Home Chat in Mozel's own conversation view under its row, an approval answered there; a
// schedule added, turned off, run and deleted; its memory's facts added, reworded, forgotten and undone, a tidy up and its
// undo; its settings, a pause made in Orca seen here; a workspace handed over; a group and its room; the bot deleted.
// What the real Orca does through the same window is in e2e/orca-bots-real.spec.ts.
// Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, question, rightSidebarOnGlass, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
/** The bot's row, by Orca's id of it (its name changes in one test). */
const botRow = () => right().locator(`.item.obt-bot[data-bot="${botId}"]`);
const page = () => mozel.chrome.locator('.obt');
const shelf = (name: string) => page().locator(`.obt-shelf[data-shelf="${name}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
/** A picture of the window, in the light appearance and, the page told so, the dark one. */
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(400);
};
let botId = '';
/** A test run alone (`-g`) finds no bot made by the test before it: the bot is made in "Orca's own window" instead. */
const ensureBot = (): void => {
  if (!botId) botId = fake.bots.make('Scout', { model: 'claude-haiku-5-5' });
};
/** The bot's Settings page, by its row's ⚙ (the row itself opens its Home Chat). */
const openPage = async (): Promise<void> => {
  await botRow().hover();
  await botRow().locator('.obt-gear').click();
  await expect(page().locator('.obt-head')).toBeVisible();
};
/** The bot's page in front (by its ⚙ when it is not). */
const showBot = async (): Promise<void> => {
  if (!(await page().isVisible())) await openPage();
  await expect(page().locator('.obt-head')).toBeVisible();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-bots-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  // Paired as Settings › Agents does (orca-link.spec.ts drives that block itself).
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('New bot from the + of Orca’s Bots makes a bot of Orca’s with the model chosen, Supervised and Look around off; it stands first under the Bots rule', async () => {
  const rule = right().locator('.host-rule[data-host="orca"]');
  await expect(rule).toBeVisible();
  // (The + of the Bots rule makes a new bot.)
  const newRow = right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus');
  await expect(newRow).toHaveAttribute('title', 'New bot');
  await newRow.click();
  await expect(page().locator('.obt-new-bot')).toBeVisible();
  await expect(page().locator('.obt-new-model option')).toHaveText(['Its agent’s default', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5']);
  await page().locator('.obt-new-name').fill('Scout');
  await page().locator('.obt-new-model').selectOption('claude-haiku-5-5');
  await expect(page().locator('.obt-new-access')).toHaveValue('ask');
  await shoot('bots-new');
  await page().locator('.obt-create').click();
  await expect(page().locator('.obt-open-chat .obt-back-name')).toHaveText('Scout');
  const made = fake.bots.bot('Scout')!;
  botId = made.id;
  expect(made['launch']).toEqual({ model: 'claude-haiku-5-5' });
  expect(made['permissionMode']).toBe('ask');
  expect(made.lookAround?.on).toBe(false);
  await expect(page().locator('.obt-where')).toHaveText('@Orca scout · Claude · Haiku 5.5 · Supervised');
  // First under the Bots rule: the bot's row.
  const order = await right().evaluate((list) => [...list.querySelectorAll('.kind-rule[data-host="orca"][data-kind="bots"] ~ *')].slice(0, 3).map((el) => (el.querySelector('.item.obt-bot .label')?.textContent ?? el.querySelector('.tab-group-head .name')?.textContent ?? el.className).trim()));
  expect(order[0]).toBe('Scout');
  // Its Home Chat ran Orca's first-run setup: its last words are the row's line.
  await expect(botRow().locator('.item-line-text')).toHaveText('Hello! What should I start with?');
  await shoot('bots-page-new');
});

test('the right’s search finds a bot of Orca’s: its row under Orca’s rule, and nothing else of Orca’s', async () => {
  ensureBot();
  await expect(right().locator('.item.obt-bot[data-bot]')).toHaveCount(1, { timeout: 15_000 });
  const field = mozel.chrome.locator('.sidebar-right .pr-search-input');
  await field.fill('scout');
  await expect(right().locator('.host-rule[data-host="orca"]')).toBeVisible();
  await expect(right().locator('.item.obt-bot[data-bot]')).toHaveCount(1);
  // A kind with nothing that matches keeps no rule: no team, no project of Orca's.
  await expect(right().locator('.kind-rule[data-kind="teams"]')).toBeHidden();
  await expect(right().locator('.kind-rule[data-kind="agents"]')).toBeHidden();
  await expect(right().locator('.tab-group')).toHaveCount(0);
  await field.press('Escape');
  await expect(right().locator('.kind-rule[data-kind="teams"]')).toBeVisible();
});

test('an item the bot sets to Needs you: counted on its row, its question and quick replies on its page; a reply moves it on in Orca and the bot answers', async () => {
  ensureBot();
  const uid = fake.bots.asks(botId, { title: 'Pick a colour', question: 'Which colour should the test use?', replies: ['Red', 'Blue'], context: 'Test of the Needs you question.' });
  await expect(botRow().locator('.obt-needs')).toHaveText('1');
  await expect(botRow().locator('.item-line-text')).toHaveText('Needs you · 1');
  await expect(shelf('Needs you').locator('.obt-row-title')).toHaveText('#1Pick a colour');
  await expect(shelf('Needs you').locator('.obt-row-line')).toHaveText('Test of the Needs you question.');
  await shelf('Needs you').locator('.obt-item-row').click();
  await expect(shelf('Needs you').locator('.obt-decision-q')).toHaveText('Which colour should the test use?');
  await expect(shelf('Needs you').locator('.obt-reply')).toHaveText(['Red', 'Blue']);
  await shoot('bots-needs-you');
  await shelf('Needs you').locator('.obt-reply', { hasText: /^Blue$/ }).click();
  await expect.poll(() => fake.bots.item(uid)?.status).toBe('working');
  const comment = fake.bots.asked().find((one) => one.method === 'bots.items.owner.comment')!.params;
  expect([comment['text'], comment['questionId']]).toEqual(['Blue', 'e2']);
  await expect(botRow().locator('.obt-needs')).toHaveCount(0);
  await expect(shelf('Needs you')).toHaveCount(0);
  await expect(shelf('Items').locator('.obt-item-row[data-status="working"] .obt-row-title')).toHaveText('#1Pick a colour');
  // Orca mailed the answer to the bot's Home Chat: its turn.
  await expect(botRow().locator('.item-line-text')).toHaveText('Thanks: Blue it is.', { timeout: 10_000 });
});

test('an item’s verbs: snoozed until tomorrow and back now, Waiting with what it waits on, Done; each Orca’s own status', async () => {
  ensureBot();
  const uid = fake.bots.asks(botId, { title: 'Check the build', question: 'Is the build green?', replies: ['Yes', 'No'] });
  await showBot();
  const row = () => page().locator(`.obt-item-row[data-uid="${uid}"]`);
  await row().click();
  await page().locator('.obt-item .obt-snooze', { hasText: /^Tomorrow$/ }).click();
  await expect.poll(() => fake.bots.item(uid)?.snoozedUntil ?? 0).toBeGreaterThan(Date.now());
  await expect(shelf('Items').locator('.obt-group-head', { hasText: /^Snoozed/ })).toBeVisible();
  await expect(botRow().locator('.obt-needs')).toHaveCount(0);
  await expect(row()).toHaveAttribute('aria-expanded', 'true');
  await page().locator('.obt-item .obt-wake').click();
  await expect.poll(() => fake.bots.item(uid)?.snoozedUntil).toBeNull();
  await expect(botRow().locator('.obt-needs')).toHaveText('1');
  // Waiting asks what it waits on first (Orca's note), then takes the words of the field.
  await expect(row()).toHaveAttribute('aria-expanded', 'true');
  await page().locator('.obt-item .obt-status[data-status="waiting"]').click();
  await expect(page().locator('.obt-item .obt-input')).toHaveAttribute('placeholder', 'What it waits on, then Waiting again');
  await page().locator('.obt-item .obt-input').fill('The CI run');
  await page().locator('.obt-item .obt-status[data-status="waiting"]').click();
  await expect.poll(() => fake.bots.item(uid)?.status).toBe('waiting');
  expect(fake.bots.asked().filter((one) => one.method === 'bots.items.owner.status').at(-1)?.params['note']).toBe('The CI run');
  await expect(row()).toHaveAttribute('data-status', 'waiting');
  // The item stays open in place through each change (its row moves between the shelves with it).
  await page().locator('.obt-item .obt-status[data-status="done"]').click();
  await expect.poll(() => fake.bots.item(uid)?.status).toBe('done');
  await expect(shelf('Items').locator('.obt-fold')).toContainText('Closed');
});

test('Up next: a new suggestion is a dot on the bot’s face; the page marks it seen in Orca; Dismiss takes one away, Start puts its words into the Home Chat', async () => {
  ensureBot();
  await mozel.chrome.keyboard.press('Escape');
  await expect(page()).toBeHidden();
  fake.bots.suggests(botId, { title: 'Write a short test note', why: 'To check the Up next list', ask: 'Write a one-line note into NOTE.md' });
  fake.bots.suggests(botId, { title: 'Read the README', why: 'It changed', ask: 'Read README.md' });
  await expect(botRow().locator('.obt-new-dot')).toBeVisible();
  await openPage();
  await expect(shelf('Up next').locator('.obt-sug.fresh')).toHaveCount(2);
  await expect.poll(() => fake.bots.upNext(botId).seenAt).toBeGreaterThan(0);
  await expect(botRow().locator('.obt-new-dot')).toHaveCount(0);
  await shoot('bots-up-next');
  await shelf('Up next').locator('.obt-sug', { hasText: 'Read the README' }).locator('.obt-sug-dismiss').click();
  await expect(shelf('Up next').locator('.obt-sug')).toHaveCount(1);
  await shelf('Up next').locator('.obt-sug-start').click();
  await expect(page()).toBeHidden();
  await expect(conv()).toBeVisible();
  await expect(conv().locator('.cv-input')).toHaveValue(/Write a one-line note into NOTE\.md/);
  expect(fake.bots.upNext(botId).suggestions).toEqual([]);
});

test('the Home Chat is Mozel’s own conversation, opened by the bot’s row and standing nowhere else; an approval asked in it is answered here', async () => {
  ensureBot();
  await botRow().click();
  await expect(conv()).toBeVisible();
  const home = fake.bots.homeOf(botId)!;
  // The bot's row is its Home Chat (lit while it is in front): no row under it says "Home Chat".
  await expect(botRow()).toHaveClass(/\bactive\b/);
  await expect(right().locator('.obt-nest[data-of="' + botId + '"] .item')).toHaveCount(0);
  // Nowhere else: not under the cube, not in the left list.
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right) .item .label', { hasText: /Scout/ })).toHaveCount(0);
  await conv().locator('.cv-input').fill('');
  void fake.approvalWaits(home, 'Write note.txt', 'note.txt');
  await expect(conv().locator('.cv-ask')).toBeVisible();
  await shoot('bots-home-chat-approval');
  await conv().locator('.cv-ask button[data-choice="allow"]').click();
  await expect.poll(() => fake.pendingOf(home)).toBeNull();
  await expect(conv().locator('.cv-said').last()).toHaveText('Wrote note.txt.');
});

test('a message in the Home Chat leaves the field at once and stands as sending until Orca answers', async () => {
  ensureBot();
  if (!(await conv().isVisible())) {
    await showBot();
    await page().locator('.obt-open-chat').click();
  }
  await expect(conv()).toBeVisible();
  const home = fake.bots.homeOf(botId)!;
  const release = fake.holdSends();
  fake.nextRun({ kind: 'answer', text: 'Noted.' });
  await conv().locator('.cv-input').fill('Remember the milk');
  await conv().locator('.cv-input').press('Enter');
  // Read at once, not polled: the field must be empty before Orca answers, which it does not here until released.
  expect(await conv().locator('.cv-input').inputValue()).toBe('');
  expect(await conv().locator('.cv-sending .cv-sending-text').allTextContents()).toEqual(['Remember the milk']);
  expect(fake.userTexts(home).map((one) => one.text)).not.toContain('Remember the milk');
  release();
  await expect(conv().locator('.cv-said').last()).toHaveText('Noted.');
  await expect(conv().locator('.cv-sending')).toHaveCount(0);
  await expect(conv().locator('.cv-you-text').last()).toHaveText('Remember the milk');
});

test('schedules: added in words (weekdays at 09:00, a new chat), turned off, run now, deleted; triggers are said to need Orca’s accounts', async () => {
  ensureBot();
  await showBot();
  await shelf('Schedules').locator('.obt-add-schedule').click();
  await shelf('Schedules').locator('.obt-s-name').fill('Morning note');
  await shelf('Schedules').locator('.obt-s-prompt').fill('Write the date into NOTE.md');
  await shelf('Schedules').locator('.obt-s-save').click();
  await expect(shelf('Schedules').locator('.obt-schedule .obt-row-title')).toHaveText('Morning note');
  await expect(shelf('Schedules').locator('.obt-schedule .obt-row-line')).toHaveText(/^Weekdays at 09:00 · next /);
  const [made] = fake.bots.automations();
  expect([made!.rrule, made!.enabled, made!.bot.runsIn]).toEqual(['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', true, 'new']);
  await expect(shelf('Schedules').locator('.obt-note')).toContainText('each needs the account connected in Orca first');
  await shoot('bots-schedule');
  await shelf('Schedules').locator('.obt-schedule .toggle').click();
  await expect.poll(() => fake.bots.automations()[0]?.enabled).toBe(false);
  await expect(shelf('Schedules').locator('.obt-schedule .toggle')).toHaveAttribute('aria-checked', 'false');
  await shelf('Schedules').locator('.obt-run-now').click();
  await expect.poll(() => fake.bots.asked().filter((one) => one.method === 'automation.runNow').length).toBe(1);
  await expect(shelf('Chats').locator('.obt-chat-row')).toHaveCount(2);
  await shelf('Schedules').locator('.obt-sched-delete').click();
  await expect(shelf('Schedules').locator('.obt-schedule')).toHaveCount(0);
  expect(fake.bots.automations()).toEqual([]);
});

test('memory: Soul as written; a fact added, reworded, forgotten and the forgetting undone; Tidy now and its undo', async () => {
  ensureBot();
  await showBot();
  const memory = shelf('Memory');
  await expect(memory.locator('.obt-soul')).toContainText('Describe Scout here');
  await memory.locator('.obt-fact-add').fill('The test colour is blue');
  await memory.locator('.obt-fact-add').press('Enter');
  await expect(memory.locator('.obt-fact-text')).toHaveText(['The test colour is blue']);
  expect(fake.bots.memory(botId)).toMatch(/^- \d{4}-\d{2}-\d{2} The test colour is blue$/m);
  await memory.locator('.obt-fact-edit').click();
  await memory.locator('.obt-fact-input').fill('The test colour is navy');
  await memory.locator('.obt-fact-input').press('Enter');
  await expect(memory.locator('.obt-fact-text')).toHaveText(['The test colour is navy']);
  await memory.locator('.obt-fact-forget').click();
  await expect(memory.locator('.obt-fact')).toHaveCount(0);
  await expect(memory.locator('.obt-change').first().locator('.obt-row-title')).toHaveText('Took out “The test colour is navy”');
  await memory.locator('.obt-change').first().locator('.obt-undo').click();
  await expect(memory.locator('.obt-fact-text')).toHaveText(['The test colour is navy']);
  await memory.locator('.obt-tidy-now').click();
  await expect(memory.locator('.obt-tidy .obt-line')).toHaveText(/^Tidied memory · 2 changes/);
  await shoot('bots-memory');
  await memory.locator('.obt-tidy-undo').click();
  await expect(memory.locator('.obt-tidy .obt-line')).toHaveText(/ · undone$/);
});

test('settings: a rename and Look around saved in Orca; a pause made in Orca’s own window is seen on the row and the page', async () => {
  ensureBot();
  await showBot();
  const settings = shelf('This bot');
  await settings.locator('.obt-name').fill('Scout Two');
  await settings.locator('.obt-name').press('Tab');
  await expect.poll(() => fake.bots.list()[0]?.name).toBe('Scout Two');
  await expect(botRow().locator('.label')).toHaveText('Scout Two');
  // Look around stands with what it brings, Up next.
  await shelf('Up next').locator('.obt-look').click();
  await expect.poll(() => (fake.bots.list()[0]?.['lookAround'] as { on: boolean } | undefined)?.on).toBe(true);
  await expect(page().locator('.obt-look-every')).toHaveValue('every-4h');
  fake.bots.editedInOrca(botId, { paused: true });
  await expect(botRow().locator('.item-line-text')).toHaveText('Paused');
  await expect(page().locator('.obt-title .obt-tag')).toHaveText('Paused');
  await settings.locator('.obt-paused').click();
  await expect.poll(() => fake.bots.list()[0]?.paused).toBe(false);
  await expect(page().locator('.obt-title .obt-tag')).toHaveCount(0);
  await expect(shelf('Connections').locator('.obt-links')).toHaveText('Slack: not connected · Linear: not connected · GitHub: not connected · Google accounts: off');
});

test('take over: Orca’s worktree moves under the bot’s home, and the bot says so in its Home Chat', async () => {
  ensureBot();
  await showBot();
  await shelf('Take over').locator('.obt-hand-goal').fill('keep it tidy');
  await shelf('Take over').locator('.obt-hand-go').click();
  await expect(page()).toBeHidden();
  await expect.poll(() => fake.bots.parentOf(fake.worktreeId)).toMatch(/^folder:/);
  await expect(conv().locator('.cv-said').last()).toHaveText(/^I've taken over main\. I will keep it tidy\.$/, { timeout: 10_000 });
});

test('a group: made from the sheet with the bot, its row under Bot teams, a message posted and each member’s answer in the room', async () => {
  ensureBot();
  await botRow().click();
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await expect(page().locator('.obt-new-group .obt-where')).toHaveText(/^New Bot Team/);
  await page().locator('.obt-new-name').fill('Crew');
  await page().locator('.obt-pick-face').first().click();
  await page().locator('.obt-create-group').click();
  await expect(page().locator('.obt-title')).toHaveText('Crew');
  const groupRow = right().locator('.item.obt-group-row');
  await expect(groupRow.locator('.label')).toHaveText('Crew');
  await page().locator('.obt-field').fill('Say hi, everyone');
  await page().locator('.obt-group-post').click();
  await expect.poll(() => fake.bots.groups()[0]?.messages.map((one) => one.text)).toEqual(['Say hi, everyone']);
  await expect(page().locator('.obt-said.you .obt-said-text')).toHaveText('Say hi, everyone');
  await expect(page().locator('.obt-said.bot .obt-said-text')).toHaveText(/^Scout( Two)? answered “Say hi, everyone”$/, { timeout: 10_000 });
  await shoot('bots-group');
  await page().locator('.obt-group-delete').click();
  await expect(page()).toBeHidden();
  await expect(groupRow).toHaveCount(0);
});

test('the bots’ rows hold the floor on the glass under the aurora’s bright pool: a long name, Needs you with its count, the Home Chat, the Bots rule; both appearances, every colour and share, 220 and 420 pt', async () => {
  test.setTimeout(420_000);
  ensureBot();
  const name = (await botRow().locator('.label').textContent()) ?? 'Scout';
  // The longest name Orca's window lets a bot have in a row, and a question waiting: the row's line and its count.
  fake.bots.editedInOrca(botId, { name: 'Scout of every night shift, every material and every width' });
  await expect(botRow().locator('.label')).toHaveText(/^Scout of every night shift/);
  fake.bots.asks(botId, { title: 'Pick a finish', question: 'Which finish should the test read?', replies: ['Glass'], context: 'The contrast of the bots’ rows.' });
  await expect(botRow().locator('.obt-needs')).toHaveText('1');
  await expect(right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus')).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  const read = await rightSidebarOnGlass(mozel.chrome, '.sidebar-right .list', `.item.obt-bot[data-bot="${botId}"] .item-line-text`);
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(read).map(([which, one]) => [which, Number(one.low.toFixed(2))])))}; weakest: ${Object.entries(read).reduce((a, b) => (b[1].low < a[1].low ? b : a))[1].which}`);
  expect(Object.keys(read)).toHaveLength(64);
  for (const [which, one] of Object.entries(read)) expect(one.lines, `${which}: lines read`).toBeGreaterThan(4);
  expect(Object.entries(read).filter(([, one]) => one.low < 4.5).map(([which, one]) => `${which}: ${one.low.toFixed(2)} (${one.which})`)).toEqual([]);
  fake.bots.editedInOrca(botId, { name });
  await expect(botRow().locator('.label')).toHaveText(name);
});

test('Delete bot asks in Mozel’s own question; Delete Everything takes it out of Orca and its row away', async () => {
  ensureBot();
  await showBot();
  await page().locator('.obt-delete').click();
  await expect(question(mozel)).toContainText(/Delete “Scout( Two)?” in Orca\?/);
  await answer(mozel, 'Delete Everything');
  await expect.poll(() => fake.bots.list().length).toBe(0);
  expect(fake.bots.asked().find((one) => one.method === 'bots.delete')?.params).toEqual({ botId, deleteFolder: true });
  await expect(right().locator('.item.obt-bot:not(.obt-new)')).toHaveCount(0);
  await expect(page()).toBeHidden();
});
