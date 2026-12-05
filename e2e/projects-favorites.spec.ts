// The right sidebar's tiles, pinned rows and search: a row of tiles at the very top, one a project. A project made a
// tile stands only as the tile, its own mark with its host's at its top left, and leaves the host lists; a pinned
// project, conversation or page stands under the pin's rule. Added by menu and by drag, reordered, dragged out again;
// at work and Needs you on the tile; kept across a quit; a host turned off dims them with the words of why and drops
// none. The right's search narrows projects, conversations and pins (its bots: orca-bots.spec.ts). Against a stand-in
// host as Orca (main/host-stand-in.ts), T3's stand-in (e2e/fixtures) and a seeded profile with a project of the
// cube's. Pictures go into MOZEL_SHOTS when set.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import type { StandInSpec } from '../src/main/host-stand-in.ts';
import { launchMozel, pressInMenu, settled, startServer, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
let base = '';
let userData = '';
let standInFile = '';
let t3: FakeT3;
const pages: Record<string, string> = {};
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Entry = { id: string; place: 'favorite' | 'pinned'; ref: { kind: string; root?: string; threadId?: string; page?: string }; title: string };
type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null }> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string; pinned?: boolean; page?: string }>;
  pinboard?: Entry[];
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
/** The pinboard as words: place, kind and name, in order. */
const board = async () => ((await snap()).pinboard ?? []).map((entry) => `${entry.place} ${entry.ref.kind} ${entry.title}`);
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const groupOf = async (root: string): Promise<string> => (await snap()).spaces.flatMap((space) => space.groups).find((group) => group.root === root)!.id;
const rowOf = (itemId: string) => mozel.chrome.locator(`.sidebar-right .list .item[data-id="${itemId}"]`);
const headOf = (groupId: string) => `.sidebar-right .list .tab-group[data-group="${groupId}"] > .tab-group-head`;
const tile = (kind: string) => mozel.chrome.locator(`.sidebar-right .pb-tiles .pb-tile[data-kind="${kind}"]`);
const pointerAway = () => mozel.chrome.mouse.move(700, 400);

/** The tiles, then the right list, top to bottom, as words: a tile by its kind and name, a rule, a folder, a row. */
const rightOf = () =>
  mozel.chrome.evaluate(() => {
    const out: string[] = [];
    const shown = (el: Element): boolean => el.getClientRects().length > 0;
    for (const t of document.querySelectorAll<HTMLElement>('.sidebar-right .pb-tiles .pb-tile')) out.push(`tile ${t.dataset['kind']} ${(t.getAttribute('aria-label') ?? '').split(',')[0]}`);
    const walk = (parent: Element, indent: string): void => {
      for (const child of parent.children) {
        if (!shown(child) || child.classList.contains('indicator')) continue;
        const el = child as HTMLElement;
        if (el.classList.contains('side-rule')) out.push(`rule ${el.classList.contains('host-rule') ? `host:${el.dataset['host']}` : el.classList.contains('kind-rule') ? `kind:${el.dataset['host']}:${el.dataset['kind']}` : el.classList.contains('proj-rule') ? 'projects' : el.classList.contains('pb-pin-rule') ? 'pinned' : '?'}`);
        else if (el.classList.contains('pb-pins') || el.classList.contains('pb-pin')) walk(el, indent);
        else if (el.classList.contains('tab-group')) {
          out.push(`${indent}folder ${el.querySelector('.tab-group-head .name')?.textContent ?? ''}`);
          for (const row of el.querySelectorAll<HTMLElement>(':scope > .item')) out.push(`${indent}  tab ${row.querySelector('.label')?.textContent ?? ''}`);
        } else if (el.classList.contains('item')) out.push(`${indent}tab ${el.querySelector('.label')?.textContent ?? ''}${el.classList.contains('pb-away') ? ` (${el.querySelector('.pb-why')?.textContent ?? ''})` : ''}`);
      }
    };
    walk(document.querySelector('.sidebar-right .list')!, '');
    return out;
  });

