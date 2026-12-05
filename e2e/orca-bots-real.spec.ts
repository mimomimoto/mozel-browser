// Orca's bots through Mozel against a real Orca, never in a plain run: it starts real agent runs on
// the Orca it is pointed at (Claude Haiku, read back from what Orca reports). The other side is Orca's own window, driven
// and photographed over the DevTools port of an Orca started for the test (`--remote-debugging-port=0`; Orca's page only).
// Every point is made on one side and looked for on the other. What it needs (nothing of it is ever printed):
//   MOZEL_ORCA_REAL_DIR      a private folder with `pair-mozel.json` (an access link of Orca's for this computer,
//                            `{ pairUrl }`); each run Mozel or Orca starts is counted into `runs.log` there
//   MOZEL_ORCA_REAL_PROJECT  a scratch repository Orca knows (its root): its worktree is handed to the bot
//   MOZEL_ORCA_DATA          Orca's data folder (default ~/Library/Application Support/orca), with its `DevToolsActivePort`
//   MOZEL_ORCA_REAL_MODEL    the model of the bot (default claude-haiku-5-5, on Orca's Claude agent)
//   MOZEL_SHOTS              pictures of both sides at each point
// No trigger is made (each reaches Slack, Linear, GitHub or a cloud), Look around stays off (a look reads with the user's
// own GitHub tools), and the bot, its group and its schedule are deleted at the end. The device's grant in Orca and the
// scratch repository are left to whoever ran it.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';
import type { AgentView } from '../src/shared/ipc.ts';

const DIR = process.env['MOZEL_ORCA_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_ORCA_REAL_PROJECT'] ?? '';
const DATA = process.env['MOZEL_ORCA_DATA'] ?? path.join(os.homedir(), 'Library/Application Support/orca');
const MODEL = process.env['MOZEL_ORCA_REAL_MODEL'] ?? 'claude-haiku-5-5';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36).slice(-5);
const NAME = `Mozel bot ${TAG}`;

test.skip(!DIR || !ROOT, 'needs a real Orca: MOZEL_ORCA_REAL_DIR and MOZEL_ORCA_REAL_PROJECT');
test.describe.configure({ mode: 'serial', timeout: 10 * 60_000 });

