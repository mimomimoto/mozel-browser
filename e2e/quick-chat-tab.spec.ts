// A quick chat as a tab: New Quick Chat opens an empty chat tab on the left, the keyboard in
// its field; the first message begins the conversation for no project through the host, and that same tab becomes it,
// on the left among the tabs, never in a folder on the right. ⌘T's "Ask in a new Quick Chat" lands there
// too. Against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, pairT3, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groupOf: Record<string, string> }>; items: Record<string, { id: string; kind: string; title: string; threadId?: string; quick?: boolean }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const front = async () => {
  const now = await snap();
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right)');
const right = () => mozel.chrome.locator('.sidebar-right');
const conv = () => mozel.chrome.locator('.pane.active .cv');

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-quick-tab-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('New Quick Chat opens an empty chat tab on the left with the keyboard in its field; the first message makes it the conversation, still on the left', async () => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
  await expect.poll(async () => (await front())?.title).toBe('New Chat');
  const draft = (await front())!;
  expect(draft).toMatchObject({ kind: 'agent', quick: true });
  expect(draft.threadId).toMatch(/^draft-/);
  await expect(left().locator(`.item[data-id="${draft.id}"]`)).toBeVisible();
  await expect(right().locator(`.item[data-id="${draft.id}"]`)).toHaveCount(0);
  await expect(conv()).toHaveClass(/cv-draft/);
  // Only the field: no heading, no sentence, the agent's chip at its foot.
  await expect(conv().locator('.cv-empty-who')).toHaveCount(0);
  await expect(conv().locator('.cv-input')).toHaveAttribute('placeholder', 'Ask anything');
  await expect(conv().locator('.agc-chip')).toBeVisible();
  await expect(conv().locator('.cv-input')).toBeFocused();
  if (SHOTS) {
    await mozel.chrome.screenshot({ path: path.join(SHOTS, 'quick-draft.png') });
    // The whole window by night too: both sidebars under the glass's light.
    await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
    await bridge('settings:set', { theme: 'dark' });
    await mozel.chrome.waitForTimeout(800);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, 'quick-draft-dark.png') });
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
    await bridge('settings:set', { theme: 'system' });
    await conv().locator('.cv-input').focus();
  }
  await mozel.chrome.keyboard.type('What is a good name for a cat?');
  await mozel.chrome.keyboard.press('Enter');
  // The same tab, in front where it stood, is the conversation now (no second tab in its place).
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toMatch(/^t3-/);
  const chat = (await front())!;
  expect(chat.quick).toBe(true);
  expect(chat.id).toBe(draft.id);
  await expect(left().locator(`.item[data-id="${chat.id}"]`)).toBeVisible();
  await expect(right().locator(`.item[data-id="${chat.id}"]`)).toHaveCount(0);
  await expect(conv().locator('.cv-turn').first()).toContainText('What is a good name for a cat?', { timeout: 20_000 });
  // In no folder, and no folder of quick chats on the right.
  const now = await snap();
  expect(now.spaces.find((one) => one.id === now.activeSpaceId)!.groupOf[chat.id]).toBeUndefined();
  await expect(right().locator('.tab-group-head', { hasText: 'Quick chats' })).toHaveCount(0);
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, 'quick-begun.png') });
});

test('⌘T’s Ask in a new Quick Chat begins one at once, as a tab on the left', async () => {
  const before = Object.keys((await snap()).items).length;
  await bridge('palette:run', { action: { kind: 'ask', words: 'Plan a quiet weekend' }, mode: 'new' });
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toMatch(/^t3-/);
  const chat = (await front())!;
  expect(chat.quick).toBe(true);
  expect(Object.keys((await snap()).items).length).toBe(before + 1);
  await expect(left().locator(`.item[data-id="${chat.id}"]`)).toBeVisible();
  await expect(conv().locator('.cv-turn').first()).toContainText('Plan a quiet weekend', { timeout: 20_000 });
});

