// Mozel's MCP server as an agent of T3 Code or Orca meets it (docs/decisions/0018-mozel-mcp.md). A stand-in MCP
// client (e2e/fixtures/mcp-client.mjs) starts Mozel's real bridge as Claude Code or Codex would, with the thread its host
// names in its environment, against the stand-ins for T3 Code's server and Orca. No model runs: the requests are the
// test's. What it checks: the handshake's instructions, the guide and the state; a change asks in Mozel's card and is
// done only on a yes; Allow for This Conversation; a lent page is read and the user's own is not; a command asks every
// time; an Orca chat's agent reaches the same server; each change is in the Activity.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

const run = promisify(execFile);
const CLIENT = path.join(import.meta.dirname, 'fixtures', 'mcp-client.mjs');

let mozel: App;
let fake: FakeT3;
let orca: FakeOrca;
let site: Awaited<ReturnType<typeof startServer>>;
let base = '';
let atlas = '';
const a = () => `t3-${fake.threadIds.a}`;

type Item = { id: string; kind: string; url?: string; title?: string; threadId?: string; cwd?: string; agent?: { threadId: string; lent: boolean } | null };
type Snap = { activeSpaceId: string; items: Record<string, Item>; spaces: Array<{ id: string; itemIds: string[]; activeItemId: string | null; splits: Array<{ itemIds: string[] }> }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const items = async (): Promise<Item[]> => Object.values((await snap()).items);
const titleOf = async (threadId: string): Promise<string> => (await items()).find((item) => item.threadId === threadId)?.title ?? '';
const lentTo = async (threadId: string): Promise<string | null> => (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === threadId && item.agent.lent)?.id ?? null;

type Said = { method: string; name?: string; result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean; [key: string]: unknown }; error?: { code: number; message: string } };
/** The stand-in client's requests through the bridge, as the agent of a T3 thread (`t3`) or an Orca chat (`orca`). */
const client = async (who: { t3?: string; orca?: string }, steps: Array<[string, Record<string, unknown>?]>): Promise<Said[]> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  // The test may itself run inside a T3 thread or an Orca chat: only what the test names is given.
  delete env['T3CODE_THREAD_ID'];
  delete env['ORCA_AGENT_SESSION_ID'];
  if (who.t3) env['T3CODE_THREAD_ID'] = who.t3;
  if (who.orca) env['ORCA_AGENT_SESSION_ID'] = who.orca;
  const { stdout } = await run(process.execPath, [CLIENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify(steps)], { env, timeout: 120_000 });
  return JSON.parse(stdout) as Said[];
};
const call = (name: string, args: Record<string, unknown> = {}): [string, Record<string, unknown>] => ['tools/call', { name, arguments: args }];
const text = (said: Said | undefined): string => said?.result?.content?.find((part) => part.type === 'text')?.text ?? said?.error?.message ?? '';
const failed = (said: Said | undefined): boolean => said?.result?.isError === true || said?.error !== undefined;
/** The card's buttons, in order. */
const buttons = () => question(mozel).locator('button').allInnerTexts();

test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-mcp-')));
  atlas = path.join(base, 'atlas');
  mkdirSync(atlas, { recursive: true });
  site = await startServer({
    '/notes': '<!doctype html><title>Atlas notes</title><h1>Atlas</h1><p>The launch is on Tuesday.</p>',
    '/next': '<!doctype html><title>Atlas schedule</title><h1>Schedule</h1><p>Release candidate: 2026-12-02.</p>',
    '/mine': '<!doctype html><title>My bank</title><p>Balance: private</p>',
    '/other': '<!doctype html><title>Elsewhere</title><p>Nothing</p>',
  });
  mkdirSync(path.join(base, 'claude'), { recursive: true });
  mkdirSync(path.join(base, 'codex'), { recursive: true });
  writeFileSync(path.join(base, 'claude', '.claude.json'), '{}\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(path.join(base, 'profile'), {
    args: ['--use-mock-keychain'],
    env: { ...t3Env(path.join(base, 't3home')), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex'), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' },
  });
  fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  await pairT3(mozel, fake, [atlas], { keepOwn: true });
  await expect.poll(async () => (await items()).some((item) => item.threadId === a()), { timeout: 20_000 }).toBe(true);
  // Mozel's tools for agents on: the bridge is written into the profile.
  await bridge('settings:set', { t3Browser: true });
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
  // A page of the user's own, in front.
  await bridge('item:create', { kind: 'web', url: `${site.url}/notes` });
  await expect.poll(async () => (await items()).find((item) => item.url === `${site.url}/notes`)?.title, { timeout: 15_000 }).toBe('Atlas notes');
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
  await orca?.stop();
  await site?.close();
});

