// The right sidebar: the projects. Under each host's mark its projects with their conversations, under the cube the
// projects no host knows with their pages, the same whichever space is in front; the left list keeps browsing only. A
// conversation pressed on the right opens on the stage in the space in front (it moves into that space's folder of its
// project). Both sidebars open and close the same way and keep their shape and width across a quit; the right one's folds
// are the window's. The keyboard walks the right list; a drop from the left puts a page into a project. Against the Orca
// stand-in (main/host-stand-in.ts) and a seeded profile with a project of the cube's. Pictures go into MOZEL_SHOTS when set.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import type { StandInSpec } from '../src/main/host-stand-in.ts';
import { launchMozel, menuCommand, rightSidebarOnGlass, settled, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
let base = '';
let userData = '';
let standInFile = '';
const pages: Record<string, string> = {};
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; folds: string[]; itemIds: string[]; activeItemId: string | null; groups: Array<{ id: string; name: string; collapsed: boolean; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
};
type Shell = { shell: { projects: 'full' | 'hidden'; projectsWidth: number; projectFolds: string[]; sidebar: string } };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const spaceOf = async (id: string) => (await snap()).spaces.find((one) => one.id === id)!;
const shell = async () => ((await bridge('settings:get')) as Shell).shell;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const right = () => mozel.chrome.locator('.sidebar-right');
const rightList = () => mozel.chrome.locator('.sidebar-right .list');
const rule = (host: string) => mozel.chrome.locator(`.sidebar-right .side-rule.host-rule[data-host="${host}"]`);
const rowOf = (itemId: string) => mozel.chrome.locator(`.sidebar-right .item[data-id="${itemId}"]`);
const pointerAway = () => mozel.chrome.mouse.move(700, 400);
const widthVar = () => mozel.chrome.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--sidebar-r-w').trim());
const box = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right };
  }, selector);

