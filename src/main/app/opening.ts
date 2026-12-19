// Opening things: a tab for an address (in the page's own space), a home's page, a favorite or a bookmark made from a
// tab, a saved arrangement or folder, a layout; pasting into a terminal, and a path a terminal or a conversation named.

import path from 'node:path';
import { shell } from 'electron';
import type { WebItem, Favorite, Bookmark, LayoutKind, SceneSlot, Split, SavedFolder, TabGroup, TerminalItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { Home } from '../../shared/home.ts';
import type { Question, About } from '../../shared/ask.ts';
import type { TaskManager } from '../tasks.ts';
import { stat } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import type { AgentDriver } from '../agent/driver.ts';
import { driverOf, type AgentThread } from '../../shared/agent.ts';
import { realpathSync } from 'node:fs';
import { type Tree, leaves, mapLeaves, countLeaves } from '../../shared/layout.ts';
import { decideNavigation } from '../policy.ts';
import type { PtyManager } from '../pty.ts';
import { launchable } from '../../shared/launchable.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';

/** What opening needs from bootstrap. */
export interface OpeningDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  readonly agentDrivers: Partial<Record<AgentThread['driver'], AgentDriver>>;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
}

/**
 * How tabs, favorites, arrangements and paths are opened.
 */
export function createOpening(deps: OpeningDeps) {
  const { settings, state, send, confirmed } = deps;
  /**
   * A new tab for an address. One that a page's own menu asked for (a link, an image, a
   * selection) opens in that page's space, not in the open one: a tab that stands in a window of
   * its own may belong to a private space while the main window shows another.
   */
  const openInNewTab = (url: string, background: boolean, fromItemId?: string): WebItem | null => {
    if (decideNavigation(url).action !== 'allow') return null;
    const spaceId = fromItemId ? state.spaceOfItem(fromItemId)?.id : undefined;
    const item = state.createWebItem('', { background, ...(spaceId ? { spaceId } : {}) });
    deps.tabs.navigate(item.id, url);
    return item;
  };

  /**
   * The tab of a favorite or a bookmark (shared/home.ts): the one that belongs to it, else a tab
   * of the list that shows the very page (it belongs there from now on), else a new one. It is
   * shown at the tile or the bookmark's row, not among the tabs. Pressed again while its tab is
   * in front and has gone elsewhere, it brings its own page back, as a pinned tab's row does.
   */
  const openAtHome = (home: Home, url: string, background: boolean): string => {
    const kept = state.liveItemOf(home);
    if (kept) {
      if (background) return kept.id;
      if (kept.kind === 'web' && state.getActiveItem()?.id === kept.id && kept.url !== url && !kept.loading) deps.tabs.navigate(kept.id, url);
      else state.activateItem(kept.id);
      return kept.id;
    }
    // A tab of the list that shows the very page and stands alone (`keepItem` says no to one that is pinned, in a
    // folder or in a split: that one stays where it is).
    for (const itemId of state.getActiveSpace().itemIds) {
      const free = state.getItem(itemId);
      if (free?.kind !== 'web' || free.url !== url || free.favoriteId !== null || free.bookmarkId !== null) continue;
      if (!state.keepItem(free.id, home)) continue;
      if (!background) state.activateItem(free.id);
      return free.id;
    }
    const item = state.createWebItem('', { background });
    state.keepItem(item.id, home);
    deps.tabs.navigate(item.id, url);
    return item.id;
  };

  /**
   * A page that is open is put into Favorites: its tab belongs to the tile from then on. Not a
   * tab that belongs somewhere already (a bookmark's tab that is also made a favorite stays at
   * its bookmark: saving a page a second time does not move what is open).
   */
  const favoriteTab = (item: WebItem): Favorite => {
    const favorite = state.addFavorite(item.url, item.title, item.favicon);
    const now = state.getItem(item.id);
    if (now?.kind === 'web' && now.favoriteId === null && now.bookmarkId === null) state.keepItem(item.id, { favoriteId: favorite.id });
    return favorite;
  };

  /** The same for a bookmark. */
  const bookmarkTab = (item: WebItem, folder: string | null = null, beforeId?: string): Bookmark => {
    const bookmark = state.addBookmark(item.url, item.title, item.favicon, folder, beforeId);
    const now = state.getItem(item.id);
    if (now?.kind === 'web' && now.favoriteId === null && now.bookmarkId === null) state.keepItem(item.id, { bookmarkId: bookmark.id });
    return bookmark;
  };

  /** A favorite's page is shown at its tile; a split or a folder is shown as the open one it is bound to. */
  const openFavorite = (favoriteId: string, background: boolean): string | null => {
    const favorite = state.getFavorite(favoriteId);
    if (!favorite) return null;
    if (favorite.split) {
      // The split it is bound to is shown as it is, with its sessions; only when there is none is one made.
      const live = state.liveSplitOf(favorite.id);
      if (live) {
        if (!background) state.activateSplit(live.id);
        return live.itemIds[0] ?? null;
      }
      const made = openArrangement(favorite.split.root, favorite.split.name);
      if (made) state.bindSplit(made.id, favorite.id);
      return made?.itemIds[0] ?? state.getActiveItem()?.id ?? null;
    }
    if (favorite.folder) {
      const live = state.liveGroupOf(favorite.id);
      if (live) {
        if (live.collapsed) state.toggleGroup(live.id);
        const first = state.groupItemIds(live.id)[0];
        if (first && !background) state.activateItem(first);
        return first ?? state.getActiveItem()?.id ?? null;
      }
      const group = openSavedFolder(favorite.folder);
      state.bindGroup(group.id, favorite.id);
      return state.groupItemIds(group.id)[0] ?? state.getActiveItem()?.id ?? null;
    }
    if (decideNavigation(favorite.url).action !== 'allow') return null;
    return openAtHome({ favoriteId: favorite.id }, favorite.url, background);
  };

  const toggleFavoriteForActive = (): void => {
    const active = state.getActiveItem();
    if (active?.kind !== 'web' || !active.url) return;
    const existing = state.findFavoriteByUrl(active.url);
    if (existing) state.removeFavorite(existing.id);
    else favoriteTab(active);
  };

  /** Presets re-tile the active split's own panes first; without a split they take the active tab and its neighbours. */
  const setLayout = (kind: LayoutKind): void => {
    if (!state.setLayout(kind, state.getActiveSpace().layout?.itemIds ?? []) && kind !== 'single') {
      send('ui:command', { command: 'focus-content' });
    }
  };

  /** A new tab (behind the one in front) for a saved slot: a page, a terminal in its folder, a board on its file. */
  const openSlot = (slot: SceneSlot): string => {
    if (slot.kind === 'web') {
      const item = state.createWebItem('', { background: true });
      if (slot.url) deps.tabs.navigate(item.id, slot.url);
      return item.id;
    }
    if (slot.kind === 'terminal') return deps.createTerminal('shell', { cwd: slot.cwd, title: slot.title }).id;
    if (slot.kind === 'agent') {
      // A conversation is not kept with a scene: a new one with the same agent in the same folder, as a task of its own.
      const preset = settings.presets().find((p) => p.id === slot.presetId);
      const native = preset ? driverOf(preset) : null;
      if (!preset || !native || !deps.agentDrivers[native] || !slot.cwd) return deps.createTerminal('shell', { cwd: slot.cwd || undefined, title: slot.title }).id;
      const thread = deps.agents.create({ presetId: preset.id, cwd: slot.cwd, title: slot.title });
      const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: preset.id, cwd: slot.cwd }, { background: true });
      void deps.tasks.wrap({ presetId: preset.id, cwd: slot.cwd, title: thread.title, threadId: thread.id, tabId: tab.id }).catch((err: unknown) => console.warn('[tasks] could not keep a conversation as a task:', err));
      return tab.id;
    }
    return state.createBoardItem({ path: slot.path, title: slot.title }, { background: true }).id;
  };

  /**
   * Re-creates a saved split (or a migrated scene) as a split of the active space; items already
   * open are reused. Returns the split (null when what was saved comes to less than two panes).
   */
  const openArrangement = (saved: Tree<SceneSlot>, name: string): Split | null => {
    const space = state.getActiveSpace();
    const used = new Set<string>();
    const slots = leaves(saved);
    const itemIds = slots.map((slot) => {
      const existing = space.itemIds
        .map((itemId) => state.getItem(itemId))
        .find((item): item is NonNullable<typeof item> => {
          if (!item || used.has(item.id)) return false;
          if (slot.kind === 'web') return item.kind === 'web' && item.url === slot.url;
          if (slot.kind === 'board') return item.kind === 'board' && item.path === slot.path;
          if (slot.kind === 'agent') return item.kind === 'agent' && item.cwd === slot.cwd && item.presetId === slot.presetId;
          return item.kind === 'terminal' && item.cwd === slot.cwd && item.presetId === slot.presetId;
        });
      const itemId = existing?.id ?? openSlot(slot);
      used.add(itemId);
      return itemId;
    });
    let index = 0;
    const root = mapLeaves(saved, () => itemIds[index++] ?? itemIds[0]!);
    if (itemIds.length === 0) return null;
    if (countLeaves(root) < 2) {
      state.activateItem(itemIds[0]!);
      return null;
    }
    return state.createSplitFromTree(root, name);
  };

  /** A saved folder as a folder of tabs in the active space: its tabs are opened anew, its splits made again, in their order. */
  const openSavedFolder = (saved: SavedFolder): TabGroup => {
    // A project's folder opens as that project's folder again (the space's own, when it has one).
    const group = saved.root ? state.projectGroup(saved.root, saved.name) : state.createEmptyGroup(saved.name);
    let first: string | null = null;
    for (const member of saved.members) {
      if (member.kind === 'tab') {
        const itemId = openSlot(member.slot);
        state.addToGroup(itemId, group.id);
        first ??= itemId;
      } else {
        // A split's panes are made here too, not taken from tabs that happen to show the same pages elsewhere.
        const ids = leaves(member.split.root).map(openSlot);
        let index = 0;
        const root = mapLeaves(member.split.root, () => ids[index++]!);
        const split = countLeaves(root) >= 2 ? state.createSplitFromTree(root, member.split.name) : null;
        if (split) state.addToGroup(split.id, group.id);
        else for (const itemId of ids) state.addToGroup(itemId, group.id);
        first ??= ids[0] ?? null;
      }
    }
    if (first) state.activateItem(first);
    return group;
  };

  const pasteTargets = (): Array<{ sessionId: string; title: string }> => {
    const space = state.getActiveSpace();
    const shown = space.layout?.itemIds ?? [];
    return space.itemIds
      .map((itemId) => state.getItem(itemId))
      .filter((item): item is TerminalItem => item?.kind === 'terminal' && item.sessionId !== '')
      .sort((a, b) => Number(shown.includes(b.id)) - Number(shown.includes(a.id)))
      .map((item) => ({ sessionId: item.sessionId, title: item.title }));
  };

  /**
   * Explicit user gesture only (context menu): control characters other than tab/newline are
   * dropped. A selection can hold lines the page did not show; a program that does not take
   * pastes as pastes (bracketed paste off: an old bash, a REPL, a shell over ssh) would run each
   * of them as it arrives, so several lines are asked about first.
   */
  const pasteToTerminal = (sessionId: string, text: string, run = false): void => {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u009b]/g, '');
    if (clean.length === 0 || clean.length > 100_000) return;
    const lines = clean.split('\n').length;
    if (lines === 1 || deps.pty.takesPastes(sessionId)) {
      send('term:paste', { sessionId, text: clean, ...(run ? { run: true } : {}) });
      return;
    }
    // Asked over the terminal's pane. The keyboard starts on Cancel: a stray Enter runs nothing.
    const terminal = state.getActiveSpace().itemIds.map((itemId) => state.getItem(itemId)).find((item) => item?.kind === 'terminal' && item.sessionId === sessionId);
    void confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'terminal',
        title: [run ? `Run ${lines} lines in the terminal?` : `Paste ${lines} lines into the terminal?`],
        detail: [run ? 'The lines come from an answer. The program in this terminal runs each line as it arrives, and Return follows the last.' : 'The text was selected on a web page. The program in this terminal runs each line as it arrives.'],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'paste', label: run ? `Run ${lines} Lines` : `Paste ${lines} Lines`, role: 'go' },
        ],
        start: 'out',
      },
      terminal ? { at: 'pane', itemId: terminal.id } : { at: 'window' },
    ).then((yes) => {
      if (yes) send('term:paste', { sessionId, text: clean, ...(run ? { run: true } : {}) });
    });
  };

  /** A path ⌘-clicked in a terminal: the file, in the app the system has for it, read from the session's folder. */
  const openPathFromTerminal = (sessionId: string, rawPath: string): Promise<void> => {
    const session = deps.pty.get(sessionId);
    return session ? openPathFrom(session.cwd, rawPath) : Promise.resolve();
  };
  /**
   * Opens a path named from a folder (a terminal's, a conversation's, a project's) in the app the system has for it: the
   * user's editor for a file, Finder for a folder. A trailing line number (`file.ts:42`) is dropped, since the system's
   * open has no place for it. A missing path is refused in words, and one the system would run is shown in its folder.
   */
  const openPathFrom = async (cwd: string, rawPath: string): Promise<void> => {
    const cleaned = rawPath.replace(/:\d+(:\d+)?$/, '');
    const absolute = path.isAbsolute(cleaned) ? path.normalize(cleaned) : path.resolve(cwd, cleaned);
    const found = await stat(absolute).catch(() => null);
    if (!found) throw new Error(`${cleaned} is not there`);
    // The path is text an agent or a program wrote: what the system would run when it is opened (an app, a script, an
    // installer, a file marked executable; shared/launchable.ts) is shown in its folder instead, and the user is told.
    // Named by where it leads (a link called notes.txt may lead to an app).
    const reveal = launchable(path.basename(realpathSync(absolute)), { directory: found.isDirectory(), executable: process.platform !== 'win32' && found.isFile() && (found.mode & 0o111) !== 0 });
    if (reveal) send('toast', { message: `${path.basename(absolute)} runs as a program: it is shown in its folder, not opened` });
    if (reveal) return shell.showItemInFolder(absolute);
    const problem = await shell.openPath(absolute);
    if (problem) throw new Error(problem);
  };

  return {
    openInNewTab, openAtHome, favoriteTab, bookmarkTab, openFavorite, toggleFavoriteForActive, setLayout, openArrangement, openSavedFolder,
    pasteTargets, pasteToTerminal, openPathFromTerminal, openPathFrom,
  };
}
