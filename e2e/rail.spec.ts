// The shell: the sidebar lists every space with what its sessions do. Folded, it goes away whole (there is no rail of
// icons and no strip above the page): the left edge brings it out, the page's own bar carries
// the address, and nothing that asks for the user gets lost (find, toasts and questions: also
// e2e/sidebar-hide.spec.ts).
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

interface SessionInfo {
  id: string;
  status: string;
  lastOutputAt: number;
}
interface StateView {
  spaces: Array<{ id: string; name: string; activeItemId: string | null; itemIds: string[] }>;
  items: Record<string, { kind: string; sessionId?: string }>;
}

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = async () => (await bridge('state:get')) as StateView;
const session = async (id: string) => ((await bridge('term:list')) as SessionInfo[]).find((s) => s.id === id)!;
/** The session of the terminal that is the active item of a space. */
const activeSession = async (spaceId: string): Promise<string> => {
  const snap = await state();
  const space = snap.spaces.find((s) => s.id === spaceId)!;
  return snap.items[space.activeItemId!]!.sessionId!;
};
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
const app = () => mozel.chrome.locator('.app');
const overlayPage = () => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;

let home = '';
let work = '';

test.beforeAll(async () => {
  server = await startServer({
    '/': '<title>Hello Mozel</title><h1>Hello</h1><a id="link" href="/two">a link</a><button id="geo" onclick="navigator.geolocation.getCurrentPosition(()=>{document.title=\'geo-ok\'},()=>{document.title=\'geo-denied\'})">geo</button>',
    '/two': '<title>Second page</title><p>two</p>',
  });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

/** The sidebars have stopped moving: no glide under way and no animation running (a key glides too). */
const sidesStill = () =>
  expect.poll(() => mozel.chrome.evaluate(() => document.querySelector('.app')!.classList.contains('side-moving') || document.querySelector('.app')!.classList.contains('projects-moving') || document.getAnimations().some((one) => one.playState === 'running')), { timeout: 5_000 }).toBe(false);

test('the sidebar shows every space with what its sessions do; a shell that only printed its prompt is not waiting', async () => {
  const { chrome } = mozel;
  // No heading: the row of discs is the spaces. The name is kept for assistive technology.
  await expect(chrome.locator('.sidebar .section-label')).toHaveCount(0);
  await expect(chrome.locator('.sidebar .fleet')).toHaveAttribute('aria-label', 'Spaces');
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(chrome.locator('.list .item', { hasText: 'Hello Mozel' })).toBeVisible();
  // A terminal in Home that nobody types in.
  await menuCommand(mozel, 'New Terminal');
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  home = (await state()).spaces[0]!.id;
  const idle = await activeSession(home);

  // A second space: Home becomes a disc, and everything in Home is out of view from here on.
  await chrome.locator('.fleet .add').click();
  await expect(chrome.locator('.spaces .space')).toHaveCount(2);
  work = (await state()).spaces[1]!.id;
  const homeRow = chrome.locator(`.space[data-id="${home}"]`);
  const workRow = chrome.locator(`.space[data-id="${work}"]`);
  await expect(workRow).toHaveAttribute('aria-current', 'true');
  await expect(homeRow).not.toHaveAttribute('aria-current', 'true');
  // The spaces stand in one row in their order; the open one is the pill with its name, and its tabs are under the strip.
  const strip = () => chrome.locator('.spaces > .space').evaluateAll((els) => els.map((el) => [el.getAttribute('aria-label')?.replace(/,.*/, ''), el.querySelector('.name')?.textContent ?? null]));
  expect(await strip()).toEqual([['Space Home', null], ['Space Space 2', 'Space 2']]);
  await expect(chrome.locator('.fleet .space-open')).toHaveCount(0);
  await expect(chrome.locator('.space-stage .space-open')).toHaveCount(1);
  // A closed space says how much it holds in its tooltip; Home's shell went quiet out of view, but it was never asked anything.
  await expect.poll(async () => (await session(idle)).status, { timeout: 10_000 }).toBe('idle');
  await expect(homeRow).toHaveAttribute('title', 'Home · 2 tabs');
  await expect(homeRow.locator('.dot')).toHaveCount(0);

  // A terminal here that is given something to do.
  await menuCommand(mozel, 'New Terminal');
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  const busy = await activeSession(work);
  await expect.poll(async () => (await session(busy)).status, { timeout: 10_000 }).toBe('idle');
  await bridge('term:write', { sessionId: busy, data: 'sleep 3; echo done\r' });
  // From Home, the other space's row says what its session does, and then that it has finished.
  await homeRow.click();
  await expect(homeRow).toHaveAttribute('aria-current', 'true');
  // It says so with the marks of the rows, not with words: the pulse, then the amber one. The words are in the tooltip and the disc's name.
  await expect(workRow.locator('.disc .dot.running')).toHaveCount(1);
  await expect(workRow.locator('.disc .dot')).toHaveAttribute('title', '1 session is running');
  await expect(workRow.locator('.disc .dot.attention')).toHaveCount(1, { timeout: 15_000 });
  await expect(workRow.locator('.disc .dot')).toHaveAttribute('title', '1 session waits for you');
  await expect(workRow).toHaveText('S');
  await expect(workRow).toHaveAttribute('aria-label', 'Space Space 2, 1 session waits for you');
  await expect(workRow).toHaveAttribute('title', 'Space 2 · 1 session waits for you · 1 tab');
  // The mark stands on the disc's shoulder…
  // Read in one go, from the page: the discs are drawn again whenever the state changes.
  const where = () =>
    chrome.evaluate((id) => {
      const space = document.querySelector(`.space[data-id="${id}"]`)!;
      const disc = space.querySelector('.space-glyph')!.getBoundingClientRect();
      const dot = space.querySelector('.disc .dot')!.getBoundingClientRect();
      return [dot.x + dot.width / 2 - (disc.x + disc.width), dot.y + dot.height / 2 - disc.y];
    }, work);
  const resting = await where();
  expect(Math.abs(resting[0]!)).toBeLessThanOrEqual(3);
  expect(Math.abs(resting[1]!)).toBeLessThanOrEqual(3);
  // …and stays there under the pointer.
  await workRow.hover();
  expect(await where()).toEqual(resting);
  await chrome.mouse.move(700, 400);
  // Nothing in the strip moved for it.
  expect(await strip()).toEqual([['Space Home', 'Home'], ['Space Space 2', null]]);
  // Looking at it is the answer: the mark goes.
  await workRow.click();
  await expect(workRow.locator('.dot')).toHaveCount(0);
  await homeRow.click();
  await expect(homeRow).toHaveAttribute('aria-current', 'true');
});

test('the sidebar folds away whole, and the page’s own bar carries the address', async () => {
  const { chrome } = mozel;
  await chrome.locator('.list .item', { hasText: 'Hello Mozel' }).click();
  const stageBox = async () => (await chrome.locator('.stage').boundingBox())!;
  const sidebarWidth = (await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!.width;
  const before = await stageBox();
  const snap = await state();
  const hello = snap.spaces[0]!.activeItemId!;
  const terminal = snap.spaces[0]!.itemIds.find((id) => snap.items[id]?.kind === 'terminal')!;

  // Folded: no rail, and no strip above the stage; the stage keeps its top.
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(app()).not.toHaveClass(/rail-on/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await expect(chrome.locator('.rail')).toBeHidden();
  await expect(chrome.locator('.island')).toHaveCount(0);
  // The page gets the sidebar's width, less the gap at the window's edge.
  await expect.poll(async () => Math.round((await stageBox()).width - before.width)).toBe(Math.round(sidebarWidth - 8));
  expect((await stageBox()).y).toBe(before.y);
  // The page's own bar says where it is, and has back, forward and reload, folded or not.
  await expect(chrome.locator('.stage-bar .pane-address .host')).toContainText('127.0.0.1');
  await expect(chrome.locator('.stage-bar .pane-address .pane-title')).toHaveText('Hello Mozel');
  await expect(chrome.locator('.stage-bar .pane-header .pane-nav button:visible')).toHaveCount(3);

  // A terminal in front: folding and unfolding makes the shell print its prompt again at the new width; that is not work.
  await bridge('item:activate', { itemId: terminal });
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect(chrome.locator('.stage-bar .pane-header .pane-nav')).toBeHidden();
  const shell = await activeSession(home);
  await expect.poll(async () => (await session(shell)).status, { timeout: 10_000 }).toBe('idle');
  const quietSince = (await session(shell)).lastOutputAt;
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await chrome.waitForTimeout(900);
  expect((await session(shell)).status).toBe('idle');
  expect((await session(shell)).lastOutputAt).toBe(quietSince);

  // The address in the page's bar opens the palette on the page's own.
  await bridge('item:activate', { itemId: hello });
  await expect(chrome.locator('.stage-bar .pane-address .pane-title')).toHaveText('Hello Mozel');
  await chrome.locator('.stage-bar .pane-address').click();
  await expect.poll(() => overlayPage().locator('.palette input').inputValue()).toContain('127.0.0.1');
  await overlayPage().keyboard.press('Escape');
});

test('the left edge brings the sidebar out until the pointer leaves it; a press on its button keeps it; a drag to the edge brings it out for the drop', async () => {
  const { chrome } = mozel;
  const away = () => chrome.mouse.move(700, 420);
  await away();
  await expect(app()).toHaveClass(/sidebar-hidden/);
  // The left edge: the whole sidebar, for as long as the pointer is on it.
  await chrome.mouse.move(2, 150);
  await expect(app()).toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await chrome.mouse.move(120, 300);
  await chrome.waitForTimeout(450);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await away();
  await expect(app()).not.toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  // Its button keeps it out: from then on it is pinned, and leaving it changes nothing.
  await chrome.mouse.move(2, 150);
  await expect(app()).toHaveClass(/peeking/);
  await chrome.mouse.move(120, 300);
  await chrome.waitForTimeout(450);
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar .iconbtn').click();
  await expect(app()).not.toHaveClass(/peeking/);
  await expect(app()).not.toHaveClass(/sidebar-hidden/);
  await away();
  await chrome.waitForTimeout(400);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  // Its button again folds it away.
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar .iconbtn').click();
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await away();
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  // Something dragged over the left edge is looking for the sidebar's targets: it comes out for the drop and goes after it.
  // (The left edge's zone: the right one, `.edge-zone.right`, brings out the projects' sidebar.)
  await chrome.locator('.edge-zone:not(.right)').dispatchEvent('dragenter');
  await expect(app()).toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await chrome.evaluate(() => document.dispatchEvent(new Event('dragend')));
  await expect(app()).not.toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
});

test('folded, a space’s colour palette brings the sidebar out, which stays while it is open and folds after', async () => {
  const { chrome } = mozel;
  await expect(app()).toHaveClass(/sidebar-hidden/);
  // A space's colour palette lives next to its row: asked for while folded (the command), the sidebar comes out for it,
  // stays while the palette is open, and folds after.
  await mozel.app.evaluate(({ BrowserWindow }, spaceId) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.webContents.send('ui:space-colour', { spaceId }), work);
  const pop = chrome.locator('.space-colour');
  await expect(pop).toBeVisible();
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await expect(app()).not.toHaveClass(/peeking/);
  await sidesStill();
  // Placed under its disc, inside the sidebar.
  const rowBox = await chrome.evaluate((id) => {
    const r = document.querySelector(`.space[data-id="${id}"]`)!.getBoundingClientRect();
    return { y: r.y, height: r.height };
  }, work);
  const popBox = (await pop.boundingBox())!;
  expect(popBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height);
  expect(popBox.x + popBox.width).toBeLessThanOrEqual((await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!.width);
  // The pointer may go anywhere meanwhile (the system's colour picker is a window of its own).
  await chrome.mouse.move(120, 300);
  await chrome.mouse.move(700, 300);
  await chrome.waitForTimeout(300);
  await expect(pop).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
});

test('how the sidebar was left is how it comes back: folded away, as wide, the bookmarks card as it was', async () => {
  const { chrome } = mozel;
  await expect(app()).toHaveClass(/sidebar-hidden/);
  // Unfolded for a moment: the sidebar is dragged 40 points wider and the bookmarks card is folded.
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await sidesStill();
  const box = (await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!;
  await chrome.mouse.move(box.x + box.width, 300);
  await chrome.mouse.down();
  await chrome.mouse.move(box.x + box.width + 40, 300, { steps: 4 });
  await chrome.mouse.up();
  await expect.poll(async () => (await chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!.width).toBe(box.width + 40);
  // (A bookmark, for there to be something to fold. A fold is the space's, kept with the state.)
  await bridge('bookmark:add', { url: 'https://kept.example/', title: 'Kept', folder: null });
  await expect(chrome.locator('.bookmarks-section')).toHaveClass(/open/);
  await chrome.locator('.bookmarks-head .chev').click();
  await expect(chrome.locator('.bookmarks-section')).not.toHaveClass(/open/);
  await menu('Fold or Unfold Sidebar');
  await expect(app()).toHaveClass(/sidebar-hidden/);
  // Main keeps all of it (the chrome page's own storage does not outlive the app); the favorites were left folded.
  // The shape of the window as it was left (the page panel's width at its default here).
  // The projects' sidebar at the right keeps its own shape beside it, untouched by the left's: open, at
  // its default width, nothing folded; the Git panel at the width the window gives it (never dragged).
  await expect.poll(async () => ((await bridge('settings:get')) as { shell: unknown }).shell).toEqual({ sidebar: 'hidden', sidebarWidth: box.width + 40, bookmarksOpen: true, favoritesOpen: false, pageChatWidth: 360, projects: 'full', projectsWidth: 280, projectFolds: [], reviewWidth: null });

  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  // Folded from the first frame on: the page was told with its first script.
  await expect(app()).toHaveClass(/sidebar-hidden/);
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await expect(mozel.chrome.locator('.rail')).toBeHidden();
  await menu('Fold or Unfold Sidebar');
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await sidesStill();
  expect((await mozel.chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!.width).toBe(box.width + 40);
  await expect(mozel.chrome.locator('.bookmarks-section')).not.toHaveClass(/open/);
  await expect(mozel.chrome.locator('.spaces .space')).toHaveCount(2);
});