/** The stand-in's file, written whole and renamed into place (the host reads it again when it changes). */
const standIn = (spec: StandInSpec): void => {
  writeFileSync(`${standInFile}.tmp`, JSON.stringify(spec));
  renameSync(`${standInFile}.tmp`, standInFile);
};
const SPEC = (): StandInSpec => ({
  hostId: 'orca',
  version: '0.4.0',
  projects: [
    { id: 'p-lantern', title: 'Lantern Glass Study', root: path.join(base, 'lantern') },
    // atlas is Orca's too: the right lists only what a linked host knows.
    { id: 'p-atlas', title: 'atlas', root: path.join(base, 'repos', 'atlas') },
  ],
  threads: [
    { id: 'a1', projectId: 'p-lantern', title: 'Fix the flaky drag test', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'idle' },
    { id: 'a2', projectId: 'p-lantern', title: 'Measure every material against the floor at the narrowest width', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running' },
  ],
});

/**
 * What a list shows, top to bottom, as words: a rule by its section (a host's by its id), a folder by its name with its rows
 * one step in, a tab by its title. Only what is laid out.
 */
const sectionsOf = (scope: string) =>
  mozel.chrome.evaluate((sel) => {
    const out: string[] = [];
    const shown = (el: Element): boolean => el.getClientRects().length > 0;
    const walk = (parent: Element): void => {
      for (const child of parent.children) {
        if (!shown(child) || child.classList.contains('indicator')) continue;
        const el = child as HTMLElement;
        if (el.classList.contains('side-rule')) out.push(`rule ${el.classList.contains('host-rule') ? `host:${el.dataset['host']}` : el.classList.contains('kind-rule') ? `kind:${el.dataset['host']}:${el.dataset['kind']}` : el.classList.contains('left-host') ? `left:${el.dataset['host']}` : el.classList.contains('proj-rule') ? 'projects' : el.classList.contains('tray-rule') ? 'trays' : el.classList.contains('bookmarks-head') ? 'bookmarks' : el.classList.contains('pin-rule') ? 'pinned' : 'rest'}`);
        else if (el.classList.contains('bookmarks-section') || el.classList.contains('pinned')) walk(el);
        else if (el.classList.contains('tab-group')) {
          out.push(`folder ${el.querySelector('.tab-group-head .name')?.textContent ?? ''}`);
          for (const row of el.querySelectorAll<HTMLElement>(':scope > .item')) out.push(`  tab ${row.querySelector('.label')?.textContent ?? ''}`);
        } else if (el.classList.contains('bmk')) out.push(`bookmark ${el.querySelector('.label')?.textContent ?? ''}`);
        else if (el.classList.contains('item')) out.push(`tab ${el.querySelector('.label')?.textContent ?? ''}`);
      }
    };
    walk(document.querySelector(sel)!);
    return out;
  }, scope);

/** Two spaces: Work holds a project of the cube's (atlas, two pages), a pinned page, two ordinary pages and a bookmark; Home holds one page. */
function seed(root: string, origin: string): string {
  const dir = mkdtempSync(path.join(root, 'profile-'));
  const atlas = path.join(root, 'repos', 'atlas');
  mkdirSync(atlas, { recursive: true });
  const items: Record<string, unknown> = {};
  const web = (id: string, title: string, extra: Record<string, unknown> = {}) => {
    pages[`/${id}`] = `<title>${title}</title><p>${title}</p>`;
    items[id] = { kind: 'web', id, url: `${origin}/${id}`, title, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null, ...extra };
  };
  web('p0', 'Atlas dev');
  web('p1', 'Atlas docs');
  web('pin0', 'Mail', { pinned: true });
  web('o0', 'Page 01');
  web('o1', 'Page 02');
  web('h0', 'Home page');
  pages['/bw0'] = '<title>Runbook</title><p>Runbook</p>';
  const state = {
    version: 1,
    spaces: [
      { id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds: ['p0', 'p1', 'pin0', 'o0', 'o1'], activeItemId: 'o0', projectRoot: null, splits: [], groups: [{ id: 'g-atlas', name: 'atlas', collapsed: false, favoriteId: null, root: atlas }], groupOf: { p0: 'g-atlas', p1: 'g-atlas' }, lens: null, order: 'arranged' },
      { id: 'space-b', name: 'Home', glyph: null, icon: null, accent: null, private: false, itemIds: ['h0'], activeItemId: 'h0', projectRoot: null, splits: [], groups: [], groupOf: {}, lens: null, order: 'arranged' },
    ],
    activeSpaceId: 'space-a',
    items,
    favorites: [],
    archived: [],
    lastActive: {},
    bookmarks: [{ id: 'bw0', url: `${origin}/bw0`, title: 'Runbook', favicon: null, folder: null, split: null, spaceId: 'space-a' }],
    collapsedFolders: [],
  };
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  return dir;
}

const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_HOST_STAND_IN: standInFile } });
/** Drags from one point to another with the mouse, moving once more at the end (a driven drag says "over" only when it moves). */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, until: () => Promise<boolean>): Promise<void> {
  const { chrome } = mozel;
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  await chrome.mouse.move(to.x, to.y, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(to.x + nudge, to.y);
      return until();
    })
    .toBe(true);
  await chrome.mouse.up();
}
/** The middle of what a selector finds, and whether the pointer there would reach it. */
const centre = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    const r = el.getBoundingClientRect();
    const point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    return { ...point, reach: document.elementFromPoint(point.x, point.y)?.closest(sel) === el };
  }, selector);
