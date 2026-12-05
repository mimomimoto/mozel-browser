// Drops among the bookmarks. Their part of the list takes a drop anywhere: on the rule (first), on a folder's row (into
// it), on a row's upper or lower half and the hairline under it (before or after it, in its folder), and in the room
// under the last row down to the next rule (at the end). One request to main says the folder and the place together.
// The drawer moves bookmarks the same way.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, settled, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
const pages: Record<string, string> = {};

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; itemIds: string[] }>;
  items: Record<string, { id: string; kind: string; url?: string; title: string }>;
  bookmarks: Array<{ id: string; title: string; folder: string | null; url: string }>;
  favorites: Array<{ id: string; title: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const pointerAway = () => mozel.chrome.mouse.move(900, 400);

function seed(root: string, base: string): string {
  const dir = mkdtempSync(path.join(root, 'profile-'));
  const items: Record<string, unknown> = {};
  const order: string[] = [];
  for (let i = 0; i < 8; i++) {
    const id = `o${i}`;
    const title = `Page ${String(i).padStart(2, '0')}`;
    pages[`/${id}`] = `<title>${title}</title><p>${title}</p>`;
    items[id] = { kind: 'web', id, url: `${base}/${id}`, title, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null };
    order.push(id);
  }
  for (const id of ['b0', 'b1', 'w0', 'w1', 'r0', 'fav']) pages[`/${id}`] = `<title>${id}</title><p>${id}</p>`;
  const state = {
    version: 1,
    spaces: [{ id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds: order, activeItemId: 'o7', projectRoot: null, splits: [], groups: [], groupOf: {}, lens: null, order: 'arranged' }],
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

test.beforeAll(async () => {
  site = await startServer(pages);
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-bookmark-drop-')));
  mozel = await launchMozel(seed(root, site.url), { args: ['--use-mock-keychain'] });
  await expect(mozel.chrome.locator('.list .item[data-id="o0"]')).toBeVisible({ timeout: 30_000 });
  await pointerAway();
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await site?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

/** Two top-level bookmarks, then the folder Work with two: a typical shape. */
const FEW = [
  { id: 'b0', folder: null },
  { id: 'b1', folder: null },
  { id: 'w0', folder: 'Work' },
  { id: 'w1', folder: 'Work' },
];

/** The space's bookmarks are exactly these, in this order; the list at its top, nothing moving. */
async function shelf(entries: Array<{ id: string; folder: string | null }>): Promise<void> {
  for (const bookmark of (await snap()).bookmarks) await bridge('bookmark:remove', { id: bookmark.id });
  for (const entry of entries) await bridge('bookmark:add', { url: `${site.url}/${entry.id}`, title: entry.id, folder: entry.folder });
  await expect.poll(async () => (await snap()).bookmarks.length).toBe(entries.length);
  await mozel.chrome.evaluate(() => ((document.querySelector('.space-open .list:not(.pinned)') as HTMLElement).scrollTop = 0));
  await settled(mozel.chrome, '.sidebar', 300);
  // Rows glide into their places (FLIP) after a change: a place read mid-glide is not where the row ends.
  await expect.poll(() => mozel.chrome.evaluate(() => document.querySelector('.space-open .list:not(.pinned)')!.getAnimations({ subtree: true }).filter((one) => one.playState === 'running' && one.effect?.getComputedTiming().endTime !== Infinity).length)).toBe(0);
}

/** The bookmarks as the section shows them, top to bottom: a folder as [name], a row indented two spaces per level. */
const shown = () =>
  mozel.chrome.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.bookmarks-section > .bmk, .bookmarks-section > .bmk-folder')].map((el) => {
      const depth = Math.round((parseFloat(el.style.paddingLeft) - 9) / 18);
      return `${'  '.repeat(depth)}${el.classList.contains('bmk') ? el.querySelector('.label')?.textContent : `[${el.querySelector('.name')?.textContent}]`}`;
    }),
  );
/** The tabs the list shows, top to bottom. */
const tabs = () => mozel.chrome.evaluate(() => [...document.querySelectorAll('.space-open .list:not(.pinned) > .item .label')].map((el) => el.textContent));

type Point = { x: number; y: number; at: string };
/** What a test points at: a bookmark's row, a tab, a bookmark folder, the drawer's row (at a share of its height), the hairline under a bookmark, the room under the section, the rule's line, the favorite. */
type Target =
  | { row: string; share: number }
  | { tab: string }
  | { folder: string }
  | { drawer: string; share: number }
  | { hairlineUnder: string }
  | { under: true }
  | { rule: true }
  | { favorite: true };
/**
 * Where a target is, read in the page in one step, and what is there: a row by its words, a folder by its name, a part
 * by its class (the pointer must reach what the test means, not something above it).
 */
const point = (target: Target): Promise<Point> =>
  mozel.chrome.evaluate((t) => {
    const byText = (selector: string, part: string, text: string): Element => [...document.querySelectorAll(selector)].find((el) => el.querySelector(part)?.textContent === text)!;
    const box = (el: Element | null): DOMRect => el!.getBoundingClientRect();
    let p: { x: number; y: number };
    if ('row' in t) {
      const r = box(byText('.bookmarks-section > .bmk', '.label', t.row));
      p = { x: r.left + 60, y: r.top + r.height * t.share };
    } else if ('tab' in t) {
      const r = box(document.querySelector(`.list .item[data-id="${t.tab}"]`));
      p = { x: r.left + 60, y: r.top + r.height / 2 };
    } else if ('folder' in t) {
      const r = box(byText('.bookmarks-section > .bmk-folder', '.name', t.folder));
      p = { x: r.left + 60, y: r.top + r.height / 2 };
    } else if ('drawer' in t) {
      const r = box(byText('.panel.bookmarks .bm-row', '.title', t.drawer));
      p = { x: r.left + 60, y: r.top + r.height * t.share };
    } else if ('hairlineUnder' in t) {
      // The 1 px between a row and the next, at its whole pixel (a point half a pixel down may hit a row): the section
      // itself is there, not a row.
      const a = box(byText('.bookmarks-section > .bmk', '.label', t.hairlineUnder));
      p = { x: a.left + 60, y: Math.round(a.bottom) };
    } else if ('under' in t) {
      const r = box(document.querySelector('.bookmarks-section'));
      p = { x: r.left + 60, y: r.bottom + 5 };
    } else if ('rule' in t) {
      const r = box(document.querySelector('.bookmarks-head > .rule-line'));
      p = { x: r.left + 20, y: r.top + r.height / 2 };
    } else {
      const r = box(document.querySelector('.favorites .fav'));
      p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const el = document.elementFromPoint(p.x, p.y) as HTMLElement | null;
    const holder = el?.closest<HTMLElement>('.bmk, .bmk-folder, .item, .fav, .bm-row');
    const at = holder ? (holder.querySelector('.label, .name, .title')?.textContent ?? holder.getAttribute('title') ?? '') : (el?.className ?? 'nothing');
    return { ...p, at };
  }, target);
/** A share of a bookmark row's height: 0.25 its upper half, 0.75 its lower half. */
const onRow = (title: string, share: number) => point({ row: title, share });
const onTab = (id: string) => point({ tab: id });
const onFolder = (name: string) => point({ folder: name });
/** The room under the last row of the section (or under its rule, with none), above the next rule. */
const underBookmarks = () => point({ under: true });

/** Carries what is at `from` to `to` and lets it go there, moving at `to` until `mark` says it takes it (a driven drag says "over" only when it moves). */
async function drag(from: Point, to: Point, mark: string): Promise<void> {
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
      return chrome.locator(mark).count();
    })
    .toBe(1);
  await chrome.mouse.up();
  await pointerAway();
}

test('a bookmark let go under the last top-level row stays at the top level, above the folder that follows', async () => {
  await shelf(FEW);
  const from = await onRow('b0', 0.5);
  const to = await onRow('b1', 0.75);
  expect([from.at, to.at]).toEqual(['b0', 'b1']);
  await drag(from, to, '.bookmarks-section > .bmk.drop-after');
  await expect.poll(shown).toEqual(['b1', 'b0', '[Work]', '  w0', '  w1']);
  expect((await snap()).bookmarks.find((one) => one.title === 'b0')!.folder).toBeNull();
});

test('with no bookmark, a tab let go in the room right under the rule is the first bookmark, not the last tab', async () => {
  await shelf([]);
  const first = await onTab('o1');
  const room = await underBookmarks();
  expect([first.at, room.at]).toEqual(['Page 01', 'list']);
  const before = await tabs();
  await drag(first, room, '.bookmarks-section.drop-end');
  await expect.poll(shown).toEqual(['Page 01']);
  expect(await tabs()).toEqual(before.filter((title) => title !== 'Page 01'));
});

test('a tab let go under the last bookmark is the last one, and no tab it passed on the way keeps a mark', async () => {
  // Under the last row (Work's last): at the end of the top level, not the list's line for "the end of the tabs" nor the
  // "make a split" of a tab the pointer crossed.
  await shelf(FEW);
  const from = await onTab('o3');
  const passed = await onTab('o2');
  const under = await underBookmarks();
  expect([from.at, passed.at, under.at]).toEqual(['Page 03', 'Page 02', 'list']);
  const { chrome } = mozel;
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  await chrome.mouse.move(passed.x, passed.y, { steps: 6 });
  await expect.poll(async () => {
    await chrome.mouse.move(passed.x + 1, passed.y);
    return chrome.locator('.list .item.drop-into').count();
  }).toBe(1);
  await chrome.mouse.move(under.x, under.y, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(under.x + nudge, under.y);
      return chrome.locator('.bookmarks-section.drop-end').count();
    })
    .toBe(1);
  // Asked once, while it is carried: a wait would outlast the app's watchdog, which clears every mark after 2.5 s.
  expect(await chrome.evaluate(() => [...document.querySelectorAll('.list .item.drop-into, .list .item.drop-before, .list .item.drop-after, .space-open.drop-end')].map((el) => el.className))).toEqual([]);
  await chrome.mouse.up();
  await pointerAway();
  await expect.poll(shown).toEqual(['b0', 'b1', '[Work]', '  w0', '  w1', 'Page 03']);
  expect((await snap()).bookmarks.at(-1)).toMatchObject({ title: 'Page 03', folder: null });
  expect(await tabs()).not.toContain('Page 03');
});