const standIn = (spec: StandInSpec): void => {
  writeFileSync(`${standInFile}.tmp`, JSON.stringify(spec));
  renameSync(`${standInFile}.tmp`, standInFile);
};
const LANTERN = 'Lantern Glass Study';
const HARBOR = 'Harbor';
const LONG = 'Measure every material against the floor at the narrowest width';
const SPEC = (status: { a1?: 'idle' | 'failed' } = {}): StandInSpec => ({
  hostId: 'orca',
  version: '0.4.0',
  projects: [
    { id: 'p-lantern', title: LANTERN, root: path.join(base, 'lantern') },
    { id: 'p-harbor', title: HARBOR, root: path.join(base, 'harbor') },
    // atlas is Orca's too: the right lists only what a linked host knows.
    { id: 'p-atlas', title: 'atlas', root: path.join(base, 'repos', 'atlas') },
  ],
  threads: [
    { id: 'a1', projectId: 'p-lantern', title: 'Fix the flaky drag test', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: status.a1 ?? 'idle' },
    { id: 'a2', projectId: 'p-lantern', title: 'Lantern at work', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running' },
    { id: 'b1', projectId: 'p-harbor', title: 'Harbor notes', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'idle' },
    { id: 'b2', projectId: 'p-harbor', title: LONG, providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'idle' },
  ],
});

/** Two spaces: Work holds a project of the cube's (atlas, two pages) and a page; Home one page. */
function seed(root: string, origin: string): string {
  const dir = mkdtempSync(path.join(root, 'profile-'));
  const atlas = path.join(root, 'repos', 'atlas');
  mkdirSync(atlas, { recursive: true });
  const items: Record<string, unknown> = {};
  const web = (id: string, title: string) => {
    pages[`/${id}`] = `<title>${title}</title><p>${title}</p>`;
    items[id] = { kind: 'web', id, url: `${origin}/${id}`, title, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null };
  };
  web('p0', 'Atlas dev');
  web('p1', 'Atlas docs');
  web('o0', 'Page 01');
  web('h0', 'Home page');
  const state = {
    version: 1,
    spaces: [
      { id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds: ['p0', 'p1', 'o0'], activeItemId: 'o0', projectRoot: null, splits: [], groups: [{ id: 'g-atlas', name: 'atlas', collapsed: false, favoriteId: null, root: atlas }], groupOf: { p0: 'g-atlas', p1: 'g-atlas' }, lens: null, order: 'arranged' },
      { id: 'space-b', name: 'Home', glyph: null, icon: null, accent: null, private: false, itemIds: ['h0'], activeItemId: 'h0', projectRoot: null, splits: [], groups: [], groupOf: {}, lens: null, order: 'arranged' },
    ],
    activeSpaceId: 'space-a',
    items,
    favorites: [],
    archived: [],
    lastActive: {},
    bookmarks: [],
    collapsedFolders: [],
  };
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  return dir;
}

const launch = () =>
  launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_HOST_STAND_IN: standInFile, MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
/** The middle of what a selector finds (or a point given in it), and whether the pointer there would reach it. */
const point = async (selector: string, at: { x?: number; y?: number } = {}) => {
  // Rows glide for a moment after a change (FLIP): read where they stand once the list is still.
  await settled(mozel.chrome, '.sidebar-right', 300);
  const found = await mozel.chrome.evaluate(([sel, rel]) => {
    const el = document.querySelector(sel)!;
    const r = el.getBoundingClientRect();
    const p = { x: Math.round(r.left + (rel.x ?? r.width / 2)), y: Math.round(r.top + (rel.y ?? r.height / 2)) };
    return { ...p, reach: el.contains(document.elementFromPoint(p.x, p.y)) };
  }, [selector, at] as const);
  expect(found.reach, `${selector} is under the pointer`).toBe(true);
  return found;
};
/** A drag with the mouse, moving once more at the end inside the poll (a driven drag says "over" only when it moves). */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, until: () => Promise<boolean>): Promise<void> {
  const { chrome } = mozel;
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  // The pin's rule may come a frame after the drag began: wait for the list to stand still before going on.
  await chrome.waitForTimeout(120);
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
const marked = (selector: string) => () => mozel.chrome.evaluate((sel) => document.querySelector(sel) !== null, selector);
const shoot = async (name: string, scheme: 'dark' | 'light'): Promise<void> => {
  if (!SHOTS) return;
  const ground = await mozel.chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
  await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = (await mozel.chrome.locator('.sidebar-right').boundingBox())!;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 560) } });
  await ground.evaluate((node) => (node as Element).remove());
};

