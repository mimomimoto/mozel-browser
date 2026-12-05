// Tasks (docs/decisions/0006-ade.md): work given to an agent, on a branch and in a worktree of its own. A task is a tab
// among the tabs, in its project's folder in the sidebar; the card for a new one and the review beside it are the only
// surfaces of their own. The whole life of one, on a repository made for the run: made from the card, noticed from
// elsewhere, reviewed beside its own terminal, committed, merged or pushed, put away by closing its tab, started again,
// and still there after the app was closed. The agent is a stand-in that does what its prompt says, line by line
// (e2e/fixtures/task-agent.mjs): no model, no network. Git never reads this machine's own configuration here, and the
// remote is a bare repository beside the project.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Task } from '../src/shared/tasks.ts';
import { answer, launchMozel, menuCommand, newTaskDesk, openDesk, question, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

type Session = { id: string; title: string; ai: string | null; status: string; cwd: string };
interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; sessionId?: string; cwd?: string }>;
}

const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const hasRef = (cwd: string, ref: string): boolean => {
  try {
    git(cwd, 'rev-parse', '--verify', '--quiet', ref);
    return true;
  } catch {
    return false;
  }
};

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const tasks = () => bridge('task:list') as Promise<Task[]>;
const taskNamed = async (title: string) => (await tasks()).find((task) => task.title === title);
const sessions = () => bridge('term:list') as Promise<Session[]>;
const state = () => bridge('state:get') as Promise<Snapshot>;
const space = async () => {
  const snap = await state();
  return snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
};
const frontItem = async () => {
  const snap = await state();
  const open = snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
  return open.activeItemId ? snap.items[open.activeItemId] : undefined;
};

const card = () => mozel.chrome.locator('.task-new');
const prompt = () => mozel.chrome.locator('.task-prompt');
const review = () => mozel.chrome.locator('.task-review');
const count = () => mozel.chrome.locator('.task-count');
const action = (name: RegExp) => mozel.chrome.locator('.task-actions .btn, .gp-sync-acts .btn', { hasText: name });
const strip = () => mozel.chrome.locator('.replybar');
const toast = () => mozel.chrome.locator('.toast');
const sidebarRow = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const folderHead = (name: string) => mozel.chrome.locator('.list .tab-group-head').filter({ has: mozel.chrome.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
/** The pane's own chip of the task in front: its review, opened (or closed again). */
const chip = () => mozel.chrome.locator('.stage-bar .task-chip-changes');
const openReview = async () => {
  if (await review().isHidden()) await chip().click();
  await expect(review()).toBeVisible();
};
/** Starts a task from the card, as a person does: the words, then ⌘↩. Its tab comes to the front and the card goes. */
const startTask = async (words: string, title: string): Promise<Task> => {
  await expect(card()).toBeVisible();
  await prompt().fill(words);
  await prompt().press('ControlOrMeta+Enter');
  await expect.poll(async () => (await taskNamed(title))?.phase, { timeout: 20_000 }).toBe('ready');
  await expect(card()).toBeHidden();
  const task = (await taskNamed(title))!;
  await expect.poll(async () => (await frontItem())?.id).toBe(task.tabId);
  return task;
};
/** Closes a tab with the cross on its row, as a person does. */
const closeTab = async (itemId: string) => {
  await sidebarRow(itemId).hover();
  await sidebarRow(itemId).locator('.close').click();
};
const chooseFromMenu = (label: string) =>
  mozel.app.evaluate((_electron, wanted) => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === wanted);
    if (!entry) throw new Error(`no entry ${wanted}`);
    (entry as unknown as { click: () => void }).click();
  }, label);
/** The app as the suite needs it: the folder dialog answers with the project, a context menu is kept instead of shown. */
const prepare = async (): Promise<void> => {
  await mozel.app.evaluate(({ dialog, Menu }, picked) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [picked] });
    Menu.prototype.popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  }, repo);
};

let base = '';
let repo = '';
let origin = '';
let worktrees = '';
let reading = '';
let hostEnv: Record<string, string> = {};

