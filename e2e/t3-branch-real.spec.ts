// The branch panel of a T3 thread (docs/decisions/0015-engine-to-t3.md B2, B3) against a real T3 Code, never in a
// plain run. The thread is made beforehand with T3's command line in a worktree of a scratch project (a repository with
// a bare remote beside it, in a private folder; never a real host), its one agent run (Claude Haiku, counted into
// runs.log by whoever runs it) having changed the worktree. Beside Mozel runs T3's own web client, paired beforehand. A
// commit and a push made from Mozel's review are looked for in git and in T3's client; a commit made in T3's client
// (its git button, with a message typed, so that no model writes one) is looked for in Mozel's review without a press.
// No pull request: that needs a host, and is proven on the stand-in alone (e2e/t3-branch.spec.ts). What it needs
// (nothing of it is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` ({ pairUrl }) and `web-state.json` (a paired T3 web client)
//   MOZEL_T3_REAL_PROJECT  the scratch project's root, as T3 knows it
//   MOZEL_T3_REAL_THREAD   T3's id of the thread in that project (made with `t3 thread start --worktree main --branch …`)
//   MOZEL_T3_REAL_TITLE    that thread's title
//   MOZEL_T3_HOME          T3's home (default ~/.t3)
//   MOZEL_SHOTS            pictures of both sides at each point
// At the end the thread is archived from T3's client; the project and the sessions are tidied by whoever ran it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { Task } from '../src/shared/tasks.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const THREAD = process.env['MOZEL_T3_REAL_THREAD'] ?? '';
const TITLE = process.env['MOZEL_T3_REAL_TITLE'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.skip(!DIR || !ROOT || !THREAD || !TITLE, 'needs a real T3 Code: MOZEL_T3_REAL_DIR, MOZEL_T3_REAL_PROJECT, MOZEL_T3_REAL_THREAD and MOZEL_T3_REAL_TITLE');
test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let base = '';
let env = '';
/** Mozel's id of the thread, and its worktree as T3 named it. */
let a = '';
let worktree = '';
let branch = '';

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const taskOf = async (threadId: string): Promise<Task | undefined> => ((await bridge('task:list')) as Task[]).find((task) => task.id === threadId);
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const review = () => mozel.chrome.locator('.task-review');
const action = (name: RegExp) => review().locator('.task-actions .btn, .gp-sync-acts .btn', { hasText: name });

// ----- T3's own web client -----
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nav = () => web.getByRole('navigation', { name: 'Threads' });
const webRow = (title: string): Locator => nav().getByRole('button', { name: new RegExp(`^${escapeRe(title)},`) }).first();
const webOn = async (): Promise<void> => {
  await web.goto(`${base}/${env}/${encodeURIComponent(THREAD)}`);
  await web.locator('[data-testid="composer-editor"]').first().waitFor({ timeout: 30_000 });
};
/** T3's git control (its `GitActionsControl`): the group's first button is the quick action ("Commit, push & PR" while something is not committed, "Push & create PR" while something is not pushed, "Create PR" once pushed), the second opens its menu. */
const gitQuick = (): Locator => web.getByRole('group', { name: 'Git actions' }).getByRole('button').first();
const gitMenu = (): Locator => web.getByRole('button', { name: 'Git action options' });
const dumpWeb = async (name: string): Promise<void> => {
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}-t3.aria.txt`), await web.locator('body').ariaSnapshot().catch(() => ''));
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3.png`) });
  await dumpWeb(name);
};
const webMenu = async (title: string): Promise<Locator> => {
  await web.keyboard.press('Escape');
  const menu = web.getByRole('menu', { name: 'Context menu' });
  const target = webRow(title);
  await target.scrollIntoViewIfNeeded().catch(() => undefined);
  await target.click({ button: 'right', timeout: 5_000 });
  await expect(menu).toBeVisible();
  return menu;
};

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { host: string; port: number };
  base = `http://${runtime.host}:${runtime.port}`;
  env = ((await (await fetch(`${base}/.well-known/t3/environment`)).json()) as { environmentId: string }).environmentId;
  a = mozelThreadId(THREAD);
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME, ...GIT_ENV } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: path.join(DIR, 'web-state.json') });
  web = await context.newPage();
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
});

