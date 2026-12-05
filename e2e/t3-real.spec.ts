// Mozel against a real T3 Code (docs/decisions/0014-t3-code.md), never in a plain run: it starts real agent runs on
// the T3 it is pointed at. The other side is T3's own web client, paired with T3 beforehand, driven beside Mozel: every
// point of the sync is made on one side and looked for on the other. What it needs (nothing of it is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` (a one-time pairing link of T3's, `{ pairUrl }`) and
//                          `web-state.json` (the storage of a T3 web client already paired); runs are counted into
//                          `runs.log` there
//   MOZEL_T3_REAL_PROJECT  a scratch project T3 knows (its root), where every thread of this suite is made
//   MOZEL_T3_HOME          T3's home (default ~/.t3), whose `userdata/server-runtime.json` names the server
//   MOZEL_T3_REAL_MODEL    the model of every run (default claude-haiku-5-5, on T3's Claude instance)
//   MOZEL_T3_CLI           T3's command (for a thread made by another client than the web one)
//   MOZEL_SHOTS            pictures of both sides at each point
//   MOZEL_T3_REAL_THREAD   a thread of T3's made from Mozel before and waiting for its approval: taken up instead of a
//                          new one (each new one made from Mozel has T3 title it with its own text-generation model)
// A thread made in Mozel is titled by T3 itself (its text-generation model, as T3's own composer does). Threads of the
// suite are titled "Mozel test …" where Mozel or the suite names them; tidying (archive, project, sessions) is left to
// whoever ran it.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { mozelThreadId, t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const MODEL = process.env['MOZEL_T3_REAL_MODEL'] ?? 'claude-haiku-5-5';
const CLI = process.env['MOZEL_T3_CLI'] ?? '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
/** Each run's own file names: a scratch project kept between runs still holds the files of the runs before. */
const TAG = Date.now().toString(36);

test.skip(!DIR || !ROOT, 'needs a real T3 Code: MOZEL_T3_REAL_DIR and MOZEL_T3_REAL_PROJECT (docs/decisions/0014-t3-code.md)');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let base = '';
let env = '';
/** The thread made in Mozel (Mozel's id, `t3-<T3's id>`), and the one made by T3's command line. */
let a = '';
let b = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const line = async (id: string) => (await threads()).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> =>
  Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const titleOf = async (threadId: string): Promise<string | null> =>
  Object.values(((await bridge('state:get')) as { items: Record<string, { title: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.title ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const turns = () => conv().locator('.cv-turn');
const you = () => conv().locator('.cv-you-text');
const lastSaid = () => turns().last().locator('.cv-said').last();
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');

/** T3's own web client, on a thread. */
const webOn = async (id: string): Promise<void> => {
  // T3's own id (a thread of its command line is `mcp:<uuid>`), as its client names it in an address.
  await web.goto(`${base}/${env}/${encodeURIComponent(t3ThreadIdOf(id) ?? '')}`);
  await web.locator('[data-testid="composer-editor"]').first().waitFor({ timeout: 30_000 });
};
const webComposer = () => web.locator('[data-testid="composer-editor"]').first();
const webTimeline = () => web.getByRole('region', { name: 'Conversation' });
/** What T3's client shows, as its accessibility tree, kept beside the pictures (what a failure is read from). */
const dumpWeb = async (name: string): Promise<void> => {
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}-t3.aria.txt`), await web.locator('body').ariaSnapshot().catch(() => ''));
};
const webSend = async (words: string): Promise<void> => {
  await webComposer().click();
  await web.keyboard.type(words);
  await web.keyboard.press('Enter');
};
const approveInWeb = () => web.getByRole('button', { name: 'Approve', exact: true });
const stopInWeb = () => web.getByRole('button', { name: 'Stop generation' });

/** Each message that starts a run is counted, by where it was sent from (the leave for real runs has a number). */
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3.png`) });
  await dumpWeb(name);
};
/** Mozel's field: the words, then Return, as a person sends them. */
const send = async (words: string): Promise<void> => {
  await field().fill(words);
  await field().press('Enter');
};
/** The model of the run at work or the last one, as T3 reports it to Mozel (never taken from what was asked). */
const modelOfLastTurn = async (id: string): Promise<string | null> => {
  const thread = (await view(id))?.thread;
  return thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
};
const open = async (id: string): Promise<void> => {
  await row((await itemOf(id))!).click();
  await expect(conv()).toBeVisible();
};

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { host: string; port: number };
  base = `http://${runtime.host}:${runtime.port}`;
  env = ((await (await fetch(`${base}/.well-known/t3/environment`)).json()) as { environmentId: string }).environmentId;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME } });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: path.join(DIR, 'web-state.json') });
  web = await context.newPage();
  if (process.env['MOZEL_T3_REAL_THREAD']) a = mozelThreadId(process.env['MOZEL_T3_REAL_THREAD']);
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
});

