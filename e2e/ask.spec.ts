// How Mozel asks a question: a card of its own, beside what it is about,
// drawn by a view above everything. Where it stands, who has the keyboard, what the keys answer,
// what stays in use around it. (What each question guards is tested where it belongs: guard,
// passwords, shell, rail.)
import { mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, menuCommand, paletteShown, question, type App } from './helpers.ts';

let mozel: App;
let site = '';
let server: http.Server;

const KEEP = `<title>Keep me</title><body><button id="b">touch</button><script>
  window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'stay'; });
</script></body>`;
const PAGE = `<title>Field notes</title><body style="margin:40px;font:16px system-ui">
  <input id="i" placeholder="type here">
  <button id="geo" onclick="navigator.geolocation.getCurrentPosition(() => (document.title = 'geo-granted'), () => (document.title = 'geo-denied'))">where</button>
  <button id="note" onclick="Notification.requestPermission().then((p) => (document.title = 'note-' + p))">notify</button>
</body>`;

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (pathname: string, background = false): Promise<string> => ((await bridge('item:open-url', { input: `${site}${pathname}`, background })) as { itemId: string }).itemId;
const tab = async (pathname: string): Promise<Page> => {
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === `${site}${pathname}`), { timeout: 15_000 }).toBe(true);
  return mozel.app.windows().find((p) => p.url() === `${site}${pathname}`)!;
};
/** Where the main window's ask view is (the window's own pixels), and whether it is on screen and has the keyboard. */
const view = () =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const ask = win.contentView.children.find((child) => (child as Electron.WebContentsView).webContents.getURL().endsWith('/ask.html')) as Electron.WebContentsView;
    const [width = 0, height = 0] = win.getContentSize();
    return { ...ask.getBounds(), visible: ask.getVisible(), focused: ask.webContents.isFocused(), window: { width, height }, top: win.contentView.children.at(-1) === ask };
  });
/**
 * Where the card stands in the window's pixels (the view may cover only the card), and where
 * its notch points. Read from the layout, not from what is painted: while it moves in, the
 * painted box is still growing.
 */
