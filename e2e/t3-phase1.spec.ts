// Phase 1 of docs/decisions/0015-engine-to-t3.md against the stand-in for T3 Code's server (e2e/fixtures/t3-fake.mjs):
// the four scopes said in Settings and a grant that lacks some paired again; every start of a conversation as a T3 thread
// (the card, with a title T3 does not regenerate), and the words when T3 is not there; a quick chat as a thread in T3's
// "No project" and Make It a Project; the palette's search in what was said, through T3. Pictures go into MOZEL_SHOTS.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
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
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const groupNameOf = async (itemId: string): Promise<string | null> => {
  const snap = await state();
  const space = snap.spaces.find((one) => one.itemIds.includes(itemId));
  return space?.groups.find((group) => group.id === space.groupOf[itemId])?.name ?? null;
};
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
const conv = () => mozel.chrome.locator('.pane.active .cv');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-p1-')));
  // T3's grant narrowed, as a pairing made before the scopes widened would be.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25, grant: 'orchestration:read orchestration:operate' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('Settings names the four scopes; a grant that lacks two says so and offers Pair again, which asks for them all', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code/);
  const scopes = mozel.chrome.locator('.st-t3-scope');
  await expect(scopes).toHaveCount(4);
  await expect(scopes.locator('.st-t3-scope-name')).toHaveText(['Read threads', 'Act in threads', 'Git through T3 Code', 'Usage']);
  await expect(mozel.chrome.locator('.st-t3-scope[data-granted="false"]')).toHaveCount(2);
  await expect(mozel.chrome.locator('.st-t3-scope[data-scope="source-control:write"] .st-t3-grant')).toHaveText('not granted');
  await expect(mozel.chrome.locator('.st-t3-lacking')).toHaveText(/granted 2 of 4/);
  await shoot('t3-p1-scopes-lacking');
  // Pair again: the field comes up beside the working link; a new link asks for every scope, and T3 grants them now.
  fake.setGrant(null);
  await mozel.chrome.locator('.st-t3-repair').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-scope[data-granted="true"]')).toHaveCount(4);
  await expect(mozel.chrome.locator('.st-t3-repair')).toHaveCount(0);
  expect(fake.commands.filter((one) => one['type'] === 'paired').map((one) => one['scope'])).toEqual(['orchestration:read orchestration:operate source-control:write diagnostics:read', 'orchestration:read orchestration:operate source-control:write diagnostics:read']);
  await expect.poll(async () => (await itemOf(`t3-${fake.threadIds.a}`)) !== null).toBe(true);
  await shoot('t3-p1-scopes-granted');
});

test('a task from the card is a thread of T3’s: its title as given (T3 does not regenerate it), a race as a tag, one that begins later as T3’s scheduled task', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.keyboard.press('Escape');
  const { taskId } = (await bridge('task:create', { prompt: 'Count the files', presetId: 'claude', cwd: fake.projectRoot, isolation: 'worktree', from: 'main', title: 'Mozel test count', start: { access: 'supervised', model: 'claude-haiku-5-5' } })) as { taskId: string };
  const launched = launches().at(-1)!;
  expect(launched['title']).toBe('Mozel test count');
  expect(launched['generateTitle']).toBe(false);
  expect(launched['workspaceStrategy']).toEqual({ type: 'worktree', baseRef: 'main' });
  expect(launched['modelSelection']).toEqual({ instanceId: 'claudeAgent', model: 'claude-haiku-5-5', options: [] });
  await expect.poll(() => itemOf(taskId)).not.toBe(null);
  // The row stands in the project's folder, in front.
  expect(await groupNameOf((await itemOf(taskId))!)).toBe('proj');
  const snap = await state();
  expect(snap.spaces.find((one) => one.id === snap.activeSpaceId)!.activeItemId).toBe(await itemOf(taskId));
  // A race of two agents: each thread tagged with the race's id.
  const race = 'race-0123456789';
  await bridge('task:create', { prompt: 'Race me', presetId: 'claude', cwd: fake.projectRoot, isolation: 'worktree', race, title: 'Mozel test race', start: { behind: true } });
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.tag.set').map((one) => one['tag'])).toContain(`race:${race}`);
  // Begun at a time: T3's scheduled task, run once; the card is told, and no thread is made now.
  const before = launches().length;
  const later = (await bridge('task:create', { prompt: 'Later on', presetId: 'claude', cwd: fake.projectRoot, isolation: 'local', title: 'Mozel test later', start: { after: Date.now() + 3_600_000 } })) as { taskId: string; note?: string };
  expect(later.note).toMatch(/scheduled task of T3 Code/);
  expect(launches().length).toBe(before);
  const task = fake.scheduledTasks().at(-1)!;
  expect(task['title']).toBe('Mozel test later');
  expect((task['schedule'] as { type: string })['type']).toBe('once');
  // A folder T3 does not know is said so.
  await expect(bridge('task:create', { prompt: 'x', presetId: 'claude', cwd: '/nowhere/at/all', isolation: 'local' })).rejects.toThrow(/T3 Code does not know this project/);
  await shoot('t3-p1-task');
});

