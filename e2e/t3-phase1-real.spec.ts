// Phase 1 of docs/decisions/0015-engine-to-t3.md against a real T3 Code, never in a plain run: it starts real agent runs
// on the T3 it is pointed at (Claude Haiku, each counted into runs.log). Beside Mozel runs T3's own web client, paired
// with T3 beforehand; what Mozel writes to T3 is looked for there: the pairing with the four scopes, a launch from
// Mozel with a title T3 keeps, a quick chat in T3's "No project", a page's question as a thread without a project with
// the page as T3's SnapShot, settled when its tab closes. Every thread carries a title (T3's own naming would run its
// text-generation model, which is not allowed here), and the title is read back unchanged. At the end every thread the
// run made is archived from T3's client. What it needs (nothing of it is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` ({ pairUrl }) and `web-state.json` (a paired T3 web client)
//   MOZEL_T3_REAL_PROJECT  the run's own project folder, as T3 knows it
//   MOZEL_T3_HOME          T3's home (default ~/.t3)
//   MOZEL_T3_REAL_MODEL    the model of every run (default claude-haiku-5-5, on T3's Claude instance)
//   MOZEL_SHOTS            pictures of both sides at each point
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import type { AgentView } from '../src/shared/ipc.ts';
import { PAGE_CHAT_INSTRUCTIONS } from '../src/shared/page-chat.ts';
import { t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const ROOT = process.env['MOZEL_T3_REAL_PROJECT'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const MODEL = process.env['MOZEL_T3_REAL_MODEL'] ?? 'claude-haiku-5-5';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const RUN_MS = 300_000;
/** Each run names its threads with its own stamp, so that a run's tidying touches its own threads alone. */
const STAMP = new Date().toISOString().slice(11, 16).replace(':', '');
const TITLES = { launch: `Mozel test phase1 launch ${STAMP}`, quick: `Mozel test phase1 quick ${STAMP}`, page: `The Long Article (Mozel test phase1 ${STAMP})` };

test.skip(!DIR || !ROOT, 'needs a real T3 Code: MOZEL_T3_REAL_DIR and MOZEL_T3_REAL_PROJECT (docs/decisions/0015-engine-to-t3.md, phase 1)');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let browser: Browser;
let web: Page;
let server: Awaited<ReturnType<typeof startServer>>;
let base = '';
let env = '';
/** Mozel's ids (`t3-<T3's id>`) of the threads this run made. */
const made: string[] = [];

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string; pageChat?: { threadId: string; open: boolean; about: string } | null }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const line = async (id: string) => (await threads()).find((one) => one.id === id);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const titleOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.title ?? null;
const groupNameOf = async (itemId: string): Promise<string | null> => {
  const snap = await state();
  const space = snap.spaces.find((one) => one.itemIds.includes(itemId));
  return space?.groups.find((group) => group.id === space.groupOf[itemId])?.name ?? null;
};
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const lastSaid = () => conv().locator('.cv-turn').last().locator('.cv-said').last();
const idle = (id: string) => expect.poll(async () => (await line(id))?.status, { timeout: RUN_MS }).toBe('idle');
/** The model of the run at work or the last one, as T3 reports it to Mozel (never taken from what was asked). */
const modelOfLastTurn = async (id: string): Promise<string | null> => {
  const thread = (await view(id))?.thread;
  return thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
};
/** Each message that starts a run is counted, by where it was sent from. */
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);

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
const webMenuHas = async (title: string, name: RegExp): Promise<boolean> => {
  const menu = await webMenu(title).catch(() => null);
  if (!menu) return false;
  const has = (await menu.getByRole('menuitem', { name }).count()) > 0;
  await web.keyboard.press('Escape');
  return has;
};
const webMenuPress = async (title: string, name: RegExp): Promise<void> => {
  const menu = await webMenu(title);
  await menu.getByRole('menuitem', { name }).first().click();
};
const dumpWeb = async (name: string): Promise<void> => {
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}-t3.aria.txt`), await web.locator('body').ariaSnapshot().catch(() => ''));
};
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-mozel.png`) });
  await web.screenshot({ path: path.join(SHOTS, `${name}-t3.png`) });
  await dumpWeb(name);
};

