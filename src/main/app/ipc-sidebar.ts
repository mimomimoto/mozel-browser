// IPC handlers of the sidebars' rows: folders of tabs, splits, trays, archived projects and conversations, spaces and
// the sidebar's own menu, the right sidebar's pinned rows, a tab's own (open, close, move, rename, its menus), pages
// closed together, the notifications, the archive, reader view, a tab's preview, and a terminal's menus.

import path from 'node:path';
import { type MenuItemConstructorOptions, nativeImage, Menu, type BaseWindow } from 'electron';
import type { Split, SectionName, AgentItem, TerminalItem, BoardItem, TerminalMenuAction, EventChannel, EventPayloads, TabGroup, UiCommand, PaletteMode, ArchiveArea } from '../../shared/ipc.ts';
import { searchHome, resolveAddressInput } from '../../shared/url.ts';
import type { OrderMenu } from '../../shared/right-order.ts';
import type { HistoryStore } from '../history.ts';
import type { IpcRouter } from '../ipc.ts';
import { extractArticle } from '../reader.ts';
import type { Notifier } from '../notify.ts';
import type { TaskManager } from '../tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { agentEnvironment } from '../agent/shell-env.ts';
import type { SideWindows } from '../conversation-window.ts';
import { type ArrangePattern, arrangePatternsFor, arrangedAs } from '../../shared/layout.ts';
import { viewOf, laidAlong, terminalsOf, MAX_TERMINAL_PANES, focusedPane, paneOfSession, type PaneSide, type ShellsAs } from '../../shared/term-panes.ts';
import type { Blocker } from '../blocker.ts';
import type { RequestPath } from '../request-path.ts';
import { decideNavigation } from '../policy.ts';
import { askOnce, type OnceAgent } from '../agent/once.ts';
import { commandPrompt, COMMAND_SHAPE, commandFrom } from '../../shared/term-command.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet } from '../window-set.ts';
import { HOST_INFO, type AgentHostId } from '../../shared/agent-hosts.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import type { WindowParts } from './types.ts';

/** What these handlers need from bootstrap. */
interface SidebarHandlerDeps {
  readonly settings: SettingsStore;
  readonly uiScale: () => number;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly renameT3: (threadId: string, title: string) => boolean;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly blocker: Blocker;
  readonly requestPath: RequestPath;
  readonly agentTarget: (itemId: string) => { threadId: string; title: string } | null;
  readonly tabs: TabManager;
  readonly sideWindows: SideWindows;
  readonly pty: PtyManager;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly onceAgentFor: (title: string, root?: string | null) => OnceAgent & { by: string; name: string };
  readonly badgeSenders: Set<number>;
  readonly notifier: Notifier;
  readonly projectFolder: (groupId: string | undefined) => TabGroup | undefined;
  readonly newTerminalHere: (cwd?: string, into?: TabGroup) => TerminalItem;
  readonly openSession: (sessionId: string) => TerminalItem;
  readonly uiCommand: (command: UiCommand) => void;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly splitTerminal: (itemId: string, paneId: string | null, side: PaneSide) => Promise<string | null>;
  readonly addShell: (itemId: string) => Promise<string | null>;
  readonly showShells: (itemId: string, view: ShellsAs) => void;
  readonly closeTerminalPane: (itemId: string, paneId: string) => Promise<boolean>;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
  readonly forgetThread: (threadId: string) => void;
  readonly nameOfProject: (root: string) => string;
  readonly keepTrays: (root?: string) => number;
  readonly archiveProject: (root: string, section: ProjectSection) => void;
  readonly unarchiveProject: (root: string, section: ProjectSection, all?: boolean) => void;
  readonly removeArchivedProject: (root: string, section: ProjectSection, all?: boolean) => void;
  readonly archiveArea: () => ArchiveArea;
  readonly askToCloseAll: (itemIds: readonly string[]) => Promise<void>;
  readonly openUrl: (input: string, itemId: string | undefined, background: boolean) => string;
  readonly removeSpace: (spaceId: string, evenLast?: boolean) => void;
  readonly hostOfRoot: (root: string) => AgentHostId | null;
  readonly openPinboardEntry: (id: string) => Promise<void>;
  readonly showPinboardMenu: (id: string) => void;
  readonly showItemMenu: (itemId: string, order?: OrderMenu) => void;
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  readonly createBoard: () => Promise<string>;
}