/**
 * How a host's mark reads at the corner of a tile, from the window's own pixels (`capturePage`): its glyph against its
 * square (the lightest and darkest fifth of its pixels), and its square's body against the ring just outside it.
 */
const markReads = async (hostId: string): Promise<{ glyph: number; edge: number }> => {
  await settled(mozel.chrome, '.sidebar-right', 300);
  const r = await mozel.chrome.evaluate((h) => {
    const b = document.querySelector(`.sidebar-right .pb-tile .pb-host[data-host="${h}"]`)!.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  }, hostId);
  return mozel.app.evaluate(async ({ BrowserWindow }, given) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    // The chrome page may be zoomed (Settings' interface size): its pixels are the window's times the zoom.
    const z = win.webContents.getZoomFactor();
    const box = { x: given.x * z, y: given.y * z, w: given.w * z, h: given.h * z };
    const pad = 4;
    const image = await win.webContents.capturePage({ x: Math.floor(box.x - pad), y: Math.floor(box.y - pad), width: Math.ceil(box.w + 2 * pad), height: Math.ceil(box.h + 2 * pad) });
    const size = image.getSize();
    const scale = size.width / Math.ceil(box.w + 2 * pad);
    const bits = image.toBitmap();
    const lum = (x: number, y: number): number => {
      const i = (Math.round(y) * size.width + Math.round(x)) * 4;
      const c = [bits[i + 2]!, bits[i + 1]!, bits[i]!].map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const ratio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const mean = (xs: number[]): number => xs.reduce((sum, x) => sum + x, 0) / Math.max(1, xs.length);
    const inside: number[] = [];
    const ring: number[] = [];
    const x0 = pad * scale;
    const x1 = (pad + box.w) * scale;
    const corner = 3 * scale;
    for (let y = 0; y < size.height; y += 1)
      for (let x = 0; x < size.width; x += 1) {
        const inX = x >= x0 && x < x1;
        const inY = y >= x0 && y < (pad + box.h) * scale;
        const nearCorner = (x < x0 + corner || x >= x1 - corner) && (y < x0 + corner || y >= (pad + box.h) * scale - corner);
        if (inX && inY) {
          inside.push(lum(x, y));
        } else {
          // The band just outside it, on its right and bottom (its top and left stand over the sidebar's ground).
          const dx = x >= x1 ? x - x1 : -1;
          const dy = y >= (pad + box.h) * scale ? y - (pad + box.h) * scale : -1;
          if ((dx >= 0 && dx < 1.5 * scale && inY && !nearCorner) || (dy >= 0 && dy < 1.5 * scale && inX && !nearCorner)) ring.push(lum(x, y));
        }
      }
    const sorted = [...inside].sort((a, b) => a - b);
    const fifth = Math.max(1, Math.floor(sorted.length / 5));
    // The square's body: the darkest third of it (a mark's square may stand inside a clear margin of its picture).
    const body = mean(sorted.slice(0, Math.max(1, Math.floor(sorted.length / 3))));
    return { glyph: ratio(mean(sorted.slice(-fifth)), mean(sorted.slice(0, fifth))), edge: ratio(body, mean(ring)) };
  }, r);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-projects-favorites-')));
  mkdirSync(path.join(base, 'lantern'));
  mkdirSync(path.join(base, 'harbor'));
  site = await startServer(pages);
  userData = seed(base, site.url);
  standInFile = path.join(base, 'stand-in.json');
  standIn(SPEC());
  // T3's stand-in waits, off, for the last test (two hosts side by side).
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await expect.poll(() => itemOf('orca-b2')).not.toBeNull();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel?.close();
  await site?.close();
  await t3?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('tiles at the very top hold projects: the project’s own mark, its host’s at its top left; it leaves the list; at work and Needs you on it', async () => {
  const { chrome } = mozel;
  // Nothing yet: one empty tile with the star, above the search and the list, as the left's favorites.
  await expect(chrome.locator('.sidebar-right .pb-tiles .pb-empty')).toBeVisible();
  const [tilesBox, searchBox, listBox] = await Promise.all([chrome.locator('.sidebar-right .pb-tiles').boundingBox(), chrome.locator('.sidebar-right .pr-search').boundingBox(), chrome.locator('.sidebar-right .list').boundingBox()]);
  expect(tilesBox!.y + tilesBox!.height).toBeLessThanOrEqual(searchBox!.y + 1);
  expect(searchBox!.y + searchBox!.height).toBeLessThanOrEqual(listBox!.y + 1);
  // A conversation's menu has no tile to offer (only its pin): the tiles are projects.
  const a2 = (await itemOf('orca-a2'))!;
  const items = await pressInMenu(mozel, () => rowOf(a2).click({ button: 'right' }));
  expect(items).toContain('Pin');
  expect(items).not.toContain('Add to Favorites');
  // The project's folder's menu: Add to Favorites. Its folder leaves the list, with what is in it.
  const lantern = await groupOf(path.join(base, 'lantern'));
  await pressInMenu(mozel, () => chrome.locator(headOf(lantern)).click({ button: 'right' }), 'Add to Favorites');
  await expect(tile('project')).toHaveCount(1);
  await expect(chrome.locator(headOf(lantern))).toHaveCount(0);
  await expect(rowOf(a2)).toHaveCount(0);
  expect(await rightOf()).toEqual([`tile project ${LANTERN}`, 'rule host:orca', 'rule kind:orca:agents', 'folder atlas', '  tab Atlas dev', '  tab Atlas docs', `folder ${HARBOR}`, '  tab Harbor notes', `  tab ${LONG}`]);
  expect(await board()).toEqual([`favorite project ${LANTERN}`]);
  // Its own mark (Orca gave it none: its monogram), Orca's mark at its top left; its run at work, in its other corner.
  await expect(tile('project').locator('.glyph.proj')).toHaveCount(1);
  await expect(tile('project').locator('img.pb-host')).toHaveAttribute('data-host', 'orca');
  await expect(tile('project').locator('.pb-state.bead.works')).toHaveCount(1);
  await expect(tile('project')).toHaveAttribute('aria-label', `${LANTERN}, Orca, At work, open`);
  const [face, host] = await Promise.all([tile('project').boundingBox(), tile('project').locator('img.pb-host').boundingBox()]);
  expect(host!.x).toBeLessThan(face!.x + 4);
  expect(host!.y).toBeLessThan(face!.y + 4);
  // One of its conversations stops on an error: the tile calls (Needs you) before it says at work.
  standIn(SPEC({ a1: 'failed' }));
  await expect(tile('project').locator('.pb-state.dot.attention')).toHaveCount(1);
  await expect(tile('project')).toHaveAttribute('aria-label', `${LANTERN}, Orca, Needs you, open`);
  // A page or a conversation is no tile: asked for one, the answer says so; a page is pinned instead.
  const refused = await chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke('pinboard:add', { place: 'favorite', groupId: 'g-atlas', page: 'changes' }).then(() => '', (error: unknown) => String(error)));
  expect(refused).toMatch(/Only a project can be a favorite/);
  await bridge('pinboard:add', { place: 'pinned', groupId: 'g-atlas', page: 'changes' });
  await expect.poll(rightOf).toContain('tab atlas · Changes');
  await shoot('favorites-tiles-dark', 'dark');
});

