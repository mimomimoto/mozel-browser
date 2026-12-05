// Mozel's conversations through T3 Code (docs/decisions/0014-t3-code.md): T3's projects and threads in the sidebar,
// a thread held in Mozel's own conversation view and kept in step with T3's other clients, both ways. Against a
// stand-in for T3's server built from recorded traffic of the real one (e2e/fixtures/t3-fake.mjs): paired from
// Settings with a pairing link, the list, a thread opened with its history, a message of another client's live, one
// sent from Mozel reaching T3, an approval answered here and one answered there, a stop, a rename and an archive made
// in T3, closing a row (settled in T3), a lost socket caught up, and a server of another protocol said in words.
// What the real T3 Code does through this window is in docs/decisions/0014-t3-code.md. Pictures go into MOZEL_SHOTS
// when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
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
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-link-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  launchEnv = { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' };
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: launchEnv });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('Settings › Agents: turned on, it asks for a pairing link; pasted once, it is connected and T3’s threads stand in their project', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  const sw = mozel.chrome.locator('[aria-label="Conversations through T3 Code"]');
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Off/);
  await sw.click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  await shoot('t3-settings-pair');
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code 0\.1\.11 at 127\.0\.0\.1:\d+ · 1 project, 2 threads$/);
  await shoot('t3-settings-connected');
  // The credential is bound to a key of Mozel's own, and asked only what Mozel uses.
  expect(fake.commands.find((one) => one['type'] === 'paired')).toMatchObject({ dpop: true, scope: 'orchestration:read orchestration:operate source-control:write diagnostics:read', label: 'Mozel' });
  // The four scopes of docs/decisions/0015-engine-to-t3.md, each granted and said so; nothing lacking, so no Pair again.
  await expect(mozel.chrome.locator('.st-t3-scope')).toHaveCount(4);
  await expect(mozel.chrome.locator('.st-t3-scope[data-granted="true"]')).toHaveCount(4);
  await expect(mozel.chrome.locator('.st-t3-repair')).toHaveCount(0);
  // Its rows: conversations in the project's folder, as Mozel's own stand.
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
  const snap = await state();
  const space = snap.spaces.find((one) => one.id === snap.activeSpaceId)!;
  const group = space.groups.find((one) => one.root === fake.projectRoot);
  expect(group?.name).toBe('proj');
  expect(space.groupOf[(await itemOf(a))!]).toBe(group?.id);
  expect(snap.items[(await itemOf(a))!]?.title).toBe('spike one');
});

test('a thread opens with its history, in Mozel’s own conversation', async () => {
  const itemId = (await itemOf(a))!;
  await row(itemId).click();
  await expect(conv()).toBeVisible();
  await expect(you()).toHaveText(['Count from 1 to 40, one number per line. Then write the single word: done.', 'Run this shell command and reply with its output only: echo spike-ok']);
  // An ended turn's work is one line, "Worked for Ns · Ran 1 command"; pressed, the command stands as a row under its own
  // heading.
  const fold = conv().locator('.cv-turn-fold', { hasText: 'Ran 1 command' });
  await expect(fold).toHaveCount(1);
  await fold.click();
  await expect(conv().locator('.cv-work .cv-work-line', { hasText: 'Ran 1 command' })).toHaveCount(1);
  await expect(conv().locator('.cv-call-title[data-detail="echo spike-ok"]')).toHaveText('Print text');
  await expect(conv().locator('.cv-said').last()).toHaveText('spike-ok');
  await shoot('t3-conversation-history');
});

