// The menu bar: its order is the one browsers share on the Mac (Chrome, Safari, Firefox: app, File, Edit,
// View, History, Bookmarks, …, Window, Help), with Mozel's own Spaces and Agents beside them. Every global
// shortcut lives here (menu accelerators fire whichever webContents has focus). Which key a command has comes
// from the table in src/shared/commands.ts and from what the user chose in Settings (the keymap); a command
// with more than one key gets hidden items for the others.
//
// Some menus carry lists that change (Recently Closed, Recently Visited, Favorites, Bookmarks,
// Spaces, Extensions and what each extension wrote on its button): main hands them over as `live`,
// bounded here, and builds the bar again when they change (app.ts, `refreshMenu`).
//
// Pure: Electron is only named for its types, so the template can be tested without it.

import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import { commandById } from '../shared/commands.ts';
import type { ScriptKey } from '../shared/ipc.ts';

export interface MenuActions {
  /** A script with a key of its own: run beside the conversation in front, in its project. */
  runScriptNamed: (name: string) => void;
  newTab: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  askCommand: () => void;
  closeItem: () => void;
  reload: () => void;
  forceReload: () => void;
  back: () => void;
  forward: () => void;
  focusAddress: () => void;
  find: () => void;
  history: () => void;
  bookmarks: () => void;
  settings: () => void;
  toggleFavorite: () => void;
  bookmarkPage: () => void;
  reopenClosed: () => void;
  toggleMute: () => void;
  pictureInPicture: () => void;
  /** The page in front as an article, or back to the page. */
  toggleReader: () => void;
  /** A page's own conversation, in a panel beside it. */
  askAboutPage: () => void;
  print: () => void;
  clearTerminal: () => void;
  /** The terminal in front: its pane with the keyboard split, a new terminal on its right or below it. */
  splitTerminal: (side: 'right' | 'down') => void;
  /** One more shell in the terminal in front, shown. */
  newShell: () => void;
  /** The keyboard to the next or the previous pane of the terminal in front. */
  cycleTerminalPane: (step: 1 | -1) => void;
  /** The pane with the keyboard of the terminal in front closes (its program ends, asked first while one runs). */
  closeTerminalPane: () => void;
  layout: (kind: 'single' | 'columns' | 'rows' | 'triple' | 'grid') => void;
  tidyPanes: () => void;
  arrangeNext: () => void;
  focusPane: () => void;
  nextPane: () => void;
  previousPane: () => void;
  nextSplit: () => void;
  previousSplit: () => void;
  newTerminalBeside: () => void;
  toggleSidebar: () => void;
  /** The right sidebar, where the projects are. */
  toggleProjects: () => void;
  /** The list's view: Browsing, a project to focus on (a menu of them), or everything. */
  showLens: (lens: 'project' | 'all') => void;
  /** ⌘D: the pane in front split, an empty pane on its right and the palette for it. */
  splitRight: () => void;
  toggleAgents: () => void;
  toggleWall: () => void;
  toggleScore: () => void;
  toggleTasks: () => void;
  toggleReview: () => void;
  replyNext: () => void;
  replyRead: () => void;
  dictate: () => void;
  agentKey: (what: 'agent-allow' | 'agent-deny' | 'agent-turn-back' | 'agent-turn-on' | 'agent-model') => void;
  goToQuestion: () => void;
  nextItem: () => void;
  previousItem: () => void;
  itemAt: (index: number) => void;
  newSpace: () => void;
  /** A new space, and the palette open for its first tab (⌘D). */
  newSpaceWithTab: () => void;
  newPrivateSpace: () => void;
  /** A window of its own on a new space, with ⌘T's palette open. */
  newWindow: () => void;
  /** A window on a new private space: everything in it is erased when it closes. */
  newPrivateWindow: () => void;
  /** The window in front closes (what is lost with it is asked about first). */
  closeWindow: () => void;
  nextSpace: () => void;
  previousSpace: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  togglePageDevTools: () => void;
  toggleChromeDevTools: () => void;
  minimize: () => void;
  /** Settings › About, and the updater's Check now. */
  checkForUpdates: () => void;
  /** The list of downloads at the foot of the sidebar. */
  downloads: () => void;
  /** Settings › Extensions. */
  manageExtensions: () => void;
  /** Settings › Privacy, at "Clear browsing data". */
  clearBrowsingData: () => void;
  /** Settings › General, at "Import from another browser". */
  importBrowser: () => void;
  /** Settings › Shortcuts. */
  keyboardShortcuts: () => void;
  showCrashLog: () => void;
  /** The Chrome Web Store, as a tab. */
  chromeWebStore: () => void;
  /** Quits and ends every agent's program, those Mozel's keeper holds too. */
  quitAndStopAgents: () => void;
  // ----- the live lists -----
  /** One entry of Recently Closed (an id from `AppState.listClosed`). */
  reopenClosedEntry: (id: string) => void;
  openVisited: (url: string) => void;
  openFavorite: (id: string) => void;
  openBookmark: (id: string) => void;
  activateSpace: (id: string) => void;
  /** An extension's button: its popup (under the right end of the page's bar), or the click told to the extension when it has none. */
  extensionAction: (path: string) => void;
  extensionOptions: (path: string) => void;
  setExtensionEnabled: (path: string, enabled: boolean) => void;
}