/** The window at a size, and the chrome page settled in it. */
const windowSize = async (width: number, height: number): Promise<void> => {
  await mozel.app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    win.setSize(size[0], size[1]);
  }, [width, height] as const);
  await settled(mozel.chrome, '.app', 400);
};
/** A picture of the whole chrome page over a ground of the appearance (a clear page keeps its transparency otherwise). */
const shoot = async (name: string, scheme: 'dark' | 'light'): Promise<void> => {
  if (!SHOTS) return;
  const ground = await mozel.chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
  await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await ground.evaluate((node) => (node as Element).remove());
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-projects-right-')));
  mkdirSync(path.join(base, 'lantern'));
  site = await startServer(pages);
  userData = seed(base, site.url);
  standInFile = path.join(base, 'stand-in.json');
  standIn(SPEC());
  mozel = await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await expect.poll(() => itemOf('orca-a1')).not.toBeNull();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel?.close();
  await site?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the projects stand in a sidebar at the right: the host’s rule with its project and conversations, the cube’s folder with its pages; the left keeps browsing only', async () => {
  await expect(right()).toBeVisible();
  // At the right of the stage, as wide as the left one by default; the left at the left.
  const [stage, left, projects] = await Promise.all([box('.stage'), box('.sidebar:not(.sidebar-right)'), box('.sidebar-right')]);
  expect(left.right).toBeLessThanOrEqual(stage.x + 1);
  // The stage ends at its edge: no gutter between them, as there is none at the left sidebar's.
  expect(Math.round(projects.x - stage.right)).toBe(0);
  expect(Math.round(projects.width)).toBe(Math.round(left.width));
  // Its own fold button at its inner edge; no word in its top row.
  await expect(right().locator('.titlebar .iconbtn')).toHaveAttribute('title', 'Fold the projects away');
  // The host's rule with its mark, its project and its conversations under it, each saying what it runs on; the cube's rule
  // with the project no host knows and its pages.
  await expect(rule('orca').locator('img.host-mark')).toBeVisible();
  await expect.poll(() => sectionsOf('.sidebar-right .list')).toEqual([
    'rule host:orca', 'rule kind:orca:agents',
    'folder atlas',
    '  tab Atlas dev',
    '  tab Atlas docs',
    'folder Lantern Glass Study',
    '  tab Fix the flaky drag test',
    '  tab Measure every material against the floor at the narrowest width',
  ]);
  const running = rowOf((await itemOf('orca-a2'))!);
  await expect(running).toHaveClass(/\bworking\b/);
  // Neither its provider's mark nor its model on the row: the conversation's chip says them.
  await expect(running.locator('.item-line-on, .pvm')).toHaveCount(0);
  // The left list: the projects' trays' divider (what agents made stands on the left), the bookmarks, the pinned
  // page, the ordinary pages; no project, no conversation.
  await expect.poll(() => sectionsOf('.space-open .list:not(.pinned)')).toEqual(['rule left:orca', 'rule bookmarks', 'bookmark Runbook', 'rule pinned', 'tab Mail', 'rule rest', 'tab Page 01', 'tab Page 02']);
  await expect(mozel.chrome.locator('.space-open .list .tab-group')).toHaveCount(0);
  await expect(mozel.chrome.locator('.space-open .list .host-rule:not([hidden])')).toHaveCount(0);
  // Every row stands once in the window.
  const ids = await mozel.chrome.locator('.sidebar .item[data-id]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['id']));
  expect(new Set(ids).size).toBe(ids.length);
  await shoot('right-both-dark', 'dark');
});

test('switching spaces leaves the right sidebar as it was; the left changes with the space', async () => {
  const before = await sectionsOf('.sidebar-right .list');
  await bridge('space:activate', { spaceId: 'space-b' });
  await expect.poll(() => sectionsOf('.space-open .list:not(.pinned)')).toEqual(['rule left:orca', 'rule bookmarks', 'rule rest', 'tab Home page']);
  await settled(mozel.chrome, '.sidebar-right');
  expect(await sectionsOf('.sidebar-right .list')).toEqual(before);
  expect((await snap()).activeSpaceId).toBe('space-b');
});