test('paired from Settings with a link of T3’s own: connected, and the scratch project stands as a folder', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  await mozel.chrome.locator('.st-t3-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 20_000 });
  await shoot('01-paired');
  const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; groups: Array<{ name: string; root: string | null }> }> };
  const space = snap.spaces.find((one) => one.id === snap.activeSpaceId)!;
  await expect.poll(async () => (((await bridge('state:get')) as typeof snap).spaces.find((one) => one.id === space.id)!.groups.find((g) => g.root === ROOT)?.name ?? null), { timeout: 20_000 }).toBe('Mozel test');
});

test('a thread started in Mozel is T3’s: its message there, its approval in both, Allow in Mozel answers T3', async () => {
  const reuse = process.env['MOZEL_T3_REAL_THREAD'] ?? '';
  // (A thread taken up from a run before asked for the name of that run.)
  const file = reuse ? 'from-mozel.txt' : `from-mozel-${TAG}.txt`;
  if (reuse) a = mozelThreadId(reuse);
  else {
    const { taskId } = (await bridge('task:create', {
      prompt: `Create a new file named ${file} in the project folder containing exactly the word: hi. Use your file writing tool, not the shell. Then reply with only the word: done.`,
      presetId: 'claude',
      cwd: ROOT,
      isolation: 'local',
      start: { model: MODEL, access: 'supervised' },
    })) as { taskId: string };
    counted('mozel: launch (approval)');
    a = taskId;
  }
  await expect.poll(() => itemOf(a), { timeout: 20_000 }).not.toBe(null);
  await open(a);
  await webOn(a);
  // T3's own client shows the words Mozel sent, and the approval T3 asks.
  await expect(webTimeline()).toContainText(file, { timeout: 30_000 });
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(ask()).toContainText(file);
  await expect(approveInWeb()).toBeVisible({ timeout: 30_000 });
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  await expect.poll(async () => (await line(a))?.waiting).toBe(1);
  await shoot('02-approval-both');
  await ask().locator('button[data-choice="allow"]').click();
  // Answered in Mozel: gone from T3's client, the file written, the run done in both.
  await expect(approveInWeb()).toBeHidden({ timeout: 30_000 });
  await expect(ask()).toBeHidden();
  await idle(a);
  expect(readFileSync(path.join(ROOT, file), 'utf8').trim()).toBe('hi');
  await expect(lastSaid()).toHaveText(/done/i);
  await expect(webTimeline()).toContainText(/done/i);
  await expect(stopInWeb()).toBeHidden();
  // The title T3 gave the thread is the row's.
  const heading = await web.getByRole('navigation', { name: 'Thread breadcrumb' }).getByRole('heading').innerText();
  await expect.poll(() => titleOf(a), { timeout: 30_000 }).toBe(heading.trim());
  await shoot('03-allowed-in-mozel');
});

