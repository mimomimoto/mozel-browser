// The agent's cursor and the tab it drives: with several agents, each has its own cursor, so that what each one does is
// visible and a tab an agent is using says so. Stand-in MCP clients (e2e/fixtures/mcp-client.mjs) drive tabs lent to two
// T3 threads through Mozel's real bridge, against the stand-in for T3 Code's server; no model runs. What it checks: the
// cursor glides to its target in the agent's colour before the press lands, in a layer of Mozel's own the page cannot
// see; the layer stands exactly over the page and just above it; two agents on two tabs wear two colours; the user's
// keyboard stays off the page; Take Over gives the page to the user and the agent waits; Hand Back; Stop ends it.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, pairT3, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { CURSOR_HUES, GLIDE_MS, TAKEN_OVER } from '../src/shared/agent-cursor.ts';

const run = promisify(execFile);
const CLIENT = path.join(import.meta.dirname, 'fixtures', 'mcp-client.mjs');
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;
const thread = (key: 'a' | 'b') => `t3-${fake.threadIds[key]}`;

type Item = { id: string; kind: string; url?: string; title?: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null };
type Snap = { activeSpaceId: string; items: Record<string, Item> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const items = async (): Promise<Item[]> => Object.values(((await bridge('state:get')) as Snap).items);
const lentTo = async (threadId: string): Promise<string | null> => (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === threadId && item.agent.lent)?.id ?? null;

type Said = { method: string; result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean }; error?: { message: string } };
const client = async (t3: string, steps: Array<[string, Record<string, unknown>]>): Promise<Said[]> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete env['T3CODE_THREAD_ID'];
  delete env['ORCA_AGENT_SESSION_ID'];
  env['T3CODE_THREAD_ID'] = t3;
  const { stdout } = await run(process.execPath, [CLIENT, path.join(mozel.userData, 'door', 'mozel-mcp'), JSON.stringify(steps)], { env, timeout: 120_000 });
  return JSON.parse(stdout) as Said[];
};
const call = (name: string, args: Record<string, unknown>): [string, Record<string, unknown>] => ['tools/call', { name, arguments: args }];
const text = (said: Said | undefined): string => said?.result?.content?.find((part) => part.type === 'text')?.text ?? said?.error?.message ?? '';

/** Lends the page of `label` to a thread, as the globe beside its field does; the lent tab's id. */
async function lend(threadId: string, label: string): Promise<string> {
  await bridge('agent:lend-menu', { threadId, x: 10, y: 10 });
  await mozel.app.evaluate((_electron, name) => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === name);
    if (!entry) throw new Error(`no menu entry ${name}`);
    (entry as unknown as { click: () => void }).click();
  }, label);
  await expect.poll(() => lentTo(threadId), { timeout: 15_000 }).not.toBeNull();
  const id = (await lentTo(threadId))!;
  await expect.poll(async () => (await items()).find((item) => item.id === id)?.title, { timeout: 15_000 }).toBe(label);
  return id;
}

/** The ref of the first line of a snapshot that starts so (`button "Press me"`). */
const refOf = (snapshot: string, start: string): string => new RegExp(`- ${start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*?\\[ref=(e\\d+)\\]`).exec(snapshot)?.[1] ?? '';

/** The layers over pages now: their page, and where each stands among the window's views. */
async function layers(): Promise<Array<{ url: string; bounds: Electron.Rectangle; index: number; under: { url: string; bounds: Electron.Rectangle; index: number } | null; visible: boolean }>> {
  return mozel.app.evaluate(({ BrowserWindow }) => {
    const out: Array<{ url: string; bounds: Electron.Rectangle; index: number; under: { url: string; bounds: Electron.Rectangle; index: number } | null; visible: boolean }> = [];
    for (const win of BrowserWindow.getAllWindows()) {
      const children = win.contentView.children as Electron.WebContentsView[];
      children.forEach((view, index) => {
        if (!view.webContents || !view.webContents.getURL().endsWith('/agent-layer.html')) return;
        const below = children[index - 1];
        out.push({ url: view.webContents.getURL(), bounds: view.getBounds(), index, visible: view.getVisible(), under: below?.webContents ? { url: below.webContents.getURL(), bounds: below.getBounds(), index: index - 1 } : null });
      });
    }
    return out;
  });
}

