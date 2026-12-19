// A chrome window's life after it is made: what it does when the keyboard leaves it and when it closes (asking first
// when boards are unsaved or agents work), the space it showed, and new windows (⌘N, a private one, the cascade).

import { app, type Rectangle } from 'electron';
import type { SchemeChoice, PaletteMode } from '../../shared/ipc.ts';
import type { Autofill } from '../autofill.ts';
import type { FillView } from '../fill-view.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { AgentEngine } from '../agent/engine.ts';
import type { installCrashLog } from '../crashlog.ts';
import type { PtyManager } from '../pty.ts';
import type { AppState } from '../state.ts';
import type { DebouncedSaver } from '../store.ts';
import type { TabManager } from '../tabs.ts';
import { WINDOW_CASCADE } from '../window.ts';
import type { ChromeWindow, WindowSet } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import type { AskView } from '../ask-view.ts';

/** What the windows' life needs from bootstrap. */
export interface WindowLifecycleDeps {
  readonly crash: Awaited<ReturnType<typeof installCrashLog>>;
  readonly state: AppState;
  readonly saver: DebouncedSaver;
  readonly saveState: () => Promise<void>;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly schemeOf: (key: string) => SchemeChoice;
  readonly askViews: Map<number, AskView>;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly makeWindow: (key: string, how?: { private?: boolean; bounds?: Rectangle | null; focus?: boolean }) => ChromeWindow<WindowParts>;
  readonly firstWindow: ChromeWindow<WindowParts>;
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  readonly agents: AgentEngine;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly closeItem: (itemId: string) => void;
  readonly removeSpace: (spaceId: string, evenLast?: boolean) => void;
  readonly setRecording: (on: boolean, chrome?: ChromeWindow<WindowParts> | null) => void;
  readonly refreshMenuSoon: () => void;
  openPlainWindow: () => ChromeWindow<WindowParts> | null;
  readonly autofill: Autofill | null;
  fillUp: FillView | null;
  readonly quitting: boolean;
}

/**
 * Wires the first window and binds how new windows are opened; returns what quitting and the menu use.
 */
