// The strip: the spaces are discs in one row under the address field, the open one is the pill with its name, and what
// stands under the strip is the open space's own: its favorites, its tabs, its bookmarks. A click on a disc, a swipe, or
// a drop of a tab on a disc slides to the space; a key is in place at once. Favorites and bookmarks go to another space
// by a drop on its disc.
import { expect, test } from '@playwright/test';
import { bookmarksIn, launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string; itemIds: string[]; activeItemId: string | null }>;
  items: Record<string, { kind: string; title: string; url?: string }>;
  favorites: Array<{ id: string; title: string; url: string; spaceId: string | null }>;
  bookmarks: Array<{ id: string; title: string; folder: string | null; spaceId: string }>;
  collapsedFolders: string[];
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = async () => (await bridge('state:get')) as Snapshot;
const open = async () => {
  const snap = await state();
  return snap.spaces.find((s) => s.id === snap.activeSpaceId)!.name;
};
const disc = (name: string) => mozel.chrome.locator(`.spaces .space[aria-label^="Space ${name}"]`);
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Where an element stands, read in one go: the discs are drawn again whenever the state changes. */
const box = async (selector: string): Promise<Box> => {
  let found: Box | null = null;
  await expect
    .poll(async () => {
      found = await mozel.chrome.evaluate((sel) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      }, selector);
      return found;
    })
    .not.toBeNull();
  return found!;
};
const discBox = (name: string) => box(`.spaces .space[aria-label^="Space ${name}"]`);
/** Fires an application-menu item by label (menu accelerators are not deliverable through Playwright). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** A space with a name and one page; it is the open one afterwards. */
const makeSpace = async (name: string): Promise<string> => {
  const { spaceId } = (await bridge('space:create', {})) as { spaceId: string };
  await bridge('space:rename', { spaceId, name, glyph: null });
  await bridge('item:open-url', { input: `${server.url}/page?${encodeURIComponent(name)}`, background: false });
  await expect(disc(name)).toHaveAttribute('aria-current', 'true');
  return spaceId;
};
const goTo = async (spaceId: string): Promise<void> => {
  await bridge('space:activate', { spaceId });
  await expect(mozel.chrome.locator(`.spaces .space[data-id="${spaceId}"]`)).toHaveAttribute('aria-current', 'true');
};
/**
 * Holds every animation the page starts at its first frame, so that a slide can be looked at;
 * `letGo` lets them run to their end.
 */
type Animate = (keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => Animation;
const hold = () =>
  mozel.chrome.evaluate(() => {
    const elements = Element.prototype as unknown as { animate: Animate };
    const w = window as unknown as { __animate?: Animate };
    w.__animate ??= elements.animate;
    const animate = w.__animate;
    elements.animate = function (this: Element, ...args: Parameters<Animate>) {
      const animation = animate.apply(this, args);
      animation.pause();
      return animation;
    };
  });
const letGo = () =>
  mozel.chrome.evaluate(() => {
    const elements = Element.prototype as unknown as { animate: Animate };
    const w = window as unknown as { __animate?: Animate };
    if (w.__animate) elements.animate = w.__animate;
    for (const animation of document.getAnimations()) if (animation.playState === 'paused') animation.finish();
  });
/** Where the parts of the sidebar under the strip stand, left edges in px. */
const lefts = () =>
  mozel.chrome.evaluate(() => {
    const x = (selector: string) => Math.round(document.querySelector(selector)?.getBoundingClientRect().x ?? Number.NaN);
    // What is parked to the side must not give anything a place to scroll to: the stage clips
    // it (and cannot be scrolled, by a script either), and the sidebar and the page are no wider for it.
    const stage = document.querySelector('.space-stage')!;
    const side = document.querySelector('.sidebar')!;
    const page = document.documentElement;
    stage.scrollLeft = 60;
    return {
      tabs: x('.space-open'),
      every: x('.favorites .fav.every'),
      ghost: x('.space-ghost'),
      ghosts: document.querySelectorAll('.space-ghost').length,
      scrolls: [stage.scrollLeft, side.scrollLeft, side.scrollWidth, page.scrollWidth - page.clientWidth],
    };
  });
/** A swipe of two fingers as the page gets it: wheel events a frame apart, the fingers' steps and then the dying tail. */
const swipe = (direction: 1 | -1, down = 0) =>
  mozel.chrome.evaluate(
    async ([dir, dy]) => {
      const target = document.querySelector('.space-open .list:not(.pinned)')!;
      for (const step of [2, 6, 14, 24, 30, 28, 22, 20, 18, 16, 14, 12, 10, 8, 6, 5, 4, 3, 2, 2, 1, 1]) {
        target.dispatchEvent(new WheelEvent('wheel', { deltaX: step * dir, deltaY: dy, bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 12));
      }
    },
    [direction, down] as const,
  );

/**
 * Native menus cannot be pressed from here: instead of showing one, main keeps the menu it
 * built, so that a test can read what it offers and press an entry as the user would.
 */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const menus = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    const g = globalThis as unknown as { __popup?: unknown; __menu?: Electron.Menu };
    g.__popup ??= menus.popup;
    menus.popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const showMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __popup?: (this: Electron.Menu) => void };
    if (g.__popup) (Menu.prototype as unknown as { popup: unknown }).popup = g.__popup;
  });
