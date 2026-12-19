// IPC handlers of favorites and bookmarks (a space keeps its own, shared/ipc.ts), with a few of a tab's own: moving it to
// another space, reopening a closed one, picture in picture, opening it in another browser, muting it.

import { type MenuItemConstructorOptions, Menu, clipboard, type BaseWindow } from 'electron';
import type { WebItem, SavedMember, EventChannel, EventPayloads, SceneSlot, Split, SavedFolder, TabGroup } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import type { Home } from '../../shared/home.ts';
import { MANY_TABS, manyTabsQuestion, destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { conversationOfAddress } from '../../shared/agent.ts';
import type { Tree } from '../../shared/layout.ts';
import { markdownLink } from '../../shared/items.ts';
import { decideNavigation } from '../policy.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';

/** What these handlers need from bootstrap. */
export interface BookmarkHandlerDeps {
  readonly uiScale: () => number;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly openAtHome: (home: Home, url: string, background: boolean) => string;
  readonly openFavorite: (favoriteId: string, background: boolean) => string | null;
  readonly openArrangement: (saved: Tree<SceneSlot>, name: string) => Split | null;
  readonly openSavedFolder: (saved: SavedFolder) => TabGroup;
  readonly tabs: TabManager;
  readonly agents: AgentEngine;
  readonly openExternalTab: (itemId: string) => void;
  readonly togglePictureInPicture: (itemId: string) => Promise<boolean>;
  readonly closeItem: (itemId: string) => void;
  readonly openConversation: (threadId: string, background: boolean) => Promise<string | null>;
  readonly keepQuickAtTile: (threadId: string) => void;
  readonly backAmongQuick: (itemId: string | undefined) => void;
  readonly spaceTargets: (except: string | null, move: (spaceId: string) => void) => MenuItemConstructorOptions[];
  readonly favoriteToSpace: (id: string, spaceId: string | null) => void;
  readonly bookmarkToSpace: (id: string, spaceId: string) => void;
  readonly folderToSpace: (folder: string, spaceId: string) => void;
  readonly showFavoriteMenu: (favoriteId: string) => void;
  readonly router: IpcRouter;
  readonly byHand: (itemIds: readonly string[], move: () => void) => void;
}

/**
 * Registers the favorites' and bookmarks' handlers; returns how one is opened, for the menu and the palette.
 */
export function registerBookmarkHandlers(deps: BookmarkHandlerDeps) {
  const {
    uiScale, state, send, inWindow, confirmed, openInNewTab, openAtHome, openFavorite, openArrangement, openSavedFolder, tabs, agents,
    openExternalTab, togglePictureInPicture, closeItem, openConversation, keepQuickAtTile, backAmongQuick, spaceTargets, favoriteToSpace,
    bookmarkToSpace, folderToSpace, showFavoriteMenu, router, byHand,
  } = deps;
  router.handle('space:move', ({ spaceId, toIndex }) => state.moveSpace(spaceId, toIndex));
  router.handle('nav:pip', async ({ itemId }) => ({ ok: await togglePictureInPicture(itemId) }));
  router.handle('nav:open-external', ({ itemId }) => openExternalTab(itemId));
  router.handle('item:move-to-space', ({ itemId, spaceId }) => {
    byHand([itemId], () => state.moveItemToSpace(itemId, spaceId));
  });
  router.handle('item:reopen-closed', () => ({ itemId: state.reopenClosed()?.id ?? null }));
  router.handle('item:mute', ({ itemId, muted }) => tabs.setMuted(itemId, muted));

  router.handle('favorite:add', ({ url, title, itemId }) => {
    // A conversation is a favorite by its address, as a page is.
    const named = conversationOfAddress(url);
    if (named) {
      const thread = agents.thread(named);
      if (!thread) throw new Error('That conversation is no longer here');
      const favorite = state.findFavoriteByUrl(url) ?? state.addFavorite(url, title ?? thread.title, null);
      keepQuickAtTile(named);
      return { id: favorite.id };
    }
    if (decideNavigation(url).action !== 'allow') throw new Error('Only web addresses can be favorites');
    const item = state.listItems().find((i): i is WebItem => i.kind === 'web' && i.url === url);
    const favorite = state.addFavorite(url, title ?? item?.title ?? '', item?.favicon ?? null);
    // The tab that was put there belongs to the tile from now on.
    if (itemId) state.keepItem(itemId, { favoriteId: favorite.id });
    return { id: favorite.id };
  });
  router.handle('favorite:remove', ({ id }) => {
    const kept = state.liveItemOf({ favoriteId: id });
    state.removeFavorite(id);
    if (kept?.kind === 'agent') backAmongQuick(kept.id);
  });
  /** A favorite opened from its tile or from the menu bar: one at a conversation's address brings that conversation back. */
  const openFavoriteAnywhere = async (id: string, background: boolean): Promise<string> => {
    const favorite = state.getFavorite(id);
    const named = favorite && !favorite.split && !favorite.folder ? conversationOfAddress(favorite.url) : null;
    if (named) {
      const opened = await openConversation(named, background);
      if (opened === null) throw new Error('That conversation is no longer here');
      return opened;
    }
    const itemId = openFavorite(id, background);
    if (!itemId) throw new Error('Unknown favorite');
    if (!background) tabs.focusActive();
    return itemId;
  };
  router.handle('favorite:open', async ({ id, background }) => ({ itemId: await openFavoriteAnywhere(id, background ?? false) }));
  router.handle('favorite:move', ({ id, toIndex }) => state.moveFavorite(id, toIndex));
  router.handle('favorite:space', ({ id, spaceId }) => favoriteToSpace(id, spaceId));
  router.handle('favorite:context-menu', ({ id }) => showFavoriteMenu(id));

  // ----- bookmarks ---------------------------------------------------------------
  /** Opens a bookmark in the active space (an open tab with the URL first) and returns the tab it landed in. */
  const openBookmark = (id: string, background: boolean): string | null => {
    const bookmark = state.getBookmark(id);
    if (!bookmark) return null;
    if (bookmark.split) {
      openArrangement(bookmark.split.root, bookmark.split.name);
      return state.getActiveItem()?.id ?? null;
    }
    if (decideNavigation(bookmark.url).action !== 'allow') return null;
    // A bookmark of another space than the open one (the Bookmarks panel lists them all) opens as a tab of the list.
    if (bookmark.spaceId !== state.getActiveSpace().id) return openInNewTab(bookmark.url, background)?.id ?? null;
    return openAtHome({ bookmarkId: bookmark.id }, bookmark.url, background);
  };
  router.handle('bookmark:add', ({ url, title, folder, beforeId, itemId }) => {
    const named = conversationOfAddress(url);
    if (named) {
      const thread = agents.thread(named);
      if (!thread) throw new Error('That conversation is no longer here');
      return { id: state.addBookmark(url, title ?? thread.title, null, folder ?? null, beforeId).id };
    }
    const live = state.listItems().find((item): item is WebItem => item.kind === 'web' && item.url === url);
    const bookmark = state.addBookmark(url, title ?? live?.title ?? '', live?.favicon ?? null, folder ?? null, beforeId);
    // The tab that was put there belongs to the bookmark from now on.
    if (itemId) state.keepItem(itemId, { bookmarkId: bookmark.id });
    return { id: bookmark.id };
  });
  router.handle('bookmark:remove', ({ id }) => {
    state.removeBookmark(id);
  });
  /** A bookmark opened from the sidebar, the Bookmarks drawer or the menu bar: one at a conversation's address brings that conversation back. */
  const openBookmarkAnywhere = async (id: string, background: boolean): Promise<string | null> => {
    const bookmark = state.getBookmark(id);
    const named = bookmark && !bookmark.split ? conversationOfAddress(bookmark.url) : null;
    if (named) {
      const itemId = await openConversation(named, background);
      if (itemId === null) throw new Error('That conversation is no longer here');
      return itemId;
    }
    return openBookmark(id, background);
  };
  router.handle('bookmark:open', async ({ id, background }) => ({ itemId: await openBookmarkAnywhere(id, background ?? false) }));
  router.handle('bookmark:update', ({ id, title, folder }) => state.updateBookmark(id, { title, folder }));
  router.handle('bookmark:move', ({ id, toIndex }) => state.moveBookmark(id, toIndex));
  router.handle('bookmark:place', ({ id, folder, beforeId }) => state.placeBookmarkAt(id, folder, beforeId));
  router.handle('bookmark:folder-place', ({ folder, into, beforeId }) => state.placeFolder(folder, into, beforeId));
  router.handle('bookmark:space', ({ id, spaceId }) => bookmarkToSpace(id, spaceId));
  router.handle('bookmark:folder-space', ({ folder, spaceId }) => folderToSpace(folder, spaceId));
  router.handle('bookmark:folder-toggle', ({ folder }) => state.toggleFolder(folder));
  router.handle('bookmark:folder-rename', ({ folder, name }) => state.renameFolder(folder, name));
  const popupAt = (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void): void => {
    const where = inWindow();
    const done = where.callback;
    Menu.buildFromTemplate(template).popup({
      ...where,
      x: Math.round(x * uiScale()),
      y: Math.round(y * uiScale()),
      ...(closed || done
        ? {
            callback: () => {
              done?.();
              closed?.();
            },
          }
        : {}),
    });
  };
  router.handle('bookmark:context-menu', ({ id, x, y }) => {
    const bookmark = state.getBookmark(id);
    if (!bookmark) return;
    const folders = state.bookmarkFolders(bookmark.spaceId);
    const spaces = spaceTargets(bookmark.spaceId, (spaceId) => bookmarkToSpace(id, spaceId));
    const tab = bookmark.split ? undefined : state.liveItemOf({ bookmarkId: id });
    popupAt(
      [
        tab ? { label: 'Close Tab', click: () => closeItem(tab.id) } : { label: 'Open in Background', click: () => openBookmark(id, true) },
        { label: 'Copy Address', enabled: Boolean(bookmark.url), click: () => void clipboard.writeText(bookmark.url) },
        { label: 'Copy as Markdown Link', enabled: Boolean(bookmark.url), click: () => void clipboard.writeText(markdownLink(bookmark.title, bookmark.url)) },
        { type: 'separator' },
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'bookmark', id }) },
        {
          label: 'Move to Folder',
          submenu: [
            { label: 'No folder', type: 'radio', checked: bookmark.folder === null, click: () => state.updateBookmark(id, { folder: null }) },
            ...folders.map((f): MenuItemConstructorOptions => ({ label: f.replace(/\//g, ' › '), type: 'radio', checked: bookmark.folder === f, click: () => state.updateBookmark(id, { folder: f }) })),
            { type: 'separator' },
            {
              label: 'New Folder…',
              click: () => {
                state.updateBookmark(id, { folder: 'New folder' });
                send('ui:rename', { kind: 'bookmark-folder', id: 'New folder' });
              },
            },
            ...(bookmark.folder
              ? [
                  {
                    label: `New Subfolder in “${bookmark.folder.split('/').pop()}”…`,
                    click: () => {
                      const path = `${bookmark.folder}/New folder`;
                      state.updateBookmark(id, { folder: path });
                      send('ui:rename', { kind: 'bookmark-folder', id: path });
                    },
                  },
                ]
              : []),
          ],
        },
        { label: 'Move to Space', enabled: spaces.length > 0, submenu: spaces },
        { label: 'Add to Favorites', click: () => state.addFavorite(bookmark.url, bookmark.title, bookmark.favicon) },
        { type: 'separator' },
        { label: 'Remove Bookmark', click: () => state.removeBookmark(id) },
      ],
      x,
      y,
    );
  });
  router.handle('bookmark:folder-move', ({ folder, into }) => state.moveFolder(folder, into));
  router.handle('bookmark:folder-remove', ({ folder }) => {
    const gone = state.removeFolder(folder);
    send('toast', { message: gone > 0 ? `Removed “${folder.slice(folder.lastIndexOf('/') + 1)}” · ${gone} ${gone === 1 ? 'bookmark' : 'bookmarks'}` : 'Folder removed' });
  });
  /**
   * A bookmark folder as a folder of tabs in the active space: every bookmark in it (and in the
   * folders inside it: folders of tabs do not nest) opens as a tab of its own, a saved split as
   * a split. With `move` the bookmarks leave the library.
   */
  const openBookmarkFolder = async (folder: string, move: boolean): Promise<string | null> => {
    const bookmarks = state.bookmarksUnder(folder);
    if (bookmarks.length === 0) return null;
    // Many pages at one stroke are asked about first.
    if (bookmarks.length >= MANY_TABS && !(await confirmed(manyTabsQuestion(bookmarks.length, folder.slice(folder.lastIndexOf('/') + 1)), { at: 'window' }))) return null;
    if (state.bookmarksUnder(folder).length !== bookmarks.length) return null;
    const members: SavedMember[] = bookmarks.map((b) => (b.split ? { kind: 'split', split: b.split } : { kind: 'tab', slot: { kind: 'web', url: b.url, title: b.title } }));
    const group = openSavedFolder({ name: folder.slice(folder.lastIndexOf('/') + 1), members });
    if (move) state.removeFolder(folder);
    return group.id;
  };
  router.handle('bookmark:folder-open', async ({ folder, move }) => ({ groupId: await openBookmarkFolder(folder, move ?? false) }));
  router.handle('bookmark:folder-menu', ({ folder, x, y }) => {
    const members = state.listBookmarks().filter((b) => b.folder === folder || b.folder?.startsWith(`${folder}/`));
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
    const spaces = spaceTargets(state.getActiveSpace().id, (spaceId) => folderToSpace(folder, spaceId));
    popupAt(
      [
        {
          label: `Open All (${members.length})`,
          enabled: members.length > 0,
          click: () =>
            void (async () => {
              if (members.length >= MANY_TABS && !(await confirmed(manyTabsQuestion(members.length, folder.slice(folder.lastIndexOf('/') + 1)), { at: 'window' }))) return;
              members.forEach((b, i) => openBookmark(b.id, i > 0));
            })(),
        },
        { label: 'Open as a Folder of Tabs', enabled: members.length > 0, click: () => void openBookmarkFolder(folder, false) },
        { label: 'Rename Folder…', click: () => send('ui:rename', { kind: 'bookmark-folder', id: folder }) },
        { label: 'Move to Space', enabled: spaces.length > 0 && members.length > 0, submenu: spaces },
        { type: 'separator' },
        { label: 'Remove Folder (keep bookmarks)', click: () => members.forEach((b) => state.updateBookmark(b.id, { folder: parent })) },
        {
          // Asked first, as the folder's own × asks (an empty folder has nothing to lose).
          label: 'Delete Folder and Bookmarks',
          click: () =>
            void (async () => {
              const name = folder.slice(folder.lastIndexOf('/') + 1);
              const count = members.length;
              if (count > 0 && !(await confirmed(destroyQuestion({ icon: 'folder', title: `Remove “${name}” and its ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}?`, deed: count === 1 ? 'Remove 1 Bookmark' : `Remove ${count} Bookmarks` }), { at: 'window' }))) return;
              state.removeFolder(folder);
            })(),
        },
      ],
      x,
      y,
    );
  });

  return { openFavoriteAnywhere, openBookmark, openBookmarkAnywhere, popupAt };
}