const cardBox = async () => {
  const [box, at] = await Promise.all([
    mozel.ask.evaluate(() => {
      const card = document.querySelector<HTMLElement>('.card')!;
      const notch = card.querySelector<HTMLElement>('.notch:not([hidden])');
      return { x: card.offsetLeft, y: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight, side: notch?.classList[1] ?? null, at: parseFloat(card.style.getPropertyValue('--notch')) || 0 };
    }),
    view(),
  ]);
  const x = at.x + box.x;
  const y = at.y + box.y;
  // The point the notch's tip is at: on the left edge, or on the top or bottom one.
  const points = box.side === 'left' ? { x, y: y + box.at } : { x: x + box.at, y: box.side === 'down' ? y + box.height : y };
  return { x, y, width: box.width, height: box.height, side: box.side, points };
};
const root = () => mozel.ask.locator('#ask');
/** A command of the application menu, as its accelerator would run it. */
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
/** The row of a folder (the first one made, unless another is named). */
const folderRow = (id = groupId) => mozel.chrome.locator(`.tab-group[data-group="${id}"] .tab-group-head`);
const closeFolder = async (id = groupId) => {
  await folderRow(id).hover();
  await folderRow(id).locator('.actions button[title="Close the folder and its tabs"]').click();
};
let groupId = '';
let pageItem = '';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(pathname === '/page' ? PAGE : pathname === '/keep' ? KEEP : `<title>${pathname.slice(1)}</title><body>${pathname}</body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
  pageItem = await open('/page');
  await tab('/page');
  const members: string[] = [];
  for (const name of ['one', 'two', 'three']) members.push(await open(`/${name}`, true));
  groupId = ((await bridge('group:create', { itemId: members[0], name: 'Research' })) as { groupId: string }).groupId;
  for (const itemId of members.slice(1)) await bridge('group:add', { itemId, groupId });
  await expect(mozel.chrome.locator('.tab-group .item')).toHaveCount(3);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('what would be lost: beside its cause, the window held, the keyboard on Cancel; Enter keeps everything', async () => {
  const { chrome } = mozel;
  // The keyboard in the chrome page, as a real click on the folder's button puts it (a click through Playwright moves no
  // native focus): read from what has it, not from the chrome page's own flag, which can answer "focused" while a tab has
  // the keyboard.
  const keyboardAt = () => mozel.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().split('/').pop() ?? null);
  await mozel.app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    win.focus();
    win.webContents.focus();
  });
  await expect.poll(keyboardAt).toBe('index.html');
  await closeFolder();
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText('Close 3 tabs in “Research”?');
  await expect(card).toHaveAttribute('role', 'alertdialog');
  await expect(card).toHaveAttribute('aria-modal', 'true');
  await expect(root()).toHaveAttribute('data-open', '');
  // The pointer asked: it moves in. The sign and the deed are warm, and nothing else is.
  await expect(root()).not.toHaveAttribute('data-still', '');
  await expect(card.locator('.ico')).toHaveClass(/warm/);
  await expect(card.getByRole('button', { name: 'Close 3 Tabs' })).toHaveClass(/destroy/);
  await expect(card.getByRole('button', { name: 'Cancel' })).not.toHaveClass(/destroy|primary/);
  // Beside the sidebar, its notch level with the folder's row, which is marked while the question is up.
  const [box, sidebar, row] = await Promise.all([cardBox(), chrome.locator('.sidebar:not(.sidebar-right)').boundingBox(), folderRow().boundingBox()]);
  expect(box.x).toBe(Math.round(sidebar!.x + sidebar!.width) + 8);
  expect(box.side).toBe('left');
  expect(Math.abs(box.points.y - (row!.y + row!.height / 2))).toBeLessThanOrEqual(1);
  await expect(folderRow()).toHaveClass(/asked/);
  // The whole window is held, lightly dimmed, and the view is the topmost.
  const at = await view();
  expect([at.x, at.y, at.width, at.height]).toEqual([0, 0, at.window.width, at.window.height]);
  expect(at.top && at.visible && at.focused).toBe(true);
  await expect(root()).toHaveAttribute('data-light', '');
  await expect(mozel.ask.locator('.scrim')).toHaveCount(1);
  // A stray Enter keeps everything; the keyboard is back in the chrome page.
  await expect(card.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await mozel.ask.keyboard.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(chrome.locator('.tab-group .item')).toHaveCount(3);
  await expect(folderRow()).not.toHaveClass(/asked/);
  await expect.poll(async () => (await view()).visible).toBe(false);
  await expect.poll(keyboardAt).toBe('index.html');
});

test('Tab and the arrows go round the answers, Escape and a press on the dimmed window take the way out, ⌘⏎ does the deed', async () => {
  const { chrome } = mozel;
  await closeFolder();
  const card = question(mozel);
  const cancel = card.getByRole('button', { name: 'Cancel' });
  const deed = card.getByRole('button', { name: 'Close 3 Tabs' });
  await expect(cancel).toBeFocused();
  await mozel.ask.keyboard.press('Tab');
  await expect(deed).toBeFocused();
  await mozel.ask.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await mozel.ask.keyboard.press('Shift+Tab');
  await expect(deed).toBeFocused();
  await mozel.ask.keyboard.press('ArrowLeft');
  await expect(cancel).toBeFocused();
  await mozel.ask.keyboard.press('ArrowLeft');
  await expect(cancel).toBeFocused();
  await mozel.ask.keyboard.press('ArrowRight');
  await expect(deed).toBeFocused();
  // Escape is the way out whichever answer has the keyboard, and a key never moves anything.
  await mozel.ask.keyboard.press('Escape');
  await expect(root()).toHaveAttribute('data-still', '');
  await expect(card).toHaveCount(0);
  await expect(chrome.locator('.tab-group .item')).toHaveCount(3);
  // A press beside the card, on the dimmed window.
  await closeFolder();
  await expect(card).toHaveCount(1);
  await expect(root()).toHaveAttribute('data-open', '');
  await mozel.ask.mouse.click(900, 600);
  await expect(card).toHaveCount(0);
  await expect(chrome.locator('.tab-group .item')).toHaveCount(3);
  // ⌘⏎ does the deed from wherever the keyboard is.
  await closeFolder();
  await expect(cancel).toBeFocused();
  await mozel.ask.keyboard.press('ControlOrMeta+Enter');
  await expect(chrome.locator('.tab-group .item')).toHaveCount(0);
  await expect(card).toHaveCount(0);
});

test('a site’s request stands under the address in the page’s bar and leaves the page in use; F6 takes the keyboard to it', async () => {
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: pageItem });
  const page = await tab('/page');
  await page.click('#i');
  await page.keyboard.type('abc');
  await page.click('#geo');
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText(`${site} wants to know your location`);
  await expect(card.locator('.title .site')).toHaveText(site);
  await expect(card).toHaveAttribute('role', 'dialog');
  await expect(card).not.toHaveAttribute('aria-modal', 'true');
  await expect(mozel.ask.locator('.scrim')).toHaveCount(0);
  // Under the page's address in its bar (the sidebar has no address field), which is marked.
  const [box, address] = await Promise.all([cardBox(), chrome.locator('.stage-bar .pane-address').boundingBox()]);
  expect(box.side).toBe('up');
  expect(Math.abs(box.points.x - (address!.x + address!.width / 2))).toBeLessThanOrEqual(1);
  expect(box.points.y).toBeGreaterThanOrEqual(Math.round(address!.y + address!.height));
  const at = await view();
  await expect(chrome.locator('.stage-bar .pane-address')).toHaveClass(/asked/);
  // The view covers the card and little more: the page around it has the pointer and the keyboard.
  expect(at.width).toBeLessThan(box.width + 70);
  expect(at.height).toBeLessThan(box.height + 80);
  expect(at.focused).toBe(false);
  expect(await page.evaluate(() => document.hasFocus())).toBe(true);
  // (The click on the button took the keyboard off the field: Shift+Tab goes back to it.)
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('End');
  await page.keyboard.type('def');
  expect(await page.inputValue('#i')).toBe('abcdef');
  // F6 (a command of the menu): the keyboard goes to the question, on Block. Escape blocks, and the keyboard is back in the page.
  await menu('Go to the Question');
  await expect(card.getByRole('button', { name: 'Block' })).toBeFocused();
  expect((await view()).focused).toBe(true);
  await mozel.ask.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.title()).toBe('geo-denied');
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  await expect(chrome.locator('.stage-bar .pane-address')).not.toHaveClass(/asked/);
});

test('one question at a time: what holds the window comes first, and a site’s request is back afterwards without moving', async () => {
  const page = await tab('/page');
  await page.click('#geo');
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText(`${site} wants to know your location`);
  await expect(root()).toHaveAttribute('data-open', '');
  // Something is asked for that would be lost while the request is up.
  const members: string[] = [];
  for (const name of ['four', 'five']) members.push(await open(`/${name}`, true));
  const made = ((await bridge('group:create', { itemId: members[0], name: 'Later' })) as { groupId: string }).groupId;
  await bridge('group:add', { itemId: members[1], groupId: made });
  await closeFolder(made);
  await expect(card.locator('.title')).toHaveText('Close 2 tabs in “Later”?');
  await expect(card).toHaveCount(1);
  await answer(mozel, 'Cancel');
  // The request is there again, as it was: it does not move in a second time.
  await expect(card.locator('.title')).toHaveText(`${site} wants to know your location`);
  await expect(root()).toHaveAttribute('data-still', '');
  await expect(root()).toHaveAttribute('data-open', '');
  // It belongs to its page: with another tab in front it is out of sight, and back with its page.
  await bridge('item:activate', { itemId: members[0] });
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await view()).visible).toBe(false);
  await bridge('item:activate', { itemId: pageItem });
  await expect(card.locator('.title')).toHaveText(`${site} wants to know your location`);
  await answer(mozel, 'Block');
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.title()).toBe('geo-denied');
  await bridge('group:close', { groupId: made });
});

test('a request from a page behind another waits there, and its tab says so until it has been seen', async () => {
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: pageItem });
  await tab('/page');
  // Another tab comes to the front, and the page behind asks.
  const other = await open('/elsewhere');
  await tab('/elsewhere');
  await mozel.app.evaluate(({ webContents }, url) => void webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript(`document.getElementById('geo').click()`, true), `${site}/page`);
  const row = chrome.locator(`.list .item[data-id="${pageItem}"]`);
  const dot = row.locator('.dot.attention');
  await expect(dot).toHaveCount(1);
  await expect(dot).toHaveAttribute('title', 'Asks you something: open the tab to answer');
  // Nothing is asked beside the address of the page in front.
  await expect(question(mozel)).toHaveCount(0);
  await expect(chrome.locator('.stage-bar .pane-address')).not.toHaveClass(/asked/);
  // The space says so on its disc.
  await expect(chrome.locator('.spaces .space.active .dot.attention')).toHaveAttribute('title', '1 tab asks you something');
  // Its tab comes to the front: the question is up, and the mark has done its work.
  await bridge('item:activate', { itemId: pageItem });
  await expect(question(mozel).locator('.title')).toHaveText(`${site} wants to know your location`);
  await expect(dot).toHaveCount(0);
  await expect(chrome.locator('.spaces .space.active .dot.attention')).toHaveCount(0);
  await answer(mozel, 'Block');
  await expect(question(mozel)).toHaveCount(0);
  await bridge('item:close', { itemId: other });
});

test('a key asks without motion: a session’s card and its Backspace', async () => {
  const { chrome } = mozel;
  const made = (await bridge('agent:create', { presetId: 'custom', command: 'cat', open: false })) as { sessionId: string };
  await menuCommand(mozel, 'Sessions');
  const session = chrome.locator(`.session[data-id="${made.sessionId}"]`);
  await session.focus();
  await chrome.waitForTimeout(1_100);
  await chrome.keyboard.press('Backspace');
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText('Kill “Custom”?');
  await expect(root()).toHaveAttribute('data-still', '');
  // Under the card of the session, pointing up at it.
  const [box, row] = await Promise.all([cardBox(), session.boundingBox()]);
  expect(['up', 'down']).toContain(box.side);
  expect(Math.abs(box.points.x - (row!.x + row!.width / 2))).toBeLessThanOrEqual(1);
  await expect(session).toHaveClass(/asked/);
  // Cancel: the session lives, and the keyboard is on its card again.
  await mozel.ask.keyboard.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(session).toBeFocused();
  const alive = async () => (((await bridge('term:list')) as Array<{ id: string; status: string }>).find((s) => s.id === made.sessionId)?.status ?? 'exited') !== 'exited';
  expect(await alive()).toBe(true);
  await chrome.keyboard.press('Backspace');
  await answer(mozel, 'Kill Session');
  await expect.poll(alive).toBe(false);
  await chrome.keyboard.press('Escape');
});

test('the palette gives way to a question that holds the window, and is back once it is answered', async () => {
  const members: string[] = [];
  for (const name of ['six', 'seven']) members.push(await open(`/${name}`, true));
  const made = ((await bridge('group:create', { itemId: members[0], name: 'Soon' })) as { groupId: string }).groupId;
  await bridge('group:add', { itemId: members[1], groupId: made });
  await bridge('palette:show', { mode: 'new' });
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  const paletteUp = () => paletteShown(mozel);
  await expect(overlay.locator('.palette input')).toBeFocused();
  expect(await paletteUp()).toBe(true);
  await closeFolder(made);
  await expect(question(mozel).locator('.title')).toHaveText('Close 2 tabs in “Soon”?');
  expect(await paletteUp()).toBe(false);
  // Asked for while the question is up (⌘T): it waits.
  await bridge('palette:show', { mode: 'new' });
  expect(await paletteUp()).toBe(false);
  await answer(mozel, 'Close 2 Tabs');
  await expect(question(mozel)).toHaveCount(0);
  await expect.poll(paletteUp).toBe(true);
  await expect(overlay.locator('.palette input')).toBeFocused();
  await overlay.keyboard.press('Escape');
  await expect.poll(paletteUp).toBe(false);
});

test('a question about a page stands beside that page: its row when it is behind, the address when it is in front', async () => {
  const { chrome } = mozel;
  const keep = await open('/keep');
  const page = await tab('/keep');
  await page.click('#b');
  // Closed from its row while another tab is in front: the address in the bar names that other page.
  await bridge('item:activate', { itemId: pageItem });
  const row = chrome.locator(`.list .item[data-id="${keep}"]`);
  const closing = bridge('item:close', { itemId: keep });
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText('Leave this page?');
  await expect(row).toHaveClass(/asked/);
  await expect(chrome.locator('.stage-bar .pane-address')).not.toHaveClass(/asked/);
  const [box, rowBox] = await Promise.all([cardBox(), row.boundingBox()]);
  expect(box.side).toBe('left');
  expect(Math.abs(box.points.y - (rowBox!.y + rowBox!.height / 2))).toBeLessThanOrEqual(1);
  await answer(mozel, 'Stay');
  await closing;
  await expect(row).toHaveCount(1);
  // In front: beside the address.
  await bridge('item:activate', { itemId: keep });
  const again = bridge('item:close', { itemId: keep });
  await expect(card.locator('.title')).toHaveText('Leave this page?');
  await expect(chrome.locator('.stage-bar .pane-address')).toHaveClass(/asked/);
  const [front, address] = await Promise.all([cardBox(), chrome.locator('.stage-bar .pane-address').boundingBox()]);
  expect(front.side).toBe('up');
  expect(Math.abs(front.points.x - (address!.x + address!.width / 2))).toBeLessThanOrEqual(1);
  await answer(mozel, 'Leave');
  await again;
  await expect(row).toHaveCount(0);
});

test('asked from a sidebar that is only out for a look: it stays out until the answer, then folds again', async () => {
  const { chrome } = mozel;
  const app = chrome.locator('.app');
  const members: string[] = [];
  for (const name of ['ten', 'eleven']) members.push(await open(`/${name}`, true));
  const made = ((await bridge('group:create', { itemId: members[0], name: 'Peek' })) as { groupId: string }).groupId;
  await bridge('group:add', { itemId: members[1], groupId: made });
  await menu('Fold or Unfold Sidebar');
  await expect(app).toHaveClass(/sidebar-hidden/);
  // The pointer reaches the left edge: the sidebar comes out for as long as the pointer is on it.
  await chrome.mouse.move(700, 420);
  await chrome.mouse.move(2, 150);
  await expect(app).toHaveClass(/peeking/, { timeout: 3000 });
  await chrome.mouse.move(120, 150);
  await closeFolder(made);
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText('Close 2 tabs in “Peek”?');
  // The pointer leaves the sidebar for the card: the row the question points at stays where it is.
  await chrome.mouse.move(700, 420);
  await chrome.waitForTimeout(500);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await expect(folderRow(made)).toHaveClass(/asked/);
  const [box, sidebar] = await Promise.all([cardBox(), chrome.locator('.sidebar:not(.sidebar-right)').boundingBox()]);
  expect(box.x).toBe(Math.round(sidebar!.x + sidebar!.width) + 8);
  await answer(mozel, 'Cancel');
  await expect(card).toHaveCount(0);
  await expect(app).toHaveClass(/sidebar-hidden/);
  await expect(app).not.toHaveClass(/peeking/);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
  await bridge('group:close', { groupId: made });
});

test('with the chrome scaled the card stands where the chrome says, and a tab in a window of its own is asked about there', async () => {
  const { chrome } = mozel;
  await bridge('settings:set', { uiScale: 125 });
  const members: string[] = [];
  for (const name of ['eight', 'nine']) members.push(await open(`/${name}`, true));
  const made = ((await bridge('group:create', { itemId: members[0], name: 'Scaled' })) as { groupId: string }).groupId;
  await bridge('group:add', { itemId: members[1], groupId: made });
  await closeFolder(made);
  const card = question(mozel);
  await expect(card.locator('.title')).toHaveText('Close 2 tabs in “Scaled”?');
  // Both pages are scaled alike: in their own pixels the card is 8 from the sidebar, and 340 wide.
  const [box, sidebar] = await Promise.all([mozel.ask.evaluate(() => ({ x: document.querySelector<HTMLElement>('.card')!.offsetLeft, width: document.querySelector<HTMLElement>('.card')!.offsetWidth })), chrome.locator('.sidebar:not(.sidebar-right)').boundingBox()]);
  expect(Math.abs(box.x - (sidebar!.x + sidebar!.width + 8))).toBeLessThanOrEqual(1);
  expect(box.width).toBe(340);
  expect(await mozel.ask.evaluate(() => Math.round(window.outerWidth / window.innerWidth * 100))).toBe(125);
  await answer(mozel, 'Cancel');
  await bridge('settings:set', { uiScale: 100 });
  await bridge('group:close', { groupId: made });

  // A tab in a window of its own: its page asks there, in the middle, and the main window shows nothing.
  await bridge('item:activate', { itemId: pageItem });
  const page = await tab('/page');
  await bridge('item:popout', { itemId: pageItem });
  await page.click('#note');
  await expect.poll(() => mozel.app.windows().filter((p) => p.url().endsWith('/ask.html')).length).toBe(2);
  const there = mozel.app.windows().filter((p) => p.url().endsWith('/ask.html'))[1]!;
  await expect(there.locator('.card .title')).toHaveText(`${site} wants to show notifications`);
  await expect(there.locator('.card')).toHaveClass(/mid/);
  await expect(there.locator('.scrim')).toHaveCount(1);
  await expect(question(mozel)).toHaveCount(0);
  await expect(there.locator('.card').getByRole('button', { name: 'Block' })).toBeFocused();
  await there.locator('.card').getByRole('button', { name: 'Block' }).click();
  await expect.poll(() => page.title()).toBe('note-denied');
  await bridge('item:popin', { itemId: pageItem });
});

test('a start after a crash says so in the middle of the window, once', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-crashed-'));
  // The marker of a run that never ended.
  await writeFile(path.join(userData, 'running.json'), JSON.stringify({ pid: 1, startedAt: new Date().toISOString() }));
  const other = await launchMozel(userData);
  try {
    const card = question(other);
    await expect(card.locator('.title')).toHaveText('Mozel did not quit cleanly last time', { timeout: 15_000 });
    await expect(card).toHaveClass(/mid/);
    await expect(card.locator('.ico')).not.toHaveClass(/warm/);
    await expect(other.ask.locator('.scrim')).toHaveCount(1);
    await expect(other.ask.locator('#ask')).not.toHaveAttribute('data-light', '');
    await expect(card.getByRole('button')).toHaveText(['Show Log', 'Continue']);
    await expect(card.getByRole('button', { name: 'Continue' })).toBeFocused();
    // Escape on a notice is its plain answer, never the thing beside the point.
    const shown = other.app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { __shown: string[] };
      g.__shown = [];
      (shell as unknown as { showItemInFolder: (file: string) => void }).showItemInFolder = (file) => void g.__shown.push(file);
    });
    await shown;
    await other.ask.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    expect(await other.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown)).toEqual([]);
    expect(other.errors()).toEqual([]);
  } finally {
    await other.close();
  }
});