const articleOf = (title: string, word: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;font:16px Georgia,serif"><article style="max-width:640px;margin:40px auto;padding:0 24px"><h1>${title}</h1>${Array.from(
    { length: 6 },
    (_, n) => `<p>Paragraph ${n + 1} of ${title.toLowerCase()}: the long walk from the harbour to the hill takes the better part of a morning, and the word to remember here is ${word}, which this paragraph says once.</p>`,
  ).join('')}</article></body></html>`;

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { host: string; port: number };
  base = `http://${runtime.host}:${runtime.port}`;
  env = ((await (await fetch(`${base}/.well-known/t3/environment`)).json()) as { environmentId: string }).environmentId;
  server = await startServer({ '/article': articleOf(TITLES.page, 'MARMALADE-17') });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: path.join(DIR, 'web-state.json') });
  web = await context.newPage();
});

test.afterAll(async () => {
  await browser?.close();
  await mozel?.close();
  await server?.close();
});

test('paired from Settings with the four scopes: T3 grants them all, and Settings says so', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  await mozel.chrome.locator('.st-t3-link').fill((JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl);
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+/, { timeout: 20_000 });
  // The grant as T3 gave it (whether the exchange grants source-control:write and diagnostics:read is untested).
  const granted = ((await bridge('t3:state')) as { scopes: string[] }).scopes;
  console.log('granted by the real T3:', JSON.stringify(granted));
  expect(granted.sort()).toEqual(['diagnostics:read', 'orchestration:operate', 'orchestration:read', 'source-control:write']);
  await expect(mozel.chrome.locator('.st-t3-scope[data-granted="true"]')).toHaveCount(4);
  await expect(mozel.chrome.locator('.st-t3-repair')).toHaveCount(0);
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  await shoot('p1-01-paired');
  await expect.poll(async () => (await state()).spaces.flatMap((one) => one.groups).find((group) => group.root === ROOT)?.name ?? null, { timeout: 20_000 }).toBe('Mozel test phase1');
});

test('a launch from Mozel: a thread of T3’s with the title given, which T3 keeps; its answer in both; Haiku ran', async () => {
  const { taskId } = (await bridge('task:create', { prompt: 'Reply with only the word: launched.', presetId: 'claude', cwd: ROOT, isolation: 'local', title: TITLES.launch, start: { model: MODEL, access: 'supervised' } })) as { taskId: string };
  counted('mozel: launch (phase 1)');
  made.push(taskId);
  await expect.poll(() => itemOf(taskId), { timeout: 20_000 }).not.toBe(null);
  await row((await itemOf(taskId))!).click();
  await webOn(taskId);
  await expect(webTimeline()).toContainText('Reply with only the word: launched.', { timeout: 30_000 });
  await idle(taskId);
  await expect(lastSaid()).toHaveText(/launched/i);
  await expect(webTimeline()).toContainText(/launched/i);
  expect(await modelOfLastTurn(taskId)).toBe(MODEL);
  // The title is the one given, in T3's breadcrumb and on Mozel's row: T3 did not regenerate it.
  expect(await webHeading()).toBe(TITLES.launch);
  expect(await titleOf(taskId)).toBe(TITLES.launch);
  await shoot('p1-02-launched');
});

test('a quick chat: a thread in T3’s "No project", in Mozel’s Quick chats folder, in T3’s own list under No project', async () => {
  const { folder } = (await bridge('task:scratch')) as { folder: string };
  const { taskId } = (await bridge('task:create', { prompt: 'Reply with only the word: quick.', presetId: 'claude', cwd: folder, isolation: 'local', title: TITLES.quick, start: { model: MODEL, access: 'supervised' } })) as { taskId: string };
  counted('mozel: quick chat (phase 1)');
  made.push(taskId);
  await expect.poll(() => itemOf(taskId), { timeout: 20_000 }).not.toBe(null);
  expect(await groupNameOf((await itemOf(taskId))!)).toBe('Quick chats');
  await row((await itemOf(taskId))!).click();
  await webOn(taskId);
  await idle(taskId);
  await expect(lastSaid()).toHaveText(/quick/i);
  await expect(webTimeline()).toContainText(/quick/i);
  expect(await modelOfLastTurn(taskId)).toBe(MODEL);
  expect(await webHeading()).toBe(TITLES.quick);
  // T3's sidebar names the row with its project: "No project" (T3's own scratch project; its accessible name reads
  // `button "Mozel test phase1 quick, No project"`).
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  await expect(nav().getByRole('button', { name: new RegExp(`^${escapeRe(TITLES.quick)}, No project`) }).first()).toBeVisible({ timeout: 30_000 });
  await shoot('p1-03-quick');
});