/** What the menus list, as main last read it. Each list comes in the order it is shown, newest first where it has an age. */
export interface MenuLive {
  closed: ReadonlyArray<{ id: string; title: string; url: string }>;
  /** Pages visited lately (none while a private space is in front). */
  visited: ReadonlyArray<{ url: string; title: string }>;
  favorites: ReadonlyArray<{ id: string; title: string; url: string }>;
  bookmarks: ReadonlyArray<{ id: string; title: string; url: string; folder: string | null }>;
  /** Bookmarks of the space in front that are not in `bookmarks` (the list is cut there). */
  moreBookmarks?: number;
  spaces: ReadonlyArray<{ id: string; name: string; private: boolean; active: boolean }>;
  /** `badge`: what the extension wrote on its button for the tab in front (a count, a word of a few letters), shown after its name. */
  extensions: ReadonlyArray<{ path: string; name: string; enabled: boolean; loaded: boolean; hasAction: boolean; hasPopup: boolean; hasOptions: boolean; badge?: string }>;
}

export const EMPTY_LIVE: MenuLive = { closed: [], visited: [], favorites: [], bookmarks: [], spaces: [], extensions: [] };

export interface MenuInput {
  appName: string;
  platform: NodeJS.Platform;
  /** A development build has one command more (the chrome's own DevTools). */
  dev: boolean;
  keymap: ReadonlyMap<string, readonly string[]>;
  /** Scripts the user gave a key of their own (Settings › Shortcuts). */
  scriptKeys?: readonly ScriptKey[];
  live?: MenuLive;
  /** Agents run in Mozel's keeper (Settings › Agents › If Mozel closes): Quit leaves them running, and the app's menu has Quit and Stop Agents. */
  keeper?: boolean;
  /**
   * An SF Symbol by its name, for an item's sign (macOS: `nativeImage.createMenuSymbol`). Given only on macOS: items
   * elsewhere carry no sign, as Windows' and Linux's menus have none.
   */
  symbol?: (name: string) => NativeImage | string;
}

/**
 * The sign of each command in the menu bar: SF Symbols, as Safari, Finder and Notes carry them since macOS 26, so that
 * what an item does is seen before its words are read. One sign per command.
 */