const FIRST = 'Fix the parser so that it keeps the last line';
const SECOND = 'Add a changelog';
const THIRD = 'Describe the project';
const FOURTH = 'New task';

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-tasks-')));
  repo = path.join(base, 'atlas');
  origin = path.join(base, 'origin.git');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n\nA small project.\n');
  writeFileSync(path.join(repo, 'src/parser.ts'), 'export function parse(text: string): string[] {\n  return text.split("\\n").slice(0, -1);\n}\n');
  writeFileSync(path.join(repo, '.gitignore'), '.env\n');
  // What a new worktree is given although Git does not carry it.
  writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  writeFileSync(path.join(repo, '.env'), 'KEY=value\n');
  git(base, 'init', '--quiet', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '--quiet', '-u', 'origin', 'main');

  // The host's program is a stand-in on a path of its own: no test reaches a real host or the user's account there.
  hostEnv = { MOZEL_GH: path.join(base, 'gh'), FAKE_GH_STORE: path.join(base, 'host-store'), MOZEL_AGENT_ENV: 'inherit' };
  writeFileSync(hostEnv['MOZEL_GH']!, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve(import.meta.dirname, 'fixtures', 'fake-gh.mjs')}" "$@"\n`);
  chmodSync(hostEnv['MOZEL_GH']!, 0o755);

  server = await startServer({ '/': '<title>Reading</title><h1>A page</h1>' });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { ...GIT_ENV, ...hostEnv } });
  worktrees = path.join(mozel.userData, 'worktrees');
  await prepare();
  await bridge('settings:set', {
    notifications: { agentDone: false, replyBar: true },
  });
  reading = ((await bridge('item:open-url', { input: `${server.url}/`, background: false })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Reading' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the card for a new task opens with the prompt in hand, and a folder that is a repository offers a worktree', async () => {
  const { chrome } = mozel;
  await newTaskDesk(mozel);
  await expect(card()).toBeVisible();
  await expect(prompt()).toBeFocused();
  // Nothing to work in yet: no folder, so no start; the shelf has no project, only the way to a folder.
  await expect(chrome.locator('.task-hint')).toHaveText('Choose the folder this task is for.');
  await expect(chrome.locator('.task-start')).toBeDisabled();
  await expect(chrome.locator('.dshelf-card[data-root]')).toHaveCount(0);
  await chrome.locator('.dshelf-choose').click();
  // Chosen, it is the card that is lit, with its branch; where and how are one button under the field.
  await expect(chrome.locator('.dshelf-card.on .dshelf-name')).toHaveText('atlas');
  await expect(chrome.locator('.dshelf-card.on .dshelf-br')).toHaveText('main');
  await expect(chrome.locator('.desk-how')).toHaveText('Own worktree from main · Ask first');
  await expect(chrome.locator('.task-hint')).toBeHidden();
  // Words are not needed to start: an agent can be told in its own terminal.
  await expect(chrome.locator('.task-start')).toBeEnabled();
  // The card is a list of nothing: no tasks stand in it, and no second sidebar.
  await expect(chrome.locator('.task-new .task-row, .task-new .task-list')).toHaveCount(0);
});

test('a task gets a branch, a worktree and a tab in its project’s folder, and its agent the prompt', async () => {
  test.skip(true, 'decision 0015 phase 1, done for the launch (a worktree task is T3’s workspaceStrategy, e2e/t3-phase1.spec.ts); the terminal agent’s half goes with phase 5 (0015 G); the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const task = await startTask(
    [FIRST, 'write src/parser.ts export function parse(text: string): string[] { return text.split("\\n"); }', 'write notes/why.md The last line was dropped by slice.', 'commit Keep the last line'].join('\n'),
    FIRST,
  );
  expect(task.branch).toMatch(/^mozel\/fix-the-parser-so-that-it-keeps-[0-9a-f]{6}$/);
  expect(task.base).toBe('main');
  expect(task.root).toBe(repo);
  expect(task.folder).toBe(path.join(worktrees, 'atlas', task.branch!.split('/')[1]!));
  expect(git(task.folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(task.branch);
  // The file Git does not carry was given to it; the project's own checkout is as it was.
  expect(task.copied).toBe(1);
  expect(readFileSync(path.join(task.folder, '.env'), 'utf8')).toBe('KEY=value\n');
  // The agent had the whole prompt as its argument: it did what the lines said, in the worktree.
  await expect.poll(() => existsSync(path.join(task.folder, 'notes/why.md')), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => git(task.folder, 'log', '-1', '--format=%s'), { timeout: 20_000 }).toBe('Keep the last line');
  expect(existsSync(path.join(repo, 'notes/why.md'))).toBe(false);
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  // Its agent is a tab: in front, with the task's name, a tile of its own, in the folder of its project.
  const tab = (await state()).items[task.tabId!]!;
  expect(tab.sessionId).toBe(task.sessionId);
  expect(tab.title).toBe(FIRST);
  expect(tab.cwd).toBe(task.folder);
  const open = await space();
  expect(open.groups.map((group) => [group.name, group.root])).toEqual([['atlas', repo]]);
  expect(open.groupOf[tab.id]).toBe(open.groups[0]!.id);
  await expect(folderHead('atlas')).toBeVisible();
  // The tab of a task's agent wears the agent's figure where its tile would be (lib/pixel-ball.ts): a lead, started by the user.
  await expect(chrome.locator(`.list .tab-group .item[data-id="${tab.id}"] .ico > .pball.pb-lead`)).toHaveCount(1);
  // The program's own title ("Task agent") did not take the name away.
  expect((await sessions()).find((s) => s.id === task.sessionId)?.title).toBe(FIRST);
  // The line typed for it is short: the prompt's file is named in the session's environment.
  await expect(chrome.locator('.pane .xterm-rows')).toContainText('"$(cat "$MOZEL_TASK_PROMPT")"');
  await expect(chrome.locator('.pane .xterm-rows')).toContainText('Committed: Keep the last line');
});

test('a task tells of itself where the user is: the mark on its tab, and the strip under the page', async () => {
  test.skip(true, 'decision 0015 phase 5 (0015 G, B1): the terminal agent’s marks and strip are the engine’s; a T3 thread’s row and strip are proven by e2e/t3-link.spec.ts and e2e/t3-conversation.spec.ts; the engine’s task:create is refused since phase 1');
  const task = (await taskNamed(FIRST))!;
  // More to do, and the user goes to read a page meanwhile.
  await bridge('term:reply', { sessionId: task.sessionId, text: 'append notes/why.md And a test would have caught it.', ai: true });
  await mozel.chrome.locator('.list .item', { hasText: 'Reading' }).click();
  await expect.poll(async () => (await frontItem())?.id).toBe(reading);
  await expect.poll(() => readFileSync(path.join(task.folder, 'notes/why.md'), 'utf8'), { timeout: 20_000 }).toBe('The last line was dropped by slice.\nAnd a test would have caught it.\n');
  // The agent has come to rest: its tab says so (the full dot of what waits, on its row and on its folder's head), and so does the strip under the page.
  await expect(sidebarRow(task.tabId!).locator('.pball[data-bead="waits"]')).toHaveCount(1, { timeout: 20_000 });
  // (A project's head folds at a press on it: it has no chevron.)
  await folderHead('atlas').locator('.name').click();
  await expect(folderHead('atlas').locator('.head-figs .pball[data-bead="waits"]')).toHaveCount(1);
  await folderHead('atlas').locator('.name').click();
  await expect(folderHead('atlas').locator('.head-figs')).toHaveCount(0);
  await expect(strip()).toHaveClass(/open/, { timeout: 20_000 });
  await expect(strip().locator('.who')).toHaveText(`${FIRST} · task-agent`);
  await expect(strip().locator('.line')).toHaveText('Added a line to notes/why.md');
  // Answered from there, without leaving the page.
  await strip().locator('.reply').click();
  await mozel.chrome.keyboard.type('write docs/notes.md From the strip.');
  await mozel.chrome.keyboard.press('Enter');
  await expect.poll(() => existsSync(path.join(task.folder, 'docs/notes.md')), { timeout: 20_000 }).toBe(true);
  expect((await frontItem())?.id).toBe(reading);
});

test('the review stands beside the task’s own terminal, and follows the task in front', async () => {
  test.skip(true, 'decision 0015 phase 2 (d) (0015 B2): the review beside the conversation, keyed by the thread; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const task = (await taskNamed(FIRST))!;
  // With a page in front there is no task to review, and nothing is listed instead.
  await menuCommand(mozel, 'Review the Task');
  await expect(review()).toBeVisible();
  await expect(chrome.locator('.task-empty')).toHaveText(/The tab in front is not a task\./);
  await expect(chrome.locator('.task-review .task-row, .task-review .task-list')).toHaveCount(0);
  await menuCommand(mozel, 'Review the Task');
  await expect(review()).toBeHidden();
  // The task's tab in front: its pane carries the way to its review, and the terminal stays on the stage beside it.
  await sidebarRow(task.tabId!).click();
  await expect.poll(async () => (await frontItem())?.id).toBe(task.tabId);
  await expect(chip()).toBeVisible();
  await chip().click();
  await expect(review()).toBeVisible();
  await expect(mozel.chrome.locator('.stage-bar .task-chip')).toHaveClass(/on/);
  await expect(chrome.locator('.pane .term')).toBeVisible();
  await expect(chrome.locator('.task-title')).toHaveValue(FIRST);
  await expect(chrome.locator('.task-meta')).toHaveText('Task agent · atlas');
  await expect(chrome.locator('.gp-branch')).toHaveText(`${task.branch} from main`);
  await expect(count()).toHaveText('3 files changed · 1 commit · 2 not committed', { timeout: 20_000 });
  await expect(chrome.locator('.task-file .letter')).toHaveText(['A', 'A', 'M']);
  await chrome.locator('.task-file', { hasText: 'src/parser.ts' }).click();
  await expect(chrome.locator('.task-diff .line.del')).toHaveCount(3);
  await expect(chrome.locator('.task-diff .line.add')).toHaveText('+export function parse(text: string): string[] { return text.split("\\n"); }\n');
  // What is not committed cannot be merged or pushed; it can be committed.
  await expect(action(/^Commit…$/)).toBeEnabled();
  await expect(action(/^Merge into main$/)).toBeDisabled();
  await expect(action(/^Push$/)).toBeDisabled();
  // A page in front again (the one the work is checked against): the review keeps its task, and offers the way back.
  await chrome.locator('.list .item', { hasText: 'Reading' }).click();
  await expect.poll(async () => (await frontItem())?.id).toBe(reading);
  await expect(chrome.locator('.task-title')).toHaveValue(FIRST);
  await expect(chrome.locator('.task-tab')).toHaveText('Show its tab');
  await chrome.locator('.task-tab').click();
  await expect.poll(async () => (await frontItem())?.id).toBe(task.tabId);
  await expect(chrome.locator('.task-tab')).toBeHidden();
});

test('the review reads better: numbers and colours, one column or two, a commit by itself, a search, what was looked at, whitespace', async () => {
  test.skip(true, 'decision 0015 phase 2 (d) (0015 B2): the review keyed by the thread; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const task = (await taskNamed(FIRST))!;
  await openReview();
  await expect(count()).toHaveText('3 files changed · 1 commit · 2 not committed', { timeout: 20_000 });
  await chrome.locator('.task-file', { hasText: 'src/parser.ts' }).click();
  const added = chrome.locator('.task-diff .line.add');
  // The numbers beside a line (as it was, as it is) are drawn, not text; the code is in the editor's colours.
  await expect(added).toHaveText('+export function parse(text: string): string[] { return text.split("\\n"); }\n');
  await expect(added).toHaveAttribute('data-nums', '  1');
  await expect(chrome.locator('.task-diff .line.del').first()).toHaveAttribute('data-nums', '1  ');
  await expect(added.locator('.tok-keyword').first()).toHaveText('export');
  await expect(chrome.locator('.task-diff-path')).toHaveText('src/parser.ts');

  // Two columns, kept in Settings, the drawer wider: the removed line beside the line added in its place.
  await chrome.locator('.task-diff-mode .seg', { hasText: /^Split$/ }).click();
  await expect(chrome.locator('.task-diff.split')).toBeVisible();
  await expect.poll(async () => ((await bridge('settings:get')) as { reviewSplit: boolean }).reviewSplit).toBe(true);
  await expect(chrome.locator('main.content')).toHaveClass(/drawer-split/);
  const pairs = chrome.locator('.task-diff .split-row:not(.split-hunk)');
  await expect(pairs).toHaveCount(3);
  await expect(pairs.first().locator('.line')).toHaveClass([/\bdel\b/, /\badd\b/]);
  await expect(pairs.nth(1).locator('.line')).toHaveClass([/\bdel\b/, /\bempty\b/]);
  await chrome.locator('.task-diff-mode .seg', { hasText: /^Unified$/ }).click();
  await expect(chrome.locator('.task-diff.split')).toHaveCount(0);
  await expect(chrome.locator('main.content')).not.toHaveClass(/drawer-split/);

  // One commit by itself: its files only, and its own change of one.
  const subject = git(task.folder, 'log', '-1', '--format=%s', 'HEAD');
  const inCommit = git(task.folder, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort();
  await chrome.locator('.task-scope-pick').selectOption({ index: 1 });
  await expect(count()).toHaveText(new RegExp(`^[0-9a-f]{7} · ${subject} · ${inCommit.length} files?$`));
  await expect(chrome.locator('.task-file .path')).toHaveText(inCommit);
  await chrome.locator('.task-file').first().click();
  await expect(chrome.locator('.task-diff-path')).toHaveText(inCommit[0]!);
  await expect(chrome.locator('.task-viewed')).toHaveCount(0);
  await chrome.locator('.task-scope-pick').selectOption({ index: 0 });
  await expect(count()).toHaveText('3 files changed · 1 commit · 2 not committed');

  // A search through every changed file: a hit opens its file at the line, marked.
  await chrome.locator('.task-search').fill('LAST LINE');
  await chrome.locator('.task-search').press('Enter');
  await expect(chrome.locator('.task-hit')).toHaveCount(1);
  await expect(chrome.locator('.task-hit .task-hit-where')).toHaveText('notes/why.md:1 (added)');
  await expect(chrome.locator('.task-hit mark')).toHaveText('last line');
  await chrome.locator('.task-hit').click();
  await expect(chrome.locator('.task-diff-path')).toHaveText('notes/why.md');
  await expect(chrome.locator('.task-diff .line.found')).toHaveText('+The last line was dropped by slice.\n');
  // Escape empties the search before it closes anything.
  await chrome.locator('.task-search').press('Escape');
  await expect(chrome.locator('.task-search')).toHaveValue('');
  await expect(review()).toBeVisible();
  await expect(count()).toHaveText('3 files changed · 1 commit · 2 not committed');

  // Looked at: marked and kept with the task, dimmed in the list; the next file not looked at comes up.
  await chrome.locator('.task-viewed input').click();
  await expect(chrome.locator('.task-diff-path')).not.toHaveText('notes/why.md');
  await expect(chrome.locator('.task-file.viewed .path')).toHaveText('notes/why.md');
  await expect(chrome.locator('.task-viewed-count')).toHaveText('1 of 3 viewed');
  await expect.poll(async () => Object.keys((await taskNamed(FIRST))?.viewed ?? {})).toEqual(['notes/why.md']);
  // Changed again, it is no longer looked at.
  const why = readFileSync(path.join(task.folder, 'notes/why.md'), 'utf8');
  writeFileSync(path.join(task.folder, 'notes/why.md'), 'The last line was dropped by slice(0, -1).\n');
  await expect(chrome.locator('.task-file.viewed')).toHaveCount(0, { timeout: 15_000 });
  await expect(chrome.locator('.task-viewed-count')).toHaveCount(0);

  // Whitespace: a change of it alone is left out when asked, and said so.
  const readme = readFileSync(path.join(task.folder, 'README.md'), 'utf8');
  writeFileSync(path.join(task.folder, 'README.md'), '#  Atlas\n\nA small project.\n');
  await expect(chrome.locator('.task-file', { hasText: 'README.md' })).toBeVisible({ timeout: 15_000 });
  await chrome.locator('.task-file', { hasText: 'README.md' }).click();
  await expect(chrome.locator('.task-diff .line.del')).toHaveText('-# Atlas\n');
  await chrome.locator('.task-space').click();
  await expect(chrome.locator('.task-space')).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.task-diff')).toHaveText('Only whitespace changed here, and Hide Whitespace leaves it out.');
  await chrome.locator('.task-space').click();
  await expect(chrome.locator('.task-diff .line.del')).toHaveText('-# Atlas\n');
  // As it was, for the tests after this one.
  writeFileSync(path.join(task.folder, 'README.md'), readme);
  writeFileSync(path.join(task.folder, 'notes/why.md'), why);
  await expect(count()).toHaveText('3 files changed · 1 commit · 2 not committed', { timeout: 15_000 });
});

test('what the task changed is committed and merged from the review; merged, it is put away without a question', async () => {
  test.skip(true, 'decision 0015 phase 2 (d) (0015 B2: Mozel’s merge on the thread’s checkout) and phase 4 (B1: Put Away is thread.archive); the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const task = (await taskNamed(FIRST))!;
  await openReview();
  await action(/^Commit…$/).click();
  const message = chrome.locator('.task-message');
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(FIRST);
  await message.fill('Say why');
  await message.press('Enter');
  await expect.poll(() => git(task.folder, 'log', '-1', '--format=%s')).toBe('Say why');
  await expect(toast()).toHaveText('Committed');
  await expect(message).toBeHidden();
  await expect(count()).toHaveText('3 files changed · 2 commits');
  // The project has work of its own in progress: nothing is merged into it, and it is said why.
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n\nMine.\n');
  await expect(action(/^Merge into main$/)).toBeEnabled();
  await action(/^Merge into main$/).click();
  await expect(toast()).toHaveText('main has changes that are not committed: commit or stash them first');
  expect(existsSync(path.join(repo, 'notes/why.md'))).toBe(false);
  git(repo, 'checkout', '--', 'README.md');
  await expect(action(/^Merge into main$/)).toBeEnabled();
  await action(/^Merge into main$/).click();
  await expect.poll(async () => (await taskNamed(FIRST))?.outcome?.how).toBe('merged');
  await expect(toast()).toHaveText('Merged into main');
  expect(readFileSync(path.join(repo, 'docs/notes.md'), 'utf8')).toBe('From the strip.\n');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Say why');
  await expect(chrome.locator('.task-status')).toHaveText('merged');
  // Its mark is the small dot of a quiet task, the shape its row wears: not a ring, which is a task at work.
  expect(await chrome.evaluate(() => getComputedStyle(document.querySelector('.task-status')!, '::before').width)).toBe('5px');
  // Its work is in main: it goes without a question, with its tab, its agent, its worktree and its branch.
  await chrome.locator('.task-actions .put-away').click();
  await expect.poll(async () => (await taskNamed(FIRST)) === undefined).toBe(true);
  await expect(question(mozel)).toHaveCount(0);
  expect(existsSync(task.folder)).toBe(false);
  expect(hasRef(repo, `refs/heads/${task.branch}`)).toBe(false);
  expect(existsSync(path.join(mozel.userData, 'tasks', `${task.id}.txt`))).toBe(false);
  await expect.poll(async () => (await state()).items[task.tabId!]).toBeUndefined();
  await expect.poll(async () => (await sessions()).some((s) => s.id === task.sessionId)).toBe(false);
  // The project's folder stays where it is, for the next task.
  await expect(folderHead('atlas')).toBeVisible();
  await expect(chrome.locator('.task-empty')).toBeVisible();
});

test('the folder of a project starts its next task; closing a task’s tab asks before work is thrown away', async () => {
  test.skip(true, 'decision 0015 phase 4 (0015 B1): closing a thread’s tab settles it in T3 (e2e/t3-link.spec.ts); a worktree T3 made is removed only by vcs.removeWorktree on the user’s press; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  await folderHead('atlas').hover();
  await folderHead('atlas').locator('.new-task').click();
  await expect(card()).toBeVisible();
  await expect(prompt()).toBeFocused();
  await expect(chrome.locator('.desk-project.on .desk-name')).toHaveText('atlas');
  const task = await startTask([SECOND, 'write CHANGELOG.md First entry.'].join('\n'), SECOND);
  await expect.poll(() => existsSync(path.join(task.folder, 'CHANGELOG.md')), { timeout: 20_000 }).toBe(true);
  // The card took the review's place; opened again, the review shows the task that came to the front.
  await openReview();
  await expect(chrome.locator('.task-title')).toHaveValue(SECOND);
  await expect(count()).toHaveText('1 file changed · 1 not committed', { timeout: 20_000 });
  // Its tab is the task: closing it would lose the work, so it is asked first, and "Cancel" keeps everything.
  await closeTab(task.tabId!);
  await expect(question(mozel)).toContainText(`Throw away “${SECOND}”?`);
  await expect(question(mozel)).toContainText('It has changes that are not committed. Its worktree and its branch are removed.');
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  expect((await state()).items[task.tabId!]?.sessionId).toBe(task.sessionId);
  expect(existsSync(path.join(task.folder, 'CHANGELOG.md'))).toBe(true);
  // Committed with the name it has, then pushed: the remote has the branch.
  await action(/^Commit…$/).click();
  await chrome.locator('.task-message').press('Enter');
  await expect.poll(() => git(task.folder, 'log', '-1', '--format=%s')).toBe(SECOND);
  const tabsBefore = Object.keys((await state()).items).length;
  await expect(action(/^Push$/)).toBeEnabled();
  await action(/^Push$/).click();
  await expect.poll(async () => (await taskNamed(SECOND))?.outcome?.how, { timeout: 20_000 }).toBe('pushed');
  expect(git(origin, 'log', '-1', '--format=%s', task.branch!)).toBe(SECOND);
  // A remote that is a folder has no page to propose it on: no tab is opened for one.
  expect(Object.keys((await state()).items).length).toBe(tabsBefore);

  // The host's own program is on this machine (a stand-in here): the pull request is opened from the review, as a draft.
  const pull = chrome.locator('.task-pr');
  await expect(pull).toBeHidden();
  await expect(action(/^Pull request…$/)).toBeEnabled();
  // The review has been open on this task all along, and the program was never run: no host is asked about anything
  // by looking at a task.
  expect(existsSync(path.join(hostEnv['FAKE_GH_STORE']!, 'calls.jsonl'))).toBe(false);
  await action(/^Pull request…$/).click();
  await expect(chrome.locator('.task-pr-title')).toBeFocused();
  await expect(chrome.locator('.task-pr-title')).toHaveValue(SECOND);
  await chrome.locator('.task-pr-body').fill('It lists what changed.');
  await expect(pull.getByRole('button', { name: 'As a draft' })).toHaveAttribute('aria-pressed', 'true');
  await pull.getByRole('button', { name: 'Open it' }).click();
  await expect(pull.locator('.task-pr-number')).toHaveText('#1', { timeout: 20_000 });
  await expect(pull.locator('.task-pr-words')).toHaveText('Draft');
  // What the program was asked: each value in one argument, in the task's own folder.
  const calls = (): Array<{ args: string[]; cwd: string }> =>
    readFileSync(path.join(hostEnv['FAKE_GH_STORE']!, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[]; cwd: string });
  const made = calls().find((call) => call.args[1] === 'create')!;
  expect(made.args).toEqual(['pr', 'create', `--title=${SECOND}`, '--body=It lists what changed.', '--base=main', `--head=${task.branch}`, '--draft']);
  expect(made.cwd).toBe(realpathSync(task.folder));
  // Once it is open there is nothing to open: the button gives way to where the pull request stands.
  await expect(action(/^Pull request…$/)).toHaveCount(0);
  // Where it stands is kept with the task, as the host last said it; the host is asked again by a press, not by itself.
  expect((await taskNamed(SECOND))?.pull?.number).toBe(1);
  const asked = calls().length;
  await pull.getByTitle('Ask the host where it stands now').click();
  await expect.poll(() => calls().length).toBe(asked + 1);
  expect(calls().at(-1)?.args.slice(0, 3)).toEqual(['pr', 'view', task.branch]);
  // Its number opens it as a tab (a made-up address here: the tab is made, the page is not asked for).
  // Marked ready, it can be merged on the host: asked first, and "Cancel" merges nothing.
  await pull.getByRole('button', { name: 'Ready for review' }).click();
  await expect(pull.locator('.task-pr-words')).toHaveText('Open', { timeout: 20_000 });
  await pull.getByRole('button', { name: 'Merge on the host…' }).click();
  await expect(question(mozel)).toContainText(`Merge “${SECOND}” into main on the host?`);
  await answer(mozel, 'Cancel');
  await expect(pull.locator('.task-pr-words')).toHaveText('Open');
  expect(calls().some((call) => call.args[1] === 'merge')).toBe(false);
  // Asked in one way (as one commit, the first time), with the other ways the host allows a press away: they come as a
  // menu under the button. This one is rebased.
  const shown = await mozel.app.evaluate(({ Menu }) => {
    // The menu is kept instead of shown (a test cannot press a native one); the real popup is put back after.
    (globalThis as unknown as { __realPopup?: PropertyDescriptor | undefined }).__realPopup = Object.getOwnPropertyDescriptor(Menu.prototype, 'popup');
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
    return true;
  });
  expect(shown).toBe(true);
  await pull.getByRole('button', { name: 'Merge on the host…' }).click();
  await expect(question(mozel).locator('button')).toHaveText(['Cancel', 'Another Way…', 'Squash and Merge']);
  expect(calls().at(-1)?.args).toEqual(['repo', 'view', '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed']);
  await answer(mozel, 'Another Way…');
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((entry) => entry.label) ?? [])).toEqual(['Merge Commit', 'Rebase and Merge']);
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Rebase and Merge');
    (entry as unknown as { click: () => void }).click();
  });
  await expect(pull.locator('.task-pr-words')).toHaveText('Merged', { timeout: 20_000 });
  expect(calls().at(-2)?.args).toEqual(['pr', 'merge', task.branch, '--rebase']);
  await mozel.app.evaluate(({ Menu }) => {
    const real = (globalThis as unknown as { __realPopup?: PropertyDescriptor }).__realPopup;
    if (real) Object.defineProperty(Menu.prototype, 'popup', real);
  });
  await expect(pull.getByRole('button', { name: 'Merge on the host…' })).toHaveCount(0);
  // Now its work is on the remote: the tab closes without a question, and the task goes with it.
  await closeTab(task.tabId!);
  await expect.poll(async () => (await taskNamed(SECOND)) === undefined).toBe(true);
  await expect(question(mozel)).toHaveCount(0);
  await expect.poll(async () => (await state()).items[task.tabId!]).toBeUndefined();
  expect(existsSync(task.folder)).toBe(false);
  expect(hasRef(repo, `refs/heads/${task.branch}`)).toBe(false);
  expect(hasRef(origin, `refs/heads/${task.branch}`)).toBe(true);
});

test('a task in the project’s own folder has no branch to land, and leaves the folder as it is', async () => {
  test.skip(true, 'decision 0015 phase 4 (0015 B1): a thread in the project’s own folder is T3’s workspaceStrategy root; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  await folderHead('atlas').hover();
  await folderHead('atlas').locator('.new-task').click();
  await chrome.locator('.task-where .seg', { hasText: 'In the project' }).click();
  await expect(chrome.locator('.task-hint')).toHaveText('Task agent works in atlas itself, on main: its changes are not kept apart from yours.');
  const task = await startTask([THIRD, 'append README.md More about it.'].join('\n'), THIRD);
  expect(task.branch).toBeNull();
  expect(task.folder).toBe(repo);
  await expect.poll(() => readFileSync(path.join(repo, 'README.md'), 'utf8'), { timeout: 20_000 }).toContain('More about it.');
  await openReview();
  await expect(chrome.locator('.task-meta')).toHaveText('Task agent · atlas · in the project’s own folder');
  await expect(count()).toContainText('1 not committed', { timeout: 20_000 });
  await expect(chrome.locator('.task-actions .btn')).toHaveText(['Put away']);
  await closeTab(task.tabId!);
  await expect.poll(async () => (await taskNamed(THIRD)) === undefined).toBe(true);
  await expect(question(mozel)).toHaveCount(0);
  expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toContain('More about it.');
  git(repo, 'checkout', '--', 'README.md');
});

test('the agents’ home: the Dashboard’s row above the favorites, the desk by the Launcher’s More choices; projects stand on a shelf of their own', async () => {
  test.skip(true, 'decision 0015 phase 5: its setup is this suite’s engine tasks (three put away); the Dashboard’s row and the desk on T3 are proven by e2e/dashboard.spec.ts and e2e/t3-phase1.spec.ts');
  const { chrome } = mozel;
  // The Dashboard's row where the home field stood; its Launcher takes the words, its More choices the desk.
  const home = chrome.locator('.sidebar .dash-row');
  const dash = chrome.locator('.sidebar .dash-open');
  // One way in: the row under the spaces, above the favorites and the list. The dock has no sign for a task or for the agents.
  const [field, fleet, list] = await Promise.all([home.boundingBox(), chrome.locator('.sidebar .fleet').boundingBox(), chrome.locator('.space-page:not([hidden]) .space-open').boundingBox()]);
  expect(field!.y).toBeGreaterThanOrEqual(fleet!.y + fleet!.height);
  expect(field!.y + field!.height).toBeLessThanOrEqual(list!.y);
  expect(Math.round(field!.height)).toBe(48);
  await expect(dash).toHaveAttribute('aria-label', 'Dashboard');
  // The Lead a press would start: its figure in the Launcher, ready (in its colour, still).
  await expect(chrome.locator('.launcher-fig .pball.pb-lead.s-ready')).toHaveCount(1);
  // No task is there now (the three before were put away): the Launcher names the open space's only project; the
  // closed field's label for it has no counterpart on the board.
  expect(await tasks()).toEqual([]);
  await expect(chrome.locator('.launcher-chip.proj .launcher-chip-name')).toHaveText('atlas');
  expect(await chrome.locator('.sidebar .dock button').evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).title))).not.toEqual(expect.arrayContaining(['New task']));
  await expect(chrome.locator('.sidebar .dock button[title^="Agents"]')).toHaveCount(0);

  // The project's folder stands in the right sidebar, also while it holds no tab; the left list is the bookmarks' rule
  // (it stands with none too), the rest's line, then the page.
  const order = () =>
    chrome.locator('.space-page:not([hidden]) .space-open > .list:not(.pinned)').evaluate((el) =>
      [...el.children]
        .filter((child) => !child.classList.contains('indicator') && child.getClientRects().length > 0)
        .map((child) => (child.classList.contains('proj-rule') ? 'rule' : child.classList.contains('rest-rule') ? 'line' : child.classList.contains('bookmarks-section') ? 'bookmarks' : child.classList.contains('tab-group') ? `folder ${child.querySelector('.name')?.textContent ?? ''}` : `tab ${(child as HTMLElement).dataset['id'] ?? ''}`)),
    );
  expect(await order()).toEqual(['bookmarks', 'line', `tab ${reading}`]);
  await expect(chrome.locator('.sidebar-right .list .tab-group-head .name')).toHaveText(['atlas']);

  // Pressed: the dashboard is on the stage with the keyboard in the Launcher, and the row is the one in use; More choices: the
  // desk, with the keyboard in its field.
  await bridge('item:activate', { itemId: reading });
  await dash.click();
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  await expect(dash).toHaveAttribute('aria-pressed', 'true');
  await chrome.locator('.launcher-more').click();
  await expect(card()).toBeVisible();
  await expect(prompt()).toBeFocused();
  // The question names the project (T3 Code's and Codex's "What should we build in …?"); pressed, its list: the
  // projects of this space with their marks, no project, and a way to another folder. A press chooses one.
  const pickProject = chrome.locator('.desk-pick-project');
  await expect(chrome.locator('.desk-title')).toHaveText(/^What should we build in .+\?$/);
  await pickProject.click();
  await expect(pickProject).toHaveAttribute('aria-expanded', 'true');
  const atlas = chrome.locator('.desk-project', { has: chrome.locator('.desk-name', { hasText: /^atlas$/ }) });
  await expect(atlas).toHaveCount(1);
  await expect(chrome.locator('.desk-folder-add')).toHaveText('Another folder…');
  await atlas.click();
  await expect(chrome.locator('.desk-projects-pop')).toBeHidden();
  await expect(atlas).toHaveAttribute('aria-checked', 'true');
  await expect(chrome.locator('.desk-title')).toHaveText('What should we build in atlas?');
  // The card begins with what the last task was started with (in the project's own folder); a worktree is one press away.
  await expect(chrome.locator('.task-where .seg.on')).toHaveText('In the project');
  await expect(chrome.locator('.task-hint')).toHaveText('Task agent works in atlas itself, on main: its changes are not kept apart from yours.');
  await chrome.locator('.task-where .seg', { hasText: 'Own worktree' }).click();
  await expect(chrome.locator('.task-hint')).toHaveText('Task agent works on a branch and in a worktree of its own, from main. It opens as a tab in atlas.');
  // Who: the agent, in the field's foot. It runs in a terminal (Mozel has no conversation of its own for it), and says so.
  const pickAgent = chrome.locator('.desk-pick-agent');
  await expect(pickAgent).toHaveText(/^Task agent\s*in a terminal$/);
  await pickAgent.click();
  await expect(chrome.locator('.desk-agent[data-preset="task-agent"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.desk-terminal')).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.desk-terminal')).toBeDisabled();
  // An agent Mozel knows by name and has no preset for stands in the same list, dashed, with whether its program is on
  // this machine.
  const known = (await bridge('agent:known')) as Array<{ id: string; name: string; found: boolean; presetId: string | null }>;
  expect(known.map((agent) => [agent.id, agent.presetId])).toEqual([
    ['claude', null],
    ['codex', null],
    ['opencode', null],
  ]);
  for (const agent of known) {
    await expect(chrome.locator(`.desk-agent[data-known="${agent.id}"]`)).toHaveClass(/dashed/);
    await expect(chrome.locator(`.desk-agent[data-known="${agent.id}"] .desk-sub`)).toHaveText(agent.found ? 'on this Mac · add it' : 'not on this Mac');
  }
  // Escape closes the list, not the page, and the keyboard is back on its button.
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.desk-agents-pop')).toBeHidden();
  await expect(card()).toBeVisible();
  await expect(pickAgent).toBeFocused();
  // While the field is empty: things to begin with. A press puts the words in the field, and they go.
  await prompt().fill('');
  const starters = chrome.locator('.desk-starter');
  await expect(starters).toHaveCount(3);
  await starters.first().click();
  await expect(prompt()).toHaveValue('Review what changed on this branch, and say what could break');
  await expect(chrome.locator('.desk-starters')).toBeHidden();
  await prompt().fill('');
  await expect(chrome.locator('.desk-starters')).toBeVisible();
  // Setting agents up is in Settings › Agents, a press away in the same list.
  await pickAgent.click();
  await chrome.locator('.desk-setup-agents').click();
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Agents');
  // Back at the desk by the dashboard; Escape takes it back to the dashboard, and the row pressed once more puts the
  // dashboard away: what was in front is there again.
  await openDesk(chrome);
  await expect(card()).toBeVisible();
  await prompt().press('Escape');
  await expect(card()).toBeHidden();
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  await dash.click();
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await expect(dash).toHaveAttribute('aria-pressed', 'false');
  expect((await frontItem())?.id).toBe(reading);

  // A task started from the desk stands in its project's folder, above the line; in front, the Launcher names its project.
  await openDesk(chrome);
  await pickProject.click();
  await atlas.click();
  await expect(atlas).toHaveAttribute('aria-checked', 'true');
  const made = await startTask('From the home', 'From the home');
  expect(await order()).toEqual(['bookmarks', 'line', `tab ${reading}`]);
  await expect(chrome.locator('.sidebar-right .list .tab-group-head .name')).toHaveText(['atlas']);
  expect((await space()).itemIds).toEqual([made.tabId, reading]);
  await expect(chrome.locator('.launcher-chip.proj .launcher-chip-name')).toHaveText('atlas');
  await expect(dash).toHaveAttribute('aria-pressed', 'false');
  // The next tab walks the list as it is seen: from the task down to the page, and round again.
  await menuCommand(mozel, 'Next Tab');
  await expect.poll(async () => (await frontItem())?.id).toBe(reading);
  await menuCommand(mozel, 'Next Tab');
  await expect.poll(async () => (await frontItem())?.id).toBe(made.tabId);
  await closeTab(made.tabId!);
  await expect.poll(async () => (await taskNamed('From the home')) === undefined, { timeout: 20_000 }).toBe(true);
  await expect(question(mozel)).toHaveCount(0);
});

test('a task without words starts its agent with nothing to do; the task and its tab have one name', async () => {
  test.skip(true, 'decision 0015 phase 1 (0015 F6): the card launches in T3, where a thread needs a first message; the terminal agent goes with phase 5 (G); the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  await folderHead('atlas').hover();
  await folderHead('atlas').locator('.new-task').click();
  // The card remembers how the last one was made; this one is to have a worktree again.
  await chrome.locator('.task-where .seg', { hasText: 'Own worktree' }).click();
  const task = await startTask('', FOURTH);
  expect(task.branch).toMatch(/^mozel\/new-task-[0-9a-f]{6}$/);
  expect(existsSync(path.join(mozel.userData, 'tasks', `${task.id}.txt`))).toBe(false);
  await expect(chrome.locator('.pane .xterm-rows')).toContainText('? for shortcuts');
  await expect(chrome.locator('.pane .xterm-rows')).not.toContainText('MOZEL_TASK_PROMPT');
  // Named in the review: the tab follows.
  await openReview();
  const title = chrome.locator('.task-title');
  await expect(title).toHaveValue(FOURTH);
  await title.fill('Hold the line');
  await title.press('Enter');
  await expect.poll(async () => (await state()).items[task.tabId!]?.title).toBe('Hold the line');
  await expect(sidebarRow(task.tabId!)).toContainText('Hold the line');
  // Named on the tab: the task follows.
  await bridge('item:rename', { itemId: task.tabId, title: 'Wait here' });
  await expect(title).toHaveValue('Wait here');
  expect((await tasks()).map((entry) => entry.title)).toEqual(['Wait here']);
  // From the tab's own menu to its review.
  await chrome.locator('.drawer .drawer-close').click();
  await expect(review()).toBeHidden();
  await bridge('item:context-menu', { itemId: task.tabId });
  await chooseFromMenu('Show Task');
  await expect(review()).toBeVisible();
  await expect(title).toHaveValue('Wait here');
});

test('an agent that ended is started again in its tab', async () => {
  test.skip(true, 'decision 0015 phase 5 (0015 A3, G): the terminal agent’s restart is the engine’s; a T3 thread’s run is T3’s server’s; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  const task = (await taskNamed('Wait here'))!;
  await expect.poll(async () => (await sessions()).find((s) => s.id === task.sessionId)?.ai, { timeout: 20_000 }).toBe('task-agent');
  await bridge('term:reply', { sessionId: task.sessionId, text: 'quit', ai: true });
  // The shell it left behind: nothing waits there, and the review offers a new start.
  const again = chrome.locator('.task-tab');
  await expect(again).toHaveText('Start again', { timeout: 30_000 });
  await expect(chrome.locator('.task-status')).toHaveText('agent ended');
  await again.click();
  await expect.poll(async () => (await taskNamed('Wait here'))?.sessionId !== task.sessionId).toBe(true);
  const now = (await taskNamed('Wait here'))!;
  expect(now.tabId).toBe(task.tabId);
  expect((await state()).items[task.tabId!]?.sessionId).toBe(now.sessionId);
  // The shell that was left is gone for good, not kept as an ended session.
  await expect.poll(async () => (await sessions()).some((s) => s.id === task.sessionId)).toBe(false);
  await expect.poll(async () => (await sessions()).find((s) => s.id === now.sessionId)?.ai, { timeout: 20_000 }).toBe('task-agent');
  // The tab shows the new session, and there is one terminal for it.
  await expect(chrome.locator('.pane .xterm-rows')).toContainText('Task agent in new-task-');
  await expect(chrome.locator('.pane .term')).toHaveCount(1);
  await expect(again).toBeHidden({ timeout: 20_000 });
});

test('a task on top of another: begun from its branch and proposed onto it; once that one has landed, restacked onto main', async () => {
  test.skip(true, 'decision 0015 phase 2 (d) (0015 B5): stacks are worktrees from the other thread’s branch (the launch is phase 1’s onTop) and T3’s pull requests; the engine’s task:create is refused since phase 1');
  const { chrome } = mozel;
  // The task below, with a commit of its own.
  const { taskId: lowerId } = (await bridge('task:create', { prompt: 'Lower layer', presetId: 'task-agent', cwd: repo, isolation: 'worktree' })) as { taskId: string };
  await expect.poll(async () => (await tasks()).find((one) => one.id === lowerId)?.phase, { timeout: 20_000 }).toBe('ready');
  const lower = (await tasks()).find((one) => one.id === lowerId)!;
  writeFileSync(path.join(lower.folder, 'lower.txt'), 'below\n');
  git(lower.folder, 'add', '-A');
  git(lower.folder, 'commit', '-q', '-m', 'Lower');
  // A task on top of it, from its tab's menu: the card says what it stands on.
  await bridge('item:context-menu', { itemId: lower.tabId });
  await chooseFromMenu('New Task on Top');
  await expect(card()).toBeVisible();
  await expect(chrome.locator('.task-hint')).toContainText('On top of “Lower layer”: its branch begins from that task’s as it stands');
  const upper = await startTask('Upper layer', 'Upper layer');
  expect([upper.base, upper.stackedOn]).toEqual([lower.branch, lower.id]);
  expect(readFileSync(path.join(upper.folder, 'lower.txt'), 'utf8')).toBe('below\n');
  writeFileSync(path.join(upper.folder, 'upper.txt'), 'on top\n');
  git(upper.folder, 'add', '-A');
  git(upper.folder, 'commit', '-q', '-m', 'Upper');
  // Before the one below has landed, restacking is refused, and it is said why.
  await openReview();
  await action(/^Restack$/).click();
  await expect(toast()).toHaveText('“Lower layer” has not landed yet: it stays on top of it');
  // The one below lands (merged into main); restacked, the one on top stands on main with its own commit only.
  expect(((await bridge('task:merge', { taskId: lower.id })) as { ok: boolean }).ok).toBe(true);
  await action(/^Restack$/).click();
  await expect(toast()).toHaveText('Moved onto main');
  await expect.poll(async () => (await taskNamed('Upper layer'))?.base).toBe('main');
  expect((await taskNamed('Upper layer'))?.stackedOn).toBeNull();
  expect(git(repo, 'log', '--format=%s', `main..${upper.branch}`)).toBe('Upper');
  await expect(action(/^Restack$/)).toHaveCount(0);
  // Both put away: the one below is in main; the one on top asks first, its work being nowhere else.
  await closeTab(upper.tabId!);
  await expect(question(mozel)).toContainText('Throw away “Upper layer”?');
  await answer(mozel, 'Throw Away');
  await expect.poll(async () => (await taskNamed('Upper layer')) === undefined, { timeout: 20_000 }).toBe(true);
  await closeTab(lower.tabId!);
  await expect.poll(async () => (await taskNamed('Lower layer')) === undefined, { timeout: 20_000 }).toBe(true);
});

test('a task, its tab and its project’s folder are still there after the app was closed', async () => {
  test.skip(true, 'decision 0015 phase 5 (0015 A3): T3’s server keeps the threads over Mozel’s quit (e2e/t3-main.spec.ts proves settled over a restart); the engine’s task:create is refused since phase 1');
  const task = (await taskNamed('Wait here'))!;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'], env: { ...GIT_ENV, ...hostEnv } });
  await prepare();
  const { chrome } = mozel;
  const kept = (await taskNamed('Wait here'))!;
  expect({ id: kept.id, branch: kept.branch, folder: kept.folder, tabId: kept.tabId }).toEqual({ id: task.id, branch: task.branch, folder: task.folder, tabId: task.tabId });
  // Its tab was given a shell in its worktree, and the task knows that session.
  const tab = (await state()).items[task.tabId!]!;
  expect(tab.sessionId).toBe(kept.sessionId);
  expect(kept.sessionId).not.toBe(task.sessionId);
  expect((await sessions()).find((s) => s.id === kept.sessionId)?.cwd).toBe(task.folder);
  const open = await space();
  expect(open.groups.map((group) => [group.name, group.root])).toEqual([['atlas', repo]]);
  expect(open.groupOf[tab.id]).toBe(open.groups[0]!.id);
  // The tab of a task's agent wears the agent's figure where its tile would be (lib/pixel-ball.ts): a lead, started by the user.
  await expect(chrome.locator(`.list .tab-group .item[data-id="${tab.id}"] .ico > .pball.pb-lead`)).toHaveCount(1);
  // No agent in it: its review offers a new start, in the same tab.
  await sidebarRow(tab.id).click();
  await openReview();
  await expect(chrome.locator('.task-tab')).toHaveText('Start again', { timeout: 30_000 });
  await expect(chrome.locator('.task-status')).toHaveText('agent ended');
  await chrome.locator('.task-tab').click();
  await expect.poll(async () => (await sessions()).find((s) => s.cwd === task.folder && s.ai === 'task-agent')?.id, { timeout: 20_000 }).toBeTruthy();
  expect((await taskNamed('Wait here'))!.tabId).toBe(task.tabId);
  // Nothing was changed in it and nothing committed: its tab closes without a question, and the task goes with it.
  await closeTab(tab.id);
  await expect.poll(async () => (await tasks()).length).toBe(0);
  await expect(question(mozel)).toHaveCount(0);
  await expect.poll(async () => (await state()).items[tab.id]).toBeUndefined();
  expect(existsSync(task.folder)).toBe(false);
});