test('without T3 Code nothing begins, and the words say why: off, then on again', async () => {
  await bridge('settings:set', { t3: false });
  await expect(bridge('task:create', { prompt: 'x', presetId: 'claude', cwd: fake.projectRoot, isolation: 'local' })).rejects.toThrow(/Conversations need a host: turn on T3 Code or Orca in Settings › Agents/);
  await bridge('settings:set', { t3: true });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  // Off, T3's rows left the list; on again, they come back.
  await expect.poll(() => itemOf(`t3-${fake.threadIds.a}`), { timeout: 15_000 }).not.toBe(null);
});

test('a quick chat is a thread in T3’s "No project", a loose tab of the left list; Make It a Project re-homes it into a project of T3’s', async () => {
  expect(fake.scratch()).toBe(null);
  const { folder } = (await bridge('task:scratch')) as { folder: string };
  const { taskId } = (await bridge('task:create', { prompt: 'A quick word', presetId: 'claude', cwd: folder, isolation: 'local', title: 'Mozel test quick', start: { access: 'supervised' } })) as { taskId: string };
  const scratch = fake.scratch()!;
  expect(launches().at(-1)!['projectId']).toBe(scratch.projectId);
  expect(launches().at(-1)!['workspaceStrategy']).toEqual({ type: 'root' });
  await expect.poll(() => itemOf(taskId)).not.toBe(null);
  const itemId = (await itemOf(taskId))!;
  // Among the left list's tabs, in no folder.
  expect(await groupNameOf(itemId)).toBe(null);
  // T3's "No project" gets no folder of its own in the list.
  expect((await state()).spaces.flatMap((one) => one.groups).some((group) => group.name === 'No project')).toBe(false);
  await expect(conv()).toBeVisible();
  await conv().locator('.cv-more-menu').click();
  const labels = conv().locator('.cv-menu-label');
  await expect(labels.filter({ hasText: /^Make It a Project$/ })).toHaveCount(1);
  await expect(labels.filter({ hasText: /^Open the folder in…$/ })).toHaveCount(1);
  await shoot('t3-p1-quick-menu');
  await conv().locator('.cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: /^Make It a Project$/ }) }).click();
  await expect.poll(() => fake.commands.some((one) => one['type'] === 'createFromThread')).toBe(true);
  const made = fake.commands.find((one) => one['type'] === 'createFromThread')!;
  await expect.poll(() => groupNameOf(itemId)).toBe('Mozel test quick');
  expect(fake.threadsOf(made['projectId'] as string).map((one) => one['id'])).toEqual([made['threadId']]);
  await shoot('t3-p1-quick-project');
});

test('the palette finds what was said in T3’s threads; taken, the thread comes to the front', async () => {
  const answer = (await bridge('palette:query', { query: 'spike-ok', mode: 'new' })) as { results: Array<{ title: string; subtitle: string; action: { kind: string; threadId?: string } }> };
  const hit = answer.results.find((one) => one.action.kind === 't3-said')!;
  expect(hit.subtitle).toBe('Said in “spike one” · T3 Code');
  expect(hit.title).toContain('spike-ok');
  expect(hit.action.threadId).toBe(`t3-${fake.threadIds.a}`);
  await bridge('palette:run', { action: hit.action, mode: 'new' });
  await expect.poll(async () => {
    const snap = await state();
    return snap.spaces.find((one) => one.id === snap.activeSpaceId)!.activeItemId;
  }).toBe(await itemOf(`t3-${fake.threadIds.a}`));
});

test('a picture named in an answer of a T3 thread is read from the thread’s folder (found by the phase-0 port)', async () => {
  // A project of T3's in a folder of the test's own, with one picture in it; a thread launched there.
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-p1-pic-')));
  writeFileSync(path.join(root, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  fake.addProjectElsewhere({ title: 'pictures', root });
  await expect.poll(async () => (await state()).spaces.flatMap((one) => one.groups).some((group) => group.root === root)).toBe(true);
  const { taskId } = (await bridge('task:create', { prompt: 'Look at shot.png', presetId: 'claude', cwd: root, isolation: 'local', title: 'Mozel test picture' })) as { taskId: string };
  await expect.poll(() => itemOf(taskId)).not.toBe(null);
  const shown = (await bridge('agent:picture', { threadId: taskId, path: 'shot.png' })) as { data: string | null };
  expect(shown.data).toMatch(/^data:image\/png;base64,/);
  // Nothing outside the folder.
  expect(((await bridge('agent:picture', { threadId: taskId, path: '../x.png' })) as { data: string | null }).data).toBe(null);
});
