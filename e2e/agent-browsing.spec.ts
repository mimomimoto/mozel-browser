// An agent works in a website from its address alone, and drives it smoothly (docs/decisions/0019-agent-browsing.md).
// A stand-in MCP client (e2e/fixtures/mcp-session.mjs) speaks through Mozel's real bridge as the agent of a T3 thread,
// against the stand-in for T3 Code's server and a local site that mimics pages agents find hard
// (e2e/fixtures/browse-site.mjs). No model runs. What it checks: browser_open asks in Mozel's card and opens nothing on
// a no; on a yes the page opens beside the conversation in a tab lent to it, in the conversation's own profile, never
// the user's (a cookie of the user's is not there); the same site is not asked again, another is; refs last across
// looks and a ref of a page before is refused in words; a press under a cookie wall is refused with the refs that clear
// it; code in a page asks every time; browser_close; a lent tab is driven again after Mozel restarts.
// MOZEL_SHOTS=<folder> keeps pictures of the card and of the agent driving beside its conversation, light and dark.
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startBrowseSite } from './fixtures/browse-site.mjs';
import { openSession, type McpSession } from './fixtures/mcp-session.mjs';

const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startBrowseSite>>;
let profile = '';
let agent: McpSession;
let opened = '';
const thread = () => `t3-${fake.threadIds.a}`;

type Item = { id: string; kind: string; url?: string; title?: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null };
type Snap = { activeSpaceId: string; items: Record<string, Item>; spaces: Array<{ id: string; activeItemId: string | null; layout: { itemIds: string[] } | null }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const items = async (): Promise<Item[]> => Object.values((await snap()).items);
const lentTabs = async (): Promise<Item[]> => (await items()).filter((item) => item.kind === 'web' && item.agent?.threadId === thread() && item.agent.lent);
const conversation = async (): Promise<string> => (await items()).find((item) => item.threadId === thread())!.id;
const refOf = (text: string, role: string, name: string): string => new RegExp(`- ${role} "${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^\\n]*?\\[ref=([a-z0-9]+)\\]`).exec(text)?.[1] ?? '';

/** The window composed from its layers (the chrome page, the pages' views, the agent's layer), written to MOZEL_SHOTS. */
async function shoot(name: string): Promise<void> {
  if (!SHOTS) return;
  const parts = await mozel.app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const shots: Array<{ x: number; y: number; png: string }> = [{ x: 0, y: 0, png: (await win.webContents.capturePage()).toDataURL() }];
    for (const view of win.contentView.children as Electron.WebContentsView[]) {
      if (!view.webContents || !view.getVisible() || view.getBounds().width === 0) continue;
      const url = view.webContents.getURL();
      if (!url.startsWith('http') && !url.endsWith('/agent-layer.html') && !url.endsWith('/ask.html')) continue;
      const b = view.getBounds();
      if (b.x < -1000) continue;
      shots.push({ x: b.x, y: b.y, png: (await view.webContents.capturePage()).toDataURL() });
    }
    return shots;
  });
  const png = await mozel.chrome.evaluate(async (shots) => {
    const images = await Promise.all(shots.map((one) => new Promise<HTMLImageElement>((resolve) => { const img = new Image(); img.onload = () => resolve(img); img.src = one.png; })));
    const canvas = document.createElement('canvas');
    canvas.width = images[0]!.width;
    canvas.height = images[0]!.height;
    const scale = images[0]!.width / innerWidth;
    const ctx = canvas.getContext('2d')!;
    images.forEach((img, i) => ctx.drawImage(img, shots[i]!.x * scale, shots[i]!.y * scale));
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  }, parts);
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'));
}

/** The app's theme and the pages' emulated appearance, together. */
async function appearance(scheme: 'light' | 'dark'): Promise<void> {
  await bridge('settings:set', { theme: scheme });
  for (const page of [mozel.chrome, mozel.ask]) await page.emulateMedia({ colorScheme: scheme });
  await mozel.chrome.waitForTimeout(400);
}

async function launch(): Promise<void> {
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain', '--window-size=1500,940'], env: t3Env(path.join(path.dirname(profile), 't3home')) });
}

test.describe.configure({ mode: 'serial', timeout: 180_000 });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-browsing-')));
  profile = path.join(base, 'profile');
  site = await startBrowseSite();
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  await launch();
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await items()).some((item) => item.threadId === thread()), { timeout: 20_000 }).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
  // A cookie of the user's own for the site, in the user's own profile: the agent's tab must not have it.
  await bridge('item:create', { kind: 'web', url: `${site.url}/news` });
  await expect.poll(async () => (await items()).find((item) => item.url === `${site.url}/news`)?.title, { timeout: 15_000 }).toBe('News — Tidewater');
  await mozel.app.evaluate(async ({ webContents }, url) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
    await page.session.cookies.set({ url, name: 'signed_in_as', value: 'the-user' });
  }, `${site.url}/news`);
  // The user is looking at the conversation.
  await bridge('item:activate', { itemId: await conversation() });
  agent = await openSession(path.join(mozel.userData, 'door', 'mozel-mcp'), { t3: fake.threadIds.a });
});