test('a press opens it in the space in front: the project’s tile its Overview, a pinned page that page, a pinned conversation as its row does', async () => {
  const { chrome } = mozel;
  const a2 = (await itemOf('orca-a2'))!;
  await bridge('item:pin', { itemId: a2, pinned: true });
  await expect.poll(rightOf).toContain('tab Lantern at work');
  await bridge('space:activate', { spaceId: 'space-b' });
  const front = async () => {
    const s = await snap();
    const item = s.items[s.spaces.find((space) => space.id === s.activeSpaceId)!.activeItemId ?? ''];
    return `${s.activeSpaceId} ${item?.kind} ${item?.page ?? item?.title}`;
  };
  await tile('project').click();
  await expect.poll(front).toBe('space-b project home');
  await expect(tile('project')).toHaveClass(/\bactive\b/);
  await chrome.locator('.sidebar-right .pb-pins .pb-row', { hasText: /^atlas · Changes$/ }).click();
  await expect.poll(front).toBe('space-b project changes');
  await expect(tile('project')).not.toHaveClass(/\bactive\b/);
  await rowOf(a2).click();
  await expect.poll(front).toBe('space-b agent Lantern at work');
  await expect(chrome.locator('.pane[data-kind="agent"]')).toBeVisible();
  await expect(rowOf(a2)).toHaveClass(/\bactive\b/);
  await bridge('space:activate', { spaceId: 'space-a' });
  await pointerAway();
});