test('a sub-agent at work has no row of its own: its lead’s figure carries it; done, it goes', async () => {
  const lead = row((await itemOf(a))!);
  const child = fake.subagentElsewhere(fake.threadIds.a, { title: 'Look into the parser', status: 'running' });
  const childThread = mozelThreadId(child);
  // Its thread is known to Mozel (it has an item) but stands in no list of its own.
  await expect.poll(() => itemOf(childThread)).not.toBe(null);
  await expect.poll(async () => (await threads()).find((one) => one.id === childThread)?.status).toBe('working');
  // Its lead's figure carries it (one grain); no ball, no caret and no row of its own (a helper has no transcript of its own).
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.helpers).toBe(1);
  await expect(lead.locator('.pb-sat')).toHaveCount(1);
  await expect(lead.locator('.nest-minis > *')).toHaveCount(0);
  await expect(lead.locator('.nest-caret')).toHaveCount(0);
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Look into the parser' })).toHaveCount(0);
  // The band over the chat lists the project's conversations, not the sub-agent.
  await expect(mozel.chrome.locator('.score .score-crew', { hasText: 'Look into the parser' })).toHaveCount(0);
  await shoot('t3-subagent-at-work');
  fake.subagentElsewhere(fake.threadIds.a, { title: 'Look into the parser', status: 'completed' });
  await expect.poll(async () => (await threads()).find((one) => one.id === childThread)?.status).toBe('idle');
  await expect(lead.locator('.nest-minis > *')).toHaveCount(0);
  await expect(lead.locator('.pb-sat')).toHaveCount(0);
  await expect(lead.locator('.nest-caret')).toHaveCount(0);
});

test('a message of another client of T3 appears live; one sent from Mozel reaches T3 and its answer comes', async () => {
  await fake.otherClientSends(fake.threadIds.a, 'From another client of T3');
  await expect(you().last()).toHaveText('From another client of T3');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
  await field().fill('Sent from Mozel');
  await field().press('Enter');
  await expect.poll(() => fake.commands.find((one) => one['type'] === 'message.dispatch')?.['text']).toBe('Sent from Mozel');
  await expect(you().last()).toHaveText('Sent from Mozel');
  await expect(you()).toHaveCount(4);
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
});

test('an approval asked in T3 stands in the turn and on the row; Allow in Mozel reaches T3 and the run goes on', async () => {
  const itemId = (await itemOf(b))!;
  await row(itemId).click();
  await expect(you().first()).toContainText('Create a new file named spike.txt');
  void fake.approvalWaits(fake.threadIds.b, 'Write the file again, please');
  await expect(ask()).toBeVisible();
  await expect(ask()).toContainText('spike.txt');
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.waiting).toBe(1);
  await shoot('t3-approval');
  await ask().locator('button[data-choice="allow"]').click();
  await expect.poll(() => fake.commands.find((one) => one['type'] === 'runtime-request.respond')?.['decision']).toBe('accept');
  await expect(ask()).toBeHidden();
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.status).toBe('idle');
  await expect(conv().locator('.cv-said').last()).toHaveText('written.');
});

test('an approval answered in T3’s own client leaves Mozel at once', async () => {
  void fake.approvalWaits(fake.threadIds.b, 'And once more');
  await expect(ask()).toBeVisible();
  await fake.answeredElsewhere(fake.threadIds.b);
  await expect(ask()).toBeHidden();
  await expect.poll(async () => (await threads()).find((one) => one.id === b)?.waiting).toBe(0);
});

test('a rename in T3 shows on the row; an archive in T3 takes the row away', async () => {
  fake.renameElsewhere(fake.threadIds.b, 'Renamed in T3');
  await expect.poll(async () => (await state()).items[(await itemOf(b))!]?.title).toBe('Renamed in T3');
  fake.archiveElsewhere(fake.threadIds.b);
  await expect.poll(() => itemOf(b)).toBe(null);
});