export function createWindowLifecycle(deps: WindowLifecycleDeps) {
  const {
    crash, state, saver, saveState, windows, cur, schemeOf, askViews, confirmed, makeWindow, firstWindow, tabs, pty, agents, showPalette, closeItem,
    removeSpace, setRecording, refreshMenuSoon,
  } = deps;
  // Before the app goes, or a window, its page writes what saves itself (a board that was changed a moment ago) and
  // says how many boards could not be written: without this, quitting would drop the last change without a word. A page
  // that does not answer does not hold the app open.
  const keepBoards = (among: ReadonlyArray<ChromeWindow<WindowParts>> = windows.all()): Promise<number> =>
    Promise.all(
      among.map(
        (chrome) =>
          new Promise<number>((resolve) => {
            if (chrome.win.isDestroyed() || chrome.win.webContents.isCrashed()) return resolve(0);
            const timer = setTimeout(() => {
              chrome.kept = null;
              resolve(0);
            }, 2500);
            chrome.kept = (left) => {
              clearTimeout(timer);
              chrome.kept = null;
              resolve(left);
            };
            chrome.main.send('boards:keep', null);
          }),
      ),
    ).then((counts) => counts.reduce((sum, count) => sum + count, 0));

  /** Windows whose close is being asked about (a second press while it is asked does nothing). */
  const closeAsked = new Set<string>();
  /**
   * A window was asked to close (its button, ⇧⌘W). What is lost with it is asked about first: files with changes (its
   * page goes with it); in a private window, a conversation or a terminal at work (they end with it). On Windows and
   * Linux the last window's close is Quit, as browsers have it there; on macOS the app stays.
   */
  const askToCloseWindow = async (chrome: ChromeWindow<WindowParts>): Promise<void> => {
    if (chrome.closing || chrome.win.isDestroyed() || closeAsked.has(chrome.key)) return;
    if (process.platform !== 'darwin' && windows.all().filter((other) => !other.closing).length <= 1) {
      app.quit();
      return;
    }
    closeAsked.add(chrome.key);
    try {
      await closeAfterAsking(chrome);
    } finally {
      closeAsked.delete(chrome.key);
    }
  };
  const closeAfterAsking = async (chrome: ChromeWindow<WindowParts>): Promise<void> => {
    const left = await keepBoards([chrome]);
    const spaceId = state.spaceShownIn(chrome.key);
    const space = spaceId ? state.getSpace(spaceId) : undefined;
    const items = (space?.itemIds ?? []).map((itemId) => state.getItem(itemId));
    const working = chrome.private
      ? items.filter((item) => (item?.kind === 'agent' && agents.working().includes(item.threadId)) || (item?.kind === 'terminal' && pty.get(item.sessionId)?.status === 'running')).length
      : 0;
    if (left > 0 || working > 0) {
      const lost = [
        ...(left > 0 ? [`${left} ${left === 1 ? 'board could' : 'boards could'} not be written: the last change may be lost.`] : []),
        ...(working > 0 ? [`${working === 1 ? 'A conversation or a terminal is' : `${working} conversations and terminals are`} at work in it: closing the window ends ${working === 1 ? 'it' : 'them'}, and erases everything in it.`] : []),
      ];
      const title = chrome.private ? 'Close Private Window?' : 'Close Window?';
      // Asked in the window that closes (its close button can be pressed while another window is in front).
      const yes = await windows.within(chrome.key, () => confirmed(destroyQuestion({ icon: working > 0 ? 'power' : 'file', title, detail: lost.join(' '), deed: left > 0 && working === 0 ? 'Close Without Saving' : 'Close Window' }), { at: 'window' }));
      if (!yes) return;
    }
    if (chrome.win.isDestroyed()) return;
    chrome.closing = true;
    // Its pages leave it first: they live on (out of sight) while their space stays.
    tabs.removeStage(chrome.key);
    chrome.win.close();
  };

  /**
   * A space goes with the window that showed it: a private window's always (everything in it ends: its conversations,
   * its terminals' programs, its pages, and the memory of its session), a space New Window made while it holds no tab.
   */
  const removeWindowSpace = (spaceId: string): void => {
    const space = state.getSpace(spaceId);
    if (!space) return;
    if (space.private) {
      for (const itemId of [...space.itemIds]) {
        const item = state.getItem(itemId);
        if (item?.kind === 'terminal' && pty.get(item.sessionId)) pty.kill(item.sessionId);
        if (item && item.kind !== 'web') closeItem(itemId);
      }
    }
    removeSpace(spaceId, true);
  };

  /** A window closed: its own views go (none of them outlives it), and its space stays or goes (`state.closeWindow`). */
  const windowClosed = (chrome: ChromeWindow<WindowParts>): void => {
    tabs.removeStage(chrome.key);
    const parts = chrome.parts;
    chrome.parts = null;
    if (parts) {
      if (deps.fillUp === parts.fillView) deps.fillUp = null;
      parts.extPopup.close();
      askViews.delete(parts.askView.webContentsId);
      parts.askView.destroy();
      parts.fillView.destroy();
      parts.overlay.destroy();
    }
    windows.remove(chrome.key);
    // Quitting closes every window: what they showed is what comes back at the next start.
    if (deps.quitting) return;
    const { spaceId, remove } = state.closeWindow(chrome.key);
    if (spaceId && remove) removeWindowSpace(spaceId);
    saver.schedule(saveState);
    refreshMenuSoon();
  };

  /** What a chrome window does with the rest of main: its stage, its focus and keyboard, where it stands, its close. Once for each window. */
  const wireWindow = (chrome: ChromeWindow<WindowParts>): void => {
    const { win, key } = chrome;
    const contents = win.webContents;
    tabs.addStage(key, win);
    // The reply strip counts its seconds only while the user is here; the menu bar lists what the window in front shows.
    win.on('focus', () => {
      chrome.main.send('window:focus', { focused: true });
      refreshMenuSoon();
    });
    const away = (): void => {
      chrome.main.send('window:focus', { focused: false });
      setRecording(false, chrome);
    };
    if (chrome.parts) chrome.parts.away = away;
    // The palette taking the keyboard is not the window going away: it stands over this window, a part of it
    // (main/overlay.ts); where the keyboard goes from there, the palette says.
    // A sheet taking the keyboard (its search field) is not the window going away either: it is the sidebar.
    win.on('blur', () => {
      if (chrome.parts?.overlay.isVisible()) return;
      if (chrome.parts?.sheets.left.isShown() || chrome.parts?.sheets.right.isShown()) {
        setTimeout(() => {
          if (!win.isDestroyed() && !win.isFocused() && !chrome.parts?.sheets.left.hasKeyboard() && !chrome.parts?.sheets.right.hasKeyboard()) away();
        }, 60);
        return;
      }
      away();
    });
    contents.on('did-start-loading', () => setRecording(false, chrome));
    // The keyboard went to the chrome page or the palette: the field the list was under has lost it.
    contents.on('focus', () => deps.autofill?.hideList());
    chrome.parts?.overlay.webContents.on('focus', () => deps.autofill?.hideList());
    // Where it stands, for the next start (a private window is never brought back).
    const keepBounds = (): void => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      state.setWindowBounds(key, win.getNormalBounds());
      saver.schedule(saveState);
    };
    win.on('moved', keepBounds);
    win.on('resized', keepBounds);
    keepBounds();
    // The chrome page's own renderer died: log it and bring the UI back; the web views survive.
    contents.on('render-process-gone', (_event, details) => {
      crash.record('chrome-renderer-gone', `${details.reason} (exit ${details.exitCode})`);
      if (details.reason !== 'clean-exit') {
        setTimeout(() => {
          if (!contents.isDestroyed()) contents.reload();
        }, 300);
        // A reloaded page starts from the arguments it was created with: tell it what holds now.
        contents.once('did-finish-load', () => chrome.main.send('scheme:changed', schemeOf(key)));
      }
    });
    win.on('close', (event) => {
      if (deps.quitting || chrome.closing) return;
      event.preventDefault();
      void askToCloseWindow(chrome);
    });
    win.on('closed', () => windowClosed(chrome));
  };
  wireWindow(firstWindow);

  /** Where a new window stands: a step below and right of the window in use, at its size (the system's place with none). */
  const cascade = (): Rectangle | null => {
    const from = cur()?.win;
    if (!from || from.isDestroyed() || from.isFullScreen()) return null;
    const bounds = from.getNormalBounds();
    return { ...bounds, x: bounds.x + WINDOW_CASCADE, y: bounds.y + WINDOW_CASCADE };
  };
  /**
   * Opens a chrome window: on a new space of its own (`made`, New Window), on a new private space (`private`), or on
   * `spaceId` (a space no window shows) else the one the last window showed else a free one. It is the window in use.
   */
  const openWindowNow = (how: { made?: boolean; private?: boolean; spaceId?: string | null; madeHere?: boolean; bounds?: Rectangle | null; focus?: boolean } = {}): ChromeWindow<WindowParts> => {
    const bounds = how.bounds !== undefined ? how.bounds : cascade();
    const key = windows.nextKey();
    state.openWindow(key, { made: how.made === true, private: how.private === true, spaceId: how.spaceId ?? null, madeHere: how.madeHere === true });
    const chrome = makeWindow(key, { private: how.private === true, bounds, focus: how.focus !== false });
    wireWindow(chrome);
    windows.noteFront(key);
    refreshMenuSoon();
    return chrome;
  };
  deps.openPlainWindow = () => openWindowNow();
  /** New Window: a window of its own on a new space, with ⌘T's palette open (the tab is made by what is typed there). */
  const newWindow = (): ChromeWindow<WindowParts> => {
    const chrome = openWindowNow({ made: true });
    windows.within(chrome.key, () => showPalette('new'));
    return chrome;
  };
  /** New Private Window: a window on a new private space; closing it erases everything in it (`removeWindowSpace`). */
  const newPrivateWindow = (): ChromeWindow<WindowParts> => {
    const chrome = openWindowNow({ private: true });
    windows.within(chrome.key, () => showPalette('new'));
    return chrome;
  };

  return { keepBoards, askToCloseWindow, openWindowNow, newWindow, newPrivateWindow };
}
