// The application menu and the Dock's menu: what each of their items does (`MenuActions`), the live lists they show
// (`MenuLive`), and when the bar is built again. The template itself is main/menu.ts.

import path from 'node:path';
import { shell, app, nativeImage, BaseWindow, Menu, type WebContents, type Rectangle } from 'electron';
import type { WebItem, TerminalItem, EventChannel, EventPayloads, PaletteMode, TabGroup, UiCommand, TerminalMenuAction, SettingsPage } from '../../shared/ipc.ts';
import type { HistoryStore } from '../history.ts';
import { type MenuActions, type MenuLive, MENU_LIMITS, menuTemplate, dockTemplate, MENU_REFRESH_MS } from '../menu.ts';
import { storeSearchUrl } from '../../shared/webstore.ts';
import { resolveKeymap } from '../../shared/commands.ts';
import type { Platform } from '../../shared/keys.ts';
import type { ExtensionManager } from '../extensions.ts';
import type { TaskManager } from '../tasks.ts';
import type { ProjectScripts } from '../../shared/tasks.ts';
import type { installCrashLog } from '../crashlog.ts';
import type { Updater } from '../updater.ts';
import { withFocus, cycledPane, focusedPane, type PaneSide } from '../../shared/term-panes.ts';
import { decideNavigation } from '../policy.ts';
import { isDev } from '../security.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { SideWindows } from '../conversation-window.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';
import type { LayoutKind } from '../../shared/layout.ts';

/** What the menu's items act on, from bootstrap. */
interface AppMenuDeps {
  readonly crash: Awaited<ReturnType<typeof installCrashLog>>;
  readonly settings: SettingsStore;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly sideWindows: SideWindows;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly front: () => ChromeWindow<WindowParts> | null;
  readonly asker: AppAsker;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly toggleFavoriteForActive: () => void;
  readonly setLayout: (kind: LayoutKind) => void;
  readonly extensions: ExtensionManager;
  readonly forExtensions: { createTab: (url: string, active: boolean) => WebContents | null; selectTab: (contents: WebContents) => void; closeTab: (contents: WebContents) => void };
  readonly buttonsShown: Map<string, { badge: string; hasPopup: boolean }>;
  readonly tabs: TabManager;
  readonly overlay: { show: (query: string, mode: PaletteMode, draft?: boolean) => void; hide: () => void; isVisible: () => boolean; showing: (mode: PaletteMode) => boolean };
  readonly tasks: TaskManager;
  readonly newTerminalHere: (cwd?: string, into?: TabGroup) => TerminalItem;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly tidyActiveSplit: () => void;
  readonly arrangeActiveSplitNext: () => void;
  readonly togglePictureInPicture: (itemId: string) => Promise<boolean>;
  readonly cyclePane: (delta: number) => void;
  readonly uiCommand: (command: UiCommand) => void;
  readonly openSettingsAt: (section: SettingsPage, heading?: string) => void;
  readonly showLens: (lens: "project" | "all") => void;
  readonly splitRight: () => void;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly reopenClosedEntry: (id: string) => void;
  readonly reopenLast: () => void;
  readonly splitTerminal: (itemId: string, paneId: string | null, side: PaneSide) => Promise<string | null>;
  readonly addShell: (itemId: string) => Promise<string | null>;
  readonly closeTerminalPane: (itemId: string, paneId: string) => Promise<boolean>;
  readonly frontTerminal: () => TerminalItem | null;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly openFavoriteAnywhere: (id: string, background: boolean) => Promise<string>;
  readonly openBookmarkAnywhere: (id: string, background: boolean) => Promise<string | null>;
  readonly pressExtension: (dir: string) => Promise<void>;
  readonly createBoard: () => Promise<string>;
  readonly updater: Updater;
  readonly projectScripts: (cwd: string) => Promise<ProjectScripts>;
  readonly runScript: (itemId: string, name: string) => Promise<void>;
  readonly runOwnScript: (itemId: string, scriptId: string) => void;
  readonly openPlainWindow: () => ChromeWindow<WindowParts> | null;
  readonly openPageChat: (itemId: string, keys: boolean) => Promise<void>;
  readonly askToCloseWindow: (chrome: ChromeWindow<WindowParts>) => Promise<void>;
  readonly openWindowNow: (how?: { made?: boolean; private?: boolean; spaceId?: string | null; madeHere?: boolean; bounds?: Rectangle | null; focus?: boolean }) => ChromeWindow<WindowParts>;
  readonly newWindow: () => ChromeWindow<WindowParts>;
  readonly newPrivateWindow: () => ChromeWindow<WindowParts>;
}

