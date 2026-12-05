// The Settings page: ten sections in their order, each of which opens; the door, the browser tools and the hosts' keys
// stand at the end of Agents, a project's scripts and variables on its own ⚙; nothing that served only Mozel's own
// engine stands on any page, and an old settings file that still holds it loads; the menu bar's ways into Settings land
// on sections that exist, and a project's doors land on its overview and on Agents; and the one switch of the light
// model's helpers turns all three of them off and on: a task's name, the score's summaries, the guess at the next
// message. The project is one of T3 Code's (docs/decisions/0015-engine-to-t3.md, phase 1) on the stand-in for its
// server; the light model's test is skipped until its helpers move onto T3.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let repo = '';
let store = '';
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

/** The sections, in the order of the nav, and a heading each one shows first. */
const SECTIONS: Array<[string, string]> = [
  ['General', 'Default browser'],
  ['Appearance', 'Theme'],
  ['Agents', 'T3 Code'],
  ['Notifications', 'When Mozel tells you'],
  ['Terminal', 'Font and colours'],
  ['Privacy', 'Trackers and ads'],
  ['Passwords', 'Saved passwords'],
  ['Extensions', 'Installed extensions'],
  ['Shortcuts', 'Commands'],
  ['About', 'Updates'],
];

/**
 * The headings of Agents, in their order: nothing that served only Mozel's own engine (the agents' cards, their MCP
 * servers, their plugins and skills, the worktrees of Mozel's own tasks); at its end Mozel's tools for agents with
 * the door they come through, and the hosts' keys.
 */
const AGENTS_HEADINGS = ['T3 Code', 'Orca', 'Mozel’s own AI', 'Conversations', 'Mozel’s tools for agents', 'Keys for other services'];
/** Automation's old rows, gone or moved to a project's ⚙: none of it stands on any page of Settings. */
const AUTOMATION_GONE = [/^Tasks that start by themselves$/, /^Tasks that come again$/, /^Issues and pull requests that start tasks$/, /^Scripts of a project$/, /^Variables of a project$/, /^Orca’s bots$/, /^Mozel’s own$/];
/** Headings and row labels that served only Mozel's own engine: none of it stands on any page of Settings. */
const ENGINE_GONE = [/^Agents$/, /^Their MCP servers$/, /^Plugins and skills$/, /^Worktrees$/, /^After a quit$/, /^If Mozel closes$/, /^Worktrees go in$/, /^Clear worktrees after$/];

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-settings-page-')));
  repo = path.join(base, 'atlas');
  store = path.join(base, 'store');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  // T3's server, with no threads and one project: atlas (paired in the test that needs its folder).
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'atlas', root: repo });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...GIT_ENV, MOZEL_AGENT_ENV: 'inherit', FAKE_CLAUDE_STORE: store, FAKE_CLAUDE_STEP_MS: '2', FAKE_CLAUDE_NAMES: '1', ...t3Env(path.join(base, 't3home')) } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
  await bridge('settings:set', {
    notifications: { agentDone: false, replyBar: false, agentAsks: false, agentFailed: false, sound: 'none' },
  });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the nav lists the ten sections in their order, and each one opens with its first heading', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Settings…');
  const nav = chrome.locator('.settings-nav .nav-item');
  await expect(nav).toHaveText(SECTIONS.map(([name]) => name));
  for (const [name, heading] of SECTIONS) {
    await nav.filter({ hasText: new RegExp(`^${name}$`) }).click();
    await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText(name);
    await expect(chrome.locator('.settings-body .section-head h3').filter({ hasText: new RegExp(`^${heading}$`) }).first()).toBeVisible();
    // Nothing of a section that went stands on any page.
    for (const gone of [/^Memory$/, /^Performance$/, /^Processes$/, /^Site search keywords$/, /^Your Themes$/, /^Notification Colour$/, /^Cannot Be Undone$/, /^Passkeys and security keys$/, /^What they used$/]) {
      await expect(chrome.locator('.settings-body .section-head h3', { hasText: gone })).toHaveCount(0);
    }
    for (const gone of ENGINE_GONE) {
      await expect(chrome.locator('.settings-body .section-head h3', { hasText: gone })).toHaveCount(0);
      await expect(chrome.locator('.settings-body .setting-row .label', { hasText: gone })).toHaveCount(0);
    }
    for (const gone of AUTOMATION_GONE) await expect(chrome.locator('.settings-body .section-head h3', { hasText: gone })).toHaveCount(0);
    await expect(chrome.locator('.settings-body .setting-row .label', { hasText: /^At once$/ })).toHaveCount(0);
  }
  await expect(nav.filter({ hasText: /^Automation$/ })).toHaveCount(0);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings-nav')).toBeHidden();
});