interface Entry {
  label: string;
  checked: boolean;
  enabled: boolean;
  submenu: string[] | null;
}
/** The entry with this label in the menu main built last. */
const entry = (label: string) =>
  mozel.app.evaluate((_, wanted): Entry | null => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((i) => i.label === wanted);
    return item ? { label: item.label, checked: item.checked, enabled: item.enabled, submenu: item.submenu ? item.submenu.items.map((i) => i.label) : null } : null;
  }, label);
/** Presses an entry of that menu, or one of its submenu. */
const press = (label: string, inner?: string) =>
  mozel.app.evaluate(
    (_, [wanted, sub]) => {
      const top = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((i) => i.label === wanted);
      const item = sub ? top?.submenu?.items.find((i) => i.label === sub) : top;
      if (!item) throw new Error(`no menu entry ${wanted}${sub ? ` › ${sub}` : ''}`);
      (item as unknown as { click: () => void }).click();
    },
    [label, inner] as const,
  );

let home = '';
let work = '';
let play = '';

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Alpha page</title><h1>Alpha</h1>',
    '/two': '<title>Beta page</title><p>two</p>',
    '/three': '<title>Gamma page</title><p>three</p>',
    '/page': '<title>A page</title><p>page</p>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { theme: 'light', notifications: { agentDone: false, replyBar: false } });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Alpha page' })).toBeVisible();
  home = (await state()).spaces[0]!.id;
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the spaces are a row of discs under the address field; the open one is a pill with its name', async () => {
  const { chrome } = mozel;
  // Top to bottom: the address, the strip, and under it what belongs to the open space (its favorites, then its list,
  // which holds its bookmarks too).
  const tops: number[] = [];
  for (const part of ['.fleet', '.favorites', '.space-open', '.footer']) tops.push((await box(`.sidebar ${part}`)).y);
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  // One row, 40 pt with the room above it, however many spaces there are.
  const cost = () => chrome.locator('.fleet').evaluate((el) => el.getBoundingClientRect().height + parseFloat(getComputedStyle(el).marginTop) + parseFloat(getComputedStyle(el).marginBottom));
  expect(await cost()).toBe(40);
  await expect(disc('Home')).toHaveAttribute('aria-current', 'true');
  await expect(disc('Home').locator('.name')).toHaveText('Home');

  work = await makeSpace('Workshop');
  play = await makeSpace('Play');
  expect(await cost()).toBe(40);
  // In their order; the open one says its name, the others are their letter.
  // Read in one step in the page, and again until it holds: the strip is drawn anew at every change, and a disc that was
  // found a moment ago is out of the page by the time it is read. What is not in the page has no rendered text, only its
  // text content, hidden names and all ("PPlayHomeWorkshop").
  await expect
    .poll(() => chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.spaces > .space')].map((el) => el.innerText.trim().split(/\s+/).join(' '))))
    .toEqual(['H', 'W', 'P Play']);
  for (const name of ['Home', 'Workshop']) {
    const closed = await discBox(name);
    expect([Math.round(closed.width), Math.round(closed.height)], name).toEqual([22, 22]);
  }
  // The pill is as wide as the longest name asks for, whichever space is open: what stands after it keeps its place.
  const pill = async () => Math.round((await box('.spaces .space.active')).width);
  const plus = async () => Math.round((await box('.fleet .space-add')).x);
  const widthAtPlay = await pill();
  const plusAtPlay = await plus();
  await goTo(home);
  expect(await pill()).toBe(widthAtPlay);
  expect(await plus()).toBe(plusAtPlay);
  await goTo(work);
  expect(await pill()).toBe(widthAtPlay);
  expect(Math.round((await discBox('Play')).x)).toBe(plusAtPlay - 30);
  // The name fits in it.
  expect(await chrome.evaluate(() => [document.querySelector('.spaces .space.active .name')!].map((el) => [el.textContent, el.clientWidth > 0 && el.scrollWidth <= el.clientWidth])[0])).toEqual(['Workshop', true]);
  // Under the strip: this space's tabs and nothing of the others'.
  await expect(chrome.locator('.space-open .list:not(.pinned) > .item')).toHaveCount(1);
  await goTo(home);
});