test('paired; the thread stands in its project; the review shows T3’s worktree and branch, the base T3 named, and the agent’s change not committed', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 20_000 });
  await expect(mozel.chrome.locator('.st-t3-scope[data-granted="true"]')).toHaveCount(4);
  await mozel.chrome.keyboard.press('Escape');
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  const task = (await taskOf(a))!;
  expect(task.isolation).toBe('worktree');
  worktree = task.folder;
  branch = task.branch ?? '';
  expect(branch).toMatch(/^mozel-git-/);
  console.log('T3 made the worktree at', worktree.replace(os.homedir(), '~'), 'on', branch);
  // The agent's run has ended, and its file is in the worktree, not committed.
  await expect.poll(() => git(worktree, 'status', '--porcelain'), { timeout: 60_000 }).toContain('hello.txt');
  await row((await itemOf(a))!).click();
  await mozel.chrome.locator('.stage-bar .task-chip-changes').click();
  await expect(review()).toBeVisible();
  await expect(review().locator('.task-meta')).toHaveText('T3 Code · proj', { timeout: 20_000 });
  await expect(review().locator('.gp-branch')).toHaveText(`${branch} from main`);
  await expect(review().locator('.task-remote')).toHaveText('not pushed yet');
  await expect(review().locator('.task-file .path').filter({ hasText: 'hello.txt' })).toHaveCount(1);
  await expect(review().locator('.task-count')).toContainText('not committed');
  await expect(action(/^Remove Worktree…$/)).toBeVisible();
  await webOn();
  await shoot('real-01-open');
});

test('Commit… from Mozel goes through T3’s git with the message typed: git has it, and T3’s client offers Push, not Commit', async () => {
  await action(/^Commit…$/).click();
  await review().locator('.task-message').fill('Add hello, from Mozel');
  await action(/^Commit$/).click();
  await expect.poll(() => git(worktree, 'log', '-1', '--format=%s'), { timeout: 60_000 }).toBe('Add hello, from Mozel');
  expect(git(worktree, 'status', '--porcelain')).toBe('');
  await expect(review().locator('.task-count')).toContainText('1 commit');
  await expect(action(/^Push$/)).toBeEnabled();
  // T3's own client, on the thread: its git control's quick action is Push & create PR now (nothing to commit, something to push).
  await webOn();
  await expect(gitQuick()).toHaveAccessibleName(/^Push & create PR$/, { timeout: 30_000 });
  await shoot('real-02-committed-from-mozel');
});

test('Push from Mozel goes through T3: the bare remote has the branch, and the review’s remote line says so', async () => {
  await action(/^Push$/).click();
  await expect(review().locator('.task-remote')).toHaveText(`origin/${branch}: ahead 0, behind 0`, { timeout: 60_000 });
  const origin = git(ROOT, 'remote', 'get-url', 'origin');
  expect(git(origin, 'rev-parse', `refs/heads/${branch}`)).toBe(git(worktree, 'rev-parse', 'HEAD'));
  // T3's client: nothing to push any more (its quick action no longer names a push).
  await webOn();
  await expect(gitQuick()).not.toHaveAccessibleName(/Push/, { timeout: 30_000 });
  await shoot('real-03-pushed-from-mozel');
});

test('a commit made in T3’s own client (a message typed in its dialog) reaches Mozel’s review without a press', async () => {
  writeFileSync(path.join(worktree, 'from-t3.txt'), 'written beside the agent, committed in T3 Code\n');
  await webOn();
  await expect(gitQuick()).toHaveAccessibleName(/^Commit/, { timeout: 60_000 });
  await dumpWeb('real-04a-before-commit');
  // Its menu's Commit (the quick action would push and open a pull request too): the dialog, a message typed, Commit.
  await gitMenu().click();
  await web.getByRole('menuitem', { name: /^Commit$/ }).click();
  const dialog = web.getByRole('dialog', { name: /Commit changes/ });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole('textbox').last().fill('From T3 Code');
  await dumpWeb('real-04b-dialog');
  await dialog.getByRole('button', { name: /^Commit$/ }).click();
  await expect.poll(() => git(worktree, 'log', '-1', '--format=%s'), { timeout: 60_000 }).toBe('From T3 Code');
  // Nothing pressed in Mozel: T3's status stream told the review.
  await expect(review().locator('.task-count')).toContainText('2 commits', { timeout: 30_000 });
  await expect(review().locator('.task-remote')).toHaveText(`origin/${branch}: ahead 1, behind 0`);
  await shoot('real-04-committed-in-t3');
});

test('at the end: the thread is archived from T3’s client, and Mozel’s row goes', async () => {
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  const menu = await webMenu(TITLE);
  await menu.getByRole('menuitem', { name: /^Archive thread$/ }).first().click();
  const confirm = web.getByRole('button', { name: /^Archive$/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect.poll(() => itemOf(a), { timeout: 30_000 }).toBe(null);
  await shoot('real-05-end');
  expect(mozel.errors()).toEqual([]);
});
