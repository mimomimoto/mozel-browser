// The menu bar's template (src/main/menu.ts): its menus in the order browsers share, every command of the
// table in it, New Window on ⌘N and New Private Window on ⇧⌘N, the Extensions menu, and lists that change, bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuItemConstructorOptions } from 'electron';
import { COMMANDS, resolveKeymap } from '../src/shared/commands.ts';
import { COMMAND_SYMBOLS, dockTemplate, EMPTY_LIVE, MENU_LIMITS, MENU_TITLES, menuLabel, menuTemplate, type MenuActions, type MenuInput, type MenuLive } from '../src/main/menu.ts';

/** Actions that only write down what was asked of them. */
function recorder(): { actions: MenuActions; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const actions = new Proxy({} as MenuActions, {
    get: (_target, name) => (...args: unknown[]) => {
      calls.push([name, ...args]);
    },
  });
  return { actions, calls };
}

const build = (live: Partial<MenuLive> = {}, input: Partial<MenuInput> = {}) => {
  const { actions, calls } = recorder();
  const template = menuTemplate(actions, { appName: 'Mozel', platform: 'darwin', dev: false, keymap: resolveKeymap({}, 'darwin'), live: { ...EMPTY_LIVE, ...live }, ...input });
  return { template, calls };
};

const submenu = (item: MenuItemConstructorOptions | undefined): MenuItemConstructorOptions[] => (Array.isArray(item?.submenu) ? item.submenu : []);
const top = (template: MenuItemConstructorOptions[], name: string): MenuItemConstructorOptions[] => submenu(template.find((item) => item.label === name || (name === 'Help' && item.role === 'help')));
const named = (items: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions | undefined => items.find((item) => item.label === label);
/** The words of a menu as it reads: separators as '—', a submenu as its name and '▸'. */
const words = (items: MenuItemConstructorOptions[]): string[] =>
  items.filter((item) => item.visible !== false).map((item) => (item.type === 'separator' ? '—' : item.role && !item.label ? `(${item.role})` : `${item.label ?? ''}${Array.isArray(item.submenu) ? ' ▸' : ''}`));
/** Every item, in every submenu. */
const everything = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => items.flatMap((item) => [item, ...everything(submenu(item))]);
const click = (item: MenuItemConstructorOptions | undefined): void => {
  assert.ok(item?.click, `${item?.label ?? 'the item'} can be pressed`);
  (item.click as () => void)();
};

test('the menus stand in the order browsers share on the Mac, with Spaces and Agents beside them', () => {
  const { template } = build();
  assert.deepEqual(
    template.map((item) => item.label ?? item.role),
    ['Mozel', ...MENU_TITLES.filter((title) => title !== 'Help'), 'help'],
  );
  // Extensions has a menu of its own, between Agents and Window, as Arc has it; so on Windows and Linux.
  assert.deepEqual(MENU_TITLES, ['File', 'Edit', 'View', 'History', 'Bookmarks', 'Spaces', 'Agents', 'Extensions', 'Window', 'Help']);
  for (const platform of ['win32', 'linux'] as const) {
    const elsewhere = build({}, { platform, keymap: resolveKeymap({}, platform) }).template;
    assert.deepEqual(elsewhere.map((item) => item.label ?? item.role), ['Mozel', ...MENU_TITLES.filter((title) => title !== 'Help'), 'help'], platform);
    assert.deepEqual(words(top(elsewhere, 'Extensions')), ['No Extensions Yet', '—', 'Manage Extensions…', 'Chrome Web Store'], platform);
    assert.equal(named(top(elsewhere, 'Window'), 'Extensions'), undefined, platform);
  }
  assert.equal(template.find((item) => item.label === 'Window')?.role, 'window', 'the system lists the windows in it');
  // Settings… where macOS has it, alone with the app's own (Import is in File, as Firefox has it).
  assert.deepEqual(words(top(template, 'Mozel')), ['(about)', 'Check for Updates…', '—', 'Settings…', '—', '(services)', '—', '(hide)', '(hideOthers)', '(unhide)', '—', '(quit)']);
  // Windows, then spaces, each a group of its own.
  assert.deepEqual(words(top(template, 'File')).slice(0, 8), ['New Tab', 'New Window', 'New Private Window', '—', 'New Space', 'New Private Space', 'New Space with a Tab', '—']);
  assert.deepEqual(words(top(template, 'File')).slice(-5), ['Close Tab', 'Close Window', '—', 'Import from Another Browser…', 'Print…']);
  // Clear Terminal in Edit, as Terminal's Clear Scrollback; Go to the Question with the page's other items in View.
  assert.deepEqual(words(top(template, 'Edit')).slice(-3), ['—', 'Find…', 'Clear Terminal']);
  const view = words(top(template, 'View'));
  assert.deepEqual(view.slice(view.indexOf('Reader View'), view.indexOf('Reader View') + 4), ['Reader View', 'Ask About This Page', 'Go to the Question', '—']);
  assert.deepEqual(words(top(template, 'File')).filter((word) => word.startsWith('Close')), ['Close Tab', 'Close Window']);
  assert.deepEqual(words(top(template, 'History')), ['Back', 'Forward', '—', 'Reopen Closed Tab', 'Recently Closed ▸', '—', 'Show All History', 'Clear Browsing Data…']);
  assert.deepEqual(words(top(template, 'Bookmarks')), ['Show All Bookmarks', '—', 'Bookmark This Page', 'Add / Remove Favorite']);
  assert.deepEqual(words(top(template, 'Window')), ['Minimize', '(zoom)', '—', 'Next Tab', 'Previous Tab', '—', 'Mute / Unmute Tab', 'Picture in Picture', '—', 'Downloads', '—', '(front)']);
  assert.deepEqual(words(top(template, 'Help')), ['Keyboard Shortcuts', 'Show Crash Log in Finder']);
  assert.deepEqual(words(top(template, 'Agents')), [
    'New Task',
    '—',
    'Sessions',
    'Wall of Live Sessions',
    'Open or Fold the Score',
    'Review the Task',
    '—',
    'Reply to Waiting AI',
    'Read the Whole Answer',
    'Dictate',
    '—',
    'Allow the Request',
    'Deny the Request',
    'Turn Before',
    'Turn After',
    'Choose the Model…',
    '—',
    'Ask for a Command…',
  ]);
  // Not a separator at the end of a menu, nor two in a row.
  for (const item of everything(template)) {
    const shown = submenu(item).filter((entry) => entry.visible !== false);
    if (shown.length === 0) continue;
    assert.notEqual(shown.at(-1)?.type, 'separator', `${item.label ?? item.role} ends with a separator`);
    assert.ok(!shown.some((entry, index) => entry.type === 'separator' && shown[index + 1]?.type === 'separator'), `${item.label ?? item.role} has two separators in a row`);
  }
});

test('every command of the table is in the bar once, seen, with the key it has; no key answers twice', () => {
  for (const dev of [false, true]) {
    const { template } = build({}, { dev });
    const items = everything(template);
    for (const command of COMMANDS) {
      if (command.dev && !dev) continue;
      const seen = items.filter((item) => item.label === command.label && item.visible !== false);
      assert.equal(seen.length, 1, `${command.label} is in the menu bar once`);
      assert.equal(seen[0]!.accelerator, resolveKeymap({}, 'darwin').get(command.id)?.[0], `${command.label} shows its first key`);
    }
    const keys = items.flatMap((item) => (typeof item.accelerator === 'string' ? [item.accelerator] : []));
    assert.equal(new Set(keys).size, keys.length, 'each key is on one item');
    assert.equal(items.some((item) => item.label === 'Toggle Chrome DevTools'), dev, 'the chrome’s DevTools only in a development build');
  }
});

test('windows are in File as browsers have them: ⌘N, ⇧⌘N, ⇧⌘W; the private space keeps a key of its own, New Note too', () => {
  const { template, calls } = build();
  const file = top(template, 'File');
  assert.equal(named(file, 'New Window')?.accelerator, 'CommandOrControl+N');
  const privateWindow = named(file, 'New Private Window');
  assert.equal(privateWindow?.accelerator, 'Shift+CommandOrControl+N');
  assert.equal(named(file, 'Close Window')?.accelerator, 'Shift+CommandOrControl+W');
  assert.equal(named(file, 'Close Tab')?.accelerator, 'CommandOrControl+W', '⌘W stays Close Tab');
  const privateSpace = named(file, 'New Private Space');
  assert.equal(privateSpace?.accelerator, 'Alt+Shift+CommandOrControl+N');
  assert.equal(named(file, 'New Board')?.accelerator, 'Control+Command+N');
  assert.equal(named(file, 'New Space')?.accelerator, 'Alt+CommandOrControl+N');
  // The editor and its notes are gone: nothing in the menu names them.
  for (const label of ['New Editor', 'New Note', 'New File', 'Open File…', 'Open Folder…', 'Save All']) assert.equal(named(file, label), undefined, label);
  click(privateWindow);
  click(privateSpace);
  click(named(file, 'New Window'));
  click(named(file, 'Close Window'));
  assert.deepEqual(calls, [['newPrivateWindow'], ['newPrivateSpace'], ['newWindow'], ['closeWindow']]);
  // The user's own choices still go first: a key given to New Board takes it from the private window.
  const chosen = build({}, { keymap: resolveKeymap({ 'new-board': ['Shift+Command+N'] }, 'darwin') }).template;
  assert.equal(named(top(chosen, 'File'), 'New Board')?.accelerator, 'Shift+Command+N');
  assert.equal(named(top(chosen, 'File'), 'New Private Window')?.accelerator, undefined);
  // Elsewhere the keys read as Ctrl+N and Ctrl+Shift+N; New Board keeps one that is free there, and the private space has none.
  const windows = build({}, { platform: 'win32', keymap: resolveKeymap({}, 'win32') }).template;
  assert.equal(named(top(windows, 'File'), 'New Board')?.accelerator, 'Control+Shift+Alt+N');
  assert.equal(named(top(windows, 'File'), 'New Private Window')?.accelerator, 'Shift+CommandOrControl+N');
  assert.equal(named(top(windows, 'File'), 'New Private Space')?.accelerator, undefined);
  assert.equal(named(top(windows, 'Help'), 'Show Crash Log in Folder')?.label, 'Show Crash Log in Folder');
});

test('the Extensions menu lists each extension with its button, options and switch, then the manager and the store', () => {
  const extensions: MenuLive['extensions'] = [
    { path: '/ext/hello', name: 'Mozel Hello', enabled: true, loaded: true, hasAction: true, hasPopup: true, hasOptions: true },
    { path: '/ext/clicker', name: 'Clicker', enabled: true, loaded: true, hasAction: true, hasPopup: false, hasOptions: false },
    { path: '/ext/quiet', name: 'Quiet', enabled: false, loaded: false, hasAction: false, hasPopup: false, hasOptions: true },
  ];
  const { template, calls } = build({ extensions });
  const menu = top(template, 'Extensions');
  assert.deepEqual(words(menu), ['Mozel Hello ▸', 'Clicker ▸', 'Quiet ▸', '—', 'Manage Extensions…', 'Chrome Web Store']);
  const hello = submenu(named(menu, 'Mozel Hello'));
  assert.deepEqual(words(hello), ['Open Popup', 'Options…', '—', 'Enabled']);
  assert.deepEqual(words(submenu(named(menu, 'Clicker'))), ['Run', '—', 'Enabled'], 'a button without a popup tells the extension; no options page, no item');
  const quiet = submenu(named(menu, 'Quiet'));
  assert.deepEqual(words(quiet), ['Options…', '—', 'Enabled']);
  assert.equal(named(quiet, 'Options…')?.enabled, false, 'a turned-off extension’s options wait until it is on');
  assert.equal(named(quiet, 'Enabled')?.checked, false);
  assert.equal(named(hello, 'Enabled')?.type, 'checkbox');
  assert.equal(named(hello, 'Enabled')?.checked, true);
  click(named(hello, 'Open Popup'));
  click(named(hello, 'Options…'));
  click(named(hello, 'Enabled'));
  click(named(quiet, 'Enabled'));
  click(named(menu, 'Manage Extensions…'));
  click(named(menu, 'Chrome Web Store'));
  assert.deepEqual(calls, [
    ['extensionAction', '/ext/hello'],
    ['extensionOptions', '/ext/hello'],
    ['setExtensionEnabled', '/ext/hello', false],
    ['setExtensionEnabled', '/ext/quiet', true],
    ['manageExtensions'],
    ['chromeWebStore'],
  ]);
  // None installed: said, and the way to get one stays.
  const none = top(build().template, 'Extensions');
  assert.deepEqual(words(none), ['No Extensions Yet', '—', 'Manage Extensions…', 'Chrome Web Store']);
  assert.equal(none[0]?.enabled, false);
});

test('what an extension wrote on its button stands after its name ("uBlock Origin — 12"), whole after a long name, an & kept on Windows', () => {
  const ext = (name: string, badge: string): MenuLive['extensions'][number] => ({ path: `/ext/${name.length}`, name, enabled: true, loaded: true, hasAction: true, hasPopup: true, hasOptions: false, badge });
  const shown = (extensions: MenuLive['extensions'], platform: 'darwin' | 'win32' = 'darwin'): string[] =>
    top(build({ extensions }, { platform, keymap: resolveKeymap({}, platform) }).template, 'Extensions')
      .filter((item) => Array.isArray(item.submenu))
      .map((item) => item.label ?? '');
  assert.deepEqual(shown([ext('uBlock Origin', '12'), ext('Quiet', ''), ext('Spaced', ' 3 \n')]), ['uBlock Origin — 12', 'Quiet', 'Spaced — 3']);
  const long = shown([ext('A'.repeat(120), '999')])[0]!;
  assert.ok(long.endsWith('… — 999'), long);
  assert.equal([...long].length, MENU_LIMITS.label + ' — 999'.length);
  assert.deepEqual(shown([ext('R&D', 'a&b')], 'win32'), ['R&&D — a&&b']);
  // What its button does stays in its submenu, under the name it has with the badge.
  assert.deepEqual(words(submenu(top(build({ extensions: [ext('uBlock Origin', '12')] }).template, 'Extensions')[0])), ['Open Popup', '—', 'Enabled']);
});

test('History lists what was closed and what was visited, each bounded, and opens the entry pressed', () => {
  const closed = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, title: i === 1 ? '' : `Closed ${i}`, url: `https://closed.example/${i}` }));
  const visited = Array.from({ length: 30 }, (_, i) => ({ url: `https://visited.example/${i}`, title: `Visited ${i}` }));
  const { template, calls } = build({ closed, visited });
  const history = top(template, 'History');
  const recent = submenu(named(history, 'Recently Closed'));
  assert.equal(recent.length, MENU_LIMITS.closed);
  assert.deepEqual(words(recent).slice(0, 3), ['Closed 0', 'closed.example/1', 'Closed 2'], 'newest first; a page without a title by its address');
  const header = history.findIndex((item) => item.label === 'Recently Visited');
  assert.equal(history[header]?.enabled, false, 'a heading, not a command');
  const pages = history.slice(header + 1).filter((item) => item.label?.startsWith('Visited'));
  assert.equal(pages.length, MENU_LIMITS.visited);
  assert.deepEqual(words(history).slice(-2), ['Show All History', 'Clear Browsing Data…'], 'Show All History stays last but one');
  click(recent[2]);
  click(pages[0]);
  assert.deepEqual(calls, [['reopenClosedEntry', 'c2'], ['openVisited', 'https://visited.example/0']]);
  // Nothing closed, nothing visited (or a private space in front): the submenu says so, and no heading stands alone.
  const empty = top(build().template, 'History');
  assert.deepEqual(words(submenu(named(empty, 'Recently Closed'))), ['Nothing Closed Yet']);
  assert.equal(named(empty, 'Recently Visited'), undefined);
});

