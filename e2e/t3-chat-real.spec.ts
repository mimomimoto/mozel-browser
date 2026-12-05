// The conversation screen as T3 Code draws it, against a real T3 Code, never in a plain run: it starts real agent runs.
// T3's own web client, paired beforehand, is driven beside Mozel, and both are photographed at the same moments (light
// and dark) so that the elements can be set side by side: your message and its heading, the work under "Worked for
// Ns", a turn's changes, the approval's slider beside T3's Approve, the question's circles and numbers beside T3's
// radios, the model and permissions chips, the minimap. What it needs:
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` ({ pairUrl }) and `web-state.json` (a paired web client)
//   MOZEL_T3_REAL_PROJECT  a scratch project T3 knows (its root), and MOZEL_T3_REAL_PROJECT_ID its id (for the CLI)
//   MOZEL_T3_CLI           T3's command (every thread is made by it, with a title: T3 titles the rest with another model)
//   MOZEL_T3_HOME          T3's home (default ~/.t3); MOZEL_T3_REAL_MODEL the model (default claude-haiku-5-5)
//   MOZEL_SHOTS            where the pictures go
// Runs are counted into `runs.log` in MOZEL_T3_REAL_DIR. Tidying (archive, the project, the sessions) is the runner's.
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { mozelThreadId, t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const PROJECT_ID = process.env['MOZEL_T3_REAL_PROJECT_ID'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const MODEL = process.env['MOZEL_T3_REAL_MODEL'] ?? 'claude-haiku-5-5';
const CLI = process.env['MOZEL_T3_CLI'] ?? '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
const TAG = Date.now().toString(36);

test.skip(!DIR || !ROOT || !CLI || !PROJECT_ID, 'needs a real T3 Code: MOZEL_T3_REAL_DIR, MOZEL_T3_REAL_PROJECT, MOZEL_T3_REAL_PROJECT_ID and MOZEL_T3_CLI');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let base = '';
let env = '';
let a = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const line = async (id: string) => (await threads()).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> =>
  Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const turns = () => conv().locator('.cv-turn');
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');
const modelOfLastTurn = async (id: string): Promise<string | null> => {
  const thread = (await view(id))?.thread;
  return thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
};
const webOn = async (id: string): Promise<void> => {
  await web.goto(`${base}/${env}/${encodeURIComponent(t3ThreadIdOf(id) ?? '')}`);
  await web.locator('[data-testid="composer-editor"]').first().waitFor({ timeout: 30_000 });
};
const webTimeline = () => web.getByRole('region', { name: 'Conversation' });
const approveInWeb = () => web.getByRole('button', { name: 'Approve', exact: true });
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);
/** Both sides at the same moment, light and dark. */
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel-light.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3-light.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await web.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(500);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel-dark.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await web.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(400);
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
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
});

test('paired from Settings with a link of T3’s own', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 20_000 });
});

test('a thread of T3’s command line writes a file: the message, the work rows, the approval’s slider beside T3’s Approve, the changes', async () => {
  const file = `chat-${TAG}.txt`;
  // A thread of a run before, taken up instead of a new one (MOZEL_T3_REAL_THREAD, T3's own id): no run is started.
  const reuse = process.env['MOZEL_T3_REAL_THREAD'] ?? '';
  if (reuse) {
    a = mozelThreadId(reuse);
    await expect.poll(() => itemOf(a), { timeout: 30_000 }).not.toBe(null);
    await open(a);
    await webOn(a);
    await expect(turns().first().locator('.cv-work-time').first()).toHaveText(/^Worked/);
    await shoot('r01-message');
    return;
  }
  const out = execFileSync(CLI, ['thread', 'start', '--base-dir', HOME, '--title', `Mozel test chat ${TAG}`, '--provider', 'claudeAgent', '--model', MODEL, '--json', PROJECT_ID, `Create a new file named ${file} in the project folder containing exactly the word: hi. Use your file writing tool, not the shell. Then reply with only the word: done.`], {
    env: { ...process.env, T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_OTEL_SDK_DISABLED: 'true' },
    encoding: 'utf8',
  });
  counted('t3 cli: thread start (file)');
  const made = JSON.parse(out) as { threadId?: string; id?: string };
  a = mozelThreadId(made.threadId ?? made.id ?? '');
  await expect.poll(() => itemOf(a), { timeout: 30_000 }).not.toBe(null);
  await open(a);
  await webOn(a);
  await expect(webTimeline()).toContainText(file, { timeout: 30_000 });
  // Your message: the box at the right in Mozel, T3's box in its client.
  await expect(conv().locator('.cv-you-text').first()).toContainText(file);
  await shoot('r01-message');
  // Where T3 asks before the write: the slider's stops beside T3's Approve; Once + Allow answers T3.
  const asked = await Promise.race([ask().waitFor({ timeout: RUN_MS }).then(() => true), idle(a).then(() => false)]);
  if (asked) {
    // (No Always: T3's Claude adapter offers none and takes acceptAlways for a refusal.)
    await expect(ask().locator('.cv-reach-acts .btn')).toHaveText(['Allow', 'Allow · this session', 'Deny']);
    await expect(approveInWeb()).toBeVisible({ timeout: 30_000 });
    await shoot('r02-approval');
    await ask().locator('button[data-choice="allow"]').click();
    await expect(approveInWeb()).toBeHidden({ timeout: 30_000 });
  }
  await idle(a);
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  expect(readFileSync(path.join(ROOT, file), 'utf8').trim()).toBe('hi');
  // The work under "Worked for Ns" with its rows, and the turn's changes unfolded.
  const turn = turns().last();
  await expect(turn.locator('.cv-work-time').first()).toHaveText(/^Worked/);
  await expect(turn.locator('.cv-work-rows .cv-call-line').first()).toBeVisible();
  // The turn's changes stand only where T3 took a checkpoint (a project that is a repository): then the tree.
  const files = turn.locator('.cv-files');
  if ((await files.count()) > 0) {
    await expect(files).toHaveText(/^(Changes \+\d+\s*−\d+|\d+ files?)$/);
    await files.click();
    await expect(turn.locator('.cv-change-name')).toHaveText([file]);
  } else console.log('no checkpoint of this turn (the scratch project is not a repository): the changes tree is not shown');
  await expect(webTimeline()).toContainText(/done/i);
  await shoot('r03-work-and-changes');
  if ((await files.count()) > 0) await files.click();
});

test('a question of the agent’s: circles and numbers beside T3’s radios; answered from Mozel; no minimap', async () => {
  await open(a);
  await webOn(a);
  // A question already waiting (a run before was taken up at its question) is answered; else one is asked for.
  if (((await line(a))?.waiting ?? 0) === 0) {
    await field().fill('Ask me which colour I prefer, red or blue, with your AskUserQuestion tool (one question, two options). Then reply with only the word I chose.');
    await field().press('Enter');
    counted('mozel: message (question)');
  }
  await expect(ask()).toBeVisible({ timeout: RUN_MS });
  await expect(ask()).toHaveClass(/question/);
  await expect(ask().locator('.cv-option .cv-option-mark.radio')).toHaveCount(2);
  await expect(ask().locator('.cv-option-n')).toHaveText(['1', '2']);
  // T3's own panel for the question (its options are presses, not radios in the tree): its words beside the composer.
  await expect(web.getByText(/red|blue/i).first()).toBeVisible({ timeout: 30_000 });
  await shoot('r04-question');
  await ask().locator('.cv-option', { hasText: /blue/i }).click();
  await expect(ask()).toBeHidden({ timeout: 20_000 });
  await idle(a);
  expect(await modelOfLastTurn(a)).toBe(MODEL);
  await expect(turns().last().locator('.cv-said').last()).toHaveText(/blue/i, { timeout: 30_000 });
  await expect(conv().locator('.cv-map')).toHaveCount(0);
  await expect(conv().locator('.cv-pick.access')).toHaveText(/^(Supervised|Auto-accept edits|Auto|Full access)$/);
  await shoot('r05-answered-minimap');
  expect(mozel.errors()).toEqual([]);
});