test('a space keeps its own favorites and bookmarks; a favorite can be kept in every space', async () => {
  const { chrome } = mozel;
  const tiles = () => chrome.locator('.favorites .fav').evaluateAll((els) => els.map((el) => [el.getAttribute('title'), el.classList.contains('every')]));
  const { id: alpha } = (await bridge('favorite:add', { url: `${server.url}/`, title: 'Alpha page' })) as { id: string };
  await bridge('bookmark:add', { url: `${server.url}/two`, title: 'Beta page', folder: 'Reading' });
  await bridge('bookmark:folder-toggle', { folder: 'Reading' });
  await expect.poll(tiles).toEqual([['Alpha page', false]]);
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  await expect(chrome.locator('.bookmarks-section .bmk-folder')).toHaveClass(/collapsed/);

  // Another space has none of it: an empty tile, and no bookmarks' section.
  await goTo(work);
  await expect(chrome.locator('.favorites .fav')).toHaveCount(0);
  await expect(chrome.locator('.favorites .fav-empty')).toBeVisible();
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
  // What is added here is this space's: the same page can be kept in two spaces, in a folder of the same name that is not the other's.
  await bridge('favorite:add', { url: `${server.url}/three`, title: 'Gamma page' });
  await bridge('bookmark:add', { url: `${server.url}/two`, title: 'Beta page', folder: 'Reading' });
  await expect.poll(tiles).toEqual([['Gamma page', false]]);
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  await expect(chrome.locator('.bookmarks-section .bmk-folder')).not.toHaveClass(/collapsed/);
  await expect(chrome.locator('.bookmarks-section .bmk')).toHaveCount(1);
  // The drawer says whose bookmarks it shows.
  await menu('Show All Bookmarks');
  await expect(chrome.locator('.drawer .bookmarks .head .sub')).toHaveText('1 bookmark in Workshop');
  await menu('Show All Bookmarks');

  // Kept in every space, Home's tile stands first here too, and says so in its tooltip.
  await bridge('favorite:space', { id: alpha, spaceId: null });
  await expect(chrome.locator('.toast')).toHaveText('Favorite shows in every space');
  await expect.poll(tiles).toEqual([['Alpha page · in every space', true], ['Gamma page', false]]);
  await goTo(play);
  await expect.poll(tiles).toEqual([['Alpha page · in every space', true]]);
  await goTo(home);
  await expect.poll(tiles).toEqual([['Alpha page · in every space', true]]);
  await expect(chrome.locator('.bookmarks-section .bmk-folder')).toHaveClass(/collapsed/);
});

