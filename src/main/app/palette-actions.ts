// The command palette's side in main: showing it (and what it waits for while hidden), and what each of its results
// does when chosen.

import { clipboard } from 'electron';
import type { PaletteMode, PaletteAction, EventChannel, EventPayloads, WebItem, Favorite, Bookmark, SavedSlot, Split, TabGroup, TerminalItem, ThemeSetting, UiCommand } from '../../shared/ipc.ts';
import { searchUrl } from '../../shared/url.ts';
import { typedPath } from '../../shared/local-pages.ts';
import type { PageMarks } from '../page-marks.ts';
import type { HistoryStore } from '../history.ts';
import { findWord } from '../../shared/agent.ts';
import type { Tree, LayoutKind } from '../../shared/layout.ts';
import { markdownLink, itemTitle } from '../../shared/items.ts';
import { generatePassword } from '../passwords.ts';
import type { SecretClipboard } from '../secret-clipboard.ts';
import { decideNavigation } from '../policy.ts';
import type { SettingsStore } from '../settings.ts';
import { CLOSED_SPLIT_PREFIX, type AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { ChromeWindow, WindowSet } from '../window-set.ts';
import type { FileOpening } from './local-files.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** What the palette's actions need from bootstrap. */
interface PaletteActionDeps {
  readonly settings: SettingsStore;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly asker: AppAsker;
  readonly paletteDrafts: Map<string, string>;
  readonly fileOpening: (typed: string) => Promise<FileOpening | null>;
  readonly openPathFrom: (cwd: string, rawPath: string) => Promise<void>;
  readonly openUrl: (input: string, itemId: string | undefined, background: boolean) => string;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly favoriteTab: (item: WebItem) => Favorite;
  readonly bookmarkTab: (item: WebItem, folder?: string | null, beforeId?: string) => Bookmark;
  readonly openFavorite: (favoriteId: string, background: boolean) => string | null;
  readonly setLayout: (kind: LayoutKind) => void;
  readonly openArrangement: (saved: Tree<SavedSlot>, name: string) => Split | null;
  readonly agentTarget: (itemId: string) => { threadId: string; title: string } | null;
  readonly pageMarks: PageMarks;
  readonly tabs: TabManager;
  readonly savePdf: (itemId: string) => Promise<string | null>;
  readonly capturePageToFile: (itemId: string) => Promise<string | null>;
  readonly overlay: { show: (query: string, mode: PaletteMode, draft?: boolean) => void; hide: () => void; isVisible: () => boolean; showing: (mode: PaletteMode) => boolean };
  readonly secrets: SecretClipboard;
  readonly copiedNote: string;
  readonly fillPassword: (itemId: string, id?: string) => Promise<boolean>;
  readonly savePasswordFromPage: (itemId: string) => Promise<void>;
  /** A host's conversation in front, taken into Mozel's list if it does not stand there (main/app/host-list.ts). */
  readonly showHosted: (threadId: string) => Promise<string | null>;
  readonly newTerminalHere: (cwd?: string, into?: TabGroup) => TerminalItem;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly tidyActiveSplit: () => void;
  readonly openExternalTab: (itemId: string) => void;
  readonly togglePictureInPicture: (itemId: string) => Promise<boolean>;
  readonly setTheme: (theme: ThemeSetting) => Promise<void>;
  readonly uiCommand: (command: UiCommand) => void;
  readonly showLens: (lens: "project" | "all") => void;
  readonly splitRight: () => void;
  readonly settleSplitAsk: (asked: { itemId: string }) => void;
  readonly splitAsk: { itemId: string; chosen: boolean } | null;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly settleItem: (itemId: string) => boolean;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
  readonly openBookmark: (id: string, background: boolean) => Promise<void>;
  readonly createBoard: () => Promise<string>;
  readonly runOwnScript: (itemId: string, scriptId: string) => void;
  readonly newChat: (title?: string) => string;
  readonly beginChat: (itemId: string, words: string) => Promise<void>;
  readonly openPageChat: (itemId: string, keys: boolean) => Promise<void>;
  readonly newWindow: () => ChromeWindow<WindowParts>;
  readonly newPrivateWindow: () => ChromeWindow<WindowParts>;
}

/**
 * Shows the palette and runs what is chosen in it.
 */
export function createPaletteActions(deps: PaletteActionDeps) {
  const {
    settings, history, state, windows, cur, send, asker, paletteDrafts, openInNewTab, favoriteTab, bookmarkTab, openFavorite, setLayout, openArrangement,
    agentTarget, pageMarks, tabs, savePdf, capturePageToFile, overlay, secrets, copiedNote, fillPassword, savePasswordFromPage, showHosted,
    newTerminalHere, createTerminal, tidyActiveSplit, openExternalTab, togglePictureInPicture, setTheme, uiCommand, showLens, splitRight,
    settleSplitAsk,
  } = deps;
  const showPalette = (mode: PaletteMode, query?: string): void => {
    if (asker.holding()) {
      paletteWaitsFor(query === undefined ? { mode } : { mode, query });
      return;
    }
    const active = state.getActiveItem();
    // ⌘T opens on the text it was left with in this space, when nothing was run from it and Escape did not put it away.
    const draft = query === undefined && mode === 'new' ? paletteDrafts.get(state.getActiveSpace().id) : undefined;
    const prefill = query ?? draft ?? (mode === 'current' && active?.kind === 'web' ? (state.fileOfPage(active.url) ?? active.url) : '');
    overlay.show(prefill, mode, draft !== undefined);
  };
  /** The palette waits for a question that holds the window in use (the Asker shows it again once it is answered). */
  const paletteWaitsFor = (wait: { mode: PaletteMode; query?: string }): void => {
    const chrome = cur();
    if (chrome) chrome.paletteWaits = wait;
  };

  /** One entry of Recently Closed (the palette's, the menu bar's): a split comes back as a split. */
  const reopenClosedEntry = (id: string): void => {
    if (id.startsWith(CLOSED_SPLIT_PREFIX)) {
      const saved = state.takeClosedSplit(id.slice(CLOSED_SPLIT_PREFIX.length));
      if (saved) openArrangement(saved.root, saved.name);
    } else state.reopenClosedById(id);
  };
  /** Reopen Closed Tab: what was closed last, a split whole. */
  const reopenLast = (): void => {
    const [last] = state.listClosed();
    if (last) reopenClosedEntry(last.itemId);
  };

  /** An address is shown in this tab (⌘L, the pane ⌘D opened), or in a new one where what is typed lands. */
  const showAddress = (url: string, into: string | null): void => {
    if (into !== null && state.getItem(into)?.kind === 'web') tabs.navigate(into, url);
    else {
      const project = state.landingProject();
      const item = openInNewTab(url, false);
      if (item) state.landByMode(item.id, project);
    }
    tabs.focusActive();
  };
  const said = (error: unknown): void => send('toast', { message: error instanceof Error ? error.message : String(error) });
  /**
   * A file or folder of this Mac. The disk is asked while the palette is still up: with nothing there it stays, its text
   * to be corrected, and a toast says why. What another app or Finder opens leaves the tabs as they were (and the empty
   * pane ⌘D made goes again).
   */
  const openPlace = async (typed: string, mode: PaletteMode): Promise<void> => {
    const here = state.windowHere();
    const front = state.getActiveItem();
    const into = mode === 'current' && front?.kind === 'web' ? front.id : null;
    const opening = await deps.fileOpening(typed);
    if (opening === null) return;
    windows.within(here, () => {
      const asked = 'address' in opening ? deps.splitAsk : null;
      if (asked) asked.chosen = true;
      overlay.hide();
      if ('address' in opening) showAddress(opening.address, into);
      else void deps.openPathFrom('/', opening.elsewhere).catch(said);
      if (asked) settleSplitAsk(asked);
    });
  };

  const runPaletteAction = (action: PaletteAction, mode: PaletteMode): void => {
    if (action.kind === 'url' && typedPath(action.url) !== null) return void openPlace(action.url, mode).catch(said);
    // The pane ⌘D opened waits for this choice: it is made (so the hide below does not take the pane away).
    const asked = deps.splitAsk;
    if (asked) asked.chosen = true;
    overlay.hide();
    try {
      runChosen(action, mode);
    } finally {
      if (asked) settleSplitAsk(asked);
    }
  };
  const runChosen = (action: PaletteAction, mode: PaletteMode): void => {
    const active = state.getActiveItem();
    const openUrlByMode = (url: string) => {
      const into = mode === 'current' && active?.kind === 'web' ? active.id : null;
      if (decideNavigation(url).action === 'allow') return showAddress(url, into);
      // Another app's address is asked about and one that no tab opens is refused in words, as from Paste and Go.
      try {
        deps.openUrl(url, into ?? undefined, false);
      } catch (error) {
        said(error);
      }
    };
    switch (action.kind) {
      case 'url':
        openUrlByMode(action.url);
        break;
      case 'search':
        openUrlByMode(searchUrl(action.query, settings.get().searchTemplate));
        break;
      case 'copy':
        void clipboard.writeText(action.text);
        send('toast', { message: `Copied ${action.text}` });
        break;
      case 'item':
        state.activateItem(action.itemId);
        tabs.focusActive();
        break;
      case 'said':
        // The conversation comes to the front where that was said, with Find on the longest of the words.
        state.activateItem(action.itemId);
        send('find:show', { itemId: action.itemId, text: findWord(action.query), entry: action.entry });
        break;
      case 'settled': {
        // A settled conversation comes back among the tabs first, then the same.
        void deps.bringBack(action.threadId).then((itemId) => {
          if (itemId) send('find:show', { itemId, text: findWord(action.query), entry: action.entry });
        });
        break;
      }
      case 't3-said': {
        // A thread of T3's: its row, made where it did not stand in Mozel, then Find on the words.
        void showHosted(action.threadId).then((itemId) => {
          if (itemId) send('find:show', { itemId, text: findWord(action.query), entry: '' });
        });
        break;
      }
      case 'script':
        deps.runOwnScript(action.itemId, action.scriptId);
        break;
      case 'ask':
        // A new quick chat, begun with the words: its tab on the left, begun at once; said where it failed.
        cur()?.main.focusChrome();
        {
          const chat = deps.newChat(action.words.slice(0, 80));
          void deps.beginChat(chat, action.words).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
        }
        break;
      case 'reopen':
        reopenClosedEntry(action.itemId);
        break;
      case 'split':
        state.activateSplit(action.splitId);
        tabs.focusActive();
        break;
      case 'bookmark':
        void deps.openBookmark(action.bookmarkId, false);
        break;
      case 'favorite':
        openFavorite(action.favoriteId, false);
        tabs.focusActive();
        break;
      case 'command':
        switch (action.command) {
          case 'new-terminal':
            newTerminalHere();
            break;
          case 'new-quick-chat':
            uiCommand('new-quick-chat');
            break;
          case 'new-project':
            uiCommand('new-project');
            break;
          case 'new-agent':
            uiCommand('new-agent');
            break;
          case 'new-board':
            void deps.createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` }));
            break;
          case 'new-agent-claude':
            createTerminal('claude');
            break;
          case 'agents':
            uiCommand('toggle-agents');
            break;
          case 'wall':
            uiCommand('toggle-wall');
            break;
          case 'score':
            uiCommand('toggle-score');
            break;
          case 'tasks':
            uiCommand('toggle-tasks');
            break;
          case 'task-review':
            uiCommand('toggle-review');
            break;
          case 'settle':
            if (active?.kind === 'agent') deps.settleItem(active.id);
            else send('toast', { message: 'Only a conversation with an agent can be archived' });
            break;
          case 'reply':
            uiCommand('reply-next');
            break;
          case 'reply-read':
            uiCommand('reply-read');
            break;
          case 'history':
            uiCommand('toggle-history');
            break;
          case 'bookmarks':
            uiCommand('toggle-bookmarks');
            break;
          case 'settings':
            uiCommand('toggle-settings');
            break;
          case 'toggle-sidebar':
            uiCommand('toggle-sidebar');
            break;
          case 'toggle-focus-mode':
            uiCommand('toggle-focus-mode');
            break;
          case 'split-right':
            splitRight();
            break;
          case 'lens-project':
            showLens('project');
            break;
          case 'lens-all':
            showLens('all');
            break;
          case 'layout-single':
          case 'layout-columns':
          case 'layout-rows':
          case 'layout-triple':
          case 'layout-grid':
            setLayout(action.command.slice('layout-'.length) as LayoutKind);
            break;
          case 'layout-tidy':
            tidyActiveSplit();
            break;
          case 'reopen-closed':
            reopenLast();
            break;
          case 'tab-close':
            if (active) void deps.askToClose(active.id);
            break;
          case 'tab-pin':
            if (active) state.pinItem(active.id, !(active.kind === 'agent' ? active.pinned : state.isPinned(active.id)));
            break;
          case 'tab-mute':
            if (active?.kind === 'web') tabs.setMuted(active.id, !active.muted);
            break;
          case 'tab-duplicate':
            if (active?.kind === 'web') openInNewTab(active.url, true);
            break;
          case 'tab-favorite':
            if (active?.kind === 'web') {
              const favorite = state.findFavoriteByUrl(active.url);
              if (favorite) state.removeFavorite(favorite.id);
              else favoriteTab(active);
            }
            break;
          case 'tab-reload':
            if (active?.kind === 'web') tabs.reload(active.id);
            break;
          case 'tab-copy-url':
            if (active?.kind === 'web') void clipboard.writeText(state.addressOutside(active.url));
            break;
          case 'tab-copy-markdown':
            if (active?.kind === 'web' && active.url) {
              void clipboard.writeText(markdownLink(itemTitle(active), state.addressOutside(active.url)));
              send('toast', { message: 'Copied as Markdown' });
            }
            break;
          case 'tab-open-external':
            if (active?.kind === 'web') openExternalTab(active.id);
            break;
          case 'tab-reader':
            if (active?.kind === 'web') uiCommand('toggle-reader');
            break;
          case 'tab-chat':
            // Chosen from the palette by a key: the panel's field takes the keyboard, with no motion.
            if (active?.kind === 'web') void deps.openPageChat(active.id, true);
            break;
          case 'tab-mark':
            if (active?.kind === 'web') pageMarks.toggle(active.id, agentTarget(active.id));
            break;
          case 'tab-pip':
            if (active?.kind === 'web') void togglePictureInPicture(active.id);
            break;
          case 'tab-pdf':
            if (active?.kind === 'web') void savePdf(active.id);
            break;
          case 'tab-capture':
            if (active?.kind === 'web') void capturePageToFile(active.id);
            break;
          case 'tab-popout':
            if (active?.kind === 'web') {
              if (tabs.isPoppedOut(active.id)) tabs.popin(active.id);
              else tabs.popout(active.id);
            }
            break;
          case 'tab-fill-password':
            if (active?.kind === 'web') void fillPassword(active.id);
            break;
          case 'tab-bookmark':
            if (active?.kind === 'web' && active.url) {
              bookmarkTab(active);
              send('toast', { message: 'Bookmarked' });
            }
            break;
          case 'tab-save-password':
            if (active) void savePasswordFromPage(active.id);
            else send('toast', { message: 'Open the page with the login form first' });
            break;
          case 'generate-password':
            void secrets.copy(generatePassword()).then(() => send('toast', { message: copiedNote }));
            break;
          case 'new-space':
            state.createSpace();
            break;
          case 'new-space-tab':
            state.createSpace();
            showPalette('new');
            break;
          case 'new-private-space':
            state.createSpace(undefined, true);
            break;
          case 'new-window':
            deps.newWindow();
            break;
          case 'new-private-window':
            deps.newPrivateWindow();
            break;
          case 'space-colour':
            send('ui:space-colour', { spaceId: state.getActiveSpace().id });
            break;
          case 'theme-system':
            void setTheme('system');
            break;
          case 'theme-light':
            void setTheme('light');
            break;
          case 'theme-dark':
            void setTheme('dark');
            break;
          case 'clear-history':
            history.clear();
            break;
        }
        break;
    }
  };

  return { showPalette, reopenClosedEntry, reopenLast, runPaletteAction };
}
