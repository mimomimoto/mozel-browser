// A space's icon: besides an emoji or characters of one's own, a space may wear one of the ready-made icons. They are
// offered next to the space's row, from its menu (Icon…) and from a press on the rename's icon field; the disc shows the
// choice at once, in the strip, the rail and the wall, and it is kept over a restart.
import { expect, test } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

interface SpaceView {
  id: string;
  name: string;
  icon: string | null;
  glyph: string | null;
  private: boolean;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const spaces = async () => ((await bridge('state:get')) as { spaces: SpaceView[] }).spaces;
const spaceOf = async (id: string) => (await spaces()).find((s) => s.id === id)!;
const mark = async (id: string) => {
  const s = await spaceOf(id);
  return { icon: s.icon, glyph: s.glyph };
};
/** What the space's disc in the strip shows: the ready-made icon drawn there, or its text. */
const disc = (id: string) =>
  mozel.chrome.evaluate((spaceId) => {
    const el = document.querySelector(`.spaces .space[data-id="${spaceId}"] .space-glyph`);
    return el ? { icon: el.querySelector('svg')?.getAttribute('data-space-icon') ?? null, text: el.textContent ?? '' } : null;
  }, id);
const picker = () => mozel.chrome.locator('.sip');
const tile = (id: string) => picker().locator(`.sip-tile[data-icon="${id}"]`);
/** A space with a name; it is the open one afterwards. */
const makeSpace = async (name: string, isPrivate = false): Promise<string> => {
  const { spaceId } = (await bridge('space:create', isPrivate ? { private: true } : {})) as { spaceId: string };
  await bridge('space:rename', { spaceId, name });
  // Drawn with its name: the pill comes first with the name it was made with.
  await expect(mozel.chrome.locator(`.spaces .space.active[data-id="${spaceId}"] .label .name`)).toHaveText(name);
  return spaceId;
};
/** What "Icon…" in the space's menu sends (the menu is native: its click is sent as main sends it). */
const askIcons = (spaceId: string) => mozel.app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.webContents.send('ui:space-icon', { spaceId: id }), spaceId);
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
/** Native menus cannot be pressed from here: main keeps the menu it built instead of showing it. */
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
const menuLabels = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((i) => (i.type === 'separator' ? '—' : i.label)));
const press = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((i) => i.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** Which icon the keyboard is on, and how many columns the grid has as it is laid out now. */
const grid = () =>
  mozel.chrome.evaluate(() => {
    const tiles = [...document.querySelectorAll<HTMLElement>('.sip-grid .sip-tile')];
    const top = tiles[0]!.offsetTop;
    return { ids: tiles.map((t) => t.dataset['icon']!), columns: tiles.filter((t) => t.offsetTop === top).length, focused: (document.activeElement as HTMLElement | null)?.dataset['icon'] ?? null };
  });

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Alpha page</title><h1>Alpha</h1>' });
  mozel = await launchMozel();
  await bridge('settings:set', { theme: 'light', notifications: { agentDone: false, replyBar: false } });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Alpha page' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Icon… in a space’s menu opens the icons under its row; a press on one is on the disc at once', async () => {
  const { chrome } = mozel;
  const work = await makeSpace('Work');
  expect(await disc(work)).toEqual({ icon: null, text: 'W' });
  // The menu: Rename…, then Icon… beside Colour….
  await keepMenus();
  await bridge('space:context-menu', { spaceId: work, x: 40, y: 60 });
  expect((await menuLabels()).slice(0, 3)).toEqual(['Rename…', 'Icon…', 'Colour…']);
  await press('Icon…');
  await showMenus();
  await expect(picker()).toBeVisible();
  await expect(picker()).toHaveAttribute('role', 'dialog');
  await expect(picker()).toHaveAttribute('aria-label', 'Icon of Work');
  // Placed under its row, inside the sidebar.
  const place = await chrome.evaluate((id) => {
    const row = document.querySelector(`.spaces .space[data-id="${id}"]`)!.getBoundingClientRect();
    const pop = document.querySelector('.sip')!.getBoundingClientRect();
    const side = document.querySelector('.sidebar')!.getBoundingClientRect();
    return { below: pop.top >= row.bottom, inside: pop.left >= side.left && pop.right <= side.right };
  }, work);
  expect(place).toEqual({ below: true, inside: true });
  // Thirty-two icons, each named for a screen reader; none is in use yet, so the letter is.
  const tiles = picker().locator('.sip-grid[role="radiogroup"] .sip-tile[role="radio"]');
  await expect(tiles).toHaveCount(32);
  await expect(tile('briefcase')).toHaveAttribute('aria-label', 'Briefcase');
  await expect(tile('briefcase')).toHaveAttribute('aria-checked', 'false');
  expect(await tiles.evaluateAll((els) => els.filter((el) => !el.getAttribute('aria-label')).length)).toBe(0);
  await expect(picker().locator('.sip-none')).toHaveAttribute('aria-pressed', 'true');
  await expect(picker().locator('.sip-none')).toHaveText('W');
  await expect(picker().locator('input.sip-own')).toHaveValue('');
  // A press puts it on the disc, and the icons go.
  await tile('briefcase').click();
  await expect(picker()).toHaveCount(0);
  await expect.poll(() => mark(work)).toEqual({ icon: 'briefcase', glyph: null });
  await expect.poll(() => disc(work)).toEqual({ icon: 'briefcase', text: '' });
  // Opened again, the one in use is marked.
  await askIcons(work);
  await expect(tile('briefcase')).toHaveAttribute('aria-checked', 'true');
  await expect(picker().locator('.sip-none')).toHaveAttribute('aria-pressed', 'false');
  // A press outside closes them and changes nothing.
  await chrome.mouse.click(600, 500);
  await expect(picker()).toHaveCount(0);
  expect(await mark(work)).toEqual({ icon: 'briefcase', glyph: null });
});