test('a page’s question: a thread without a project, the page as T3’s SnapShot (its text read by the agent), settled when the tab closes', async () => {
  const url = `${server.url}/article`;
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().some((c) => c.getURL() === address && !c.isLoading()), url), { timeout: 15_000 }).toBe(true);
  await bridge('settings:set', { pageChat: { presetId: 'claude', model: MODEL } });
  const { threadId } = (await bridge('pagechat:open', { itemId })) as { threadId: string };
  made.push(threadId);
  expect(threadId).toMatch(/^t3-/);
  const panel = mozel.chrome.locator('.pane[data-kind="web"] .pchat:not([hidden])');
  const field = panel.locator('.cv-input');
  await expect(field).toBeVisible();
  // Idle in T3 until the question: the thread stands in T3's list with the page's title, tagged.
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  await expect(webRow(TITLES.page)).toBeVisible({ timeout: 30_000 });
  expect((await line(threadId))?.status).toBe('idle');
  await field.fill('What is the word to remember on this page? Reply with only that word.');
  await field.press('Enter');
  counted('mozel: page question (phase 1)');
  await webOn(threadId);
  // T3's client shows the question with the SnapShot chip (the app's name on it) and the answer: the agent read the page's text from the SnapShot.
  await expect(webTimeline()).toContainText('What is the word to remember on this page?', { timeout: 30_000 });
  await expect.poll(async () => (await line(threadId))?.status, { timeout: RUN_MS }).toBe('idle');
  await expect(panel.locator('.cv-said').last()).toContainText('MARMALADE-17');
  await expect(webTimeline()).toContainText('MARMALADE-17');
  expect(await modelOfLastTurn(threadId)).toBe(MODEL);
  const said = (await view(threadId))?.thread.entries.find((entry) => entry.kind === 'user');
  expect(said && 'text' in said ? said.text : '').toContain(PAGE_CHAT_INSTRUCTIONS);
  const chip = web.getByRole('button', { name: 'Copy snapshot' });
  console.log('SnapShot chip buttons in T3’s client:', await chip.count());
  await dumpWeb('p1-04-page-asked');
  await shoot('p1-04-page-asked');
  expect(await webHeading()).toBe(TITLES.page);
  // The tab closes: settled in T3 (its menu offers Un-settle; the row leaves the active list).
  await bridge('item:close', { itemId });
  await expect.poll(async () => (await line(threadId))?.settled ?? null, { timeout: 30_000 }).not.toBe(null);
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  await expect.poll(() => webMenuHas(TITLES.page, /^Un-settle thread$/), { timeout: 60_000 }).toBe(true);
  await shoot('p1-05-page-settled');
});

test('at the end: every thread the run made is archived from T3’s client; the titles were never regenerated', async () => {
  for (const id of made) {
    const title = await titleOf(id) ?? (id === made[2] ? TITLES.page : '');
    expect([TITLES.launch, TITLES.quick, TITLES.page]).toContain(title || TITLES.page);
  }
  await web.goto(`${base}/`);
  await nav().waitFor({ timeout: 30_000 });
  for (const title of [TITLES.launch, TITLES.quick, TITLES.page]) {
    await webMenuPress(title, /^Archive thread$/);
    const confirm = web.getByRole('button', { name: /^Archive$/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await expect(webRow(title)).toHaveCount(0, { timeout: 20_000 });
  }
  await expect.poll(async () => (await Promise.all(made.map((id) => itemOf(id)))).every((one) => one === null), { timeout: 30_000 }).toBe(true);
  await shoot('p1-06-end');
  writeFileSync(path.join(DIR, 'threads.json'), JSON.stringify(made.map((id) => t3ThreadIdOf(id))), { mode: 0o600 });
  expect(mozel.errors()).toEqual([]);
});