export const COMMAND_SYMBOLS: Readonly<Record<string, string>> = {
  'new-tab': 'plus.square.on.square',
  'close-tab': 'xmark.square',
  'reopen-closed': 'arrow.uturn.backward.square',
  'next-tab': 'arrow.right.square',
  'previous-tab': 'arrow.left.square',
  favorite: 'star',
  'bookmark-page': 'bookmark',
  mute: 'speaker.slash',
  'picture-in-picture': 'pip',
  'open-location': 'link',
  back: 'chevron.backward',
  forward: 'chevron.forward',
  reload: 'arrow.clockwise',
  'force-reload': 'arrow.clockwise.circle',
  find: 'magnifyingglass',
  history: 'clock',
  bookmarks: 'book',
  'clear-browsing-data': 'trash',
  'toggle-sidebar': 'sidebar.left',
  'toggle-projects': 'sidebar.right',
  'lens-project': 'scope',
  'lens-all': 'square.grid.2x2',
  'reader-view': 'doc.plaintext',
  'page-chat': 'bubble.left.and.text.bubble.right',
  'zoom-in': 'plus.magnifyingglass',
  'zoom-out': 'minus.magnifyingglass',
  'zoom-reset': '1.magnifyingglass',
  'go-to-question': 'questionmark.bubble',
  'split-right': 'plus.rectangle.on.rectangle',
  'layout-single': 'rectangle',
  'layout-columns': 'rectangle.split.2x1',
  'layout-rows': 'rectangle.split.1x2',
  'layout-triple': 'rectangle.split.3x1',
  'layout-grid': 'rectangle.split.2x2',
  'tidy-panes': 'wand.and.stars',
  'arrange-next': 'arrow.triangle.2.circlepath',
  'focus-pane': 'arrow.up.left.and.arrow.down.right',
  'next-pane': 'chevron.right.2',
  'previous-pane': 'chevron.left.2',
  'next-split': 'arrow.down.square',
  'previous-split': 'arrow.up.square',
  'new-terminal': 'terminal',
  'new-terminal-beside': 'terminal.fill',
  'clear-terminal': 'eraser',
  'terminal-new-shell': 'plus.rectangle',
  'terminal-split-right': 'square.split.2x1',
  'terminal-split-down': 'square.split.1x2',
  'terminal-next-pane': 'chevron.right.square',
  'terminal-previous-pane': 'chevron.left.square',
  'terminal-close-pane': 'rectangle.badge.xmark',
  'new-board': 'square.on.circle',
  print: 'printer',
  'ask-command': 'command',
  agents: 'list.bullet.rectangle',
  wall: 'rectangle.grid.3x2',
  score: 'music.note.list',
  tasks: 'plus.bubble',
  'task-review': 'checklist',
  'reply-next': 'arrowshape.turn.up.left',
  'reply-read': 'text.alignleft',
  'agent-allow': 'checkmark.circle',
  'agent-deny': 'xmark.circle',
  'agent-turn-back': 'arrow.uturn.backward',
  'agent-turn-on': 'arrow.uturn.forward',
  'agent-model': 'cpu',
  dictate: 'mic',
  'new-space': 'square.stack',
  'new-space-tab': 'square.stack.3d.up',
  'new-private-space': 'hand.raised.square',
  'next-space': 'arrow.right.circle',
  'previous-space': 'arrow.left.circle',
  'new-window': 'macwindow.badge.plus',
  'new-private-window': 'hand.raised',
  'close-window': 'xmark.rectangle',
  settings: 'gearshape',
  minimize: 'minus.rectangle',
  'check-updates': 'arrow.down.app',
  downloads: 'tray.and.arrow.down',
  'manage-extensions': 'puzzlepiece.extension',
  'page-devtools': 'hammer',
  'chrome-devtools': 'wrench.and.screwdriver',
};

/** The signs of the system's own items (by role) and of the items that are no command of the table (by name). */
export const ITEM_SYMBOLS: Readonly<Record<string, string>> = {
  about: 'info.circle',
  services: 'gearshape.2',
  hide: 'eye.slash',
  hideOthers: 'eye.slash.circle',
  unhide: 'eye',
  quit: 'power',
  undo: 'arrow.uturn.backward',
  redo: 'arrow.uturn.forward',
  cut: 'scissors',
  copy: 'doc.on.doc',
  paste: 'doc.on.clipboard',
  pasteAndMatchStyle: 'doc.on.clipboard.fill',
  delete: 'delete.left',
  selectAll: 'checkmark.rectangle',
  togglefullscreen: 'arrow.up.backward.and.arrow.down.forward.rectangle',
  zoom: 'plus.rectangle',
  front: 'macwindow.on.rectangle',
  'Quit and Stop Agents': 'stop.circle',
  'Import from Another Browser…': 'square.and.arrow.down',
  'Run a Script': 'play.rectangle',
  script: 'play',
  'Recently Closed': 'clock.arrow.circlepath',
  page: 'globe',
  folder: 'folder',
  Favorites: 'star.square',
  favoriteEntry: 'star',
  more: 'ellipsis.circle',
  space: 'rectangle.on.rectangle',
  extension: 'puzzlepiece',
  'Open Popup': 'arrow.up.forward.square',
  Run: 'play',
  'Options…': 'slider.horizontal.3',
  Enabled: 'power',
  'Chrome Web Store': 'bag',
  Layout: 'rectangle.3.group',
  Shells: 'rectangle.split.3x1',
  Developer: 'chevron.left.forwardslash.chevron.right',
  'Keyboard Shortcuts': 'keyboard',
  'Show Crash Log': 'doc.text.magnifyingglass',
};

