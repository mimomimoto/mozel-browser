// Mozel's browser tools for the agents T3 Code runs (docs/decisions/0015-engine-to-t3.md): an agent, when told, crawls
// a site and brings back what it found, only in the tabs lent to it, and the tab shows clearly while an agent works in
// it. Against the stand-in for T3's server: a stand-in agent (e2e/fixtures/t3-agent.mjs) starts Mozel's bridge with
// T3CODE_THREAD_ID set, as Claude Code and Codex start a configured server, and drives the tab lent to its thread;
// nothing else.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, menuCommand, pairT3, question, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

const run = promisify(execFile);
const AGENT = path.join(import.meta.dirname, 'fixtures', 't3-agent.mjs');

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;
let base = '';
const a = () => `t3-${fake.threadIds.a}`;

type Snap = { activeSpaceId: string; items: Record<string, { id: string; kind: string; url?: string; title?: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const lentTo = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.kind === 'web' && item.agent?.threadId === threadId && item.agent.lent)?.id ?? null;
type Said = { tool: string; text?: string; isError?: boolean; error?: string };
/** The stand-in agent's calls through the bridge, as the thread `thread` (none: no T3CODE_THREAD_ID at all). */
const agent = async (thread: string | null, calls: Array<[string, Record<string, string>?]>): Promise<Said[]> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  // The test may itself run inside a T3 thread: only the thread the test names is given.
  delete env['T3CODE_THREAD_ID'];
  if (thread !== null) env['T3CODE_THREAD_ID'] = thread;
  const { stdout } = await run(process.execPath, [AGENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify(calls)], { env, timeout: 60_000 });
  return JSON.parse(stdout) as Said[];
};
const said = (answers: Said[], tool: string): Said => answers.find((one) => one.tool === tool)!;

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-t3-')));
  site = await startServer({
    '/notes': '<!doctype html><title>Atlas notes</title><h1>Atlas</h1><p>The launch is on Tuesday.</p><a href="/next">More</a>',
    '/next': '<!doctype html><title>Atlas schedule</title><h1>Schedule</h1><p>Release candidate: 2026-12-02.</p>',
    '/mine': '<!doctype html><title>My bank</title><p>Balance: private</p>',
  });
  // Claude Code's and Codex's settings of this test, never the real ones.
  mkdirSync(path.join(base, 'claude'), { recursive: true });
  mkdirSync(path.join(base, 'codex'), { recursive: true });
  writeFileSync(path.join(base, 'claude', '.claude.json'), `${JSON.stringify({ numStartups: 4, mcpServers: { other: { type: 'stdio', command: 'other-server' } } }, null, 2)}\n`);
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex') } });
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => Object.values((await snap()).items).some((item) => item.threadId === a())).toBe(true);
  // A native menu is kept instead of shown, and its entries are pressed by the test.
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await site?.close();
});

test('the bridge is off until the user turns it on: nothing is written, and the lend menu says so', async () => {
  expect(existsSync(path.join(mozel.userData, 'door', 'mozel-mcp'))).toBe(false);
  await bridge('item:create', { kind: 'web', url: `${site.url}/notes` });
  await expect.poll(async () => Object.values((await snap()).items).find((item) => item.url === `${site.url}/notes`)?.title, { timeout: 15_000 }).toBe('Atlas notes');
  await bridge('agent:lend-menu', { threadId: a(), x: 10, y: 10 });
  const labels = await mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((item) => `${item.label}${item.enabled ? '' : ' (off)'}`) ?? []);
  expect(labels[0]).toBe('Mozel’s Tools for Agents Are Off (off)');
  expect(labels).toContain('Atlas notes');
  // No terminal is offered to a T3 thread's agent (not built for them).
  expect(labels.some((label) => label.startsWith('Terminal:'))).toBe(false);
});