test('a bookmark let go in the room under the bookmarks stays a bookmark, the last one', async () => {
  await shelf(FEW);
  const from = await onRow('b0', 0.5);
  const under = await underBookmarks();
  expect([from.at, under.at]).toEqual(['b0', 'list']);
  const before = await tabs();
  await drag(from, under, '.bookmarks-section.drop-end');
  await expect.poll(shown).toEqual(['b1', '[Work]', '  w0', '  w1', 'b0']);
  expect(await tabs()).toEqual(before);
});

test('a tab let go on the hairline between two bookmarks stands between them', async () => {
  await shelf(FEW);
  const from = await onTab('o4');
  // The 1 px between b0 and b1: the section itself is under the pointer there, not a row.
  const line = await point({ hairlineUnder: 'b0' });
  expect([from.at, line.at]).toEqual(['Page 04', 'bookmarks-section open']);
  await drag(from, line, '.bookmarks-section > .bmk.drop-after');
  await expect.poll(shown).toEqual(['b0', 'Page 04', 'b1', '[Work]', '  w0', '  w1']);
});

test('a tab let go just after the bookmarks were drawn anew under the pointer still lands', async () => {
  // The list is drawn again at every change (a page that loads: several times a second). The step after it meets a new
  // row, which Chromium answers with dragenter alone: unless that is taken, the drop does nothing.
  await shelf(FEW);
  const { chrome } = mozel;
  const from = await onTab('o5');
  const to = await onRow('b1', 0.25);
  expect([from.at, to.at]).toEqual(['Page 05', 'b1']);
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  await chrome.mouse.move(to.x, to.y, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(to.x + nudge, to.y);
      return chrome.locator('.bookmarks-section > .bmk.drop-before').count();
    })
    .toBe(1);
  // Drawn anew while it is carried: another bookmark's name changes, and every row is a new element.
  await chrome.evaluate(() => ((document.querySelector('.bookmarks-section > .bmk') as HTMLElement & { old?: boolean }).old = true));
  const w1 = (await snap()).bookmarks.find((one) => one.title === 'w1')!;
  await bridge('bookmark:update', { id: w1.id, title: 'w1 renamed' });
  await expect.poll(() => chrome.evaluate(() => (document.querySelector('.bookmarks-section > .bmk') as HTMLElement & { old?: boolean }).old === undefined)).toBe(true);
  await chrome.mouse.up();
  await pointerAway();
  await expect.poll(shown).toEqual(['b0', 'Page 05', 'b1', '[Work]', '  w0', '  w1 renamed']);
});