/** How long each list may get, and a title in it. Chrome's History menu shows 10 closed tabs and 15 pages; a menu taller than the screen scrolls. */
export const MENU_LIMITS = { closed: 10, visited: 10, favorites: 20, bookmarks: 40, spaces: 20, extensions: 30, label: 60 } as const;

/** How long after a change of a list the bar is built again: many changes in that time make one build. */
export const MENU_REFRESH_MS = 400;

/** The top-level menus, in order (the first is the app's own, named after it). */
export const MENU_TITLES = ['File', 'Edit', 'View', 'History', 'Bookmarks', 'Spaces', 'Agents', 'Extensions', 'Window', 'Help'] as const;

/**
 * A title as a menu item shows it: one line, at most `MENU_LIMITS.label` characters (cut with an
 * ellipsis), the fallback when it is empty, and on Windows and Linux an "&" that stays an "&"
 * (Electron reads one there as the mark of a mnemonic).
 */
export function menuLabel(text: string, fallback: string, platform: NodeJS.Platform): string {
  const line = text.replace(/\s+/g, ' ').trim() || fallback.replace(/\s+/g, ' ').trim() || 'Untitled';
  const chars = [...line];
  const cut = chars.length > MENU_LIMITS.label ? `${chars.slice(0, MENU_LIMITS.label - 1).join('').trimEnd()}…` : line;
  return platform === 'darwin' ? cut : cut.replaceAll('&', '&&');
}

/** An address as a title for a page that has none: without its scheme and a lone trailing slash. */
function bareUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

const separator: MenuItemConstructorOptions = { type: 'separator' };

/**
 * The menu of Mozel's icon in the Dock (macOS): New Window and New Private Window first, as Chrome has them, then a new
 * tab, a new space and a new task, then the spaces to go to (the macOS list of open windows stands above, by itself).
 * Every choice brings a window forward first (`front`, which opens one when none is open), since the Dock's menu is
 * used while another app is in front. No keys: the Dock shows none.
 */
export function dockTemplate(actions: MenuActions, live: Pick<MenuLive, 'spaces'>, platform: NodeJS.Platform, front: () => void): MenuItemConstructorOptions[] {
  const run = (id: string, act: () => void): MenuItemConstructorOptions => {
    const command = commandById(id);
    if (!command) throw new Error(`no command ${id}`);
    return {
      label: command.label,
      click: () => {
        front();
        act();
      },
    };
  };
  const spaces = live.spaces.slice(0, MENU_LIMITS.spaces).map(
    (space): MenuItemConstructorOptions => ({
      label: menuLabel(space.private && !/private/i.test(space.name) ? `${space.name} (Private)` : space.name, space.private ? 'Private' : 'Space', platform),
      type: 'radio',
      checked: space.active,
      click: () => {
        front();
        actions.activateSpace(space.id);
      },
    }),
  );
  // A new window is its own front: it is not preceded by bringing another one forward.
  const own = (id: string, act: () => void): MenuItemConstructorOptions => {
    const command = commandById(id);
    if (!command) throw new Error(`no command ${id}`);
    return { label: command.label, click: act };
  };
  return [
    own('new-window', actions.newWindow),
    own('new-private-window', actions.newPrivateWindow),
    { type: 'separator' },
    run('new-tab', actions.newTab),
    run('new-space', actions.newSpace),
    run('new-space-tab', actions.newSpaceWithTab),
    run('tasks', actions.toggleTasks),
    ...(spaces.length > 0 ? [{ type: 'separator' } as MenuItemConstructorOptions, ...spaces] : []),
  ];
}