test('each section shows its sign before its name in the nav, and its page opens with the sign, its name and one line of what is set there; every group has a sign', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Settings…');
  const nav = chrome.locator('.settings-nav .nav-item');
  await expect(nav).toHaveText(SECTIONS.map(([name]) => name));
  const signs = await nav.evaluateAll((items) => items.map((item) => item.firstElementChild?.getAttribute('data-icon') ?? null));
  expect(signs.every(Boolean), JSON.stringify(signs)).toBe(true);
  expect(new Set(signs).size, 'no two sections share a sign').toBe(SECTIONS.length);
  for (const [name] of SECTIONS) {
    await nav.filter({ hasText: new RegExp(`^${name}$`) }).click();
    await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveAttribute('aria-current', 'page');
    const head = chrome.locator('.settings-body > .stp-head');
    await expect(head.locator('.stp-title')).toHaveText(name);
    await expect(head.locator('.stp-icon svg')).toHaveAttribute('data-icon', signs[SECTIONS.findIndex(([n]) => n === name)]!);
    // One line, and a short one: it says what is set on the page in words of its own.
    const says = (await head.locator('.stp-says').textContent()) ?? '';
    expect(says.length, name).toBeGreaterThan(20);
    expect(says.length, name).toBeLessThan(90);
    expect(await head.locator('.stp-says').evaluate((p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))), name).toBe(1);
    // Every group's heading: a sign (Settings' own, or a host's mark) before its words.
    const bare = await chrome.locator('.settings-body .section-head h3').evaluateAll((heads) => heads.filter((h2) => !h2.querySelector(':scope > svg[data-icon], :scope > img.st-host-mark')).map((h2) => h2.textContent));
    expect(bare, name).toEqual([]);
  }
  await chrome.keyboard.press('Escape');
});

test('Agents holds its own headings and rows, and the door, the browser tools and the hosts’ keys at its end', async () => {
  const { chrome } = mozel;
  const headings = chrome.locator('.settings-body .section-head h3');
  const labels = chrome.locator('.settings-body .setting-row .label');
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await expect(headings).toHaveText(AGENTS_HEADINGS);
  // Mozel's own AI: the default and one row a use, page questions among them. T3 Code first: the link's switch and the
  // agents' own settings, which are T3's. No After a quit nor If Mozel closes.
  await expect(labels).toHaveText(['Through T3 Code', 'Their settings', 'Through Orca', 'Their settings', 'Default', 'Quick chats', 'Page questions', 'Dashboard widgets', 'Boards', 'Helpers', 'One-shot asks', 'To send', 'While they work', 'Dictation', 'The door', 'Mozel’s tools']);
  // No card of an agent's program, no list of the Agent Client Protocol's, and no presets: a terminal opens the login
  // shell, and the agents a task names are Mozel's own three.
  await expect(chrome.locator('.settings-body :is(.presets, .preset, .preset-known)')).toHaveCount(0);
  // Automation's rows, each under its heading: the hosts' keys. No mozel command, no keys or sign-ins at the door, no list of
  // tasks that come again or of labels' rules, and a project's scripts and variables are on its own ⚙.
  await expect(chrome.locator('.host-key .schedule-title')).toHaveText(['Bitbucket', 'GitCafe', 'Linear', 'Jira']);
  await expect(chrome.locator('.settings-body .own-script-new, .settings-body .project-env-lines, .settings-body .st-orca-bots')).toHaveCount(0);
  await expect(chrome.locator('.settings-body .toggle-row', { hasText: /Agents may ask for tasks/ })).toHaveCount(0);
  await expect(chrome.locator('.settings-body :is(.command-row, .door-key-new, .door-sign-in, .saved-prompt-new)')).toHaveCount(0);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings-nav')).toBeHidden();
});