let mozel: App;
let orca: OrcaPage;
let botId = '';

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
  /** A press on the smallest part of Orca's window that says these words (a dialog over it put away first). */
  async press(words: string): Promise<void> {
    if (await this.evaluate<boolean>(`Boolean(document.querySelector('[role=dialog], [role=alertdialog]'))`)) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
    const found = await this.evaluate<string>(`(() => { const all = [...document.querySelectorAll('button, [role=button], [role=treeitem], a, li, div')]; const hit = all.filter((el) => el.innerText && el.innerText.includes(${JSON.stringify(words)}) && el.getBoundingClientRect().width > 0).sort((a, b) => a.innerText.length - b.innerText.length)[0]; if (!hit) return 'none'; const box = hit.getBoundingClientRect(); return JSON.stringify({ x: box.x + box.width / 2, y: box.y + box.height / 2 }); })()`);
    if (found === 'none') throw new Error(`Orca’s window has nothing that says ${words}`);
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
const right = () => mozel.chrome.locator('.sidebar-right .list');
const botRow = () => right().locator(`.item.obt-bot[data-bot="${botId}"]`);
const page = () => mozel.chrome.locator('.obt');
/** The bot's Settings page, by its row's ⚙ (the row itself opens its Home Chat). */
const openPage = async (): Promise<void> => {
  await botRow().hover();
  await botRow().locator('.obt-gear').click();
  await expect(page().locator('.obt-settings-head')).toBeVisible();
};
const shelf = (name: string) => page().locator(`.obt-shelf[data-shelf="${name}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const orcaShows = (words: RegExp, timeout = 60_000) => expect.poll(() => orca.text(), { timeout }).toMatch(words);
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} bots-real: ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await orca.shot(path.join(SHOTS, `${name}-orca.png`));
  writeFileSync(path.join(SHOTS, `${name}-orca.txt`), await orca.text().catch(() => ''));
};
/** The bot as Orca's own runtime lists it, through Mozel's link (what Orca answers, not what Mozel drew). */
const orcaBot = async (): Promise<Record<string, unknown> | null> => (((await bridge('orca-bots:view')) as { bots: Array<Record<string, unknown>> }).bots.find((one) => one['id'] === botId) ?? null);
/** The bot's home folder in Orca's own bots folder (Orca writes it; read only). */
const homeFile = (name: string): string => {
  const file = path.join(os.homedir(), '.orca', 'bots', typeof botRecord?.['folder'] === 'string' ? botRecord['folder'] : '', name);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
let botRecord: Record<string, unknown> | null = null;
/** Allows each approval the bot's chat asks in Mozel's conversation (its `orca` commands), until `done` says so. */
const allowUntil = async (done: () => Promise<boolean>, ms = RUN_MS): Promise<number> => {
  const until = Date.now() + ms;
  let allowed = 0;
  while (Date.now() < until) {
    if (await done()) return allowed;
    const button = conv().locator('.cv-ask button[data-choice="allow"]');
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => undefined);
      allowed += 1;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('waited in vain');
};

test.beforeAll(async () => {
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: DATA, ...(process.env['MOZEL_ORCA_FRAMES'] ? { MOZEL_ORCA_FRAMES: process.env['MOZEL_ORCA_FRAMES'] } : {}) } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  orca = new OrcaPage();
  await orca.open();
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 30_000 }).toBe('connected');
});

test.afterAll(async () => {
  orca?.close();
  await mozel?.close();
});

test('New bot in Mozel makes a bot in Orca (Haiku, Ask first, Look around off); Orca’s window lists it; its first-run turn runs on Haiku', async () => {
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  await page().locator('.obt-new-name').fill(NAME);
  await expect(page().locator('.obt-new-model option[value="claude-haiku-5-5"]')).toHaveCount(1, { timeout: 60_000 });
  await page().locator('.obt-new-model').selectOption(MODEL);
  await page().locator('.obt-create').click();
  counted('mozel: bots.create (its first-run kickoff turn)');
  await expect(page().locator('.obt-title')).toHaveText(new RegExp(`^${NAME}`), { timeout: 60_000 });
  await expect.poll(async () => ((await bridge('orca-bots:view')) as { bots: Array<{ id: string; name: string }> }).bots.find((one) => one.name === NAME)?.id ?? '', { timeout: 30_000 }).not.toBe('');
  botId = ((await bridge('orca-bots:view')) as { bots: Array<{ id: string; name: string }> }).bots.find((one) => one.name === NAME)!.id;
  botRecord = await orcaBot();
  expect([botRecord?.['model'], botRecord?.['access'], (botRecord?.['lookAround'] as { on: boolean }).on]).toEqual([MODEL, 'ask', false]);
  await expect(page().locator('.obt-where')).toHaveText(new RegExp(`Claude · Haiku 5\\.5 · Ask first$`));
  await orcaShows(new RegExp(NAME));
  // The first-run turn ends (its words on the bot's row), and Orca reports the model it ran.
  await expect(botRow().locator('.item-line-text')).not.toHaveText(/^(Getting set up)?$/, { timeout: RUN_MS });
  await page().locator('.obt-open-chat').click();
  await expect(conv()).toBeVisible();
  await expect.poll(async () => {
    const view = (await bridge('agent:view', { threadId: `orca-${String(botRecord?.['homeSessionId'] ?? (await orcaBot())?.['homeSessionId'])}` })) as AgentView | null;
    return view?.thread.turns.at(-1)?.model ?? view?.thread.model ?? null;
  }, { timeout: 60_000 }).toBe(MODEL);
  await orca.press(NAME).catch(() => undefined);
  await shoot('b01-made');
});

test('asked from Mozel, the bot makes an item that needs you (its commands allowed in Mozel’s conversation); Needs you in both windows', async () => {
  // Its first-run turn ends first (its Home Chat at rest in Orca's chat tree), its approvals allowed here.
  await allowUntil(async () => (((await orcaBot())?.['chats'] as Array<{ live: string }> | undefined) ?? []).every((chat) => chat.live !== 'replying'), RUN_MS);
  // Its row opens its Home Chat: the words go from the conversation's own field.
  await botRow().click();
  await conv().locator('.cv-input').fill('For a test of my client: with your Orca CLI, add one item titled "Pick a colour" and set it to needs-you, asking me "Which colour should the test use?" with the two quick-reply options Red and Blue. Do nothing else, then reply with the single word done.');
  await conv().locator('.cv-input').press('Enter');
  counted('mozel: ask (an item that needs you)');
  await expect(conv()).toBeVisible();
  const allowed = await allowUntil(async () => ((await orcaBot())?.['needsYou'] as number) > 0);
  counted(`mozel: ${allowed} of its commands allowed in Mozel's conversation`);
  await expect(botRow().locator('.obt-needs')).toHaveText('1', { timeout: 30_000 });
  await orcaShows(/Pick a colour/);
  await shoot('b02-needs-you');
  // Let the turn end (its last approvals allowed) before the answer.
  await allowUntil(async () => (((await orcaBot())?.['chats'] as Array<{ origin: string; live: string }> | undefined) ?? []).every((chat) => chat.live !== 'replying'), 180_000);
});

