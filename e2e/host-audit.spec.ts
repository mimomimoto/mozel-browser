// What belongs to an Orca project names and asks Orca, never T3 Code. Three projects against the stand-ins
// (e2e/fixtures/t3-fake.mjs, e2e/fixtures/orca-fake.mjs): one only Orca's (its two recorded chats, a repository with
// a remote that has nothing yet), one only T3 Code's, and one folder of both. The git mark of an Orca chat opens
// Orca's branch: read with Mozel's git, committed and pushed through Orca's own commands, its pull requests said to be
// Orca's; the chat's tab menu offers what Orca has; the chat says where it works. A T3 thread's mark stays T3's.
// Each test stands on what `beforeAll` makes, so that each can be run alone (`-g`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let orcaOnly = '';
let remote = '';
let t3Thread = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
const repo = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--quiet', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), `${path.basename(dir)}\n`);
  git(dir, 'add', 'README.md');
  git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const orcaChat = () => `orca-${orca.sessionIds.b}`;
const drawer = () => mozel.chrome.locator('.drawer');
const chip = () => mozel.chrome.locator('.task-chip-history');
/** Every word of the drawer a person can read or hear: its text, and each button's title and label. */
const drawerWords = () =>
  drawer().evaluate((el) => [(el as HTMLElement).innerText, ...[...el.querySelectorAll('[title],[aria-label]')].filter((one) => (one as HTMLElement).getBoundingClientRect().width > 0).flatMap((one) => [one.getAttribute('title') ?? '', one.getAttribute('aria-label') ?? ''])].join('\n'));
