// The dashboard: a free board, refreshed in the background while Mozel is open, with each host or program allowed first
// and every read in the Activity. The Dashboard's row replaces the home field: one press brings the dashboard with the
// keyboard in its Launcher, where typing and Return start a task. The board is arranged where it stands (no mode) and
// kept over a restart. Each form draws its four states the same way. A widget's back sets its interval with chips that
// keep to the source's floor. A program or a host is asked for once. The Activity lists what was read and fetched. An
// MCP server's resource is read after its start is allowed, and a tool is never called.
//
// Nothing here reaches the network or the user's own programs: gh is e2e/fixtures/fake-gh-widgets.mjs, CISA's feed a
// local server (MOZEL_FEED_BASE, a build from source only), the MCP server e2e/fixtures/fake-mcp-resources.mjs, the
// conversations threads of T3 Code's (decision 0015) on the stand-in for its server (e2e/fixtures/t3-fake.mjs),
// the widgets of the states test sources (MOZEL_WIDGET_FIXTURES).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX } from '../src/shared/material.ts';
import { cellsOfBoard, type Board } from '../src/shared/widgets.ts';
import { launchMozel, pairT3, pressInMenu, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let base = '';
let atlas = '';
const FIX = path.join(import.meta.dirname, 'fixtures');
const WIDGET_FIX = path.join(import.meta.dirname, '..', 'tests', 'fixtures', 'widgets');
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV } });
const repo = (name: string): string => {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--quiet', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 'T');
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  // A lockfile with a package an advisory names (aedes < 1.1.1).
  writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': { name }, 'node_modules/aedes': { version: '1.1.0' } } }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', `https://github.com/example/${name}.git`);
  return dir;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type View = { board: { order: string[]; launcher: { size: string }; widgets: Array<{ id: string; layout: { size: string }; refresh: { every: string } }> }; states: Record<string, { at: number | null; error: string | null; ask: { key: string } | null; data: unknown }>; approved: string[] };
const view = () => bridge('dashboard:get') as Promise<View>;
const part = (id: string) => mozel.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
const row = () => mozel.chrome.locator('.sidebar .dash-open');

/** The dashboard in front (a second press of the row would put it away); opened, with the keyboard in the Launcher. */
async function openDashboard(): Promise<void> {
  if (await mozel.chrome.locator('.dash-layer').isVisible()) return;
  await row().click();
  await expect(mozel.chrome.locator('.launcher-input')).toBeFocused();
}

// ----- a feed of CISA's, from a local server: robots.txt first, the feed with an ETag ---------------------------------------

let feed: http.Server;
let feedBase = '';
const feedLog: Array<{ url: string; etag: string | null; cookie: string | null; auth: string | null }> = [];
const KEV = readFileSync(path.join(WIDGET_FIX, 'kev.json'), 'utf8');