test('pins: from a row’s menu and by drag; reordered by drag; a project’s folder dragged onto the tiles; the tiles reordered; out again onto the list', async () => {
  const { chrome } = mozel;
  const b1 = (await itemOf('orca-b1'))!;
  const b2 = (await itemOf('orca-b2'))!;
  await pressInMenu(mozel, () => rowOf(b1).click({ button: 'right' }), 'Pin');
  await expect.poll(board).toEqual([`favorite project ${LANTERN}`, 'pinned page atlas', 'pinned conversation Lantern at work', 'pinned conversation Harbor notes']);
  expect((await snap()).items[b1]!.pinned).toBe(true);
  // A Orca conversation has no pin Orca takes: Mozel keeps it, and nothing takes it back a moment later.
  await chrome.waitForTimeout(800);
  expect(await board()).toContain('pinned conversation Harbor notes');
  await expect(chrome.locator(`.sidebar-right .tab-group .item[data-id="${b1}"]`)).toHaveCount(0);
  // Dragged by its row onto the pinned rows, below the last: pinned too.
  const from = await point(`.sidebar-right .list .item[data-id="${b2}"]`);
  const to = await point(`.sidebar-right .pb-pins .item[data-id="${b1}"]`, { y: 30 });
  await drag(from, to, marked('.sidebar-right .pb-pin.drop-after'));
  await expect.poll(async () => (await board()).slice(1)).toEqual(['pinned page atlas', 'pinned conversation Lantern at work', 'pinned conversation Harbor notes', `pinned conversation ${LONG}`]);
  await expect(chrome.locator(`.sidebar-right .tab-group .item[data-id="${b2}"]`)).toHaveCount(0);
  // Reordered: the long one dragged above the first.
  const second = await point(`.sidebar-right .pb-pins .item[data-id="${b2}"]`);
  const top = await point('.sidebar-right .pb-pins .pb-pin:first-child', { y: 3 });
  await drag(second, top, marked('.sidebar-right .pb-pin.drop-before'));
  await expect.poll(async () => (await board()).slice(1)).toEqual([`pinned conversation ${LONG}`, 'pinned page atlas', 'pinned conversation Lantern at work', 'pinned conversation Harbor notes']);
  // A tile takes a project only: a conversation carried over the tiles marks nothing.
  // atlas's folder dragged onto the tiles: a tile, at the end, with its host's mark (Orca's); its folder leaves the list.
  const head = await point(headOf('g-atlas'));
  const row = await point('.sidebar-right .pb-tiles', { x: 200, y: 18 });
  await drag(head, row, marked('.sidebar-right .pb-tiles.drop'));
  await expect.poll(async () => (await board()).slice(0, 2)).toEqual([`favorite project ${LANTERN}`, 'favorite project atlas']);
  await expect(chrome.locator(headOf('g-atlas'))).toHaveCount(0);
  await expect(chrome.locator('.sidebar-right .pb-cell:last-child .pb-host')).toHaveCount(1);
  // The tiles reordered: atlas carried before the first.
  const atlas = await point('.sidebar-right .pb-cell:last-child .pb-tile');
  const first = await point('.sidebar-right .pb-cell:first-child', { x: 4 });
  await drag(atlas, first, marked('.sidebar-right .pb-cell.drop-before'));
  await expect.poll(async () => (await board()).slice(0, 2)).toEqual(['favorite project atlas', `favorite project ${LANTERN}`]);
  // Out again: atlas's tile let go on the list, and Harbor notes' pinned row too; each is back in its list.
  const listFoot = async () => point('.sidebar-right .list', { y: (await chrome.locator('.sidebar-right .list').boundingBox())!.height - 12 });
  await drag(await point('.sidebar-right .pb-cell:first-child .pb-tile'), await listFoot(), marked('.sidebar-right.pb-carrying'));
  await expect(chrome.locator(headOf('g-atlas'))).toHaveCount(1);
  await drag(await point(`.sidebar-right .pb-pins .item[data-id="${b1}"]`), await listFoot(), marked('.sidebar-right.pb-carrying'));
  await expect.poll(board).toEqual([`favorite project ${LANTERN}`, `pinned conversation ${LONG}`, 'pinned page atlas', 'pinned conversation Lantern at work']);
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', `tab ${LONG}`, 'tab atlas · Changes', 'tab Lantern at work', 'rule host:orca', 'rule kind:orca:agents', 'folder atlas', '  tab Atlas dev', '  tab Atlas docs', `folder ${HARBOR}`, '  tab Harbor notes']);
  expect((await snap()).items[b1]!.pinned).toBe(false);
  await pointerAway();
});