const open = async (threadId: string): Promise<void> => {
  await expect.poll(() => itemOf(threadId), { timeout: 15_000 }).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(threadId)}"]`).click();
  await expect(mozel.chrome.locator('.pane.active .cv .cv-input')).toBeEditable();
};
/** The git mark of the conversation in front, pressed: its branch in the drawer. */
const openBranch = async (): Promise<void> => {
  if (await drawer().isVisible()) await mozel.chrome.locator('.drawer-close').click();
  await chip().click();
  await expect(drawer()).toBeVisible();
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(400);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `host-audit-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-audit-')));
  orcaOnly = path.join(base, 'orca-only');
  const t3Only = path.join(base, 't3-only');
  const shared = path.join(base, 'shared');
  remote = path.join(base, 'remote.git');
  for (const dir of [orcaOnly, t3Only, shared]) repo(dir);
  // Orca's project has a remote with nothing on it yet: a push sets its upstream.
  git(base, 'init', '--quiet', '--bare', '-b', 'main', remote);
  git(orcaOnly, 'remote', 'add', 'origin', remote);
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), projectRoot: orcaOnly, delayMs: 10 });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  const t3Project = t3.addProjectElsewhere({ title: 't3-only', root: t3Only });
  t3Thread = `t3-${t3.threadElsewhere({ title: 'T3 at work', from: t3.threadIds.a, projectId: t3Project })}`;
  t3.addProjectElsewhere({ title: 'shared', root: shared });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200', MOZEL_GH: 'none' } });
  await pairT3(mozel, t3, [t3Only, shared]);
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((card) => card.kind === 'connected').map((card) => card.hostId).sort(), { timeout: 15_000 }).toEqual(['orca', 't3']);
  // The shared folder becomes a project of Orca's too, as New Project does it.
  await bridge('project:new', { folder: shared, git: false, hostIds: ['orca'] });
  await expect.poll(() => orca.repos().map((one: { path: string }) => one.path)).toContain(shared);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('the git mark of an Orca chat opens Orca’s branch: Orca named, the repository read, no word of T3 Code', async () => {
  await open(orcaChat());
  await expect(chip()).toContainText('main');
  await openBranch();
  // The head names the chat's host and project; the branch is read from the repository (it is one).
  await expect(drawer().locator('.task-meta')).toHaveText('Orca · orca-only');
  await expect(drawer().locator('.gp-branch-name')).toHaveText('main');
  await expect(drawer()).not.toContainText('Not a Git repository');
  // Its pull requests are Orca's, said with the way there; nothing of Mozel's own tasks (Put away) is offered.
  await expect(drawer().locator('.task-pr-orca')).toContainText('opened and merged in Orca');
  await expect(drawer().locator('.task-open-orca')).toBeVisible();
  await expect(drawer().locator('.put-away')).toHaveCount(0);
  // It works in the project's own folder: no worktree's work to try there, nothing to merge into itself.
  await expect(drawer().getByRole('button', { name: /Try in My Folder|Bring My Folder/ })).toHaveCount(0);
  await expect(drawer().getByRole('button', { name: /^Merge into/ })).toHaveCount(0);
  expect(await drawerWords()).not.toMatch(/T3/);
  // Nothing was asked of T3 Code for it.
  expect(t3.commands.filter((one) => one['type'] === 'git.runStackedAction')).toEqual([]);
  await shoot('orca-branch');
});

test('a commit and a push of an Orca chat go through Orca’s own git, never T3 Code’s', async () => {
  await open(orcaChat());
  await openBranch();
  writeFileSync(path.join(orcaOnly, 'notes.md'), 'from the test\n');
  const commitBtn = drawer().getByRole('button', { name: 'Commit…' });
  await expect(commitBtn).toBeEnabled({ timeout: 15_000 });
  await commitBtn.click();
  await drawer().locator('.task-message, textarea').first().fill('Add notes');
  const go = drawer().getByRole('button', { name: 'Commit', exact: true });
  await expect(go).toHaveAttribute('title', /through Orca/);
  await go.click();
  await expect.poll(() => git(orcaOnly, 'log', '-1', '--format=%s')).toBe('Add notes');
  const staged = orca.commands.filter((one: { method: string }) => one.method === 'git.bulkStage');
  expect(staged.at(-1)?.params).toEqual({ worktree: `path:${orcaOnly}`, filePaths: ['notes.md'] });
  expect(orca.commands.filter((one: { method: string }) => one.method === 'git.commit').at(-1)?.params).toEqual({ worktree: `path:${orcaOnly}`, message: 'Add notes' });
  // Push: Orca pushes and sets the upstream; the remote has the commit.
  const push = drawer().locator('.gp-sync').getByRole('button', { name: 'Push' });
  await expect(push).toBeEnabled({ timeout: 15_000 });
  await expect(push).toHaveAttribute('title', /through Orca/);
  await push.click();
  await expect.poll(() => orca.commands.filter((one: { method: string }) => one.method === 'git.push').map((one: { params: unknown }) => one.params)).toEqual([{ worktree: `path:${orcaOnly}` }]);
  await expect
    .poll(() => {
      try {
        return git(remote, 'log', '-1', '--format=%s', 'main');
      } catch {
        return '(nothing on the remote yet)';
      }
    })
    .toBe('Add notes');
  expect(t3.commands.filter((one) => one['type'] === 'git.runStackedAction')).toEqual([]);
});

test('a T3 thread’s git mark stays T3 Code’s and never names Orca', async () => {
  await open(t3Thread);
  await openBranch();
  await expect(drawer().locator('.task-meta')).toHaveText(/^T3 Code · t3-only/);
  await expect(drawer().locator('.task-pr-orca')).toHaveCount(0);
  expect(await drawerWords()).not.toMatch(/Orca/);
});

test('an Orca chat’s tab menu offers what Orca has: no snooze, no auto-settle, Close in Orca', async () => {
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menus?: unknown[]; __menuWrapped?: boolean };
    g.__menus = [];
    if (g.__menuWrapped) return;
    g.__menuWrapped = true;
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template: Electron.MenuItemConstructorOptions[]) => {
      g.__menus!.push(template);
      const menu = build(template);
      menu.popup = () => undefined;
      return menu;
    };
  });
  await bridge('item:context-menu', { itemId: await itemOf(orcaChat()) });
  const labels = await mozel.app.evaluate(() => {
    const menus = (globalThis as unknown as { __menus: Array<Array<{ label?: string; submenu?: Array<{ label?: string }> }>> }).__menus;
    return (menus.at(-1) ?? []).flatMap((one) => [one.label ?? '', ...(Array.isArray(one.submenu) ? one.submenu.map((sub) => `${one.label} › ${sub.label ?? ''}`) : [])]);
  });
  expect(labels).toContain('Close in Orca');
  expect(labels).toContain('Copy › Chat ID');
  expect(labels.filter((one) => /^(Snooze|Wake|Auto-settle|Archive|Mark as Unread)$/.test(one))).toEqual([]);
});

test('an Orca chat in the project’s own folder says so, not “a worktree of its own”', async () => {
  // A chat begun with no words yet (Orca begins it, nothing is sent) shows where it works.
  const made = (await bridge('task:create', { prompt: '', presetId: 'shell', cwd: orcaOnly, isolation: 'local', host: 'orca', title: 'Nothing said yet', start: { behind: false } })) as { taskId: string };
  expect(made.taskId).toMatch(/^orca-/);
  await open(made.taskId);
  const where = mozel.chrome.locator('.pane.active .cv .cv-empty-where');
  await expect(where).toHaveText('on main, in the project’s own folder');
});

test('the desk on an Orca project offers no branch to begin from: Orca’s chat begins on the branch the project is on', async () => {
  const right = mozel.chrome.locator('.sidebar-right');
  const groupId = ((await bridge('state:get')) as { spaces: Array<{ groups: Array<{ id: string; root: string | null }> }> }).spaces.flatMap((space) => space.groups).find((group) => group.root === orcaOnly)!.id;
  const head = right.locator(`.list .tab-group[data-group="${groupId}"][data-host="orca"] > .tab-group-head`);
  await expect(async () => {
    await head.hover();
    await head.locator('.new-task').click({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  const desk = mozel.chrome.locator('.task-new');
  await expect(desk).toBeVisible();
  await expect(desk.locator('.dshelf-card.on')).toHaveAttribute('data-host', 'orca');
  await expect(desk.locator('.desk-how')).toHaveText(/^In the project · /);
  // Where it works and how, opened: a branch chosen there went nowhere (Orca begins its chat in the project's own
  // checkout), so none is offered.
  await desk.locator('.desk-how').click();
  await expect(desk.locator('.desk-how-pop')).toBeVisible();
  await expect(desk.locator('.desk-from-branch')).toBeHidden();
  await shoot('orca-desk');
  await mozel.chrome.keyboard.press('Escape');
});

test('a task kept for later in an Orca project starts in Orca, in the project', async () => {
  const launched = orca.commands.filter((one: { method: string }) => one.method === 'agent.launch').length;
  const { id } = (await bridge('draft:add', { prompt: 'Kept for later here', presetId: 'shell', folder: orcaOnly })) as { id: string };
  // Its row says where it will begin: in the project, in Orca (not "a worktree of its own").
  await expect(mozel.chrome.locator(`.item.draft[data-draft="${id}"] .draft-start`).first()).toHaveAttribute('title', /begins in the project, in Orca$/);
  await bridge('quick:start', { id });
  await expect.poll(() => orca.commands.filter((one: { method: string }) => one.method === 'agent.launch').length, { timeout: 20_000 }).toBe(launched + 1);
  expect((orca.commands.filter((one: { method: string }) => one.method === 'agent.launch').at(-1)!.params as { target: { worktree: string } }).target.worktree).toBe(`path:${orcaOnly}`);
  expect(t3.commands.filter((one) => one['type'] === 'launchThread' && JSON.stringify(one).includes('Kept for later'))).toEqual([]);
});