test('a conversation pressed on the right opens on the stage in the space in front: it moves into that space’s folder of its project, and the right list keeps one folder', async () => {
  const a1 = (await itemOf('orca-a1'))!;
  const lantern = path.join(base, 'lantern');
  expect((await spaceOf('space-a')).itemIds).toContain(a1);
  await rowOf(a1).click();
  await expect.poll(async () => (await spaceOf('space-b')).activeItemId).toBe(a1);
  expect((await snap()).activeSpaceId).toBe('space-b');
  const home = await spaceOf('space-b');
  expect(home.itemIds).toContain(a1);
  const folder = home.groups.find((group) => group.root === lantern);
  expect(folder).toBeDefined();
  expect(home.groupOf[a1]).toBe(folder!.id);
  expect((await spaceOf('space-a')).itemIds).not.toContain(a1);
  // Drawn once: the project is one folder on the right whichever spaces hold parts of it, and its row is the one in front.
  await expect(mozel.chrome.locator('.sidebar-right .tab-group-head .name', { hasText: /^Lantern Glass Study$/ })).toHaveCount(1);
  await expect(rowOf(a1)).toHaveClass(/\bactive\b/);
  await expect.poll(() => sectionsOf('.sidebar-right .list')).toContain('  tab Fix the flaky drag test');
  // The conversation screen is on the stage; the left list still shows Home's page only.
  await expect(mozel.chrome.locator('.pane[data-kind="agent"]')).toBeVisible();
  expect(await sectionsOf('.space-open .list:not(.pinned)')).toEqual(['rule left:orca', 'rule bookmarks', 'rule rest', 'tab Home page']);
  await shoot('right-conversation-dark', 'dark');
  // A page of the cube's project the same way.
  await rowOf('p0').click();
  await expect.poll(async () => (await spaceOf('space-b')).activeItemId).toBe('p0');
  expect((await spaceOf('space-b')).groups.some((group) => group.name === 'atlas')).toBe(true);
  await expect(mozel.chrome.locator('.sidebar-right .tab-group-head .name', { hasText: /^atlas$/ })).toHaveCount(1);
  // Back in Work, the right list reads the same.
  await bridge('space:activate', { spaceId: 'space-a' });
  await expect.poll(() => sectionsOf('.space-open .list:not(.pinned)')).toContain('tab Page 01');
  await settled(mozel.chrome, '.sidebar-right');
  expect(await sectionsOf('.sidebar-right .list')).toEqual([
    'rule host:orca', 'rule kind:orca:agents',
    'folder atlas',
    '  tab Atlas docs',
    '  tab Atlas dev',
    'folder Lantern Glass Study',
    '  tab Measure every material against the floor at the narrowest width',
    '  tab Fix the flaky drag test',
  ]);
  await pointerAway();
});

test('the keyboard walks the right list and Return opens; a page dragged from the left joins a project’s folder on the right; a row dragged within the right moves', async () => {
  const { chrome } = mozel;
  const a1 = (await itemOf('orca-a1'))!;
  const a2 = (await itemOf('orca-a2'))!;
  await rightList().focus();
  await expect(rightList()).toBeFocused();
  // The arrows go on from the row last pressed (Atlas dev): up to the first stop, the host's first folder's head (atlas,
  // Orca's), then down through its rows to the other folder's head and its conversations.
  await chrome.keyboard.press('ArrowDown');
  const ring = chrome.locator('.sidebar-right .kbd');
  await expect(ring).toHaveCount(1);
  for (let step = 0; step < 6; step += 1) await chrome.keyboard.press('ArrowUp');
  await expect(ring).toHaveClass(/\btab-group-head\b/);
  await expect(ring.locator('.name')).toHaveText('atlas');
  for (let step = 0; step < 3; step += 1) await chrome.keyboard.press('ArrowDown');
  await expect(ring.locator('.name')).toHaveText('Lantern Glass Study');
  await chrome.keyboard.press('ArrowDown');
  await expect(ring).toHaveAttribute('data-id', a2);
  await chrome.keyboard.press('ArrowDown');
  await expect(ring).toHaveAttribute('data-id', a1);
  // Nothing of the left list wears the ring.
  await expect(chrome.locator('.space-open .kbd')).toHaveCount(0);
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await spaceOf('space-a')).activeItemId).toBe(a1);
  expect((await snap()).activeSpaceId).toBe('space-a');
  // Page 02, from the left, onto atlas's head on the right: it is the project's now, and leaves the left list.
  const from = await centre('.space-open .list .item[data-id="o1"]');
  const head = '.sidebar-right .tab-group[data-group="g-atlas"] > .tab-group-head';
  const to = await centre(head);
  expect([from.reach, to.reach]).toEqual([true, true]);
  await drag(from, to, async () => (await chrome.locator(`${head}.drop`).count()) === 1);
  await expect.poll(async () => (await spaceOf('space-a')).groupOf['o1']).toBe('g-atlas');
  await expect(chrome.locator('.space-open .list .item[data-id="o1"]')).toHaveCount(0);
  await expect(rowOf('o1')).toBeVisible();
  // Atlas docs, within the right, let go under Page 02: the folder's rows are in the new order. (Read once the rows have
  // glided into place and the pointer is off them.)
  await pointerAway();
  await settled(chrome, '.sidebar-right', 400);
  const docs = await centre('.sidebar-right .item[data-id="p1"]');
  const below = await centre('.sidebar-right .item[data-id="o1"]');
  expect([docs.reach, below.reach]).toEqual([true, true]);
  await drag(docs, { x: below.x, y: below.y + 10 }, async () => (await chrome.locator('.sidebar-right .item[data-id="o1"].drop-after').count()) === 1);
  await expect
    .poll(async () => {
      const now = await sectionsOf('.sidebar-right .list');
      return now.indexOf('  tab Atlas docs') === now.indexOf('  tab Page 02') + 1;
    })
    .toBe(true);
  await pointerAway();
});