/** A spec of a test source, drawn by the form under test. */
const testWidget = (id: string, title: string, shape: string, form: string, size: string, name: string, every = '1h', extra: Record<string, unknown> = {}) => ({
  spec: 'mozel.widget/1',
  id,
  title,
  projects: { mode: 'all' },
  sources: [{ id: 'f', kind: 'test', name }],
  model: { use: 'none' },
  transform: [],
  shape,
  view: { form, ...(form === 'bars' ? { format: { value: 'bytes' } } : form === 'columns' ? { highlight: { field: 'x', equals: 'last' } } : form === 'list' ? { format: { time: 'ago' } } : form === 'meter' ? { format: { value: 'percent' } } : {}) },
  refresh: { every, while: 'open' },
  alerts: [],
  layout: { size },
  words: { empty: `Nothing for ${title}` },
  ...extra,
});
const at = new Date().toISOString();
/** One datum of each shape, as the sources would give them. */
const DATA: Record<string, unknown> = {
  value: { shape: 'value', value: 1_240_000, unit: 'tokens', delta: { value: 18, vs: 'yesterday', good: 'neither' }, trail: [3, 4, 2, 6, 5, 7, 4, 8, 9, 6, 12, 7, 9, 10], at },
  categories: { shape: 'categories', unit: 'percent', items: [{ key: '5h', label: '5h', value: 12, limit: 100, note: 'Resets 11:40 PM', group: 'Claude Code · Max plan' }, { key: 'week', label: 'Week', value: 84, limit: 100, note: 'Resets Wed 5:53 AM', group: 'Claude Code · Max plan' }], at },
  bars: { shape: 'categories', unit: 'bytes', items: [{ key: 'b', label: 'Browsing', note: '14 tabs', value: 980e6, entity: { process: 'browsing' } }, { key: 'm', label: 'Mozel itself', value: 620e6, entity: { process: 'mozel' } }, { key: 'f', label: 'Fix the login flow', value: 412e6, entity: { agent: 't1' } }, { key: 'n', label: 'npm run dev', value: 210e6, entity: { process: 'terminal' } }], at },
  series: { shape: 'series', unit: 'tokens', x: 'time', series: [{ key: 'value', label: 'Tokens a day', points: ['Nov 8', 'Nov 9', 'Nov 10', 'Nov 11', 'Nov 12', 'Today'].map((x, i) => ({ x, y: [300, 420, 210, 610, 520, 700][i]! * 1000 })) }], at },
  items: { shape: 'items', items: [{ key: 'a', title: '#26 feat: dashboard row', subtitle: 'mozel', status: 'needs-you', time: new Date(Date.now() - 12 * 60_000).toISOString(), link: 'https://github.com/example/atlas/pull/26' }, { key: 'b', title: '#25 chore: App Store build', subtitle: 'said', status: 'ok', time: new Date(Date.now() - 2 * 3_600_000).toISOString() }], at },
  text: { shape: 'text', paragraphs: [{ text: 'One critical advisory touches said: tinyzip 0.9.2; 0.9.3 fixes it.', sources: [1] }, { text: 'Nothing else changed in the lockfiles since 8:00 yesterday.', sources: [] }], sources: [{ title: 'GHSA-xxxx', url: 'https://github.com/advisories/GHSA-xxqp-5qx8-gj5q' }], writtenBy: { program: 'claude', model: 'Haiku 5.5' }, tokens: 24_000, at },
};
const EMPTY: Record<string, unknown> = {
  value: { shape: 'value', value: null, unit: 'tokens', at },
  categories: { shape: 'categories', unit: 'percent', items: [], at },
  bars: { shape: 'categories', unit: 'bytes', items: [], at },
  series: { shape: 'series', unit: 'tokens', x: 'time', series: [{ key: 'value', label: 'x', points: [] }], at },
  items: { shape: 'items', items: [], at },
  text: { shape: 'text', paragraphs: [], sources: [], at },
};
/** Each form and the shape it draws, its size, the data it is given. */
const FORMS: Array<{ form: string; shape: string; size: string; data: string }> = [
  { form: 'number', shape: 'value', size: 'M', data: 'value' },
  { form: 'meter', shape: 'categories', size: 'M', data: 'categories' },
  { form: 'bars', shape: 'categories', size: 'M', data: 'bars' },
  { form: 'columns', shape: 'series', size: 'M', data: 'series' },
  { form: 'list', shape: 'items', size: 'M', data: 'items' },
  { form: 'text', shape: 'text', size: 'M', data: 'text' },
];

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-')));
  atlas = repo('atlas');
  // T3's server, with no threads and one project: atlas.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  feed = http.createServer((req, res) => {
    feedLog.push({ url: req.url ?? '', etag: req.headers['if-none-match'] ?? null, cookie: req.headers['cookie'] ?? null, auth: req.headers['authorization'] ?? null });
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /core/\n');
    } else if (req.url === '/sites/default/files/feeds/known_exploited_vulnerabilities.json') {
      if (req.headers['if-none-match'] === '"kev-1"') {
        res.writeHead(304, { ETag: '"kev-1"' });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"kev-1"', 'Set-Cookie': 'tracker=1' });
        res.end(KEV);
      }
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => feed.listen(0, '127.0.0.1', resolve));
  const address = feed.address();
  feedBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  // gh and the MCP server: stand-ins, through small wrappers on the path Mozel is given.
  writeFileSync(path.join(base, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(FIX, 'fake-gh-widgets.mjs')}" "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(base, 'prs.json'), readFileSync(path.join(WIDGET_FIX, 'gh-pr-list.json')));
  writeFileSync(path.join(base, 'claude.json'), JSON.stringify({ mcpServers: { board: { command: process.execPath, args: [path.join(FIX, 'fake-mcp-resources.mjs')], env: { FAKE_MCP_LOG: path.join(base, 'mcp.jsonl') } } } }));
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await new Promise<void>((resolve) => feed?.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

/**
 * Mozel in the window a first run opens with, wide enough for a board of columns between the two sidebars (at 1280 pt
 * the board would be under 720 px, where it stacks into one column that cannot be arranged).
 */
const launch = async (profile: string, env: Record<string, string> = {}) => {
  const app = await launchMozel(profile, {
    args: ['--use-mock-keychain'],
    env: { ...GIT_ENV, ...t3Env(path.join(base, 't3home')), MOZEL_GH: path.join(base, 'gh'), FAKE_GH_LOG: path.join(base, 'gh.jsonl'), FAKE_GH_PRS: path.join(base, 'prs.json'), FAKE_GH_ADVISORIES: path.join(WIDGET_FIX, 'gh-advisories.json'), MOZEL_FEED_BASE: feedBase, MOZEL_CLAUDE_JSON: path.join(base, 'claude.json'), ...env },
  });
  return app;
};

test('the Dashboard’s row stands where New agent stood; one press: the dashboard, the keyboard in the Launcher; Return keeps a task', async () => {
  mozel = await launch(path.join(base, 'profile'));
  const { chrome } = mozel;
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false, agentAsks: false, agentFailed: false, sound: 'none' } });
  // A project with a conversation, so that atlas stands in the list and in front (paired once: the profile keeps it).
  await pairT3(mozel, fake, [atlas]);
  await bridge('task:create', { prompt: 'say Atlas is here.', presetId: 'claude', cwd: atlas, isolation: 'worktree', start: { access: 'supervised', behind: true } });
  type Made = { id: string; title: string; root: string; tabId: string | null; phase: string };
  await expect.poll(async () => ((await bridge('task:list')) as Made[]).filter((task) => task.tabId !== null).length, { timeout: 30_000 }).toBe(1);
  await bridge('item:activate', { itemId: ((await bridge('task:list')) as Made[])[0]!.tabId });
  // The row: Mozel's mark, a banner with no word (its name is the button's); no field, no chevron of a desk, no row of
  // what waits under it.
  await expect(chrome.locator('.sidebar .home-field, .sidebar .home-desk, .sidebar .home-waits')).toHaveCount(0);
  await expect(row()).toHaveAttribute('aria-label', 'Dashboard');
  expect(await row().innerText()).toBe('');
  await expect(row().locator('svg.brand-glyph')).toHaveCount(1);
  const [dash, fleet, favorites] = await Promise.all([chrome.locator('.sidebar .dash-row').boundingBox(), chrome.locator('.sidebar .fleet').boundingBox(), chrome.locator('.sidebar .favorites').boundingBox()]);
  expect(dash!.y).toBeGreaterThanOrEqual(fleet!.y + fleet!.height);
  expect(dash!.y + dash!.height).toBeLessThanOrEqual(favorites!.y);
  // One press: the dashboard on the stage, the keyboard in the Launcher's field, the row pressed.
  await row().click();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  await expect(row()).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.launcher-chip.proj .launcher-chip-name')).toHaveText('atlas');
  // Typing and Return: the task is kept under atlas. (It starts by a press: a project never starts one by itself.)
  await chrome.keyboard.type('say Started from the dashboard.');
  await chrome.keyboard.press('Enter');
  await expect(chrome.locator('.launcher-input')).toHaveValue('');
  await expect.poll(async () => ((await bridge('draft:list')) as Array<{ prompt: string; folder: string }>).find((draft) => draft.prompt === 'say Started from the dashboard.')?.folder ?? null).toBe(atlas);
  expect(((await bridge('task:list')) as Made[]).some((task) => task.title === 'say Started from the dashboard.')).toBe(false);
  // A second press: the page that was in front is back.
  await row().click();
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await expect(row()).toHaveAttribute('aria-pressed', 'false');
  // New Task (the menu, the Dock) opens the dashboard with the keyboard in the Launcher too.
  await mozel.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === 'New Task') return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    find(Menu.getApplicationMenu()!.items)?.click();
  });
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  // More choices: the desk, with the words typed so far; Escape there goes back to the dashboard, not away from it.
  await chrome.keyboard.type('Every choice');
  await chrome.locator('.launcher-more').click();
  await expect(chrome.locator('.task-new')).toBeVisible();
  await expect(chrome.locator('.task-prompt')).toHaveValue('Every choice');
  await chrome.locator('.task-prompt').press('Escape');
  await expect(chrome.locator('.task-new')).toBeHidden();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  // Escape in the Launcher puts the dashboard away, as it does any page that covers the stage.
  await chrome.locator('.launcher-input').fill('');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  // An item asked for through main (item:activate, a notification pressed) while the dashboard covers it comes to the
  // front, also the one that was in front behind it: nothing in front changes then, and the dashboard still steps aside.
  const atlasTab = ((await bridge('task:list')) as Made[]).find((task) => task.title === 'say Atlas is here.')!.tabId;
  await bridge('item:activate', { itemId: atlasTab });
  await row().click();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  await bridge('item:activate', { itemId: atlasTab });
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await expect(row()).toHaveAttribute('aria-pressed', 'false');
});