test('Bookmarks: the favorites as a submenu, the bookmarks in their folders, at most forty, and the way to the rest', () => {
  const favorites = Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, title: `Favorite ${i}`, url: `https://fav.example/${i}` }));
  const bookmarks: MenuLive['bookmarks'] = [
    { id: 'b0', title: 'Top', url: 'https://top.example/', folder: null },
    { id: 'b1', title: 'Spec', url: 'https://spec.example/', folder: 'Work/Docs' },
    { id: 'b2', title: 'Board', url: 'https://board.example/', folder: 'Work' },
    { id: 'b3', title: 'Another spec', url: 'https://spec2.example/', folder: 'Work/Docs' },
    ...Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, title: `Bookmark ${i}`, url: `https://b.example/${i}`, folder: null })),
  ];
  const { template, calls } = build({ favorites, bookmarks, moreBookmarks: 7 });
  const menu = top(template, 'Bookmarks');
  const favoritesMenu = submenu(named(menu, 'Favorites'));
  assert.equal(favoritesMenu.length, MENU_LIMITS.favorites);
  const work = submenu(named(menu, 'Work'));
  assert.deepEqual(words(work), ['Docs ▸', 'Board'], 'a folder stands where its first bookmark does');
  assert.deepEqual(words(submenu(named(work, 'Docs'))), ['Spec', 'Another spec']);
  const leaves = everything(menu).filter((item) => /^Bookmark \d+$/.test(item.label ?? '') || ['Top', 'Spec', 'Board', 'Another spec'].includes(item.label ?? ''));
  assert.equal(leaves.length, MENU_LIMITS.bookmarks);
  const more = menu.at(-1);
  assert.equal(more?.label, `${bookmarks.length - MENU_LIMITS.bookmarks + 7} More in All Bookmarks…`);
  click(named(menu, 'Top'));
  click(favoritesMenu[3]);
  click(more);
  assert.deepEqual(calls, [['openBookmark', 'b0'], ['openFavorite', 'f3'], ['bookmarks']]);
});