test('in a narrow window the rows of Mozel’s tools on Agents keep their words whole, and their buttons stand under them', async () => {
  const { chrome, app } = mozel;
  const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.getSize());
  // The door open with Mozel's tools on: a row for each agent, its title, a line under it and buttons beside them.
  await bridge('settings:set', { door: true, t3Browser: true });
  await expect.poll(async () => ((await bridge('door:state')) as { open: boolean }).open).toBe(true);
  try {
    // The window at its minimum (asked for less): 1000 pt, which leaves the page 440 pt between the two sidebars.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.setSize(600, 400));
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.getSize())).toEqual([1000, 480]);
    await menuCommand(mozel, 'Settings…');
    await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
    // Under 640 px the page is narrow: the sections are a row of words above it.
    await expect.poll(() => chrome.locator('.settings-nav').evaluate((nav) => getComputedStyle(nav).flexDirection)).toBe('row');
    expect(await chrome.evaluate(() => Math.round(document.querySelector('.stage')!.getBoundingClientRect().width))).toBe(440);
    await expect(chrome.locator('.settings-body .bridge-row')).toHaveCount(2);
    // Each row: its title is whole, and every button stands below its words (beside four buttons the title would be cut).
    const rows = await chrome.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.settings-body .schedule, .settings-body .door-row')]
        .filter((row) => row.querySelector(':scope > .btn') && row.querySelector(':scope > .schedule-words, :scope > .door-words'))
        .map((row) => {
          const words = row.querySelector<HTMLElement>(':scope > .schedule-words, :scope > .door-words')!;
          const title = words.querySelector<HTMLElement>('.schedule-title, .door-title');
          const line = words.querySelector<HTMLElement>('.hint');
          const below = [...row.querySelectorAll<HTMLElement>(':scope > .btn, :scope > .iconbtn')].every((button) => button.getBoundingClientRect().top >= words.getBoundingClientRect().bottom - 1);
          return { row: title?.textContent ?? line?.textContent?.slice(0, 20) ?? '', below, whole: title ? title.scrollWidth <= title.clientWidth : line!.scrollWidth <= line!.clientWidth };
        }),
    );
    expect(rows.map((one) => one.row)).toEqual(['Claude Code', 'Codex']);
    expect(rows.filter((one) => !one.below || !one.whole)).toEqual([]);
  } finally {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.setSize(w!, h!), size);
    await chrome.keyboard.press('Escape');
    await bridge('settings:set', { door: false, t3Browser: false });
  }
});

test('Notifications: what an agent tells is one row of three switches, each its own setting; the terminal’s size is one row', async () => {
  const { chrome } = mozel;
  type Got = { notifications: Record<string, unknown>; terminal: { fontSize: number } };
  const got = async () => (await bridge('settings:get')) as Got;
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Notifications$/ }).click();
  const events = chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^When an agent$/ }) });
  await expect(events.locator('.toggle-row')).toHaveText(['Finishes', 'Asks', 'Fails']);
  for (const gone of [/^Terminal bell$/, /^Dock badge$/, /^Strip stays for$/, /^Agent finished$/]) await expect(chrome.locator('.settings-body .setting-row .label', { hasText: gone })).toHaveCount(0);
  // (Set off in beforeAll: each switch turns its own key on, and only that one.)
  await events.locator('.toggle-row', { hasText: /^Fails$/ }).getByRole('switch').click();
  await expect.poll(async () => (await got()).notifications).toEqual({ agentDone: false, replyBar: false, agentAsks: false, agentFailed: true, sound: 'none' });
  await events.locator('.toggle-row', { hasText: /^Fails$/ }).getByRole('switch').click();
  await expect.poll(async () => (await got()).notifications['agentFailed']).toBe(false);
  // One size: the terminal's (no editor's record).
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Terminal$/ }).click();
  const size = chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Size$/ }) });
  await size.locator('button[title="Increase"]').click();
  await expect.poll(async () => (await got()).terminal.fontSize).toBe(13);
  expect('editor' in (await got())).toBe(false);
  await size.locator('button[title="Decrease"]').click();
  await expect.poll(async () => (await got()).terminal.fontSize).toBe(12.5);
  await chrome.keyboard.press('Escape');
});