test('with the keyboard: the icon in use takes it, the arrows walk the grid as it is laid out, Return picks, Escape closes; the keyboard goes back', async () => {
  const { chrome } = mozel;
  const study = await makeSpace('Study');
  await bridge('space:icon', { spaceId: study, icon: 'book', glyph: null });
  await expect.poll(() => disc(study)).toEqual({ icon: 'book', text: '' });
  // The keyboard is on the space's disc when the icons are asked for.
  await chrome.locator(`.spaces .space[data-id="${study}"]`).focus();
  await askIcons(study);
  await expect(picker()).toBeVisible();
  await expect(tile('book')).toBeFocused();
  const { ids, columns } = await grid();
  expect(columns).toBeGreaterThan(1);
  // → the next, ↓ a row further, as the grid stands at this width; walking chooses nothing.
  const at = ids.indexOf('book');
  await chrome.keyboard.press('ArrowRight');
  expect((await grid()).focused).toBe(ids[at + 1]);
  await chrome.keyboard.press('ArrowDown');
  const target = ids[at + 1 + columns]!;
  expect((await grid()).focused).toBe(target);
  await chrome.keyboard.press('ArrowUp');
  expect((await grid()).focused).toBe(ids[at + 1]);
  await chrome.keyboard.press('ArrowDown');
  expect(await mark(study)).toEqual({ icon: 'book', glyph: null });
  // Return picks it; the icons close and the keyboard is back on the disc.
  await chrome.keyboard.press('Enter');
  await expect(picker()).toHaveCount(0);
  await expect.poll(() => mark(study)).toEqual({ icon: target, glyph: null });
  await expect.poll(() => disc(study)).toEqual({ icon: target, text: '' });
  await expect(chrome.locator(`.spaces .space[data-id="${study}"]`)).toBeFocused();
  // Escape closes them as they were; the keyboard is back on the disc.
  await askIcons(study);
  await expect(tile(target)).toBeFocused();
  await chrome.keyboard.press('End');
  expect((await grid()).focused).toBe(ids.at(-1));
  await chrome.keyboard.press('Escape');
  await expect(picker()).toHaveCount(0);
  expect(await mark(study)).toEqual({ icon: target, glyph: null });
  await expect(chrome.locator(`.spaces .space[data-id="${study}"]`)).toBeFocused();
  // Tab goes from the grid to the letter and to the field of one's own.
  await askIcons(study);
  await expect(tile(target)).toBeFocused();
  await chrome.keyboard.press('Tab');
  await expect(picker().locator('.sip-none')).toBeFocused();
  await chrome.keyboard.press('Tab');
  await expect(picker().locator('input.sip-own')).toBeFocused();
  await chrome.keyboard.press('Escape');
  await expect(picker()).toHaveCount(0);
});

