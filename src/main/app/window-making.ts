// A chrome window made with its parts (main/window-set.ts), and what stands over the windows: dialogs and menus in the
// window in use, the window brought to the front, the blur behind a clear window, the ask views and the questions
// they draw (main/asker.ts), and the palette's drafts.

import { type BaseWindow, dialog, app, nativeTheme, type BrowserWindow, WebContentsView, shell, type Rectangle, screen } from 'electron';
import type { PaletteMode, SchemeChoice, WebItem } from '../../shared/ipc.ts';
import { OverlayView } from '../overlay.ts';
import { type SheetSide, SheetWindow } from '../sheet-window.ts';
import { TopReveal } from '../top-reveal.ts';
import { AskView } from '../ask-view.ts';
import { FillView } from '../fill-view.ts';
import { Asker } from '../asker.ts';
import { type About, type Question, type Answer, systemRefusedQuestion } from '../../shared/ask.ts';
import { ExtensionPopup } from '../extpopup.ts';
import { watchEngineHints } from '../sessions.ts';
import { type SystemKind, privacyPaneOf } from '../../shared/system-access.ts';
import { wantsBlur } from '../../shared/material.ts';
import type { EngineHints } from '../../shared/own-agent.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import { schemeArgument, MainWindow, windowColours } from '../window.ts';
import { ChromeWindow, type WindowSet } from '../window-set.ts';
import { windowTitle } from '../../shared/window-spaces.ts';
import type { WindowParts } from './types.ts';

/** What making windows needs from bootstrap. */
interface WindowMakingDeps {
  readonly settings: SettingsStore;
  readonly uiScale: () => number;
  readonly state: AppState;
  readonly chromeSes: Electron.Session;
  readonly webSes: Electron.Session;
  readonly preloadPath: string;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly schemeOf: (key: string) => SchemeChoice;
  readonly callFromSheet: SheetWindow | null;
  readonly openPlainWindow: () => ChromeWindow<WindowParts> | null;
  readonly hintsOfEngine: EngineHints | null;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly openExtensionPage: (url: string) => void;
  readonly tabs: TabManager;
  readonly overlay: { show: (query: string, mode: PaletteMode, draft?: boolean) => void; hide: () => void; isVisible: () => boolean; showing: (mode: PaletteMode) => boolean };
  readonly endSplitAsk: () => void;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
}

/**
 * Making windows, and asking in them.
 */
