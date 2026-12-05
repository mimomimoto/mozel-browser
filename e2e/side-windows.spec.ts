// A terminal and a task's review in windows of their own. A terminal moves: its pane in the main window says where it
// went, what is typed there runs in the same session, and it comes back with what it printed meanwhile. A review opened
// from the drawer's own press shows its one task whatever tab is in front in the main window, hands the tab back, and
// closes when the task is put away. No network; the agent is a stand-in.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, menuCommand, type App } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let base: string;
let repo: string;
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { id: string; kind: string; title: string }> };
const frontItem = async () => {
  const snap = (await bridge('state:get')) as Snap;
  const open = snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
  return open.activeItemId;
};
const windowsAt = (page: string) => mozel.app.windows().filter((w) => w.url().includes(`/${page}`));

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-sidewin-')));
  repo = path.join(base, 'atlas');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...GIT_ENV, MOZEL_AGENT_ENV: 'inherit' } });
  await bridge('settings:set', {
    notifications: { agentDone: false, replyBar: false },
  });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a terminal moves to a window of its own, is typed in there, and comes back with what it printed', async () => {
  const { chrome } = mozel;
  const { itemId } = (await bridge('item:create', { kind: 'terminal', cwd: base })) as { itemId: string };
  const pane = chrome.locator('.pane.active');
  await expect(pane.locator('.xterm-rows')).toBeVisible({ timeout: 20_000 });

  // Moved (the press its menu and its pane's card make): a window of its own with the terminal in it.
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/terminal.html') });
  await bridge('terminal:window', { itemId });
  const own = await opened;
  const rows = own.locator('.tmwin-body .xterm-rows');
  await expect(rows).toBeVisible({ timeout: 20_000 });
  // The pane here says where it went, and draws no terminal (its program has one size).
  await expect(pane.locator('.tmaw-says')).toHaveText('In its own window');
  await expect(pane.locator('.term')).toHaveCount(0);

  // Typed in there: the same session runs it.
  await own.locator('.tmwin-body .xterm').click();
  await own.keyboard.type('echo side-$((40+2))');
  await own.keyboard.press('Enter');
  await expect(rows).toContainText('side-42', { timeout: 20_000 });
  // Its own find, in the strip: the hit is counted.
  await own.keyboard.press('Meta+f');
  await expect(own.locator('.tmwin-find')).toBeFocused();
  await own.keyboard.type('side-42');
  await expect(own.locator('.tmwin-count')).toHaveText(/^\d+ of \d+$/);
  await own.keyboard.press('Escape');
  await expect(own.locator('.tmwin-find')).toBeHidden();

  // Brought back from the card: the window closes, and the terminal here shows what was printed meanwhile.
  const closed = own.waitForEvent('close');
  await pane.locator('.tmaw-acts .btn', { hasText: /^Move Back Here$/ }).click();
  await closed;
  await expect(pane.locator('.tmaw')).toHaveCount(0);
  await expect(pane.locator('.xterm-rows')).toContainText('side-42', { timeout: 10_000 });
  expect(await frontItem()).toBe(itemId);

  // Moved again, then its tab closed: its window goes with it.
  const again = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/terminal.html') });
  await bridge('terminal:window', { itemId });
  const second = await again;
  await expect(pane.locator('.tmaw')).toHaveCount(1);
  const gone = second.waitForEvent('close');
  await bridge('item:close', { itemId });
  await gone;
  expect(windowsAt('terminal.html')).toHaveLength(0);
});

test('a task’s review opens in a window of its own, keeps its task whatever is in front, and closes when the task is put away', async () => {
  test.skip(true, 'decision 0015 phase 2 (d) (0015 B2): the review keyed by the T3 thread, in its own window too; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const { taskId } = (await bridge('task:create', { prompt: 'write notes/side.md From the side.', presetId: 'claude', cwd: repo, isolation: 'worktree' })) as { taskId: string };
  type Task = { id: string; title: string; phase: string; folder: string; sessionId: string | null };
  await expect.poll(async () => ((await bridge('task:list')) as Task[]).find((task) => task.id === taskId)?.phase, { timeout: 30_000 }).toBe('ready');
  const task = ((await bridge('task:list')) as Task[]).find((candidate) => candidate.id === taskId)!;
  const taskTab = Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.kind === 'terminal')!.id;
  await expect.poll(async () => frontItem()).toBe(taskTab);

  // The drawer's review of the task in front offers itself in a window; pressed, the window opens and the drawer closes.
  await menuCommand(mozel, 'Review the Task');
  await expect(chrome.locator('.task-review')).toBeVisible();
  await expect(chrome.locator('.task-review .task-file', { hasText: 'notes/side.md' })).toBeVisible({ timeout: 20_000 });
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/review.html') });
  await chrome.locator('.task-review .task-window').click();
  const own = await opened;
  await expect(chrome.locator('.task-review')).toBeHidden();
  await expect(own.locator('.cvwin-title')).toHaveText(task.title, { timeout: 20_000 });
  await expect(own.locator('.task-title')).toHaveValue(task.title);
  await expect(own.locator('.task-file', { hasText: 'notes/side.md' })).toBeVisible({ timeout: 20_000 });
  // It offers no window of its own again.
  await expect(own.locator('.task-window')).toHaveCount(0);
  // Its diff reads as in the drawer.
  await own.locator('.task-file', { hasText: 'notes/side.md' }).click();
  await expect(own.locator('.task-diff .line.add')).toHaveText('+From the side.\n');

  // Another tab in front in the main window: the window keeps its task.
  const { itemId: other } = (await bridge('item:create', { kind: 'terminal', cwd: base })) as { itemId: string };
  await expect.poll(async () => frontItem()).toBe(other);
  await own.waitForTimeout(300);
  await expect(own.locator('.task-title')).toHaveValue(task.title);
  // Its tab is handed back: the main window shows it again.
  await own.locator('.task-tab').click();
  await expect.poll(async () => frontItem()).toBe(taskTab);

  // Put away (its work being nowhere else, it asks first): the window closes.
  const closed = own.waitForEvent('close');
  const archived = bridge('task:archive', { taskId });
  await answer(mozel, 'Throw Away');
  await archived;
  await closed;
  expect(windowsAt('review.html')).toHaveLength(0);
});