test.afterAll(async () => {
  agent?.close();
  await mozel?.close();
  await fake?.stop();
  await site?.close();
});

test('an address is enough: browser_open asks in Mozel’s card; Don’t Allow opens nothing', async () => {
  expect(agent.tools).toEqual(expect.arrayContaining(['browser_open', 'browser_close', 'browser_hover']));
  expect(agent.instructions).toContain('browser_open');
  const title = (await items()).find((item) => item.threadId === thread())!.title!;
  const asking = agent.call('browser_open', { url: `${site.url}/` });
  await expect(question(mozel).locator('.title')).toHaveText(`Let ${title} open a page to work in?`, { timeout: 30_000 });
  await expect(question(mozel)).toContainText(`${site.url}/`);
  await expect(question(mozel)).toContainText('(a new tab beside the conversation, in a profile of its own, without your sign-ins)');
  await expect(question(mozel)).toContainText(`Allow for This Conversation lets it open more pages of ${new URL(site.url).host} without asking until Mozel quits.`);
  expect(await question(mozel).locator('button').allInnerTexts()).toEqual(['Don’t Allow', 'Allow for This Conversation', 'Open Page']);
  // The keyboard starts on Don't Allow.
  await expect(question(mozel).getByRole('button', { name: 'Don’t Allow', exact: true })).toBeFocused();
  await appearance('light');
  await shoot('agent-browsing-card-light');
  await appearance('dark');
  await shoot('agent-browsing-card-dark');
  await appearance('light');
  expect(await lentTabs()).toEqual([]);
  await answer(mozel, 'Don’t Allow');
  const refused = await asking;
  expect(refused.failed).toBe(true);
  expect(refused.text).toBe('The user said no in Mozel: nothing was changed. Ask them in words before trying again.');
  expect(await lentTabs()).toEqual([]);
});

test('on a yes the page opens beside the conversation, lent to it, in its own profile: the user’s cookie is not there', async () => {
  const opening = agent.call('browser_open', { url: `${site.url}/` });
  await expect(question(mozel).locator('.title')).toHaveText(/open a page to work in\?$/, { timeout: 30_000 });
  await answer(mozel, 'Allow for This Conversation');
  const said = await opening;
  expect(said.failed, said.text).toBe(false);
  opened = /in tab (\S+?),/.exec(said.text)![1]!;
  expect(said.text).toMatch(new RegExp(`^Opened ${site.url.replace(/[.]/g, '\\.')}/ in tab \\S+, lent to you, beside your conversation\\.\\nPage: Tidewater — plan, then build · ${site.url.replace(/[.]/g, '\\.')}/ \\(`));
  expect(refOf(said.text, 'button', 'Menu')).toMatch(/^e\d+$/);
  // Lent to the conversation, beside it in the split in front.
  expect((await lentTabs()).map((item) => item.id)).toEqual([opened]);
  const s = await snap();
  const front = s.spaces.find((space) => space.id === s.activeSpaceId)!;
  expect(front.layout?.itemIds).toEqual([await conversation(), opened]);
  // In the conversation's own profile: not the user's session, and without the user's cookie.
  const where = await mozel.app.evaluate(({ webContents }, [lentUrl, ownUrl]) => {
    const all = webContents.getAllWebContents();
    const lent = all.find((one) => one.getURL() === lentUrl && one.session.getStoragePath() === null)!;
    const own = all.find((one) => one.getURL() === ownUrl)!;
    return { same: lent.session === own.session, lentPersists: lent.session.isPersistent() };
  }, [`${site.url}/`, `${site.url}/news`] as const);
  expect(where).toEqual({ same: false, lentPersists: false });
});

test('code in the page asks every time, with the code in full: Run runs it (no cookie of the user’s there), Don’t Allow runs nothing', async () => {
  const running = agent.call('browser_evaluate', { tab: opened, expression: 'document.cookie' });
  await expect(question(mozel).locator('.title')).toHaveText(/run code in a page\?$/, { timeout: 30_000 });
  await expect(question(mozel)).toContainText('document.cookie');
  expect(await question(mozel).locator('button').allInnerTexts()).toEqual(['Don’t Allow', 'Run']);
  await answer(mozel, 'Run');
  const ran = await running;
  expect(ran.failed, ran.text).toBe(false);
  expect(ran.text).toBe('It gave:\n""');
  const refusing = agent.call('browser_evaluate', { tab: opened, expression: 'location.href' });
  await expect(question(mozel).locator('.title')).toHaveText(/run code in a page\?$/, { timeout: 30_000 });
  await answer(mozel, 'Don’t Allow');
  const refused = await refusing;
  expect(refused.failed).toBe(true);
  expect(refused.text).toMatch(/^The user said no in Mozel: the code was not run/);
});