test('Settings › Agents: the switch writes the bridge; Write adds it to Claude Code’s settings after a question, with a copy beside', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  const head = chrome.locator('.settings-body .section-head', { hasText: 'Mozel’s tools for agents' });
  await head.scrollIntoViewIfNeeded();
  await expect(head).toBeVisible();
  const row = chrome.locator('.settings-body .setting-row', { has: chrome.locator('.label', { hasText: /^Mozel’s tools$/ }) });
  await row.locator('.toggle').click();
  await expect(row.locator('.toggle')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 10_000 }).toBe(true);
  const claude = chrome.locator('.bridge-row.bridge-claude');
  await expect(claude).toContainText('Not added yet');
  await expect(claude.locator('.bridge-lines')).toContainText('claude mcp add --scope user mozel --');
  await expect(chrome.locator('.bridge-row.bridge-codex .bridge-lines')).toContainText('[mcp_servers.mozel]');
  // Write asks first, showing the change; Cancel leaves the file as it was.
  const file = path.join(base, 'claude', '.claude.json');
  const before = readFileSync(file, 'utf8');
  await claude.locator('.bridge-write').click();
  await expect(question(mozel).locator('.title')).toHaveText('Add Mozel’s tools to Claude Code?');
  await expect(question(mozel)).toContainText('mozel-mcp');
  await answer(mozel, 'Cancel');
  expect(readFileSync(file, 'utf8')).toBe(before);
  await claude.locator('.bridge-write').click();
  await answer(mozel, 'Add');
  await expect(claude).toContainText('has Mozel’s tools');
  const written = JSON.parse(readFileSync(file, 'utf8')) as { numStartups: number; mcpServers: Record<string, { command: string }> };
  expect(written.numStartups).toBe(4);
  expect(written.mcpServers['other']?.command).toBe('other-server');
  expect(written.mcpServers['mozel']?.command).toBe(path.join(mozel.userData, 'door', 'mozel-mcp'));
  const copies = readdirSync(path.join(base, 'claude')).filter((name) => name.startsWith('.claude.json.before-mozel-'));
  expect(copies).toHaveLength(1);
  expect(readFileSync(path.join(base, 'claude', copies[0]!), 'utf8')).toBe(before);
  // Codex: a new file, written the same way.
  await chrome.locator('.bridge-row.bridge-codex .bridge-write').click();
  await answer(mozel, 'Add');
  await expect.poll(() => (existsSync(path.join(base, 'codex', 'config.toml')) ? readFileSync(path.join(base, 'codex', 'config.toml'), 'utf8') : '')).toBe(`[mcp_servers.mozel]\ncommand = ${JSON.stringify(path.join(mozel.userData, 'door', 'mozel-mcp'))}\nargs = []\ntool_timeout_sec = 600\n`);
  await chrome.keyboard.press('Escape');
});