test('the menu bar’s ways into Settings land on sections that exist, at their heading', async () => {
  const { chrome } = mozel;
  const lands = async (item: string, section: string, heading: string | null) => {
    await menuCommand(mozel, item);
    await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText(section);
    if (heading) await expect(chrome.locator('.settings-body .section-head h3', { hasText: new RegExp(`^${heading}$`) })).toBeInViewport();
    await chrome.keyboard.press('Escape');
    await expect(chrome.locator('.settings-nav')).toBeHidden();
  };
  // Settings… opens where the page was left (the test before left it on Terminal).
  await lands('Settings…', 'Terminal', null);
  await lands('Manage Extensions…', 'Extensions', 'Installed extensions');
  await lands('Check for Updates…', 'About', 'Updates');
  await lands('Keyboard Shortcuts', 'Shortcuts', 'Commands');
  await lands('Clear Browsing Data…', 'Privacy', 'Clear browsing data');
  await lands('Import from Another Browser…', 'General', 'Import from another browser');
  // On a loaded machine the page's own answers can come before the frame that shows it, leaving the heading below: the
  // frames are made slow on purpose here, 400 ms each. The short Privacy page first, so that General does not open where
  // the landing before left it.
  await lands('Clear Browsing Data…', 'Privacy', 'Clear browsing data');
  await chrome.evaluate(() => {
    const w = window as unknown as { rafBefore?: typeof requestAnimationFrame };
    w.rafBefore = window.requestAnimationFrame.bind(window);
    const raf = w.rafBefore;
    window.requestAnimationFrame = (callback: FrameRequestCallback) => raf((time) => void setTimeout(() => callback(time), 400));
  });
  await lands('Import from Another Browser…', 'General', 'Import from another browser');
  await chrome.evaluate(() => {
    const w = window as unknown as { rafBefore?: typeof requestAnimationFrame };
    if (w.rafBefore) window.requestAnimationFrame = w.rafBefore;
  });
});

test('the light model’s one switch turns all three helpers off and on: a task’s name, the score’s summaries, the guess at the next message', async () => {
  // The three helpers are the engine's: a task's name is T3's own (`generateTitle`, asked for when no title is given),
  // the score's summaries re-base onto T3 (docs/decisions/0015-engine-to-t3.md, E1), the guess is T3's
  // `subscribePromptSuggestion`.
  test.skip(true, 'decision 0015 phase 2 (a): the light model’s helpers (name, score summaries, next-message guess) move onto T3; the engine’s task:create is refused since phase 1');
  test.setTimeout(180_000);
  const { chrome } = mozel;
  type Task = { id: string; title: string; threadId: string | null; tabId: string | null };
  const task = async (id: string) => ((await bridge('task:list')) as Task[]).find((one) => one.id === id)!;
  const asks = (log: string) => (existsSync(path.join(store, log)) ? readFileSync(path.join(store, log), 'utf8').trim().split('\n').filter(Boolean).length : 0);
  const prompt = 'say Done.\nsuggest Run the tests now';
  /** A task started with the stand-in, its first turn ended, its conversation in front. */
  const started = async (): Promise<Task> => {
    const { taskId } = (await bridge('task:create', { prompt, presetId: 'claude', cwd: repo, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
    await expect.poll(async () => (await task(taskId)).threadId, { timeout: 30_000 }).not.toBeNull();
    const made = await task(taskId);
    await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string; lastSaid: string }>).find((one) => one.id === made.threadId)?.lastSaid ?? '', { timeout: 30_000 }).toContain('Done.');
    await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === made.threadId)?.status, { timeout: 30_000 }).toBe('idle');
    await bridge('item:activate', { itemId: made.tabId });
    await expect(chrome.locator(`.pane.active .cv[data-item="${made.tabId}"]`)).toBeVisible();
    return made;
  };
  const light = () => chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Light model$/ }) }).getByRole('switch');
  const lightModel = async () => ((await bridge('settings:get')) as { lightModel: boolean }).lightModel;

  // Off, from its row in Settings › Agents.
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await expect(light()).toHaveAttribute('aria-checked', 'true');
  await light().click();
  await expect.poll(lightModel).toBe(false);
  await expect(light()).toHaveAttribute('aria-checked', 'false');
  await chrome.keyboard.press('Escape');
  const quiet = await started();
  // No guess stands in the field, the score's turn is not summed up when the score asks for it, no name is asked for.
  await bridge('score:lines', { threadIds: [quiet.threadId] });
  await chrome.waitForTimeout(2500);
  await expect(chrome.locator(`.pane.active .cv[data-item="${quiet.tabId}"] .cv-suggest`)).toBeHidden();
  expect([asks('name-runs.log'), asks('score-runs.log')]).toEqual([0, 0]);
  expect((await task(quiet.id)).title).toBe(prompt.split('\n')[0]);

  // On again: each of the three is asked for, for a task started now (a program takes the guess from its start).
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await light().click();
  await expect.poll(lightModel).toBe(true);
  await chrome.keyboard.press('Escape');
  const helped = await started();
  await expect(chrome.locator(`.pane.active .cv[data-item="${helped.tabId}"] .cv-suggest .cv-suggest-words`)).toHaveText('Run the tests now', { timeout: 15_000 });
  await expect.poll(async () => (await task(helped.id)).title, { timeout: 30_000 }).toBe('say Done. (named)');
  expect(asks('name-runs.log')).toBe(1);
  await bridge('score:lines', { threadIds: [helped.threadId] });
  await expect.poll(() => asks('score-runs.log'), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
});