test('a click on a disc slides to its space; the tiles kept in every space stay where they are', async () => {
  const { chrome } = mozel;
  const width = Math.round((await box('.space-stage')).width);
  const resting = await lefts();
  expect(resting).toMatchObject({ tabs: 0, ghosts: 0 });
  expect([resting.scrolls[0], resting.scrolls[1], resting.scrolls[3]]).toEqual([0, 0, 0]);
  // Held at its first frame: the page that was there is a picture of itself, in place; the new
  // page stands one sidebar to the right (Workshop comes after Home).
  await hold();
  await disc('Workshop').click();
  await expect(disc('Workshop')).toHaveAttribute('aria-current', 'true');
  await expect.poll(async () => (await lefts()).ghosts).toBe(1);
  expect(await lefts()).toEqual({ tabs: width, every: resting.every, ghost: 0, ghosts: 1, scrolls: resting.scrolls });
  // The picture is not the page: no row in it is found, and it takes neither a click nor the keyboard.
  await expect(chrome.locator('.space-open .list:not(.pinned) > .item')).toHaveCount(1);
  await expect(chrome.locator('.list .item', { hasText: 'Alpha page' })).toHaveCount(0);
  expect(await chrome.locator('.space-ghost').evaluate((el) => [(el as HTMLElement).inert, el.getAttribute('aria-hidden'), el.childElementCount, el.shadowRoot])).toEqual([true, 'true', 0, null]);
  await letGo();
  await expect(chrome.locator('.space-ghost')).toHaveCount(0);
  expect(await lefts()).toMatchObject({ tabs: 0, every: resting.every, ghosts: 0, scrolls: resting.scrolls });

  // Back to a space that stands before it: from the left.
  await hold();
  await disc('Home').click();
  await expect(disc('Home')).toHaveAttribute('aria-current', 'true');
  await expect.poll(async () => (await lefts()).ghosts).toBe(1);
  expect(await lefts()).toMatchObject({ tabs: -width, every: resting.every, ghost: 0, scrolls: resting.scrolls });
  await letGo();
  await expect(chrome.locator('.space-ghost')).toHaveCount(0);
});

test('a key, a menu and reduced motion are in place at once', async () => {
  const { chrome } = mozel;
  // What is held under the strip (a toast that is still on show is held too, elsewhere).
  const moving = () => chrome.evaluate(() => document.getAnimations().filter((a) => a.playState === 'paused' && (a.effect as KeyframeEffect | null)?.target?.closest('.space-stage')).length);
  await hold();
  // ← → walk the strip, Enter opens: nothing slides.
  await disc('Home').focus();
  await chrome.keyboard.press('ArrowRight');
  await expect(disc('Workshop')).toBeFocused();
  await chrome.keyboard.press('Enter');
  await expect(disc('Workshop')).toHaveAttribute('aria-current', 'true');
  await expect(disc('Workshop')).toBeFocused(); // the disc that had the keyboard keeps it through the redraw
  expect(await moving()).toBe(0);
  expect(await lefts()).toMatchObject({ tabs: 0, ghosts: 0 });
  // ⌥⌘→ (the menu's Next Space).
  await menu('Next Space');
  await expect(disc('Play')).toHaveAttribute('aria-current', 'true');
  expect(await moving()).toBe(0);
  expect(await lefts()).toMatchObject({ tabs: 0, ghosts: 0 });
  // With motion turned down, a click is in place at once too.
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  await disc('Home').click();
  await expect(disc('Home')).toHaveAttribute('aria-current', 'true');
  expect(await moving()).toBe(0);
  expect(await lefts()).toMatchObject({ tabs: 0, ghosts: 0 });
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
  await letGo();
});

