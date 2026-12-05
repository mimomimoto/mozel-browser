// A bot of Orca's is its conversation, and its ⚙ its Settings, against the stand-in for Orca's
// runtime (e2e/fixtures/orca-fake.mjs, e2e/fixtures/orca-bots-fake.mjs, in the shapes read from Orca 1.4.284's bundle): a
// bot's row opens its Home Chat (no "Home Chat" row under it); its ⚙ opens its Settings page in a project Settings page's
// rows; New Home Chat leaves no row of the Home Chat that was (Orca closes it and keeps it in its chat tree), and × on a
// bot's chat takes Mozel's tab away and leaves the chat in Orca; its tools and its skills changed there arrive in Orca;
// a quick chat on Orca begins in Mozel's own quick chats project, added to Orca once, Supervised.
// Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, question, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';

let mozel: App;
let fake: FakeOrca;
let botId = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[] }>; items: Record<string, { id: string; kind: string; title: string; threadId?: string; quick?: boolean }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const front = async () => {
  const now = await snap();
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
const tabOf = async (threadId: string) => Object.values((await snap()).items).find((item) => item.threadId === threadId) ?? null;
const right = () => mozel.chrome.locator('.sidebar-right .list');
const botRow = () => right().locator(`.item.obt-bot[data-bot="${botId}"]`);
const nest = () => right().locator(`.obt-nest[data-of="${botId}"] .item`);
const page = () => mozel.chrome.locator('.obt');
const shelf = (name: string) => page().locator(`.obt-shelf[data-shelf="${name}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(400);
};
/** The bot's Settings page, by its ⚙ (in sight under the pointer). */
const openSettings = async (): Promise<void> => {
  await botRow().hover();
  await botRow().locator('.obt-gear').click();
  await expect(page()).toHaveAttribute('data-view', 'bot');
  await expect(page().locator('.obt-settings-head')).toBeVisible();
  await expect(shelf('This bot')).toBeVisible({ timeout: 15_000 });
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-settings-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  botId = fake.bots.make('Scout', { model: 'claude-haiku-5-5' });
  await expect(botRow()).toBeVisible({ timeout: 15_000 });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a bot’s row opens its Home Chat, lit while it is in front, with no Home Chat row under it; its ⚙ opens its Settings in a project Settings page’s rows', async () => {
  await botRow().click();
  const home = () => fake.bots.homeOf(botId);
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 15_000 }).toBe(`orca-${home()}`);
  await expect(conv()).toBeVisible();
  await expect(botRow()).toHaveClass(/\bactive\b/);
  // The mark of what is in front stands on the bot's row (the list's indicator, as on any row in front).
  const onRow = () =>
    mozel.chrome.evaluate((id) => {
      const mark = document.querySelector('.sidebar-right .list > .indicator')!.getBoundingClientRect();
      const row = document.querySelector(`.sidebar-right .item.obt-bot[data-bot="${id}"]`)!.getBoundingClientRect();
      return Math.abs(mark.top - row.top) <= 1 && Math.abs(mark.height - row.height) <= 1;
    }, botId);
  await expect.poll(onRow).toBe(true);
  // The bot's row is its Home Chat: nothing under it says "Home Chat" (before, a row of that name with the conversation's sign).
  await expect(nest()).toHaveCount(0);
  await expect(right().locator('.obt-nest .label', { hasText: /^Home Chat$/ })).toHaveCount(0);
  // Its ⚙: out of sight at rest, in sight under the pointer.
  await mozel.chrome.mouse.move(5, 900);
  await expect.poll(() => botRow().locator('.obt-gear').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await botRow().hover();
  await expect.poll(() => botRow().locator('.obt-gear').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await mozel.chrome.mouse.move(5, 900);
  await shoot('bot-row-chat');
  await openSettings();
  // A project Settings page's look: its head, sections with a line of what each holds, rows of a 130 pt label.
  await expect(page().locator('.obt-open-chat .obt-back-name')).toHaveText('Scout');
  await expect(page().locator('.obt-title')).toHaveText('Settings');
  await expect(page().locator('.obt-where')).toHaveText('@Orca scout · Claude · Haiku 5.5 · Supervised');
  const heads = await page().locator('.pjs-section > .pjs-section-head > h2').allTextContents();
  expect(heads.map((one) => one.replace(/\d+$/, ''))).toEqual(['This bot', 'Skills', 'Tools', 'Memory', 'Up next', 'Items', 'Chats', 'Schedules', 'Notifications', 'Take over', 'Connections']);
  await expect(shelf('This bot').locator('.pjs-label')).toHaveText(['Name', 'Colour', 'Agent', 'Model', 'Permissions', 'Paused']);
  expect(await shelf('This bot').locator('.pjs-label').first().evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(130);
  for (const one of await page().locator('.pjs-section').all()) await expect(one.locator('.pjs-sub')).toHaveCount(1);
  // On the stage's own glass, as a project's page: no sea, no field to ask, no paper.
  expect(await page().evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none');
  await expect(page().locator('.obt-field, .obt-paper, .obt-compose')).toHaveCount(0);
  await mozel.chrome.mouse.move(5, 900);
  await shoot('bot-settings');
  await page().evaluate((el) => (el.scrollTop = (el.querySelector('.obt-shelf[data-shelf="Tools"]') as HTMLElement).offsetTop - 24));
  await shoot('bot-settings-tools');
  // Its words hold the floor on the glass, by night and by day.
  const lowest: Record<string, WordsOnGlass> = {};
  for (const which of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: which });
    await bridge('settings:set', { theme: which });
    await mozel.chrome.waitForTimeout(500);
    lowest[which] = await wordsOnGlass(mozel.chrome, '.obt', BEHIND_GROUNDS[which]);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  for (const [name, low] of Object.entries(lowest)) {
    expect(low.low, `${name}: ${low.which}`).toBeGreaterThanOrEqual(4.5);
    expect(low.lines, name).toBeGreaterThan(0);
  }
  // The back link opens its chat again, and the page steps aside.
  await page().locator('.obt-open-chat').click();
  await expect(page()).toBeHidden();
  await expect.poll(async () => (await front())?.threadId ?? '').toBe(`orca-${home()}`);
});

test('× on a bot’s other chat takes Mozel’s tab away and leaves the chat the bot’s in Orca', async () => {
  // Its Home Chat open in Mozel (as its row opens it), then a chat of its own beside it, by the page's New Chat.
  await bridge('orca-bots:chat', { botId, which: 'home' });
  await expect.poll(async () => (await tabOf(`orca-${fake.bots.homeOf(botId)}`)) !== null, { timeout: 15_000 }).toBe(true);
  await openSettings();
  await page().locator('.obt-new-chat').click();
  await expect(page()).toBeHidden();
  await expect.poll(async () => (await front())?.title ?? '', { timeout: 15_000 }).toMatch(/New chat$/);
  const side = (await front())!;
  const row = right().locator(`.item[data-id="${side.id}"]`);
  // Under its bot, by its own name.
  await expect(right().locator(`.obt-nest[data-of="${botId}"] .item[data-id="${side.id}"] .label`)).toHaveText('New chat');
  await row.hover();
  await row.locator('.iconbtn.close').click();
  // Mozel's tab goes (not refused, and the row does not stay); the chat stays the bot's in Orca.
  await expect.poll(async () => (await tabOf(side.threadId!)) === null, { timeout: 10_000 }).toBe(true);
  await expect(row).toHaveCount(0);
  expect(fake.sessionOf(side.threadId!.replace(/^orca-/, ''))?.closed).toBe(false);
  await expect(mozel.chrome.locator('.toast', { hasText: 'Orca has no settled chats' })).toHaveCount(0);
});

test('New Home Chat leaves no tab or row of the Home Chat that was (Orca closed it and keeps it in its chat tree)', async () => {
  await bridge('orca-bots:chat', { botId, which: 'home' });
  const oldHome = fake.bots.homeOf(botId)!;
  await expect.poll(async () => (await tabOf(`orca-${oldHome}`)) !== null, { timeout: 15_000 }).toBe(true);
  await openSettings();
  await shelf('Chats').locator('.obt-new-home').click();
  await expect.poll(() => fake.bots.homeOf(botId)).not.toBe(oldHome);
  expect(fake.sessionOf(oldHome)?.closed, 'Orca closed the Home Chat there was').toBe(true);
  expect(fake.bots.formerHomes(botId)).toEqual([oldHome]);
  const newHome = fake.bots.homeOf(botId)!;
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 15_000 }).toBe(`orca-${newHome}`);
  // The old Home Chat's tab is gone, from the space and from the list (no second "Home Chat" row that × cannot take away).
  await expect.poll(async () => (await tabOf(`orca-${oldHome}`)) === null, { timeout: 15_000 }).toBe(true);
  await expect(right().locator('.label', { hasText: /^Home Chat$/ })).toHaveCount(0);
  await expect(nest()).toHaveCount(0);
  // The bot's row is the new Home Chat, lit while it is in front.
  await expect(botRow()).toHaveClass(/\bactive\b/);
  // Orca's tree still lists the old one, closed: the page's Chats does not.
  await openSettings();
  await expect(shelf('Chats').locator(`.obt-chat-row[data-session="${newHome}"] .obt-row-title`)).toHaveText('Home Chat');
  await expect(shelf('Chats').locator(`.obt-chat-row[data-session="${oldHome}"]`)).toHaveCount(0);
  await page().locator('.obt-open-chat').click();
  await expect(page()).toBeHidden();
  await mozel.chrome.mouse.move(5, 900);
  await shoot('bot-new-home');
});

test('its skills and tools are changed on its Settings page and arrive in Orca: a project linked and unlinked, a tool added from an address and from a command, one removed after asking', async () => {
  // A skill in the stand-in's project (as Orca reads one), one of the bot's own, and a server its Claude has already.
  const skill = path.join(fake.projectRoot, '.claude', 'skills', 'review');
  mkdirSync(skill, { recursive: true });
  writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: review\ndescription: Review a pull request\n---\n\nRead the diff.\n');
  fake.bots.ownSkills(botId, [{ name: 'triage', description: 'Sort what came in overnight' }]);
  fake.bots.agentHasTools(botId, [{ name: 'github' }, { name: 'figma', plugin: true }]);
  await openSettings();
  const skills = shelf('Skills');
  await expect(skills.locator('.pjs-row[data-setting="Its own"] .obt-skill .pj-row-title')).toHaveText(['triage']);
  await expect(skills.locator('.pjs-row[data-setting="From projects"] .obt-empty')).toHaveText('No project linked');
  await skills.locator('.obt-link-project').selectOption({ label: 'orca-project' });
  await expect.poll(() => fake.bots.bot('Scout')?.['skillProjects']).toEqual([fake.repoId]);
  await expect(skills.locator('.obt-linked-project .skm-sub')).toHaveText('1 skill: review');
  // Tools: what its agent has, read only; an address and a command, named by Orca from what was pasted.
  const tools = shelf('Tools');
  await expect(tools.locator('.obt-inherited')).toHaveText('github, figma (plugin)');
  await expect(tools.locator('.pjs-row[data-setting="Its own"] .obt-empty')).toHaveText('None of its own yet');
  await tools.locator('.obt-tool-source').fill('https://mcp.linear.app/mcp');
  await tools.locator('.obt-tool-add').click();
  await expect(tools.locator('.obt-tool .pj-row-title')).toHaveText(['linear']);
  await tools.locator('.obt-tool-source').fill('npx -y @acme/notes-server');
  await tools.locator('.obt-tool-source').press('Enter');
  await expect(tools.locator('.obt-tool .pj-row-title')).toHaveText(['linear', 'notes']);
  await expect(tools.locator('.obt-tool[data-tool="notes"] .skm-sub')).toHaveText('npx -y @acme/notes-server · starts on this Mac');
  expect(fake.bots.tools(botId).own).toEqual([{ name: 'linear', url: 'https://mcp.linear.app/mcp' }, { name: 'notes', command: 'npx', args: ['-y', '@acme/notes-server'] }]);
  // Orca's refusal in its words, the paste kept in the field.
  await tools.locator('.obt-tool-source').fill('https://mcp.linear.app/mcp');
  await tools.locator('.obt-tool-add').click();
  await expect(mozel.chrome.locator('.toast', { hasText: 'This bot already has a tool named linear.' })).toBeVisible();
  await expect(tools.locator('.obt-tool-source')).toHaveValue('https://mcp.linear.app/mcp');
  await tools.locator('.obt-tool-source').fill('');
  await mozel.chrome.mouse.move(5, 900);
  await page().evaluate((el) => (el.scrollTop = (el.querySelector('.obt-shelf[data-shelf="Skills"]') as HTMLElement).offsetTop - 24));
  await shoot('bot-skills-tools');
  // Removing asks first (Orca forgets what it kept for it): Cancel keeps it, Remove takes it out.
  await tools.locator('.obt-tool[data-tool="linear"] .obt-tool-remove').click();
  await expect(question(mozel)).toContainText('Remove “linear” from Scout?');
  await answer(mozel, 'Cancel');
  expect(fake.bots.tools(botId).own.map((one) => one.name)).toEqual(['linear', 'notes']);
  await tools.locator('.obt-tool[data-tool="linear"] .obt-tool-remove').click();
  await answer(mozel, 'Remove');
  await expect.poll(() => fake.bots.tools(botId).own.map((one) => one.name)).toEqual(['notes']);
  await expect(tools.locator('.obt-tool .pj-row-title')).toHaveText(['notes']);
  // Unlinked: Orca's list of its projects is empty again.
  await skills.locator('.obt-linked-project .obt-unlink').click();
  await expect.poll(() => fake.bots.bot('Scout')?.['skillProjects']).toEqual([]);
  const asked = fake.bots.asked().filter((one) => one.method.startsWith('bots.tools.') || (one.method === 'bots.update' && 'skillProjects' in (one.params['updates'] as Record<string, unknown>)));
  expect(asked.map((one) => one.method)).toEqual(['bots.update', 'bots.tools.add', 'bots.tools.add', 'bots.tools.add', 'bots.tools.remove', 'bots.update']);
});

test('a fact reworded in place keeps its field, its words and the keyboard while an Orca notice draws the page again', async () => {
  await openSettings();
  const memory = shelf('Memory');
  await memory.locator('.obt-fact-add').fill('The test colour is blue');
  await memory.locator('.obt-fact-add').press('Enter');
  await expect(memory.locator('.obt-fact-text')).toHaveText(['The test colour is blue']);
  await memory.locator('.obt-fact-edit').click();
  await expect(memory.locator('.obt-fact-input')).toBeFocused();
  await memory.locator('.obt-fact-input').fill('The test colour is navy');
  // Something of the bot changes in Orca meanwhile (its own window): Orca says so, and the page is read and drawn again.
  await page().evaluate((el) => el.querySelector('.obt-body')!.setAttribute('data-drawn', 'before'));
  fake.bots.editedInOrca(botId, { paused: false });
  await expect(page().locator('.obt-body[data-drawn="before"]')).toHaveCount(0);
  // The field must survive the redraw, or Return has nothing to commit.
  await expect(memory.locator('.obt-fact-input')).toHaveValue('The test colour is navy');
  await expect(memory.locator('.obt-fact-input')).toBeFocused();
  await memory.locator('.obt-fact-input').press('Enter');
  await expect(memory.locator('.obt-fact-text')).toHaveText(['The test colour is navy']);
  await expect(memory.locator('.obt-fact-input')).toHaveCount(0);
});

test('a page opened while a bot’s Home Chat is still opening stays; the chat comes in behind it', async () => {
  // Another chat in front first (the bot's own New Chat), so that the Home Chat's coming is a change of what is in front.
  await openSettings();
  await page().locator('.obt-new-chat').click();
  await expect(page()).toBeHidden();
  await expect.poll(async () => (await front())?.title ?? '', { timeout: 15_000 }).toMatch(/New chat$/);
  const home = fake.bots.homeOf(botId)!;
  // Orca takes a moment to answer (it makes a Home Chat on first use); meanwhile the user opens New Bot Team.
  const release = fake.bots.holdChatOpen();
  await botRow().click();
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await expect(page().locator('.obt-new-group .obt-new-name')).toBeVisible();
  release();
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 15_000 }).toBe(`orca-${home}`);
  // The chat coming to the front must not take the sheet away from under the user.
  await mozel.chrome.waitForTimeout(300);
  await expect(page().locator('.obt-new-group .obt-new-name')).toBeVisible();
  await page().locator('.obt-new-group .obt-new-name').fill('Crew');
  await expect(page().locator('.obt-new-group .obt-new-name')).toHaveValue('Crew');
  // Pressed again with nothing held: the chat is in front and the page steps aside, as before.
  await botRow().click();
  await expect(page()).toBeHidden();
});

test('a quick chat on Orca begins in Mozel’s own quick chats project, added to Orca once, Supervised; its tab is a quick chat on the left', async () => {
  const settings = (await bridge('settings:get')) as { mozelAi: { default: unknown; uses: Record<string, unknown> } };
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: { hostId: 'orca', instanceId: 'claude', model: null, effort: null } } } });
  // (Made by the first quick chat: its real path is what Orca is given.)
  const folder = () => realpathSync(path.join(mozel.userData, 'orca-quick-chats'));
  const adds = () => fake.commands.filter((one) => one.method === 'repo.add');
  const launches = () => fake.commands.filter((one) => one.method === 'agent.launch');
  for (const words of ['Name three quiet birds', 'And three loud ones']) {
    const made = (await bridge('quick:new')) as { itemId: string };
    await bridge('quick:begin', { itemId: made.itemId, words });
    const launched = launches().at(-1)!.params as { target: { worktree: string }; sessionOptions: Record<string, string> };
    expect(launched.target.worktree).toBe(`path:${folder()}`);
    expect(launched.sessionOptions['permissionMode'], 'Supervised').toBe('ask');
    // The words alone reach Orca (no link to T3 Code's context records after them).
    const sent = fake.commands.filter((one) => one.method === 'agentSession.send').at(-1)!.params as { body: { blocks: Array<{ text: string }> } };
    expect(sent.body.blocks.map((one) => one.text)).toEqual([words]);
    await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 15_000 }).toMatch(/^orca-/);
    await expect.poll(async () => (await front())?.quick ?? false, { timeout: 15_000 }).toBe(true);
  }
  // Added once, as a repository of its own in Mozel's profile, by the name Orca shows it under.
  expect(adds().map((one) => one.params)).toEqual([{ path: folder(), kind: 'git', displayName: 'Mozel Quick Chats' }]);
  // It is no project of the right sidebar's (its chats are quick chats on the left).
  await expect(right().locator('.tab-group-head', { hasText: 'Mozel Quick Chats' })).toHaveCount(0);
  await mozel.chrome.mouse.move(5, 900);
  await shoot('quick-chat-orca');
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: null } } });
});