test('a project’s Agent setup leads to its own scripts and variables on its Settings, to Mozel’s tools on Agents, and to its conversations', async () => {
  const { chrome } = mozel;
  // The project's folder: every project of T3's has one once Mozel is paired (no conversation is needed for it).
  type Snap = { spaces: Array<{ groups: Array<{ id: string; name: string }> }> };
  const atlas = async () => ((await bridge('state:get')) as Snap).spaces[0]!.groups.find((group) => group.name === 'atlas')?.id ?? null;
  await pairT3(mozel, fake, [repo]);
  await expect.poll(atlas, { timeout: 30_000 }).not.toBeNull();
  const door = (says: string) => chrome.locator('.pane.active .pj-setup .pj-door', { has: chrome.locator('.pj-door-says', { hasText: new RegExp(`^${says}$`) }) });
  await bridge('project:page', { groupId: await atlas(), page: 'setup' });
  await door('Scripts and variables').click();
  await expect(chrome.locator('.pane.active .pj-settings .pjo-scripts')).toBeVisible();
  await expect(chrome.locator('.pane.active .pj-settings .pjo-variables .project-env-lines')).toBeVisible();
  await bridge('project:page', { groupId: await atlas(), page: 'setup' });
  await door('Mozel’s tools').click();
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Agents');
  await expect(chrome.locator('.settings-body .section-head h3', { hasText: /^Mozel’s tools for agents$/ })).toBeInViewport();
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings-nav')).toBeHidden();
  await bridge('project:page', { groupId: await atlas(), page: 'setup' });
  await door('The agents').click();
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Agents');
  // How a conversation goes in sight (Agents has no heading of the agents' own).
  await expect(chrome.locator('.settings-body .section-head h3', { hasText: /^Conversations$/ })).toBeInViewport();
  await chrome.keyboard.press('Escape');
});

test('an old settings file that holds what served Mozel’s own engine loads: those values are let go, Agents shows the kept headings', async () => {
  // A second Mozel on a profile whose settings.json is of an older version: the switches of the engine's rows, the
  // worktrees' values and the rest of an older page. It starts without an error and reads the page as it is now.
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-settings-old-')));
  const profile = path.join(base, 'profile');
  mkdirSync(profile);
  writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ version: 6, theme: 'dark', agentsGoOn: true, agentsKeep: true, agentTasks: true, door: false, worktreeDir: path.join(base, 'wt'), clearSettledAfterDays: 7, agentsAwake: false, agentSendKey: 'command-return', savedPrompts: [{ name: 'review', text: 'Review it.' }], autoStart: { overall: 7 } }),
  );
  const old = await launchMozel(profile, { args: ['--use-mock-keychain'] });
  try {
    await old.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
    const got = (await old.chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('settings:get'))) as Record<string, unknown>;
    expect(['agentsGoOn', 'agentsKeep', 'agentTasks', 'autoStart'].filter((key) => key in got)).toEqual([]);
    expect([got['agentsAwake'], got['agentSendKey'], got['clearSettledAfterDays'], got['worktreeDir']]).toEqual([false, 'command-return', 7, path.join(base, 'wt')]);
    // No Quit and Stop Agents in the menu bar on the Mac: the keeper's switch was the file's, and it is let go.
    const items = await old.app.evaluate(({ Menu }) => {
      const all: string[] = [];
      const walk = (menu: Electron.Menu | null): void => {
        for (const item of menu?.items ?? []) {
          all.push(item.label);
          walk(item.submenu ?? null);
        }
      };
      walk(Menu.getApplicationMenu());
      return all;
    });
    expect(items).toContain('Settings…');
    expect(items).not.toContain('Quit and Stop Agents');
    await menuCommand(old, 'Settings…');
    await old.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
    await expect(old.chrome.locator('.settings-body .section-head h3')).toHaveText(AGENTS_HEADINGS);
    await expect(old.chrome.locator('.settings-nav .nav-item', { hasText: /^Automation$/ })).toHaveCount(0);
    await old.chrome.keyboard.press('Escape');
  } finally {
    const errors = old.errors();
    await old.close();
    expect(errors, errors.join('\n')).toEqual([]);
  }
});
