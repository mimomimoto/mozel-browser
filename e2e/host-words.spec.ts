// What a person reads on Orca's surfaces names Orca, in Orca's words, never T3 Code; and the mirror for T3 Code.
// A review of the code alone had called the project's ⚙ page fine; this suite reads the screen. Against the
// stand-ins (e2e/fixtures/t3-fake.mjs,
// e2e/fixtures/orca-fake.mjs), with Orca paired: a project only Orca's, one only T3 Code's, one folder of both, a bot and a
// bot team of Orca's, an Orca chat and a T3 thread. Each surface is opened as a person opens it, and every word on it is
// read: its text, each element's title, aria-label and placeholder, the options of its selects, and the labels of the
// native menus main builds for it (kept instead of shown). An Orca surface names no T3 and says no "thread" (Orca's word
// is "chat"); a T3 surface names no Orca. A project's Agent setup and Evals pages are its own host's too. Pictures
// (light and dark) go into MOZEL_SHOTS when it is set.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { launchMozel, menuCommand, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let orcaOnly = '';
let t3Only = '';
let shared = '';
let t3Thread = '';
let botId = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

/** What may not stand on an Orca surface: T3 Code's name, and its word for a conversation. */
const NOT_ORCA = /\bT3\b|\bthreads?\b/i;
/** What may not stand on a T3 Code surface. */
const NOT_T3 = /\bOrca\b/i;
/** Another app's own word, said of that app (a bot's chats may come from a thread of Slack's). */
const ALLOWED = [/a thread of Slack, Linear or GitHub/];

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
const groupOf = async (root: string): Promise<string> => ((await bridge('state:get')) as { spaces: Array<{ groups: Array<{ id: string; root: string | null }> }> }).spaces.flatMap((space) => space.groups).find((group) => group.root === root)!.id;
const right = () => mozel.chrome.locator('.sidebar-right .list');
const conv = () => mozel.chrome.locator('.pane.active .cv');
const botRow = () => right().locator(`.item.obt-bot[data-bot="${botId}"]`);
const sheet = () => mozel.chrome.locator('.obt');

/** Every word of a part a person can read or hear: its text, and each laid-out element's title, label, placeholder; options. */
const wordsOf = (part: Locator): Promise<string[]> =>
  part.evaluateAll((roots) => {
    const out: string[] = [];
    for (const root of roots as HTMLElement[]) {
      if (root.getClientRects().length === 0) continue;
      out.push(...root.innerText.split('\n'));
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const option = el.tagName === 'OPTION';
        if (!option && el.getClientRects().length === 0) continue;
        for (const name of ['title', 'aria-label', 'placeholder', 'aria-description', 'alt']) out.push(el.getAttribute(name) ?? '');
        if (option) out.push(el.textContent ?? '');
      }
    }
    return out.map((line) => line.trim()).filter((line) => line !== '');
  });
/** The words that break the rule, each once. */
const breaking = (words: readonly string[], rule: RegExp): string[] => [...new Set(words.filter((line) => rule.test(line) && !ALLOWED.some((ok) => ok.test(line))))];

/** Native menus are kept instead of shown: every item's label, sublabel and tooltip, submenus too. */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menus: string[][]; __kept?: boolean };
    g.__menus = [];
    if (g.__kept) return;
    g.__kept = true;
    const flat = (menu: Electron.Menu): string[] => menu.items.flatMap((item) => [item.label, item.sublabel, item.toolTip, ...(item.submenu ? flat(item.submenu) : [])].filter((one): one is string => typeof one === 'string' && one !== ''));
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menus.push(flat(this));
    };
  });
/** The words of the native menu `open` makes come. */
const menuWords = async (open: () => Promise<unknown>): Promise<string[]> => {
  await mozel.app.evaluate(() => void ((globalThis as unknown as { __menus: string[][] }).__menus = []));
  await open();
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __menus: string[][] }).__menus.length)).toBeGreaterThan(0);
  return mozel.app.evaluate(() => (globalThis as unknown as { __menus: string[][] }).__menus.flat());
};