test('Spaces lists the spaces with the one in front checked, a private one saying so', () => {
  const spaces = [
    { id: 's1', name: 'Home', private: false, active: false },
    { id: 's2', name: 'Private', private: true, active: true },
    { id: 's3', name: 'Errands', private: true, active: false },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, name: `Space ${i}`, private: false, active: false })),
  ];
  const { template, calls } = build({ spaces });
  const menu = top(template, 'Spaces');
  assert.deepEqual(words(menu).slice(0, 6), ['Next Space', 'Previous Space', '—', 'Home', 'Private', 'Errands (Private)']);
  const listed = menu.filter((item) => item.type === 'radio');
  assert.equal(listed.length, MENU_LIMITS.spaces);
  assert.deepEqual(listed.filter((item) => item.checked).map((item) => item.label), ['Private']);
  click(named(menu, 'Home'));
  assert.deepEqual(calls, [['activateSpace', 's1']]);
});

test('a title from a page is one line, cut at sixty characters, and an & stays an & on Windows and Linux', () => {
  assert.equal(menuLabel('A\n  title\twith   space', '', 'darwin'), 'A title with space');
  const long = menuLabel('x'.repeat(200), '', 'darwin');
  assert.equal([...long].length, MENU_LIMITS.label);
  assert.ok(long.endsWith('…'));
  assert.equal(menuLabel('  ', 'example.com/a', 'darwin'), 'example.com/a');
  assert.equal(menuLabel('', '', 'darwin'), 'Untitled');
  assert.equal(menuLabel('Tom & Jerry', '', 'darwin'), 'Tom & Jerry');
  assert.equal(menuLabel('Tom & Jerry', '', 'win32'), 'Tom && Jerry');
  assert.equal([...menuLabel('😀'.repeat(100), '', 'darwin')].length, MENU_LIMITS.label, 'cut between characters, not inside one');
});

