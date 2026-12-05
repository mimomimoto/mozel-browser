// A page that asks to be kept, in a tab lent to an agent: the agent's move away from it is a
// load of the app's own, so the user is asked "Leave this page?" as for any load; the agent is told so, not "Went to"
// the page it never reached; "Leave" takes the tab where the agent sent it, "Stay" keeps what the user typed.
// The agent is the stand-in of e2e/fixtures/t3-agent.mjs, through Mozel's bridge.
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

const run = promisify(execFile);
const AGENT = path.join(import.meta.dirname, 'fixtures', 't3-agent.mjs');

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  site = await startServer({
    // A draft that asks to be kept once something was typed into it (a page's own rule for its unsaved words).
    '/draft':
      '<!doctype html><title>Draft</title><textarea id="words"></textarea><script>addEventListener(\'beforeunload\', (e) => { if (document.getElementById(\'words\').value !== \'\') { e.preventDefault(); e.returnValue = \'stay\'; } });</script>',
    '/next': '<!doctype html><title>Next</title><p>next</p>',
  });
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-lent-leave-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
  // A native menu is kept instead of shown.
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

test('an agent leaving a page that asks to be kept: the user is asked, the agent is told, Stay keeps the words and Leave goes', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  type Snap = { items: Record<string, { id: string; kind: string; url: string; title: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null }> };
  const snap = async () => (await bridge('state:get')) as Snap;
  const threadId = `t3-${fake.threadIds.a}`;
  await expect.poll(async () => Object.values((await snap()).items).some((item) => item.threadId === threadId)).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await bridge('item:create', { kind: 'web', url: `${site.url}/draft` });
  await expect.poll(async () => Object.values((await snap()).items).find((item) => item.url === `${site.url}/draft`)?.title, { timeout: 15_000 }).toBe('Draft');
  // Lent: the draft, as a copy in a profile of its own.
  await bridge('agent:lend-menu', { threadId, x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Draft');
    if (!entry) throw new Error('no menu entry Draft');
    (entry as unknown as { click: () => void }).click();
  });
  const lentOf = async () => Object.values((await snap()).items).find((item) => item.kind === 'web' && item.agent?.threadId === threadId && item.agent.lent) ?? null;
  await expect.poll(async () => (await lentOf())?.url ?? null, { timeout: 20_000 }).toBe(`${site.url}/draft`);
  const lentId = (await lentOf())!.id;
  /** One tool of the agent's, through the bridge: what it said. */
  const tool = async (name: string, args: Record<string, string>): Promise<string> => {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), T3CODE_THREAD_ID: fake.threadIds.a };
    const { stdout } = await run(process.execPath, [AGENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify([[name, args]])], { env, timeout: 60_000 });
    const answers = JSON.parse(stdout) as Array<{ tool: string; text?: string; error?: string }>;
    const last = answers.at(-1)!;
    return last.text ?? last.error ?? '';
  };
  // The lent tab's page as its view has it (the user's own tab of the draft is another view).
  const address = async () => (await snap()).items[lentId]!.url;
  // The agent types into the draft: from now on the page asks to be kept.
  const tree = await tool('browser_snapshot', { tab: lentId });
  const ref = /textbox \[ref=(e\d+)\]/.exec(tree)?.[1];
  expect(ref).toBeTruthy();
  await tool('browser_click', { tab: lentId, ref: ref! });
  await tool('browser_fill', { tab: lentId, ref: ref!, value: 'half a letter' });

  // It goes elsewhere: the user is asked, and the agent is told so, not that it went.
  const first = await tool('browser_navigate', { tab: lentId, url: `${site.url}/next` });
  await expect(question(mozel).locator('.title')).toHaveText('Leave this page?');
  expect(first).toContain('asked to be kept');
  expect(first).not.toContain(`Went to ${site.url}/next`);
  // Stay: the draft and its words are still there.
  await answer(mozel, 'Stay');
  const kept = await tool('browser_snapshot', { tab: lentId });
  expect(kept).toContain('half a letter');
  expect(await address()).toBe(`${site.url}/draft`);
  // Leave: the tab goes where the agent sent it.
  await tool('browser_navigate', { tab: lentId, url: `${site.url}/next` });
  await expect(question(mozel).locator('.title')).toHaveText('Leave this page?');
  await answer(mozel, 'Leave');
  await expect.poll(address, { timeout: 15_000 }).toBe(`${site.url}/next`);
});