test('two fingers sideways go to the space beside the open one', async () => {
  const { chrome } = mozel;
  expect(await open()).toBe('Home');
  // Fingers to the left: the next space. One swipe is one step, however long its tail.
  await swipe(1);
  await expect.poll(open).toBe('Workshop');
  await chrome.waitForTimeout(300);
  expect(await open()).toBe('Workshop');
  await swipe(1);
  await expect.poll(open).toBe('Play');
  // Nothing after the last: it stays.
  await chrome.waitForTimeout(300);
  await swipe(1);
  await chrome.waitForTimeout(200);
  expect(await open()).toBe('Play');
  // Fingers to the right: back.
  await swipe(-1);
  await expect.poll(open).toBe('Workshop');
  // A scroll up or down that drifts sideways is a scroll.
  await chrome.waitForTimeout(300);
  await swipe(1, 40);
  await chrome.waitForTimeout(200);
  expect(await open()).toBe('Workshop');
  // As the system sends it: one notch of a wheel that tilts, with the pointer on the sidebar.
  await chrome.waitForTimeout(300);
  await chrome.mouse.move(140, 420);
  await chrome.mouse.wheel(-120, 0);
  await expect.poll(open).toBe('Home');
  await expect(chrome.locator('.space-ghost')).toHaveCount(0);
});

test('a drop on a disc gives it what was dragged: a favorite, a bookmark, a folder, a tab', async () => {
  const { chrome } = mozel;
  expect(await open()).toBe('Home');
  const { id: own } = (await bridge('favorite:add', { url: `${server.url}/two`, title: 'Beta page' })) as { id: string };
  await bridge('bookmark:add', { url: `${server.url}/three`, title: 'Gamma page' });
  await expect.poll(() => bookmarksIn(mozel)).toBe(2);

  // A favorite: it leaves this space's row for the other's; the view stays, the disc says that it took it.
  await chrome.locator(`.favorites .fav[data-id="${own}"]`).dragTo(disc('Play'));
  await expect(chrome.locator('.toast')).toHaveText('Favorite moved to Play');
  await expect(chrome.locator(`.favorites .fav[data-id="${own}"]`)).toHaveCount(0);
  expect(await open()).toBe('Home');
  // A bookmark, and a folder with what is in it.
  await chrome.locator('.bookmarks-section .bmk', { hasText: 'Gamma page' }).dragTo(disc('Play'));
  await expect(chrome.locator('.toast')).toHaveText('Bookmark moved to Play');
  await chrome.locator('.bookmarks-section .bmk-folder', { hasText: 'Reading' }).dragTo(disc('Play'));
  await expect(chrome.locator('.toast')).toHaveText('Folder moved to Play · 1 bookmark');
  await expect(chrome.locator('.bookmarks-head')).toBeVisible();
  await expect(chrome.locator('.bookmarks-section .bmk, .bookmarks-section .bmk-folder')).toHaveCount(0);
  expect(await open()).toBe('Home');
  // Nothing lands on the open space's own pill.
  await chrome.locator('.favorites .fav.every').dragTo(disc('Home'));
  expect((await state()).favorites.map((f) => [f.title, f.spaceId])).toEqual([['Alpha page', null]]);

  // A tab takes the view along.
  await bridge('item:open-url', { input: `${server.url}/two`, background: true });
  const tab = chrome.locator('.list:not(.pinned) > .item', { hasText: 'Beta page' });
  await expect(tab).toBeVisible();
  await tab.dragTo(disc('Play'));
  await expect(disc('Play')).toHaveAttribute('aria-current', 'true');
  await expect(chrome.locator('.list:not(.pinned) > .item', { hasText: 'Beta page' })).toHaveCount(1);
  await expect(chrome.locator('.space-ghost')).toHaveCount(0);
  // Play has what was given to it: the favorite after the one kept everywhere, the bookmarks in their folder, folded as it was.
  const snap = await state();
  expect(snap.favorites.map((f) => [f.title, f.spaceId === null])).toEqual([['Alpha page', true], ['Beta page', false]]);
  expect(snap.bookmarks.map((b) => [b.title, b.folder])).toEqual([['Gamma page', null], ['Beta page', 'Reading']]);
  expect(snap.collapsedFolders).toEqual(['Reading']);

  // Along the strip, a space lands before or after another: Play before Home.
  await disc('Play').dragTo(disc('Home'), { targetPosition: { x: 3, y: 11 } });
  await expect.poll(async () => (await state()).spaces.map((s) => s.name)).toEqual(['Play', 'Home', 'Workshop']);
  // No drag is left behind.
  await expect(chrome.locator('.spaces .drop-target, .spaces .drop-before, .spaces .drop-after, .spaces .dragging')).toHaveCount(0);
});

