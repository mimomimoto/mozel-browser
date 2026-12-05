// The list's sections and the split's row: under the favorites the search row, then the bookmarks under a rule with
// their sign, the pinned rows under the pin, and everything else under the globe; the pin's rule stands only for
// something, the bookmarks' and the ordinary section's always. The projects stand in the right sidebar
// (projects-right.spec.ts): their folders are the right's, and a project's head is tested there. Each rule's sign folds
// its section, kept per space; the ordinary section's rule holds the broom and the order. There are no modes, and the
// sidebar shows no counts. A split is one row of cells. A project's head has no chevron: one press folds it.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { answer, bookmarksIn, launchMozel, question, settled, startServer, type App } from './helpers.ts';

let mozel: App;
let site: Awaited<ReturnType<typeof startServer>>;
let userData: string;
/** The stand-in host that knows the three projects (a folder no linked host knows is the left's). */
let standInFile = '';
const pages: Record<string, string> = {};

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; lens: unknown; folds: string[]; itemIds: string[]; activeItemId: string | null; splits: Array<{ id: string; itemIds: string[] }>; groups: Array<{ id: string; name: string; collapsed: boolean; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; url?: string; title: string; pinned: boolean }>;
  bookmarks: Array<{ id: string; title: string; folder: string | null; url: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const space = async () => {
  const s = await snap();
  return s.spaces.find((one) => one.id === s.activeSpaceId)!;
};
const list = () => mozel.chrome.locator('.space-open .list:not(.pinned)');
const searchRow = () => mozel.chrome.locator('.space-open .search-row');
const splitRow = (id: string) => mozel.chrome.locator(`.panes-row[data-split="${id}"]`);
const cell = (title: string) => mozel.chrome.locator('.pane-cell', { has: mozel.chrome.locator('.label', { hasText: new RegExp(`^${title}$`) }) });
const projectHead = (name: string) => mozel.chrome.locator('.list .tab-group-head').filter({ has: mozel.chrome.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
const pointerAway = () => mozel.chrome.mouse.move(900, 400);

/**
 * What the list shows, top to bottom, as words: a rule by its section, a folder by its name, the bookmarks' folders and
 * rows, a split by its panes, a tab by its title. Only what is laid out.
 */
const sections = () =>
  mozel.chrome.evaluate(() => {
    const out: string[] = [];
    const shown = (el: Element): boolean => el.getClientRects().length > 0;
    const walk = (parent: Element): void => {
      for (const child of parent.children) {
        if (!shown(child) || child.classList.contains('indicator')) continue;
        const el = child as HTMLElement;
        if (el.classList.contains('side-rule')) out.push(`rule ${el.classList.contains('proj-rule') ? 'projects' : el.classList.contains('tray-rule') || el.classList.contains('left-host') ? 'trays' : el.classList.contains('bookmarks-head') ? 'bookmarks' : el.classList.contains('pin-rule') ? 'pinned' : 'rest'}`);
        else if (el.classList.contains('bookmarks-section') || el.classList.contains('pinned')) walk(el);
        else if (el.classList.contains('tab-group')) out.push(`folder ${el.querySelector('.tab-group-head .name')?.textContent ?? ''}`);
        else if (el.classList.contains('bmk-folder')) out.push(`bookmark folder ${el.querySelector('.name')?.textContent ?? ''}`);
        else if (el.classList.contains('bmk')) out.push(`bookmark ${el.querySelector('.label')?.textContent ?? ''}`);
        else if (el.classList.contains('panes-row')) out.push(`split ${[...el.querySelectorAll('.pane-cell')].map((one) => (one as HTMLElement).title).join(' | ')}`);
        else if (el.classList.contains('item')) out.push(`tab ${el.querySelector('.label')?.textContent ?? ''}`);
      }
    };
    walk(document.querySelector('.space-open .list:not(.pinned)')!);
    return out;
  });

const ORDINARY = Array.from({ length: 25 }, (_, i) => (i === 24 ? 'A Very Long Page Title That Goes On And On Past The Edge Of Any Sidebar' : `Page ${String(i + 1).padStart(2, '0')}`));

/** A profile of a heavy user's size: 3 projects, 8 bookmarks in 2 folders, 2 pinned, 25 ordinary tabs, splits of 2, 3 and 4. */
function seed(root: string, base: string): string {
  const dir = mkdtempSync(path.join(root, 'profile-'));
  const repos = path.join(root, 'repos');
  const items: Record<string, unknown> = {};
  const order: string[] = [];
  const groupOf: Record<string, string> = {};
  const web = (id: string, title: string, extra: Record<string, unknown> = {}) => {
    const url = `${base}/${id}`;
    pages[`/${id}`] = `<title>${title}</title><p>${title}</p>`;
    items[id] = { kind: 'web', id, url, title, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null, ...extra };
    order.push(id);
  };
  const projects = [
    { id: 'g-atlas', name: 'atlas', pages: ['Atlas dev', 'Atlas docs', 'Atlas PR'] },
    { id: 'g-beacon', name: 'beacon', pages: ['Beacon preview', 'Beacon issues'] },
    { id: 'g-cobalt', name: 'cobalt-billing-service-with-a-long-name', pages: ['Cobalt staging'] },
  ];
  let n = 0;
  for (const project of projects) {
    mkdirSync(path.join(repos, project.name), { recursive: true });
    for (const title of project.pages) {
      const id = `p${n++}`;
      web(id, title);
      groupOf[id] = project.id;
    }
  }
  web('pin0', 'Mail', { pinned: true });
  web('pin1', 'Chat', { pinned: true });
  ORDINARY.forEach((title, i) => web(`o${i}`, title));
  ['Two left', 'Two right', 'Three one', 'Three two', 'Three three', 'Four one', 'Four two', 'Four three', 'Four four'].forEach((title, i) => web(`x${i}`, title));
  const leaf = (value: string) => ({ kind: 'leaf', value });
  const node = (direction: 'row' | 'column', a: unknown, b: unknown) => ({ kind: 'split', id: `t${direction}${Math.random().toString(36).slice(2, 7)}`, direction, ratio: 0.5, a, b });
  const splits = [
    { id: 's-atlas', name: 'Atlas pair', root: node('row', leaf('p0'), leaf('p1')), collapsed: false, pinned: false, favoriteId: null },
    { id: 's-two', name: 'Two', root: node('row', leaf('x0'), leaf('x1')), collapsed: false, pinned: false, favoriteId: null },
    { id: 's-three', name: 'Three', root: node('row', leaf('x2'), node('column', leaf('x3'), leaf('x4'))), collapsed: false, pinned: false, favoriteId: null },
    { id: 's-four', name: 'Four', root: node('column', node('row', leaf('x5'), leaf('x6')), node('row', leaf('x7'), leaf('x8'))), collapsed: false, pinned: false, favoriteId: null },
  ];
  groupOf['s-atlas'] = 'g-atlas';
  // The splits stand among the ordinary tabs: the two after Page 02, the three after Page 05, the four after Page 10.
  const o = (from: number, to: number) => order.filter((id) => /^o\d+$/.test(id)).slice(from, to);
  const itemIds = [...order.filter((id) => /^(p|pin)\d+$/.test(id)), ...o(0, 2), 'x0', 'x1', ...o(2, 5), 'x2', 'x3', 'x4', ...o(5, 10), 'x5', 'x6', 'x7', 'x8', ...o(10, 25)];
  const bookmarks = [
    ...['Design system', 'OKRs', 'Runbook', 'Interview loop'].map((title, i) => ({ id: `bw${i}`, url: `${base}/bw${i}`, title, favicon: null, folder: 'Work', split: null, spaceId: 'space-a' })),
    ...['Essays', 'Newsletter', 'Local-first', 'Fonts'].map((title, i) => ({ id: `br${i}`, url: `${base}/br${i}`, title, favicon: null, folder: 'Reading', split: null, spaceId: 'space-a' })),
  ];
  for (const bookmark of bookmarks) pages[`/${bookmark.id}`] = `<title>${bookmark.title}</title><p>${bookmark.title}</p>`;
  const state = {
    version: 1,
    spaces: [
      { id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds, activeItemId: 'o0', projectRoot: null, splits, groups: projects.map((project) => ({ id: project.id, name: project.name, collapsed: false, favoriteId: null, root: path.join(repos, project.name) })), groupOf, lens: null, order: 'arranged' },
      { id: 'space-b', name: 'Home', glyph: null, icon: null, accent: null, private: false, itemIds: ['h0'], activeItemId: 'h0', projectRoot: null, splits: [], groups: [], groupOf: {}, lens: null, order: 'arranged' },
    ],
    activeSpaceId: 'space-a',
    items: { ...items, h0: { ...(items['o0'] as object), id: 'h0', url: `${base}/h0`, title: 'Home page' } },
    favorites: [],
    archived: [],
    lastActive: {},
    bookmarks,
    collapsedFolders: [],
  };
  pages['/h0'] = '<title>Home page</title><p>home</p>';
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  return dir;
}

const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_HOST_STAND_IN: standInFile } });