test('a message typed in T3’s client appears in Mozel; a long answer comes into Mozel part by part as T3’s client has it', async () => {
  await open(a);
  await webOn(a);
  const words = 'Write the whole numbers from 1 to 1000 in order, separated by single spaces, and nothing else.';
  // The answer's length as each side shows it, read every 100 ms until the run is over: Mozel shows each part T3's own
  // client shows (whether T3 sends an answer in parts is T3's and its agent's; both sides are read, never assumed).
  const run = /\b1 2 3(?: \d+)*/g;
  const longest = (text: string): number => Math.max(0, ...(text.match(run) ?? []).map((one) => one.length));
  const seenInMozel = new Set<number>();
  const seenInT3 = new Set<number>();
  // An earlier answer of the same kind may stand in T3's view already: only lengths beyond it are this answer's.
  const before = longest(await webTimeline().innerText().catch(() => ''));
  await webSend(words);
  counted('t3 web: message (long answer)');
  await expect(you().last()).toHaveText(words, { timeout: 30_000 });
  const end = Date.now() + RUN_MS;
  while (Date.now() < end) {
    const [mine, theirs] = await Promise.all([lastSaid().textContent().catch(() => ''), webTimeline().innerText().catch(() => '')]);
    if (longest(mine ?? '') > 0) seenInMozel.add(longest(mine ?? ''));
    if (longest(theirs) > before) seenInT3.add(longest(theirs));
    if ((await line(a))?.status === 'idle' && /\b1000\b/.test(mine ?? '')) break;
    await mozel.chrome.waitForTimeout(100);
  }
  console.log(`a long answer, the lengths seen while it came: Mozel ${[...seenInMozel].join(', ')}; T3's client ${[...seenInT3].join(', ')}`);
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  const mine = ((await lastSaid().textContent()) ?? '').trim();
  expect(mine.split(/\s+/).at(-1)).toBe('1000');
  expect(seenInMozel.size).toBeGreaterThanOrEqual(Math.min(seenInT3.size, 2));
  await expect(webTimeline()).toContainText('998 999 1000');
  await shoot('04-long-answer');
});

test('an approval answered in T3’s own client leaves Mozel at once', async () => {
  await open(a);
  await webOn(a);
  // Asking first (a thread taken up from T3's command line starts in T3's default, full access).
  await bridge('agent:configure', { threadId: a, access: 'supervised' });
  await expect.poll(async () => (await view(a))?.thread.access, { timeout: 20_000 }).toBe('supervised');
  await send(`Create a new file named from-t3-${TAG}.txt in the project folder containing exactly the word: ok. Use your file writing tool, not the shell. Then reply with only the word: done.`);
  counted('mozel: message (approval answered in T3)');
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(approveInWeb()).toBeVisible({ timeout: 30_000 });
  await approveInWeb().click();
  await expect(ask()).toBeHidden({ timeout: 30_000 });
  await idle(a);
  expect(readFileSync(path.join(ROOT, `from-t3-${TAG}.txt`), 'utf8').trim()).toBe('ok');
  await shoot('05-allowed-in-t3');
});