test('the sea lies behind a new chat and the Agent desk, and their words hold the floor over it in both appearances', async () => {
  const { chrome } = mozel;
  await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
  await expect(conv()).toHaveClass(/cv-draft/);
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect(conv()).toHaveAttribute('data-sea', scheme, { timeout: 10_000 });
    expect(await conv().evaluate((el) => getComputedStyle(el).backgroundImage.startsWith('url("data:image/png'))).toBe(true);
    await chrome.waitForTimeout(400);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `sea-chat-${scheme}.png`) });
    lowest[`chat ${scheme}`] = await wordsOnGlass(chrome, '.pane.active .cv .cv-dock', BEHIND_GROUNDS[scheme]);
  }
  // The desk, where an agent is started in a project.
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  const desk = chrome.locator('.task-new');
  await expect(desk).toBeVisible();
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect(desk).toHaveAttribute('data-sea', scheme, { timeout: 10_000 });
    await chrome.waitForTimeout(400);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `sea-desk-${scheme}.png`) });
    lowest[`desk ${scheme}`] = await wordsOnGlass(chrome, '.task-new', BEHIND_GROUNDS[scheme]);
    // Always in a project: a quick chat in front gives the desk no "no project".
    await expect(chrome.locator('.task-new .dshelf-card.on')).toHaveCount(1);
  }
  await chrome.keyboard.press('Escape');
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(0);
});

test('a quick chat runs on the agent Settings › Agents chose for quick chats; unset, on the host’s own default', async () => {
  const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
  const settings = (await bridge('settings:get')) as { mozelAi: { default: unknown; uses: Record<string, unknown> } };
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: { hostId: 't3', instanceId: 'codex', model: null, effort: null } } } });
  const before = launches().length;
  await bridge('palette:run', { action: { kind: 'ask', words: 'Name three quiet birds' }, mode: 'new' });
  await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
  const launched = launches().at(-1)! as Record<string, unknown> & { modelSelection?: { instanceId?: string } };
  expect(launched['modelSelection']?.instanceId ?? launched['instanceId'] ?? launched['providerInstanceId']).toBe('codex');
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: null } } });
});

test('a quick chat is a clean chat: T3’s "No project" in a new folder of its own, Supervised, on either way it begins', async () => {
  const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
  const scratchId = () => fake.commands.find((one) => one['type'] === 'ensureScratch')?.['projectId'];
  const settings = (await bridge('settings:get')) as { mozelAi: { default: unknown; uses: Record<string, unknown> } };
  for (const chosen of [null, { hostId: 't3', instanceId: 'claudeAgent', model: null, effort: null }]) {
    await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: chosen } } });
    const before = launches().length;
    await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
    await expect(conv()).toHaveClass(/cv-draft/);
    await expect(conv().locator('.cv-input')).toBeFocused();
    await mozel.chrome.keyboard.type(`What are Orca bots? (${chosen ? 'chosen' : 'default'})`);
    await mozel.chrome.keyboard.press('Enter');
    await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
    const launched = launches().at(-1)!;
    expect(launched['projectId'], 'T3’s "No project"').toBe(scratchId());
    expect(launched['workspaceStrategy']).toEqual({ type: 'root' });
    expect(launched['runtimeMode']).toBe('approval-required');
    await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toMatch(/^t3-/);
    // The chat says its access as the restrictive one.
    await expect(conv().locator('.cv-pick.access')).toHaveText('Supervised', { timeout: 20_000 });
  }
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: null } } });
});