test('an agent of a T3 thread reads, follows and brings back a lent page; the tab is marked on its row and on its page while it works', async () => {
  const { chrome } = mozel;
  const own = Object.values((await snap()).items).find((item) => item.kind === 'web' && item.url === `${site.url}/notes` && !item.agent)!.id;
  await bridge('item:create', { kind: 'web', url: `${site.url}/mine` });
  const mine = Object.values((await snap()).items).find((item) => item.kind === 'web' && item.url === `${site.url}/mine`)!.id;
  // Lent from the conversation, as the globe beside its field does: a copy of the page in a profile of the thread's own.
  await bridge('agent:lend-menu', { threadId: a(), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Atlas notes');
    if (!entry) throw new Error('no menu entry Atlas notes');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(() => lentTo(a()), { timeout: 15_000 }).not.toBeNull();
  const lent = (await lentTo(a()))!;
  await expect.poll(async () => (await snap()).items[lent]?.url, { timeout: 15_000 }).toBe(`${site.url}/notes`);
  // The conversation's line names it; its globe is there for a T3 thread too.
  await bridge('item:activate', { itemId: Object.values((await snap()).items).find((item) => item.threadId === a())!.id });
  await expect(chrome.locator('.pane.active .cv .cv-lend')).toBeVisible();
  await expect(chrome.locator('.pane.active .cv .cv-lent-row')).toContainText('Atlas notes');
  // The lent tab in front, so that its page's bar is in sight.
  await bridge('item:activate', { itemId: lent });

  const running = agent(fake.threadIds.a, [['browser_tabs'], ['browser_snapshot', { tab: lent }], ['browser_navigate', { tab: lent, url: `${site.url}/next` }], ['browser_snapshot', { tab: lent }], ['browser_snapshot', { tab: own }], ['browser_snapshot', { tab: mine }], ['browser_evaluate', { tab: lent, expression: 'document.title' }]]);
  // Code in the page asks in Mozel's card, the code in full: a no runs nothing.
  await expect(question(mozel).locator('.title')).toHaveText(/run code in a page\?$/, { timeout: 60_000 });
  await expect(question(mozel)).toContainText('document.title');
  await answer(mozel, 'Don’t Allow');
  const answers = await running;
  expect(said(answers, 'initialize').text).toBe('mozel');
  expect((said(answers, 'tools/list').text ?? '').split(',')).toContain('browser_navigate');
  // Mozel's window tools beside them (decision 0018).
  expect((said(answers, 'tools/list').text ?? '').split(',')).toContain('state_read');
  expect(said(answers, 'browser_tabs').text).toContain(`${lent} · Atlas notes · ${site.url}/notes`);
  const reads = answers.filter((one) => one.tool === 'browser_snapshot');
  expect(reads[0]!.text).toContain('The launch is on Tuesday.');
  expect(said(answers, 'browser_navigate').isError).toBe(false);
  expect(reads[1]!.text).toContain('Release candidate: 2026-12-02.');
  // A tab of the same page that was not lent, and another tab, are not the agent's.
  expect(reads[2]).toEqual({ tool: 'browser_snapshot', text: 'That tab is not lent to you: browser_tabs names the ones that are.', isError: true });
  expect(reads[3]).toEqual({ tool: 'browser_snapshot', text: 'That tab is not lent to you: browser_tabs names the ones that are.', isError: true });
  expect(said(answers, 'browser_evaluate').isError).toBe(true);
  expect(said(answers, 'browser_evaluate').text).toMatch(/^The user said no in Mozel: the code was not run/);

  // The marks: the row's agent sign lit, the pane's ring, and the bar's chip that says whose agent.
  const row = chrome.locator(`.sidebar .list .item[data-id="${lent}"]`);
  await expect(row).toHaveClass(/\bdriven\b/);
  await expect(row.locator('.drive-mark')).toHaveAttribute('aria-label', /An agent is at work in this tab/);
  await expect(chrome.locator('.pane.active')).toHaveClass(/\bdriven\b/);
  const chip = chrome.locator('.stage-bar .pane-header .drive-chip');
  await expect(chip).toContainText('Claude is using this page');
  // Tabs that were not lent are not marked.
  await expect(chrome.locator(`.sidebar .list .item[data-id="${own}"]`)).not.toHaveClass(/\bdriven\b/);
  // A few seconds after its last tool, with no turn of T3's at work, the marks go.
  await expect(row).not.toHaveClass(/\bdriven\b/, { timeout: 15_000 });
  await expect(chrome.locator('.stage-bar .pane-header .drive-chip')).toHaveCount(0);
});

test('another thread, an unknown one, or none: nothing is lent to them, and they are told so in words', async () => {
  const lent = (await lentTo(a()))!;
  const other = await agent(fake.threadIds.b, [['browser_tabs'], ['browser_snapshot', { tab: lent }]]);
  expect(said(other, 'browser_tabs').text).toMatch(/^No tab is lent to you/);
  expect(other.find((one) => one.tool === 'browser_snapshot')?.text).toBe('That tab is not lent to you: browser_tabs names the ones that are.');
  const unknown = await agent('not-a-thread-of-t3', [['browser_tabs']]);
  expect(said(unknown, 'browser_tabs')).toEqual({ tool: 'browser_tabs', text: expect.stringMatching(/^Mozel knows no T3 Code thread “not-a-thread-of-t3”/), isError: true });
  const none = await agent(null, [['browser_tabs']]);
  expect(said(none, 'browser_tabs').text).toMatch(/^Mozel knows no T3 Code thread for this call: T3CODE_THREAD_ID was not in the environment/);
});

test('Stop on the page’s bar: the tab is the user’s again, and the agent’s next tool is refused', async () => {
  const { chrome } = mozel;
  const lent = (await lentTo(a()))!;
  await bridge('item:activate', { itemId: lent });
  // It works again: the chip comes back with its Stop.
  await agent(fake.threadIds.a, [['browser_snapshot', { tab: lent }]]);
  const chip = chrome.locator('.stage-bar .pane-header .drive-chip');
  await expect(chip).toBeVisible();
  await chip.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(async () => (await snap()).items[lent]?.agent?.lent ?? null).toBe(false);
  await expect(chip).toHaveCount(0);
  await expect(chrome.locator(`.sidebar .list .item[data-id="${lent}"]`)).not.toHaveClass(/\bdriven\b/);
  const after = await agent(fake.threadIds.a, [['browser_tabs'], ['browser_snapshot', { tab: lent }]]);
  expect(said(after, 'browser_tabs').text).toMatch(/^No tab is lent to you/);
  expect(after.find((one) => one.tool === 'browser_snapshot')?.isError).toBe(true);
});

test('turned off: the bridge’s calls are refused at the door', async () => {
  await bridge('settings:set', { t3Browser: false });
  const off = await agent(fake.threadIds.a, [['browser_tabs']]);
  expect(said(off, 'initialize').text).toBe('');
  expect(said(off, 'browser_tabs').error ?? '').toMatch(/(Mozel’s tools for agents are off|Mozel does not answer at its door)/);
  expect(mozel.errors()).toEqual([]);
});
