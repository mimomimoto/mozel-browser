// A board's own conversation against a real T3 Code, never in a plain run: it starts real agent runs on the T3 it is
// pointed at (Claude Haiku, each counted into runs.log). One brainstorm: two notes and a box drawn by hand, the AI asked
// to structure them and draw; its board-ops block lands on the board (shapes added), and T3's own web client shows the
// thread under the board's title. Then the hand-off: the board's readings as the first message of a new thread in the
// run's own scratch project (a second run), whose answer names what the board holds. At the end every thread the run
// made is archived from T3's client. What it needs (nothing of it is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` ({ pairUrl }) and `web-state.json` (a paired T3 web client)
//   MOZEL_T3_REAL_PROJECT  the run's own project folder, as T3 knows it
//   MOZEL_T3_HOME          T3's home (default ~/.t3)
//   MOZEL_T3_REAL_MODEL    the model of every run (default claude-haiku-5-5, on T3's Claude instance)
//   MOZEL_SHOTS            pictures of both sides at each point
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { BOARD_CHAT_INSTRUCTIONS } from '../src/shared/board-ai.ts';
import { parseBoard, type Board, type BoardShape } from '../src/shared/board.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const MODEL = process.env['MOZEL_T3_REAL_MODEL'] ?? 'claude-haiku-5-5';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
const STAMP = new Date().toISOString().slice(11, 16).replace(':', '');
const HANDOFF_TITLE = `Mozel test board handoff ${STAMP}`;

test.skip(!DIR || !ROOT, 'needs a real T3 Code: MOZEL_T3_REAL_DIR and MOZEL_T3_REAL_PROJECT');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let base = '';
let env = '';
let boardTab = '';
let boardName = '';
let file = '';
/** Mozel's ids (`t3-<T3's id>`) of the threads this run made, with the titles T3 shows them under. */
const made: Array<{ id: string; title: string }> = [];

/** A board's tab (a tab kind of its own). */
type Editor = { id: string; kind: string; title: string; path: string; threadId?: string; boardChat?: { threadId: string; open: boolean; about: string; path: string; drawn?: string[] } | null };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const items = async (): Promise<Record<string, Editor>> => ((await bridge('state:get')) as { items: Record<string, Editor> }).items;
const item = async (itemId: string): Promise<Editor | undefined> => (await items())[itemId];
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const line = async (id: string) => (await threads()).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');
const modelOfLastTurn = async (id: string): Promise<string | null> => {
  const thread = (await view(id))?.thread;
  return thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
};
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);
const pane = () => mozel.chrome.locator('.pane[data-kind="board"]');
const panel = () => pane().locator('.pchat:not([hidden])');
const field = () => panel().locator('.cv-input');
const boardView = () => mozel.chrome.locator('.board .board-view');
const kept = async (): Promise<Board> => parseBoard(await readFile(file, 'utf8')).board;
const shapes = async (): Promise<BoardShape[]> => (await kept()).items.filter((one): one is BoardShape => one.kind !== 'arrow');
const at = async (x: number, y: number): Promise<{ x: number; y: number }> => {
  const box = (await boardView().boundingBox())!;
  const pan = await mozel.chrome.evaluate(() => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.board-world')!).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  return { x: box.x + pan.x + x * pan.zoom, y: box.y + pan.y + y * pan.zoom };
};
const drag = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
  const { mouse } = mozel.chrome;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
  await mouse.move(to.x, to.y, { steps: 3 });
  await mouse.up();
};
const note = async (x: number, y: number, words: string): Promise<void> => {
  const { chrome } = mozel;
  const place = await at(x, y);
  await chrome.mouse.dblclick(place.x, place.y);
  await expect(chrome.locator('.board-shape.k-note.editing .board-text')).toBeFocused();
  await chrome.keyboard.type(words);
  await chrome.keyboard.press('Escape');
};

