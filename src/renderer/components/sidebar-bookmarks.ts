// The bookmarks' section of the left list, under the projects' trays: a rule with the ribbon, then bookmarks and
// their folders. Where a drop lands among them, and what is carried between the bookmarks, the favorites and the tabs
// (a bookmark or a favorite dropped into the tab list opens there).

import { belongsTo } from '../../shared/home.ts';
import { KEPT_TITLE_MAX, type Bookmark } from '../../shared/ipc.ts';
import { displayHost } from '../../shared/url.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { bringUpTo, h, icon } from '../lib/dom.ts';
import type { Store, UiState } from '../store.ts';
import { leaves } from '../../shared/layout.ts';
import { splitGlyph } from '../lib/kind-icon.ts';
import { withMod } from '../lib/platform.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';

/**
 * Where a drop among the bookmarks lands: in `folder` (null: the top level), before `beforeId` (null: at the end of
 * that folder), and the mark that shows it (the rule, a folder's row, a line before or after a row, a line at the end).
 */
interface BookmarkSpot {
  folder: string | null;
  beforeId: string | null;
  mark: HTMLElement;
  as: 'drop' | 'drop-before' | 'drop-after' | 'drop-end';
}

/** The indent of a bookmark folder's rows: the list's own step. */
const BOOKMARK_STEP = 18;