test('the right’s own search, under the tiles: projects, conversations and pins narrow to the words; Return opens the first; Escape gives everything back; the left keeps its own', async () => {
  const { chrome } = mozel;
  const field = chrome.locator('.sidebar-right .pr-search-input');
  await expect(field).toHaveAttribute('placeholder', 'Search projects');
  await expect(chrome.locator('.space-open .search-row .filter-input')).toHaveAttribute('placeholder', 'Search tabs');
  await field.click();
  await field.fill('notes');
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule host:orca', 'rule kind:orca:agents', `folder ${HARBOR}`, '  tab Harbor notes']);
  await expect(chrome.locator('.sidebar-right .pr-search')).toHaveClass(/\bon\b/);
  // A project's name finds its folder whole; a pinned page by its words.
  await field.fill('atlas');
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', 'tab atlas · Changes', 'rule host:orca', 'rule kind:orca:agents', 'folder atlas', '  tab Atlas dev', '  tab Atlas docs']);
  // A conversation by its words (its folder's last parts among them): the pinned one too.
  await field.fill('harbor');
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', `tab ${LONG}`, 'rule host:orca', 'rule kind:orca:agents', `folder ${HARBOR}`, '  tab Harbor notes']);
  await field.fill('nothing like this');
  await expect(chrome.locator('.sidebar-right .projects-empty')).toHaveText('Nothing matches');
  await expect(chrome.locator('.sidebar-right .projects-empty')).toBeVisible();
  // Said right under the search, not at the foot of the column.
  const [said, row] = await Promise.all([chrome.locator('.sidebar-right .projects-empty').boundingBox(), chrome.locator('.sidebar-right .pr-search').boundingBox()]);
  expect(said!.y - (row!.y + row!.height)).toBeLessThan(24);
  await shoot('favorites-search-empty-dark', 'dark');
  // Return opens the first row that matches.
  await field.fill('notes');
  await expect.poll(rightOf).toContain('  tab Harbor notes');
  await field.press('Enter');
  const b1 = (await itemOf('orca-b1'))!;
  await expect.poll(async () => (await snap()).spaces.find((space) => space.id === 'space-a')!.activeItemId).toBe(b1);
  // Escape: the words go, everything is back, the keyboard is in the list.
  await field.focus();
  await field.press('Escape');
  await expect(field).toHaveValue('');
  await expect(chrome.locator('.sidebar-right .list')).toBeFocused();
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', `tab ${LONG}`, 'tab atlas · Changes', 'tab Lantern at work', 'rule host:orca', 'rule kind:orca:agents', 'folder atlas', '  tab Atlas dev', '  tab Atlas docs', `folder ${HARBOR}`, '  tab Harbor notes']);
  await pointerAway();
});