test.beforeAll(async () => {
  site = await startServer(pages);
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-sections-')));
  userData = seed(root, site.url);
  // The three projects are a linked host's (the stand-in's, as Orca), so that they stand in the right sidebar: a folder
  // no linked host knows is the left's, which host-dividers.spec.ts tests.
  standInFile = path.join(root, 'stand-in.json');
  writeFileSync(standInFile, JSON.stringify({ hostId: 'orca', version: '0.4.0', projects: ['atlas', 'beacon', 'cobalt-billing-service-with-a-long-name'].map((name) => ({ id: `p-${name}`, title: name, root: path.join(root, 'repos', name) })), threads: [] }));
  mozel = await launch();
  await expect(mozel.chrome.locator('.panes-row')).toHaveCount(4, { timeout: 30_000 });
  await pointerAway();
});

test.afterAll(async () => {
  await mozel?.close();
  await site?.close();
});

test('the list stands in sections: the projects under their rule, the bookmarks under theirs, the pinned under the pin, then the rest, past the panel', async () => {
  const { chrome } = mozel;
  // First the projects' trays' rule: the seeded projects have trays on the left, all empty, behind its sign.
  await expect.poll(sections).toEqual([
    'rule trays',
    'rule bookmarks',
    'bookmark folder Work',
    'bookmark Design system',
    'bookmark OKRs',
    'bookmark Runbook',
    'bookmark Interview loop',
    'bookmark folder Reading',
    'bookmark Essays',
    'bookmark Newsletter',
    'bookmark Local-first',
    'bookmark Fonts',
    'rule pinned',
    'tab Mail',
    'tab Chat',
    'rule rest',
    'tab Page 01',
    'tab Page 02',
    'split Two left | Two right',
    'tab Page 03',
    'tab Page 04',
    'tab Page 05',
    'split Three one | Three two | Three three',
    ...ORDINARY.slice(5, 10).map((title) => `tab ${title}`),
    'split Four one | Four two | Four three | Four four',
    ...ORDINARY.slice(10).map((title) => `tab ${title}`),
  ]);
  // The search row stands right under the favorites, above every section (the list at its top: it keeps to the tab
  // in front until the user scrolls, which a wheel says).
  await list().dispatchEvent('wheel');
  await list().evaluate((el) => (el.scrollTop = 0));
  await settled(chrome, '.sidebar');
  const [favorites, row, first] = await Promise.all([chrome.locator('.sidebar .favorites').boundingBox(), searchRow().boundingBox(), chrome.locator('.space-open .side-rule.bookmarks-head').boundingBox()]);
  expect(row!.y).toBeGreaterThanOrEqual(favorites!.y + favorites!.height);
  expect(first!.y).toBeGreaterThan(row!.y + row!.height);
  // No word and no number on a rule: each says what follows by its sign, and its sign names itself (what a press does)
  // to a screen reader and the pointer.
  expect((await chrome.locator('.space-open .list .side-rule').evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText.trim()))).every((text) => text === '')).toBe(true);
  // The projects stand in the right sidebar under their host; no cube's head.
  await expect(chrome.locator('.sidebar-right .side-rule.proj-rule')).toBeHidden();
  await expect(chrome.locator('.sidebar-right .list .tab-group-head .name')).toHaveText(['atlas', 'beacon', 'cobalt-billing-service-with-a-long-name']);
  await expect(chrome.locator('.space-open .list .tab-group')).toHaveCount(0);
  await expect(chrome.locator('.side-rule.pin-rule > .rule-sign')).toHaveAttribute('aria-label', 'Fold pinned tabs');
  await expect.poll(() => bookmarksIn(mozel)).toBe(8);
  // A section ends where the next rule begins: more room above a rule than under it.
  const room = await chrome.evaluate(() => {
    const top = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const rule = top('.side-rule.pin-rule');
    const lastBookmark = top('.bookmarks-section .bmk:last-of-type');
    const firstPinned = top('.list.pinned .item');
    return { above: Math.round(rule.top - lastBookmark.bottom), below: Math.round(firstPinned.top - rule.bottom) };
  });
  expect(room.above).toBeGreaterThan(room.below + 4);
  // The list goes past the panel and scrolls as one: its last row comes into sight at its end.
  expect(await list().evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true);
  await list().evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(chrome.locator('.list .item', { hasText: /^A Very Long Page Title/ })).toBeInViewport();
  await list().evaluate((el) => (el.scrollTop = 0));
});

