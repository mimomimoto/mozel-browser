// Mozel against a real Orca, never in a plain run: it starts real agent runs on the Orca it is
// pointed at. The other side is Orca's own window, driven beside Mozel over the DevTools port of an Orca started for the
// test (`--remote-debugging-port=0`; Orca's page only): every point of the sync is made on one side and looked for on the
// other. What it needs (nothing of it is ever printed):
//   MOZEL_ORCA_REAL_DIR      a private folder with `pair-mozel.json` (an access link of Orca's for this computer,
//                            `{ pairUrl }`, made in Orca with "This computer"); runs are counted into `runs.log` there
//   MOZEL_ORCA_REAL_PROJECT  a scratch repository Orca knows (its root), where every chat of this suite is made
//   MOZEL_ORCA_DATA          Orca's data folder (default ~/Library/Application Support/orca), with its `DevToolsActivePort`
//   MOZEL_ORCA_REAL_MODEL    the model of every run (default claude-haiku-5-5, on Orca's Claude agent)
//   MOZEL_SHOTS              pictures of both sides at each point
// Chats of the suite are titled "Mozel real test …" where Mozel names them; tidying (close, the project, the device's
// grant in Orca) is left to whoever ran it.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

const DIR = process.env['MOZEL_ORCA_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_ORCA_REAL_PROJECT'] ?? '';
const DATA = process.env['MOZEL_ORCA_DATA'] ?? path.join(os.homedir(), 'Library/Application Support/orca');
const MODEL = process.env['MOZEL_ORCA_REAL_MODEL'] ?? 'claude-haiku-5-5';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36);

test.skip(!DIR || !ROOT, 'needs a real Orca: MOZEL_ORCA_REAL_DIR and MOZEL_ORCA_REAL_PROJECT');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let orca: OrcaPage;
/** The chat made in Mozel (Mozel's id, `orca-<Orca's session id>`). */
let a = '';