test('a host’s section folds by its sign, kept as the window’s and not a space’s; the right sidebar’s width and shape come back after a quit; the View menu brings it back', async () => {
  const { chrome } = mozel;
  await rule('orca').locator('.rule-sign').click();
  await expect(chrome.locator('.sidebar-right .tab-group[data-host="orca"]')).toHaveCount(0);
  await expect(rule('orca')).toHaveClass(/\bfolded\b/);
  await expect.poll(async () => (await shell()).projectFolds).toEqual(['host:orca']);
  expect((await spaceOf('space-a')).folds).toEqual([]);
  // Wider by a drag of its handle, at its left edge: the handle goes left, the sidebar grows.
  const handle = await centre('.sidebar-right .sidebar-resizer');
  const was = (await box('.sidebar-right')).width;
  await chrome.mouse.move(handle.x, handle.y);
  await chrome.mouse.down();
  await chrome.mouse.move(handle.x - 60, handle.y, { steps: 6 });
  await chrome.mouse.up();
  await expect.poll(async () => Math.round((await box('.sidebar-right')).width)).toBe(Math.round(was) + 60);
  const width = await widthVar();
  await expect.poll(async () => (await shell()).projectsWidth).toBe(Math.round(was) + 60);
  // Folded away by its button: gone from the window, the stage reaching the right edge.
  await right().locator('.titlebar .iconbtn').click();
  await expect(chrome.locator('.app')).toHaveClass(/\bprojects-hidden\b/);
  await expect(right()).toBeHidden();
  await expect.poll(async () => (await shell()).projects).toBe('hidden');
  const stage = await box('.stage');
  const app = await box('.app');
  expect(Math.round(app.right - stage.right)).toBe(8);
  // The left sidebar is untouched by it.
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  // A quit and a start: hidden, the width kept, the fold kept.
  await mozel.close();
  mozel = await launch();
  await expect(mozel.chrome.locator('.app')).toHaveClass(/\bprojects-hidden\b/);
  await expect(right()).toBeHidden();
  expect(await widthVar()).toBe(width);
  await menuCommand(mozel, 'Fold or Unfold Projects');
  await expect(right()).toBeVisible();
  await expect(mozel.chrome.locator('.app')).not.toHaveClass(/\bprojects-hidden\b/);
  expect(Math.round((await box('.sidebar-right')).width)).toBe(Math.round(was) + 60);
  await expect.poll(() => itemOf('orca-a1')).not.toBeNull();
  await expect(rule('orca')).toHaveClass(/\bfolded\b/);
  await expect(mozel.chrome.locator('.sidebar-right .tab-group[data-host="orca"]')).toHaveCount(0);
  await rule('orca').locator('.rule-sign').click();
  await expect(mozel.chrome.locator('.sidebar-right .tab-group[data-host="orca"]')).toHaveCount(2);
  await expect.poll(async () => (await shell()).projectFolds).toEqual([]);
  await pointerAway();
});