test('nothing pinned, no pin; the bookmarks’ rule stands with none, and so does the ordinary section’s', async () => {
  const { chrome } = mozel;
  // Nothing pinned: no pin rule, and the rest begins right under the bookmarks.
  for (const itemId of ['pin0', 'pin1']) await bridge('item:pin', { itemId, pinned: false });
  await expect.poll(async () => (await sections()).filter((one) => one.startsWith('rule'))).toEqual(['rule trays', 'rule bookmarks', 'rule rest']);
  await expect(chrome.locator('.side-rule.pin-rule')).toBeHidden();
  // No bookmark either: their rule stands all the same (it is where the first one goes), with no number.
  const kept = (await snap()).bookmarks;
  for (const bookmark of kept) await bridge('bookmark:remove', { id: bookmark.id });
  await expect.poll(async () => (await sections()).filter((one) => one.startsWith('rule'))).toEqual(['rule trays', 'rule bookmarks', 'rule rest']);
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-head svg[data-icon="bookmark"]')).toBeVisible();
  await expect.poll(() => bookmarksIn(mozel)).toBe(0);
  await expect(chrome.locator('.bookmarks-head > .rule-sign')).toHaveAttribute('aria-label', 'Fold bookmarks');
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
  // The bookmarks and the pins back.
  for (const bookmark of kept) await bridge('bookmark:add', { url: bookmark.url, title: bookmark.title, folder: bookmark.folder });
  for (const itemId of ['pin0', 'pin1']) await bridge('item:pin', { itemId, pinned: true });
  await expect.poll(async () => (await sections()).filter((one) => one.startsWith('rule'))).toEqual(['rule trays', 'rule bookmarks', 'rule pinned', 'rule rest']);
});

test('no counts in the sidebar: no number beside a project, on a rule folded or not, on a folder, a kind or a tool; what waits keeps its badge', async () => {
  const { chrome } = mozel;
  /** Every number the sidebar draws (in sight), with what it is in: the badges of what waits are the only ones left. */
  const numbers = () =>
    chrome.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.sidebar *')]
        .filter((el) => el.getClientRects().length > 0 && [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && /^\s*\d+\s*$/.test(node.textContent ?? '')))
        .map((el) => el.className),
    );
  await list().evaluate((el) => (el.scrollTop = 0));
  expect(await numbers()).toEqual([]);
  // No counts: not on a project's head, a folder of bookmarks, the folded rules, the broom, the kinds' heads, the
  // filter's chips.
  await expect(chrome.locator('.sidebar :is(.tab-group-head .count, .bmk-folder .count, .side-rule .count, .shelf-count, .fav-more .n, .lens-tool .n, .nest-caret .n, .fchip .n, .kind-head .n, .need-head .n)')).toHaveCount(0);
  for (const section of ['bookmarks', 'pinned', 'browsing']) await bridge('space:fold', { spaceId: 'space-a', section, folded: true });
  await expect.poll(sections).toEqual(['rule trays', 'rule bookmarks', 'rule pinned', 'rule rest']);
  expect(await numbers()).toEqual([]);
  for (const section of ['bookmarks', 'pinned', 'browsing']) await bridge('space:fold', { spaceId: 'space-a', section, folded: false });
  await bridge('space:order', { spaceId: 'space-a', order: 'kind' });
  await expect(chrome.locator('.space-open .list .kind-head').first()).toBeVisible();
  expect(await numbers()).toEqual([]);
  await bridge('space:order', { spaceId: 'space-a', order: 'arranged' });
  // The search: no panel of chips under it, and no number either.
  await searchRow().locator('.search-btn').click();
  await expect(chrome.locator('.filter-panel')).toBeHidden();
  expect(await numbers()).toEqual([]);
  await searchRow().locator('.search-btn').click();
  await pointerAway();
});