test('scripts with a key of their own run from File › Run a Script', () => {
  const { template, calls } = build({}, { scriptKeys: [{ name: 'test', key: 'Control+Alt+T' }] });
  const run = submenu(named(top(template, 'File'), 'Run a Script'));
  assert.deepEqual(run.map((item) => [item.label, item.accelerator]), [['Run “test”', 'Control+Alt+T']]);
  click(run[0]);
  assert.deepEqual(calls, [['runScriptNamed', 'test']]);
  assert.equal(named(top(build().template, 'File'), 'Run a Script'), undefined);
});

test('the Dock icon offers New Window and New Private Window, then a new tab, a new space (also with a tab) and a new task, then the spaces; each brings a window forward first', () => {
  const { actions, calls } = recorder();
  const order: string[] = [];
  const front = () => order.push('front');
  const tracked = new Proxy(actions, {
    get: (target, name) => (...args: unknown[]) => {
      order.push(String(name));
      return (target[name as keyof MenuActions] as (...a: unknown[]) => void)(...args);
    },
  });
  const spaces = [
    { id: 'a', name: 'Home', private: false, active: true },
    { id: 'b', name: 'Secret', private: true, active: false },
  ];
  const dock = dockTemplate(tracked, { spaces }, 'darwin', front);
  assert.deepEqual(
    dock.map((item) => item.label ?? item.type),
    ['New Window', 'New Private Window', 'separator', 'New Tab', 'New Space', 'New Space with a Tab', 'New Task', 'separator', 'Home', 'Secret (Private)'],
  );
  // No keys in the Dock's menu.
  assert.equal(dock.some((item) => item.accelerator !== undefined), false);
  assert.deepEqual(dock.filter((item) => item.type === 'radio').map((item) => item.checked), [true, false]);
  const click = (label: string) => (dock.find((item) => item.label === label)!.click as () => void)();
  click('New Private Window');
  click('New Space');
  click('Secret (Private)');
  // A new window is its own front; the others bring a window forward first.
  assert.deepEqual(order, ['newPrivateWindow', 'front', 'newSpace', 'front', 'activateSpace']);
  assert.deepEqual(calls, [['newPrivateWindow'], ['newSpace'], ['activateSpace', 'b']]);
  // With no spaces listed, no separator is left at the end.
  assert.equal(dockTemplate(actions, { spaces: [] }, 'darwin', front).at(-1)?.label, 'New Task');
});