/** Orca's own window, over the DevTools protocol: its renderer page only (nothing else of the desktop is touched). */
class OrcaPage {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, (message: Record<string, unknown>) => void>();
  async open(): Promise<void> {
    const port = readFileSync(path.join(DATA, 'DevToolsActivePort'), 'utf8').split('\n')[0]!.trim();
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
    const page = targets.find((one) => one.type === 'page' && one.url.includes('renderer/index.html'));
    if (!page) throw new Error('Orca’s renderer page was not found on its DevTools port');
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('DevTools socket'));
    });
    this.ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Record<string, unknown>;
      const id = message['id'];
      if (typeof id === 'number' && this.pending.has(id)) {
        this.pending.get(id)!(message);
        this.pending.delete(id);
      }
    };
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const result = res['result'] as Record<string, unknown> | undefined;
    if (result?.['exceptionDetails']) throw new Error(JSON.stringify(result['exceptionDetails']).slice(0, 400));
    return (result?.['result'] as Record<string, unknown> | undefined)?.['value'] as T;
  }
  /** What Orca's window shows, as text. */
  text(): Promise<string> {
    return this.evaluate<string>('document.body.innerText');
  }
  /** Words typed into Orca's own composer and sent with Return, as a person at Orca's window would. */
  async type(words: string): Promise<void> {
    const focused = await this.evaluate<string>(`(() => { const el = document.querySelector('.ProseMirror[contenteditable=true]'); if (!el) return 'none'; el.focus(); return 'ok'; })()`);
    if (focused !== 'ok') throw new Error('Orca’s composer was not found: is the chat shown in Orca’s window?');
    await this.send('Input.insertText', { text: words });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  /**
   * Orca's window on the chat whose row says these words: a dialog over its home put away (Escape, only while one is
   * open: Escape in a chat stops its run, which a run of this suite met), the row pressed.
   */
  async show(words: string): Promise<void> {
    if (await this.evaluate<boolean>(`Boolean(document.querySelector('[role=dialog], [role=alertdialog]'))`)) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
    const found = await this.evaluate<string>(`(() => { const all = [...document.querySelectorAll('div, li, [role=button], [role=treeitem]')]; const hit = all.filter((el) => el.innerText && el.innerText.includes(${JSON.stringify(words)})).sort((a, b) => a.innerText.length - b.innerText.length)[0]; if (!hit) return 'none'; const box = hit.getBoundingClientRect(); return JSON.stringify({ x: box.x + box.width / 2, y: box.y + box.height / 2 }); })()`);
    if (found === 'none') throw new Error(`Orca’s window has no row that says ${words}`);
    const { x, y } = JSON.parse(found) as { x: number; y: number };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async shot(file: string): Promise<void> {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const data = (res['result'] as Record<string, unknown> | undefined)?.['data'];
    if (typeof data === 'string') writeFileSync(file, Buffer.from(data, 'base64'));
  }
  close(): void {
    this.ws.close();
  }
}

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const line = async (id: string) => (await threads()).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const titleOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { title: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.title ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const turns = () => conv().locator('.cv-turn');
const you = () => conv().locator('.cv-you-text');
const lastSaid = () => turns().last().locator('.cv-said').last();
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');
const orcaShows = (words: RegExp) => expect.poll(() => orca.text(), { timeout: 60_000 }).toMatch(words);
const orcaNoLonger = (words: RegExp) => expect.poll(() => orca.text(), { timeout: 60_000 }).not.toMatch(words);
/** Each message that starts a run is counted, by where it was sent from (real runs are kept to a set number). */
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await orca.shot(path.join(SHOTS, `${name}-orca.png`));
  writeFileSync(path.join(SHOTS, `${name}-orca.txt`), await orca.text().catch(() => ''));
};
const send = async (words: string): Promise<void> => {
  await field().fill(words);
  await field().press('Enter');
};
/** The model of the run at work or the last one, as Orca reports it to Mozel (never taken from what was asked). */
const modelOfLastTurn = async (id: string): Promise<string | null> => {
  const thread = (await view(id))?.thread;
  return thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
};
const open = async (id: string): Promise<void> => {
  await row((await itemOf(id))!).click();
  await expect(conv()).toBeVisible();
};
/**
 * Orca's window on the chat: its row is matched by the title Orca gave the chat, which Mozel's row shows too (Orca names a
 * chat from its first message, in the message's language); waited for on both sides, since Orca names it a moment later.
 */
const showInOrca = async (id: string): Promise<void> => {
  let title = '';
  await expect.poll(async () => {
    title = (await titleOf(id)) ?? '';
    return title !== '' && (await orca.text()).includes(title) ? title : '';
  }, { timeout: 60_000 }).not.toBe('');
  await orca.show(title);
};

test.beforeAll(async () => {
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: DATA } });
  orca = new OrcaPage();
  await orca.open();
});

test.afterAll(async () => {
  orca?.close();
  await mozel?.close();
});

test('paired from Settings with an access link of Orca’s for this computer: connected, and the scratch repository stands as a folder', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through Orca"]').click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/Not paired yet/);
  await mozel.chrome.locator('.st-orca-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-orca-pair').click();
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText(/^Connected to Orca \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 30_000 });
  await expect(mozel.chrome.locator('.st-orca-scope[data-granted="true"]')).toHaveCount(1);
  await shoot('01-paired');
  await expect.poll(async () => (((await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; groups: Array<{ name: string; root: string | null }> }> }).spaces.flatMap((space) => space.groups).find((g) => g.root === ROOT)?.name ?? null), { timeout: 20_000 }).toBe(path.basename(ROOT));
});