test('a bookmark folder let go on a row moves there with its bookmarks', async () => {
  await shelf(FEW);
  const from = await onFolder('Work');
  const to = await onRow('b0', 0.25);
  expect([from.at, to.at]).toEqual(['Work', 'b0']);
  await drag(from, to, '.bookmarks-section > .bmk.drop-before');
  await expect.poll(shown).toEqual(['[Work]', '  w0', '  w1', 'b0', 'b1']);
});

test('a top-level bookmark let go on the rule goes to the end of the top level, as a tab let go there does', async () => {
  // Though it is in no folder already, it moves: the rule takes a move, not only a folder change.
  await shelf(FEW);
  const from = await onRow('b0', 0.5);
  const rule = await point({ rule: true });
  expect([from.at, rule.at]).toEqual(['b0', 'rule-line']);
  await drag(from, rule, '.bookmarks-head.drop');
  await expect.poll(shown).toEqual(['b1', '[Work]', '  w0', '  w1', 'b0']);
});

test('a favorite let go between two bookmarks stands there, not at the end', async () => {
  await shelf(FEW);
  await bridge('favorite:add', { url: `${site.url}/fav`, title: 'fav' });
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(1);
  await settled(mozel.chrome, '.sidebar', 300);
  const from = await point({ favorite: true });
  const to = await onRow('b0', 0.75);
  expect([from.at, to.at]).toEqual(['fav', 'b0']);
  await drag(from, to, '.bookmarks-section > .bmk.drop-after');
  await expect.poll(shown).toEqual(['b0', 'fav', 'b1', '[Work]', '  w0', '  w1']);
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(0);
});