test('a question of the agent: answered in Mozel, T3 has the answer; answered in T3, Mozel’s card goes', async () => {
  await open(a);
  await webOn(a);
  await send('Use your AskUserQuestion tool to ask me one question: which colour I prefer, with exactly two options, Red and Blue. After I answer, reply with only the colour I chose.');
  counted('mozel: message (question answered in Mozel)');
  await expect(ask()).toHaveClass(/question/, { timeout: RUN_MS });
  await expect(ask().locator('.cv-option-label')).toHaveText(['Red', 'Blue']);
  await shoot('06-question-both');
  await ask().locator('.cv-option', { hasText: 'Blue' }).click();
  await idle(a);
  await expect(lastSaid()).toHaveText(/blue/i);
  await expect(webTimeline()).toContainText(/blue/i);
  await send('Use your AskUserQuestion tool to ask me one question: which fruit I prefer, with exactly two options, Apple and Pear. After I answer, reply with only the fruit I chose.');
  counted('mozel: message (question answered in T3)');
  await expect(ask()).toHaveClass(/question/, { timeout: RUN_MS });
  await dumpWeb('07-question-before');
  await expect(web.getByText('Pear', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await shoot('07-question-in-t3');
  await web.getByText('Pear', { exact: true }).first().click();
  const submit = web.getByRole('button', { name: /^(Submit|Send|Answer|Continue)/ });
  if (await submit.first().isVisible().catch(() => false)) await submit.first().click();
  await expect(ask()).toBeHidden({ timeout: 30_000 });
  await idle(a);
  await expect(lastSaid()).toHaveText(/pear/i);
});

test('a stop in Mozel stops T3’s run; a stop in T3’s client ends Mozel’s turn', async () => {
  await open(a);
  await webOn(a);
  // A run that is surely at work when the stop comes: a command that waits (T3 sends an answer's words whole, at its
  // end, so a long answer is over by the time its first words show). Full access for it, so that no approval stands
  // between; back to asking first at the end.
  await bridge('agent:configure', { threadId: a, access: 'full' });
  await expect.poll(async () => (await view(a))?.thread.access, { timeout: 20_000 }).toBe('full');
  // (Claude Code refuses a foreground `sleep` and runs it behind, which ends the turn's work at once: a ping waits.)
  const slow = 'Run this shell command in the foreground and wait for it to finish: ping -c 30 127.0.0.1. Then reply with only the word: pinged.';
  // The command at work, as T3 reports it to Mozel (a tool entry that runs), never the words of the message, which name
  // the command too (stopping on them could stop the run before it began).
  const pinging = async (): Promise<boolean> =>
    ((await view(a))?.thread.entries ?? []).some((entry) => entry.kind === 'tool' && (entry as { status?: string }).status === 'running' && JSON.stringify(entry).includes('ping -c 30'));
  await send(slow);
  counted('mozel: message (stopped in Mozel)');
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop', { timeout: RUN_MS });
  await expect(stopInWeb()).toBeVisible({ timeout: 30_000 });
  await expect.poll(pinging, { timeout: RUN_MS }).toBe(true);
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop');
  await conv().locator('.cv-send').click();
  await expect(turns().last().locator('.cv-foot')).toHaveClass(/interrupted/, { timeout: 60_000 });
  await expect(stopInWeb()).toBeHidden({ timeout: 30_000 });
  await shoot('08-stopped-in-mozel');
  await webSend('Now run the shell command ping -c 30 127.0.0.1 in the foreground, wait for it to finish, then reply with only the word: pinged.');
  counted('t3 web: message (stopped in T3)');
  await expect(stopInWeb()).toBeVisible({ timeout: RUN_MS });
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop', { timeout: 30_000 });
  await expect.poll(pinging, { timeout: RUN_MS }).toBe(true);
  await stopInWeb().click();
  await expect(turns().last().locator('.cv-foot')).toHaveClass(/interrupted/, { timeout: 60_000 });
  await idle(a);
  await shoot('09-stopped-in-t3');
  await bridge('agent:configure', { threadId: a, access: 'supervised' });
  await expect.poll(async () => (await view(a))?.thread.access, { timeout: 20_000 }).toBe('supervised');
});

test('a message sent while a run works waits in Mozel’s queue and runs next, in T3 too', async () => {
  await open(a);
  await webOn(a);
  const count = await turns().count();
  await send('Write the whole numbers from 1 to 600 in order, separated by single spaces, and nothing else.');
  counted('mozel: message (before the queued one)');
  await expect(conv().locator('.cv-send')).toHaveAttribute('data-does', 'stop', { timeout: RUN_MS });
  // As in T3's composer: while a run works, Return steers into it and ⌘Return queues the message as the next turn.
  await field().fill('Reply with only the word: queued.');
  await field().press('Meta+Enter');
  counted('mozel: message (queued)');
  await expect(conv().locator('.cv-queued')).toHaveCount(1, { timeout: 30_000 });
  await shoot('10-queued');
  await expect(conv().locator('.cv-queued')).toHaveCount(0, { timeout: RUN_MS });
  await expect.poll(async () => turns().count(), { timeout: RUN_MS }).toBe(count + 2);
  await idle(a);
  await expect(lastSaid()).toHaveText(/queued/i);
  await expect(webTimeline()).toContainText('Reply with only the word: queued.');
});

test('plan mode from Mozel: T3 plans, Mozel’s plan card builds it, the thread leaves plan mode in T3', async () => {
  await open(a);
  await webOn(a);
  await bridge('agent:configure', { threadId: a, plan: true });
  await expect.poll(async () => (await view(a))?.thread.plan, { timeout: 20_000 }).toBe(true);
  await send(`Plan how to add a file named plan-${TAG}.txt to the project folder containing the word: plan. Keep the plan to two short steps.`);
  counted('mozel: message (plan)');
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(ask()).toContainText(`plan-${TAG}.txt`);
  await shoot('11-plan-both');
  const ways = await ask().locator('button').allInnerTexts();
  console.log('plan card buttons:', JSON.stringify(ways));
  await ask().locator('button').filter({ hasText: /^(Build|Yes|Implement|Build it)/ }).first().click();
  counted('mozel: build (plan)');
  await expect.poll(async () => (await view(a))?.thread.plan, { timeout: 60_000 }).toBe(false);
  // Built in supervised mode, the write asks first: allowed here.
  await expect.poll(async () => existsSync(path.join(ROOT, `plan-${TAG}.txt`)) || (await ask().isVisible()), { timeout: RUN_MS }).toBe(true);
  if (await ask().isVisible()) await ask().locator('button[data-choice="allow"]').click();
  await idle(a);
  expect(readFileSync(path.join(ROOT, `plan-${TAG}.txt`), 'utf8').trim().toLowerCase()).toContain('plan');
  await shoot('12-plan-built');
});

test('a rename in Mozel shows in T3’s client; a rename in T3’s client shows on Mozel’s row', async () => {
  await open(a);
  await webOn(a);
  await bridge('item:rename', { itemId: (await itemOf(a))!, title: 'Mozel test renamed in Mozel' });
  await expect(web.getByText('Mozel test renamed in Mozel').first()).toBeVisible({ timeout: 30_000 });
  await web.getByRole('navigation', { name: 'Threads' }).getByRole('button', { name: /^Mozel test renamed in Mozel,/ }).dblclick();
  const input = web.getByRole('textbox', { name: 'Thread title' });
  await input.fill('Mozel test renamed in T3');
  await input.press('Enter');
  await expect.poll(() => titleOf(a), { timeout: 30_000 }).toBe('Mozel test renamed in T3');
  await shoot('13-renamed');
});

test('a thread made by another client of T3 (its command line) stands in the project in Mozel, with its answer', async () => {
  test.skip(!CLI, 'MOZEL_T3_CLI names T3’s command');
  const out = execFileSync(CLI, ['thread', 'start', '--base-dir', HOME, '--title', 'Mozel test from T3', '--provider', 'claudeAgent', '--model', MODEL, '--json', ROOT, 'Reply with only the word: hello.'], {
    env: { ...process.env, T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_OTEL_SDK_DISABLED: 'true' },
    encoding: 'utf8',
  });
  counted('t3 cli: thread start');
  const made = JSON.parse(out) as { threadId?: string; id?: string };
  // T3's command line names its threads `mcp:<uuid>`: Mozel's id of one is written by its own rule.
  b = mozelThreadId(made.threadId ?? made.id ?? '');
  await expect.poll(() => itemOf(b), { timeout: 30_000 }).not.toBe(null);
  expect(await titleOf(b)).toBe('Mozel test from T3');
  await open(b);
  await idle(b);
  expect(await modelOfLastTurn(b)).toBe(MODEL);
  await expect(lastSaid()).toHaveText(/hello/i);
  await shoot('14-made-in-t3');
});

test('a web page into a T3 thread: a picture of it reaches T3 as its attachment, and the agent reads it', async () => {
  const site = await startServer({ '/': '<!doctype html><title>Front</title><body style="margin:0;background:#d33"><h1 style="color:#fff">Front</h1></body>' });
  try {
    const { itemId: pageId } = (await bridge('item:open-url', { input: site.url, background: false })) as { itemId: string };
    await expect.poll(async () => ((await bridge('state:get')) as { items: Record<string, { title: string }> }).items[pageId]?.title).toBe('Front');
    const title = (await titleOf(a))!;
    const pickerPage = () => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
    const pickerUp = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html') && v.getVisible()));
    await mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"] .pane-tools .agent-tool').click();
    await expect.poll(pickerUp).toBe(true);
    await expect(pickerPage().locator('.pk-row .pk-t', { hasText: title })).toHaveCount(1);
    await pickerPage().locator('.pk-act[aria-label="Send a picture of the page"]').click();
    await pickerPage().locator('.pk-row', { has: pickerPage().locator('.pk-t', { hasText: title }) }).click();
    await expect.poll(pickerUp).toBe(false);
    await open(a);
    await expect(field()).toHaveValue(/A picture of Front/);
    await field().fill(`${await field().inputValue()} What is the background colour of the page in the picture? Reply with one word.`);
    await field().press('Enter');
    counted('mozel: message (picture from a page)');
    await webOn(a);
    await expect(webTimeline().locator('img').last()).toBeVisible({ timeout: 30_000 });
    await idle(a);
    await expect(lastSaid()).toHaveText(/red/i);
    await shoot('15-picture');
  } finally {
    await site.close();
  }
});

test('what T3’s chat shows of a thread: its model and its mode, changed in Mozel, are T3’s', async () => {
  await open(a);
  await webOn(a);
  await expect(web.getByRole('button', { name: /^Claude Haiku/ })).toBeVisible();
  // (A run before may have left it in another mode: asking first is where this begins.)
  await bridge('agent:configure', { threadId: a, access: 'supervised' });
  await expect(web.getByRole('button', { name: /^Permissions: Supervised/ })).toBeVisible({ timeout: 20_000 });
  // Changed in Mozel, followed live by T3's own client (not reloaded): T3 draws no permissions chip for full access.
  const chip = () => web.getByRole('button', { name: /^Permissions: / });
  await bridge('agent:configure', { threadId: a, access: 'full' });
  await expect.poll(async () => (await view(a))?.thread.access, { timeout: 20_000 }).toBe('full');
  await expect(chip()).toHaveCount(0, { timeout: 20_000 });
  await bridge('agent:configure', { threadId: a, access: 'accept-edits' });
  await expect(chip()).toHaveAccessibleName('Permissions: Auto-accept edits', { timeout: 20_000 });
  await bridge('agent:configure', { threadId: a, access: 'supervised' });
  await expect(chip()).toHaveAccessibleName('Permissions: Supervised', { timeout: 20_000 });
  await expect.poll(async () => (await view(a))?.thread.access, { timeout: 20_000 }).toBe('supervised');
  await shoot('16-mode');
});

test('an archive in T3’s client takes the row away; closing a row in Mozel settles the thread in T3', async () => {
  if (b) {
    await webOn(b);
    // The open thread's own menu (its title in the breadcrumb): several rows of the list may carry the same title.
    await web.getByRole('button', { name: /^Thread actions for / }).click();
    await web.getByRole('menuitem', { name: /Archive thread/ }).click();
    const confirm = web.getByRole('button', { name: /^Archive$/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await expect.poll(() => itemOf(b), { timeout: 30_000 }).toBe(null);
  }
  const itemId = (await itemOf(a))!;
  await bridge('item:close', { itemId });
  await expect.poll(() => itemOf(a), { timeout: 30_000 }).toBe(null);
  await expect.poll(async () => (await line(a))?.settled ?? null, { timeout: 30_000 }).not.toBe(null);
  await webOn(a);
  await shoot('17-settled');
  expect(mozel.errors()).toEqual([]);
});