test('a quick chat searches the web: the first message tells the agent so beside the words, the bubble shows the words alone, and Mozel allows its web search without a card', async () => {
  const settings = (await bridge('settings:get')) as { mozelAi: { default: unknown; uses: Record<string, unknown> } };
  const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread') as Array<{ threadId: string; initialMessage?: { text: string; context?: { records: Array<{ kind: string; label: string; payload: { text: string } }> } } }>;
  const responds = (threadId: string) => fake.commands.filter((one) => one['type'] === 'runtime-request.respond' && one['threadId'] === threadId);
  // Every card that comes into sight is noted, however briefly it stands.
  await mozel.chrome.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { cardsSeen: string[] }).cardsSeen = seen;
    new MutationObserver(() => {
      for (const card of document.querySelectorAll<HTMLElement>('.cv-ask')) if (!card.hidden && card.textContent) seen.push(card.textContent);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  });
  for (const chosen of [null, { hostId: 't3', instanceId: 'claudeAgent', model: null, effort: null }]) {
    await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: chosen } } });
    const words = `What can orcabot do? (${chosen ? 'chosen' : 'default'}) [web]`;
    const before = launches().length;
    await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
    // The new chat's own field, not the conversation before it still in front for a moment (a key typed then would go
    // there and the words would lose their first letter).
    await expect(conv().locator('.cv-input')).toHaveAttribute('placeholder', 'Ask anything');
    await expect(conv().locator('.cv-input')).toBeFocused();
    await mozel.chrome.keyboard.type(words);
    await expect(conv().locator('.cv-input')).toHaveValue(words);
    await mozel.chrome.keyboard.press('Enter');
    await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
    const launched = launches().at(-1)!;
    // The words first, as typed; what a quick chat is rides after them as Mozel's own record.
    expect(launched.initialMessage?.text.split('\n')[0]).toBe(words);
    // And, as every conversation Mozel begins, that it runs in Mozel and where it learns more
    // (docs/decisions/0018-mozel-mcp.md).
    expect(launched.initialMessage?.context?.records.map((record) => [record.kind, record.label])).toEqual([['mozel-quick', 'Quick chat'], ['mozel-about', 'Mozel']]);
    expect(launched.initialMessage?.context?.records[1]?.payload.text).toMatch(/mozel:\/\/guide and mozel:\/\/state/);
    expect(launched.initialMessage?.context?.records[0]?.payload.text).toMatch(/search the web/);
    await expect.poll(() => fake.commands.some((one) => one['type'] === 'thread.tag.set' && one['threadId'] === launched.threadId && one['tag'] === 'mozel:quick'), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toBe(`t3-${launched.threadId}`);
    // The bubble: the words alone.
    await expect(conv().locator('.cv-you-text').first()).toHaveText(words, { timeout: 20_000 });
    // The web search is allowed by Mozel, once; the run goes on to its end; no card ever stood.
    await expect.poll(() => responds(launched.threadId).map((one) => one['decision']), { timeout: 20_000 }).toEqual(['accept']);
    await expect.poll(async () => ((await bridge('agent:view', { threadId: `t3-${launched.threadId}` })) as { thread: { turns: Array<{ status: string }> } }).thread.turns.at(-1)?.status, { timeout: 20_000 }).toBe('completed');
    await expect(conv().locator('.cv-ask')).toBeHidden();
    expect(await mozel.chrome.evaluate(() => (window as unknown as { cardsSeen: string[] }).cardsSeen)).toEqual([]);
    if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `quick-web-${chosen ? 'chosen' : 'default'}.png`) });
  }
  await bridge('settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: null } } });
});

test('a quick chat’s command still waits for the user: its card stands, and Mozel answers nothing', async () => {
  const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread') as Array<{ threadId: string }>;
  const responds = (threadId: string) => fake.commands.filter((one) => one['type'] === 'runtime-request.respond' && one['threadId'] === threadId).map((one) => one['decision']);
  const before = launches().length;
  await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
  await expect(conv().locator('.cv-input')).toBeFocused();
  await mozel.chrome.keyboard.type('Look around this Mac [ask a command]');
  await mozel.chrome.keyboard.press('Enter');
  await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
  const threadId = launches().at(-1)!.threadId;
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toBe(`t3-${threadId}`);
  const card = conv().locator('.cv-ask');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('.cv-reach-acts .btn')).toHaveText(['Allow', 'Allow · this session', 'Deny']);
  await mozel.chrome.waitForTimeout(500);
  expect(responds(threadId)).toEqual([]);
  await card.locator('button[data-choice="deny"]').click();
  await expect.poll(() => responds(threadId), { timeout: 10_000 }).toEqual(['decline']);
});