test('the Dashboard’s banner wears Mozel’s planet, and its name is the user’s: a double-click or Rename… in its menu, kept over a restart; emptied, Dashboard again', async () => {
  mozel ??= await launch(path.join(base, 'profile'));
  const { chrome } = mozel;
  const name = () => row().locator('.dash-name');
  const field = () => mozel.chrome.locator('.sidebar .dash-rename');
  const kept = async () => ((await bridge('settings:get')) as { dashboardName: string }).dashboardName;
  // Mozel's own planet as the banner's glyph: no tile, no orbit, no grain; a round ball of cells (the circle cutting the
  // rim's), sand on the lit side and sea on the shaded, 32 px in the middle of the plate (cells of 3 with a gap of 1: whole
  // pixels); the row says no word until it is named.
  const sign = row().locator('.dash-orb svg.brand-glyph');
  await expect(sign).toHaveCount(1);
  await expect(row().locator('svg.brand-mark, svg.brand-symbol, svg[data-icon="tiles"]')).toHaveCount(0);
  const box = await sign.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map((v) => v % 1 === 0);
  });
  expect(box).toEqual([true, true, true, true]);
  expect(await sign.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height])).toEqual([32, 32]);
  const middle = await chrome.evaluate(() => {
    const plate = document.querySelector('.sidebar .dash-row')!.getBoundingClientRect();
    const ball = document.querySelector('.sidebar .dash-orb svg')!.getBoundingClientRect();
    return Math.abs(ball.left + ball.width / 2 - (plate.left + plate.width / 2));
  });
  expect(middle).toBeLessThanOrEqual(0.5);
  await expect(name()).toBeHidden();
  expect(await sign.locator('.g-cell').count()).toBe(45);
  await expect(sign.locator('clipPath circle')).toHaveCount(1);
  await expect(sign.locator('ellipse, path, .g-lead')).toHaveCount(0);
  await expect(sign.locator('.g-cell.planet-sand')).toHaveCount(21);
  await expect(sign.locator('.g-cell.planet-sea')).toHaveCount(24);
  // Sand is warm and sea cool in both looks, each in the look's own values; the ball is lit from the upper left, cell by
  // cell, with no tone of a cell's own: in each colour the cell nearest the light (the first) is lighter than the one
  // farthest from it (the last), in dark because the light whitens, in light because the shade takes the ink.
  const colours = () => sign.locator('.g-cell').evaluateAll((cells) => {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    probe.canvas.width = probe.canvas.height = 1;
    const lin = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    return cells.map((one) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = getComputedStyle(one).fill;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = probe.getImageData(0, 0, 1, 1).data;
      return { sand: one.classList.contains('planet-sand'), r, b, lum: 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b), fill: getComputedStyle(one).fill };
    });
  });
  const lit = (list: Awaited<ReturnType<typeof colours>>): void => {
    for (const sand of [true, false]) {
      const kind = list.filter((c) => c.sand === sand);
      expect(kind.length, sand ? 'sand cells' : 'sea cells').toBeGreaterThan(0);
      for (const c of kind) expect(sand ? c.r - c.b : c.b - c.r, `${sand ? 'sand' : 'sea'} ${c.fill}`).toBeGreaterThan(30);
      expect(kind[0]!.lum).toBeGreaterThan(kind.at(-1)!.lum);
    }
  };
  const paper = await colours();
  lit(paper);
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => (await colours())[0]!.fill).not.toBe(paper[0]!.fill);
  const night = await colours();
  lit(night);
  expect(night[0]!.lum).toBeGreaterThan(paper[0]!.lum);
  await chrome.emulateMedia({ colorScheme: 'light' });
  // On the glass the row is made of the sidebar's own parts: at rest the key (as the space's chip), the dashboard in front
  // what the tab in front is made of (the list's indicator), with no ring of the accent (that reads as a field with the
  // keyboard).
  const ground = (selector: string) => mozel.chrome.locator(selector).first().evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).boxShadow]);
  const dashRow = '.sidebar .dash-row';
  expect(await ground(dashRow)).toEqual(await ground('.sidebar .space.active'));
  // A double-click: the first click opens the dashboard as one press does, the second gives the name its field.
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await row().dblclick();
  await expect(field()).toBeFocused();
  await expect(field()).toHaveValue('Dashboard');
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  // In front, also while its name is typed: the ground of the tab in front, no ring.
  await expect.poll(() => ground(dashRow)).toEqual(await ground('.sidebar:not(.sidebar-right) .list .indicator'));
  expect((await ground(dashRow))[1]).not.toContain('0px 0px 0px 1px inset');
  await chrome.keyboard.type('Morning desk');
  await chrome.keyboard.press('Enter');
  await expect(name()).toHaveText('Morning desk');
  // A name given stands in the banner's top left corner, clear of the planet.
  const place = await chrome.evaluate(() => {
    const plate = document.querySelector('.sidebar .dash-row')!.getBoundingClientRect();
    const words = document.querySelector('.sidebar .dash-name')!.getBoundingClientRect();
    const ball = document.querySelector('.sidebar .dash-orb svg')!.getBoundingClientRect();
    return { left: words.left - plate.left, top: words.top - plate.top, clear: words.right <= ball.left };
  });
  expect(place).toEqual({ left: 12, top: 0, clear: true });
  // The keyboard back on the row, and the Return that gave the name pressed nothing: the dashboard stays.
  await expect(row()).toBeFocused();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  await expect(row()).toHaveAttribute('title', /^Morning desk: /);
  await expect(chrome.locator('.dash-board')).toHaveAttribute('aria-label', 'Morning desk');
  await expect.poll(kept).toBe('Morning desk');
  // Its menu: Rename… gives the field too; Escape gives the rename up.
  expect(await pressInMenu(mozel, () => row().click({ button: 'right' }), 'Rename…')).toEqual(['Rename…']);
  await expect(field()).toBeFocused();
  await chrome.keyboard.type('Something else');
  await chrome.keyboard.press('Escape');
  await expect(name()).toHaveText('Morning desk');
  expect(await kept()).toBe('Morning desk');
  // Kept over a restart: the row and the board say it.
  await mozel.close();
  mozel = await launch(path.join(base, 'profile'));
  await expect(name()).toHaveText('Morning desk');
  await expect(mozel.chrome.locator('.dash-board')).toHaveAttribute('aria-label', 'Morning desk');
  // Emptied, it is the Dashboard again.
  await pressInMenu(mozel, () => row().click({ button: 'right' }), 'Rename…');
  await expect(field()).toBeFocused();
  await field().fill('');
  await field().press('Enter');
  await expect(name()).toHaveText('');
  await expect(row()).toHaveAttribute('aria-label', 'Dashboard');
  await expect.poll(kept).toBe('');
});