/** The layer page where an agent's cursor is drawn (each layer stands over one tab; the agent's id is in what it drew). */
async function layerOf(threadId: string): Promise<Page> {
  let found: Page | null = null;
  await expect
    .poll(
      async () => {
        for (const page of mozel.app.windows().filter((one) => one.url().endsWith('/agent-layer.html'))) {
          const ids = await page.evaluate<string[]>(() => ((globalThis as unknown as { __agentLayer?: { seen: Array<{ id: string }> } }).__agentLayer?.seen ?? []).map((one) => one.id)).catch((): string[] => []);
          if (ids.includes(threadId)) found = page;
        }
        return found !== null;
      },
      { timeout: 15_000, message: `the layer of ${threadId}` },
    )
    .toBe(true);
  return found!;
}

type Seen = { kind: string; id: string; x?: number; y?: number; at: number; colour?: string };
const seenIn = (layer: Page): Promise<Seen[]> => layer.evaluate(() => (globalThis as unknown as { __agentLayer: { seen: Seen[] } }).__agentLayer.seen.slice());

/** The window composed from its layers (the chrome page, the page's view, the layer over it), written to MOZEL_SHOTS. */
async function shoot(name: string): Promise<void> {
  if (!SHOTS) return;
  const parts = await mozel.app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const shots: Array<{ x: number; y: number; png: string }> = [{ x: 0, y: 0, png: (await win.webContents.capturePage()).toDataURL() }];
    for (const view of win.contentView.children as Electron.WebContentsView[]) {
      if (!view.webContents || !view.getVisible() || view.getBounds().width === 0) continue;
      const url = view.webContents.getURL();
      if (!url.startsWith('http') && !url.endsWith('/agent-layer.html')) continue;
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

const FORM = (title: string, word: string) =>
  `<!doctype html><title>${title}</title><style>body{font:16px system-ui;margin:40px}button,input{font:inherit;padding:8px 12px;margin:8px 0;display:block}</style><h1>${title}</h1><p>Lorem ${word}.</p><input aria-label="Name"><button onmousedown="window.__pressedAt=Date.now();this.textContent='Pressed'">Press me</button><div style="height:1600px"></div><p>The end of ${word}.</p>`;

test.describe.configure({ mode: 'serial', timeout: 150_000 });

let tabA = '';
let tabB = '';

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-cursor-')));
  site = await startServer({ '/form': FORM('Atlas form', 'atlas'), '/form2': FORM('Orbit form', 'orbit') });
  mkdirSync(path.join(base, 'claude'), { recursive: true });
  writeFileSync(path.join(base, 'claude', '.claude.json'), '{}\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex') } });
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await items()).some((item) => item.threadId === thread('a')) && (await items()).some((item) => item.threadId === thread('b')), { timeout: 20_000 }).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await expect.poll(() => existsSync(path.join(mozel.userData, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
  await bridge('item:create', { kind: 'web', url: `${site.url}/form` });
  await bridge('item:create', { kind: 'web', url: `${site.url}/form2` });
  await expect.poll(async () => (await items()).filter((item) => item.title === 'Atlas form' || item.title === 'Orbit form').length, { timeout: 15_000 }).toBe(2);
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  tabA = await lend(thread('a'), 'Atlas form');
  tabB = await lend(thread('b'), 'Orbit form');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await site?.close();
});

test('the cursor glides to the button in the agent’s colour and the press lands after it, in a layer the page cannot see', async () => {
  // The app's own theme and the page's emulated appearance agree (Playwright draws pages light whatever macOS says).
  const theme = ((await bridge('settings:get')) as { theme: string }).theme;
  await bridge('settings:set', { theme: 'light' });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('item:activate', { itemId: tabA });
  const snap = text((await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]))[1]);
  const button = refOf(snap, 'button "Press me"');
  expect(button).toMatch(/^e\d+$/);
  const said = await client(fake.threadIds.a, [call('browser_click', { tab: tabA, ref: button })]);
  // (A press answers with what changed on the page.)
  expect(text(said[1])).toMatch(/^Pressed e\d+ \(button "Press me"\)\.\nWhat changed on the page/);
  const layer = await layerOf(thread('a'));
  // Drawn in the agent's colour: one of the eight team hues, the same as the pane's rim.
  const seen = await seenIn(layer);
  const move = seen.find((one) => one.kind === 'move')!;
  const click = seen.find((one) => one.kind === 'click')!;
  expect(move.id).toBe(thread('a'));
  const hues = CURSOR_HUES.flatMap((hue) => [hue.night, hue.day]);
  expect(hues).toContain(move.colour);
  const rim = await mozel.chrome.evaluate((id) => getComputedStyle(document.querySelector(`.pane[data-item="${id}"]`)!).getPropertyValue('--drive-hue').trim().toLowerCase(), tabA);
  expect(rim).toBe(move.colour!.toLowerCase());
  // The press landed where the cursor stood, after it had glided there.
  const pages = mozel.app.windows().filter((one) => one.url() === `${site.url}/form`);
  let pressedAt = 0;
  for (const one of pages) pressedAt = Math.max(pressedAt, await one.evaluate<number>(() => (window as unknown as { __pressedAt?: number }).__pressedAt ?? 0));
  expect(pressedAt).toBeGreaterThan(0);
  expect(pressedAt - move.at).toBeGreaterThanOrEqual(GLIDE_MS - 40);
  expect(click.at).toBeGreaterThanOrEqual(pressedAt - 50);
  expect([click.x, click.y]).toEqual([move.x, move.y]);
  // The page sees nothing of it: no element of the layer, and what stands under the cursor is the page's own button.
  for (const one of pages) {
    expect(await one.evaluate(() => document.querySelectorAll('[class^="ag-"], .ag-cursor').length)).toBe(0);
  }
  const under = await Promise.all(pages.map((one) => one.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.tagName ?? '', [move.x, move.y] as const)));
  expect(under).toContain('BUTTON');
  // It stands exactly over the page's view, directly above it.
  const over = (await layers()).find((one) => one.visible && one.under?.url === `${site.url}/form`)!;
  expect(over.bounds).toEqual(over.under!.bounds);
  expect(over.index).toBe(over.under!.index + 1);
  await shoot('agent-cursor-light');
  // In dark: the same agent's hue in its dark value, on the cursor and the rim alike.
  await bridge('settings:set', { theme: 'dark' });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await client(fake.threadIds.a, [call('browser_click', { tab: tabA, ref: button })]);
  const night = (await seenIn(layer)).filter((one) => one.kind === 'move').at(-1)!;
  expect(CURSOR_HUES.map((hue) => hue.night)).toContain(night.colour);
  const rimByNight = await mozel.chrome.evaluate((id) => getComputedStyle(document.querySelector(`.pane[data-item="${id}"]`)!).getPropertyValue('--drive-hue').trim().toLowerCase(), tabA);
  expect(rimByNight).toBe(night.colour!.toLowerCase());
  await shoot('agent-cursor-dark');
  await bridge('settings:set', { theme });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
});