/**
 * Registers the sidebars' handlers; returns the helpers the menu and other handlers share.
 */
export function registerSidebarHandlers(deps: SidebarHandlerDeps) {
  const {
    settings, uiScale, history, state, windows, send, inWindow, openDialog, blocker, requestPath, agentTarget, tabs,     sideWindows, pty, agents, tasks, onceAgentFor, badgeSenders, notifier, projectFolder, newTerminalHere, openSession, uiCommand, showPalette,
    splitTerminal, addShell, showShells, closeTerminalPane, askToClose, bringBack, forgetThread, nameOfProject, keepTrays,
    archiveProject, unarchiveProject, removeArchivedProject, archiveArea, askToCloseAll, openUrl, removeSpace, hostOfRoot, openPinboardEntry,
    showPinboardMenu, showItemMenu, router,
  } = deps;
  router.handle('group:create', ({ itemId, name }) => {
    const group = state.createGroup(itemId, name);
    if (!group) throw new Error('Unknown item');
    return { groupId: group.id };
  });
  router.handle('group:create-empty', ({ name }) => ({ groupId: state.createEmptyGroup(name).id }));

  // ----- splits as first-class entries ----------------------------------------------
  /** The patterns as the menus name them (the sidebar draws them instead). */
  const ARRANGE_NAMES: Record<ArrangePattern, string> = { columns: 'Columns', rows: 'Rows', grid: 'Grid', 'main-left': 'Main Pane on the Left', 'main-top': 'Main Pane on Top' };
  const closeSplit = async (splitId: string): Promise<void> => {
    const split = state.getSplit(splitId);
    if (!split) return;
    const closed = state.closingSplit(splitId);
    // Its tile keeps the arrangement as it was when it was closed.
    if (split.favoriteId) state.refreshFavorite(split.favoriteId, state.listSpaces().find((s) => s.splits.some((sp) => sp.id === splitId))?.id);
    await askToCloseAll([...split.itemIds]);
    closed?.();
  };
  const splitPoppedOut = (split: Split): boolean => split.itemIds.some((id) => tabs.isPoppedOut(id));
  router.handle('split:rename', ({ splitId, name }) => state.renameSplit(splitId, name));
  router.handle('split:activate', ({ splitId }) => {
    state.activateSplit(splitId);
  });
  router.handle('split:add', ({ splitId, itemId }) => {
    state.addToSplit(splitId, itemId);
  });
  router.handle('split:remove-item', ({ itemId }) => {
    state.removeFromSplit(itemId);
  });
  router.handle('split:dissolve', ({ splitId }) => state.dissolveSplit(splitId));
  router.handle('split:arrange', ({ splitId, pattern }) => {
    if (!state.arrangeSplit(splitId, pattern)) throw new Error('Nothing to arrange');
  });
  router.handle('split:close', ({ splitId }) => closeSplit(splitId));
  router.handle('split:popout', ({ splitId }) => {
    const split = state.getSplit(splitId);
    if (!split) return;
    if (tabs.popoutSplit(split) === 0) send('toast', { message: 'Only web panes can move to a window' });
  });
  router.handle('split:popin', ({ splitId }) => {
    const split = state.getSplit(splitId);
    for (const itemId of split?.itemIds ?? []) if (tabs.isPoppedOut(itemId)) tabs.popin(itemId);
  });
  router.handle('split:favorite', ({ splitId }) => {
    const done = state.favoriteSplit(splitId);
    if (!done) throw new Error('This split cannot be saved yet');
    send('toast', { message: done.updated ? 'Favorite updated' : 'Split added to Favorites' });
  });
  router.handle('group:favorite', ({ groupId }) => {
    const done = state.favoriteGroup(groupId);
    if (!done) throw new Error('Nothing in this folder can be a favorite yet');
    send('toast', { message: done.updated ? 'Favorite updated' : 'Folder added to Favorites' });
  });
  /**
   * Moved to Bookmarks, only the pages leave the list: a bookmark brings a page back as it was, not a terminal's running
   * program or a conversation's task (closing those would end the one and put the other away). What stays is left
   * open, in its folder.
   */
  const closeBookmarked = async (itemIds: readonly string[]): Promise<number> => {
    const pages = itemIds.filter((itemId) => state.getItem(itemId)?.kind === 'web');
    await askToCloseAll(pages);
    return itemIds.length - pages.length;
  };
  router.handle('split:bookmark', async ({ splitId, folder, beforeId, move }) => {
    const panes = [...(state.getSplit(splitId)?.itemIds ?? [])];
    if (!state.addSplitBookmark(splitId, folder ?? null, beforeId)) throw new Error('This split cannot be saved yet');
    const kept = move ? await closeBookmarked(panes) : 0;
    send('toast', { message: move ? `Split moved to Bookmarks${kept > 0 ? ` · ${kept} that ${kept === 1 ? 'is not a page stays' : 'are not pages stay'} open` : ''}` : 'Split bookmarked' });
  });
  /** Moves the user made by hand: a sent tab taken out of its tray is not moved again by a send. */
  const byHand = (itemIds: readonly string[], move: () => void): void => {
    const before = state.placesOf(itemIds);
    move();
    state.keptByHand(before);
  };
  /** The tabs a member stands for: a tab, or a split's panes. */
  const tabsOf = (memberId: string): string[] => [...(state.getSplit(memberId)?.itemIds ?? [memberId])];
  /** The project whose tray a folder is, if it is one: what a tray keeps holds at once for a page that lands there. */
  const trayOf = (groupId: string | null): string | undefined => state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId)?.tray;
  router.handle('list:drop', ({ kind, id, anchor, after, groupId, pinned, spaceId, beside }) => {
    byHand(kind === 'group' ? state.groupItemIds(id) : tabsOf(id), () => state.dropMember(kind, id, anchor, after, groupId, pinned, spaceId ?? null, beside ?? null));
    const tray = trayOf(groupId);
    if (tray !== undefined) keepTrays(tray);
  });
  router.handle('split:move-space', ({ splitId, spaceId }) => {
    state.moveSplitToSpace(splitId, spaceId);
  });
  /** A folder goes to another space; a tray joins the one its project has there. */
  const moveGroup = (groupId: string, spaceId: string): void => {
    const tray = trayOf(groupId);
    state.moveGroupToSpace(groupId, spaceId);
    if (tray !== undefined) keepTrays(tray);
  };
  router.handle('group:move-space', ({ groupId, spaceId }) => moveGroup(groupId, spaceId));
  /**
   * A folder of tabs becomes a bookmark folder of the same name (in the bookmark folder `into`): pages as
   * bookmarks, splits as saved splits. Returns the members that were saved; a terminal, an editor or an
   * empty tab cannot be a bookmark and is not among them.
   */
  const bookmarkGroup = (groupId: string, into: string | null = null, beforeId?: string | null): string[] => {
    const space = state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return [];
    // (A slash in its name begins no folder within a folder, as in every name a bookmark folder is given.)
    const folder = `${into ? `${into}/` : ''}${group.name.replace(/\//g, '∕')}`;
    const saved: string[] = [];
    let path: string | null = null;
    for (const memberId of state.groupMembers(groupId)) {
      const item = state.getItem(memberId);
      const made = state.getSplit(memberId) ? state.addSplitBookmark(memberId, folder) : item?.kind === 'web' && item.url ? state.addBookmark(item.url, item.title, item.favicon, folder) : null;
      if (!made) continue;
      saved.push(memberId);
      path = made.folder;
    }
    // Let go between two bookmarks, it stands there.
    if (beforeId !== undefined && path !== null) state.placeFolder(path, into, beforeId);
    return saved;
  };
  /** A folder whose last tab is gone goes with it; one that still holds something stays. */
  const dropFolderIfEmpty = (groupId: string): boolean => {
    if (state.groupItemIds(groupId).length > 0) return false;
    state.ungroup(groupId);
    return true;
  };
  router.handle('group:bookmark', async ({ groupId, into, beforeId, move }) => {
    const name = state.listSpaces().flatMap((s) => s.groups).find((g) => g.id === groupId)?.name ?? 'folder';
    const members = state.groupMembers(groupId);
    const saved = bookmarkGroup(groupId, into, beforeId);
    const kept = members.length - saved.length;
    if (move) {
      // Only what is now a bookmark leaves the list: a terminal or an editor in the folder stays open, in its folder.
      for (const memberId of saved) {
        const split = state.getSplit(memberId);
        await closeBookmarked(split ? [...split.itemIds] : [memberId]);
      }
      // (One that was empty before stays: nothing of it was moved.)
      if (saved.length > 0) dropFolderIfEmpty(groupId);
    }
    const what = saved.length === 0 ? 'Nothing to bookmark in this folder' : `${move ? 'Moved' : 'Bookmarked'} ${saved.length} into “${name}”`;
    send('toast', { message: kept > 0 && saved.length > 0 ? `${what} · ${kept} that cannot be a bookmark ${kept === 1 ? 'stays' : 'stay'}` : what });
    return { saved: saved.length, kept };
  });
  router.handle('split:context-menu', ({ splitId, x, y }) => {
    const split = state.getSplit(splitId);
    const space = state.listSpaces().find((s) => s.splits.some((sp) => sp.id === splitId));
    if (!split || !space) return;
    deps.popupAt(
      [
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'split', id: splitId }) },
        {
          label: 'Arrange Panes',
          submenu: arrangePatternsFor(split.itemIds.length).map(
            (pattern): MenuItemConstructorOptions => ({ label: ARRANGE_NAMES[pattern], type: 'radio', checked: arrangedAs(split.root) === pattern, click: () => void state.arrangeSplit(splitId, pattern) }),
          ),
        },
        { label: split.pinned ? 'Unpin Split' : 'Pin Split', click: () => state.pinSplit(splitId, !split.pinned) },
        // Its row has no head (one row of cells): what a head's button would do is here.
        { label: 'Unsplit', click: () => state.dissolveSplit(splitId) },
        splitPoppedOut(split)
          ? { label: 'Bring Split Back to This Window', click: () => split.itemIds.forEach((id) => tabs.isPoppedOut(id) && tabs.popin(id)) }
          : {
              label: 'Open Split in Its Own Window',
              enabled: split.itemIds.some((id) => state.getItem(id)?.kind === 'web'),
              click: () => {
                if (tabs.popoutSplit(split) === 0) send('toast', { message: 'Only web panes can move to a window' });
              },
            },
        { type: 'separator' },
        split.favoriteId && state.getFavorite(split.favoriteId)
          ? { label: 'Remove from Favorites', click: () => void state.removeFavorite(split.favoriteId!) }
          : { label: 'Add to Favorites', click: () => void state.favoriteSplit(splitId) },
        { label: 'Bookmark This Split', click: () => state.addSplitBookmark(splitId) },
        ...(state.listSpaces().length > 1
          ? [
              {
                label: 'Move to Space',
                submenu: state
                  .listSpaces()
                  .filter((s) => s.id !== space.id)
                  .map((s): MenuItemConstructorOptions => ({ label: s.name, click: () => state.moveSplitToSpace(splitId, s.id) })),
              },
            ]
          : []),
      ],
      x,
      y,
    );
  });
  router.handle('group:add', ({ itemId, groupId }) => {
    byHand(tabsOf(itemId), () => state.addToGroup(itemId, groupId));
    const tray = trayOf(groupId);
    if (tray !== undefined) keepTrays(tray);
  });
  // A drop on a project's tray that has no folder in that space yet: the tray is made and takes the tab, in one step.
  router.handle('tray:add', ({ itemId, root, spaceId }) => {
    if (!state.getSpace(spaceId)) return;
    byHand(tabsOf(itemId), () => state.addToGroup(itemId, state.trayFor(root, nameOfProject(root), spaceId).id));
    keepTrays(root);
  });
  router.handle('tray:fold-day', ({ groupId, key, folded }) => state.foldTrayDay(groupId, key, folded));
  // What a project's trays keep, set at a tray's ⚙: kept for the project (every space's tray of it), applied at once.
  router.handle('tray:keep', async ({ root, days, items }) => {
    const next = [...settings.get().trayKeep.filter((one) => one.root !== root), { root, days, items }];
    const saved = await settings.update({ trayKeep: next });
    send('settings:changed', saved);
    return { moved: keepTrays(root) };
  });
  router.handle('group:rename', ({ groupId, name }) => state.renameGroup(groupId, name));
  router.handle('group:toggle', ({ groupId, hostId }) => state.toggleGroup(groupId, hostId));
  router.handle('group:ungroup', ({ groupId }) => byHand(state.groupItemIds(groupId), () => state.ungroup(groupId)));
  // Each in the section its head or its row stands in.
  router.handle('project:archive', ({ groupId, hostId }) => {
    const root = state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId)?.root ?? null;
    if (root !== null) archiveProject(root, hostId ?? null);
  });
  router.handle('project:unarchive', ({ root, hostId, all }) => unarchiveProject(root, hostId ?? null, all === true));
  router.handle('project:remove', ({ root, hostId, all }) => removeArchivedProject(root, hostId ?? null, all === true));
  router.handle('archive:area', () => archiveArea());
  router.handle('archive:thread-unarchive', ({ threadId }) => bringBack(threadId).then(() => undefined));
  router.handle('archive:thread-forget', ({ threadId }) => forgetThread(threadId));
  // Closing a folder closes its tabs and takes the folder away, as closing a split does. A page
  // that refuses to close (it asked, the user stayed) keeps its folder.
  router.handle('group:close', async ({ groupId }) => {
    const group = state.listSpaces().flatMap((s) => s.groups).find((g) => g.id === groupId);
    if (!group) return;
    if (group.favoriteId) state.refreshFavorite(group.favoriteId, state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId))?.id);
    await askToCloseAll(state.groupItemIds(groupId));
    dropFolderIfEmpty(groupId);
  });
  router.handle('blocker:allow', async ({ host, allowed }) => {
    await blocker.setAllowed(host.toLowerCase(), allowed);
    await requestPath.changed();
  });
  router.handle('space:activate', ({ spaceId }) => {
    state.activateSpace(spaceId);
  });
  router.handle('space:rename', ({ spaceId, name, glyph }) => state.renameSpace(spaceId, name, glyph));
  router.handle('space:colour', ({ spaceId, colour }) => state.setColour(spaceId, colour));
  router.handle('space:icon', ({ spaceId, icon, glyph }) => state.setSpaceMark(spaceId, icon !== null ? { icon } : glyph !== null ? { glyph } : null));
  router.handle('space:lens', ({ spaceId, lens }) => state.setLens(spaceId, lens === null ? null : { kind: 'project', groupId: lens.groupId }));
  router.handle('space:order', ({ spaceId, order }) => state.setOrder(spaceId, order));
  router.handle('space:fold', ({ spaceId, section, folded }) => state.setFold(spaceId, section, folded));
  /**
   * The sidebar's menu of new things: a right-click on its room, its list or a rule, and a press on the + under the
   * list. In order: a tab (the palette, as ⌘T) and the search engine's own page; a terminal; a board; a quick chat; a
   * folder for tabs. A rule's own items come first: its fold, and for the bookmarks a folder of them. New Split (⌘D),
   * New Task (the desk) and Paste and Go live elsewhere. Each item carries an SF Symbol, as macOS's own menus
   * do.
   */
  const menuSymbol = (name: string): Pick<MenuItemConstructorOptions, 'icon'> => (process.platform === 'darwin' ? { icon: nativeImage.createMenuSymbol(name) } : {});
  router.handle('sidebar:menu', ({ x, y, section }) => {
    const space = state.getActiveSpace();
    const SECTION_SAYS: Record<SectionName, string> = { 'host:t3': `${HOST_INFO.t3.name}’s Projects`, 'host:orca': `${HOST_INFO.orca.name}’s Projects`, projects: 'Projects', trays: 'Project Trays', bookmarks: 'Bookmarks', pinned: 'Pinned Tabs', browsing: 'Other Tabs', 'host:orca:teams': `${HOST_INFO.orca.name}’s Bot Teams`, 'host:orca:bots': `${HOST_INFO.orca.name}’s Bots`, 'host:orca:agents': `${HOST_INFO.orca.name}’s Agents`, 'host:t3:agents': `${HOST_INFO.t3.name}’s Agents` };
    const own: MenuItemConstructorOptions[] = [];
    if (section) {
      const folded = space.folds.includes(section);
      own.push({ label: `${folded ? 'Unfold' : 'Fold'} ${SECTION_SAYS[section]}`, ...menuSymbol(folded ? 'chevron.down' : 'chevron.up'), click: () => state.setFold(space.id, section, !folded) });
      if (section === 'bookmarks') own.push({ label: 'New Bookmark Folder', ...menuSymbol('folder.badge.plus'), click: () => uiCommand('new-bookmark-folder') });
      own.push({ type: 'separator' });
    }
    deps.popupAt(
      [
        ...own,
        { label: 'New Tab', ...menuSymbol('plus.square.on.square'), click: () => showPalette('new') },
        { label: 'New Search Page', ...menuSymbol('magnifyingglass'), click: () => openUrl(searchHome(settings.get().searchTemplate), undefined, false) },
        { type: 'separator' },
        { label: 'New Terminal', ...menuSymbol('terminal'), click: () => void newTerminalHere() },
        { type: 'separator' },
        { label: 'New Board', ...menuSymbol('square.on.circle'), click: () => void deps.createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` })) },
        { type: 'separator' },
        { label: 'New Quick Chat', ...menuSymbol('bubble.left'), click: () => uiCommand('new-quick-chat') },
        { type: 'separator' },
        { label: 'New Folder', ...menuSymbol('folder.badge.plus'), click: () => send('ui:rename', { kind: 'group', id: state.createEmptyGroup().id }) },
      ],
      x,
      y,
    );
  });
  // The lens row's broom: main closes only what is an ordinary page of that space, each asked first as a close by hand is
  // (a page with unsaved changes may keep its tab), and keeps where they stood for Undo.
  router.handle('pages:close-ordinary', async ({ spaceId, itemIds }) => {
    const closing = state.beginClosingPages(spaceId, itemIds);
    if (!closing) return { closeId: null, count: 0 };
    const closed: string[] = [];
    for (const itemId of closing.ids) if (await askToClose(itemId)) closed.push(itemId);
    const count = state.endClosingPages(closing.id, closed);
    return { closeId: count > 0 ? closing.id : null, count };
  });
  router.handle('pages:bring-back', ({ closeId }) => ({ count: state.bringPagesBack(closeId) }));
  router.handle('attention:set', ({ count }, { sender }) => {
    const id = sender.id;
    // A window that closes no longer counts.
    if (!badgeSenders.has(id)) {
      badgeSenders.add(id);
      sender.once('destroyed', () => {
        badgeSenders.delete(id);
        notifier.setBadge(id, null);
      });
    }
    notifier.setBadge(id, count);
  });
  router.handle('notify:try', () => notifier.tryOut());
  router.handle('term:tail-watch', ({ on }) => pty.watchTail(on));
  router.handle('nav:history-menu', ({ itemId, direction, x, y }) => {
    const entries = tabs.historyEntries(itemId, direction);
    if (entries.length === 0) return;
    Menu.buildFromTemplate(
      entries.map((entry): MenuItemConstructorOptions => ({
        label: (entry.title || entry.url).slice(0, 80),
        ...(entry.title ? { sublabel: entry.url.slice(0, 80) } : {}),
        click: () => tabs.goToIndex(itemId, entry.index),
      })),
    ).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  });
  router.handle('space:remove', ({ spaceId }) => removeSpace(spaceId));

  router.handle('item:open-url', ({ input, itemId, background }) => ({
    itemId: openUrl(input, itemId, background ?? false),
  }));
  router.handle('item:create', (req) => {
    switch (req.kind) {
      case 'web': {
        const project = state.landingProject();
        const item = state.createWebItem('', { background: req.background ?? false });
        state.landByMode(item.id, project);
        if (req.url) {
          const url = resolveAddressInput(req.url, settings.get().searchTemplate);
          if (decideNavigation(url).action === 'allow') tabs.navigate(item.id, url);
        }
        return { itemId: item.id };
      }
      case 'terminal': {
        if (req.sessionId) return { itemId: openSession(req.sessionId).id };
        return { itemId: newTerminalHere(req.cwd, projectFolder(req.groupId)).id };
      }
    }
  });
  router.handle('item:nest', ({ itemId, open }) => {
    if (state.getItem(itemId)?.kind === 'agent') state.updateItem<AgentItem>(itemId, { nestOpen: open });
  });
  // From the right sidebar, which draws every space's projects: the page is shown in this window's space.
  router.handle('project:page', ({ groupId, page, threadId }) => ({ itemId: state.openProjectPage(groupId, page, threadId ?? null, state.getActiveSpace().id)?.id ?? null }));
  // A project's tab pressed in the right sidebar: shown here, moved into this space's folder of its project when another space
  // held it (a space another window shows keeps it: that window comes forward instead).
  router.handle('project:show', ({ itemId }) => {
    tabs.setDragging(false);
    if (!state.showHere(itemId)) return;
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  });
  router.handle('item:activate', ({ itemId }) => {
    tabs.setDragging(false);
    state.activateItem(itemId);
    // Asked for, it is shown: a page that covers the stage steps aside in its window, also when the item was in front
    // already behind it (the snapshot does not change then, so the page would never hear of it).
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  });
  router.handle('item:close', async ({ itemId }) => {
    await askToClose(itemId);
  });
  router.handle('item:pin', ({ itemId, pinned }) => state.pinItem(itemId, pinned));
  // The right sidebar's pinned rows.
  router.handle('pinboard:add', ({ itemId, groupId, page, toIndex, hostId }) => {
    const thing = state.pinboardThing({ ...(itemId !== undefined ? { itemId } : {}), ...(groupId !== undefined ? { groupId } : {}), ...(page !== undefined ? { page } : {}) });
    if (!thing) throw new Error('Only a project, a conversation or a project’s page can be pinned here');
    // Its host: the one whose rule it was carried from, else the first that knows its project.
    if (thing.ref.kind !== 'conversation' && thing.root) thing.hostId = hostId ?? hostOfRoot(thing.root);
    return { id: state.pinThing(thing, toIndex ?? null).id };
  });
  router.handle('pinboard:move', ({ id, toIndex }) => state.movePinboardEntry(id, toIndex));
  router.handle('pinboard:remove', ({ id }) => void state.removePinboardEntry(id));
  router.handle('pinboard:open', ({ id }) => openPinboardEntry(id));
  router.handle('pinboard:context-menu', ({ id }) => showPinboardMenu(id));
  router.handle('item:move', ({ itemId, toIndex }) => state.moveItem(itemId, toIndex));
  router.handle('item:rename', ({ itemId, title: given, program }) => {
    const item = state.getItem(itemId);
    if (program && item?.kind === 'terminal' && item.named) return;
    // A terminal without a name of its own is called after its shell until a program sets a title.
    const title = given || (item?.kind === 'terminal' ? path.basename(pty.get(item.sessionId)?.command || 'zsh') : given);
    if (item?.kind === 'terminal') {
      pty.rename(item.sessionId, title);
      if (!program) state.updateItem<TerminalItem>(itemId, { named: given !== '' });
    }
    // The tab of a task's agent and the task have one name.
    const ofTask = item?.kind === 'terminal' ? tasks.ofSession(item.sessionId) : item?.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
    if (ofTask) tasks.rename(ofTask.id, title);
    else if (item?.kind === 'agent' && title.trim() !== '' && !deps.renameT3(item.threadId, title)) agents.rename(item.threadId, title);
    if (item?.kind === 'web') state.setCustomTitle(itemId, title);
    // (An empty name is none: a conversation keeps the one it has.)
    else if (item && (item.kind !== 'agent' || title.trim() !== '')) state.updateItem<TerminalItem | BoardItem | AgentItem>(itemId, { title });
  });
  router.handle('item:context-menu', ({ itemId, order }) => showItemMenu(itemId, order));
  router.handle('downloads:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Downloads folder' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('history:clear-range', ({ sinceMs }) => history.clearSince(sinceMs));
  router.handle('archive:list', () => state.listArchived());
  router.handle('archive:restore', ({ id }) => {
    const item = state.restoreArchived(id);
    if (!item) throw new Error('That tab is no longer in the archive');
    return { itemId: item.id };
  });
  router.handle('archive:remove', ({ id }) => state.removeArchived(id));
  router.handle('reader:extract', async ({ itemId }) => {
    const contents = tabs.contentsFor(itemId);
    return contents ? extractArticle(contents) : null;
  });
  router.handle('reader:set', ({ itemId, on }) => tabs.setReader(itemId, on));
  // A command asked for in words in a terminal: the lightest model of the agent the project's newest task had (else the
  // first agent) proposes one line; the terminal types it at the prompt and runs nothing. The words and the terminal's
  // last lines go to that agent's program, as any message to it would.
  router.handle('term:suggest', async ({ itemId, sessionId, words, lines }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal' || paneOfSession(item, sessionId) === null) throw new Error('That terminal is gone');
    const cwd = (await pty.folder(sessionId)) ?? item.cwd;
    // On the model for small jobs (Settings › Agents): a short thread of its host.
    const agent = onceAgentFor(`Mozel asks: a command for ${path.basename(cwd) || 'a terminal'}`, cwd);
    // Which shell the line is for: the user's own (their environment, as their terminals have it).
    const shell = path.basename((await agentEnvironment())['SHELL'] ?? 'zsh') || 'zsh';
    const answer = await askOnce(agent, { cwd, prompt: commandPrompt(words, shell, cwd, lines), shape: COMMAND_SHAPE, what: 'a command', timeoutMs: 90_000 });
    const said = commandFrom(answer);
    if (!said) throw new Error(`${agent.name} did not give one command line`);
    return { ...said, by: agent.by };
  });
  /** How a tab of several shells shows them: one at a time, side by side, stacked; the way in use checked. */
  const shellViewItems = (item: TerminalItem): MenuItemConstructorOptions[] => {
    const view = viewOf(item);
    const flat = (direction: 'row' | 'column'): boolean => view === 'split' && !!item.panes && laidAlong(item.panes.root, direction);
    return [
      { label: 'Show One at a Time', type: 'radio', checked: view === 'one', click: () => showShells(item.id, 'one') },
      { label: 'Show Side by Side', type: 'radio', checked: flat('row'), click: () => showShells(item.id, 'row') },
      { label: 'Show Stacked', type: 'radio', checked: flat('column'), click: () => showShells(item.id, 'column') },
    ];
  };
  // The strip of a tab's shells: a shell's menu (the right button on its name), or the strip's (on its empty part).
  router.handle('term:shells-menu', ({ itemId, paneId }, { sender }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return;
    // Every terminal tab has the strip; a tab's only shell closes with the tab, and one shell is shown one way only.
    const pane = item.panes && paneId && terminalsOf(item).some((one) => one.id === paneId) ? paneId : null;
    Menu.buildFromTemplate([
      { label: 'New Shell', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void addShell(itemId) },
      ...(pane ? [{ label: 'Close Shell', click: () => void closeTerminalPane(itemId, pane) }] : []),
      ...(item.panes ? [{ type: 'separator' as const }, ...shellViewItems(item)] : []),
    ]).popup((() => {
      const win = sideWindows.windowOf(sender);
      return win ? { window: win } : inWindow();
    })());
  });
  router.handle('term:context-menu', ({ itemId, paneId, hasSelection, selection }, { sender }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return;
    // The pane it was opened on: one of the tab's, else the one with the keyboard.
    const pane = paneId && terminalsOf(item).some((one) => one.id === paneId) ? paneId : focusedPane(item);
    const paneSession = terminalsOf(item).find((one) => one.id === pane)?.sessionId ?? item.sessionId;
    // A terminal in a window of its own is acted on there (the main window's copy of it would paste a second time).
    const outside = sideWindows.contents('terminal', itemId);
    const act = (action: TerminalMenuAction) => () => (outside ? outside.send('term:menu-action', { itemId, action, paneId: pane }) : send('term:menu-action', { itemId, action, paneId: pane }));
    // What is selected can go to the conversation beside the terminal (else the one last in use in the space), as a quote.
    const agent = hasSelection ? agentTarget(itemId) : null;
    Menu.buildFromTemplate([
      { label: 'Copy', enabled: hasSelection, click: act('copy') },
      { label: 'Paste', click: act('paste') },
      { label: 'Select All', click: act('select-all') },
      { label: 'Ask for a Command…', click: act('ask-command') },
      ...(agent ? [{ label: `Quote to “${agent.title.length > 28 ? `${agent.title.slice(0, 28)}…` : agent.title}”`, click: () => send('agent:quote-from', { itemId, threadId: agent.threadId, ...(selection !== undefined ? { text: selection } : {}) }) }] : []),
      { type: 'separator' },
      { label: 'Find…', click: act('find') },
      { label: 'Clear', click: act('clear') },
      { type: 'separator' },
      // More terminals in this tab: one more shell, beside this one, or below it; this pane closed (its program ends);
      // and how a tab of several shells shows them.
      { label: 'New Shell', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void addShell(itemId) },
      { label: 'Split Right', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void splitTerminal(itemId, pane, 'right') },
      { label: 'Split Down', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void splitTerminal(itemId, pane, 'down') },
      ...(item.panes ? [{ label: viewOf(item) === 'one' ? 'Close Shell' : 'Close Pane', click: () => void closeTerminalPane(itemId, pane) }, { type: 'separator' as const }, ...shellViewItems(item)] : []),
      { type: 'separator' },
      outside
        ? { label: 'Move Back to the Main Window', click: () => sideWindows.close('terminal', itemId) }
        : { label: 'Move to New Window', click: () => sideWindows.show('terminal', itemId, item.title) },
      { label: 'Kill Session', click: () => pty.kill(paneSession) },
    ]).popup((() => {
      const win = sideWindows.windowOf(sender);
      return win ? { window: win } : inWindow();
    })());
  });

  return { byHand, bookmarkGroup, moveGroup, menuSymbol };
}