export class BookmarkSection {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  /** The bookmarks' rule: shown whenever the view shows bookmarks, even none, and accepts a drop that makes one. */
  bookmarksHead: HTMLElement;
  /** The bookmark whose tab was closed from its row, while the pointer has not left that place (as `favPressed`). */
  closedAtBookmark: { id: string; place: DOMRect } | null = null;
  /** Bookmarks in the list, under the projects, below a rule with their sign; the drawer (⇧⌘B) is the manager view. */
  bookmarksEl: HTMLElement;
  editingBookmark: string | null = null;
  editingFolder: string | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.bookmarksEl = h('div', { class: 'bookmarks-section', hidden: true, attrs: { role: 'group', 'aria-label': 'Bookmarks' } });
    // The bookmarks' rule is made once and kept (its button keeps focus through the list's redraws).
    this.bookmarksHead = this.sb.rules.makeRule(
      'bookmarks',
      'bookmarks-head',
      icon('bookmark', 12),
      h(
        'span',
        { class: 'actions' },
        h('button', { class: 'iconbtn sm manage', title: 'Manage bookmarks', on: { click: () => this.actions.togglePanel('bookmarks') } }, icon('expand', 12)),
      ),
    );
    this.bookmarksHead.hidden = false;
    // A drop on the rule, a row or anywhere else in the bookmarks' part is resolved in one place (`bookmarkSpot`).
    this.bookmarksEl.append(this.bookmarksHead);
  }

  /**
   * The bookmarks' section: a rule with the ribbon, then bookmarks and folders in the list's columns. The rule shows
   * with no bookmark too, and a tab, split, folder or favorite dropped on it becomes the first. A press on the ribbon
   * folds the section, keeping the rule. `shown` is false where the view leaves bookmarks out (a focus, the filter).
   */
  drawBookmarks(state: UiState, shown: boolean): void {
    const bookmarks = state.snapshot?.bookmarks ?? [];
    const collapsed = new Set(state.snapshot?.collapsedFolders ?? []);
    // Remove the rows; keep the rule (its button keeps focus).
    for (const el of [...this.bookmarksEl.children]) if (el !== this.bookmarksHead) el.remove();
    this.bookmarksEl.hidden = !shown;
    const open = !this.sb.rules.folded('bookmarks');
    this.bookmarksEl.classList.toggle('open', open);
    this.bookmarksEl.classList.toggle('empty', bookmarks.length === 0);
    this.sb.rules.markRule(this.bookmarksHead, 'bookmarks', 'bookmarks');
    if (!shown || !open) return;
    const front = this.store.activeItem();
    const inFront = (bookmark: Bookmark): boolean => belongsTo(front, { bookmarkId: bookmark.id });
    // Folder paths ("Work/Docs") become a tree in order of first appearance; a folder's own bookmarks come before its subfolders.
    interface FolderNode {
      path: string;
      entries: Array<Bookmark | FolderNode>;
      count: number;
    }
    const root: FolderNode = { path: '', entries: [], count: 0 };
    const nodes = new Map<string, FolderNode>([['', root]]);
    const nodeFor = (path: string): FolderNode => {
      const existing = nodes.get(path);
      if (existing) return existing;
      const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const parent = nodeFor(parentPath);
      const node: FolderNode = { path, entries: [], count: 0 };
      parent.entries.push(node);
      nodes.set(path, node);
      return node;
    };
    for (const bookmark of bookmarks) {
      nodeFor(bookmark.folder ?? '').entries.push(bookmark);
      for (let p: string | null = bookmark.folder; p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null) nodes.get(p)!.count += 1;
    }
    for (const pending of [...this.pendingFolders]) {
      if (nodes.has(pending) && nodes.get(pending)!.count > 0) this.pendingFolders.delete(pending);
      else nodeFor(pending);
    }
    if (this.editingFolder && !nodes.has(this.editingFolder)) nodeFor(this.editingFolder);
    /** A folded folder still shows the bookmarks inside it whose tabs are open, at any depth. */
    const renderOpen = (node: FolderNode, depth: number): void => {
      for (const entry of node.entries) {
        if ('entries' in entry) renderOpen(entry, depth);
        else if (!entry.split && this.sb.favorites.tabOf({ bookmarkId: entry.id })) this.bookmarksEl.appendChild(this.bookmarkRow(entry, inFront(entry), depth));
      }
    };
    const renderNode = (node: FolderNode, depth: number): void => {
      for (const entry of node.entries) {
        if ('entries' in entry) {
          const editingInside = this.editingFolder !== null && (this.editingFolder === entry.path || this.editingFolder.startsWith(`${entry.path}/`));
          const isCollapsed = collapsed.has(entry.path) && !editingInside;
          this.bookmarksEl.appendChild(this.bookmarkFolderRow(entry.path, isCollapsed, entry.count, depth));
          if (!isCollapsed) renderNode(entry, depth + 1);
          else renderOpen(entry, depth + 1);
        } else {
          this.bookmarksEl.appendChild(this.bookmarkRow(entry, inFront(entry), depth));
        }
      }
    };
    renderNode(root, 0);
  }

  private bookmarkFolderRow(folder: string, isCollapsed: boolean, count: number, depth: number): HTMLElement {
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const creating = this.editingFolder === folder && count === 0;
    const name =
      this.editingFolder === folder
        ? this.sb.inlineRename(
            `folder:${folder}`,
            segment,
            (value) => {
              const parent = folder.includes('/') ? `${folder.slice(0, folder.lastIndexOf('/'))}/` : '';
              const path = `${parent}${value.replace(/\//g, '∕').trim()}`;
              if (creating || this.pendingFolders.has(folder)) {
                // A folder exists only through its bookmarks: show it empty until the first drop lands in it.
                this.pendingFolders.delete(folder);
                this.pendingFolders.add(path);
                this.sb.render(this.store.state);
              } else void api.invoke('bookmark:folder-rename', { folder, name: value }).catch(this.actions.report);
            },
            () => {
              this.editingFolder = null;
              if (creating) this.sb.render(this.store.state);
            },
            'name',
            creating,
          )
        : h(
            'span',
            {
              class: 'name',
              on: {
                dblclick: (event) => {
                  event.stopPropagation();
                  window.clearTimeout(this.sb.groupClickTimer);
                  this.editingFolder = folder;
                  this.sb.render(this.store.state);
                },
              },
            },
            segment,
          );
    const row: HTMLElement = h(
      'div',
      {
        class: `bmk-folder${isCollapsed ? ' collapsed' : ''}`,
        dataset: { path: folder },
        attrs: { draggable: 'true' },
        style: { paddingLeft: `${9 + depth * BOOKMARK_STEP}px` },
        title: `${folder.replace(/\//g, ' › ')} · double-click to rename · drag into the tab list to open it there`,
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input') || event.detail > 1) return;
            // A click on the name waits for a possible double-click (rename); the chevron and icon toggle at once.
            const toggle = () => void api.invoke('bookmark:folder-toggle', { folder }).catch(this.actions.report);
            if ((event.target as HTMLElement).closest('.name')) {
              window.clearTimeout(this.sb.groupClickTimer);
              this.sb.groupClickTimer = window.setTimeout(() => {
                if (this.editingFolder !== folder) toggle();
              }, 260);
            } else toggle();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('bookmark:folder-menu', { folder, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.sb.draggingFolder = folder;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `folder:${folder}`);
          },
          dragend: () => {
            this.sb.draggingFolder = null;
            row.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
          },
        },
      },
      // The folder icon sits where a tab's icon would; on hover it becomes the chevron that folds it.
      h('span', { class: `chev${isCollapsed ? '' : ' open'}` }, h('span', { class: 'ico' }, icon('folder', 13)), icon('chevron', 11)),
      name,
      h(
        'button',
        {
          class: 'iconbtn sm close',
          title: count === 0 ? 'Remove the folder' : 'Remove the folder and its bookmarks',
          on: {
            click: (event) => {
              event.stopPropagation();
              this.removeBookmarkFolder(folder, count);
            },
          },
        },
        icon('x', 12),
      ),
    );
    return row;
  }

  /** Brings a bookmark's row up to what its open page says now, where it stands. */
  refresh(id: string): void {
    const row = this.bookmarksEl.querySelector<HTMLElement>(`.bmk[data-id="${CSS.escape(id)}"]`);
    const bookmark = this.store.state.snapshot?.bookmarks.find((one) => one.id === id);
    if (row && bookmark) bringUpTo(row, this.bookmarkRow(bookmark, row.classList.contains('active'), 0), ['loading', 'asleep']);
  }

  private bookmarkRow(bookmark: Bookmark, active: boolean, depth: number): HTMLElement {
    // Its own tab, when open, is shown on this row and closed from it.
    const tab = bookmark.split ? undefined : this.sb.favorites.pageOf({ bookmarkId: bookmark.id });
    const title = bookmark.title || (bookmark.split ? 'Split' : displayHost(bookmark.url));
    const label =
      this.editingBookmark === bookmark.id
        ? this.sb.inlineRename(`bookmark:${bookmark.id}`, title, (value) => void api.invoke('bookmark:update', { id: bookmark.id, title: value.slice(0, KEPT_TITLE_MAX) }).catch(this.actions.report), () => (this.editingBookmark = null))
        : h('span', { class: 'label' }, title);
    const row: HTMLElement = h(
      'div',
      {
        class: `bmk${active ? ' active' : ''}${tab ? ' live' : ''}${tab?.loading ? ' loading' : ''}${tab?.asleep ? ' asleep' : ''}`,
        style: { paddingLeft: `${9 + depth * BOOKMARK_STEP}px` },
        title: bookmark.split ? `Split · ${leaves(bookmark.split.root).map((slot) => slot.title || slot.kind).join(', ')}` : `${bookmark.url}${tab?.asleep ? ' · sleeping: reloads when shown' : ' · drag into the tab list to open it there'}`,
        dataset: { id: bookmark.id },
        attrs: { draggable: 'true' },
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input, button')) return;
            // Keyboard navigation continues from here (a pointer press draws no cursor).
            this.sb.kbdKey = bookmark.id;
            if (event.detail > 0) this.sb.cursorLive = false;
            void api.invoke('bookmark:open', { id: bookmark.id, background: withMod(event) }).catch(this.actions.report);
          },
          dblclick: (event) => {
            event.stopPropagation();
            this.editingBookmark = bookmark.id;
            this.sb.render(this.store.state);
          },
          auxclick: (event) => {
            if (event.button === 1) void api.invoke('bookmark:open', { id: bookmark.id, background: true }).catch(this.actions.report);
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('bookmark:context-menu', { id: bookmark.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.sb.draggingBookmark = bookmark.id;
            event.dataTransfer?.setData('text/plain', bookmark.url);
            row.classList.add('dragging');
            // Its tab is open: dragged onto a page, it joins that page in a split (like a favorite's tile).
            if (tab) this.actions.dragItem(tab.id);
          },
          dragend: () => {
            this.sb.draggingBookmark = null;
            this.actions.dragItem(null);
            row.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
          },
        },
      },
      h('span', { class: 'ico' }, bookmark.split ? splitGlyph(bookmark.split.root, 14) : bookmark.favicon ? h('img', { attrs: { src: bookmark.favicon, alt: '' } }) : icon('bookmark', 13)),
      label,
      // The row shows what its tab row would: sound (and how to mute it), and that its page asks something.
      tab && tab.muted
        ? h(
            'button',
            { class: 'chip', title: tab.muted ? 'Unmute' : 'Mute', on: { click: (event) => { event.stopPropagation(); this.actions.toggleMute(tab.id, !tab.muted); } } },
            icon(tab.muted ? 'mute' : 'volume', 11),
          )
        : null,
      tab && this.store.state.asking.includes(tab.id) ? h('span', { class: 'dot attention', title: 'Asks you something: open the tab to answer', attrs: { role: 'img', 'aria-label': 'Asks you something' } }) : null,
      tab
        ? h(
            'button',
            {
              class: 'iconbtn sm close',
              title: 'Close tab',
              on: {
                click: (event) => {
                  event.stopPropagation();
                  // The row stays, and a moment later the button under the pointer is "Remove bookmark": a second press meant for the
                  // tab must not remove the bookmark. It responds again once the pointer has left.
                  this.closedAtBookmark = { id: bookmark.id, place: (event.currentTarget as HTMLElement).getBoundingClientRect() };
                  this.actions.closeItem(tab.id);
                },
              },
            },
            icon('x', 12),
          )
        : h('button', { class: 'iconbtn sm close', title: 'Remove bookmark', on: { click: (event) => { event.stopPropagation(); if (this.closedAtBookmark?.id === bookmark.id) return; void api.invoke('bookmark:remove', { id: bookmark.id }).catch(this.actions.report); } } }, icon('x', 12)),
    );
    // A drop line before or after the row is indented like the row, to show which folder the drop joins.
    row.style.setProperty('--bmk-depth', `${depth * BOOKMARK_STEP}px`);
    return row;
  }

  /** Folders made with the header button that hold nothing yet, by space: shown with a count of 0 until a bookmark lands. */
  private readonly pendingBySpace = new Map<string, Set<string>>();

  /** The open space's folders that hold nothing yet. */
  private get pendingFolders(): Set<string> {
    const spaceId = this.store.activeSpace()?.id ?? '';
    const pending = this.pendingBySpace.get(spaceId) ?? new Set<string>();
    this.pendingBySpace.set(spaceId, pending);
    return pending;
  }

  /** A folder that holds nothing was removed from its menu, with the empty ones in it. */
  forgetFolder(folder: string): void {
    for (const path of [...this.pendingFolders]) if (path === folder || path.startsWith(`${folder}/`)) this.pendingFolders.delete(path);
    this.sb.render(this.store.state);
  }

  /** The single mark a drop among the bookmarks shows now, and on what. */
  private bookmarkMark: { el: HTMLElement; as: BookmarkSpot['as'] } | null = null;

  /**
   * Where a drop at the pointer lands among the bookmarks, or null outside their part of the list (and for anything that
   * cannot be a bookmark, a bookmark dropped on itself, a folder dropped inside itself). Their part runs from their rule
   * down to whatever the list shows next. The rule and the room under the last row mean the end of the top level (as
   * ⇧⌘D does), a folder's row means into that folder, the upper or lower half of a bookmark's row means before or after
   * it (the hairline under a row counts as its lower half). Folder and position are resolved together, for both the
   * mark and the drop, so a move is one request to main.
   */
  bookmarkSpot(event: DragEvent): BookmarkSpot | null {
    if (!this.sb.drops.carries() || this.bookmarksEl.hidden || !this.sb.listEl.contains(event.target as Node)) return null;
    const y = event.clientY;
    const head = this.bookmarksHead.getBoundingClientRect();
    let next = this.bookmarksEl.nextElementSibling;
    while (next && next.getClientRects().length === 0) next = next.nextElementSibling;
    const bottom = next ? next.getBoundingClientRect().top : this.bookmarksEl.getBoundingClientRect().bottom;
    if (y < head.top || y >= bottom) return null;
    const all = this.store.state.snapshot?.bookmarks ?? [];
    const carried = this.sb.draggingFolder;
    const inCarried = (path: string | null): boolean => carried !== null && (path === carried || path?.startsWith(`${carried}/`) === true);
    if (y < head.bottom) return { folder: null, beforeId: null, mark: this.bookmarksHead, as: 'drop' };
    for (const row of this.bookmarksEl.querySelectorAll<HTMLElement>(':scope > .bmk, :scope > .bmk-folder')) {
      const box = row.getBoundingClientRect();
      if (y >= box.bottom + 1) continue;
      if (row.classList.contains('bmk-folder')) {
        const path = row.dataset['path'] ?? '';
        return inCarried(path) ? null : { folder: path, beforeId: null, mark: row, as: 'drop' };
      }
      const index = all.findIndex((b) => b.id === row.dataset['id']);
      const bookmark = all[index];
      if (!bookmark || bookmark.id === this.sb.draggingBookmark || inCarried(bookmark.folder)) return null;
      if (y < box.top + box.height / 2) return { folder: bookmark.folder, beforeId: bookmark.id, mark: row, as: 'drop-before' };
      return { folder: bookmark.folder, beforeId: all[index + 1]?.id ?? null, mark: row, as: 'drop-after' };
    }
    return { folder: null, beforeId: null, mark: this.bookmarksEl, as: 'drop-end' };
  }

  /** Shows where a drop among the bookmarks would land (null: nowhere). */
  markBookmarkSpot(spot: BookmarkSpot | null): void {
    const was = this.bookmarkMark;
    if (spot && was && was.el === spot.mark && was.as === spot.as) return;
    was?.el.classList.remove(was.as);
    this.bookmarkMark = spot ? { el: spot.mark, as: spot.as } : null;
    spot?.mark.classList.add(spot.as);
  }

  /** Drops what is carried among the bookmarks at `spot`, in one request to main with folder and position. */
  dropInBookmarks(spot: BookmarkSpot, copy: boolean): void {
    const { draggingFolder: folder, draggingBookmark: bookmarkId, draggingFavorite: favoriteId } = this.sb;
    this.markBookmarkSpot(null);
    if (folder !== null) {
      this.sb.drops.cancelDrag();
      void api.invoke('bookmark:folder-place', { folder, into: spot.folder, beforeId: spot.beforeId }).catch(this.actions.report);
    } else if (bookmarkId) {
      this.sb.drops.cancelDrag();
      void api.invoke('bookmark:place', { id: bookmarkId, folder: spot.folder, beforeId: spot.beforeId }).catch(this.actions.report);
    } else if (favoriteId) this.favoriteToBookmark(favoriteId, spot.folder, copy, spot.beforeId);
    else this.saveToBookmarks(spot.folder, spot.beforeId ?? undefined, copy);
  }

  /** Saves what the sidebar is dragging as a bookmark. A move by default (the tab, split or folder leaves the list); ⌥ copies. */
  private saveToBookmarks(folder: string | null, beforeId: string | undefined, copy: boolean): void {
    const position = beforeId ? { beforeId } : {};
    const done = (what: string) => this.actions.report(copy ? `${what} copied to Bookmarks` : `${what} moved to Bookmarks`);
    const groupId = this.sb.draggingGroup;
    const splitId = this.sb.draggingSplit;
    const itemId = this.sb.dragging;
    this.sb.drops.cancelDrag();
    this.actions.dragItem(null);
    if (groupId) {
      // Main reports what happened (how many were saved, what stays): a terminal in the folder cannot be bookmarked and stays open.
      void api.invoke('group:bookmark', { groupId, into: folder, beforeId: beforeId ?? null, move: !copy }).catch(this.actions.report);
    } else if (splitId) {
      // Main closes only the pages it saved, and reports what stays open (a terminal, a conversation).
      void api.invoke('split:bookmark', { splitId, folder, ...position, move: !copy }).catch(this.actions.report);
    } else if (itemId) {
      const item = this.store.state.snapshot?.items[itemId];
      if (item?.kind !== 'web' || !item.url) {
        this.actions.report('Only web pages can be bookmarked');
        return;
      }
      // The tab stays open and belongs to the bookmark from now on (⌥: a bookmark is made, the tab stays in the list).
      void api
        .invoke('bookmark:add', { url: item.url, title: item.title.slice(0, KEPT_TITLE_MAX), folder, ...position, ...(copy ? {} : { itemId, moved: true }) })
        .then(() => done('Page'))
        .catch(this.actions.report);
    }
  }

  /** A favorite tile dropped on the bookmarks becomes a bookmark (in `folder`); it leaves the grid unless ⌥ copies. */
  private favoriteToBookmark(favoriteId: string, folder: string | null, copy: boolean, beforeId: string | null): void {
    const favorite = this.store.state.snapshot?.favorites.find((f) => f.id === favoriteId);
    this.sb.drops.cancelDrag();
    if (!favorite) return;
    if (favorite.split || favorite.folder) {
      this.actions.report(favorite.split ? 'Saved splits move between Favorites and Bookmarks from their menus' : 'Only web pages can be bookmarked');
      return;
    }
    // Its open tab goes along to the bookmark unless the favorite stays (⌥); it is placed where it was dropped.
    const tab = copy ? undefined : this.sb.favorites.tabOf({ favoriteId });
    void api
      .invoke('bookmark:add', { url: favorite.url, title: favorite.title.slice(0, KEPT_TITLE_MAX), folder, ...(beforeId ? { beforeId } : {}), ...(tab ? { itemId: tab.id } : {}) })
      .then(() => (copy ? undefined : api.invoke('favorite:remove', { id: favoriteId })))
      .then(() => this.actions.report(copy ? 'Favorite copied to Bookmarks' : 'Favorite moved to Bookmarks'))
      .catch(this.actions.report);
  }

  /** A bookmark row dropped on the Favorites grid becomes a tile; it leaves the bookmarks unless ⌥ copies. */
  bookmarkToFavorite(bookmarkId: string, copy: boolean): void {
    const bookmark = this.store.state.snapshot?.bookmarks.find((b) => b.id === bookmarkId);
    this.sb.drops.cancelDrag();
    if (!bookmark) return;
    if (bookmark.split) {
      this.actions.report('Saved splits move between Favorites and Bookmarks from their menus');
      return;
    }
    const tab = copy ? undefined : this.sb.favorites.tabOf({ bookmarkId });
    void api
      .invoke('favorite:add', { url: bookmark.url, title: bookmark.title.slice(0, KEPT_TITLE_MAX), ...(tab ? { itemId: tab.id } : {}) })
      .then(() => (copy ? undefined : api.invoke('bookmark:remove', { id: bookmarkId })))
      .then(() => this.actions.report(copy ? 'Bookmark copied to Favorites' : 'Bookmark moved to Favorites'))
      .catch(this.actions.report);
  }

  /** A bookmark or favorite dropped into the tab list opens as a tab at that spot and leaves the library (⌥ keeps it). */
  async landFromLibrary(anchor: string | null, after: boolean, place: { groupId: string | null; pinned: boolean }, copy: boolean): Promise<void> {
    const bookmarkId = this.sb.draggingBookmark;
    const favoriteId = this.sb.draggingFavorite;
    this.sb.drops.cancelDrag();
    try {
      const snap = this.store.state.snapshot;
      const favorite = favoriteId ? snap?.favorites.find((f) => f.id === favoriteId) : undefined;
      const wasSplit = Boolean(bookmarkId ? snap?.bookmarks.find((b) => b.id === bookmarkId)?.split : favorite?.split);
      const wasFolder = Boolean(favorite?.folder);
      const { itemId } = bookmarkId
        ? await api.invoke('bookmark:open', { id: bookmarkId, background: true })
        : await api.invoke('favorite:open', { id: favoriteId!, background: true });
      if (itemId) {
        // A saved split or folder lands as a block: moving its first tab alone would break it up.
        const now = await api.invoke('state:get');
        const space = now.spaces.find((s) => s.id === now.activeSpaceId);
        const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
        const folderId = wasFolder ? (split ? space?.groupOf[split.id] : space?.groupOf[itemId]) : undefined;
        // On a folder's head there is no row to land beside.
        const land = (kind: 'item' | 'split', id: string): Promise<unknown> => (anchor === null && place.groupId !== null ? api.invoke('group:add', { itemId: id, groupId: place.groupId }) : api.invoke('list:drop', { kind, id, anchor, after, groupId: place.groupId, pinned: place.pinned }));
        if (folderId) await api.invoke('list:drop', { kind: 'group', id: folderId, anchor, after, groupId: null, pinned: false });
        else if (split && wasSplit) await land('split', split.id);
        else await land('item', itemId);
      }
      if (!copy) {
        if (bookmarkId) await api.invoke('bookmark:remove', { id: bookmarkId });
        else if (favoriteId) await api.invoke('favorite:remove', { id: favoriteId });
      }
      this.actions.report(copy ? 'Opened (kept in the library)' : 'Moved to the tabs');
    } catch (err) {
      this.actions.report(err);
    }
  }

  /**
   * A bookmark folder dropped into the tab list opens there as a folder of tabs: bookmarks as tabs, saved splits as
   * splits. A move, as for one bookmark: the folder leaves the library unless ⌥ is held.
   */
  async landFolderFromLibrary(anchor: string | null, after: boolean, copy: boolean): Promise<void> {
    const folder = this.sb.draggingFolder;
    this.sb.drops.cancelDrag();
    if (folder === null) return;
    try {
      const { groupId } = await api.invoke('bookmark:folder-open', { folder, move: !copy });
      if (!groupId) {
        // It holds something: the question about its many tabs was answered with no.
        if (this.store.state.snapshot?.bookmarks.some((one) => one.folder === folder || one.folder?.startsWith(`${folder}/`))) return;
        this.pendingFolders.delete(folder);
        this.actions.report('Nothing in this folder to open');
        this.sb.render(this.store.state);
        return;
      }
      // Beside the row it was dropped on, or at the end when dropped in the empty room under the tabs (where the line
      // showed, not after the tab in front).
      await api.invoke('list:drop', { kind: 'group', id: groupId, anchor, after, groupId: null, pinned: false });
      this.actions.report(copy ? 'Opened (kept in the library)' : 'Moved to the tabs');
    } catch (err) {
      this.actions.report(err);
    }
  }

  /** The × of a bookmark folder removes it with its bookmarks, after confirming when it holds any. */
  private removeBookmarkFolder(folder: string, count: number): void {
    const remove = (): void => {
      this.pendingFolders.delete(folder);
      if (count === 0) return this.sb.render(this.store.state);
      void api.invoke('bookmark:folder-remove', { folder }).catch(this.actions.report);
    };
    if (count === 0) return remove();
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    const row = (): HTMLElement | null => this.bookmarksEl.querySelector<HTMLElement>(`.bmk-folder[data-path="${CSS.escape(folder)}"]`);
    void confirmed(destroyQuestion({ icon: 'folder', title: `Remove “${name}” and its ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}?`, deed: count === 1 ? 'Remove 1 Bookmark' : `Remove ${count} Bookmarks` }), row).then((yes) => {
      if (yes) remove();
    });
  }

  /** A bookmark folder is named among the bookmarks (their rule's menu): the section unfolds for it. */
  newBookmarkFolder(): void {
    const taken = new Set((this.store.state.snapshot?.bookmarks ?? []).map((b) => b.folder ?? ''));
    let name = 'New folder';
    for (let i = 2; taken.has(name) || this.pendingFolders.has(name); i++) name = `New folder ${i}`;
    this.editingFolder = name;
    this.sb.rules.unfold('bookmarks');
    this.sb.render(this.store.state);
  }
}