test('a split is one row of cells: a press shows its pane, the pane in front is lit and current, the keyboard walks its cells; narrow, icons only; its × asks', async () => {
  const { chrome } = mozel;
  const three = splitRow('s-three');
  await expect(three).toHaveAttribute('role', 'group');
  await expect(three).toHaveAttribute('aria-label', 'Split: Three one, Three two, Three three');
  await expect(three.locator('.pane-cell')).toHaveCount(3);
  // One row, of a tab row's height; no head, nothing to fold. (Read in the page: rows are drawn again while pages load.)
  expect(await chrome.evaluate(() => Math.round(document.querySelector('.panes-row[data-split="s-three"]')!.getBoundingClientRect().height))).toBe(30);
  await expect(three.locator('.chev')).toHaveCount(0);
  // A press on the second cell: the split comes to the front with that pane in front, lit and current.
  // (Shown once first and let load: a split shown for the first time hands the front to a pane as its pages load.)
  await bridge('item:activate', { itemId: 'x2' });
  await expect.poll(() => chrome.locator('.panes-row[data-split="s-three"] .pane-cell.loading').count(), { timeout: 20_000 }).toBe(0);
  await chrome.waitForTimeout(500);
  await bridge('item:activate', { itemId: 'o5' });
  await expect.poll(async () => (await space()).activeItemId).toBe('o5');
  await pointerAway();
  await cell('Three two').click();
  await expect.poll(async () => (await space()).activeItemId).toBe('x3');
  await expect(three).toHaveClass(/\bshown\b/);
  await expect(cell('Three two')).toHaveAttribute('aria-current', 'true');
  await expect(cell('Three one')).not.toHaveAttribute('aria-current', 'true');
  await expect(cell('Three two')).toHaveAttribute('aria-label', 'Show Three two');
  // The list's mark of what is in front stands on that cell.
  await settled(chrome, '.sidebar');
  await expect
    .poll(() =>
      chrome.evaluate(() => {
        const mark = document.querySelector('.list .indicator')!.getBoundingClientRect();
        const lit = document.querySelector('.pane-cell.active')!.getBoundingClientRect();
        return [Math.round(mark.left - lit.left), Math.round(mark.top - lit.top), Math.round(mark.width - lit.width)];
      }),
    )
    .toEqual([0, 0, 0]);
  // The keyboard: ↓ leaves the row for the next one, ↑ comes back to its pane in front, → and ← go from pane to pane, Enter shows.
  await list().focus();
  await chrome.keyboard.press('ArrowDown');
  await expect(chrome.locator('.list .item.kbd .label')).toHaveText('Page 06');
  await chrome.keyboard.press('ArrowUp');
  await expect(cell('Three two')).toHaveClass(/\bkbd\b/);
  await chrome.keyboard.press('ArrowRight');
  await expect(cell('Three three')).toHaveClass(/\bkbd\b/);
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await space()).activeItemId).toBe('x4');
  await chrome.keyboard.press('ArrowLeft');
  await chrome.keyboard.press('ArrowLeft');
  await expect(cell('Three one')).toHaveClass(/\bkbd\b/);

  // Under the pointer, a × that closes the split, asked first (Cancel keeps it).
  const close = three.locator('.panes-close');
  await pointerAway();
  await expect(close).toHaveCSS('opacity', '0');
  await three.hover();
  await expect(close).toHaveCSS('opacity', '1');
  await close.click();
  await expect(question(mozel)).toContainText('Close 3 tabs in “Three”?');
  await answer(mozel, 'Cancel');
  await expect(three).toHaveCount(1);

  // At the narrowest sidebar, with the longest names: the four panes show their icons only; two panes keep their titles.
  await chrome.evaluate(() => document.documentElement.style.setProperty('--sidebar-w', '220px'));
  await settled(chrome, '.sidebar');
  const labels = (id: string) => splitRow(id).locator('.pane-cell > .label').evaluateAll((els) => els.map((el) => getComputedStyle(el).display));
  await expect.poll(() => labels('s-four')).toEqual(['none', 'none', 'none', 'none']);
  expect(await labels('s-two')).toEqual(['block', 'block']);
  // Every pane still names itself, and the row stays one row.
  await expect(splitRow('s-four').locator('.pane-cell').first()).toHaveAttribute('aria-label', 'Show Four one');
  expect(await chrome.evaluate(() => Math.round(document.querySelector('.panes-row[data-split="s-four"]')!.getBoundingClientRect().height))).toBe(30);
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  await pointerAway();
});

/** Drags from one point to another with the mouse, moving once more at the end (a driven drag says "over" only when it moves). */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, until?: () => Promise<boolean>): Promise<void> {
  const { chrome } = mozel;
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  await chrome.mouse.move(to.x, to.y, { steps: 10 });
  let nudge = 0;
  if (until)
    await expect
      .poll(async () => {
        nudge = 1 - nudge;
        await chrome.mouse.move(to.x + nudge, to.y);
        return until();
      })
      .toBe(true);
  else await chrome.mouse.move(to.x + 1, to.y);
  await chrome.mouse.up();
}

/** The list scrolled so that what `selector` finds stands at its top (both ends of a drag in sight). */
const scrollTo = async (selector: string): Promise<void> => {
  await mozel.chrome.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    const scroller = document.querySelector<HTMLElement>('.space-open .list:not(.pinned)')!;
    let top = 0;
    for (let at: HTMLElement | null = el; at && at !== scroller; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
    scroller.scrollTop = Math.max(0, top - 8);
  }, selector);
  await settled(mozel.chrome, '.sidebar');
};

