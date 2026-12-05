// Mozel's conversations through Orca: Orca's repositories and chats in the sidebar, a chat held in
// Mozel's own conversation view and kept in step with Orca's own window, both ways. Against a stand-in for Orca's runtime
// built from recorded traffic of the real one and its contracts (e2e/fixtures/orca-fake.mjs): paired from Settings with
// an access link for this computer (one for another device refused), the list, a chat opened with its history, a message
// typed in Orca's window live, one sent from Mozel reaching Orca stamped as this device's, an approval answered here and
// one answered there, a question, a stop, a rename and a close made in Orca. What the real Orca does through this window
// is in e2e/orca-real.spec.ts. Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { AgentThread, ThreadSummary, ToolEntry } from '../src/shared/agent.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string; cwd?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const you = () => conv().locator('.cv-you-text');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
let a = '';
let b = '';
/** How Mozel is launched here, for the launch after a quit. */
let launchEnv: Record<string, string> = {};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-link-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  a = `orca-${fake.sessionIds.a}`;
  b = `orca-${fake.sessionIds.b}`;
  launchEnv = { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' };
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: launchEnv });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('Settings › Agents: Orca’s block, turned on, asks for an access link; one for another device is refused; one for this computer connects and Orca’s chats stand in its project', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  const block = mozel.chrome.locator('.st-orca-head');
  await expect(block.locator('h3')).toHaveText('Orca');
  await expect(block.locator('img.st-host-mark')).toHaveAttribute('src', /^data:image\/png;base64,/);
  const sw = mozel.chrome.locator('[aria-label="Conversations through Orca"]');
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/^Off/);
  await sw.click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText('Not paired yet: copy a code or link from Orca and paste it below');
  // Where the link is in Orca, in Orca's own words, the first step opening Orca; no one-press pairing.
  await expect(mozel.chrome.locator('.st-orca-steps li')).toHaveText([/^In Orca, open Settings › Remote Orca Servers\.Open Orca$/, /^Under Share this computer, choose This computer/, /^Press the copy button beside Access link/]);
  await expect(mozel.chrome.locator('.st-orca-quick')).toHaveCount(0);
  await expect(mozel.chrome.locator('.st-orca-link')).toHaveAttribute('type', 'password');
  await expect(mozel.chrome.locator('.st-orca-link')).toHaveAttribute('aria-label', 'Pairing code or link from Orca');
  await shoot('orca-settings-pair');
  // A link Orca made for another device (its listener widened to the network): refused in words under the field, nothing kept.
  await mozel.chrome.locator('.st-orca-link').fill(fake.accessLink('network', '192.168.1.20'));
  await mozel.chrome.locator('.st-orca-reveal').click();
  await expect(mozel.chrome.locator('.st-orca-link')).toHaveAttribute('type', 'text');
  await expect(mozel.chrome.locator('.st-orca-reveal')).toHaveAttribute('aria-pressed', 'true');
  await mozel.chrome.locator('.st-orca-pair').click();
  await expect(mozel.chrome.locator('.st-orca-problem')).toHaveText(/^That link was made for another device \(it names 192\.168\.1\.20:\d+\).*for this computer/);
  await expect(mozel.chrome.locator('.st-orca-link')).toHaveAttribute('aria-invalid', 'true');
  await expect(mozel.chrome.locator('.st-orca-link')).toBeFocused();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/Not paired yet/);
  await shoot('orca-settings-refused');
  expect(fake.devices().every((device) => !device.seen)).toBe(true);
  // The code alone (what is after code=) pairs as the whole link does; typing takes the refusal away.
  await mozel.chrome.locator('.st-orca-link').fill(/[?&]code=([^&#]+)/.exec(fake.accessLink())?.[1] ?? '');
  await expect(mozel.chrome.locator('.st-orca-problem')).toHaveCount(0);
  await mozel.chrome.locator('.st-orca-pair').click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(new RegExp(`^Connected to Orca 1\\.4\\.271 at 127\\.0\\.0\\.1:${fake.port} · 1 project, 2 chats$`));
  // The one grant a paired device of Orca's holds, said; desktop control never asked for.
  await expect(mozel.chrome.locator('.st-orca-scope')).toHaveCount(1);
  await expect(mozel.chrome.locator('.st-orca-scope[data-granted="true"] .st-orca-scope-name')).toHaveText('Chats and projects');
  await expect(mozel.chrome.locator('.st-orca-repair')).toHaveCount(0);
  await shoot('orca-settings-connected');
  // Its rows: conversations in the repository's folder, as Mozel's own stand.
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  const snap = await state();
  const space = snap.spaces.find((one) => one.id === snap.activeSpaceId)!;
  const group = space.groups.find((one) => one.root === fake.projectRoot);
  expect(group?.name).toBe(path.basename(fake.projectRoot));
  expect(space.groupOf[(await itemOf(a))!]).toBe(group?.id);
  expect(snap.items[(await itemOf(a))!]?.title).toBe('spike chat');
  await shoot('orca-rows');
});

test('a chat opens with its recorded history, in Mozel’s own conversation; the agent and Orca are named', async () => {
  const itemId = (await itemOf(a))!;
  await row(itemId).click();
  await expect(conv()).toBeVisible();
  await expect(you()).toHaveCount(10);
  await expect(you().first()).toHaveText('Reply with exactly: hello from haiku');
  await expect(you().last()).toHaveText('Reply with the single word orange, in English.');
  await expect(conv().locator('.cv-said').last()).toContainText('orange');
  await shoot('orca-conversation-history');
});

test('a message typed in Orca’s own window appears live; one sent from Mozel reaches Orca and its answer comes', async () => {
  void fake.typedInOrca(fake.sessionIds.a, 'Typed in Orca', { kind: 'answer', text: 'Heard in Orca' });
  await expect(you().last()).toHaveText('Typed in Orca');
  await expect(conv().locator('.cv-said').last()).toHaveText('Heard in Orca');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
  fake.nextRun({ kind: 'answer', text: 'Heard from Mozel' });
  await field().fill('Sent from Mozel');
  await field().press('Enter');
  await expect.poll(() => fake.commands.find((one) => one.method === 'agentSession.send')).toBeTruthy();
  await expect(you().last()).toHaveText('Sent from Mozel');
  await expect(you()).toHaveCount(12);
  await expect(conv().locator('.cv-said').last()).toHaveText('Heard from Mozel');
  expect(fake.userTexts(fake.sessionIds.a).slice(-2).map((one) => [one.text, one.typedBy?.by])).toEqual([['Typed in Orca', 'host'], ['Sent from Mozel', 'device']]);
  await shoot('orca-conversation-live');
});

test('an approval asked in Orca stands in the turn and on the row; Allow in Mozel names Orca’s option and the run goes on', async () => {
  const itemId = (await itemOf(b))!;
  await row(itemId).click();
  await expect(conv()).toBeVisible();
  void fake.approvalWaits(fake.sessionIds.b, 'Write hello.txt', 'hello.txt');
  await expect(ask()).toBeVisible();
  await expect(ask()).toContainText('hello.txt');
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.waiting).toBe(1);
  await shoot('orca-approval');
  await ask().locator('button[data-choice="allow"]').click();
  await expect.poll(() => (fake.commands.find((one) => one.method === 'agentSession.respondToApproval')?.params as Record<string, unknown> | undefined)?.['optionId']).toBe('allow');
  await expect(ask()).toBeHidden();
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.status).toBe('idle');
  await expect(conv().locator('.cv-said').last()).toHaveText('Wrote hello.txt.');
});