test('the menu of a long page in two presses: the drawer at the end of the page comes back with the press that opened it', async () => {
  await appearance('light');
  const page = await agent.call('browser_snapshot', { tab: opened, mode: 'interactive' });
  const menu = refOf(page.text, 'button', 'Menu');
  // Refs last: the same element has the same ref at the next look.
  expect(refOf((await agent.call('browser_snapshot', { tab: opened, find: 'Menu' })).text, 'button', 'Menu')).toBe(menu);
  const pressed = await agent.call('browser_click', { tab: opened, ref: menu });
  expect(pressed.text).toMatch(/^Pressed e\d+ \(button "Menu" \[expanded=false\]\)\.\nWhat changed on the page/);
  expect(pressed.text).toMatch(/~ {3}- button "Menu" \[ref=e\d+\] \[expanded=true\]/);
  expect(pressed.text).toMatch(/\+ - navigation "Site menu" \[ref=e\d+\]/);
  const product = refOf(pressed.text, 'button', 'Product');
  const unfolded = await agent.call('browser_click', { tab: opened, ref: product });
  expect(unfolded.text).toMatch(/\n\+ +- link "Features" \[ref=e\d+\] → \/product\/features\n/);
  await shoot('agent-browsing-driving-light');
  await appearance('dark');
  await agent.call('browser_hover', { tab: opened, ref: refOf(unfolded.text, 'link', 'Pricing') });
  await shoot('agent-browsing-driving-dark');
  await appearance('light');
  // A ref of a page before is refused in words, never taken for another element.
  await agent.call('browser_navigate', { tab: opened, url: `${site.url}/form` });
  const stale = await agent.call('browser_click', { tab: opened, ref: menu });
  expect(stale.failed).toBe(true);
  expect(stale.text).toBe(`${menu} is not on the page now (the page changed, or the ref is of a page before): read the page again with browser_snapshot; refs of elements still there stay the same.`);
});

test('the same site again is not asked; another site is; a press under a cookie wall is refused with the refs that clear it', async () => {
  const again = await agent.call('browser_open', { url: `${site.url}/news`, beside: false });
  expect(again.failed, again.text).toBe(false);
  expect(again.text).toMatch(/lent to you, behind, in your conversation’s space/);
  await expect(question(mozel)).toHaveCount(0);
  const news = /in tab (\S+?),/.exec(again.text)![1]!;
  const subscribe = refOf(again.text, 'button', 'Subscribe');
  const under = await agent.call('browser_click', { tab: news, ref: subscribe });
  expect(under.failed).toBe(true);
  expect(under.text).toMatch(new RegExp(`^${subscribe} \\(button "Subscribe"\\) is under dialog "Cookies", which would take the press: nothing was pressed\\. Answer or close it first:\\n- button "Accept" \\[ref=e\\d+\\]\\n- button "Settings" \\[ref=e\\d+\\]$`));
  // Closed by the agent, without asking: it was its own.
  const closed = await agent.call('browser_close', { tab: news });
  expect(closed.text).toBe(`Closed the lent tab ${news}.`);
  expect((await lentTabs()).map((item) => item.id)).toEqual([opened]);
  // Another site: asked.
  const other = agent.call('browser_open', { url: `${site.otherUrl}/widget` });
  await expect(question(mozel)).toContainText(`${site.otherUrl}/widget`, { timeout: 30_000 });
  await answer(mozel, 'Don’t Allow');
  expect((await other).failed).toBe(true);
});

test('after Mozel restarts, the lent tab is the agent’s still: listed, read and pressed again', async () => {
  agent.close();
  await mozel.close();
  await launch();
  await expect.poll(async () => (await items()).some((item) => item.threadId === thread()), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
  agent = await openSession(path.join(mozel.userData, 'door', 'mozel-mcp'), { t3: fake.threadIds.a });
  const listed = await agent.call('browser_tabs');
  expect(listed.text).toContain(`- ${opened} · `);
  await bridge('item:activate', { itemId: opened });
  const page = await agent.call('browser_snapshot', { tab: opened });
  expect(page.failed, page.text).toBe(false);
  expect(page.text).toMatch(/^Page: Request a demo — Tidewater/);
  const filled = await agent.call('browser_fill', { tab: opened, fields: [{ ref: refOf(page.text, 'textbox', 'Name'), value: 'Mina' }, { ref: refOf(page.text, 'combobox', 'Team size'), value: '11–50' }, { ref: refOf(page.text, 'checkbox', 'I agree to the terms'), value: 'true' }] });
  expect(filled.text).toMatch(/^Filled e\d+; e\d+ = 11–50; e\d+ ticked\./);
  expect(mozel.errors()).toEqual([]);
});