test('the grid: no mode; a widget sized by keys and by its handle to the grid’s sizes, what it covers moving down; every part where main keeps it; all of it kept over a restart', async () => {
  // Run alone (or after a failure), the instance the tests before it made is not there.
  mozel ??= await launch(path.join(base, 'profile'));
  const { chrome } = mozel;
  await openDashboard();
  const cell = (id: string) => part(id).getAttribute('data-cell');
  // Every part on the cell main keeps for it (its places, fitted to the columns this window holds).
  const asPlaced = async (): Promise<void> => {
    const columns = Number(await chrome.locator('.dash').getAttribute('data-columns'));
    await expect.poll(async () => ((await view()).board as unknown as Board).grid?.columns ?? 0).toBeGreaterThan(0);
    const cells = cellsOfBoard((await view()).board as unknown as Board, columns);
    for (const [id, c] of Object.entries(cells)) await expect(part(id), id).toHaveAttribute('data-cell', `${c.col} ${c.row} ${c.cols} ${c.rows}`);
  };
  expect((await view()).board.order.slice(0, 2)).toEqual(['w-prs', 'launcher']);
  await asPlaced();
  await expect(part('w-prs')).toHaveAttribute('data-cell', '0 0 2 2');
  // Nothing to enter: the board is arranged where it stands (e2e/dashboard-edit.spec.ts has the whole of it).
  await expect(chrome.locator('.dash-hint, .dash-done, .dash.editing')).toHaveCount(0);
  // A size larger by the keyboard: Memory Large; what it now covers moves down out of its way.
  const advisories = await cell('w-advisories');
  await part('w-memory').focus();
  await chrome.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await view()).board.widgets.find((one) => one.id === 'w-memory')!.layout.size).toBe('L');
  await expect(part('w-memory')).toHaveAttribute('data-cell', /^\d+ \d+ 2 2$/);
  await asPlaced();
  expect(await cell('w-advisories')).not.toBe(advisories);
  // Large by its handle: the exploited list, its corner carried a row down.
  const corner = await chrome.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.dash-board > .wg[data-widget="w-kev"]')!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const board = document.querySelector<HTMLElement>('.dash-board')!;
    return { x: r.right - 5, y: r.bottom - 5, row: parseFloat(getComputedStyle(board).getPropertyValue('--dash-uh')) * 8 };
  });
  await chrome.mouse.move(corner.x, corner.y);
  await chrome.mouse.down();
  await chrome.mouse.move(corner.x, corner.y + 6, { steps: 2 });
  await chrome.mouse.move(corner.x, corner.y + corner.row, { steps: 8 });
  await chrome.mouse.move(corner.x, corner.y + corner.row + 1);
  await chrome.mouse.up();
  await expect.poll(async () => (await view()).board.widgets.find((one) => one.id === 'w-kev')!.layout.size).toBe('L');
  await asPlaced();
  const arranged = await view();
  const cells = await chrome.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.dash-board > .wg')].map((el): [string, string] => [el.dataset['widget'] ?? '', el.dataset['cell'] ?? ''])));
  // Over a restart: the order, every size, every cell as it was left.
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
  mozel = await launch(path.join(base, 'profile'));
  const again = await view();
  expect(again.board.order).toEqual(arranged.board.order);
  expect(again.board.widgets.map((one) => [one.id, one.layout.size])).toEqual(arranged.board.widgets.map((one) => [one.id, one.layout.size]));
  await openDashboard();
  expect(await mozel.chrome.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.dash-board > .wg')].map((el): [string, string] => [el.dataset['widget'] ?? '', el.dataset['cell'] ?? ''])))).toEqual(cells);
});