test('the handshake says what Mozel is; the guide and the state are there to read, with the tabs and the agent’s own conversation', async () => {
  const said = await client({ t3: fake.threadIds.a }, [['resources/list'], ['resources/read', { uri: 'mozel://guide' }], ['resources/read', { uri: 'mozel://state' }], ['tools/list']]);
  const hello = said[0]!.result as { instructions?: string; capabilities: Record<string, unknown>; serverInfo: { name: string } };
  expect(hello.serverInfo.name).toBe('mozel');
  expect(hello.instructions).toMatch(/^Mozel is the user’s desktop web browser and agent workspace on this Mac/);
  expect(hello.instructions).toContain('mozel://guide');
  expect(hello.capabilities['resources']).toBeDefined();
  const listed = (said[1]!.result as { resources: Array<{ uri: string }> }).resources.map((one) => one.uri);
  expect(listed).toEqual(['mozel://guide', 'mozel://state']);
  const guide = (said[2]!.result as { contents: Array<{ text: string }> }).contents[0]!.text;
  expect(guide).toMatch(/^# Mozel: a guide for agents \(version 2\)/);
  const state = JSON.parse((said[3]!.result as { contents: Array<{ text: string }> }).contents[0]!.text) as { you: { conversation: string; host: string; title: string }; window: { private: boolean }; tabs: Array<{ kind: string; title: string; address?: string; front?: boolean }> };
  expect(state.you.conversation).toBe(a());
  expect(state.you.host).toBe('T3 Code');
  expect(state.you.title).toBe(await titleOf(a()));
  expect(state.window.private).toBe(false);
  expect(state.tabs).toContainEqual(expect.objectContaining({ kind: 'web', title: 'Atlas notes', address: `${site.url}/notes`, front: true }));
  const tools = (said[4]!.result as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> }).tools;
  expect(tools.find((tool) => tool.name === 'state_read')?.annotations.readOnlyHint).toBe(true);
  expect(tools.find((tool) => tool.name === 'tab_open')?.annotations.readOnlyHint).toBe(false);
  expect(tools.some((tool) => tool.name === 'browser_snapshot')).toBe(true);
});

test('tab_open asks in Mozel’s card: Open Tab opens it, Don’t Allow opens nothing; both are in the Activity', async () => {
  const title = await titleOf(a());
  const opening = client({ t3: fake.threadIds.a }, [call('tab_open', { url: `${site.url}/next`, background: true })]);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} open a tab?`, { timeout: 30_000 });
  await expect(question(mozel)).toContainText(`${site.url}/next`);
  await expect(question(mozel)).toContainText('Asked by its agent in T3 Code');
  expect(await buttons()).toEqual(['Don’t Allow', 'Allow for This Conversation', 'Open Tab']);
  // Nothing is opened while the card waits.
  expect((await items()).some((item) => item.url === `${site.url}/next`)).toBe(false);
  await answer(mozel, 'Open Tab');
  const opened = (await opening)[1]!;
  expect(failed(opened)).toBe(false);
  expect(text(opened)).toMatch(new RegExp(`^Opened ${site.url.replace(/[.]/g, '\\.')}/next in tab \\S+, behind the tab in front\\.$`));
  await expect.poll(async () => (await items()).find((item) => item.url === `${site.url}/next`)?.title, { timeout: 15_000 }).toBe('Atlas schedule');

  const refusing = client({ t3: fake.threadIds.a }, [call('tab_open', { url: `${site.url}/other` })]);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} open a tab?`, { timeout: 30_000 });
  await answer(mozel, 'Don’t Allow');
  const refused = (await refusing)[1]!;
  expect(failed(refused)).toBe(true);
  expect(text(refused)).toBe('The user said no in Mozel: nothing was changed. Ask them in words before trying again.');
  expect((await items()).some((item) => item.url === `${site.url}/other`)).toBe(false);
  // The Activity (the dashboard's ⋯ › Activity) says both.
  const host = new URL(site.url).host;
  const activity = (await bridge('dashboard:activity')) as Array<{ what: string; title: string; ok: boolean; note: string; kind: string }>;
  expect(activity.filter((entry) => entry.what === `tab_open · ${host}`).map((entry) => [entry.ok, entry.note, entry.kind, entry.title])).toEqual([
    [false, 'Not allowed', 'write', `Agent · ${title}`],
    [true, 'Allowed', 'write', `Agent · ${title}`],
  ]);
});