test('the menus do what a drop does: Show in Every Space, Move to Space', async () => {
  const { chrome } = mozel;
  expect(await open()).toBe('Play');
  const before = await state();
  const beta = before.favorites.find((f) => f.title === 'Beta page')!;
  const gamma = before.bookmarks.find((b) => b.title === 'Gamma page')!;
  await keepMenus();
  // A tile of this space: not kept everywhere, and it can go to either of the others.
  await bridge('favorite:context-menu', { id: beta.id });
  expect(await entry('Show in Every Space')).toMatchObject({ checked: false, enabled: true });
  expect(await entry('Move to Space')).toMatchObject({ enabled: true, submenu: ['Home', 'Workshop'] });
  await press('Show in Every Space');
  await expect(chrome.locator('.toast')).toHaveText('Favorite shows in every space');
  await expect(chrome.locator('.favorites .fav.every')).toHaveCount(2);
  // Kept everywhere, the entry is ticked; unticked, the tile is this space's own again.
  await bridge('favorite:context-menu', { id: beta.id });
  expect(await entry('Show in Every Space')).toMatchObject({ checked: true });
  await press('Show in Every Space');
  await expect(chrome.locator('.toast')).toHaveText('Favorite moved to Play');
  await expect.poll(async () => (await state()).favorites.map((f) => [f.title, f.spaceId])).toEqual([['Alpha page', null], ['Beta page', play]]);
  // To another space, and the view stays.
  await bridge('favorite:context-menu', { id: beta.id });
  await press('Move to Space', 'Workshop');
  await expect(chrome.locator('.toast')).toHaveText('Favorite moved to Workshop');
  await expect(chrome.locator(`.favorites .fav[data-id="${beta.id}"]`)).toHaveCount(0);
  expect(await open()).toBe('Play');
  await bridge('favorite:space', { id: beta.id, spaceId: play });

  // A bookmark and a bookmark folder offer the same; a space's menu removes it.
  await bridge('bookmark:context-menu', { id: gamma.id, x: 40, y: 700 });
  expect(await entry('Move to Space')).toMatchObject({ enabled: true, submenu: ['Home', 'Workshop'] });
  await press('Move to Space', 'Home');
  await expect(chrome.locator('.toast')).toHaveText('Bookmark moved to Home');
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
  await bridge('bookmark:space', { id: gamma.id, spaceId: play });
  await expect.poll(() => bookmarksIn(mozel)).toBe(2);
  await bridge('bookmark:folder-menu', { folder: 'Reading', x: 40, y: 700 });
  expect(await entry('Move to Space')).toMatchObject({ enabled: true, submenu: ['Home', 'Workshop'] });
  await bridge('space:context-menu', { spaceId: play, x: 40, y: 120 });
  expect(await entry('Remove “Play”…')).toMatchObject({ enabled: true });
  await showMenus();
});

test('a rename in the pill survives a redraw; a removed space leaves what it kept to the one beside it', async () => {
  const { chrome } = mozel;
  expect(await open()).toBe('Play');
  await disc('Play').locator('.name').dblclick();
  const field = chrome.locator('.spaces .space.editing input.name');
  await field.fill('Playground');
  // The sidebar is drawn again while the field is open (a page loads): what was typed stays, and so does the keyboard.
  await bridge('item:open-url', { input: `${server.url}/three`, background: true });
  await expect(chrome.locator('.list:not(.pinned) > .item', { hasText: 'Gamma page' })).toBeVisible();
  await expect(field).toHaveValue('Playground');
  await expect(field).toBeFocused();
  await field.press('Enter');
  await expect(disc('Playground').locator('.name')).toHaveText('Playground');

  // Removed, its tabs close; its favorite goes to the space beside it, its bookmarks into a folder there that bears its name.
  await bridge('space:remove', { spaceId: play });
  await expect(chrome.locator('.spaces .space')).toHaveCount(2);
  expect(await open()).toBe('Home');
  const snap = await state();
  expect(snap.favorites.map((f) => [f.title, f.spaceId === null])).toEqual([['Alpha page', true], ['Beta page', false]]);
  expect(snap.bookmarks.map((b) => [b.title, b.folder])).toEqual([['Beta page', 'Playground/Reading'], ['Gamma page', 'Playground']]);
  await expect.poll(() => bookmarksIn(mozel)).toBe(2);
});