/** The middle of what a selector finds, and whether the pointer there would reach it (it is not under another part). */
const centre = (selector: string, dx = 0) =>
  mozel.chrome.evaluate(
    ([sel, shift]) => {
      const el = document.querySelector(sel)!;
      const box = el.getBoundingClientRect();
      const point = { x: Math.round(box.left + box.width / 2 + shift), y: Math.round(box.top + box.height / 2) };
      return { ...point, reach: document.elementFromPoint(point.x, point.y)?.closest(sel) === el };
    },
    [selector, dx] as const,
  );

test('a press held as a hand holds it lands while the list is drawn again: the split’s × asks, a tab’s × closes', async () => {
  // A page behind that changes its title ten times a second has the list drawn again as often; a press held for 250 ms
  // must not lose its row between its down and its up.
  const { chrome } = mozel;
  pages['/ticker'] = '<title>Ticker</title><script>let n = 0; setInterval(() => { document.title = `Ticker ${n++}`; }, 100);</script>';
  const { itemId } = (await bridge('item:create', { kind: 'web', url: `${site.url}/ticker` })) as { itemId: string };
  const ticker = chrome.locator(`.list .item[data-id="${itemId}"]`);
  await expect(ticker.locator('.label')).toHaveText(/^Ticker \d+$/, { timeout: 15_000 });
  await bridge('item:activate', { itemId: 'o0' });
  await expect.poll(async () => (await space()).activeItemId).toBe('o0');
  // The list is drawn again while nothing is pressed (the ticker goes on behind).
  await chrome.evaluate(() => {
    const w = window as unknown as { redraws: number };
    w.redraws = 0;
    new MutationObserver((records) => (w.redraws += records.filter((one) => one.removedNodes.length > 0).length)).observe(document.querySelector('.space-open .list:not(.pinned)')!, { childList: true });
  });
  const redraws = () => chrome.evaluate(() => (window as unknown as { redraws: number }).redraws);
  const before = await redraws();
  await expect.poll(async () => (await redraws()) - before).toBeGreaterThan(2);
  /** Down, 250 ms, up, on the middle of what the selector finds now (read in one evaluate: the rows are drawn anew). */
  const held = async (selector: string): Promise<void> => {
    const at = await chrome.evaluate((q) => {
      const el = document.querySelector(q)!;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
    await chrome.mouse.move(at.x - 30, at.y);
    await chrome.mouse.move(at.x, at.y, { steps: 3 });
    await chrome.mouse.down();
    await chrome.waitForTimeout(250);
    await chrome.mouse.up();
  };
  await held('.panes-row[data-split="s-two"] .panes-close');
  await expect(question(mozel)).toContainText('Close 2 tabs in “Two”?');
  await answer(mozel, 'Cancel');
  await expect(splitRow('s-two')).toHaveCount(1);
  await held(`.list .item[data-id="${itemId}"] .close`);
  await expect(ticker).toHaveCount(0);
  await pointerAway();
});

test('a pane dragged out of the row leaves the split; the row moves the split by its sign', async () => {
  const { chrome } = mozel;
  await scrollTo('.panes-row[data-split="s-two"]');
  // "Three three" let go on Page 08's row: out of the split, beside that row.
  const from = await centre('.pane-cell[data-id="x4"]');
  const to = await centre('.list .item[data-id="o7"]');
  expect([from.reach, to.reach]).toEqual([true, true]);
  await drag(from, { x: to.x, y: to.y - 10 }, async () => (await chrome.locator('.list .item[data-id="o7"].drop-before').count()) === 1);
  await expect.poll(async () => (await space()).splits.find((one) => one.id === 's-three')?.itemIds).toEqual(['x2', 'x3']);
  await expect(splitRow('s-three').locator('.pane-cell')).toHaveCount(2);
  await expect
    .poll(async () => {
      const now = await sections();
      return now.indexOf('tab Three three') + 1 === now.indexOf('tab Page 08');
    })
    .toBe(true);
  // The row of two, by its sign, let go under Page 10's row: the whole split moves there.
  await scrollTo('.panes-row[data-split="s-two"]');
  const grip = await centre('.panes-row[data-split="s-two"] .panes-grip');
  const below = await centre('.list .item[data-id="o9"]');
  expect([grip.reach, below.reach]).toEqual([true, true]);
  await drag(grip, { x: below.x, y: below.y + 10 }, async () => (await chrome.locator('.list .item[data-id="o9"].drop-after').count()) === 1);
  await expect
    .poll(async () => {
      const now = await sections();
      return now.indexOf('split Two left | Two right') === now.indexOf('tab Page 10') + 1;
    })
    .toBe(true);
  expect((await space()).splits.find((one) => one.id === 's-two')?.itemIds).toEqual(['x0', 'x1']);
  await pointerAway();
});

test('with no bookmark, a tab carried onto the bookmarks’ rule is the first: while it is carried the rule says it takes it, and nothing in the list moves', async () => {
  const { chrome } = mozel;
  const kept = (await snap()).bookmarks;
  for (const bookmark of kept) await bridge('bookmark:remove', { id: bookmark.id });
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  // No place for it anywhere else. The projects folded, the bookmarks' rule stands near the top of the list.
  await expect(chrome.locator('.bmk-empty')).toHaveCount(0);
  await bridge('space:fold', { spaceId: 'space-a', section: 'projects', folded: true });
  await list().evaluate((el) => (el.scrollTop = 0));
  await settled(chrome, '.sidebar');
  const from = await centre('.list .item[data-id="o2"]');
  const to = await centre('.bookmarks-head > .rule-line');
  expect([from.reach, to.reach]).toEqual([true, true]);
  const tops = () => chrome.evaluate(() => [...document.querySelectorAll('.space-open .list .item, .space-open .list .side-rule')].map((el) => Math.round(el.getBoundingClientRect().top)).join(','));
  const before = await tops();
  const line = () => chrome.evaluate(() => getComputedStyle(document.querySelector('.bookmarks-head > .rule-line')!).backgroundColor);
  const atRest = await line();
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  // Carried: the bookmarks' line takes another colour, and every row and rule is where it was.
  await expect(chrome.locator('.sidebar.carrying')).toHaveCount(1);
  await expect.poll(line).not.toBe(atRest);
  expect(await tops()).toBe(before);
  await chrome.mouse.move(to.x, to.y, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(to.x + nudge, to.y);
      return chrome.locator('.bookmarks-head.drop').count();
    })
    .toBe(1);
  await chrome.mouse.up();
  await expect.poll(async () => (await snap()).bookmarks.map((bookmark) => bookmark.title)).toEqual(['Page 03']);
  await expect(chrome.locator('.sidebar.carrying')).toHaveCount(0);
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  for (const bookmark of kept) await bridge('bookmark:add', { url: bookmark.url, title: bookmark.title, folder: bookmark.folder });
  await bridge('space:fold', { spaceId: 'space-a', section: 'projects', folded: false });
  await pointerAway();
});

test('the open room under the last row is the end of the ordinary list, under the bookmarks and the pins', async () => {
  const { chrome } = mozel;
  // A bookmark carried from its section to the room under the last row opens there, as the last tab. (The projects folded,
  // so that the bookmarks stand at the top of the list, in sight with the room at its foot.)
  pages['/end'] = '<title>At the end</title><p>end</p>';
  await bridge('bookmark:add', { url: `${site.url}/end`, title: 'At the end', folder: null });
  await bridge('space:fold', { spaceId: 'space-a', section: 'projects', folded: true });
  await list().evaluate((el) => (el.scrollTop = 0));
  await settled(chrome, '.sidebar');
  const from = await centre('.bookmarks-section > .bmk:last-child');
  const room = await chrome.evaluate(() => {
    const open = document.querySelector('.space-open')!.getBoundingClientRect();
    const row = document.querySelector('.space-open .newrow')!.getBoundingClientRect();
    const point = { x: Math.round(open.left + 120), y: Math.round(open.bottom - 8 > row.bottom + 8 ? (row.bottom + open.bottom) / 2 : (row.top + row.bottom) / 2) };
    return { ...point, reach: document.elementFromPoint(point.x, point.y)?.closest('.space-open') !== null };
  });
  expect([from.reach, room.reach]).toEqual([true, true]);
  const before = (await space()).itemIds.length;
  await drag(from, room, async () => (await chrome.locator('.space-open.drop-end').count()) === 1);
  await expect.poll(async () => (await space()).itemIds.length).toBe(before + 1);
  const s = await snap();
  const now = s.spaces.find((one) => one.id === s.activeSpaceId)!;
  expect(s.items[now.itemIds.at(-1)!]!.url).toBe(`${site.url}/end`);
  expect(now.groupOf[now.itemIds.at(-1)!]).toBeUndefined();
  expect(s.items[now.itemIds.at(-1)!]!.pinned).toBe(false);
  await expect.poll(async () => (await sections()).at(-1)).toBe('tab At the end');
  await expect(chrome.locator('.space-open.drop-end')).toHaveCount(0);
  await bridge('space:fold', { spaceId: 'space-a', section: 'projects', folded: false });
  await pointerAway();
});

test('a project’s head has no chevron: its sign at rest and under the pointer, one press folds or unfolds it at once, its name the keyboard’s control', async () => {
  const { chrome } = mozel;
  const head = projectHead('beacon');
  // (Its sign is the project's mark: the cube for a project no host gives a picture, its monogram under a host.)
  const sign = head.locator('> .ico');
  const name: Locator = head.locator('.name');
  await pointerAway();
  await expect(head.locator('.chev, svg[data-icon="chevron"]')).toHaveCount(0);
  await expect(sign).toBeVisible();
  await head.hover();
  await expect(sign).toBeVisible();
  await expect(head.locator('.chev, svg[data-icon="chevron"]')).toHaveCount(0);
  await expect(name).toHaveAttribute('aria-expanded', 'true');
  // One press: folded at once, with no wait for a double-click (no timer is set for it), and it says so.
  // (Under a host a project's fold is kept per section, so it is read from the head, not the folder's record.)
  const folded = () => chrome.evaluate(() => document.querySelector('.sidebar-right .tab-group[data-group="g-beacon"]')?.classList.contains('collapsed') ?? null);
  const timers = () =>
    chrome.evaluate(() => {
      const w = window as unknown as { __timers?: number[]; __setTimeout?: typeof setTimeout };
      w.__timers = [];
      w.__setTimeout ??= window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) => {
        w.__timers!.push(ms ?? 0);
        return w.__setTimeout!(handler, ms, ...rest);
      }) as typeof setTimeout;
    });
  const waited = () =>
    chrome.evaluate(() => {
      const w = window as unknown as { __timers?: number[]; __setTimeout?: typeof setTimeout };
      if (w.__setTimeout) window.setTimeout = w.__setTimeout;
      return (w.__timers ?? []).filter((ms) => ms >= 200 && ms <= 400);
    });
  await timers();
  await name.click();
  expect(await waited()).toEqual([]);
  await expect.poll(folded).toBe(true);
  await expect(name).toHaveAttribute('aria-expanded', 'false');
  // Anywhere on the head, the same.
  await timers();
  await head.click({ position: { x: 150, y: 8 } });
  expect(await waited()).toEqual([]);
  await expect.poll(folded).toBe(false);
  // The keyboard: the name takes it, Return and Space fold and unfold.
  await name.focus();
  await chrome.keyboard.press('Enter');
  await expect.poll(folded).toBe(true);
  await chrome.keyboard.press(' ');
  await expect.poll(folded).toBe(false);
  await expect(name).toHaveAttribute('aria-expanded', 'true');
  // A double-click still renames it, and leaves it open as it was (its first click folded it, the double-click gives it back).
  // (Located by its folder: while it is renamed, its name is a field.)
  const field = chrome.locator('.tab-group[data-group="g-beacon"] > .tab-group-head input.rename');
  await name.dblclick();
  await expect(field).toBeVisible();
  await expect.poll(folded).toBe(false);
  await chrome.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect.poll(folded).toBe(false);
  // A folder of the user's own keeps its chevron.
  const own = (await bridge('group:create', { itemId: 'o20', name: 'Own folder' })) as { groupId: string };
  await expect(chrome.locator(`.tab-group[data-group="${own.groupId}"] .tab-group-head .chev`)).toHaveCount(1);
  await bridge('group:ungroup', { groupId: own.groupId });
  await pointerAway();
});