test('the reply Blue from Mozel’s page reaches Orca: the item moves on and Orca mails it to the bot', async () => {
  await openPage();
  await shelf('Needs you').locator('.obt-item-row').click();
  await expect(shelf('Needs you').locator('.obt-reply')).toHaveText(['Red', 'Blue']);
  await shoot('b03-question');
  await shelf('Needs you').locator('.obt-reply', { hasText: /^Blue$/ }).click();
  counted('mozel: the item answered Blue (Orca mails the bot: a turn)');
  await expect.poll(async () => (await orcaBot())?.['needsYou'], { timeout: 60_000 }).toBe(0);
  await expect(shelf('Needs you')).toHaveCount(0);
  await orcaShows(/Blue/);
  await shoot('b04-answered');
});

test('memory and a schedule changed in Mozel are Orca’s: the fact in its MEMORY.md, the schedule in its automations; run once, then deleted', async () => {
  const memory = shelf('Memory');
  await memory.locator('.obt-fact-add').fill(`The test colour is blue ${TAG}`);
  await memory.locator('.obt-fact-add').press('Enter');
  await expect(memory.locator('.obt-fact-text', { hasText: `The test colour is blue ${TAG}` })).toHaveCount(1);
  await expect.poll(() => homeFile('MEMORY.md'), { timeout: 20_000 }).toContain(`The test colour is blue ${TAG}`);
  await shelf('Schedules').locator('.obt-add-schedule').click();
  await shelf('Schedules').locator('.obt-s-name').fill(`Mozel schedule ${TAG}`);
  await shelf('Schedules').locator('.obt-s-prompt').fill('Reply with the single word ok.');
  await shelf('Schedules').locator('.obt-s-save').click();
  await expect(shelf('Schedules').locator('.obt-schedule .obt-row-title')).toHaveText(`Mozel schedule ${TAG}`, { timeout: 30_000 });
  await expect(shelf('Schedules').locator('.obt-schedule .obt-row-line')).toHaveText(/^Weekdays at 09:00 · next /);
  await orca.press(NAME).catch(() => undefined);
  await shoot('b05-memory-schedule');
  await shelf('Schedules').locator('.obt-run-now').click();
  counted('mozel: Run Now of the schedule (a new chat)');
  await expect(shelf('Chats').locator('.obt-chat-row')).toHaveCount(2, { timeout: 60_000 });
  await shelf('Schedules').locator('.obt-sched-delete').click();
  await expect(shelf('Schedules').locator('.obt-schedule')).toHaveCount(0, { timeout: 30_000 });
});