test('the words on the glass of the right sidebar hold the floor under its flat shade, in both appearances, every colour and share, at the narrowest and widest width, with long names; pictures of the window at the size it opens with, narrow and wide, both sidebars open and one closed', async () => {
  test.setTimeout(420_000);
  const { chrome } = mozel;
  // The size the window opened with (a first run: 1560 × 820 within the screen), for its pictures.
  const opened = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.getSize());
  // The longest names: a page of the cube's project and a conversation's title cut at every width.
  await bridge('item:rename', { itemId: 'p1', title: 'Atlas docs: the whole reference of every material, every finish and every width' });
  await expect(rowOf('p1').locator('.label')).toHaveText(/^Atlas docs: the whole reference/);
  // No pool of light lies under the right sidebar any more: the glass under a flat shade alone.
  expect(await chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar-right')!, '::before').backgroundImage)).not.toContain('radial-gradient');
  await pointerAway();
  const read = await rightSidebarOnGlass(chrome, '.sidebar-right .list', '.sidebar-right .item .label');
  const lowest = Object.fromEntries(Object.entries(read).map(([name, one]) => [name, Number(one.low.toFixed(2))]));
  console.log(`lowest ${JSON.stringify(lowest)}; weakest: ${Object.entries(read).reduce((a, b) => (b[1].low < a[1].low ? b : a))[1].which}`);
  expect(Object.keys(read)).toHaveLength(64);
  for (const [name, one] of Object.entries(read)) expect(one.lines, `${name}: lines read`).toBeGreaterThan(5);
  expect(Object.entries(read).filter(([, one]) => one.low < 4.5).map(([name, one]) => `${name}: ${one.low.toFixed(2)} (${one.which})`)).toEqual([]);
  await bridge('item:rename', { itemId: 'p1', title: 'Atlas docs' });
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await settled(chrome, '.sidebar-right');
    // The window at the size it opened with; narrow and wide, both sidebars open; then each closed by itself.
    await windowSize(opened[0]!, opened[1]!);
    await shoot(`window-default-both-${scheme}`, scheme);
    await windowSize(1000, 680);
    await shoot(`window-narrow-both-${scheme}`, scheme);
    await windowSize(1500, 900);
    await shoot(`window-wide-both-${scheme}`, scheme);
    await menuCommand(mozel, 'Fold or Unfold Sidebar');
    await expect(chrome.locator('.app')).toHaveClass(/\bsidebar-hidden\b/);
    await settled(chrome, '.app', 400);
    // The right sidebar stays where it is, at the window's right edge, while the left is away (the left's rules must not
    // take the right one with them).
    await expect(right()).toBeVisible();
    expect(Math.round((await box('.sidebar-right')).right)).toBe(Math.round((await box('.app')).right));
    await shoot(`window-wide-left-closed-${scheme}`, scheme);
    await menuCommand(mozel, 'Fold or Unfold Sidebar');
    await expect(chrome.locator('.app')).not.toHaveClass(/\bsidebar-hidden\b/);
    await menuCommand(mozel, 'Fold or Unfold Projects');
    await expect(chrome.locator('.app')).toHaveClass(/\bprojects-hidden\b/);
    await settled(chrome, '.app', 400);
    await shoot(`window-wide-right-closed-${scheme}`, scheme);
    await menuCommand(mozel, 'Fold or Unfold Projects');
    await expect(chrome.locator('.app')).not.toHaveClass(/\bprojects-hidden\b/);
  }
  if (SHOTS) writeFileSync(path.join(SHOTS, 'right-contrast.json'), JSON.stringify(lowest, null, 2));
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'system' });
});