test('the ordinary section’s rule wears the globe and holds the broom and the order, which act on that section; the search row is a field and its magnifier', async () => {
  const { chrome } = mozel;
  const rest = chrome.locator('.side-rule.rest-rule');
  await expect(rest.locator('> .rule-sign svg[data-icon="globe"]')).toHaveCount(1);
  await expect(rest.locator('> .rule-sign')).toHaveAttribute('aria-label', 'Fold the other tabs');
  expect(await rest.locator('.rule-tools > *').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['part']))).toEqual(['sweep', 'sort']);
  expect(await searchRow().evaluate((el) => [...el.children].filter((child) => (child as HTMLElement).getClientRects().length > 0).map((child) => child.className))).toEqual(['filter-input', 'iconbtn search-btn']);
  await expect(rest.locator('.lens-sweep')).toHaveAttribute('aria-label', 'Close the ordinary pages');
  // The order: its menu opens beside its button; newest first moves the ordinary rows, never the projects.
  const projectsBefore = (await sections()).filter((one) => one.startsWith('folder'));
  await rest.scrollIntoViewIfNeeded();
  await rest.locator('.lens-sort').click();
  const menu = chrome.locator('.order-pop');
  await expect(menu).toBeVisible();
  const [menuBox, sortBox] = await Promise.all([menu.boundingBox(), rest.locator('.lens-sort').boundingBox()]);
  expect(Math.abs(menuBox!.y - (sortBox!.y + sortBox!.height)) < 12 || Math.abs(menuBox!.y + menuBox!.height - sortBox!.y) < 12).toBe(true);
  await menu.getByRole('menuitemradio', { name: 'Newest first' }).click();
  await expect(rest.locator('.lens-sort')).toHaveClass(/\bon\b/);
  expect((await sections()).filter((one) => one.startsWith('folder'))).toEqual(projectsBefore);
  await bridge('space:order', { spaceId: 'space-a', order: 'arranged' });
  await expect(rest.locator('.lens-sort')).not.toHaveClass(/\bon\b/);
  // With no ordinary page in what the section shows (a search that finds a split's page only), the broom is dimmed and a
  // press says why instead of doing nothing.
  await searchRow().locator('.filter-input').fill('Two left');
  await expect(rest.locator('.lens-sweep')).toHaveAttribute('aria-disabled', 'true');
  await rest.locator('.lens-sweep').click({ force: true });
  await expect(chrome.locator('.toast')).toContainText('No ordinary pages to close here');
  await expect(question(mozel)).toHaveCount(0);
  await searchRow().locator('.filter-input').press('Escape');
  await expect(rest.locator('.lens-sweep')).not.toHaveAttribute('aria-disabled', 'true');
  await pointerAway();
});