// ----- T3's own web client -----
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nav = () => web.getByRole('navigation', { name: 'Threads' });
const webRow = (title: string): Locator => nav().getByRole('button', { name: new RegExp(`^${escapeRe(title)},`) }).first();
const webOn = async (id: string): Promise<void> => {
  await web.goto(`${base}/${env}/${encodeURIComponent(t3ThreadIdOf(id) ?? '')}`);
  await web.locator('[data-testid="composer-editor"]').first().waitFor({ timeout: 30_000 });
};
const webTimeline = () => web.getByRole('region', { name: 'Conversation' });
const webHeading = async (): Promise<string> => (await web.getByRole('navigation', { name: 'Thread breadcrumb' }).getByRole('heading').innerText()).trim();
const webShow = async (title: string): Promise<Locator> => {
  if (await webRow(title).isVisible().catch(() => false)) return webRow(title);
  let unfolded = false;
  for (const shelf of await nav().getByRole('button', { name: /^(Snoozed|Settled|Working) \d+/ }).all())
    if ((await shelf.getAttribute('aria-expanded')) === 'false') {
      await shelf.click();
      unfolded = true;
    }
  if (unfolded) await web.waitForTimeout(800);
  await webRow(title).waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
  return webRow(title);
};
const webMenu = async (title: string): Promise<Locator> => {
  await web.keyboard.press('Escape');
  const menu = web.getByRole('menu', { name: 'Context menu' });
  for (let tries = 0; tries < 2 && !(await menu.isVisible().catch(() => false)); tries += 1) {
    const target = await webShow(title);
    if (!(await target.isVisible().catch(() => false))) break;
    await target.scrollIntoViewIfNeeded().catch(() => undefined);
    await target.click({ button: 'right', timeout: 5_000 }).catch(() => undefined);
    await menu.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
  }
  await expect(menu).toBeVisible();
  return menu;
};
const webMenuPress = async (title: string, name: RegExp): Promise<void> => {
  const menu = await webMenu(title);
  await menu.getByRole('menuitem', { name }).first().click();
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3.png`) });
  writeFileSync(path.join(SHOTS, `${name}-t3.aria.txt`), await web.locator('body').ariaSnapshot().catch(() => ''));
};

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { host: string; port: number };
  base = `http://${runtime.host}:${runtime.port}`;
  env = ((await (await fetch(`${base}/.well-known/t3/environment`)).json()) as { environmentId: string }).environmentId;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true, pageChat: { presetId: 'claude', model: MODEL } });
  await bridge('t3:pair', { link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 20_000 }).toBe('connected');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: path.join(DIR, 'web-state.json') });
  web = await context.newPage();
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
});

test('a brainstorm on a real T3: the board goes with the question, the AI draws on it (Haiku ran), T3’s client shows the thread under the board’s title', async () => {
  await menuCommand(mozel, 'New Board');
  await expect(boardView()).toBeVisible();
  const editor = Object.values(await items()).find((one) => one.kind === 'board')!;
  boardTab = editor.id;
  boardName = path.basename(editor.path).replace(/\.board$/, '');
  file = editor.path;
  // Two notes and a box, by hand.
  await note(-300, -200, 'Users: who is it for?');
  await note(-60, -200, 'Pricing');
  await mozel.chrome.locator('.board-tool[title="Box"]').click();
  await drag(await at(-300, 40), await at(-140, 120));
  await expect(mozel.chrome.locator('.board-shape.editing .board-text')).toBeFocused();
  await mozel.chrome.keyboard.type('Launch');
  await mozel.chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).map((one) => one.text).sort()).toEqual(['Launch', 'Pricing', 'Users: who is it for?']);
  const before = (await shapes()).length;
  await pane().locator('.board-talk-tool').click();
  await expect(field()).toBeVisible();
  const chat = (await item(boardTab))!.boardChat!;
  made.push({ id: chat.threadId, title: boardName });
  expect(chat.threadId).toMatch(/^t3-/);
  // Idle in T3 until the message: the thread stands in T3's list under the board's title.
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  await expect(webRow(boardName)).toBeVisible({ timeout: 30_000 });
  expect((await line(chat.threadId))?.status).toBe('idle');
  await shoot('board-01-open');
  await field().fill('Give these three a structure: group what belongs together under one heading, add the one step that is missing, and draw it on the board.');
  await field().press('Enter');
  counted(`mozel: board brainstorm (${MODEL})`);
  await webOn(chat.threadId);
  await expect(webTimeline()).toContainText('Give these three a structure', { timeout: 30_000 });
  await idle(chat.threadId);
  expect(await modelOfLastTurn(chat.threadId)).toBe(MODEL);
  const said = (await view(chat.threadId))?.thread.entries.find((entry) => entry.kind === 'user');
  expect(said && 'text' in said ? said.text : '').toContain(BOARD_CHAT_INSTRUCTIONS);
  expect(said && 'text' in said ? said.text : '').toContain('Pricing');
  // The AI drew: the answer holds a board-ops block (folded in the panel), and the board gained shapes.
  await expect(panel().locator('.cv-board-ops')).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(async () => (await shapes()).length, { timeout: 20_000 }).toBeGreaterThan(before);
  await expect.poll(async () => (await item(boardTab))!.boardChat!.drawn?.length ?? 0).toBe(1);
  console.log('shapes after the drawing:', JSON.stringify((await shapes()).map((one) => [one.kind, one.text])));
  console.log('arrows after the drawing:', (await kept()).items.filter((one) => one.kind === 'arrow').length);
  expect(await webHeading()).toBe(boardName);
  await expect(webTimeline()).toContainText('board-ops');
  await shoot('board-02-drawn');
});

