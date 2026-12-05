// Keys: nothing in the window names one, and the Shortcuts page of
// Settings is where they are read and changed. The menu bar is the proof of a change: its
// accelerators are what the system answers to. (Playwright's keys go to the page, not through
// the menu bar, so that a pressed key runs its command is not what is tested here.)
import http from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { keyLabel } from '../src/shared/commands.ts';
import type { Platform } from '../src/shared/keys.ts';
import { answer, launchMozel, menuCommand, namedKeys, question, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let site = '';

const platform = process.platform as Platform;
const mac = platform === 'darwin';
/** The accelerator a recorded chord is kept as: every modifier by its own name. */
const mod = mac ? 'Command' : 'Control';
const label = (accelerator: string): string => keyLabel(accelerator, platform);

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (name: string, background = true): Promise<string> => ((await bridge('item:open-url', { input: `${site}/${name}`, background })) as { itemId: string }).itemId;
/** A command of the application menu, as its accelerator would run it. */
const menu = (wanted: string) =>
  mozel.app.evaluate(({ Menu }, name) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === name) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${name}`);
    (item as unknown as { click: () => void }).click();
  }, wanted);
/** The accelerators of every menu item with this name (a command with two keys has two items, one hidden). */
const accelerators = (wanted: string): Promise<string[]> =>
  mozel.app.evaluate(({ Menu }, name) => {
    const found: string[] = [];
    const walk = (items: Electron.MenuItem[]): void => {
      for (const item of items) {
        if (item.submenu) walk(item.submenu.items);
        else if (item.label === name) found.push(`${item.accelerator ?? ''}${item.visible ? '' : ' (hidden)'}`);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return found;
  }, wanted);
const overrides = async (): Promise<Record<string, string[]>> => ((await bridge('settings:get')) as { shortcuts: Record<string, string[]> }).shortcuts;
const overlayPage = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
const row = (id: string) => mozel.chrome.locator(`.sc-row[data-command="${id}"]`);
/** The keys a row shows (not the empty place). */
const caps = (id: string) => row(id).locator('.sc-cap:not(.empty)');
const issue = () => mozel.chrome.locator('.sc-issue');

/** Records what the chrome page was told about menu shortcuts (true while a key is waited for). */
const watchMenuShortcuts = () =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const contents = win.webContents as Electron.WebContents & { __ignored?: boolean[] };
    if (contents.__ignored) return;
    const calls: boolean[] = [];
    contents.__ignored = calls;
    const original = contents.setIgnoreMenuShortcuts.bind(contents);
    contents.setIgnoreMenuShortcuts = (ignore: boolean) => {
      calls.push(ignore);
      original(ignore);
    };
  });
const menuShortcutCalls = (): Promise<boolean[]> =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    return [...((win.webContents as Electron.WebContents & { __ignored?: boolean[] }).__ignored ?? [])];
  });

const openShortcuts = async (): Promise<void> => {
  if (!(await mozel.chrome.locator('.panel.settings').isVisible())) await menu('Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Shortcuts$/ }).click();
  await expect(row('new-tab')).toBeVisible();
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://local').pathname.slice(1);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<title>${name}</title><body>${name} <input id="field"></body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('nothing in the window names a key: not a tooltip, not a hint, not the palette', async () => {
  const { chrome } = mozel;
  const overlay = overlayPage();
  // A first start opens the palette by itself.
  await overlay.keyboard.press('Escape');
  // A sidebar with every kind of row: tabs, a folder, a split, a favorite, bookmarks.
  const one = await open('one', false);
  const two = await open('two');
  await open('three');
  await bridge('favorite:add', { url: `${site}/one`, title: 'one' });
  await bridge('bookmark:add', { url: `${site}/two`, title: 'two', folder: 'Reading' });
  await bridge('group:create', { itemId: two, name: 'Later' });
  await expect(chrome.locator('.list:not(.pinned) .item')).toHaveCount(3);
  expect(await namedKeys(chrome), 'the sidebar and a page').toEqual([]);

  await menu('Find…');
  await expect(chrome.locator('.findbar')).toBeVisible();
  expect(await namedKeys(chrome), 'the find bar').toEqual([]);
  await chrome.keyboard.press('Escape');

  // Two panes with their tile bars.
  await bridge('item:activate', { itemId: one });
  await menu('Two Columns');
  await expect(chrome.locator('.pane.multi')).toHaveCount(2);
  expect(await namedKeys(chrome), 'a split').toEqual([]);
  await menu('Single');

  // A tab with nothing in it yet: the mark and three buttons (a page, a terminal, a board).
  await bridge('item:create', { kind: 'web' });
  await overlay.keyboard.press('Escape');
  await expect(chrome.locator('.state[data-key="empty"] .starts button')).toHaveCount(3);
  // No wordmark (it would flash up while panes change): the three buttons alone.
  await expect(chrome.locator('.state[data-key="empty"] .mark, .state[data-key="empty"] svg.wordmark')).toHaveCount(0);
  expect(await namedKeys(chrome), 'an empty tab').toEqual([]);

  // The palette: its commands, and no legend under the list.
  await menu('New Tab');
  await overlay.locator('input').fill('layout');
  await expect(overlay.locator('.result', { hasText: 'Layout: Two Columns' })).toBeVisible();
  expect(await namedKeys(overlay), 'the palette, commands of the layout').toEqual([]);
  await overlay.locator('input').fill('tab');
  await expect(overlay.locator('.result', { hasText: 'Close Tab' })).toBeVisible();
  expect(await namedKeys(overlay), 'the palette, commands of a tab').toEqual([]);
  await expect(overlay.locator('.footer')).toHaveCount(0);
  await overlay.keyboard.press('Escape');

  // A terminal, a board, the drawers, the Wall.
  await menuCommand(mozel, 'New Board');
  await expect(chrome.locator('.pane .board-pane .board')).toBeVisible();
  expect(await namedKeys(chrome), 'a board').toEqual([]);
  await menuCommand(mozel, 'New Terminal');
  await expect(chrome.locator('.pane .xterm')).toBeVisible();
  for (const [command, panel] of [
    ['Sessions', '.panel.agents'],
    ['Show All History', '.panel.history'],
    ['Show All Bookmarks', '.panel.bookmarks'],
    ['Wall of Live Sessions', '.wall'],
  ] as const) {
    await menu(command);
    await expect(chrome.locator(panel)).toBeVisible();
    expect(await namedKeys(chrome), command).toEqual([]);
    await menu(command);
    await expect(chrome.locator(panel)).toBeHidden();
  }

  // Folded away: the page's bar is all there is beside the page.
  await menu('Fold or Unfold Sidebar');
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toBeHidden();
  expect(await namedKeys(chrome), 'folded').toEqual([]);
  await menu('Fold or Unfold Sidebar');

  // Settings is where the keys are (and proof that the search above finds them).
  await openShortcuts();
  const inSettings = await namedKeys(chrome);
  expect(inSettings.length).toBeGreaterThan(40);
  expect(inSettings).toContain(`text: ${label('CommandOrControl+T')}`);
});

test('a click on a key waits for the new one, and the menu bar follows; Esc leaves it as it is', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  await watchMenuShortcuts();
  await expect(caps('history')).toHaveText([label('CommandOrControl+Y')]);
  expect(await accelerators('Show All History')).toEqual(['CommandOrControl+Y']);

  await caps('history').click();
  await expect(caps('history')).toHaveText(['Press a key…']);
  await expect(caps('history')).toBeFocused();
  // While it waits the menu bar does not answer to keys.
  expect(await menuShortcutCalls()).toEqual([true]);
  // Modifiers alone are not a key yet.
  await chrome.keyboard.down('Shift');
  await expect(caps('history')).toHaveText(['Press a key…']);
  await chrome.keyboard.up('Shift');
  await chrome.keyboard.press('ControlOrMeta+e');
  await expect(caps('history')).toHaveText([label(`${mod}+E`)]);
  await expect(caps('history')).toBeFocused();
  expect(await accelerators('Show All History')).toEqual([`${mod}+E`]);
  expect(await overrides()).toEqual({ history: [`${mod}+E`] });
  expect(await menuShortcutCalls()).toEqual([true, false]);
  // The row says that it was changed, and how to undo that.
  await expect(row('history')).toHaveClass(/changed/);

  // Esc while it waits: nothing changes, and Settings stays open.
  await caps('history').press('Enter');
  await expect(caps('history')).toHaveText(['Press a key…']);
  await chrome.keyboard.press('Escape');
  await expect(caps('history')).toHaveText([label(`${mod}+E`)]);
  await expect(caps('history')).toBeFocused();
  await expect(chrome.locator('.panel.settings')).toBeVisible();
  expect(await menuShortcutCalls()).toEqual([true, false, true, false]);

  // Leaving the chip with the pointer ends the wait too.
  await caps('history').click();
  await chrome.locator('.sc-filter').click();
  await expect(caps('history')).toHaveText([label(`${mod}+E`)]);
  expect((await menuShortcutCalls()).at(-1)).toBe(false);

  // Back to the key it came with.
  await row('history').locator('.sc-reset').click();
  await expect(caps('history')).toHaveText([label('CommandOrControl+Y')]);
  await expect(row('history')).not.toHaveClass(/changed/);
  expect(await accelerators('Show All History')).toEqual(['CommandOrControl+Y']);
  expect(await overrides()).toEqual({});
});

test('a key that cannot be one is refused with its reason; a key another command has is asked for, not taken', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  await caps('bookmarks').click();
  // The system's own.
  await chrome.keyboard.press('ControlOrMeta+q');
  await expect(issue()).toContainText('stays with Quit Mozel');
  await expect(caps('bookmarks')).toHaveText(['Press a key…']);
  // A letter alone.
  await chrome.keyboard.press('e');
  await expect(issue()).toContainText('would get in the way of typing');
  expect(await overrides()).toEqual({});

  // ⌘D is New Split's: the row asks before that command loses it.
  await chrome.keyboard.press('ControlOrMeta+d');
  await expect(issue()).toContainText(`${label(`${mod}+D`)} is the key of “New Split”`);
  await expect(issue().locator('.take')).toBeFocused();
  expect(await accelerators('New Split')).toEqual(['CommandOrControl+D']);
  expect(await overrides()).toEqual({});
  await issue().getByRole('button', { name: 'Cancel' }).click();
  await expect(issue()).toHaveCount(0);
  await expect(caps('bookmarks')).toHaveText([label('Shift+CommandOrControl+B')]);

  await caps('bookmarks').click();
  await chrome.keyboard.press('ControlOrMeta+d');
  await issue().getByRole('button', { name: 'Use It Here' }).click();
  await expect(caps('bookmarks')).toHaveText([label(`${mod}+D`)]);
  // The other command is left without a key: an empty place, and nothing in the menu bar.
  await expect(caps('split-right')).toHaveCount(0);
  await expect(row('split-right').locator('.sc-cap.empty')).toBeVisible();
  expect(await accelerators('Show All Bookmarks')).toEqual([`${mod}+D`]);
  expect(await accelerators('New Split')).toEqual(['']);
  expect(await overrides()).toEqual({ bookmarks: [`${mod}+D`] });
  // Undone, the key goes back to where it came from.
  await row('bookmarks').locator('.sc-reset').click();
  await expect(caps('split-right')).toHaveText([label('CommandOrControl+D')]);
  expect(await accelerators('New Split')).toEqual(['CommandOrControl+D']);
  // New Space with a Tab keeps no key; the favorite's key is ⌥⌘F.
  expect(await accelerators('New Space with a Tab')).toEqual(['']);
  expect(await accelerators('Add / Remove Favorite')).toEqual(['Alt+CommandOrControl+F']);
});

test('a command takes a second key, gives one up, and the choices are there again after a restart', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  // One more key for New Tab: the dashed place before its key.
  await row('new-tab').hover();
  await row('new-tab').locator('.sc-cap.empty').click();
  await chrome.keyboard.press('Control+Alt+t');
  await expect(caps('new-tab')).toHaveText([label('CommandOrControl+T'), label('Control+Alt+T')]);
  expect(await accelerators('New Tab')).toEqual(['CommandOrControl+T', 'Control+Alt+T (hidden)']);
  // Next Tab gives up its second key (the small cross), then its first (⌫ while it waits).
  await caps('next-tab').nth(1).hover();
  await row('next-tab').locator('.sc-key').nth(2).locator('.sc-drop').click();
  await expect(caps('next-tab')).toHaveText([label('Control+Tab')]);
  await caps('next-tab').click();
  await chrome.keyboard.press('Backspace');
  await expect(caps('next-tab')).toHaveCount(0);
  expect(await accelerators('Next Tab')).toEqual(['']);
  expect(await overrides()).toEqual({ 'new-tab': ['CommandOrControl+T', 'Control+Alt+T'], 'next-tab': [] });

  // The list narrows to what is typed: a command's name, or a key.
  await chrome.locator('.sc-filter').fill('question');
  await expect(chrome.locator('.sc-list .sc-row')).toHaveCount(1);
  await expect(row('go-to-question')).toBeVisible();
  await chrome.locator('.sc-filter').fill(label('Control+Alt+T'));
  await expect(chrome.locator('.sc-list .sc-row')).toHaveCount(1);
  await expect(row('new-tab')).toBeVisible();
  await chrome.locator('.sc-filter').fill('');

  // Quit and start again with the same profile.
  const userData = mozel.userData;
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
  mozel = await launchMozel(userData);
  expect(await accelerators('New Tab')).toEqual(['CommandOrControl+T', 'Control+Alt+T (hidden)']);
  expect(await accelerators('Next Tab')).toEqual(['']);
  await openShortcuts();
  await expect(caps('new-tab')).toHaveText([label('CommandOrControl+T'), label('Control+Alt+T')]);

  // Reset All asks first, then every command has the keys it came with.
  await mozel.chrome.locator('.sc-reset-all').click();
  await expect(question(mozel)).toContainText('Reset every shortcut?');
  await answer(mozel, 'Reset All');
  await expect(caps('next-tab')).toHaveText([label('Control+Tab'), label('Shift+CommandOrControl+]')]);
  expect(await overrides()).toEqual({});
  expect(await accelerators('New Tab')).toEqual(['CommandOrControl+T']);
  expect(await accelerators('Next Tab')).toEqual(['Control+Tab', 'Shift+CommandOrControl+] (hidden)']);
  await expect(mozel.chrome.locator('.sc-reset-all')).toBeHidden();
});

test('the key that summons Mozel from anywhere is recorded the same way', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  const summon = chrome.locator('.sc-summon');
  const registered = (accelerator: string): Promise<boolean> => mozel.app.evaluate(({ globalShortcut }, a) => globalShortcut.isRegistered(a), accelerator);
  await summon.locator('.sc-cap.empty').click();
  // A key that a command has is not taken for the whole system.
  await chrome.keyboard.press('ControlOrMeta+t');
  await expect(issue()).toContainText('is the key of “New Tab”');
  await chrome.keyboard.press('Control+Alt+Shift+F9');
  await expect(summon.locator('.sc-cap:not(.empty)')).toHaveText([label('Control+Alt+Shift+F9')]);
  expect(((await bridge('settings:get')) as { summonShortcut: string | null }).summonShortcut).toBe('Control+Alt+Shift+F9');
  expect(await registered('Control+Alt+Shift+F9')).toBe(true);
  // A command cannot take the key that summons.
  await caps('history').click();
  await chrome.keyboard.press('Control+Alt+Shift+F9');
  await expect(issue()).toContainText('summons Mozel from anywhere');
  await chrome.keyboard.press('Escape');
  // Given up again.
  await summon.locator('.sc-key').hover();
  await summon.locator('.sc-drop').click();
  await expect(summon.locator('.sc-cap:not(.empty)')).toHaveCount(0);
  expect(((await bridge('settings:get')) as { summonShortcut: string | null }).summonShortcut).toBeNull();
  expect(await registered('Control+Alt+Shift+F9')).toBe(false);
});

test('the key of a new task from anywhere is recorded the same way, and is never the summoning key', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  const row = chrome.locator('.sc-float');
  const summon = chrome.locator('.sc-summon');
  const registered = (accelerator: string): Promise<boolean> => mozel.app.evaluate(({ globalShortcut }, a) => globalShortcut.isRegistered(a), accelerator);
  await expect(row.locator('.sc-name')).toHaveText('New Task from Anywhere');
  await row.locator('.sc-cap.empty').click();
  await chrome.keyboard.press('Control+Alt+Shift+F8');
  await expect(row.locator('.sc-cap:not(.empty)')).toHaveText([label('Control+Alt+Shift+F8')]);
  expect(((await bridge('settings:get')) as { floatShortcut: string | null }).floatShortcut).toBe('Control+Alt+Shift+F8');
  expect(await registered('Control+Alt+Shift+F8')).toBe(true);
  // The summoning key cannot be the same one, and a command cannot take it either.
  await summon.locator('.sc-cap.empty').click();
  await chrome.keyboard.press('Control+Alt+Shift+F8');
  await expect(issue()).toContainText('starts a task from anywhere');
  await chrome.keyboard.press('Escape');
  await caps('history').click();
  await chrome.keyboard.press('Control+Alt+Shift+F8');
  await expect(issue()).toContainText('starts a task from anywhere');
  await chrome.keyboard.press('Escape');
  // Given up again.
  await row.locator('.sc-key').hover();
  await row.locator('.sc-drop').click();
  await expect(row.locator('.sc-cap:not(.empty)')).toHaveCount(0);
  expect(((await bridge('settings:get')) as { floatShortcut: string | null }).floatShortcut).toBeNull();
  expect(await registered('Control+Alt+Shift+F8')).toBe(false);
});

test('the key that takes the window in front is recorded the same way, and is never another system-wide key', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  const row = chrome.locator('.sc-shot');
  const float = chrome.locator('.sc-float');
  const registered = (accelerator: string): Promise<boolean> => mozel.app.evaluate(({ globalShortcut }, a) => globalShortcut.isRegistered(a), accelerator);
  await expect(row.locator('.sc-name')).toHaveText('Window in Front to a Task');
  await row.locator('.sc-cap.empty').click();
  await chrome.keyboard.press('Control+Alt+Shift+F9');
  await expect(row.locator('.sc-cap:not(.empty)')).toHaveText([label('Control+Alt+Shift+F9')]);
  expect(((await bridge('settings:get')) as { windowShotShortcut: string | null }).windowShotShortcut).toBe('Control+Alt+Shift+F9');
  expect(await registered('Control+Alt+Shift+F9')).toBe(true);
  // The field's own key cannot be the same one, and a command cannot take it either.
  await float.locator('.sc-cap.empty').click();
  await chrome.keyboard.press('Control+Alt+Shift+F9');
  await expect(issue()).toContainText('takes the window in front from anywhere');
  await chrome.keyboard.press('Escape');
  await caps('history').click();
  await chrome.keyboard.press('Control+Alt+Shift+F9');
  await expect(issue()).toContainText('takes the window in front from anywhere');
  await chrome.keyboard.press('Escape');
  // Given up again.
  await row.locator('.sc-key').hover();
  await row.locator('.sc-drop').click();
  await expect(row.locator('.sc-cap:not(.empty)')).toHaveCount(0);
  expect(((await bridge('settings:get')) as { windowShotShortcut: string | null }).windowShotShortcut).toBeNull();
  expect(await registered('Control+Alt+Shift+F9')).toBe(false);
});

test('a script gets a key of its own: named, recorded, in the menu bar, kept apart from the commands, given up again', async () => {
  const { chrome } = mozel;
  await openShortcuts();
  const name = chrome.locator('.sc-script-name');
  const scriptKeys = async () => ((await bridge('settings:get')) as { scriptKeys: Array<{ name: string; key: string }> }).scriptKeys;
  const menuItem = () =>
    mozel.app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu()?.items.find((item) => item.label === 'File');
      const run = file?.submenu?.items.find((item) => item.label === 'Run a Script');
      return run?.submenu?.items.map((item) => [item.label, item.accelerator ?? null]) ?? null;
    });
  expect(await menuItem()).toBeNull();
  // A name that is no plain script name cannot be added.
  await name.fill('rm -rf');
  await expect(chrome.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await name.fill('test');
  await name.press('Enter');
  const row = chrome.locator('.sc-script');
  await expect(row.locator('.sc-name')).toHaveText('Run “test”');
  await expect(row.locator('.sc-cap.waiting')).toBeFocused();
  // A command's key is not taken; another key is.
  await chrome.keyboard.press('ControlOrMeta+t');
  await expect(issue()).toContainText('is the key of “New Tab”');
  await chrome.keyboard.press('Control+Alt+Shift+F7');
  await expect(row.locator('.sc-cap:not(.empty)')).toHaveText([label('Control+Alt+Shift+F7')]);
  expect(await scriptKeys()).toEqual([{ name: 'test', key: 'Control+Alt+Shift+F7' }]);
  await expect.poll(menuItem).toEqual([['Run “test”', 'Control+Alt+Shift+F7']]);
  // A command cannot take it.
  await caps('history').click();
  await chrome.keyboard.press('Control+Alt+Shift+F7');
  await expect(issue()).toContainText('runs “test”');
  await chrome.keyboard.press('Escape');
  // A name added and left without a key goes again.
  await name.fill('lint');
  await name.press('Enter');
  await expect(row).toHaveCount(2);
  await chrome.keyboard.press('Escape');
  await expect(row).toHaveCount(1);
  // Given up again: out of the settings and the menu bar.
  await row.locator('.sc-key').hover();
  await row.locator('.sc-drop').click();
  await expect(row).toHaveCount(0);
  expect(await scriptKeys()).toEqual([]);
  await expect.poll(menuItem).toBeNull();
});