test('a chat begun in Mozel is Orca’s, in the access chosen: its message there, its approval in both, Allow in Mozel answers Orca', async () => {
  const file = `from-mozel-${TAG}.txt`;
  const { taskId } = (await bridge('task:create', {
    prompt: `Create a new file named ${file} in the project folder containing exactly the word: hi. Use your file writing tool, not the shell. Then reply with only the word: done.`,
    presetId: 'claude',
    cwd: ROOT,
    isolation: 'local',
    start: { model: MODEL, access: 'supervised' },
  })) as { taskId: string };
  counted('mozel: launch (approval)');
  a = taskId;
  expect(a.startsWith('orca-')).toBe(true);
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  await open(a);
  await showInOrca(a);
  // Orca's own window shows the words Mozel sent, and the approval Orca asks; Mozel shows the same card.
  await orcaShows(/Use your file writing tool/);
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(ask()).toContainText(file);
  await orcaShows(/Allow for this session/);
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  await expect.poll(async () => (await line(a))?.waiting).toBe(1);
  // The chat's access is what Mozel asked, not Orca's default.
  expect((await view(a))?.thread.access).toBe('supervised');
  await shoot('02-approval-both');
  await ask().locator('button[data-choice="allow"]').click();
  // Answered in Mozel: gone from Orca's window, the file written, the run done in both.
  await expect(ask()).toBeHidden();
  await orcaNoLonger(/Allow for this session/);
  await idle(a);
  expect(readFileSync(path.join(ROOT, file), 'utf8').trim()).toBe('hi');
  await expect(lastSaid()).toHaveText(/done/i);
  await orcaShows(/You allowed/);
  await shoot('03-allowed-in-mozel');
});

test('a question asked by the agent is answered in Mozel with one of Orca’s options, and Orca’s window shows the answer', async () => {
  await open(a);
  await send('Use your AskUserQuestion tool to ask me one question: "Which color do you prefer?" with the options Red and Blue. Then reply with only the color I chose.');
  counted('mozel: message (question)');
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(ask().locator('.cv-option-label')).toHaveText(['Red', 'Blue']);
  await showInOrca(a);
  await orcaShows(/Red/);
  await shoot('04-question-both');
  await ask().locator('.cv-option', { hasText: /^Blue/ }).click();
  await expect(ask()).toBeHidden();
  await idle(a);
  await expect(lastSaid()).toHaveText(/blue/i);
  await orcaShows(/blue/i);
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  await shoot('05-question-answered');
});

test('a message typed in Orca’s own window appears in Mozel, and its answer with it', async () => {
  await open(a);
  await showInOrca(a);
  const before = await you().count();
  await orca.type('Reply with the single word orange, in English.');
  counted('orca window: message (typed)');
  await expect(you()).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(you().last()).toHaveText('Reply with the single word orange, in English.');
  await idle(a);
  await expect(lastSaid()).toHaveText(/orange/i);
  await shoot('06-typed-in-orca');
});

test('a long answer is stopped from Mozel: the turn is interrupted in both', async () => {
  await open(a);
  await showInOrca(a);
  await send('Write a 6000-word story about a lighthouse keeper. Plain prose, no tools.');
  counted('mozel: message (stop)');
  await expect.poll(async () => (await line(a))?.status, { timeout: 60_000 }).toBe('working');
  // A few words of the answer first, so the stop meets a run with something said.
  await expect.poll(async () => ((await view(a))?.thread.entries.filter((e) => e.kind === 'text').at(-1) as { text?: string } | undefined)?.text?.length ?? 0, { timeout: 60_000 }).toBeGreaterThan(20);
  await conv().locator('.cv-send').click();
  await expect.poll(async () => (await view(a))?.thread.turns.at(-1)?.status, { timeout: 60_000 }).toBe('interrupted');
  await idle(a);
  await shoot('07-stopped');
});

test('a rename in Mozel shows in Orca; a close in Mozel takes the chat out of both lists', async () => {
  await open(a);
  const name = `Mozel real test ${TAG}`;
  await bridge('item:rename', { itemId: (await itemOf(a))!, title: name });
  await expect.poll(() => titleOf(a), { timeout: 20_000 }).toBe(name);
  // By the whole title: the tag alone is also in the file the first test wrote, which Orca's file tree shows.
  await orcaShows(new RegExp(name));
  await shoot('08-renamed');
  await bridge('t3:thread', { itemId: (await itemOf(a))!, action: 'archive' });
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).toBe(null);
  await orcaNoLonger(new RegExp(name));
  await shoot('09-closed');
  if (SHOTS) writeFileSync(path.join(SHOTS, 'runs.txt'), existsSync(path.join(DIR, 'runs.log')) ? readFileSync(path.join(DIR, 'runs.log'), 'utf8') : '');
});