test('in the drawer, a bookmark let go under another stays in the folder shown', async () => {
  // Top-level rows with a folder between them in the file: under b1 is where the folder Reading's bookmark is next.
  await shelf([
    { id: 'b0', folder: null },
    { id: 'w0', folder: 'Work' },
    { id: 'b1', folder: null },
    { id: 'r0', folder: 'Reading' },
  ]);
  const { chrome } = mozel;
  await chrome.locator('.bookmarks-head').hover();
  await chrome.locator('.bookmarks-head .manage').click();
  const panel = chrome.locator('.panel.bookmarks');
  await expect(panel).toBeVisible();
  const rows = () => panel.locator('.bm-row .title').allTextContents();
  await expect.poll(rows).toEqual(['b0', 'b1']);
  await settled(chrome, '.panel.bookmarks', 300);
  const row = (title: string, share: number) => point({ drawer: title, share });
  const from = await row('b0', 0.5);
  const to = await row('b1', 0.75);
  expect([from.at, to.at]).toEqual(['b0', 'b1']);
  await drag(from, to, '.panel.bookmarks .bm-row.drop-after');
  await expect.poll(rows).toEqual(['b1', 'b0']);
  expect((await snap()).bookmarks.find((one) => one.title === 'b0')!.folder).toBeNull();
});