test('a project as T3 shows it: its name and its icon on the folder, followed live', async () => {
  const head = mozel.chrome.locator('.tab-group-head.project-head').filter({ has: mozel.chrome.locator('.name') }).first();
  fake.projectElsewhere({ title: 'Lighthouse', projectIcon: { kind: 'emoji', emoji: '🚀' } });
  await expect(head.locator('.name')).toHaveText('Lighthouse');
  await expect(head.locator('.pmark-glyph')).toHaveText('🚀');
  await shoot('t3-project-emoji');
  // An icon of T3's set by a name Mozel's own set has: the ready-made icon; letters: the letters.
  fake.projectElsewhere({ projectIcon: { kind: 'lucide', name: 'book-open', color: 'blue' } });
  await expect(head.locator('[data-project-mark="icon"], .pmark-icon').first()).toBeVisible();
  fake.projectElsewhere({ projectIcon: { kind: 'monogram', text: 'LH', color: 'teal' } });
  await expect(head.locator('.pmark-glyph')).toHaveText('LH');
  // The send picker names T3's threads under the project as it is called now.
  const icons = (await bridge('project-icon:list')) as Record<string, unknown>;
  // Worn from T3, none of the user's own (the icon picker offers Reset for it).
  expect(icons[fake.projectRoot]).toEqual({ glyph: 'LH', from: 't3' });
});

test('a project T3 has without a thread stands as a folder of its own, given once: dissolved, it stays away', async () => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-empty-')));
  const id = fake.addProjectElsewhere({ title: 'Empty One', root });
  const folder = async () => (await state()).spaces.flatMap((space) => space.groups).find((group) => group.root === root) ?? null;
  // A new conversation can be begun in it from Mozel, as in T3's own list, where it stands without threads too.
  await expect.poll(async () => (await folder())?.name ?? null).toBe('Empty One');
  await bridge('group:ungroup', { groupId: (await folder())!.id });
  await expect.poll(folder).toBe(null);
  // Told of the project again (renamed in T3), the folder the user dissolved does not come back.
  fake.addProjectElsewhere({ id, title: 'Empty One, renamed', root });
  await mozel.chrome.waitForTimeout(1500);
  expect(await folder()).toBe(null);
});

test('a web page into a T3 thread: the send picker names it under its project; a picture of the page reaches T3 as its own attachment', async () => {
  const site = await startServer({ '/': '<!doctype html><title>Front</title><body style="margin:0;background:#d33"><h1>Front</h1></body>' });
  try {
    const { itemId: pageId } = (await bridge('item:open-url', { input: site.url, background: false })) as { itemId: string };
    await expect.poll(async () => (await state()).items[pageId]?.title).toBe('Front');
    const pickerPage = () => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
    const pickerUp = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html') && v.getVisible()));
    await mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"] .pane-tools .agent-tool').click();
    await expect.poll(pickerUp).toBe(true);
    await expect(pickerPage().locator('.pk-head .pk-name')).toContainText(['Lighthouse']);
    await expect(pickerPage().locator('.pk-row .pk-t', { hasText: 'spike one' })).toHaveCount(1);
    await shoot('t3-picker');
    await pickerPage().locator('.pk-act[aria-label="Send a picture of the page"]').click();
    await pickerPage().locator('.pk-row', { has: pickerPage().locator('.pk-t', { hasText: 'spike one' }) }).click();
    await expect.poll(pickerUp).toBe(false);
    // In the conversation's field, with the picture beside it; sent from there, it is T3's attachment, then the message names it.
    await row((await itemOf(a))!).click();
    // Beside the field as a chip that says what and from where, the field left empty.
    await expect(field()).toHaveValue('');
    await expect(mozel.chrome.locator('.pane.active .cv .cv-pics .cv-clip .cv-peek-words')).toHaveText(/^Picture · http:\/\/127\.0\.0\.1:\d+ — Front$/);
    await field().press('Enter');
    await expect.poll(() => fake.commands.find((one) => one['type'] === 'persistChatAttachments')?.['attachments']).toEqual([{ name: 'picture-1.jpg', mimeType: 'image/jpeg', sizeBytes: expect.any(Number) as unknown as number, dataUrl: expect.stringMatching(/^data:image\/jpeg;base64,/) as unknown as string }]);
    const persisted = fake.commands.find((one) => one['type'] === 'persistChatAttachments')!;
    const sent = [...fake.commands].reverse().find((one) => one['type'] === 'message.dispatch')!;
    expect(sent['messageId']).toBe(persisted['messageId']);
    expect((sent['attachments'] as Array<{ name: string; type: string }>).map((one) => [one.type, one.name])).toEqual([['image', 'picture-1.jpg']]);
    expect(sent['text']).toMatch(/^\[Picture · http:\/\/127\.0\.0\.1:\d+ — Front\]\(t3-context:\/\/v1\/mozel-clip\/picture-[0-9a-f]{8}-1-1\)$/);
    expect((sent['context'] as { records: Array<{ payload: { text: string } }> }).records.map((one) => one.payload.text)).toEqual([expect.stringMatching(/^A picture of Front \(http:\/\/127\.0\.0\.1:\d+\/\)\.$/) as unknown as string]);
    await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
  } finally {
    await site.close();
  }
});