/**
 * The menu's actions and how the bar is built: `applyMenuNow` builds it at once (at start, and when a key changes),
 * `refreshMenuSoon` a moment after a list it shows changed.
 */
export function createAppMenu(deps: AppMenuDeps) {
  const {
    crash, settings, history, state, windows, cur, send, front, asker, openInNewTab, toggleFavoriteForActive, setLayout, extensions, forExtensions,
    tabs, overlay, sideWindows, tasks, newTerminalHere, createTerminal, showBeside, tidyActiveSplit, arrangeActiveSplitNext,
    togglePictureInPicture, cyclePane, uiCommand, openSettingsAt, showLens, splitRight, showPalette, reopenClosedEntry, splitTerminal, addShell,
    closeTerminalPane, frontTerminal, askToClose, openFavoriteAnywhere, openBookmarkAnywhere, pressExtension, createBoard, updater, projectScripts,
    runScript, runOwnScript,
  } = deps;
  /**
   * A window in front that is no chrome window: a conversation's, a review's or a terminal's own, a tab's, a little one (a
   * palette and a sheet belong to their chrome window). A key is meant for what it shows, never for what stands in the
   * window behind it.
   */
  const beside = (): BaseWindow | null => {
    const win = BaseWindow.getFocusedWindow();
    return win && !win.getParentWindow() && !windows.all().some((chrome) => chrome.win === win) ? win : null;
  };
  const activeWeb = (): WebItem | null => {
    const own = beside();
    const active = own ? state.getItem(tabs.itemIn(own) ?? '') : state.getActiveItem();
    return active?.kind === 'web' ? active : null;
  };
  const terminalInFront = (): TerminalItem | null => {
    const own = beside();
    if (!own) return frontTerminal();
    const shown = sideWindows.of(own);
    const item = shown?.kind === 'terminal' ? state.getItem(shown.id) : undefined;
    return item?.kind === 'terminal' ? item : null;
  };
  /** A command for the terminal in front, told to its page: the chrome page, or that of the terminal's own window. */
  const toTerminal = (command: UiCommand, action: TerminalMenuAction): void => {
    const own = beside();
    if (!own) return uiCommand(command);
    const shown = sideWindows.of(own);
    if (shown?.kind === 'terminal') sideWindows.contents('terminal', shown.id)?.send('term:menu-action', { itemId: shown.id, action });
  };
  const keysToChrome = (): void => {
    if (!beside()) cur()?.main.focusChrome();
  };
  /** A key of the conversation in front (allow, deny, a turn): in its own window it is told there. */
  const toConversation = (command: UiCommand): void => {
    const own = beside();
    if (!own) return uiCommand(command);
    const shown = sideWindows.of(own);
    if (shown?.kind === 'conversation') sideWindows.contents('conversation', shown.id)?.send('ui:command', { command });
  };
  const zoom = (step: 0.5 | -0.5 | null, command: UiCommand): void => {
    const web = activeWeb();
    if (web) tabs.zoom(step, web.id);
    else if (!beside()) uiCommand(command);
  };

  const menuBare: MenuActions = {
    // A script's own key: the user's own script of that name for the project of the conversation in front first, then
    // the one its package.json names; beside that conversation, as from its terminal sign.
    runScriptNamed: (name) => {
      // The conversation in front, or the one shown beside what is (a script's terminal, run a moment ago, takes the front).
      const space = state.getActiveSpace();
      let item = state.getActiveItem();
      for (const itemId of space.layout?.itemIds ?? []) {
        if (item?.kind === 'agent') break;
        item = state.getItem(itemId);
      }
      if (item?.kind !== 'agent') return send('toast', { message: `“${name}” runs beside a conversation: bring one to the front first` });
      const root = tasks.ofThread(item.threadId)?.root ?? item.cwd;
      const own = settings.get().ownScripts.find((script) => script.root === root && script.name === name);
      if (own) return runOwnScript(item.id, own.id);
      void projectScripts(item.cwd).then((scripts) => {
        if (!scripts.scripts.some((script) => script.name === name)) return send('toast', { message: `${path.basename(item.cwd)} has no script called “${name}”` });
        return runScript(item.id, name);
      }).catch((error: unknown) => console.warn('[scripts] could not run:', error));
    },
    // ⌘T opens the search for a new tab, and ⌘T again puts it away. Opened another way (the address, ⌘L), ⌘T turns it
    // into a new tab's search.
    newTab: () => (overlay.showing('new') ? overlay.hide() : showPalette('new')),
    newTerminal: () => newTerminalHere(),
    newBoard: () => void createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` })),
    askCommand: () => toTerminal('ask-command', 'ask-command'),
    closeItem: () => {
      const own = beside();
      if (own) return own.close();
      const active = state.getActiveItem();
      if (active) void askToClose(active.id);
    },
    reload: () => {
      const web = activeWeb();
      if (web) tabs.reload(web.id);
    },
    forceReload: () => {
      const web = activeWeb();
      if (web) tabs.reload(web.id, true);
    },
    back: () => {
      const web = activeWeb();
      if (web) tabs.back(web.id);
    },
    forward: () => {
      const web = activeWeb();
      if (web) tabs.forward(web.id);
    },
    focusAddress: () => showPalette('current'),
    find: () => {
      if (!beside()) uiCommand('find');
    },
    history: () => uiCommand('toggle-history'),
    bookmarks: () => uiCommand('toggle-bookmarks'),
    settings: () => uiCommand('toggle-settings'),
    toggleFavorite: toggleFavoriteForActive,
    bookmarkPage: () => uiCommand('bookmark-page'),
    reopenClosed: () => deps.reopenLast(),
    toggleMute: () => {
      const web = activeWeb();
      if (web) tabs.setMuted(web.id, !web.muted);
    },
    pictureInPicture: () => {
      const web = activeWeb();
      if (web) void togglePictureInPicture(web.id);
      else send('toast', { message: 'Picture in Picture works in a web tab' });
    },
    toggleReader: () => {
      if (activeWeb()) uiCommand('toggle-reader');
      else send('toast', { message: 'Reader View works in a web tab' });
    },
    // A command of the menu bar is a key the page never saw: the panel opens with no motion.
    askAboutPage: () => {
      const web = activeWeb();
      if (web) void deps.openPageChat(web.id, true);
      else send('toast', { message: 'Ask About This Page works in a web tab' });
    },
    print: () => {
      const web = activeWeb();
      if (web) tabs.print(web.id);
      else send('toast', { message: 'Print works in a web tab' });
    },
    clearTerminal: () => toTerminal('clear-terminal', 'clear'),
    // A terminal tab's own panes: the terminal in front, at its pane with the keyboard.
    splitTerminal: (side) => {
      const item = terminalInFront();
      if (!item) return send('toast', { message: 'Splitting works in a terminal' });
      keysToChrome();
      void splitTerminal(item.id, null, side);
    },
    newShell: () => {
      const item = terminalInFront();
      if (!item) return send('toast', { message: 'Shells are a terminal’s' });
      keysToChrome();
      void addShell(item.id);
    },
    cycleTerminalPane: (step) => {
      const item = terminalInFront();
      if (!item?.panes) return send('toast', { message: item ? 'This terminal has one shell' : 'Shells are a terminal’s' });
      const panes = withFocus(item, cycledPane(item, step));
      keysToChrome();
      if (panes) state.updateItem<TerminalItem>(item.id, { panes });
    },
    closeTerminalPane: () => {
      const item = terminalInFront();
      if (!item) return send('toast', { message: 'Shells are a terminal’s' });
      void closeTerminalPane(item.id, focusedPane(item));
    },
    layout: setLayout,
    tidyPanes: tidyActiveSplit,
    arrangeNext: arrangeActiveSplitNext,
    focusPane: () => uiCommand('toggle-focus'),
    nextPane: () => cyclePane(1),
    previousPane: () => cyclePane(-1),
    nextSplit: () => state.cycleSplit(1),
    previousSplit: () => state.cycleSplit(-1),
    newTerminalBeside: () => {
      const active = state.getActiveItem();
      const item = createTerminal('shell');
      if (active) showBeside(active.id, item.id);
    },
    toggleSidebar: () => uiCommand('toggle-sidebar'),
    toggleFocusMode: () => uiCommand('toggle-focus-mode'),
    toggleProjects: () => uiCommand('toggle-projects'),
    showLens: (lens) => showLens(lens),
    toggleAgents: () => uiCommand('toggle-agents'),
    toggleWall: () => uiCommand('toggle-wall'),
    toggleScore: () => uiCommand('toggle-score'),
    toggleTasks: () => uiCommand('toggle-tasks'),
    toggleReview: () => uiCommand('toggle-review'),
    replyNext: () => uiCommand('reply-next'),
    replyRead: () => uiCommand('reply-read'),
    agentKey: (what) => toConversation(what),
    goToQuestion: () => void asker.goTo(),
    nextItem: () => state.activateItemByOffset(1),
    previousItem: () => state.activateItemByOffset(-1),
    itemAt: (index) => state.activateItemAt(index),
    newSpace: () => state.createSpace(),
    newSpaceWithTab: () => {
      state.createSpace();
      showPalette('new');
    },
    splitRight: () => splitRight(),
    newPrivateSpace: () => state.createSpace(undefined, true),
    nextSpace: () => state.activateSpaceByOffset(1),
    previousSpace: () => state.activateSpaceByOffset(-1),
    zoomIn: () => zoom(0.5, 'zoom-in'),
    zoomOut: () => zoom(-0.5, 'zoom-out'),
    zoomReset: () => zoom(null, 'zoom-reset'),
    togglePageDevTools: () => {
      const web = activeWeb();
      if (web) tabs.toggleDevTools(web.id);
    },
    toggleChromeDevTools: () => cur()?.main.toggleChromeDevTools(),
    minimize: () => (beside() ?? cur()?.win)?.minimize(),
    checkForUpdates: () => {
      // Where the answer is said (Settings › About › Updates), then the question: as Check now.
      openSettingsAt('About', 'Updates');
      void updater.check();
    },
    downloads: () => uiCommand('show-downloads'),
    manageExtensions: () => openSettingsAt('Extensions'),
    clearBrowsingData: () => openSettingsAt('Privacy', 'Clear browsing data'),
    importBrowser: () => openSettingsAt('General', 'Import from another browser'),
    keyboardShortcuts: () => openSettingsAt('Shortcuts'),
    showCrashLog: () => shell.showItemInFolder(crash.file),
    chromeWebStore: () => {
      const item = openInNewTab(storeSearchUrl(''), false);
      if (item) tabs.focusActive();
    },
    reopenClosedEntry,
    openVisited: (url) => {
      if (decideNavigation(url).action !== 'allow') return;
      const project = state.landingProject();
      const item = openInNewTab(url, false);
      if (item) state.landByMode(item.id, project);
      tabs.focusActive();
    },
    openFavorite: (id) => void openFavoriteAnywhere(id, false).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    openBookmark: (id) =>
      void openBookmarkAnywhere(id, false)
        .then(() => tabs.focusActive())
        .catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    activateSpace: (id) => {
      state.activateSpace(id);
    },
    newWindow: () => void deps.newWindow(),
    newPrivateWindow: () => void deps.newPrivateWindow(),
    closeWindow: () => {
      const own = beside();
      if (own) return own.close();
      const chrome = cur();
      if (chrome) void deps.askToCloseWindow(chrome);
    },
    // The popup stands under the right end of the page's bar, inside the window (`popupCorner`).
    extensionAction: (dir) => void pressExtension(dir).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    extensionOptions: (dir) => {
      const url = extensions.optionsUrl(dir);
      if (!url) return send('toast', { message: 'This extension has no options page' });
      if (!forExtensions.createTab(url, true)) send('toast', { message: 'Extensions do not run in a private space' });
    },
    setExtensionEnabled: (dir, enabled) => void extensions.setEnabled(dir, enabled).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
  };
  // With no window open (macOS keeps running), a command of the bar opens one first, on the space the last one showed;
  // a space chosen in the Spaces menu or the Dock opens on that space. New Window and the rest make their own.
  const NO_WINDOW_NEEDED = new Set<keyof MenuActions>(['newWindow', 'newPrivateWindow', 'closeWindow', 'minimize', 'showCrashLog', 'toggleChromeDevTools']);
  // With a window beside in front: these act on what it shows (above), those would act on the tab in the window behind it and
  // do nothing; everything else opens or changes something in the chrome window, which comes forward for it.
  const ACTS_BESIDE = new Set<keyof MenuActions>([...NO_WINDOW_NEEDED, 'closeItem', 'reload', 'forceReload', 'back', 'forward', 'toggleMute', 'pictureInPicture', 'print', 'find', 'zoomIn', 'zoomOut', 'zoomReset', 'agentKey', 'splitTerminal', 'newShell', 'cycleTerminalPane', 'closeTerminalPane', 'togglePageDevTools']);
  const OF_THE_TAB = new Set<keyof MenuActions>(['toggleFavorite', 'bookmarkPage', 'toggleReader', 'askAboutPage', 'clearTerminal', 'askCommand']);
  const menuActions = Object.fromEntries(
    Object.entries(menuBare).map(([name, act]) => [
      name,
      (...args: unknown[]) => {
        const own = beside() !== null;
        if (own && OF_THE_TAB.has(name as keyof MenuActions)) return undefined;
        const here = own && ACTS_BESIDE.has(name as keyof MenuActions);
        if (!here && !NO_WINDOW_NEEDED.has(name as keyof MenuActions) && windows.all().length === 0) {
          if (name === 'activateSpace' && typeof args[0] === 'string') deps.openWindowNow({ spaceId: args[0] });
          else deps.openPlainWindow();
        } else if (own && !here) front();
        return (act as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as MenuActions;

  /** What the menus list now (main/menu.ts), each list no longer than the menu shows it. */
  const menuLive = (): MenuLive => {
    const front = state.getActiveSpace();
    const bookmarks = state.listBookmarks();
    return {
      closed: state.listClosed().slice(0, MENU_LIMITS.closed).map((entry) => ({ id: entry.itemId, title: entry.title, url: entry.url })),
      // In a private space nothing of the pages visited elsewhere is named (its own are never kept).
      visited: front.private ? [] : history.recent(MENU_LIMITS.visited).map((entry) => ({ url: entry.url, title: entry.title })),
      favorites: state
        .listFavorites()
        .slice(0, MENU_LIMITS.favorites)
        .map((favorite) => ({ id: favorite.id, title: favorite.title || favorite.split?.name || favorite.folder?.name || '', url: favorite.url })),
      bookmarks: bookmarks.slice(0, MENU_LIMITS.bookmarks).map((bookmark) => ({ id: bookmark.id, title: bookmark.title || bookmark.split?.name || '', url: bookmark.url, folder: bookmark.folder })),
      moreBookmarks: Math.max(0, bookmarks.length - MENU_LIMITS.bookmarks),
      spaces: state
        .listSpaces()
        .slice(0, MENU_LIMITS.spaces)
        .map((space) => ({ id: space.id, name: space.name, private: space.private, active: space.id === front.id })),
      extensions: extensions
        .list()
        .slice(0, MENU_LIMITS.extensions)
        .map((ext) => ({
          path: ext.path,
          name: ext.name,
          enabled: ext.enabled,
          loaded: ext.id !== null,
          hasAction: ext.hasAction,
          // What its button shows now (a popup it set or took away; its badge for the tab in front), as last read.
          hasPopup: deps.buttonsShown.get(ext.path)?.hasPopup ?? ext.hasPopup,
          hasOptions: extensions.optionsPage(ext.path) !== null,
          badge: ext.enabled && ext.id !== null ? (deps.buttonsShown.get(ext.path)?.badge ?? '') : '',
        })),
    };
  };
  /** What the bar was last built from; a build that would change nothing is not made. */
  let menuBuiltFrom = '';
  let menuTimer: NodeJS.Timeout | null = null;
  /**
   * Whether a menu of the bar is open (and since when, should its close never be heard): the bar is not replaced
   * under the pointer. Electron tells the bar's own Menu (its macOS controller is the whole bar's): every menu that
   * opens, the nested ones too, says "will show"; only a top-level one that closes says "will close". So a flag, not a count.
   */
  let menuOpen = false;
  let menuOpenSince = 0;
  /** The menu bar's signs, made once per name: the bar is built again often. */
  const menuSymbols = new Map<string, Electron.NativeImage>();
  const menuSymbolImage = (name: string): Electron.NativeImage => {
    let image = menuSymbols.get(name);
    if (!image) {
      image = nativeImage.createMenuSymbol(name);
      menuSymbols.set(name, image);
    }
    return image;
  };
  /**
   * The menu bar with the keys in force and the lists as they are: built at start, at once when the user changes a key,
   * and a moment after a list changes (`refreshMenuSoon`). Building it takes no focus and no key from anywhere: it is
   * the bar's items alone.
   */
  const applyMenuNow = (): void => {
    if (menuTimer) clearTimeout(menuTimer);
    menuTimer = null;
    if (menuOpen && Date.now() - menuOpenSince < 60_000) {
      // Built when the menu has closed (or a while later, should its close not be heard).
      menuTimer = setTimeout(applyMenuNow, 1000);
      return;
    }
    menuOpen = false;
    const live = menuLive();
    const keymap = resolveKeymap(settings.get().shortcuts, process.platform as Platform);
    const scriptKeys = settings.get().scriptKeys;
    const from = JSON.stringify([live, [...keymap], scriptKeys]);
    if (from === menuBuiltFrom) return;
    menuBuiltFrom = from;
    const menu = Menu.buildFromTemplate(menuTemplate(menuActions, { appName: app.name, platform: process.platform, dev: isDev, keymap, scriptKeys, live, ...(process.platform === 'darwin' ? { symbol: menuSymbolImage } : {}) }));
    menu.on('menu-will-show', () => {
      if (!menuOpen) menuOpenSince = Date.now();
      menuOpen = true;
    });
    menu.on('menu-will-close', () => {
      menuOpen = false;
    });
    Menu.setApplicationMenu(menu);
    // The Dock icon's menu, built with the bar from the same lists (menu.ts dockTemplate).
    if (process.platform === 'darwin') {
      app.dock?.setMenu(
        Menu.buildFromTemplate(
          dockTemplate(menuActions, live, process.platform, () => {
            front();
          }),
        ),
      );
    }
  };
  /** A list the menus show changed: the bar is built again within MENU_REFRESH_MS, once for any number of changes. */
  const refreshMenuSoon = (): void => {
    menuTimer ??= setTimeout(applyMenuNow, MENU_REFRESH_MS);
  };

  return { applyMenuNow, refreshMenuSoon };
}