const shoot = async (name: string, part?: Locator): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(400);
    await (part ?? mozel.chrome).screenshot({ path: path.join(SHOTS, `host-words-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

/** Settings › Agents, and the rows of one host's block: from its head up to the next section's head. */
const hostBlock = async (hostId: string): Promise<string[]> => {
  // (Settings… again while Settings is open closes it.)
  if (!(await mozel.chrome.locator('.settings-nav').isVisible())) await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await expect(mozel.chrome.locator(`.st-${hostId}-state`)).toHaveAttribute('data-state', 'connected', { timeout: 15_000 });
  return mozel.chrome.evaluate((id) => {
    const head = document.querySelector(`.settings-body .st-${id}-head`)!;
    const marked: Element[] = [];
    for (let el: Element | null = head; el && (el === head || !el.classList.contains('section-head')); el = el.nextElementSibling) {
      el.setAttribute('data-host-block', id);
      marked.push(el);
    }
    return marked.length;
  }, hostId).then(() => wordsOf(mozel.chrome.locator(`[data-host-block="${hostId}"]`)));
};

/** A conversation in front, by its row. */
const open = async (threadId: string): Promise<void> => {
  await expect.poll(() => itemOf(threadId), { timeout: 15_000 }).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(threadId)}"]`).click();
  await expect(conv().locator('.cv-input')).toBeEditable();
};
/** Every popup of the conversation's bar (More, the model, the permissions…), opened one by one, and its slash list. */
const conversationWords = async (threadId: string): Promise<Record<string, string[]>> => {
  await open(threadId);
  const seen: Record<string, string[]> = { conversation: await wordsOf(mozel.chrome.locator('.pane.active')) };
  const buttons = conv().locator('[aria-haspopup="menu"]');
  const count = await buttons.count();
  for (let i = 0; i < count; i += 1) {
    const button = buttons.nth(i);
    if (!(await button.isVisible())) continue;
    const name = (await button.getAttribute('title')) ?? `popup ${i}`;
    await button.click();
    const menu = mozel.chrome.locator('.cv-menu');
    if (await menu.first().isVisible().catch(() => false)) seen[name] = await wordsOf(menu);
    await mozel.chrome.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  await conv().locator('.cv-input').fill('/');
  await expect(conv().locator('.cv-complete-label').first()).toBeVisible();
  seen['after /'] = await wordsOf(conv().locator('.cv-complete'));
  await conv().locator('.cv-input').fill('');
  seen['its tab’s menu'] = await menuWords(async () => bridge('item:context-menu', { itemId: (await itemOf(threadId))! }));
  // Its git mark: the branch in the drawer.
  await mozel.chrome.locator('.task-chip-history').click();
  await expect(mozel.chrome.locator('.drawer')).toBeVisible();
  seen['its branch'] = await wordsOf(mozel.chrome.locator('.drawer'));
  await mozel.chrome.locator('.drawer-close').click();
  return seen;
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-words-')));
  orcaOnly = path.join(base, 'orca-only');
  t3Only = path.join(base, 't3-only');
  shared = path.join(base, 'shared');
  for (const dir of [orcaOnly, t3Only, shared]) repo(dir);
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), projectRoot: orcaOnly, delayMs: 10 });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  const t3Project = t3.addProjectElsewhere({ title: 't3-only', root: t3Only });
  t3Thread = `t3-${t3.threadElsewhere({ title: 'At work', from: t3.threadIds.a, projectId: t3Project })}`;
  t3.addProjectElsewhere({ title: 'shared', root: shared });
  // (A home of its own: Agent setup reads what the agents read from home, never the user's own ~/.claude.)
  const home = path.join(base, 'home');
  mkdirSync(home, { recursive: true });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), HOME: home, MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200', MOZEL_GH: 'none' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await pairT3(mozel, t3, [t3Only, shared]);
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((card) => card.kind === 'connected').map((card) => card.hostId).sort(), { timeout: 15_000 }).toEqual(['orca', 't3']);
  // The shared folder becomes a project of Orca's too, as New Project does it.
  await bridge('project:new', { folder: shared, git: false, hostIds: ['orca'] });
  await expect.poll(() => orca.repos().map((one: { path: string }) => one.path)).toContain(shared);
  botId = orca.bots.make('Scout', { model: 'claude-haiku-5-5' });
  await expect(botRow()).toBeVisible({ timeout: 15_000 });
  await keepMenus();
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('Settings › Agents: Orca’s block counts its chats and names no T3; T3 Code’s block names no Orca', async () => {
  const orcaWords = await hostBlock('orca');
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/ · 2 projects, \d+ chats$/);
  // (What was read is the block: its switch, its scopes, its door to Orca.)
  expect(orcaWords).toEqual(expect.arrayContaining(['Through Orca', 'What Mozel may do', 'Open Orca']));
  expect(breaking(orcaWords, NOT_ORCA)).toEqual([]);
  await mozel.chrome.locator('.st-orca-head').scrollIntoViewIfNeeded();
  await shoot('settings-orca');
  const t3Words = await hostBlock('t3');
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/ · \d+ projects?, \d+ threads?$/);
  expect(t3Words).toEqual(expect.arrayContaining(['Through T3 Code', 'Open T3 Code']));
  expect(breaking(t3Words, NOT_T3)).toEqual([]);
  await mozel.chrome.keyboard.press('Escape');
});