test('the hand-off: the board’s readings begin a thread in the run’s own project (Haiku ran), whose answer names what the board holds', async () => {
  // The ✦ of the board's bar, its start row: the New Task card with the board in it; its words are what the thread begins with.
  await pane().locator('.agent-tool').click();
  const picker = mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
  await expect(picker.locator('.pk-card')).toBeVisible();
  await expect(picker.locator('.pk-foot')).toHaveText('Start a conversation about this board');
  await picker.locator('.pk-foot').click();
  const prompt = mozel.chrome.locator('.task-prompt');
  await expect(prompt).toBeVisible();
  await expect.poll(() => prompt.inputValue()).toContain(`Brainstorm from the board “${boardName}”`);
  const words = await prompt.inputValue();
  await shoot('board-03-handoff-card');
  await mozel.chrome.keyboard.press('Escape');
  // Started in the scratch project with a title of its own (the card's own Start would do the same; here the title is the run's).
  const { taskId } = (await bridge('task:create', { prompt: `${words}\nReply with only the words of the notes and boxes on the board, one to a line, nothing else.`, presetId: 'claude', cwd: ROOT, isolation: 'local', title: HANDOFF_TITLE, start: { model: MODEL, access: 'supervised' } })) as { taskId: string };
  counted(`mozel: board hand-off (${MODEL})`);
  made.push({ id: taskId, title: HANDOFF_TITLE });
  await expect.poll(async () => Object.values(await items()).some((one) => one.threadId === taskId), { timeout: 20_000 }).toBe(true);
  await webOn(taskId);
  await expect(webTimeline()).toContainText('Brainstorm from the board', { timeout: 30_000 });
  await idle(taskId);
  expect(await modelOfLastTurn(taskId)).toBe(MODEL);
  const answer = (await view(taskId))?.thread.entries.filter((entry) => entry.kind === 'text').map((entry) => ('text' in entry ? entry.text : '')).join('\n') ?? '';
  console.log('hand-off answer:', JSON.stringify(answer.slice(0, 400)));
  expect(answer).toMatch(/Pricing/i);
  expect(answer).toMatch(/Launch/i);
  expect(await webHeading()).toBe(HANDOFF_TITLE);
  await shoot('board-04-handoff');
});

test('at the end: every thread the run made is archived from T3’s client', async () => {
  await bridge('item:close', { itemId: boardTab });
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  for (const { title } of made) {
    await webMenuPress(title, /^Archive thread$/);
    const confirm = web.getByRole('button', { name: /^Archive$/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await expect(webRow(title)).toHaveCount(0, { timeout: 20_000 });
  }
  await shoot('board-05-end');
  writeFileSync(path.join(DIR, 'threads.json'), JSON.stringify(made.map(({ id }) => t3ThreadIdOf(id))), { mode: 0o600 });
  expect(mozel.errors()).toEqual([]);
});