test('words typed in Orca’s own window into the bot’s Home Chat appear in Mozel’s conversation, with its answer', async () => {
  await page().locator('.obt-open-chat').click();
  await expect(conv()).toBeVisible();
  // Orca's window on the bot's Home Chat: its row under the bot in Orca's sidebar, pressed until Orca's composer is there.
  await expect.poll(async () => {
    await orca.press('Home Chat').catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 800));
    return orca.evaluate<boolean>(`Boolean(document.querySelector('.ProseMirror[contenteditable=true]'))`);
  }, { timeout: 30_000 }).toBe(true);
  await orca.type('Reply with the single word orange.');
  counted('orca window: typed in the Home Chat');
  // Orca queues it behind a turn at work (the bot's own, which may ask to run its commands: allowed here, in Mozel).
  await allowUntil(async () => ((await conv().locator('.cv-you-text').last().textContent()) ?? '').trim() === 'Reply with the single word orange.');
  await expect(conv().locator('.cv-said').last()).toContainText(/orange/i, { timeout: RUN_MS });
  await shoot('b06-typed-in-orca');
});

test('tidy up from Mozel runs in Orca and says what it did; a group of the bot answers in its room; the worktree handed over', async () => {
  await openPage();
  await shelf('Memory').locator('.obt-tidy-now').click();
  counted('mozel: Tidy Now (a tidy-up run)');
  await expect(shelf('Memory').locator('.obt-tidy .obt-line')).toHaveText('Tidying up now…', { timeout: 60_000 });
  await expect(shelf('Memory').locator('.obt-tidy .obt-line')).not.toHaveText('Tidying up now…', { timeout: RUN_MS });
  await shoot('b07-tidy');
  const undo = shelf('Memory').locator('.obt-tidy-undo');
  if (await undo.isVisible()) {
    await undo.click();
    await expect(shelf('Memory').locator('.obt-tidy .obt-line')).toHaveText(/undone/, { timeout: 30_000 });
  }
  await right().locator('.kind-rule[data-host="orca"][data-kind="teams"] > .kind-plus').click();
  await page().locator('.obt-new-name').fill(`Mozel group ${TAG}`);
  await page().locator('.obt-pick-face').first().click();
  await page().locator('.obt-create-group').click();
  await expect(page().locator('.obt-title')).toHaveText(`Mozel group ${TAG}`, { timeout: 30_000 });
  await page().locator('.obt-field').fill('Reply with the single word hi.');
  await page().locator('.obt-group-post').click();
  counted('mozel: a group message (one member turn)');
  await expect(page().locator('.obt-said.bot .obt-said-text').last()).toHaveText(/hi/i, { timeout: RUN_MS });
  await orcaShows(new RegExp(`Mozel group ${TAG}`));
  await shoot('b08-group');
  await page().locator('.obt-group-delete').click();
  await expect(page()).toBeHidden({ timeout: 30_000 });
  await expect(right().locator('.item.obt-group-row')).toHaveCount(0, { timeout: 30_000 });
  await openPage();
  const pick = shelf('Take over').locator('.obt-hand-pick');
  await pick.selectOption({ label: path.basename(ROOT) }).catch(async () => pick.selectOption({ index: 0 }));
  await shelf('Take over').locator('.obt-hand-goal').fill('Only reply with the single word taken; do nothing else.');
  await shelf('Take over').locator('.obt-hand-go').click();
  counted('mozel: hand-over (the bot answers in its Home Chat)');
  await expect(conv()).toBeVisible({ timeout: 60_000 });
  await expect(conv().locator('.cv-said').last()).toContainText(/taken/i, { timeout: RUN_MS });
  await shoot('b09-take-over');
});

test('Delete Everything from Mozel takes the bot out of Orca', async () => {
  // (The bot's ⚙ opens its page.)
  await openPage();
  await page().locator('.obt-delete').click();
  await expect(question(mozel)).toContainText(`Delete “${NAME}” in Orca?`);
  await answer(mozel, 'Delete Everything');
  await expect.poll(() => orcaBot(), { timeout: 60_000 }).toBeNull();
  await expect.poll(() => orca.text(), { timeout: 60_000 }).not.toMatch(new RegExp(NAME));
  await shoot('b11-deleted');
});