test('after a quit they come back as they were; a host turned off dims its tiles and pins with the words of why, drops none, and they are whole again when it is back', async () => {
  const before = await board();
  await mozel.close();
  mozel = await launch();
  await expect.poll(() => itemOf('orca-b2')).not.toBeNull();
  await expect.poll(board).toEqual(before);
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', `tab ${LONG}`, 'tab atlas · Changes', 'tab Lantern at work', 'rule host:orca', 'rule kind:orca:agents', 'folder atlas', '  tab Atlas dev', '  tab Atlas docs', `folder ${HARBOR}`, '  tab Harbor notes']);
  // Orca turned off: its tabs go, its places stay, dimmed, saying why; its folders, now no linked host's, are not the
  // right sidebar's.
  standIn({ ...SPEC(), enabled: false });
  await expect(mozel.chrome.locator('.sidebar-right .pb-tile[data-kind="project"].away')).toHaveAttribute('title', `${LANTERN} · Orca · Orca is off`);
  await expect.poll(rightOf).toEqual([`tile project ${LANTERN}`, 'rule pinned', `tab ${LONG} (Orca is off)`, 'tab atlas · Changes (Orca is off)', 'tab Lantern at work (Orca is off)']);
  expect(await board()).toEqual(before);
  // Pressed while off, it says why and opens nothing.
  await mozel.chrome.locator('.sidebar-right .pb-row.pb-away', { hasText: /^Lantern at work/ }).click();
  await expect(mozel.chrome.locator('.toast')).toContainText('Orca is off');
  await shoot('favorites-host-off-dark', 'dark');
  standIn(SPEC());
  await expect(mozel.chrome.locator('.sidebar-right .pb-tile.away, .sidebar-right .pb-row.pb-away')).toHaveCount(0);
  const b2 = (await itemOf('orca-b2'))!;
  await expect(mozel.chrome.locator(`.sidebar-right .pb-pins .item[data-id="${b2}"]`)).toHaveCount(1);
  expect((await snap()).items[b2]!.pinned).toBe(true);
  await pointerAway();
});