test('two agents on two tabs side by side: two cursors, two colours, each layer over its own page', async () => {
  await bridge('layout:set', { kind: 'columns', itemIds: [tabA, tabB] });
  // (B's agent looks first, so that its tab reads as driven too.)
  await client(fake.threadIds.b, [call('browser_snapshot', { tab: tabB })]);
  const snapA = text((await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]))[1]);
  const [saidA, saidB] = await Promise.all([client(fake.threadIds.a, [call('browser_fill', { tab: tabA, ref: refOf(snapA, 'textbox "Name"'), value: 'Ada' })]), client(fake.threadIds.b, [call('browser_scroll', { tab: tabB, direction: 'down' })])]);
  expect(text(saidA[1])).toMatch(/^Filled e\d+\./);
  expect(text(saidB[1])).toMatch(/^Scrolled down: the page stands at 0, [1-9]\d* of /);
  const layerA = await layerOf(thread('a'));
  const layerB = await layerOf(thread('b'));
  const colourA = (await seenIn(layerA)).filter((one) => one.id === thread('a')).at(-1)!.colour;
  const colourB = (await seenIn(layerB)).filter((one) => one.id === thread('b')).at(-1)!.colour;
  expect(colourA).toBeTruthy();
  expect(colourB).toBeTruthy();
  expect(colourA).not.toBe(colourB);
  // A's field wears its outline (focus) and B's scroll is said at its edge.
  expect((await seenIn(layerA)).some((one) => one.kind === 'focus')).toBe(true);
  expect((await seenIn(layerB)).some((one) => one.kind === 'scroll')).toBe(true);
  for (const over of (await layers()).filter((one) => one.visible)) expect(over.bounds).toEqual(over.under!.bounds);
  // Each pane's chip is in the bar of the top row while that pane has the keyboard (one bar for the row): its Take Over
  // and Stop stand wholly inside the bar and its chip, their words not cut, and the agent's name is there to read.
  const boxes: Array<{ pane: { left: number; right: number; width: number; scroll: number; client: number } | null; chip: { left: number; right: number; width: number; scroll: number; client: number } | null; take: { left: number; right: number; width: number; scroll: number; client: number } | null; stop: { left: number; right: number; width: number; scroll: number; client: number } | null; agent: string | null }> = [];
  for (const id of [tabA, tabB]) {
    await bridge('item:activate', { itemId: id });
    await expect(mozel.chrome.locator(`.stage-bar .pane-header[data-item="${id}"] .drive-chip`)).toBeVisible();
    boxes.push(
      await mozel.chrome.evaluate((one) => {
        const bar = `.stage-bar .pane-header[data-item="${one}"]`;
        const at = (selector: string): { left: number; right: number; width: number; scroll: number; client: number } | null => {
          const el = document.querySelector<HTMLElement>(`${bar} ${selector}`.trim());
          if (!el) return null;
          const box = el.getBoundingClientRect();
          return { left: box.left, right: box.right, width: box.width, scroll: el.scrollWidth, client: el.clientWidth };
        };
        const agent = document.querySelector<HTMLElement>(`${bar} .drive-chip-agent`);
        return { pane: at(''), chip: at('.drive-chip'), take: at('.drive-chip .drive-take'), stop: at('.drive-chip .drive-stop'), agent: agent && agent.getBoundingClientRect().width > 0 ? agent.textContent : null };
      }, id),
    );
  }
  for (const one of boxes) {
    for (const button of [one.take, one.stop]) {
      const whole = button !== null && button.width > 20 && button.left >= one.pane!.left && button.right <= one.pane!.right + 0.5 && button.right <= one.chip!.right + 0.5 && button.scroll <= button.client + 1;
      expect(whole, JSON.stringify(one)).toBe(true);
    }
    expect(one.agent, JSON.stringify(one)).toBe('Claude');
  }
  await shoot('agent-cursor-two');
  // The value the agent filled is in its page.
  const filled = await Promise.all(mozel.app.windows().filter((one) => one.url() === `${site.url}/form`).map((one) => one.evaluate<string>(() => document.querySelector('input')?.value ?? '')));
  expect(filled).toContain('Ada');
});