test('each rule’s sign folds its section and unfolds it, by the pointer and by the keyboard; folded, the rule stays, its sign and line only; kept per space across a restart', async () => {
  const { chrome } = mozel;
  // (The left's rules; the projects' rule is the right sidebar's, whose folds are the window's: projects-right.spec.ts.)
  const rule = (kind: string) => chrome.locator(`.space-open .side-rule.${kind}`);
  const sign = (kind: string) => rule(kind).locator('> .rule-sign');
  await list().evaluate((el) => (el.scrollTop = 0));
  for (const [kind, rowSel] of [['bookmarks-head', '.bookmarks-section .bmk-folder'], ['pin-rule', '.list.pinned .item'], ['rest-rule', '.space-open .list > .item']] as const) {
    await expect(sign(kind)).toHaveAttribute('aria-expanded', 'true');
    expect(await chrome.locator(rowSel).count()).toBeGreaterThan(0);
    await rule(kind).scrollIntoViewIfNeeded();
    await sign(kind).click();
    await expect(sign(kind)).toHaveAttribute('aria-expanded', 'false');
    await expect(rule(kind)).toHaveClass(/\bfolded\b/);
    await expect(chrome.locator(rowSel)).toHaveCount(0);
    // The rule stays: its sign and its line, no number.
    await expect(rule(kind)).toBeVisible();
    expect(await rule(kind).evaluate((el) => (el as HTMLElement).innerText.trim())).toBe('');
  }
  expect((await snap()).spaces.find((one) => one.id === 'space-a')!.folds).toEqual(['bookmarks', 'pinned', 'browsing']);
  // Folded, the list is its three rules, under the trays' rule (the projects' trays, all empty, behind its sign).
  await expect.poll(sections).toEqual(['rule trays', 'rule bookmarks', 'rule pinned', 'rule rest']);
  // What is in front inside a folded section lights its rule's sign, and no other.
  const ink = (kind: string) => sign(kind).evaluate((el) => getComputedStyle(el).color);
  await bridge('item:activate', { itemId: 'o3' });
  await expect(rule('rest-rule')).toHaveClass(/\bholds-front\b/);
  await expect(rule('pin-rule')).not.toHaveClass(/\bholds-front\b/);
  await expect.poll(async () => (await ink('rest-rule')) !== (await ink('pin-rule'))).toBe(true);
  await bridge('item:activate', { itemId: 'pin0' });
  await expect(rule('pin-rule')).toHaveClass(/\bholds-front\b/);
  await expect(rule('rest-rule')).not.toHaveClass(/\bholds-front\b/);
  // By the keyboard: Return on a sign unfolds its section, and nothing in the list moves for a key. (The pointer away
  // first: a rule that moves from under a resting pointer loses its hover, which is not the key's doing.)
  await pointerAway();
  await sign('pin-rule').focus();
  await chrome.waitForTimeout(300);
  await chrome.evaluate(() => {
    const seen = window as unknown as { moving: string[] };
    seen.moving = [];
    const list = document.querySelector('.space-open .list:not(.pinned)')!;
    const until = performance.now() + 1500;
    const tick = (): void => {
      for (const animation of list.getAnimations({ subtree: true })) {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        if (!(target instanceof Element) || target.closest('.indicator')) continue;
        const what = `${target.getAttribute('class') ?? ''}: ${animation instanceof CSSTransition ? animation.transitionProperty : 'animate()'}`;
        if (!seen.moving.includes(what)) seen.moving.push(what);
      }
      if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await chrome.keyboard.press('Enter');
  await expect(sign('pin-rule')).toHaveAttribute('aria-expanded', 'true');
  await expect(sign('pin-rule')).toBeFocused();
  await expect(chrome.locator('.list.pinned .item')).toHaveCount(2);
  await chrome.waitForTimeout(500);
  expect(await chrome.evaluate(() => (window as unknown as { moving: string[] }).moving)).toEqual([]);
  await chrome.keyboard.press(' ');
  await expect(sign('pin-rule')).toHaveAttribute('aria-expanded', 'false');
  // The other space has its own: nothing folded there.
  await bridge('space:activate', { spaceId: 'space-b' });
  await expect(sign('rest-rule')).toHaveAttribute('aria-expanded', 'true');
  await bridge('space:activate', { spaceId: 'space-a' });
  await expect(sign('rest-rule')).toHaveAttribute('aria-expanded', 'false');
  // Kept across a restart.
  await mozel.close();
  mozel = await launch();
  await expect(mozel.chrome.locator('.space-open .side-rule.rest-rule > .rule-sign')).toHaveAttribute('aria-expanded', 'false', { timeout: 20_000 });
  await expect.poll(sections).toEqual(['rule trays', 'rule bookmarks', 'rule pinned', 'rule rest']);
  // Unfolded again, each by its sign.
  for (const kind of ['bookmarks-head', 'pin-rule', 'rest-rule']) {
    await mozel.chrome.locator(`.space-open .side-rule.${kind} > .rule-sign`).click();
    await expect(mozel.chrome.locator(`.space-open .side-rule.${kind} > .rule-sign`)).toHaveAttribute('aria-expanded', 'true');
  }
  expect((await snap()).spaces.find((one) => one.id === 'space-a')!.folds).toEqual([]);
  await pointerAway();
});

test('a drop on a folded section’s rule does what a drop on the section does, and the section stays folded', async () => {
  const { chrome } = mozel;
  const spaceId = 'space-a';
  await list().evaluate((el) => (el.scrollTop = 0));
  await bridge('space:fold', { spaceId, section: 'bookmarks', folded: true });
  await bridge('space:fold', { spaceId, section: 'browsing', folded: true });
  await expect(chrome.locator('.bookmarks-head > .rule-sign')).toHaveAttribute('aria-expanded', 'false');
  await settled(chrome, '.sidebar');
  // A project's page, carried from the right sidebar onto the folded bookmarks' rule: a bookmark, the section still folded.
  const before = (await snap()).bookmarks.length;
  const from = await centre('.sidebar-right .list .item[data-id="p2"]');
  const to = await centre('.bookmarks-head > .rule-line');
  expect([from.reach, to.reach]).toEqual([true, true]);
  await drag(from, to, async () => (await chrome.locator('.bookmarks-head.drop').count()) === 1);
  await expect.poll(async () => (await snap()).bookmarks.length).toBe(before + 1);
  await expect(chrome.locator('.bookmarks-head > .rule-sign')).toHaveAttribute('aria-expanded', 'false');
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(0);
  // Another project's page carried onto the folded ordinary section's rule: out of its project, at the end of the left list.
  await settled(chrome, '.sidebar');
  const page = await centre('.sidebar-right .list .item[data-id="p3"]');
  const end = await centre('.side-rule.rest-rule > .rule-line');
  expect([page.reach, end.reach]).toEqual([true, true]);
  await drag(page, end, async () => (await chrome.locator('.side-rule.rest-rule.drop').count()) === 1);
  await expect.poll(async () => (await space()).itemIds.at(-1)).toBe('p3');
  expect((await space()).groupOf['p3']).toBeUndefined();
  await expect(chrome.locator('.side-rule.rest-rule > .rule-sign')).toHaveAttribute('aria-expanded', 'false');
  await bridge('space:fold', { spaceId, section: 'bookmarks', folded: false });
  await bridge('space:fold', { spaceId, section: 'browsing', folded: false });
  await pointerAway();
});