test('the approval is asked once for gh: Allow on one widget, both of gh’s widgets read; Mozel’s own arguments, read only', async () => {
  // Run alone (or after a failure), the instance the tests before it made is not there.
  mozel ??= await launch(path.join(base, 'profile'));
  await openDashboard();
  writeFileSync(path.join(base, 'gh.jsonl'), '');
  const prs = part('w-prs');
  const advisories = part('w-advisories');
  await expect(prs.locator('.wg-ask')).toContainText('Read with gh, as your account');
  await expect(advisories.locator('.wg-ask')).toContainText('Read with gh, as your account');
  // Nothing was asked of gh before the press.
  expect(readFileSync(path.join(base, 'gh.jsonl'), 'utf8')).toBe('');
  await prs.locator('.wg-allow').click();
  await expect(prs.locator('.wg-ask')).toHaveCount(0);
  await expect(advisories.locator('.wg-ask')).toHaveCount(0);
  await expect(prs.locator('.li .tl')).toHaveText(['#3 feat(ui): design review; Arc-style sidebar; bookmarks card; Sunny/Midnight palettes']);
  // The advisory that names aedes < 1.1.1, matched here to atlas's lockfile (aedes 1.1.0).
  await expect(advisories.locator('.li .tl')).toHaveText(['aedes 1.1.0']);
  await expect(advisories.locator('.li .sev')).toHaveText(['High']);
  const calls = readFileSync(path.join(base, 'gh.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[]; cwd: string; prompts: string | null });
  expect(calls.map((call) => call.args.slice(0, 2).join(' ')).sort()).toEqual(['api /advisories?type=reviewed&ecosystem=npm&per_page=100&sort=published&direction=desc', 'pr list']);
  expect(calls.find((call) => call.args[0] === 'pr')!.cwd).toBe(atlas);
  expect(calls.every((call) => call.prompts === '1')).toBe(true);
  expect((await view()).approved).toEqual(['program:gh']);
  // Asked once: a restart does not ask again.
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
  mozel = await launch(path.join(base, 'profile'));
  expect((await view()).states['w-prs']!.ask).toBeNull();
});

test('the back: the interval as chips, those faster than the source’s floor dim and saying why; a press sets it; Done turns it back', async () => {
  // Run alone (or after a failure), the instance the tests before it made is not there.
  mozel ??= await launch(path.join(base, 'profile'));
  const { chrome } = mozel;
  await openDashboard();
  const prs = part('w-prs');
  await prs.hover();
  await prs.locator('.wg-more').click();
  const back = prs.locator('.wg-back');
  await expect(back).toBeVisible();
  await expect(back.locator('.back-done')).toBeFocused();
  const chip = (words: string) => back.locator('.back-chip', { hasText: new RegExp(`^${words}$`) });
  await expect(chip('15 min')).toHaveAttribute('aria-pressed', 'true');
  for (const words of ['Live', '1 min']) {
    await expect(chip(words)).toHaveAttribute('aria-disabled', 'true');
    await expect(chip(words)).toHaveAttribute('title', 'gh · prs.of-projects is read at most every 5 minutes');
  }
  await expect(back.locator('.back-costs')).toHaveText('No model · 96 reads a day with gh');
  await chip('1 h').click();
  await expect.poll(async () => (await view()).board.widgets.find((one) => one.id === 'w-prs')!.refresh.every).toBe('1h');
  await expect(chip('1 h')).toHaveAttribute('aria-pressed', 'true');
  await expect(back.locator('.back-costs')).toHaveText('No model · 24 reads a day with gh');
  // A dim chip does nothing (it says it is not enabled, so the press is forced).
  await chip('Live').click({ force: true });
  expect((await view()).board.widgets.find((one) => one.id === 'w-prs')!.refresh.every).toBe('1h');
  await back.locator('.back-done').click();
  await expect(back).toHaveCount(0);
  await expect(prs.locator('.wg-more')).toBeFocused();
  // By a key: Escape turns it back at once.
  await prs.locator('.wg-more').press('Enter');
  await expect(prs.locator('.wg-back')).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(prs.locator('.wg-back')).toHaveCount(0);
  await expect(chrome.locator('.dash-layer')).toBeVisible();
});

test('the Activity: each read of gh and each fetch (robots.txt first, then the feed with its ETag: 304), no cookie sent', async () => {
  // Run alone (or after a failure), the instance the tests before it made is not there.
  mozel ??= await launch(path.join(base, 'profile'));
  const { chrome } = mozel;
  await openDashboard();
  feedLog.length = 0;
  const kev = part('w-kev');
  await expect(kev.locator('.wg-ask')).toContainText('Fetch from www.cisa.gov');
  await kev.locator('.wg-allow').click();
  await expect(kev.locator('.li').first().locator('.tl')).toHaveText('Apache Roller');
  await bridge('dashboard:refresh', { id: 'w-kev' });
  await expect.poll(() => feedLog.length).toBe(3);
  // No cookie and no credential is sent; the site's cookie is not kept.
  expect(feedLog.map((one) => [one.url, one.etag, one.cookie, one.auth])).toEqual([
    ['/robots.txt', null, null, null],
    ['/sites/default/files/feeds/known_exploited_vulnerabilities.json', null, null, null],
    ['/sites/default/files/feeds/known_exploited_vulnerabilities.json', '"kev-1"', null, null],
  ]);
  // What the web gave links to where it is: each row of the list is a button (its CVE's page at NVD), and the back's
  // Source opens the list's own page. (Neither is pressed here: both are real sites.)
  await expect(kev.locator('button.li').first()).toBeVisible();
  await kev.hover();
  await kev.locator('.wg-more').click();
  await expect(kev.locator('.wg-back .back-link')).toHaveAttribute('title', 'Open https://www.cisa.gov/known-exploited-vulnerabilities-catalog');
  await chrome.keyboard.press('Escape');
  await expect(kev.locator('.wg-back')).toHaveCount(0);
  await bridge('dashboard:refresh', { id: 'w-prs' });
  await chrome.locator('.dash-more').click();
  await chrome.locator('.dash-menu-row', { hasText: /^Activity$/ }).click();
  const activity = chrome.locator('.dash-activity');
  await expect(activity).toBeVisible();
  // The tokens' widgets of the board read T3's usage summary: those reads are counted beside gh's.
  await expect(activity.locator('.activity-sum')).toHaveText(/^Today: 0 runs · 3 fetches · \d+ reads with gh( · \d+ reads? with T3)?$/);
  await expect(activity.locator('.activity-row .act-what').first()).toHaveText(/^(www\.cisa\.gov|gh pr list · atlas)$/);
  await expect(activity.locator('.activity-row', { hasText: 'www.cisa.gov/robots.txt' })).toHaveCount(1);
  await expect(activity.locator('.activity-row', { hasText: '304 Not Modified' })).toHaveCount(1);
  await expect(activity.locator('.activity-row', { hasText: 'gh pr list · atlas' }).first()).toContainText('Open pull requests');
  await activity.locator('.activity-close').click();
  await expect(activity).toBeHidden();
});

test('an MCP server’s resource: its start allowed first, its resource drawn as a list, a tool never called', async () => {
  // A suite run whole closes the instance the tests before used; run alone, there is none.
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
  const profile = path.join(base, 'profile-mcp');
  mkdirSync(profile, { recursive: true });
  const spec = { spec: 'mozel.widget/1', id: 'w-board', title: 'The build', projects: { mode: 'all' }, sources: [{ id: 'board', kind: 'mcp', server: 'board', resource: 'status://board' }], model: { use: 'none' }, transform: [], shape: 'items', view: { form: 'list', format: { time: 'ago' } }, refresh: { every: '1h' }, alerts: [], layout: { size: 'M' } };
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher', 'w-board'], widgets: [spec], blocks: [] } }));
  mozel = await launch(profile);
  await openDashboard();
  const widget = part('w-board');
  await expect(widget.locator('.wg-ask')).toContainText('Start your MCP server “board” and read one resource');
  expect(existsSync(path.join(base, 'mcp.jsonl'))).toBe(false);
  await widget.locator('.wg-allow').click();
  await expect(widget.locator('.li .tl')).toHaveText(['Build is green', 'Deploy waits for review']);
  const got = readFileSync(path.join(base, 'mcp.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { method: string | null; toolCalled?: string });
  expect(got.filter((entry) => entry.method !== null).map((entry) => entry.method)).toEqual(['initialize', 'notifications/initialized', 'resources/read']);
  expect(got.some((entry) => 'toolCalled' in entry || String(entry.method).startsWith('tools/'))).toBe(false);
});

test('each form draws its four states the same way: reading, failed (the last value in the quiet ink, why, Try Again), empty, old', async () => {
  // A suite run whole closes the instance the tests before used; run alone, there is none.
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
  const profile = path.join(base, 'profile-states');
  mkdirSync(profile, { recursive: true });
  const fixtures: Record<string, unknown> = {};
  const widgets: unknown[] = [];
  const cache: Record<string, unknown> = {};
  const old = Date.now() - 3 * 3_600_000;
  for (const { form, shape, size, data } of FORMS) {
    fixtures[`${form}-ok`] = { data: DATA[data] };
    fixtures[`${form}-load`] = { data: DATA[data], delayMs: 120_000 };
    fixtures[`${form}-fail`] = { data: DATA[data] };
    fixtures[`${form}-empty`] = { data: EMPTY[data] };
    fixtures[`${form}-old`] = { data: DATA[data], delayMs: 120_000 };
    widgets.push(testWidget(`w-${form}-ok`, `${form} ok`, shape, form, size, `${form}-ok`));
    widgets.push(testWidget(`w-${form}-load`, `${form} reading`, shape, form, size, `${form}-load`));
    widgets.push(testWidget(`w-${form}-fail`, `${form} failed`, shape, form, size, `${form}-fail`));
    widgets.push(testWidget(`w-${form}-empty`, `${form} empty`, shape, form, size, `${form}-empty`));
    widgets.push(testWidget(`w-${form}-old`, `${form} old`, shape, form, size, `${form}-old`));
    // Read three hours ago at an hourly interval, while Mozel was closed since.
    cache[`w-${form}-old`] = { data: DATA[data], at: old, error: null };
  }
  const fixtureFile = path.join(base, 'widget-fixtures.json');
  writeFileSync(fixtureFile, JSON.stringify(fixtures));
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher'], widgets, blocks: [] } }));
  writeFileSync(path.join(profile, 'dashboard-cache.json'), JSON.stringify({ widgets: cache, memo: {}, activity: [] }));
  mozel = await launch(profile, { MOZEL_WIDGET_FIXTURES: fixtureFile });
  await openDashboard();
  // Drawn: each form with its data.
  await expect(part('w-number-ok').locator('.big')).toHaveText('1.24M');
  await expect(part('w-number-ok').locator('.delta')).toHaveText('+18 % on yesterday');
  await expect(part('w-meter-ok').locator('.mrow .pct')).toHaveText(['12%', '84%']);
  await expect(part('w-meter-ok').locator('.mrow.warn')).toHaveCount(1);
  await expect(part('w-bars-ok').locator('.rrow .val')).toHaveText(['980 MB', '620 MB', '412 MB', '210 MB']);
  await expect(part('w-columns-ok').locator('.cols > i')).toHaveCount(6);
  await expect(part('w-columns-ok').locator('.cols > i.now')).toHaveCount(1);
  await expect(part('w-columns-ok').locator('.axis')).toHaveText('Nov 8Today');
  await expect(part('w-list-ok').locator('.li .tl')).toHaveText(['#26 feat: dashboard row', '#25 chore: App Store build']);
  await expect(part('w-list-ok').locator('.li .wg-when')).toHaveText(['12m', '2h']);
  await expect(part('w-list-ok').locator('.wg-mark.needs-you')).toHaveAttribute('aria-label', 'Needs you');
  await expect(part('w-text-ok').locator('.dg p')).toHaveCount(2);
  await expect(part('w-text-ok').locator('.wfoot')).toHaveText('Written by Haiku 5.5 · 24k tokens · 1 source');
  for (const { form } of FORMS) {
    // Reading: the shape, faint and still (nothing turns); after a second, "Reading…" where the time goes.
    const reading = part(`w-${form}-load`);
    await expect(reading.locator('.wg-body.ghost .ghostline')).toHaveCount(3);
    await expect(reading.locator('.wa')).toHaveText('Reading…');
    expect(await reading.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    // Empty: the widget's own words.
    await expect(part(`w-${form}-empty`).locator('.wg-empty')).toHaveText(`Nothing for ${form} empty`);
    // Old: the time in the strong ink with a hollow clock, and why in its tooltip.
    const stale = part(`w-${form}-old`).locator('.wa.stale');
    await expect(stale).toHaveText('3h ago');
    await expect(stale).toHaveAttribute('title', 'Read 3h ago: Mozel was closed');
    await expect(stale.locator('svg')).toHaveCount(1);
  }
  // Failed: the next read fails; the last value stays, in the quiet ink, with one line why and Try Again, which reads again.
  for (const { form } of FORMS) (fixtures[`${form}-fail`] as Record<string, unknown>)['error'] = 'The test source could not be read';
  writeFileSync(fixtureFile, JSON.stringify(fixtures));
  for (const { form } of FORMS) await bridge('dashboard:refresh', { id: `w-${form}-fail` });
  for (const { form } of FORMS) {
    const failed = part(`w-${form}-fail`);
    await expect(failed.locator('.errline .err-words')).toHaveText('The test source could not be read');
    await expect(failed.locator('.wg-body > .faded')).toHaveCount(1);
    await expect(failed.locator('.wg-retry')).toHaveText('Try Again');
  }
  for (const { form } of FORMS) delete (fixtures[`${form}-fail`] as Record<string, unknown>)['error'];
  writeFileSync(fixtureFile, JSON.stringify(fixtures));
  await part('w-list-fail').locator('.wg-retry').click();
  await expect(part('w-list-fail').locator('.errline')).toHaveCount(0);
  await expect(part('w-list-fail').locator('.wg-body > .faded')).toHaveCount(0);
});

// ----- contrast on the board, read from the window's pixels -------------------------------------------------------------

type Spot = { x: number; y: number };
/**
 * The lowest contrast of marks that are not words (a column of Tokens a day, the Launcher's ring) against the ground
 * right beside them, read from the window's pixels: the picture is laid on each ground that may stand behind a clear
 * window, as wordsOnGlass does for words. Each spot is one device pixel inside the mark, or just outside it.
 */
async function marksOnGlass(page: Page, pairs: Array<{ name: string; mark: Spot; ground: Spot }>, grounds: readonly string[]): Promise<{ low: number; which: string }> {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(
    async ([data, list, onto]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const k = img.naturalWidth / innerWidth;
      const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      const lum = (spot: { x: number; y: number }): number => {
        const [r = 0, g = 0, b = 0] = context.getImageData(Math.floor(spot.x * k), Math.floor(spot.y * k), 1, 1).data;
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      };
      const out = { low: 99, which: '' };
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        for (const pair of list) {
          const [m, g] = [lum(pair.mark), lum(pair.ground)];
          const ratio = (Math.max(m, g) + 0.05) / (Math.min(m, g) + 0.05);
          if (ratio < out.low) {
            out.low = ratio;
            out.which = `${pair.name}, over ${ground}`;
          }
        }
      }
      return out;
    },
    [png, pairs, grounds] as const,
  );
}

test('what the board draws keeps its contrast in both looks, two colours and as far as the glass goes: the last value of a failed widget, the columns, the Launcher’s ring, the line under the board', async () => {
  test.setTimeout(240_000);
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
  const profile = path.join(base, 'profile-contrast');
  mkdirSync(profile, { recursive: true });
  const now = Date.now();
  const days = ['Nov 8', 'Nov 9', 'Nov 10', 'Nov 11', 'Nov 12', 'Nov 13', 'Nov 14', 'Nov 15', 'Nov 16', 'Nov 17', 'Nov 18', 'Nov 19', 'Nov 20', 'Today'];
  const tall = [300, 420, 210, 610, 520, 700, 400, 820, 900, 610, 1200, 700, 880, 1000];
  const series = { shape: 'series', unit: 'tokens', x: 'time', series: [{ key: 'value', label: 'Tokens a day', points: days.map((x, i) => ({ x, y: tall[i]! * 1000 })) }], at };
  const fixtures = { daily: { data: series }, plan: { data: DATA['categories'] }, 'list-fail': { error: 'gh: not signed in to github.com' }, 'bars-fail': { error: 'gh: not signed in to github.com' }, 'number-fail': { error: 'gh: not signed in to github.com' } };
  const fixtureFile = path.join(base, 'widget-fixtures-contrast.json');
  writeFileSync(fixtureFile, JSON.stringify(fixtures));
  const widgets = [
    testWidget('w-daily', 'Tokens a day', 'series', 'columns', 'M', 'daily'),
    testWidget('w-plan', 'Plan usage', 'categories', 'meter', 'M', 'plan'),
    testWidget('w-list-fail', 'Open pull requests', 'items', 'list', 'M', 'list-fail'),
    testWidget('w-bars-fail', 'Memory', 'categories', 'bars', 'M', 'bars-fail'),
    testWidget('w-number-fail', 'Tokens today', 'value', 'number', 'M', 'number-fail'),
  ];
  // What each failed widget last read, two hours ago at an hourly interval: it is read at once, and fails.
  const cache = { 'w-list-fail': { data: DATA['items'], at: now - 2 * 3_600_000, error: null }, 'w-bars-fail': { data: DATA['bars'], at: now - 2 * 3_600_000, error: null }, 'w-number-fail': { data: DATA['value'], at: now - 2 * 3_600_000, error: null } };
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher', 'w-daily', 'w-plan', 'w-list-fail', 'w-bars-fail', 'w-number-fail'], widgets, blocks: [] } }));
  writeFileSync(path.join(profile, 'dashboard-cache.json'), JSON.stringify({ widgets: cache, memo: {}, activity: [] }));
  mozel = await launch(profile, { MOZEL_WIDGET_FIXTURES: fixtureFile });
  const { chrome } = mozel;
  // Wide enough for four columns of the grid, so that the whole board is in sight at once.
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
  await expect.poll(() => chrome.evaluate(() => innerWidth)).toBeGreaterThan(1560);
  await chrome.mouse.move(2, 400);
  await openDashboard();
  for (const id of ['w-list-fail', 'w-bars-fail', 'w-number-fail']) await expect(part(id).locator('.wg-body > .faded')).toHaveCount(1);
  await expect(part('w-daily').locator('.cols > i')).toHaveCount(14);
  // The plan's two windows: 12 %, and 84 %, which wears the attention colour.
  await expect(part('w-plan').locator('.mrow .track > i')).toHaveCount(2);
  await expect(part('w-plan').locator('.mrow.warn')).toHaveCount(1);
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  /** Waits until the colours have stopped changing (they ease in), read from a word and a column. */
  const settled = async () => {
    const read = () => chrome.evaluate(() => [document.querySelector('.wg .wt'), document.querySelector('.cols > i:not(.now)'), document.querySelector('.launcher-field')].map((el) => (el ? `${getComputedStyle(el).color} ${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).boxShadow}` : '')).join('|'));
    let last = '';
    await expect.poll(async () => {
      const now = await read();
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [300] }).toBe(true);
  };
  const readings: Record<string, { failed: WordsOnGlass; toast: WordsOnGlass; columns: { low: number; which: string }; meter: { low: number; which: string }; ring: { low: number; which: string } }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [name, colour] of [['Default', null], ['Cinnamon', '#c46a4a']] as const) {
      for (const through of [DEFAULT_MATERIAL.through, THROUGH_MAX]) {
        await bridge('space:colours', { spaceId, colour });
        await bridge('settings:set', { material: { through } });
        await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
        await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await settled();
        const grounds = BEHIND_GROUNDS[scheme];
        // Words: the last value of each failed widget.
        const failed = await wordsOnGlass(chrome, '.dash-board .wg-body > .faded', grounds);
        // Marks: each quieter column against the face above the lowest of them; the ring against the face beside the field.
        const geometry = await chrome.evaluate(() => {
          const cols = [...document.querySelectorAll<HTMLElement>('.wg[data-widget="w-daily"] .cols > i')].map((el) => el.getBoundingClientRect());
          const lowest = cols.reduce((a, b) => (b.top > a.top ? b : a));
          const field = document.querySelector('.launcher-field')!.getBoundingClientRect();
          return { cols: cols.map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })), above: { x: lowest.left + lowest.width / 2, y: lowest.top - 6 }, ring: { x: field.left + 0.75, y: field.top + field.height / 2 }, beside: { x: field.left - 5, y: field.top + field.height / 2 } };
        });
        const columns = await marksOnGlass(chrome, geometry.cols.map((spot, i) => ({ name: `column ${i + 1}`, mark: spot, ground: geometry.above })), grounds);
        // A meter's fill against its own track, where the track is empty (a fill is read by where it stops).
        const meters = await chrome.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('.wg[data-widget="w-plan"] .mrow')].map((row) => {
            const track = row.querySelector('.track')!.getBoundingClientRect();
            const fill = row.querySelector('.track > i')!.getBoundingClientRect();
            return { name: `the meter's fill${row.classList.contains('warn') ? ' at its warning' : ''}`, mark: { x: fill.left + fill.width / 2, y: fill.top + fill.height / 2 }, ground: { x: track.right - 4, y: track.top + track.height / 2 } };
          }),
        );
        const meter = await marksOnGlass(chrome, meters, grounds);
        const rest = await marksOnGlass(chrome, [{ name: 'the Launcher’s ring at rest', mark: geometry.ring, ground: geometry.beside }], grounds);
        await chrome.locator('.launcher-input').focus();
        await settled();
        const used = await marksOnGlass(chrome, [{ name: 'the Launcher’s ring in use', mark: geometry.ring, ground: geometry.beside }], grounds);
        const ring = used.low < rest.low ? used : rest;
        await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        // Words: the line under the board (a widget removed from its menu: "Removed …", Undo), on the glass's densest layer.
        // (Its head, in sight: the face's own parts keep their right-clicks.)
        const spot = await part('w-number-fail').evaluate((el) => {
          el.scrollIntoView({ block: 'center' });
          const r = el.querySelector('.wh .wt')!.getBoundingClientRect();
          return { x: r.left + 6, y: r.top + r.height / 2 };
        });
        await chrome.mouse.click(spot.x, spot.y, { button: 'right' });
        await chrome.getByRole('menu', { name: 'Tokens today' }).getByRole('menuitem', { name: 'Remove' }).click();
        await expect(chrome.locator('.dash-toast')).toBeVisible();
        await chrome.mouse.move(2, 400);
        // It comes up by a press (200 ms): its words are read once it has.
        await chrome.waitForFunction(() => document.querySelector('.dash-toast')?.getAnimations().length === 0);
        const toast = await wordsOnGlass(chrome, '.dash-toast', grounds);
        // Put back as it was (its last value faded again), for the next look.
        await chrome.locator('.dash-toast-undo').click();
        await expect(part('w-number-fail').locator('.wg-body > .faded')).toHaveCount(1);
        await chrome.evaluate(() => (document.querySelector<HTMLElement>('.dash')!.scrollTop = 0));
        readings[`${scheme} · ${name} · ${through} %`] = { failed, toast, columns, meter, ring };
      }
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  await bridge('space:colours', { spaceId, colour: null });
  // The readings, one line per run, for the record.
  console.log(`contrast ${JSON.stringify(Object.fromEntries(Object.entries(readings).map(([look, r]) => [look, { failed: Number(r.failed.low.toFixed(2)), toast: Number(r.toast.low.toFixed(2)), columns: Number(r.columns.low.toFixed(2)), meter: Number(r.meter.low.toFixed(2)), ring: Number(r.ring.low.toFixed(2)) }])))}`);
  const under: string[] = [];
  for (const [look, r] of Object.entries(readings)) {
    if (r.failed.low < 4.5) under.push(`${look}: the failed value ${r.failed.low.toFixed(2)} (${r.failed.which})`);
    if (r.toast.low < 4.5) under.push(`${look}: the line under the board ${r.toast.low.toFixed(2)} (${r.toast.which})`);
    if (r.columns.low < 3) under.push(`${look}: a column ${r.columns.low.toFixed(2)} (${r.columns.which})`);
    if (r.ring.low < 3) under.push(`${look}: the ring ${r.ring.low.toFixed(2)} (${r.ring.which})`);
    if (r.meter.low < 3) under.push(`${look}: a meter ${r.meter.low.toFixed(2)} (${r.meter.which})`);
    // Something was read: the three failed widgets' lines, and the line under the board.
    expect(r.failed.lines, look).toBeGreaterThanOrEqual(9);
    expect(r.toast.lines, look).toBeGreaterThanOrEqual(1);
  }
  expect(under, JSON.stringify(readings, null, 1)).toEqual([]);
});