test('while an agent drives, the keyboard stays off its page; a press on it goes to Stop; Take Over, Hand Back and Stop', async () => {
  await bridge('layout:set', { kind: 'single' });
  await bridge('item:activate', { itemId: tabA });
  // Who has the keyboard is the window's to say only while it is the key window: brought to the front first.
  const front = () =>
    mozel.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
      win.show();
      win.focus();
      return win.isFocused();
    });
  await expect.poll(front, { message: 'the test window is the key window' }).toBe(true);
  // Driving again (a look keeps it driven for a few seconds).
  await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]);
  const chip = mozel.chrome.locator(`.stage-bar .pane-header[data-item="${tabA}"] .drive-chip`);
  await expect(chip).toContainText('Claude is using this page');
  await expect(chip.getByRole('button')).toHaveText([/Claude is using this page/, 'Take Over', 'Stop']);
  // The page asked for the keyboard (a tab brought to the front asks for it): it is given to the window's own page.
  const focused = () =>
    mozel.app.evaluate(({ webContents }, url) => {
      const pages = webContents.getAllWebContents().filter((one) => one.getURL() === url);
      return pages.some((one) => one.isFocused());
    }, `${site.url}/form`);
  await mozel.app.evaluate(({ webContents }, url) => {
    for (const one of webContents.getAllWebContents()) if (one.getURL() === url && one.session.getStoragePath() === null) one.focus();
  }, `${site.url}/form`);
  await expect.poll(focused).toBe(false);
  // A press on the layer gives it the keyboard: that goes on to the bar's Stop.
  await mozel.app.evaluate(({ webContents }) => {
    for (const one of webContents.getAllWebContents()) if (one.getURL().endsWith('/agent-layer.html')) one.focus();
  });
  await expect(chip.locator('.drive-stop')).toBeFocused();
  // Take Over: the page is the user's, the keyboard in it, no layer over it; the agent's next tool waits, told so. (A look
  // first: a tab reads as driven for a few seconds after a tool, and a loaded machine is slow.)
  await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]);
  await chip.getByRole('button', { name: 'Take Over', exact: true }).click();
  await expect(chip).toContainText('You took over from Claude');
  await expect(chip.getByRole('button')).toHaveText([/You took over from Claude/, 'Hand Back', 'Stop']);
  await expect(mozel.chrome.locator(`.pane[data-item="${tabA}"]`)).toHaveClass(/\btaken\b/);
  await expect.poll(async () => (await layers()).filter((one) => one.under?.url === `${site.url}/form` && one.visible).length).toBe(0);
  const holders = () => mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((one) => one.isFocused()).map((one) => `${one.getURL()} ${one.session.getStoragePath() === null ? 'memory' : 'disk'}`));
  await expect.poll(focused, { message: 'the taken-over page has the keyboard' }).toBe(true).catch(async (error: unknown) => {
    throw new Error(`${String(error)}\nfocused: ${JSON.stringify(await holders())}`);
  });
  const waiting = await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA }), call('page_read', { tab: tabA })]);
  expect(text(waiting[1])).toBe(TAKEN_OVER);
  expect(text(waiting[2])).toBe(TAKEN_OVER);
  await shoot('agent-cursor-taken');
  // Hand Back: the agent goes on.
  await chip.getByRole('button', { name: 'Hand Back', exact: true }).click();
  await expect(chip).toContainText('Claude is using this page');
  expect(text((await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]))[1])).toContain('Atlas form');
  // Stop: the tab is the user's again; the agent's tools on it are refused; no layer is left.
  await chip.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(async () => (await items()).find((item) => item.id === tabA)?.agent?.lent ?? null).toBe(false);
  await expect(chip).toHaveCount(0);
  expect(text((await client(fake.threadIds.a, [call('browser_snapshot', { tab: tabA })]))[1])).toBe('That tab is not lent to you: browser_tabs names the ones that are.');
  await expect.poll(async () => (await layers()).filter((one) => one.under?.url === `${site.url}/form` && one.visible).length).toBe(0);
  expect(mozel.errors()).toEqual([]);
});