test('a project’s ⚙ names only the hosts whose project it is: Orca’s alone on Orca’s, T3 Code’s alone on T3’s, both on the shared folder', async () => {
  const page = () => mozel.chrome.locator('.pane.active .pjs');
  for (const [root, host, rule] of [[orcaOnly, 'orca', NOT_ORCA], [t3Only, 't3', NOT_T3]] as const) {
    // As its row's ⚙ opens it, under its host.
    const groupId = await groupOf(root);
    const head = right().locator(`.tab-group[data-group="${groupId}"][data-host="${host}"] > .tab-group-head`);
    await expect(async () => {
      await head.hover();
      await head.locator('[title^="Settings of"]').click({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page()).toBeVisible();
    await expect(page().locator('.pjs-state')).toHaveText(['A project here']);
    await expect(page().locator(`.pjs-state[data-host="${host}"]`)).toHaveCount(1);
    const words = await wordsOf(mozel.chrome.locator('.pane.active'));
    expect(words).toEqual(expect.arrayContaining(['Agents here', 'What its agents are given', 'Scripts and variables']));
    expect(breaking(words, rule)).toEqual([]);
    if (host === 'orca') await shoot('project-settings-orca', mozel.chrome.locator('.pane.active'));
    // Its row's menu.
    const menu = await menuWords(() => bridge('group:context-menu', { groupId, hostId: host, x: 1300, y: 300 }));
    expect(menu).toContain('Archive Project');
    expect(breaking(menu, rule)).toEqual([]);
  }
  // The folder both hosts hold names both, and Orca's bots where Orca is one of them.
  await bridge('project:page', { groupId: await groupOf(shared), page: 'settings' });
  await expect(page().locator('.pjs-state')).toHaveText(['A project here', 'A project here']);
  await expect(page().locator('.pjs-label', { hasText: /^Bots and bot teams$/ })).toHaveCount(1);
});

test('an Orca chat: More, the model, the permissions, the slash list, its tab’s menu and its branch say chat and Orca, never thread or T3', async () => {
  const seen = await conversationWords(`orca-${orca.sessionIds.b}`);
  expect(Object.keys(seen)).toEqual(expect.arrayContaining(['More for this conversation', 'after /', 'its tab’s menu', 'its branch']));
  expect(seen['More for this conversation']).toContain('Find in chat');
  expect(Object.fromEntries(Object.entries(seen).map(([where, words]) => [where, breaking(words, NOT_ORCA)]).filter(([, bad]) => bad!.length > 0))).toEqual({});
  await conv().locator('.cv-more-menu').click();
  await shoot('orca-more', conv());
  await mozel.chrome.keyboard.press('Escape');
});

test('a T3 thread: the same surfaces name no Orca', async () => {
  const seen = await conversationWords(t3Thread);
  expect(seen['More for this conversation']).toContain('Find in thread');
  expect(Object.fromEntries(Object.entries(seen).map(([where, words]) => [where, breaking(words, NOT_T3)]).filter(([, bad]) => bad!.length > 0))).toEqual({});
});

test('a bot’s Settings, a new bot, a new bot team and the team’s room name no T3 and no thread of Orca’s', async () => {
  await botRow().hover();
  await botRow().locator('.obt-gear').click();
  await expect(sheet()).toHaveAttribute('data-view', 'bot');
  await expect(sheet().locator('.obt-shelf[data-shelf="This bot"]')).toBeVisible({ timeout: 15_000 });
  const settings = await wordsOf(sheet());
  expect(settings).toEqual(expect.arrayContaining(['This bot']));
  expect(breaking(settings, NOT_ORCA)).toEqual([]);
  await shoot('bot-settings', sheet());
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  await expect(sheet().locator('.obt-new-bot')).toBeVisible();
  expect(breaking(await wordsOf(sheet()), NOT_ORCA)).toEqual([]);
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await expect(sheet().locator('.obt-new-group .obt-where')).toHaveText(/^New Bot Team/);
  expect(breaking(await wordsOf(sheet()), NOT_ORCA)).toEqual([]);
  await sheet().locator('.obt-new-name').fill('Crew');
  await sheet().locator(`.obt-pick-face[data-bot="${botId}"]`).click();
  await sheet().locator('.obt-create-group').click();
  await expect(sheet().locator('.obt-title')).toHaveText('Crew', { timeout: 15_000 });
  expect(breaking(await wordsOf(sheet()), NOT_ORCA)).toEqual([]);
  // The sidebar's rows of Orca's: the bots, the team, the kinds' rules.
  const orcaRows = right().locator('.side-rule[data-host="orca"], .obt-shelf-side[data-host="orca"]');
  expect(breaking(await wordsOf(orcaRows), NOT_ORCA)).toEqual([]);
  await mozel.chrome.keyboard.press('Escape');
});

test('the desk on Orca’s project: where it works and how names Orca’s way, and a start at a time is refused in Orca’s name', async () => {
  const groupId = await groupOf(orcaOnly);
  const head = right().locator(`.tab-group[data-group="${groupId}"][data-host="orca"] > .tab-group-head`);
  await expect(async () => {
    await head.hover();
    await head.locator('.new-task').click({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  const desk = mozel.chrome.locator('.task-new');
  await expect(desk.locator('.dshelf-card.on')).toHaveAttribute('data-host', 'orca');
  await desk.locator('.desk-how').click();
  const how = desk.locator('.desk-how-pop');
  await expect(how).toBeVisible();
  // Orca makes no worktree for a chat: the choice it refuses says so in Orca's words.
  await expect(how.getByRole('radio', { name: 'Own worktree' })).toBeDisabled();
  await expect(how.getByRole('radio', { name: 'Own worktree' })).toHaveAttribute('title', 'Orca begins its chats in the project’s own folder, on the branch it is on');
  expect(breaking(await wordsOf(how), NOT_ORCA)).toEqual([]);
  await mozel.chrome.keyboard.press('Escape');
  await mozel.chrome.keyboard.press('Escape');
  // Orca keeps no task that begins at a time: refused in Orca's name, not as "a scheduled task of T3 Code's".
  const refused = await bridge('task:create', { prompt: 'Later', presetId: 'shell', cwd: orcaOnly, isolation: 'local', host: 'orca', start: { after: Date.now() + 3_600_000 } }).then(
    () => '',
    (error: unknown) => String(error),
  );
  expect(refused).toContain('Orca keeps no task that begins at a time');
  expect(refused).not.toMatch(/T3/);
});

test('Agent setup reads a host’s conversation as its agent reads it, with the way to its host, never the bridge’s error: Orca’s chat, T3’s thread; the shared folder with none yet asks to start one', async () => {
  const page = () => mozel.chrome.locator('.pane.active');
  const doors = () => page().locator('.pj-door .pj-door-says');
  for (const [root, host, name, rule] of [[orcaOnly, 'orca', 'Orca', NOT_ORCA], [t3Only, 't3', 'T3 Code', NOT_T3]] as const) {
    await bridge('project:page', { groupId: await groupOf(root), page: 'setup' });
    // Its agent's layers, its leave said as its host's, and the host a press away.
    await expect(page()).toContainText(`as set in ${name}`, { timeout: 15_000 });
    await expect(page().locator('[aria-label="What Claude Code is given"]')).toBeVisible();
    await expect(doors()).toContainText([`Open ${name}`]);
    await expect(page()).not.toContainText('Error invoking remote method');
    await expect(page()).not.toContainText('That conversation is gone');
    expect(breaking(await wordsOf(page()), rule), host).toEqual([]);
    if (host === 'orca') await shoot('agent-setup-orca', page());
  }
  await bridge('project:page', { groupId: await groupOf(shared), page: 'setup' });
  await expect(page().locator('.pj-setup-empty')).toContainText('start one here first');
  await expect(page()).not.toContainText('Error invoking remote method');
});

test('Evals of an Orca project are not run through T3 Code: the page says why in Orca’s name, offers Open Orca and no run, and a run asked for is refused; a T3 project’s evals stay T3’s', async () => {
  const page = () => mozel.chrome.locator('.pane.active');
  await bridge('project:page', { groupId: await groupOf(orcaOnly), page: 'evals' });
  await expect(page().locator('.pjev-not-here')).toHaveText('Orca begins its chats in the project’s own folder and makes no worktree for one through Mozel, and each case needs a worktree of its own: evals are not run for this project.');
  await expect(page().locator('.pjev-open-host')).toHaveText('Open Orca');
  await expect(page().locator('.pjev-run')).toHaveCount(0);
  await expect(page()).not.toContainText('in a worktree of its own, and its check runs');
  expect(breaking(await wordsOf(page()), NOT_ORCA)).toEqual([]);
  await shoot('evals-orca', page());
  const launched = t3.commands.length;
  const refused = await bridge('evals:run', { folder: orcaOnly, presetIds: [], access: 'auto' }).then(
    () => '',
    (error: unknown) => String(error),
  );
  expect(refused).toContain('evals are not run for this project');
  expect(t3.commands.slice(launched).filter((one) => JSON.stringify(one).includes(orcaOnly))).toEqual([]);
  // T3 Code's project: its evals as before, nothing of Orca's.
  await bridge('project:page', { groupId: await groupOf(t3Only), page: 'evals' });
  await expect(page().locator('.pjev-note').first()).toContainText('in a worktree of its own');
  await expect(page().locator('.pjev-not-here')).toHaveCount(0);
  expect(breaking(await wordsOf(page()), NOT_T3)).toEqual([]);
});