export function createWindowMaking(deps: WindowMakingDeps) {
  const { settings, uiScale, state, chromeSes, webSes, preloadPath, windows, cur, schemeOf } = deps;
  /**
   * What a native menu is shown in: the window in use (none while no window is open). A menu asked for by a sheet's page
   * stands on the sheet's window and holds the sheet out until it closes (SheetWindow.menuOptions).
   */
  const inWindow = (): { window?: BaseWindow; callback?: () => void } => {
    if (deps.callFromSheet?.isShown()) return deps.callFromSheet.menuOptions();
    const here = cur();
    if (!here || here.win.isDestroyed()) return {};
    // In focus mode a menu of the top row lies below it: the row stays out until the menu closes.
    const callback = here.parts?.topReveal.menuCallback();
    return callback ? { window: here.win, callback } : { window: here.win };
  };
  const openDialog = (options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> => {
    const win = cur()?.win;
    return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
  };
  const saveDialog = (options: Electron.SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> => {
    const win = cur()?.win;
    return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
  };
  /** Brings the window in use forward, opening one when none is open. After a tab was activated, that is the window of its space. */
  const front = (): ChromeWindow<WindowParts> | null => {
    const chrome = cur() ?? deps.openPlainWindow();
    if (!chrome) return null;
    if (chrome.win.isMinimized()) chrome.win.restore();
    chrome.win.show();
    app.focus({ steal: true });
    chrome.win.focus();
    windows.noteFront(chrome.key);
    return chrome;
  };
  // The client hints the web sessions send are the ones the engine tells pages (shared/browser-identity.ts).
  watchEngineHints(() => deps.hintsOfEngine);
  /** Does the desktop show through the window now? (For the windows that are made later, and their palettes.) */
  let clearNow = false;
  /** The window is clear, with the desktop blurred behind it, wherever macOS can do it and is not asked for less transparency (shared/material.ts). */
  const applyBlur = (): void => {
    const clear = wantsBlur(process.platform, nativeTheme.prefersReducedTransparency);
    clearNow = clear;
    for (const chrome of windows.all()) {
      chrome.main.setBlur(clear);
      chrome.parts?.overlay.setClear(clear);
      chrome.parts?.sheets.left.setClear(clear);
      chrome.parts?.sheets.right.setClear(clear);
    }
  };

  // Questions (shared/ask.ts): a view above everything draws them, beside what they are about; the Asker keeps those
  // that wait and decides which one a window shows. (`tabs` and `overlay` are declared below: nothing is asked before
  // bootstrap finished.)
  const contentSize = (win: BrowserWindow): { width: number; height: number } => {
    const [width = 0, height = 0] = win.getContentSize();
    return { width: width / uiScale(), height: height / uiScale() };
  };
  /** An ask view in `win`, part of the chrome window `owner` (its calls are that window's). */
  const newAskView = (win: BrowserWindow, owner: string): AskView => {
    const view = new AskView({ win, chromeSession: chromeSes, preloadPath, bootArguments: [schemeArgument(schemeOf(owner))] });
    windows.claim(owner, view.webContentsId);
    askViews.set(view.webContentsId, view);
    return view;
  };
  const askViews = new Map<number, AskView>();
  /** A chrome window's own Asker: one question on screen in it at a time. */
  const makeAsker = (chrome: ChromeWindow<WindowParts>, askView: AskView): Asker<BrowserWindow> => {
    const asker: Asker<BrowserWindow> = new Asker<BrowserWindow>({
      main: askView,
      locate: (id, about) => chrome.main.send('ask:locate', { id, about }),
      release: (id) => chrome.main.send('ask:release', { id }),
      mainSize: () => contentSize(chrome.win),
      scale: uiScale,
      mainFocused: () => !chrome.win.isDestroyed() && chrome.win.isFocused(),
      inView: (itemId) => {
        const space = state.getSpace(state.spaceShownIn(chrome.key) ?? '');
        return space !== undefined && state.spaceOfItem(itemId)?.id === space.id && (space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false));
      },
      // A tab in a window of its own (a little window, a pop-out) is asked about in that window.
      windowOf: (itemId) => deps.tabs.poppedWindow(itemId),
      open: (win) => {
        const view = newAskView(win, chrome.key);
        win.on('resize', () => asker.resized(win));
        win.once('closed', () => {
          askViews.delete(view.webContentsId);
          view.destroy();
          asker.windowClosed(win);
        });
        return {
          view,
          size: () => contentSize(win),
          focused: () => win.isFocused(),
          focusBack: () => {
            const page = win.contentView.children.find((child): child is WebContentsView => child instanceof WebContentsView && child !== view.view);
            if (page && !page.webContents.isDestroyed()) page.webContents.focus();
          },
        };
      },
      focusBack: (to) => (to === 'chrome' ? chrome.main.focusChrome() : windows.within(chrome.key, () => deps.tabs.focusActive())),
      raise: () => {
        // Above every tab view (the palette is a window of its own, above the whole window: main/overlay.ts). Nothing is
        // touched while it stands there already.
        const want = [askView.view];
        const top = chrome.win.contentView.children.slice(-want.length);
        if (want.every((view, index) => top[index] === view)) return;
        for (const view of want) chrome.win.contentView.addChildView(view);
      },
      waiting: (itemIds) => {
        chrome.waitingItems = itemIds;
        chrome.main.send('ask:waiting', { itemIds });
      },
      // A question that holds the window is alone on it: the palette gives way, and is back once it is answered.
      held: (holding) => {
        const overlay = chrome.parts?.overlay;
        if (holding) {
          if (!overlay?.isVisible()) return;
          chrome.paletteWaits = { mode: 'new' };
          overlay.hide();
        } else if (chrome.paletteWaits) {
          const { mode, query } = chrome.paletteWaits;
          chrome.paletteWaits = null;
          windows.within(chrome.key, () => deps.showPalette(mode, query));
        }
      },
    });
    return asker;
  };
  /** The Asker of the window a question is about: the one that shows its tab, else the window in use. */
  const askerFor = (about: About): Asker<BrowserWindow> | null => (windows.ofItem('itemId' in about ? about.itemId : null) ?? cur())?.parts?.asker ?? null;
  const everyAsker = (): Array<Asker<BrowserWindow>> => windows.all().flatMap((chrome) => (chrome.parts ? [chrome.parts.asker] : []));
  /** What the rest of main asks through: each call goes to the Asker of the right window. */
  const asker = {
    ask: (question: Question, about: About, options?: { id?: string; still?: boolean; fromChrome?: boolean; onShown?: () => void }): Promise<Answer | null> => askerFor(about)?.ask(question, about, options) ?? Promise.resolve(null),
    cancel: (id: string): void => {
      for (const one of everyAsker()) one.cancel(id);
    },
    cancelForItem: (itemId: string): void => {
      for (const one of everyAsker()) one.cancelForItem(itemId);
    },
    refresh: (): void => {
      for (const one of everyAsker()) one.refresh();
    },
    holding: (): boolean => cur()?.parts?.asker.holding() ?? false,
    noteInput: (kind: 'key' | 'pointer'): void => cur()?.parts?.asker.noteInput(kind),
    noteFocus: (where: 'chrome' | 'page'): void => cur()?.parts?.asker.noteFocus(where),
    keyDriven: (): boolean => cur()?.parts?.asker.keyDriven() ?? false,
    goTo: (): boolean => cur()?.parts?.asker.goTo() ?? false,
  };
  /**
   * macOS said no to the microphone, the camera or the screen: a card says where to allow it, and opens that pane of
   * System Settings on a press. One at a time for each.
   */
  const systemRefused = (kind: SystemKind, about: About): void => {
    void asker.ask(systemRefusedQuestion(kind), about, { id: `system-${kind}` }).then((answer) => {
      if (answer?.action === 'settings') void shell.openExternal(privacyPaneOf(kind)).catch((err: unknown) => console.warn('[system] could not open System Settings:', err));
    });
  };
  /** Asks and says whether the deed was chosen (the plain yes, or the yes that destroys). */
  const confirmed = async (question: Question, about: About): Promise<boolean> => {
    const answer = await asker.ask(question, about);
    const role = question.actions.find((action) => action.id === answer?.action)?.role;
    return role === 'go' || role === 'destroy';
  };
  /**
   * ⌘T's text that was neither run nor put away with Escape, per space: the next ⌘T in that space
   * opens on it, selected. In memory only (never across a quit), and a space's text goes with the space, so a private
   * window's with its window.
   */
  const paletteDrafts = new Map<string, string>();
  /** Escape or a run: ⌘T's palette, open, was done with, and its text goes. */
  const dropPaletteDraft = (): void => {
    if (deps.overlay.showing('new')) paletteDrafts.delete(state.getActiveSpace().id);
  };
  /**
   * Makes the chrome window of a window `state.openWindow` gave a space: its page starts loading at once, and its own
   * views (the ask view, the palette, the list under a field, an extension's popup) are made with it. What it does
   * with the rest of main is wired by `wireWindow`, further down.
   */
  const makeWindow = (key: string, how: { private?: boolean; bounds?: Rectangle | null; focus?: boolean } = {}): ChromeWindow<WindowParts> => {
    const scheme = schemeOf(key);
    const spaceId = state.spaceShownIn(key);
    const main = new MainWindow({
      chromeSession: chromeSes,
      preloadPath,
      colours: windowColours(scheme, nativeTheme.shouldUseDarkColors),
      scheme,
      shell: settings.get().shell,
      trusted: windows.trusted,
      title: windowTitle(spaceId ? state.getSpace(spaceId) : undefined),
      bounds: how.bounds ?? null,
      focus: how.focus !== false,
    });
    const chrome = new ChromeWindow<WindowParts>(key, main, how.private === true);
    chrome.announced = JSON.stringify(scheme);
    windows.add(chrome);
    main.setBlur(clearNow);
    const bootArguments = [schemeArgument(scheme)];
    const askView = newAskView(main.win, key);
    const overlay = new OverlayView({
      win: main.win,
      chromeSession: chromeSes,
      preloadPath,
      onHidden: () =>
        windows.within(key, () => {
          deps.endSplitAsk();
          deps.tabs.focusActive();
        }),
      // The keyboard went from the palette to another window or app: the chrome window is away, as on its own blur.
      onAway: () => chrome.parts?.away?.(),
      // As the palette goes, the keyboard to what is in front, not back to the view that had it before (main/overlay.ts):
      // the chrome page first (a pane with no page yet, the empty one New Split made, has no view to take it), then the page
      // in front where there is one.
      handBack: () =>
        windows.within(key, () => {
          main.focusChrome();
          deps.tabs.focusActive();
        }),
      keptFor: () =>
        windows.within(key, () => {
          const spaceId = state.getActiveSpace().id;
          return paletteDrafts.has(spaceId) ? spaceId : null;
        }),
      scale: uiScale,
      bootArguments,
      clear: clearNow,
    });
    windows.claim(key, overlay.webContentsId);
    // Loaded again after its renderer died, its page starts from the colours it was made with.
    overlay.webContents.on('did-finish-load', () => overlay.webContents.send('scheme:changed', schemeOf(key)));
    // The list under a page's login or card field, in a view of its own above the tabs (main/fill-view.ts).
    const fillView = new FillView({ win: main.win, chromeSession: chromeSes, preloadPath, bootArguments: () => [schemeArgument(schemeOf(key))], onMade: (id) => windows.claim(key, id), onGone: (id) => windows.disclaim(id) });
    const extPopup = new ExtensionPopup({
      win: main.win,
      session: webSes,
      openUrl: (url) => void windows.within(key, () => deps.openInNewTab(url, false)),
      openPage: (url) => windows.within(key, () => deps.openExtensionPage(url)),
    });
    // The sidebars' sheets (main/sheet-window.ts): the pointer leaving one folds it in the chrome page; one that had the
    // keyboard hands it back as the palette does.
    const sheet = (side: SheetSide): SheetWindow => {
      const made = new SheetWindow({
        parent: main.win,
        side,
        chromeSession: chromeSes,
        preloadPath,
        bootArguments: () => [schemeArgument(schemeOf(key))],
        clear: clearNow,
        onAway: () => main.send('sheet:away', { side }),
        handBack: () =>
          windows.within(key, () => {
            main.focusChrome();
            deps.tabs.focusActive();
          }),
        onMade: (webContentsId) => windows.claim(key, webContentsId),
        onGone: (webContentsId) => windows.disclaim(webContentsId),
      });
      return made;
    };
    const sheets = { left: sheet('left'), right: sheet('right') };
    // Made once this page has loaded, not while the app starts, and only for a sidebar that is folded away: a pinned one
    // does not peek (`shell:set` says when that changes).
    main.win.webContents.once('did-finish-load', () =>
      setTimeout(() => {
        if (main.win.isDestroyed()) return;
        const { left, right } = main.pinnedSides(settings.get().shell, settings.get().uiScale / 100);
        sheets.left.expect(!left);
        sheets.right.expect(!right);
      }, 1500),
    );
    // A move or size the app gives the window (not the user's: that folds the sheet) takes the sheets along.
    for (const event of ['move', 'resize'] as const) main.win.on(event as 'move', () => (sheets.left.follow(), sheets.right.follow()));
    // Focus mode's top row: brought by the pointer at the window's top; the palette over it holds it out.
    const topReveal = new TopReveal(main.win, (out) => main.send('shell:top', { out }), () => overlay.isVisible());
    topReveal.setOn(settings.get().shell.focusMode);
    chrome.parts = { overlay, askView, asker: makeAsker(chrome, askView), fillView, extPopup, sheets, topReveal };
    const contents = main.win.webContents;
    main.win.on('resize', () => chrome.parts?.asker.resized(null));
    main.win.on('focus', () => {
      windows.noteFront(key);
      chrome.parts?.asker.windowFocused();
    });
    // What asks by key does not move, and the keyboard goes back to where it was: both are kept track of here.
    contents.on('focus', () => chrome.parts?.asker.noteFocus('chrome'));
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') chrome.parts?.asker.noteInput('key');
    });
    // What is pressed in the chrome page goes to its own frame, so `input-event` reports it.
    contents.on('input-event', (_event, input) => {
      if (input.type !== 'mouseDown') return;
      chrome.parts?.asker.noteInput('pointer');
      sheets.left.pressedBeside();
      sheets.right.pressedBeside();
    });
    overlay.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') chrome.parts?.asker.noteInput('key');
    });
    // The chrome page started anew (a reload after its renderer died): what it had asked has nobody waiting.
    contents.on('did-finish-load', () => {
      if (chrome.loaded) {
        chrome.parts?.asker.chromeRestarted();
        // It takes the saved layout (renderer/app.ts), and so do the parts of it that main keeps.
        const { shell, uiScale } = settings.get();
        chrome.parts?.topReveal.setOn(false);
        chrome.parts?.topReveal.setOn(shell.focusMode);
        if (process.platform === 'darwin') main.win.setWindowButtonVisibility(main.pinnedSides(shell, uiScale / 100).left);
      }
      chrome.loaded = true;
      if (chrome.waitingItems.length > 0) main.send('ask:waiting', { itemIds: chrome.waitingItems });
      main.setUiScale(settings.get().uiScale);
    });
    return chrome;
  };
  applyBlur();
  // The windows of the last run come back, each on its space where it stood (never a private one: none is kept). The
  // first is made at once; the others once everything they need is there (further down, `openWindowNow`).
  /** Bounds where at least a corner of the window can be grabbed on a screen that is there now; else none (the system's place). */
  const onScreen = (bounds: Rectangle | null): Rectangle | null => {
    if (!bounds) return null;
    const seen = screen.getAllDisplays().some(({ workArea: area }) => {
      const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
      const height = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
      return width >= 120 && height >= 60;
    });
    return seen ? bounds : null;
  };

  return {
    inWindow, openDialog, saveDialog, front, applyBlur, askViews, asker, systemRefused, confirmed, paletteDrafts, dropPaletteDraft, makeWindow,
    onScreen,
  };
}

/** What the rest of main asks through (`asker`): each call goes to the Asker of the right window. */
export type AppAsker = ReturnType<typeof createWindowMaking>['asker'];
