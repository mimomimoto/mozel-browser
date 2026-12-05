// A quick chat made a project: a task without a project works in a folder of
// Mozel's; its review offers a project of its own, its name begun from the task's title. Made one, its folder moves to
// the place chosen and becomes a repository whose first commit holds nothing (what the agent made stays to be
// committed); the task, its tab and its conversation go with it, the conversation going on there with what was said.
// The agent is Claude Code's stand-in; nothing leaves this machine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a quick chat becomes a project: its folder moves and is a repository, its tab and conversation follow', async () => {
  test.skip(true, 'decision 0015 phase 1, done: a quick chat is a thread in T3’s No project and Make It a Project is T3’s createFromThread, proven by e2e/t3-phase1.spec.ts; the engine’s folder move and task:promote go with phase 5');
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-quick-')));
  const projects = path.join(base, 'projects');
  mkdirSync(projects);
  const gitEnv = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...gitEnv, MOZEL_AGENT_ENV: 'inherit', FAKE_CLAUDE_STORE: path.join(base, 'store'), FAKE_CLAUDE_STEP_MS: '2' } });
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  type T = { id: string; title: string; root: string; folder: string; repository: boolean; threadId: string | null; tabId: string | null; base: string | null };
  const taskOf = async (id: string) => ((await bridge('task:list')) as T[]).find((one) => one.id === id)!;

  // A quick chat: a folder of its own under Mozel's, where its agent made a page.
  const { folder: quick } = (await bridge('task:scratch')) as { folder: string };
  const { taskId } = (await bridge('task:create', { prompt: 'say Made a landing page.', presetId: 'claude', cwd: quick, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
  const conv = chrome.locator('.pane.active .cv');
  await expect(conv.locator('.cv-said', { hasText: /^Made a landing page\.$/ })).toBeVisible({ timeout: 30_000 });
  writeFileSync(path.join(quick, 'index.html'), '<h1>Landing</h1>\n');
  const before = await taskOf(taskId);
  expect([before.root, before.repository]).toEqual([path.dirname(quick), false]);

  // Its menu offers a project of its own, in its review, named from its title; a name the rule refuses is said under it, and nothing moves.
  const menuRow = (label: RegExp) => chrome.locator('.cv-menu .cv-menu-row', { has: chrome.locator('.cv-menu-label', { hasText: label }) });
  await conv.locator('.cv-more-menu').click();
  await menuRow(/^Make It a Project…$/).click();
  const promote = chrome.locator('.task-review .task-promote');
  await expect(promote).toBeVisible();
  await expect(promote.locator('.task-promote-name')).toHaveValue('say-made-a-landing-page');
  await expect(chrome.locator('.task-review .task-nothing')).toHaveCount(0);
  await expect(chrome.locator('.task-review .task-meta')).toHaveText('Claude Code · no project');
  await promote.locator('.task-promote-name').fill('-landing');
  await promote.locator('.task-promote-name').press('Enter');
  await expect(promote.locator('.task-promote-says')).toHaveText('A name does not begin with a dot or a dash');
  expect(existsSync(quick)).toBe(true);

  // Made a project in the place chosen (the press asks the same of main as the row's button does).
  const { folder } = (await bridge('task:promote', { taskId, name: 'landing', parent: projects })) as { folder: string };
  expect(folder).toBe(path.join(projects, 'landing'));
  expect([existsSync(quick), readFileSync(path.join(folder, 'index.html'), 'utf8'), existsSync(path.join(folder, '.git'))]).toEqual([false, '<h1>Landing</h1>\n', true]);
  const after = await taskOf(taskId);
  expect([after.root, after.folder, after.repository, after.base]).toEqual([folder, folder, true, 'main']);

  // Its tab stands in the project's folder of the sidebar; the review shows what it made as a change to commit.
  type Snap = { activeSpaceId: string; spaces: Array<{ id: string; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }> };
  const snap = (await bridge('state:get')) as Snap;
  const open = snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
  const group = open.groups.find((one) => one.root === folder);
  expect([group?.name, open.groupOf[after.tabId!] === group?.id]).toEqual(['landing', true]);
  await expect(promote).toBeHidden({ timeout: 10_000 });
  await expect(chrome.locator('.task-review .task-file', { hasText: 'index.html' })).toBeVisible({ timeout: 15_000 });

  // Its conversation goes on there: a fresh session in the new folder, handed what was said.
  await expect(conv.locator('.cv-notice', { hasText: `Moved to ${folder}` })).toBeVisible({ timeout: 10_000 });
  const threads = (await bridge('agent:list')) as Array<{ id: string; cwd: string }>;
  expect(threads.find((one) => one.id === after.threadId)?.cwd).toBe(folder);
  await conv.locator('.cv-input').fill('say Here now.');
  await conv.locator('.cv-input').press('Enter');
  await expect(conv.locator('.cv-said').last()).toHaveText('Here now.', { timeout: 30_000 });
  // (The stand-in repeats a line it does not know: the first line of what it was handed.)
  await expect(conv.locator('.cv-said', { hasText: 'You said: What was said before in this conversation, with Claude Code, oldest first.' })).toHaveCount(1);

  // A project's task is no quick chat: asked again, it says so.
  await expect(bridge('task:promote', { taskId, name: 'again', parent: projects })).rejects.toThrow(/a project’s task already/);
  await conv.locator('.cv-more-menu').click();
  await expect(menuRow(/^Changes and review$/)).toHaveCount(1);
  await expect(menuRow(/^Make It a Project…$/)).toHaveCount(0);
  await chrome.keyboard.press('Escape');
});

test('a quick chat is archived as a page is, stands in History › Archived with its figure, and comes back from there', async () => {
  test.skip(true, 'decision 0015 phase 4 (0015 B7/B1): archive and restore of a quick chat are T3’s thread.archive / unarchive; History › Archived (archive:chats) reads the engine’s tasks today; the engine’s task:create is refused since phase 1');
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  type T = { id: string; tabId: string | null; threadId: string | null };
  const { folder } = (await bridge('task:scratch')) as { folder: string };
  const { taskId } = (await bridge('task:create', { prompt: 'say Archive me.', presetId: 'claude', cwd: folder, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
  await expect(chrome.locator('.pane.active .cv .cv-said', { hasText: /^Archive me\.$/ })).toBeVisible({ timeout: 30_000 });
  const task = ((await bridge('task:list')) as T[]).find((one) => one.id === taskId)!;

  // Quick chats stand together in a folder named as the user calls them.
  type Groups = { activeSpaceId: string; spaces: Array<{ id: string; groups: Array<{ id: string; name: string }>; groupOf: Record<string, string> }> };
  const snap0 = (await bridge('state:get')) as Groups;
  const space0 = snap0.spaces.find((s) => s.id === snap0.activeSpaceId)!;
  expect(space0.groups.find((g) => g.id === space0.groupOf[task.tabId!])?.name).toBe('Quick chats');

  // Archived (the tab's menu says Archive for a quick chat): its tab goes, its conversation is kept.
  expect(await bridge('agent:settle', { itemId: task.tabId })).toEqual({ ok: true });
  type Snap = { items: Record<string, { kind: string; threadId?: string }> };
  const open = async () => Object.values(((await bridge('state:get')) as Snap).items).some((item) => item.kind === 'agent' && item.threadId === task.threadId);
  await expect.poll(open).toBe(false);
  const listed = (await bridge('archive:chats')) as Array<{ threadId: string; title: string; lastSaid: string }>;
  expect(listed.map((one) => [one.threadId, one.title, one.lastSaid])).toEqual([[task.threadId, 'say Archive me.', 'Archive me.']]);

  // History › Archived lists it with the pages, with its figure and what it said last.
  await menuCommand(mozel, 'Show All History');
  const history = chrome.locator('.drawer .history');
  await expect(history).toBeVisible();
  await history.locator('.segmented .seg', { hasText: /^Archived$/ }).click();
  const row = history.locator('.entry-chat');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.title')).toHaveText('say Archive me.');
  await expect(row.locator('.url')).toHaveText('Archive me.');
  await expect(row.locator('.ico .pball.pb-lead.s-still')).toHaveCount(1);

  // A press brings it back as a tab, and it leaves the list.
  await row.click();
  await expect.poll(open, { timeout: 10_000 }).toBe(true);
  await expect(row).toHaveCount(0);
  expect(await bridge('archive:chats')).toEqual([]);
});

test('a conversation is kept as a page is: a favorite and a bookmark by its address, which bring it back from the archive', async () => {
  test.skip(true, 'decision 0015 phase 4 (0015 B7/B1): a favorite or bookmark of a conversation brings it back from the engine’s archive today; for a T3 thread the way back is thread.unarchive; the engine’s task:create is refused since phase 1');
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  type T = { id: string; tabId: string | null; threadId: string | null };
  const { folder } = (await bridge('task:scratch')) as { folder: string };
  const { taskId } = (await bridge('task:create', { prompt: 'say Keep me.', presetId: 'claude', cwd: folder, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
  await expect(chrome.locator('.pane.active .cv .cv-said', { hasText: /^Keep me\.$/ })).toBeVisible({ timeout: 30_000 });
  const task = ((await bridge('task:list')) as T[]).find((one) => one.id === taskId)!;
  const address = `mozel://conversation/${task.threadId}`;
  type Snap = { items: Record<string, { id: string; kind: string; threadId?: string }>; bookmarks: Array<{ id: string; url: string; title: string }> };
  const tabOf = async () => Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.kind === 'agent' && item.threadId === task.threadId)?.id ?? null;
  const archive = async () => {
    const tab = (await tabOf())!;
    expect(await bridge('agent:settle', { itemId: tab })).toEqual({ ok: true });
    await expect.poll(tabOf).toBeNull();
  };

  // A favorite: its tile draws the conversation's figure, and a quick chat's tab goes to its tile, as a page's does:
  // out of the list, the tile live and in front.
  const row = () => chrome.locator(`.sidebar .list .item[data-id="${task.tabId}"]`);
  await expect(row()).toHaveCount(1);
  await bridge('favorite:add', { url: address });
  const tile = chrome.locator('.favorites .fav:has(.glyph.conv)');
  await expect(tile).toHaveCount(1);
  await expect(tile.locator('.glyph.conv .pball.pb-lead')).toHaveCount(1);
  await expect(row()).toHaveCount(0);
  await expect(tile).toHaveClass(/\blive\b/);
  await expect(tile).toHaveClass(/\bactive\b/);
  // A bookmark: its row in the manager draws the figure and what it said last.
  const { id: bookmarkId } = (await bridge('bookmark:add', { url: address })) as { id: string };
  expect(((await bridge('state:get')) as Snap).bookmarks.find((one) => one.id === bookmarkId)?.title).toBe('say Keep me.');
  await chrome.locator('.bookmarks-head').hover();
  await chrome.locator('.bookmarks-head .manage').click();
  const mark = chrome.locator('.panel.bookmarks .bm-row', { hasText: 'say Keep me.' });
  await expect(mark.locator('.ico .pball.pb-lead')).toHaveCount(1);
  await expect(mark.locator('.detail')).toHaveText('Keep me.');
  await chrome.keyboard.press('Escape');

  // Archived from its tile, it comes back there by a press on the tile; also from its bookmark and from its address typed
  // in the field, each time to its tile.
  await tile.hover();
  await tile.locator('.fav-close').click();
  await expect.poll(tabOf).toBeNull();
  await expect(tile).not.toHaveClass(/\blive\b/);
  await tile.click();
  await expect.poll(tabOf, { timeout: 10_000 }).not.toBeNull();
  await expect(tile).toHaveClass(/\blive\b/);
  await expect(chrome.locator(`.sidebar .list .item[data-id="${await tabOf()}"]`)).toHaveCount(0);
  await archive();
  await bridge('bookmark:open', { id: bookmarkId });
  await expect.poll(tabOf, { timeout: 10_000 }).not.toBeNull();
  await archive();
  await bridge('item:open-url', { input: address, background: false });
  await expect.poll(tabOf, { timeout: 10_000 }).not.toBeNull();
  await expect(tile).toHaveClass(/\blive\b/);
  // Open, its address brings its tab to the front; a conversation that is not there cannot be kept.
  await bridge('item:open-url', { input: address, background: false });
  // Not a favorite any more: its tab goes back among the quick chats.
  const favorites = ((await bridge('state:get')) as { favorites: Array<{ id: string; url: string }> }).favorites;
  await bridge('favorite:remove', { id: favorites.find((one) => one.url === address)!.id });
  await expect(chrome.locator(`.sidebar .list .item[data-id="${await tabOf()}"]`)).toHaveCount(1);
  // A project's conversation stays in its project's folder; its tile only leads there.
  const promoted = ((await bridge('task:list')) as Array<{ title: string; tabId: string | null; threadId: string | null }>).find((one) => one.title === 'say Made a landing page.')!;
  await bridge('favorite:add', { url: `mozel://conversation/${promoted.threadId}` });
  await expect(chrome.locator(`.sidebar .list .item[data-id="${promoted.tabId}"]`)).toHaveCount(1);
  await expect(bridge('favorite:add', { url: 'mozel://conversation/00000000-gone' })).rejects.toThrow(/no longer here/);
});