test('an approval answered in Orca’s own window leaves Mozel at once', async () => {
  void fake.approvalWaits(fake.sessionIds.b, 'Write two.txt', 'two.txt');
  await expect(ask()).toBeVisible();
  await fake.answeredElsewhere(fake.sessionIds.b, 'deny');
  await expect(ask()).toBeHidden();
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.waiting).toBe(0);
});

test('a question is answered with one of Orca’s options; a long answer is stopped from Mozel', async () => {
  void fake.questionWaits(fake.sessionIds.b, 'Ask me a colour');
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(ask().locator('.cv-option-label')).toHaveText(['Red', 'Blue']);
  await shoot('orca-question');
  await ask().locator('.cv-option', { hasText: /^Blue/ }).click();
  await ask().locator('.cv-q-next').click();
  await expect.poll(() => (fake.commands.find((one) => one.method === 'agentSession.respondToQuestion')?.params as Record<string, unknown> | undefined)?.['answers']).toEqual([{ questionId: 'q1', optionIds: ['q1:choice-2'] }]);
  await expect(ask()).toBeHidden();
  await expect(conv().locator('.cv-said').last()).toHaveText('You chose Blue.');
  fake.nextRun({ kind: 'story' });
  await field().fill('Tell a long story');
  await field().press('Enter');
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.status).toBe('working');
  await expect(conv().locator('.cv-send')).toHaveAttribute('title', 'Stop');
  await conv().locator('.cv-send').click();
  await expect.poll(() => fake.commands.some((one) => one.method === 'agentSession.cancel')).toBe(true);
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.status).toBe('idle');
  const view = (await bridge('agent:view', { threadId: b })) as { thread: { turns: Array<{ status: string }> } };
  expect(view.thread.turns.at(-1)?.status).toBe('interrupted');
});