test('one’s own emoji takes the icon’s place; None goes back to the letter', async () => {
  const { chrome } = mozel;
  const garden = await makeSpace('Garden');
  await bridge('space:icon', { spaceId: garden, icon: 'leaf', glyph: null });
  await askIcons(garden);
  const own = picker().locator('input.sip-own');
  // Typed (here as the emoji panel puts it in), it is on the disc as it is typed, in place of the icon.
  await own.focus();
  await chrome.keyboard.insertText('🌿');
  await expect.poll(() => mark(garden)).toEqual({ icon: null, glyph: '🌿' });
  await expect.poll(() => disc(garden)).toEqual({ icon: null, text: '🌿' });
  await expect(tile('leaf')).toHaveAttribute('aria-checked', 'false');
  await expect(own).toHaveClass(/in-use/);
  // Return ends it.
  await own.press('Enter');
  await expect(picker()).toHaveCount(0);
  // An emoji of several code points is one character, and more than two characters are cut to two.
  await askIcons(garden);
  await expect(own).toBeFocused();
  await expect(own).toHaveValue('🌿');
  await own.fill('🧑‍💻ok');
  await expect.poll(() => mark(garden)).toEqual({ icon: null, glyph: '🧑‍💻o' });
  // None: back to the letter, and the icons go.
  await picker().locator('.sip-none').click();
  await expect(picker()).toHaveCount(0);
  await expect.poll(() => mark(garden)).toEqual({ icon: null, glyph: null });
  await expect.poll(() => disc(garden)).toEqual({ icon: null, text: 'G' });
});

test('the rename’s icon field shows the icon; a press on it opens the icons, and typing into it is one’s own', async () => {
  const { chrome } = mozel;
  const lab = await makeSpace('Lab');
  await bridge('space:icon', { spaceId: lab, icon: 'flask', glyph: null });
  await expect.poll(() => disc(lab)).toEqual({ icon: 'flask', text: '' });
  await chrome.locator(`.spaces .space[data-id="${lab}"] .name`).dblclick();
  const editor = chrome.locator(`.spaces .space.editing[data-id="${lab}"]`);
  const field = editor.locator('input.glyph');
  await expect(editor.locator('.space-mark-worn svg[data-space-icon="flask"]')).toBeVisible();
  await expect(field).toHaveAttribute('aria-label', 'Icon: Flask');
  // A press on the field opens the icons; the field keeps the keyboard, and the icons have no field of their own.
  await field.click();
  await expect(picker()).toBeVisible();
  await expect(field).toBeFocused();
  await expect(picker().locator('input.sip-own')).toHaveCount(0);
  await expect(tile('flask')).toHaveAttribute('aria-checked', 'true');
  // A press on an icon: on the disc at once, the rename stays open with it in its field.
  await tile('chart').click();
  await expect(picker()).toHaveCount(0);
  await expect.poll(() => mark(lab)).toEqual({ icon: 'chart', glyph: null });
  await expect(editor.locator('.space-mark-worn svg[data-space-icon="chart"]')).toBeVisible();
  await expect(field).toBeFocused();
  // ↓ from the field goes into the icons, Escape comes back to the field, a second Escape ends the rename.
  await field.click();
  await expect(picker()).toBeVisible();
  await field.press('ArrowDown');
  await expect(tile('chart')).toBeFocused();
  await chrome.keyboard.press('Escape');
  await expect(picker()).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(editor).toBeVisible();
  // Typing is one's own: the icons step aside, and Return keeps the name and the characters.
  await field.click();
  await expect(picker()).toBeVisible();
  await chrome.keyboard.type('Lb');
  await expect(picker()).toHaveCount(0);
  await expect(editor.locator('.space-mark-worn svg')).toHaveCount(0);
  await editor.locator('input.name').fill('Bench');
  await editor.locator('input.name').press('Enter');
  await expect.poll(async () => [(await spaceOf(lab)).name, await mark(lab)]).toEqual(['Bench', { icon: null, glyph: 'Lb' }]);
  await expect.poll(() => disc(lab)).toEqual({ icon: null, text: 'Lb' });
  // Backspace in the empty field takes an icon off; Return leaves the letter.
  await bridge('space:icon', { spaceId: lab, icon: 'star', glyph: null });
  await expect.poll(() => disc(lab)).toEqual({ icon: 'star', text: '' });
  await chrome.locator(`.spaces .space[data-id="${lab}"] .name`).dblclick();
  await editor.locator('input.glyph').focus();
  await chrome.keyboard.press('Backspace');
  await expect(editor.locator('.space-mark-worn svg')).toHaveCount(0);
  await chrome.keyboard.press('Enter');
  await expect.poll(() => mark(lab)).toEqual({ icon: null, glyph: null });
  await expect.poll(() => disc(lab)).toEqual({ icon: null, text: 'B' });
});