test('split_set with Allow for This Conversation: the tabs stand side by side, and the next change of the conversation needs no card', async () => {
  const title = await titleOf(a());
  const own = (await items()).find((item) => item.url === `${site.url}/notes`)!.id;
  const next = (await items()).find((item) => item.url === `${site.url}/next`)!.id;
  const arranging = client({ t3: fake.threadIds.a }, [call('split_set', { tabs: [own, next], layout: 'columns' }), call('tab_activate', { tab: next }), call('tabs_list')]);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} arrange the window?`, { timeout: 30_000 });
  await expect(question(mozel)).toContainText('Side by side (columns): “Atlas notes”, “Atlas schedule”.');
  await answer(mozel, 'Allow for This Conversation');
  // The second change is done without a card: were one shown, the call would wait for it and the test with it.
  const said = await arranging;
  expect(said.slice(1).map(failed)).toEqual([false, false, false]);
  const s = await snap();
  const space = s.spaces.find((one) => one.id === s.activeSpaceId)!;
  expect(space.splits.some((split) => split.itemIds.includes(own) && split.itemIds.includes(next))).toBe(true);
  expect(text(said[3])).toContain(`- ${next} · web · Atlas schedule · ${site.url}/next (in front`);
  await expect(question(mozel)).toHaveCount(0);
});

test('page_read reads a tab lent to the conversation, never the user’s own; the lent tab is marked while the agent reads it', async () => {
  const own = (await items()).find((item) => item.url === `${site.url}/notes` && !item.agent)!.id;
  await bridge('agent:lend-menu', { threadId: a(), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Atlas notes');
    if (!entry) throw new Error('no menu entry Atlas notes');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(() => lentTo(a()), { timeout: 15_000 }).not.toBeNull();
  const lent = (await lentTo(a()))!;
  await expect.poll(async () => (await snap()).items[lent]?.title, { timeout: 15_000 }).toBe('Atlas notes');
  await bridge('item:activate', { itemId: lent });
  const said = await client({ t3: fake.threadIds.a }, [call('page_read', { tab: lent }), call('page_read', { tab: own })]);
  expect(failed(said[1])).toBe(false);
  expect(text(said[1])).toContain('The launch is on Tuesday.');
  expect(failed(said[2])).toBe(true);
  expect(text(said[2])).toMatch(/^That tab is not lent to you/);
  await expect(mozel.chrome.locator(`.sidebar .list .item[data-id="${lent}"]`)).toHaveClass(/\bdriven\b/);
});

test('terminal_run asks every time, the command in full, even after Allow for This Conversation; Run types it into a terminal in the project, Don’t Allow opens nothing', async () => {
  const title = await titleOf(a());
  const terminals = async () => (await items()).filter((item) => item.kind === 'terminal').length;
  const before = await terminals();
  const refusing = client({ t3: fake.threadIds.a }, [call('terminal_run', { command: 'echo refused > refused.txt', folder: atlas })]);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} run a command?`, { timeout: 30_000 });
  await expect(question(mozel)).toContainText(`echo refused > refused.txt`);
  await expect(question(mozel)).toContainText(`(in a new terminal, in ${atlas})`);
  expect(await buttons()).toEqual(['Don’t Allow', 'Run']);
  await answer(mozel, 'Don’t Allow');
  expect(failed((await refusing)[1])).toBe(true);
  expect(await terminals()).toBe(before);

  const running = client({ t3: fake.threadIds.a }, [call('terminal_run', { command: 'echo ran-by-mozel-mcp > ran.txt', folder: 'atlas' })]);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} run a command?`, { timeout: 30_000 });
  await answer(mozel, 'Run');
  const ran = (await running)[1]!;
  expect(failed(ran)).toBe(false);
  expect(text(ran)).toMatch(new RegExp(`^Opened terminal \\S+ in ${atlas.replace(/[.]/g, '\\.')} and ran: echo ran-by-mozel-mcp > ran.txt`));
  // The terminal stands in the project's folder, named by the command, which was typed into it with Enter. (Whether the
  // user's own login shell then runs it is up to the shell: in test instances it often prints nothing at all; see
  // e2e/term-command.spec.ts.)
  const typed = async () => ((await bridge('term:list')) as Array<{ cwd: string; title: string; lastSubmitAt: number; tail: string[]; lastLine: string }>).find((one) => one.cwd === atlas);
  await expect.poll(async () => { const one = await typed(); return one ? [one.title, one.lastSubmitAt > 0, [...one.tail, one.lastLine].some((line) => line.includes('echo ran-by-mozel-mcp > ran.txt'))] : null; }, { timeout: 40_000 }).toEqual(['echo ran-by-mozel-mcp > ran.txt', true, true]);
  expect(existsSync(path.join(atlas, 'refused.txt'))).toBe(false);
  expect((await items()).filter((item) => item.kind === 'terminal' && item.cwd === atlas)).toHaveLength(1);
});

test('an agent of an Orca chat reaches the same server through the bridge: its chat is named, its lent tab read, its change asked', async () => {
  await bridge('settings:set', { orca: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  const chat = `orca-${orca.sessionIds.a}`;
  await expect.poll(async () => (await items()).some((item) => item.threadId === chat), { timeout: 30_000 }).toBe(true);
  // Lent from the Orca conversation, as from a T3 thread's.
  await bridge('agent:lend-menu', { threadId: chat, x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Atlas schedule');
    if (!entry) throw new Error('no menu entry Atlas schedule');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(() => lentTo(chat), { timeout: 15_000 }).not.toBeNull();
  const lent = (await lentTo(chat))!;
  await expect.poll(async () => (await snap()).items[lent]?.title, { timeout: 15_000 }).toBe('Atlas schedule');
  const own = (await items()).find((item) => item.url === `${site.url}/notes` && !item.agent)!.id;
  const working = client({ orca: orca.sessionIds.a }, [call('state_read'), call('page_read', { tab: lent }), call('tab_activate', { tab: own })]);
  const title = await titleOf(chat);
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} show a tab?`, { timeout: 30_000 });
  await expect(question(mozel)).toContainText('Asked by its agent in Orca');
  await answer(mozel, 'Show Tab');
  const said = await working;
  const state = JSON.parse(text(said[1])) as { you: { conversation: string; host: string; lentTabs: string[] } };
  expect(state.you).toEqual(expect.objectContaining({ conversation: chat, host: 'Orca', lentTabs: [lent] }));
  expect(text(said[2])).toContain('Release candidate: 2026-12-02.');
  expect(failed(said[3])).toBe(false);
  await expect.poll(async () => {
    const s = await snap();
    return s.spaces.find((one) => one.id === s.activeSpaceId)?.activeItemId;
  }).toBe(own);
  // A chat Mozel does not know is told so, in words.
  const stranger = await client({ orca: 'not-a-chat' }, [call('tabs_list')]);
  expect(text(stranger[1])).toBe('Mozel knows no Orca chat “not-a-chat” (it lists the chats of Orca it shows; an archived or deleted one is not among them).');
  expect(mozel.errors()).toEqual([]);
});
