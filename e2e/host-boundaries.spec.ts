// One folder, two hosts: the same folder is a project of T3 Code's and of Orca's, so the right sidebar shows it under
// each host's mark; what is done to it under one host is done there alone: archived (and only that host asked to
// archive it), brought back, folded, begun in (the desk offers that host's agents and the start goes to that host
// only). Mozel's own helper asks never stand among the user's archived conversations. Against the stand-ins for T3's
// server (e2e/fixtures/t3-fake.mjs) and Orca's runtime (e2e/fixtures/orca-fake.mjs). Each test stands on the state
// `beforeAll` makes, so that each can be run alone (`-g`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, settled, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let base = '';
let shared = '';
let sharedId = '';
let groupId = '';

type Snap = { spaces: Array<{ groups: Array<{ id: string; root: string | null }> }>; archivedProjects?: Array<{ root: string; hostId?: string | null }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const right = () => mozel.chrome.locator('.sidebar-right');
const block = (host: 't3' | 'orca') => right().locator(`.list .tab-group[data-group="${groupId}"][data-host="${host}"]`);
const head = (host: 't3' | 'orca') => block(host).locator('> .tab-group-head');
const t3ProjectUpdates = () => t3.commands.filter((one) => one['type'] === 'project.update');
const t3Launches = () => t3.commands.filter((one) => one['type'] === 'launchThread');
const orcaLaunches = () => orca.commands.filter((one) => one.method === 'agent.launch');
const archRule = () => right().locator('.side-rule.parch-rule');
const archRow = (host: 't3' | 'orca') => right().locator(`.parch-project[data-host="${host}"][data-id="archived:${shared}"]`);
const desk = () => mozel.chrome.locator('.task-new');
const deskChip = () => desk().locator('.agc-chip');
const menu = () => mozel.chrome.locator('.agc-menu:not([hidden])');
const archive = async (host: 't3' | 'orca'): Promise<void> => {
  // The list may still be drawn again while a host's lists arrive: hovered and pressed again until the press lands.
  await expect(async () => {
    await head(host).hover();
    await head(host).locator('.proj-archive').click({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await mozel.chrome.mouse.move(700, 400);
};
/** Every project back in every section, as `beforeAll` left it (a test run alone needs nothing of this). */
const unarchiveAll = async (): Promise<void> => {
  for (const one of (await snap()).archivedProjects ?? []) await bridge('project:unarchive', { root: one.root, hostId: one.hostId ?? null });
  if (t3ProjectUpdates().some((one) => one['archived'] === true)) await bridge('project:unarchive', { root: shared, hostId: 't3' });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-hosts-')));
  shared = path.join(base, 'shared');
  mkdirSync(shared);
  // A repository with a first commit: a worktree could be asked for, so the desk must say where an Orca chat works.
  const git = (...args: string[]) => execFileSync('git', args, { cwd: shared, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'ignore' });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(path.join(shared, 'README.md'), 'shared\n');
  git('add', 'README.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
  // Orca's repository is the shared folder (its two recorded chats work in it); T3 has a project of the same folder,
  // with a conversation of its own in it.
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), projectRoot: shared, delayMs: 10 });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  sharedId = t3.addProjectElsewhere({ title: 'shared', root: shared });
  t3.threadElsewhere({ title: 'T3 at work here', from: t3.threadIds.a, projectId: sharedId });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await pairT3(mozel, t3, [shared]);
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((card) => card.kind === 'connected').map((card) => card.hostId).sort(), { timeout: 15_000 }).toEqual(['orca', 't3']);
  groupId = (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.root === shared)!.id;
  await expect(block('t3')).toBeVisible({ timeout: 15_000 });
  await expect(block('orca')).toBeVisible({ timeout: 15_000 });
  // Both hosts' first lists drawn: the right sidebar at rest before the first press.
  await settled(mozel.chrome, '.sidebar-right', 1_000);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('archived under Orca, the folder stays under T3 Code, and T3 is not asked to archive anything', async () => {
  await archive('orca');
  await expect(block('orca')).toHaveCount(0);
  await expect(block('t3')).toBeVisible();
  // Orca archives no project of its own: Mozel's mark, for Orca's section only.
  await expect.poll(async () => (await snap()).archivedProjects?.map((one) => [one.root, one.hostId ?? '*'])).toEqual([[shared, 'orca']]);
  expect(t3ProjectUpdates()).toEqual([]);
  // Its row in the Archived is Orca's.
  await archRule().locator('.rule-sign').click();
  await expect(archRow('orca')).toHaveCount(1);
  await expect(archRow('t3')).toHaveCount(0);
  await unarchiveAll();
  await expect(block('orca')).toBeVisible();
});

test('archived under T3 Code, T3 alone archives it and Orca keeps the folder; each comes back alone', async () => {
  await archive('t3');
  await expect.poll(() => t3ProjectUpdates().length).toBe(1);
  expect(t3ProjectUpdates()[0]).toMatchObject({ type: 'project.update', projectId: sharedId, archived: true });
  await expect(block('t3')).toHaveCount(0);
  await expect(block('orca')).toBeVisible();
  await archive('orca');
  await expect(block('orca')).toHaveCount(0);
  if ((await archRule().locator('.rule-sign').getAttribute('aria-expanded')) !== 'true') await archRule().locator('.rule-sign').click();
  await expect(archRow('t3')).toHaveCount(1);
  await expect(archRow('orca')).toHaveCount(1);
  // Orca's back: T3's stays archived, and T3 is asked nothing.
  await archRow('orca').hover();
  await archRow('orca').locator('.parch-unarchive').click();
  await expect(block('orca')).toBeVisible();
  await expect(block('t3')).toHaveCount(0);
  expect(t3ProjectUpdates().length).toBe(1);
  // T3's back: T3 is asked to unarchive its own project.
  await archRow('t3').hover();
  await archRow('t3').locator('.parch-unarchive').click();
  await expect.poll(() => t3ProjectUpdates().length).toBe(2);
  expect(t3ProjectUpdates()[1]).toMatchObject({ type: 'project.update', projectId: sharedId, archived: false });
  await expect(block('t3')).toBeVisible();
  await expect(block('orca')).toBeVisible();
});

test('folded under T3 Code, it stays open under Orca', async () => {
  await expect(block('t3')).not.toHaveClass(/\bcollapsed\b/);
  await head('t3').locator('.name').click();
  await expect(block('t3')).toHaveClass(/\bcollapsed\b/);
  await expect(block('orca')).not.toHaveClass(/\bcollapsed\b/);
  await head('t3').locator('.name').click();
  await expect(block('t3')).not.toHaveClass(/\bcollapsed\b/);
});

test('Mozel’s own helper asks are no conversations of the user’s: the Archived lists the user’s alone', async () => {
  const helper = t3.threadElsewhere({ title: 'Mozel asks: a widget (weather)', from: t3.threadIds.a, projectId: sharedId });
  const own = t3.threadElsewhere({ title: 'An old talk', from: t3.threadIds.a, projectId: sharedId });
  t3.archiveElsewhere(own);
  t3.archiveElsewhere(helper);
  const titles = async () => ((await bridge('archive:area')) as { threads: Array<{ title: string }> }).threads.map((one) => one.title);
  await expect.poll(titles).toContain('An old talk');
  expect(await titles()).not.toContain('Mozel asks: a widget (weather)');
  await expect(right().locator('.parch-thread', { hasText: 'Mozel asks' })).toHaveCount(0);
});

test('begun from Orca’s project, the desk offers Orca’s agents, says T3’s cannot, and the start goes to Orca alone', async () => {
  await unarchiveAll();
  await head('orca').hover();
  await head('orca').locator('.new-task').click();
  await expect(desk()).toBeVisible();
  // The project chosen is Orca's: lit, under Orca's mark.
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-host', 'orca');
  await expect(deskChip()).toContainText('Orca');
  await deskChip().click();
  await expect(menu().locator('.agc-prov[data-host="orca"]').first()).toBeVisible({ timeout: 10_000 });
  await expect(menu().locator('.agc-prov[data-host="t3"]')).toHaveCount(0);
  await expect(menu().locator('.agc-other[data-host="t3"]')).toHaveText(/is Orca’s project$/);
  await mozel.chrome.keyboard.press('Escape');
  // Orca makes no worktree for a chat: the desk says the task works in the project.
  await expect(desk().locator('.desk-how')).toHaveText(/^In the project · /);
  const t3Before = t3Launches().length;
  const orcaBefore = orcaLaunches().length;
  await desk().locator('.task-prompt').fill('Look at the readme');
  await desk().locator('.task-start').click();
  await expect.poll(() => orcaLaunches().length, { timeout: 20_000 }).toBe(orcaBefore + 1);
  expect((orcaLaunches().at(-1)!.params as { target: { worktree: string } }).target.worktree).toBe(`path:${shared}`);
  expect(t3Launches().length).toBe(t3Before);
});

test('two cards for the folder on the desk, one each host’s; T3’s card begins in T3 alone', async () => {
  await unarchiveAll();
  await head('t3').hover();
  await head('t3').locator('.new-task').click();
  await expect(desk()).toBeVisible();
  const cards = desk().locator(`.dshelf-card[data-root="${shared}"]`);
  await expect(cards).toHaveCount(2);
  expect(await cards.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['host']).sort())).toEqual(['orca', 't3']);
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-host', 't3');
  const t3Before = t3Launches().length;
  const orcaBefore = orcaLaunches().length;
  await desk().locator('.task-prompt').fill('Say hello in T3');
  await desk().locator('.task-start').click();
  await expect.poll(() => t3Launches().length, { timeout: 20_000 }).toBe(t3Before + 1);
  expect(t3Launches().at(-1)!['projectId']).toBe(sharedId);
  expect(orcaLaunches().length).toBe(orcaBefore);
});