export function menuTemplate(actions: MenuActions, input: MenuInput): MenuItemConstructorOptions[] {
  const { keymap, platform } = input;
  const isMac = platform === 'darwin';
  const live = input.live ?? EMPTY_LIVE;
  const scriptKeys = input.scriptKeys ?? [];
  const label = (text: string, fallback = ''): string => menuLabel(text, fallback, platform);
  /** An item's sign, on macOS only (`input.symbol` is given there). */
  const sign = (name: string | undefined): Pick<MenuItemConstructorOptions, 'icon'> => (isMac && input.symbol && name ? { icon: input.symbol(name) } : {});
  const signed = (key: string): Pick<MenuItemConstructorOptions, 'icon'> => sign(ITEM_SYMBOLS[key]);

  /** The menu items of a command: one that shows, with its first key, and a hidden one for each further key. */
  const item = (id: string, click: () => void): MenuItemConstructorOptions[] => {
    const command = commandById(id);
    if (!command) throw new Error(`no command ${id}`);
    const [first, ...rest] = keymap.get(id) ?? [];
    return [
      { label: command.label, ...(first ? { accelerator: first } : {}), ...sign(COMMAND_SYMBOLS[id]), click },
      ...rest.map((accelerator): MenuItemConstructorOptions => ({ label: command.label, accelerator, visible: false, click })),
    ];
  };

  // Tabs by position keep their keys (Settings lists them as fixed).
  const itemShortcuts: MenuItemConstructorOptions[] = [];
  for (let i = 1; i <= 8; i++) {
    itemShortcuts.push({ label: `Tab ${i}`, accelerator: `Command+${i}`, visible: false, click: () => actions.itemAt(i - 1) });
  }
  itemShortcuts.push({ label: 'Last Tab', accelerator: 'CommandOrControl+9', visible: false, click: () => actions.itemAt(-1) });

  // ----- History: what was closed (a submenu, as Safari has it) and what was visited (in place, as Chrome and Safari have it).
  const closed = live.closed.slice(0, MENU_LIMITS.closed);
  const recentlyClosed: MenuItemConstructorOptions = {
    label: 'Recently Closed',
    ...signed('Recently Closed'),
    submenu:
      closed.length > 0
        ? closed.map((entry): MenuItemConstructorOptions => ({ label: label(entry.title, bareUrl(entry.url)), ...signed('page'), click: () => actions.reopenClosedEntry(entry.id) }))
        : [{ label: 'Nothing Closed Yet', enabled: false }],
  };
  const visited = live.visited.slice(0, MENU_LIMITS.visited);
  const recentlyVisited: MenuItemConstructorOptions[] =
    visited.length > 0
      ? [
          separator,
          { label: 'Recently Visited', enabled: false },
          ...visited.map((entry): MenuItemConstructorOptions => ({ label: label(entry.title, bareUrl(entry.url)), toolTip: entry.url, ...signed('page'), click: () => actions.openVisited(entry.url) })),
        ]
      : [];

  // ----- Bookmarks: the favorites as a submenu (Safari's Favorites), then the bookmarks, folders as submenus.
  const favorites = live.favorites.slice(0, MENU_LIMITS.favorites);
  const favoritesMenu: MenuItemConstructorOptions[] =
    favorites.length > 0
      ? [
          separator,
          {
            label: 'Favorites',
            ...signed('Favorites'),
            submenu: favorites.map((favorite): MenuItemConstructorOptions => ({ label: label(favorite.title, bareUrl(favorite.url)), ...signed('favoriteEntry'), click: () => actions.openFavorite(favorite.id) })),
          },
        ]
      : [];
  const { items: bookmarkItems, left: cut } = bookmarkTree(live.bookmarks, MENU_LIMITS.bookmarks, (bookmark) => ({ label: label(bookmark.title, bareUrl(bookmark.url)), ...signed('page'), click: () => actions.openBookmark(bookmark.id) }), (name) => label(name), signed('folder'));
  const bookmarksLeft = cut + (live.moreBookmarks ?? 0);
  const bookmarksList: MenuItemConstructorOptions[] = [
    ...(bookmarkItems.length > 0 ? [separator, ...bookmarkItems] : []),
    ...(bookmarksLeft > 0 ? [{ label: `${bookmarksLeft} More in All Bookmarks…`, ...signed('more'), click: actions.bookmarks }] : []),
  ];

  // ----- Spaces: the spaces themselves, the one in front checked; a private one says so.
  const spaces = live.spaces.slice(0, MENU_LIMITS.spaces);
  const spaceItems: MenuItemConstructorOptions[] = spaces.map((space) => ({
    label: label(space.private && !/private/i.test(space.name) ? `${space.name} (Private)` : space.name, space.private ? 'Private' : 'Space'),
    type: 'radio',
    checked: space.active,
    ...signed('space'),
    click: () => actions.activateSpace(space.id),
  }));

  // ----- Extensions, a menu of its own: each installed extension with its button, its options and its switch, what it
  // wrote on its button after its name ("uBlock Origin — 12"); then the manager and the store.
  const extensions = live.extensions.slice(0, MENU_LIMITS.extensions);
  const badged = (name: string, badge: string | undefined): string => {
    const shown = label(name, 'Extension');
    const words = (badge ?? '').replace(/\s+/g, ' ').trim();
    return words === '' ? shown : `${shown} — ${label(words, words)}`;
  };
  const extensionsMenu: MenuItemConstructorOptions = {
    label: 'Extensions',
    submenu: [
      ...(extensions.length > 0
        ? extensions.map(
            (ext): MenuItemConstructorOptions => ({
              label: badged(ext.name, ext.badge),
              ...signed('extension'),
              submenu: [
                // What an extension never has is left out; what it cannot do now (turned off) is greyed.
                ...(ext.hasAction ? [{ label: ext.hasPopup ? 'Open Popup' : 'Run', ...signed(ext.hasPopup ? 'Open Popup' : 'Run'), enabled: ext.enabled && ext.loaded, click: () => actions.extensionAction(ext.path) }] : []),
                ...(ext.hasOptions ? [{ label: 'Options…', ...signed('Options…'), enabled: ext.enabled && ext.loaded, click: () => actions.extensionOptions(ext.path) }] : []),
                ...(ext.hasAction || ext.hasOptions ? [separator] : []),
                { label: 'Enabled', type: 'checkbox', checked: ext.enabled, ...signed('Enabled'), click: () => actions.setExtensionEnabled(ext.path, !ext.enabled) },
              ],
            }),
          )
        : [{ label: 'No Extensions Yet', enabled: false }]),
      separator,
      ...item('manage-extensions', actions.manageExtensions),
      { label: 'Chrome Web Store', ...signed('Chrome Web Store'), click: actions.chromeWebStore },
    ],
  };

  const template: MenuItemConstructorOptions[] = [
    {
      label: input.appName,
      submenu: [
        { role: 'about' },
        ...item('check-updates', actions.checkForUpdates),
        separator,
        ...item('settings', actions.settings),
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
        ...(input.keeper ? [{ label: 'Quit and Stop Agents', ...signed('Quit and Stop Agents'), click: actions.quitAndStopAgents }] : []),
      ],
    },
    {
      label: 'File',
      submenu: [
        // As browsers have them: New Tab, New Window, New Private Window; then Mozel's spaces.
        ...item('new-tab', actions.newTab),
        ...item('new-window', actions.newWindow),
        ...item('new-private-window', actions.newPrivateWindow),
        separator,
        ...item('new-space', actions.newSpace),
        ...item('new-private-space', actions.newPrivateSpace),
        ...item('new-space-tab', actions.newSpaceWithTab),
        separator,
        ...item('new-terminal', actions.newTerminal),
        ...item('new-terminal-beside', actions.newTerminalBeside),
        ...item('new-board', actions.newBoard),
        // Scripts the user gave a key of their own (Settings › Shortcuts): each runs beside the conversation in front.
        ...(scriptKeys.length > 0
          ? [{ label: 'Run a Script', ...signed('Run a Script'), submenu: scriptKeys.map((script): MenuItemConstructorOptions => ({ label: `Run “${script.name}”`, accelerator: script.key, ...signed('script'), click: () => actions.runScriptNamed(script.name) })) }]
          : []),
        separator,
        ...item('open-location', actions.focusAddress),
        separator,
        ...item('close-tab', actions.closeItem),
        ...item('close-window', actions.closeWindow),
        separator,
        // Where Firefox has it (and Safari its Import From): with the file's ways in and out, not in the app's menu.
        { label: 'Import from Another Browser…', ...signed('Import from Another Browser…'), click: actions.importBrowser },
        ...item('print', actions.print),
      ],
    },
    // The system's own Edit menu, then finding: in a page, in files, a line, a name.
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        separator,
        ...item('find', actions.find),
        // As Terminal's Edit menu has its Clear Scrollback: what is written in the terminal in front goes.
        ...item('clear-terminal', actions.clearTerminal),
      ],
    },
    {
      label: 'View',
      submenu: [
        ...item('reload', actions.reload),
        ...item('force-reload', actions.forceReload),
        separator,
        ...item('toggle-sidebar', actions.toggleSidebar),
        ...item('toggle-projects', actions.toggleProjects),
        separator,
        ...item('lens-project', () => actions.showLens('project')),
        ...item('lens-all', () => actions.showLens('all')),
        separator,
        {
          label: 'Layout',
          ...signed('Layout'),
          submenu: [
            ...item('split-right', actions.splitRight),
            separator,
            ...item('layout-single', () => actions.layout('single')),
            ...item('layout-columns', () => actions.layout('columns')),
            ...item('layout-rows', () => actions.layout('rows')),
            ...item('layout-triple', () => actions.layout('triple')),
            ...item('layout-grid', () => actions.layout('grid')),
            ...item('tidy-panes', actions.tidyPanes),
            ...item('arrange-next', actions.arrangeNext),
            separator,
            ...item('focus-pane', actions.focusPane),
            ...item('next-pane', actions.nextPane),
            ...item('previous-pane', actions.previousPane),
            ...item('next-split', actions.nextSplit),
            ...item('previous-split', actions.previousSplit),
          ],
        },
        // A terminal tab's own shells: beside the stage's Layout, never mixed with it.
        {
          label: 'Shells',
          ...signed('Shells'),
          submenu: [
            ...item('terminal-new-shell', actions.newShell),
            ...item('terminal-next-pane', () => actions.cycleTerminalPane(1)),
            ...item('terminal-previous-pane', () => actions.cycleTerminalPane(-1)),
            separator,
            ...item('terminal-split-right', () => actions.splitTerminal('right')),
            ...item('terminal-split-down', () => actions.splitTerminal('down')),
            separator,
            ...item('terminal-close-pane', actions.closeTerminalPane),
          ],
        },
        separator,
        // The page in front: as an article, its conversation, and its site's question (F6, as browsers have it: a site's
        // request does not take the keyboard from the page by itself).
        ...item('reader-view', actions.toggleReader),
        ...item('page-chat', actions.askAboutPage),
        ...item('go-to-question', actions.goToQuestion),
        separator,
        ...item('zoom-reset', actions.zoomReset),
        ...item('zoom-in', actions.zoomIn),
        ...item('zoom-out', actions.zoomOut),
        separator,
        { role: 'togglefullscreen' },
        separator,
        {
          label: 'Developer',
          ...signed('Developer'),
          submenu: [...item('page-devtools', actions.togglePageDevTools), ...(input.dev ? item('chrome-devtools', actions.toggleChromeDevTools) : [])],
        },
      ],
    },
    {
      label: 'History',
      submenu: [
        ...item('back', actions.back),
        ...item('forward', actions.forward),
        separator,
        ...item('reopen-closed', actions.reopenClosed),
        recentlyClosed,
        ...recentlyVisited,
        separator,
        ...item('history', actions.history),
        ...item('clear-browsing-data', actions.clearBrowsingData),
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [...item('bookmarks', actions.bookmarks), separator, ...item('bookmark-page', actions.bookmarkPage), ...item('favorite', actions.toggleFavorite), ...favoritesMenu, ...bookmarksList],
    },
    {
      label: 'Spaces',
      submenu: [...item('next-space', actions.nextSpace), ...item('previous-space', actions.previousSpace), ...(spaceItems.length > 0 ? [separator, ...spaceItems] : [])],
    },
    // Mozel's own agents, in one place: a task, the views of what they do, the conversation in front, and the selection asked about.
    {
      label: 'Agents',
      submenu: [
        ...item('tasks', actions.toggleTasks),
        separator,
        ...item('agents', actions.toggleAgents),
        ...item('wall', actions.toggleWall),
        ...item('score', actions.toggleScore),
        ...item('task-review', actions.toggleReview),
        separator,
        ...item('reply-next', actions.replyNext),
        ...item('reply-read', actions.replyRead),
        ...item('dictate', actions.dictate),
        separator,
        ...item('agent-allow', () => actions.agentKey('agent-allow')),
        ...item('agent-deny', () => actions.agentKey('agent-deny')),
        ...item('agent-turn-back', () => actions.agentKey('agent-turn-back')),
        ...item('agent-turn-on', () => actions.agentKey('agent-turn-on')),
        ...item('agent-model', () => actions.agentKey('agent-model')),
        separator,
        ...item('ask-command', actions.askCommand),
      ],
    },
    // Beside Window, as Arc has it: the extensions live in the menu bar, not at the foot of the sidebar.
    extensionsMenu,
    {
      // Written out, not `windowMenu`: that role's Minimize keeps ⌘M whatever the keymap says,
      // and would answer to it as soon as Mute / Unmute Tab is given another key.
      label: 'Window',
      role: 'window',
      submenu: [
        ...item('minimize', actions.minimize),
        { role: 'zoom' },
        separator,
        // The tabs, as Safari's Window menu has them.
        ...item('next-tab', actions.nextItem),
        ...item('previous-tab', actions.previousItem),
        ...itemShortcuts,
        separator,
        // What the tab in front plays.
        ...item('mute', actions.toggleMute),
        ...item('picture-in-picture', actions.pictureInPicture),
        separator,
        // Chrome's Window menu: Downloads (no Task Manager; the extensions have a menu of their own).
        ...item('downloads', actions.downloads),
        ...(isMac ? [separator, { role: 'front' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      // The role gives the system's search field on macOS: it finds any item of any menu by its words.
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', ...signed('Keyboard Shortcuts'), click: actions.keyboardShortcuts },
        { label: isMac ? 'Show Crash Log in Finder' : 'Show Crash Log in Folder', ...signed('Show Crash Log'), click: actions.showCrashLog },
      ],
    },
  ];
  // The system's own items (Undo, Copy, Hide, Quit…) carry their signs too, as in Apple's own apps.
  const roles = (items: MenuItemConstructorOptions[]): void => {
    for (const entry of items) {
      if (typeof entry.role === 'string' && !entry.icon) Object.assign(entry, signed(entry.role));
      if (Array.isArray(entry.submenu)) roles(entry.submenu);
    }
  };
  for (const menu of template) if (Array.isArray(menu.submenu)) roles(menu.submenu);
  return template;
}

type Bookmark = MenuLive['bookmarks'][number];

/**
 * The bookmarks as menu items: those in a folder ("Work/Docs") inside a submenu of that name, each
 * folder where its first bookmark stands, at most `limit` bookmarks in all. `left` is how many did
 * not fit.
 */
export function bookmarkTree(
  bookmarks: readonly Bookmark[],
  limit: number,
  leaf: (bookmark: Bookmark) => MenuItemConstructorOptions,
  folderLabel: (name: string) => string,
  folderSign: Pick<MenuItemConstructorOptions, 'icon'> = {},
): { items: MenuItemConstructorOptions[]; left: number } {
  interface Folder {
    entries: Array<{ leaf: MenuItemConstructorOptions } | { name: string; folder: Folder }>;
    byName: Map<string, Folder>;
  }
  const root: Folder = { entries: [], byName: new Map() };
  const shown = bookmarks.slice(0, Math.max(0, limit));
  for (const bookmark of shown) {
    let at = root;
    for (const name of (bookmark.folder ?? '').split('/').map((part) => part.trim()).filter(Boolean)) {
      let next = at.byName.get(name);
      if (!next) {
        next = { entries: [], byName: new Map() };
        at.byName.set(name, next);
        at.entries.push({ name, folder: next });
      }
      at = next;
    }
    at.entries.push({ leaf: leaf(bookmark) });
  }
  const build = (folder: Folder): MenuItemConstructorOptions[] => folder.entries.map((entry) => ('leaf' in entry ? entry.leaf : { label: folderLabel(entry.name), ...folderSign, submenu: build(entry.folder) }));
  return { items: build(root), left: bookmarks.length - shown.length };
}