test('on macOS every item the user can choose carries an SF Symbol, as Apple’s apps have them; one sign per command; elsewhere none', () => {
  const live: Partial<MenuLive> = {
    closed: [{ id: 'c', title: 'Closed', url: 'https://a.example/' }],
    visited: [{ url: 'https://b.example/', title: 'Visited' }],
    favorites: [{ id: 'f', title: 'Fav', url: 'https://c.example/' }],
    bookmarks: [{ id: 'b', title: 'Kept', url: 'https://d.example/', folder: 'Work' }],
    moreBookmarks: 3,
    spaces: [{ id: 's', name: 'Home', private: false, active: true }],
    extensions: [{ path: '/e', name: 'Ext', enabled: true, loaded: true, hasAction: true, hasPopup: true, hasOptions: true }],
  };
  const scriptKeys = [{ name: 'dev', key: 'Control+Alt+D' }];
  const { template } = build(live, { symbol: (name) => `sf:${name}`, scriptKeys, keeper: true, dev: true });
  for (const menu of template) {
    for (const item of everything(submenu(menu))) {
      if (item.type === 'separator' || item.visible === false) continue;
      // A heading or a placeholder ("Recently Visited", "Nothing Closed Yet") is not chosen: it has no sign.
      if (item.enabled === false && !item.click) continue;
      assert.match(typeof item.icon === 'string' ? item.icon : '', /^sf:[a-z0-9.]+$/i, `${menu.label ?? menu.role} › ${item.label ?? item.role} has a sign`);
    }
  }
  for (const command of COMMANDS) assert.ok(COMMAND_SYMBOLS[command.id], `${command.id} has a sign`);
  const signs = Object.values(COMMAND_SYMBOLS);
  assert.equal(new Set(signs).size, signs.length, 'no two commands share a sign');
  // Without the symbol maker (Windows, Linux), and on those platforms even with it, no item carries one.
  for (const [platform, symbol] of [['darwin', undefined], ['win32', (name: string) => name], ['linux', (name: string) => name]] as const) {
    const plain = build(live, { platform, keymap: resolveKeymap({}, platform), ...(symbol ? { symbol } : {}) }).template;
    assert.equal(everything(plain).filter((item) => item.icon).length, 0, platform);
  }
});