test('what Orca’s own chat shows is in Mozel’s too: a paste chip, the skill, the picture, one retry notice, the list, a diff on its edit, an exit code', async () => {
  // A one-pixel PNG the agent "viewed" and showed, and a long paste Orca kept as a file of its attachment store.
  const pictures = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-pics-')));
  const picture = path.join(pictures, 'shot one.png');
  writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  mkdirSync(fake.attachmentsDir, { recursive: true });
  const paste = path.join(fake.attachmentsDir, 'orca-paste-1.txt');
  const pasted = Array.from({ length: 40 }, (_, i) => `pasted line ${i + 1}`).join('\n');
  writeFileSync(paste, pasted);
  const words = `Fix the word @"${paste}"`;
  void fake.sentInOrca(fake.sessionIds.b, words, { blocks: [{ type: 'text', text: words }, { type: 'image-ref', path: picture }], skills: [{ name: 'deploy', path: '/skills/deploy/SKILL.md' }] }, { kind: 'gaps', picture });
  await expect(conv().locator('.cv-said').last()).toContainText('Fixed the word.');
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.status).toBe('idle');
  // The user's message: the skill's chip, the words, the paste as a chip (not a path), the picture read through the link.
  const message = conv().locator('.cv-you').last();
  await expect(message.locator('.cv-skill')).toHaveText('deploy');
  await expect(message.locator('.cv-you-text')).toHaveText('deploy Fix the word');
  await expect(message.locator('.cv-you-pastes .cv-you-paste')).toHaveCount(1);
  await expect(message).not.toContainText('agent-session-attachments');
  await expect.poll(() => message.locator('.cv-you-pic img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1);
  // The turn: one notice for three retries, the list, the diff on the edit's own row, the command's exit code and time.
  const view = (await bridge('agent:view', { threadId: b })) as { thread: AgentThread };
  const last = view.thread.turns.at(-1)!.id;
  const entries = view.thread.entries.filter((entry) => entry.turn === last);
  expect(entries.filter((entry) => entry.kind === 'notice').map((entry) => (entry as { text: string }).text)).toEqual(['Claude hit a temporary problem and is retrying (3 of 10).']);
  expect(view.thread.todos).toEqual([{ text: 'Read the file', status: 'done' }, { text: 'Fix the word', status: 'active' }]);
  const calls = entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
  expect(calls.map((call) => call.name)).toEqual(['TodoWrite', 'Edit', 'Bash', 'Read']);
  expect(calls[1]!.diff).toBe('--- a/gaps.txt\n+++ b/gaps.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n keep\n');
  expect({ exitCode: calls[2]!.exitCode, took: calls[2]!.endedAt! - calls[2]!.startedAt }).toEqual({ exitCode: 3, took: 1200 });
  await expect(conv().locator('.cv-notice', { hasText: /retrying/ })).toHaveCount(1);
  // The pictures a call viewed and the answer showed, drawn from this machine's file.
  await expect.poll(() => conv().locator('.md-local-image.shown img').count()).toBe(2);
  await shoot('orca-gaps');
});

test('quit and opened again, Orca restarted meanwhile: Mozel connects with the key it kept, and a rename made in Orca is there', async () => {
  const listed = async () => (await threads()).filter((one) => one.id.startsWith('orca-')).map((one) => one.id).sort();
  const before = await listed();
  expect(before).toEqual([a, b].sort());
  const userData = mozel.userData;
  await mozel.close();
  fake.restart();
  fake.renameElsewhere(fake.sessionIds.a, 'Renamed while Mozel was closed');
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'], env: launchEnv });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((one) => one.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  await expect.poll(listed).toEqual(before);
  await expect.poll(async () => (await state()).items[(await itemOf(a)) ?? '']?.title).toBe('Renamed while Mozel was closed');
  await expect(row((await itemOf(a))!)).toBeVisible();
  await row((await itemOf(a))!).click();
  await expect(conv().locator('.cv-turn').first()).toBeVisible({ timeout: 15_000 });
  expect(mozel.errors()).toEqual([]);
});

test('a rename in Orca shows on the row; a close in Orca takes the row away; Forget drops the link', async () => {
  fake.renameElsewhere(fake.sessionIds.b, 'Renamed in Orca');
  await expect.poll(async () => (await state()).items[(await itemOf(b))!]?.title).toBe('Renamed in Orca');
  fake.closeElsewhere(fake.sessionIds.b);
  await expect.poll(() => itemOf(b)).toBe(null);
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('.st-orca-forget').click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/Not paired yet/);
  // Unpaired, the rows stay as they were (as while Orca is away); turned off, Orca's chats are not shown.
  expect(await itemOf(a)).not.toBeNull();
  await mozel.chrome.locator('[aria-label="Conversations through Orca"]').click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/^Off/);
  await expect.poll(() => itemOf(a)).toBe(null);
});