test('more spaces than fit: the strip scrolls, fades where it goes on, and keeps the open pill in sight', async () => {
  const { chrome } = mozel;
  for (const name of ['Design', 'Ops', 'Travel', 'Money', 'Garden', 'Music']) await makeSpace(name);
  await goTo(home);
  const strip = chrome.locator('.spaces');
  const scroll = () => strip.evaluate((el) => ({ left: Math.round(el.scrollLeft), more: el.scrollWidth > el.clientWidth + 1, classes: [...el.classList].filter((c) => c.startsWith('more')).sort() }));
  // Read in one go, from the page: a disc is drawn again whenever the state changes, and one that was found a moment ago may be gone.
  const inSight = (name: string) =>
    chrome.evaluate((label) => {
      const r = document.querySelector(`.spaces .space[aria-label^="Space ${label}"]`)!.getBoundingClientRect();
      const s = document.querySelector('.spaces')!.getBoundingClientRect();
      return r.left >= s.left - 1 && r.right <= s.right + 1;
    }, name);
  // Home is the second of eight: the strip stands at its start and fades to the right; the plus keeps its place at the end.
  expect(await scroll()).toEqual({ left: 0, more: true, classes: ['more-right'] });
  expect(await inSight('Home')).toBe(true);
  expect(await inSight('Music')).toBe(false);
  const plus = await box('.fleet .space-add');
  expect(Math.round(plus.x + plus.width)).toBe(Math.round((await box('.sidebar')).width) - 10);
  // The last space: the strip moves to show its pill, and fades to the left.
  await bridge('space:activate', { spaceId: (await state()).spaces.at(-1)!.id });
  await expect(disc('Music')).toHaveAttribute('aria-current', 'true');
  expect(await inSight('Music')).toBe(true);
  expect((await scroll()).classes).toEqual(['more-left']);
  expect(Math.round((await box('.fleet .space-add')).x)).toBe(Math.round(plus.x));
  // One in the middle: its neighbours are in sight too, and the strip fades both ways.
  await bridge('space:activate', { spaceId: (await state()).spaces.find((s) => s.name === 'Ops')!.id });
  await expect(disc('Ops')).toHaveAttribute('aria-current', 'true');
  expect([await inSight('Design'), await inSight('Ops'), await inSight('Travel')]).toEqual([true, true, true]);
  expect((await scroll()).classes).toEqual(['more-left', 'more-right']);
  // A swipe over the strip moves the strip, not the space.
  const before = (await scroll()).left;
  const strong = await box('.spaces');
  await chrome.mouse.move(strong.x + strong.width / 2, strong.y + strong.height / 2);
  await chrome.mouse.wheel(-120, 0);
  await expect.poll(async () => (await scroll()).left).toBeLessThan(before);
  expect(await open()).toBe('Ops');
  await goTo(home);
});

test('the strip and what each space keeps come back after a restart', async () => {
  const before = await state();
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  const after = await state();
  expect(after.spaces.map((s) => s.name)).toEqual(before.spaces.map((s) => s.name));
  expect(after.activeSpaceId).toBe(before.activeSpaceId);
  expect(after.favorites.map((f) => [f.title, f.spaceId])).toEqual(before.favorites.map((f) => [f.title, f.spaceId]));
  expect(after.bookmarks.map((b) => [b.title, b.folder, b.spaceId])).toEqual(before.bookmarks.map((b) => [b.title, b.folder, b.spaceId]));
  await expect(disc('Home')).toHaveAttribute('aria-current', 'true');
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(2);
  await goTo(work);
  await expect(mozel.chrome.locator('.favorites .fav')).toHaveCount(2);
  await expect(mozel.chrome.locator('.favorites .fav.every')).toHaveCount(1);
  await expect.poll(() => bookmarksIn(mozel)).toBe(1);
});