test('a private space wears one too; the wall shows the icon where the disc stands', async () => {
  const { chrome } = mozel;
  const night = await makeSpace('Night', true);
  // Without one, a private space shows its mask.
  expect((await disc(night))?.text).toBe('');
  expect(await chrome.locator(`.spaces .space[data-id="${night}"] .space-glyph svg`).getAttribute('data-icon')).toBe('mask');
  await askIcons(night);
  await expect(picker().locator('.sip-none svg[data-icon="mask"]')).toBeVisible();
  await tile('moon').click();
  await expect.poll(() => mark(night)).toEqual({ icon: 'moon', glyph: null });
  await expect.poll(() => disc(night)).toEqual({ icon: 'moon', text: '' });
  // A terminal in it, for the wall.
  await bridge('item:create', { kind: 'terminal' });
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  // Folded away: asked for (the command), the icons come out with the sidebar, and it folds again after.
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  await askIcons(night);
  await expect(picker()).toBeVisible();
  // The terminal in front does not take the keyboard back as the sidebar comes out (a frame later, which would close the
  // icons).
  await expect(tile('moon')).toBeFocused();
  await chrome.waitForTimeout(500);
  await expect(tile('moon')).toBeFocused();
  await expect(picker()).toBeVisible();
  await tile('sun').click();
  await expect(picker()).toHaveCount(0);
  await expect.poll(() => mark(night)).toEqual({ icon: 'sun', glyph: null });
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  // The wall: the chip of each session's space wears its icon.
  await menu('Wall of Live Sessions');
  await expect(chrome.locator('.wall-bar .space-chip', { hasText: 'Night' }).locator('.disc svg[data-space-icon="sun"]')).toBeVisible();
  await menu('Wall of Live Sessions');
  await expect(chrome.locator('.wall-bar').first()).toBeHidden();
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeVisible();
});

test('what each space wears comes back after a restart', async () => {
  // Its own here too, so that it holds when it runs alone: an icon, a glyph of one's own, an icon on a private space, a letter.
  const kept = await makeSpace('Kept');
  await bridge('space:icon', { spaceId: kept, icon: 'flag', glyph: null });
  const own = await makeSpace('Own');
  await bridge('space:icon', { spaceId: own, icon: null, glyph: '🙈' });
  const hidden = await makeSpace('Hidden', true);
  await bridge('space:icon', { spaceId: hidden, icon: 'leaf', glyph: null });
  await makeSpace('Letter');
  await expect.poll(() => disc(hidden)).toEqual({ icon: 'leaf', text: '' });
  const before = (await spaces()).map((s) => [s.name, s.icon, s.glyph, s.private]);
  expect(before.slice(-4)).toEqual([['Kept', 'flag', null, false], ['Own', null, '🙈', false], ['Hidden', 'leaf', null, true], ['Letter', null, null, false]]);
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  mozel = await launchMozel(userData);
  expect((await spaces()).map((s) => [s.name, s.icon, s.glyph, s.private])).toEqual(before);
  // The open space (Letter) shows its letter; the others their icon or glyph, on the first drawing.
  await expect.poll(() => disc(kept)).toEqual({ icon: 'flag', text: '' });
  await expect.poll(() => disc(own)).toEqual({ icon: null, text: '🙈' });
  await expect.poll(() => disc(hidden)).toEqual({ icon: 'leaf', text: '' });
});