test('the words hold the floor in both appearances at the narrowest and the widest width, with the longest names; with the host off too; pictures', async () => {
  const { chrome } = mozel;
  const lowest: Record<string, number> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const width of [220, 420]) {
      await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', `${w}px`), width);
      await settled(chrome, '.sidebar-right', 400);
      const read = await wordsOnGlass(chrome, '.sidebar-right .projects', BEHIND_GROUNDS[scheme]);
      expect(read.lines, `${scheme} ${width}: lines read`).toBeGreaterThan(5);
      lowest[`${scheme} ${width}`] = read.low;
      expect(read.low, `${scheme} ${width}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
      // Six tiles a row: every tile whole at the narrowest width; the long pinned name cut by its ellipsis, not wrapped.
      const sizes = await chrome.locator('.sidebar-right .pb-tile').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
      expect(Math.min(...sizes), `${scheme} ${width}: tile width`).toBeGreaterThanOrEqual(24);
      const label = chrome.locator('.sidebar-right .pb-pins .item .label').first();
      expect(Math.round((await label.boundingBox())!.height), `${scheme} ${width}: the long name on one line`).toBeLessThanOrEqual(22);
      await shoot(`favorites-${scheme}-${width}`, scheme);
    }
    // The host off: the dimmed row's name and its words of why hold the floor too, at the narrowest width.
    standIn({ ...SPEC(), enabled: false });
    await expect(chrome.locator('.sidebar-right .pb-row.pb-away .pb-why').first()).toHaveText('Orca is off');
    await chrome.evaluate(() => document.documentElement.style.setProperty('--sidebar-r-w', '220px'));
    await settled(chrome, '.sidebar-right', 400);
    const off = await wordsOnGlass(chrome, '.sidebar-right .projects', BEHIND_GROUNDS[scheme]);
    lowest[`${scheme} 220 host off`] = off.low;
    expect(off.low, `${scheme} host off: ${off.which}`).toBeGreaterThanOrEqual(4.5);
    const whole = await chrome.locator('.sidebar-right .pb-why').evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1));
    expect(whole, `${scheme}: the words of why are whole`).toBe(true);
    await shoot(`favorites-${scheme}-220-host-off`, scheme);
    standIn(SPEC());
    await expect(chrome.locator('.sidebar-right .pb-row.pb-away')).toHaveCount(0);
    await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
  }
  if (SHOTS) writeFileSync(path.join(SHOTS, 'favorites-contrast.json'), JSON.stringify(lowest, null, 2));
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'system' });
});

test('two hosts side by side: each tile wears its own host’s mark, legible at the tile’s size in both appearances', async () => {
  const { chrome } = mozel;
  await bridge('hosts:enable', { hostId: 't3', on: true });
  await bridge('hosts:pair', { hostId: 't3', link: t3.pairingLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((card) => card.kind === 'connected').map((card) => card.hostId).sort(), { timeout: 15_000 }).toEqual(['orca', 't3']);
  await expect.poll(async () => (await snap()).spaces.some((space) => space.groups.some((group) => group.root === t3.projectRoot))).toBe(true);
  const groupId = await groupOf(t3.projectRoot);
  const head = chrome.locator(`.sidebar-right .list .tab-group[data-group="${groupId}"][data-host="t3"] > .tab-group-head`);
  await expect(head).toBeVisible();
  await pressInMenu(mozel, () => head.click({ button: 'right' }), 'Add to Favorites');
  await expect(chrome.locator('.sidebar-right .pb-tile .pb-host')).toHaveCount(2);
  // The first host that knows a project marks it: T3's project, Orca's, each its own.
  expect(await chrome.locator('.sidebar-right .pb-tile .pb-host').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['host']).sort())).toEqual(['orca', 't3']);
  const reads: Record<string, { glyph: number; edge: number }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const width of [220, 420]) {
      await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', `${w}px`), width);
      await settled(chrome, '.sidebar-right', 400);
      for (const hostId of ['t3', 'orca']) {
        const read = await markReads(hostId);
        reads[`${scheme} ${width} ${hostId}`] = read;
        // Its glyph (letters for T3) reads as text does; its square stands off its ring as a graphic must (WCAG 1.4.11).
        expect(read.glyph, `${scheme} ${width} ${hostId}: glyph`).toBeGreaterThanOrEqual(4.5);
        expect(read.edge, `${scheme} ${width} ${hostId}: edge`).toBeGreaterThanOrEqual(3);
      }
      await shoot(`favorites-two-hosts-${scheme}-${width}`, scheme);
    }
    await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
  }
  if (SHOTS) writeFileSync(path.join(SHOTS, 'favorites-marks.json'), JSON.stringify(reads, null, 2));
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'system' });
});