test('a thread in a window of its own and in the main window stays in step in both', async () => {
  const itemId = (await itemOf(a))!;
  await row(itemId).click();
  await bridge('conversation:window', { itemId });
  await expect.poll(() => mozel.app.windows().some((page) => page.url().includes('/conversation.html'))).toBe(true);
  const own = mozel.app.windows().find((page) => page.url().includes('/conversation.html'))!;
  await expect(own.locator('.cv-you .cv-clip').last()).toHaveText(/^Picture · .* — Front$/);
  await fake.otherClientSends(fake.threadIds.a, 'Seen in both windows');
  await expect(own.locator('.cv-you-text').last()).toHaveText('Seen in both windows');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
  await expect(own.locator('.cv-said').last()).toHaveText('spike-ok');
  // Sent from the window of its own: in T3, and back in the main window's view of the same thread.
  await own.locator('.cv-input').fill('Sent from the second window');
  await own.locator('.cv-input').press('Enter');
  await expect.poll(() => [...fake.commands].reverse().find((one) => one['type'] === 'message.dispatch')?.['text']).toBe('Sent from the second window');
  await own.close();
  await row(itemId).click();
  await expect(you().last()).toHaveText('Sent from the second window');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status).toBe('idle');
});

test('closing a thread’s row settles it in T3; its project keeps it', async () => {
  const itemId = (await itemOf(a))!;
  await bridge('item:close', { itemId });
  await expect.poll(() => fake.commands.find((one) => one['type'] === 'thread.settle')?.['threadId']).toBe(fake.threadIds.a);
  await expect.poll(() => itemOf(a)).toBe(null);
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.settled !== null).toBe(true);
});

test('the socket drops: Mozel connects again by itself and catches up', async () => {
  fake.drop();
  await fake.otherClientSends(fake.threadIds.a, 'Said while the socket was down');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.lastSaid, { timeout: 15_000 }).toBe('spike-ok');
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
});

test('quit and opened again: T3 connects with the key Mozel kept, and what changed in T3 meanwhile is there', async () => {
  const userData = mozel.userData;
  await mozel.close();
  // While Mozel is closed: a thread archived before comes back in T3, under a new name.
  fake.unarchiveElsewhere(fake.threadIds.b);
  fake.renameElsewhere(fake.threadIds.b, 'Back while Mozel was closed');
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'], env: launchEnv });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await expect.poll(async () => (await state()).items[(await itemOf(b)) ?? '']?.title).toBe('Back while Mozel was closed');
  await expect(row((await itemOf(b))!)).toBeVisible();
  // The settled one stays settled (no row), as T3 has it.
  expect((await threads()).find((one) => one.id === a)?.settled).not.toBe(null);
  expect(await itemOf(a)).toBe(null);
  await row((await itemOf(b))!).click();
  await expect(conv()).toBeVisible();
  await expect(conv().locator('.cv-turn').first()).toBeVisible({ timeout: 15_000 });
  expect(mozel.errors()).toEqual([]);
});

test('a server that speaks another protocol is said in words', async () => {
  fake.setProtocol(3);
  fake.drop();
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('protocol');
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText('This T3 Code speaks a newer protocol than Mozel knows');
  await expect(mozel.chrome.locator('.st-t3-said')).toContainText('protocol 3');
  await shoot('t3-settings-protocol');
  expect(mozel.errors()).toEqual([]);
});
