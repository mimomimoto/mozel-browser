// StateLibrary: AppState's bookmarks and favorites (each space's own, and favorites kept in every space), the tabs placed
// at them (shared/home.ts), and the right sidebar's pinned rows (shared/pinboard.ts). Built on state-core.ts.

import { randomUUID } from 'node:crypto';
import { atHome, belongsTo, homeOf, sameHome, type Home, type HomedItem } from '../shared/home.ts';
import { moveOnBoard, pinOnBoard, takeOffBoard, type PinboardEntry, type PinboardThing } from '../shared/pinboard.ts';
import { hostOfConversation, type AgentHostId } from '../shared/agent-hosts.ts';
import type { AgentItem, Favorite, Bookmark, SavedFolder, SavedMember, SavedSplit, Split, Item, SavedSlot, Space, TabGroup, ProjectPage, WebItem } from '../shared/ipc.ts';
import { mapLeaves } from '../shared/layout.ts';
import { sameData } from '../shared/same-data.ts';
import { folderPath } from './state-records.ts';
import { StateCore } from './state-core.ts';

/** A favorite for one page (not a split or a folder, which have no address). */
function isPageFavorite(favorite: Favorite): boolean {
  return !favorite.split && !favorite.folder && favorite.url !== '';
}

export abstract class StateLibrary extends StateCore {
  // ----- bookmarks: per space ----------------------------------------------------------------

  /** One space's bookmarks (the open one by default), in order. */
  listBookmarks(spaceId = this.activeSpaceId): readonly Bookmark[] {
    return this.bookmarks.filter((b) => b.spaceId === spaceId);
  }

  getBookmark(id: string): Bookmark | undefined {
    return this.bookmarks.find((b) => b.id === id);
  }

  addBookmark(url: string, title = '', favicon: string | null = null, folder: string | null = null, beforeId?: string, spaceId = this.activeSpaceId): Bookmark {
    const cleanFolder = folderPath(folder);
    const existing = this.bookmarks.find((b) => b.spaceId === spaceId && b.url === url && b.folder === cleanFolder && !b.split);
    if (existing) return existing;
    const bookmark: Bookmark = { id: randomUUID(), url, title, favicon, folder: cleanFolder, split: null, spaceId };
    this.placeBookmark(bookmark, beforeId);
    this.emitChange();
    return bookmark;
  }

  /** Before `beforeId` when given, else after the last bookmark of the same folder in its space, else at the end. */
  private placeBookmark(bookmark: Bookmark, beforeId?: string): void {
    const before = beforeId ? this.bookmarks.findIndex((b) => b.id === beforeId && b.spaceId === bookmark.spaceId) : -1;
    if (before !== -1) {
      this.bookmarks.splice(before, 0, bookmark);
      return;
    }
    const last = bookmark.folder ? this.bookmarks.findLastIndex((b) => b.spaceId === bookmark.spaceId && b.folder === bookmark.folder) : -1;
    if (last === -1) this.bookmarks.push(bookmark);
    else this.bookmarks.splice(last + 1, 0, bookmark);
  }

  /** Writes one space's bookmarks back in a new order. Other spaces' bookmarks keep their places. */
  private reshelve(spaceId: string, shelf: Bookmark[]): void {
    let next = 0;
    this.bookmarks = this.bookmarks.map((b) => (b.spaceId === spaceId ? shelf[next++]! : b));
  }

  /** Adds a bookmark from another space. A page already there in the same folder is not kept twice. */
  private shelve(bookmark: Bookmark, spaceId: string): void {
    if (!bookmark.split && this.bookmarks.some((b) => b.spaceId === spaceId && b.url === bookmark.url && b.folder === bookmark.folder && !b.split)) return;
    bookmark.spaceId = spaceId;
    this.placeBookmark(bookmark);
  }

  /** Moves a bookmark to another space, into the folder with the same path there. */
  moveBookmarkToSpace(id: string, spaceId: string): boolean {
    const bookmark = this.getBookmark(id);
    if (!bookmark || bookmark.spaceId === spaceId || !this.getSpace(spaceId)) return false;
    this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
    this.shelve(bookmark, spaceId);
    this.emitChange();
    return true;
  }

  /** Moves a folder with its subfolders and contents to another space. Returns how many bookmarks moved. */
  moveFolderToSpace(folder: string, spaceId: string, fromSpaceId = this.activeSpaceId): number {
    if (spaceId === fromSpaceId || !this.getSpace(spaceId)) return 0;
    const within = (path: string | null): boolean => path === folder || path?.startsWith(`${folder}/`) === true;
    const moved = this.bookmarks.filter((b) => b.spaceId === fromSpaceId && within(b.folder));
    if (moved.length === 0) return 0;
    this.bookmarks = this.bookmarks.filter((b) => !moved.includes(b));
    for (const bookmark of moved) this.shelve(bookmark, spaceId);
    const from = this.foldedIn(fromSpaceId);
    for (const path of [...from]) {
      if (!within(path)) continue;
      from.delete(path);
      this.foldedIn(spaceId).add(path);
    }
    this.emitChange();
    return moved.length;
  }

  private foldedIn(spaceId: string): Set<string> {
    let folded = this.folded.get(spaceId);
    if (!folded) {
      folded = new Set();
      this.folded.set(spaceId, folded);
    }
    return folded;
  }

  removeBookmark(id: string): boolean {
    const index = this.bookmarks.findIndex((b) => b.id === id);
    if (index === -1) return false;
    this.bookmarks.splice(index, 1);
    this.emitChange();
    return true;
  }

  /** The bookmarks of a folder and its subfolders, in order (one space's). */
  bookmarksUnder(folder: string, spaceId = this.activeSpaceId): Bookmark[] {
    return this.bookmarks.filter((b) => b.spaceId === spaceId && (b.folder === folder || b.folder?.startsWith(`${folder}/`) === true));
  }

  /** Removes a bookmark folder with everything in it. Returns how many bookmarks were removed. */
  removeFolder(folder: string, spaceId = this.activeSpaceId): number {
    const gone = new Set(this.bookmarksUnder(folder, spaceId).map((b) => b.id));
    const folded = this.folded.get(spaceId);
    let changed = gone.size > 0;
    for (const path of [...(folded ?? [])]) {
      if (path === folder || path.startsWith(`${folder}/`)) {
        folded!.delete(path);
        changed = true;
      }
    }
    if (!changed) return 0;
    this.bookmarks = this.bookmarks.filter((b) => !gone.has(b.id));
    this.emitChange();
    return gone.size;
  }

  /** Removes a folder and keeps what is in it: its bookmarks and its subfolders go up one level, where they stand. */
  dissolveFolder(folder: string, spaceId = this.activeSpaceId): void {
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
    const up = (path: string): string | null => (path === folder ? parent : path.startsWith(`${folder}/`) ? `${parent === null ? '' : `${parent}/`}${path.slice(folder.length + 1)}` : path);
    for (const bookmark of this.bookmarks) if (bookmark.spaceId === spaceId && bookmark.folder !== null) bookmark.folder = up(bookmark.folder);
    const folded = this.foldedIn(spaceId);
    folded.delete(folder);
    this.folded.set(spaceId, new Set([...folded].flatMap((path) => up(path) ?? [])));
    this.emitChange();
  }

  /** A folder's path that no folder of the open space has, in `into` (null: at the top): "New folder", then "New folder 2". */
  newFolderPath(into: string | null): string {
    const taken = new Set(this.bookmarkFolders());
    const base = into === null ? 'New folder' : `${into}/New folder`;
    for (let n = 1; ; n += 1) {
      const path = n === 1 ? base : `${base} ${n}`;
      if (!taken.has(path)) return path;
    }
  }

  updateBookmark(id: string, patch: { title?: string | undefined; folder?: string | null | undefined; favicon?: string | null | undefined }): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    if (patch.title !== undefined && patch.title.trim()) bookmark.title = patch.title.trim();
    if (patch.favicon !== undefined) bookmark.favicon = patch.favicon;
    if (patch.folder !== undefined) {
      bookmark.folder = folderPath(patch.folder);
      // Keep folders contiguous: move next to its new siblings.
      this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
      this.placeBookmark(bookmark);
    }
    this.emitChange();
  }

  /**
   * A non-private page showed its icon (main/tabs.ts). Bookmarks of that address take it, and bookmarks and favorites of
   * the same site without one take it too, so imports without icons get one when any page of the site is opened.
   * Nothing is fetched. True when anything changed.
   */
  iconSeen(url: string, icon: string): boolean {
    if (!icon.startsWith('data:image/') || icon.length > ICON_SEEN_MAX) return false;
    const site = siteOf(url);
    let changed = false;
    for (const bookmark of this.bookmarks) {
      if (bookmark.split || bookmark.favicon === icon) continue;
      if (bookmark.url === url || (!bookmark.favicon && site !== null && siteOf(bookmark.url) === site)) {
        bookmark.favicon = icon;
        changed = true;
      }
    }
    for (const favorite of this.favorites) {
      if (favorite.split || favorite.folder || favorite.favicon || !favorite.url || site === null || siteOf(favorite.url) !== site) continue;
      favorite.favicon = icon;
      changed = true;
    }
    if (changed) this.emitChange();
    return changed;
  }

  /**
   * Moves a bookmark to a drop target in one step: into `folder` (null for top level), right before `beforeId` when that
   * is another bookmark of its space, else after the folder's last bookmark (at the end for top level). The folder is the
   * one named, never inferred from a neighbour (`moveBookmark` takes the neighbour's folder, which would put a top-level
   * bookmark dropped under the last top-level row into the folder after it).
   */
  placeBookmarkAt(id: string, folder: string | null, beforeId: string | null): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    const shelf = this.bookmarks.filter((b) => b.spaceId === bookmark.spaceId);
    // Before itself means where it already is: before the next one.
    const anchor = beforeId === id ? (shelf[shelf.indexOf(bookmark) + 1]?.id ?? null) : beforeId;
    this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
    bookmark.folder = folderPath(folder);
    this.placeBookmark(bookmark, anchor ?? undefined);
    this.emitChange();
  }

  /**
   * Moves a folder with its contents to a drop target in one step: nested in `into` (null for top level), its bookmarks
   * kept together right before `beforeId` (a bookmark outside the folder), else after `into`'s last bookmark (at the end
   * for top level). A folder never moves into itself or a descendant.
   */
  placeFolder(folder: string, into: string | null, beforeId: string | null, spaceId = this.activeSpaceId): void {
    if (into !== null && (into === folder || into.startsWith(`${folder}/`))) return;
    const within = (path: string | null, of: string): boolean => path === of || path?.startsWith(`${of}/`) === true;
    const shelf = this.bookmarks.filter((b) => b.spaceId === spaceId);
    const moved = shelf.filter((b) => within(b.folder, folder));
    if (moved.length === 0) return;
    const rest = shelf.filter((b) => !moved.includes(b));
    // Before one of its own bookmarks means where it already is: before the next one.
    let anchor = beforeId;
    if (anchor !== null && moved.some((b) => b.id === anchor)) anchor = shelf.slice(shelf.indexOf(moved.at(-1)!) + 1).find((b) => !moved.includes(b))?.id ?? null;
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const next = into ? `${into}/${segment}` : segment;
    if (next !== folder) this.rewriteFolderPrefix(spaceId, folder, next);
    let at = anchor === null ? -1 : rest.findIndex((b) => b.id === anchor);
    if (at === -1) {
      const last = into === null ? -1 : rest.findLastIndex((b) => within(b.folder, into));
      at = last === -1 ? rest.length : last + 1;
    }
    this.reshelve(spaceId, [...rest.slice(0, at), ...moved, ...rest.slice(at)]);
    this.emitChange();
  }

  /** `toIndex` counts among the bookmarks of the bookmark's own space. */
  moveBookmark(id: string, toIndex: number): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    const shelf = this.bookmarks.filter((b) => b.spaceId === bookmark.spaceId);
    const from = shelf.indexOf(bookmark);
    const to = Math.max(0, Math.min(shelf.length - 1, toIndex));
    if (from === to) return;
    shelf.splice(from, 1);
    // Adopt the folder of the neighbour at the destination so a drop into a folder joins it.
    const neighbour = shelf[to] ?? shelf[to - 1];
    if (neighbour) bookmark.folder = neighbour.folder;
    shelf.splice(to, 0, bookmark);
    this.reshelve(bookmark.spaceId, shelf);
    this.emitChange();
  }

  toggleFolder(folder: string, spaceId = this.activeSpaceId): void {
    const folded = this.foldedIn(spaceId);
    if (folded.has(folder)) folded.delete(folder);
    else folded.add(folder);
    this.emitChange();
  }

  /** Renames the last segment of a folder path; subfolders and collapsed state follow. */
  renameFolder(folder: string, name: string, spaceId = this.activeSpaceId): void {
    const clean = folderSegment(name);
    if (!clean) return;
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
    const next = parent ? `${parent}/${clean}` : clean;
    if (next === folder) return;
    this.rewriteFolderPrefix(spaceId, folder, next);
    this.emitChange();
  }

  /** Nests `folder` inside `into` (null = top level); a folder cannot move into itself or its children. */
  moveFolder(folder: string, into: string | null, spaceId = this.activeSpaceId): void {
    if (into !== null && (into === folder || into.startsWith(`${folder}/`))) return;
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const next = into ? `${into}/${segment}` : segment;
    if (next === folder) return;
    this.rewriteFolderPrefix(spaceId, folder, next);
    // Keep the moved folder's bookmarks next to the destination folder's.
    if (into) {
      const shelf = this.bookmarks.filter((b) => b.spaceId === spaceId);
      const moved = shelf.filter((b) => b.folder === next || b.folder?.startsWith(`${next}/`));
      const rest = shelf.filter((b) => !moved.includes(b));
      const last = rest.map((b) => (b.folder === into || b.folder?.startsWith(`${into}/`) ? 1 : 0)).lastIndexOf(1);
      this.reshelve(spaceId, last === -1 ? [...rest, ...moved] : [...rest.slice(0, last + 1), ...moved, ...rest.slice(last + 1)]);
    }
    this.emitChange();
  }

  private rewriteFolderPrefix(spaceId: string, from: string, to: string): void {
    for (const b of this.bookmarks) {
      if (b.spaceId !== spaceId) continue;
      if (b.folder === from) b.folder = to;
      else if (b.folder?.startsWith(`${from}/`)) b.folder = `${to}${b.folder.slice(from.length)}`;
    }
    const folded = this.foldedIn(spaceId);
    for (const f of [...folded]) {
      if (f === from || f.startsWith(`${from}/`)) {
        folded.delete(f);
        folded.add(`${to}${f.slice(from.length)}`);
      }
    }
  }

  /** Every folder path of one space, including ancestors that hold only subfolders, in order of first appearance. */
  bookmarkFolders(spaceId = this.activeSpaceId): string[] {
    const out: string[] = [];
    for (const b of this.bookmarks) {
      if (b.spaceId !== spaceId || !b.folder) continue;
      const parts = b.folder.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const path = parts.slice(0, i).join('/');
        if (!out.includes(path)) out.push(path);
      }
    }
    return out;
  }

  // ----- favorites: per space, plus a few kept in every space --------------------------------

  /** What one space shows (the open one by default): favorites kept in every space, then its own. */
  listFavorites(spaceId = this.activeSpaceId): readonly Favorite[] {
    return [...this.favorites.filter((f) => f.spaceId === null), ...this.favorites.filter((f) => f.spaceId === spaceId)];
  }

  /** Every favorite, in any space. */
  allFavorites(): readonly Favorite[] {
    return this.favorites;
  }

  getFavorite(id: string): Favorite | undefined {
    return this.favorites.find((f) => f.id === id);
  }

  /** Searches what one space shows. */
  findFavoriteByUrl(url: string, spaceId = this.activeSpaceId): Favorite | undefined {
    return this.listFavorites(spaceId).find((f) => f.url === url);
  }

  /** Adds a favorite to one space (the open one by default), or to every space with null. */
  addFavorite(url: string, title = '', favicon: string | null = null, spaceId: string | null = this.activeSpaceId): Favorite {
    const existing = spaceId === null ? this.favorites.find((f) => f.spaceId === null && f.url === url) : this.findFavoriteByUrl(url, spaceId);
    if (existing) return existing;
    const favorite: Favorite = { id: randomUUID(), url, title, favicon, split: null, folder: null, spaceId };
    this.favorites.push(favorite);
    this.emitChange();
    return favorite;
  }

  /**
   * Sets where a favorite shows: one space, or every space (null). It moves to the end of that part of the row. Kept in
   * every space, it replaces the single-space tiles of the same page. Given to a space that already shows the page, it is
   * not kept twice.
   */
  setFavoriteSpace(id: string, spaceId: string | null): boolean {
    const favorite = this.getFavorite(id);
    if (!favorite || favorite.spaceId === spaceId || (spaceId !== null && !this.getSpace(spaceId))) return false;
    this.favorites.splice(this.favorites.indexOf(favorite), 1);
    // A tile of the same page. Folders and splits have no address, so none is another's twin, and keeping one in every
    // space must not remove the others.
    const twin = (f: Favorite): boolean => isPageFavorite(favorite) && isPageFavorite(f) && f.url === favorite.url;
    if (spaceId === null) this.favorites = this.favorites.filter((f) => !twin(f));
    if (spaceId === null || !this.favorites.some((f) => twin(f) && (f.spaceId === null || f.spaceId === spaceId))) {
      favorite.spaceId = spaceId;
      this.favorites.push(favorite);
    }
    // Where its tile no longer shows, whatever was bound to it is released.
    if (spaceId !== null) {
      for (const space of this.spaces) {
        if (space.id === spaceId) continue;
        for (const split of space.splits) if (split.favoriteId === id) split.favoriteId = null;
        for (const group of space.groups) if (group.favoriteId === id) group.favoriteId = null;
      }
    }
    this.emitChange();
    return true;
  }

  /**
   * Makes the split a favorite tile of its space. The split stays open and bound to the tile, so the tile shows this
   * split with its sessions instead of making another. The tile stores the arrangement as slots to recreate the split
   * after it closes. A split that already has a tile updates it (`updated`).
   */
  favoriteSplit(splitId: string): { favorite: Favorite; updated: boolean } | null {
    const found = this.findSplit(splitId);
    const saved = this.savedSplitOf(splitId);
    if (!found || !saved) return null;
    const bound = found.split.favoriteId ? this.favorites.find((f) => f.id === found.split.favoriteId && f.split) : undefined;
    if (bound) {
      bound.split = saved;
      bound.title = saved.name;
      this.emitChange();
      return { favorite: bound, updated: true };
    }
    const favorite: Favorite = { id: randomUUID(), url: '', title: saved.name, favicon: null, split: saved, folder: null, spaceId: found.space.id };
    this.favorites.push(favorite);
    found.split.favoriteId = favorite.id;
    this.emitChange();
    return { favorite, updated: false };
  }

  /** Makes the folder a favorite tile of its space, bound like a split. A folder with nothing reopenable is not saved. */
  favoriteGroup(groupId: string): { favorite: Favorite; updated: boolean } | null {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    const saved = this.savedFolderOf(groupId);
    if (!space || !group || !saved || saved.members.length === 0) return null;
    const bound = group.favoriteId ? this.favorites.find((f) => f.id === group.favoriteId && f.folder) : undefined;
    if (bound) {
      bound.folder = saved;
      bound.title = saved.name;
      this.emitChange();
      return { favorite: bound, updated: true };
    }
    const favorite: Favorite = { id: randomUUID(), url: '', title: saved.name, favicon: null, split: null, folder: saved, spaceId: space.id };
    this.favorites.push(favorite);
    group.favoriteId = favorite.id;
    this.emitChange();
    return { favorite, updated: false };
  }

  /** A folder's members as slots and saved splits, in list order. A tab with no address yet (a new tab) is skipped. */
  savedFolderOf(groupId: string): SavedFolder | null {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return null;
    const members: SavedMember[] = [];
    for (const memberId of this.groupMembers(groupId)) {
      const split = this.savedSplitOf(memberId);
      if (split) {
        members.push({ kind: 'split', split });
        continue;
      }
      const item = this.items.get(memberId);
      if (!item || item.kind === 'project' || (item.kind === 'web' && !item.url)) continue;
      members.push({ kind: 'tab', slot: savedSlotOf(item) });
    }
    return { name: group.name, members, ...(group.root ? { root: group.root } : {}) };
  }

  /**
   * Whether a split or folder arriving in `space` may keep its favorite: the tile must be shown there (a favorite of
   * every space, or of that one) with nothing in that space bound to it already. Otherwise the star would mark something
   * whose tile is absent, and the tile in the old space would point at nothing. So the binding is released, and the tile
   * recreates its split or folder when opened.
   */
  protected keepsFavorite(favoriteId: string | null, space: Space): string | null {
    if (favoriteId === null) return null;
    const favorite = this.favorites.find((candidate) => candidate.id === favoriteId);
    if (!favorite || (favorite.spaceId !== null && favorite.spaceId !== space.id)) return null;
    if (space.splits.some((sp) => sp.favoriteId === favoriteId) || space.groups.some((g) => g.favoriteId === favoriteId)) return null;
    return favoriteId;
  }

  /** The open split bound to a favorite, in one space (the open one by default). */
  liveSplitOf(favoriteId: string, spaceId = this.activeSpaceId): Split | undefined {
    return this.getSpace(spaceId)?.splits.find((sp) => sp.favoriteId === favoriteId);
  }

  /** The open folder a favorite is bound to, in one space. */
  liveGroupOf(favoriteId: string, spaceId = this.activeSpaceId): TabGroup | undefined {
    return this.getSpace(spaceId)?.groups.find((g) => g.favoriteId === favoriteId);
  }

  // ----- tabs at a favorite or bookmark (shared/home.ts) -------------------------------------

  /** The open tab of a favorite or bookmark, in one space. */
  liveItemOf(home: Home, spaceId = this.activeSpaceId): HomedItem | undefined {
    this.settleHomes();
    for (const itemId of this.getSpace(spaceId)?.itemIds ?? []) {
      const item = this.items.get(itemId);
      if (belongsTo(item, home)) return item;
    }
    return undefined;
  }

  /**
   * Places a tab at a favorite or bookmark (opened from there, or saved there while open), or makes it a list tab again
   * (null). A favorite or bookmark has one tab per space: the previous one becomes a list tab.
   */
  keepItem(itemId: string, home: Home | null): boolean {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    // A page can go to a favorite or bookmark; a conversation (a quick chat, main decides) to a favorite only.
    if (!item || !space || !(item.kind === 'web' || (item.kind === 'agent' && (home === null || 'favoriteId' in home)))) return false;
    const set = (target: HomedItem, to: Home | null): void => {
      target.favoriteId = to !== null && 'favoriteId' in to ? to.favoriteId : null;
      if (target.kind === 'web') target.bookmarkId = to !== null && 'bookmarkId' in to ? to.bookmarkId : null;
    };
    if (home === null) {
      if (!atHome(item)) return true;
      set(item, null);
      this.emitChange();
      return true;
    }
    const was = homeOf(item);
    if (sameHome(was, home)) return true;
    const before = space.itemIds.map((otherId) => this.items.get(otherId)).filter((other): other is HomedItem => other !== item && belongsTo(other, home));
    for (const other of before) set(other, null);
    set(item, home);
    this.settleHomes();
    if (sameHome(homeOf(item), home)) {
      this.emitChange();
      return true;
    }
    // It cannot be placed there (not standalone, or the place is not this space's): revert.
    set(item, was);
    for (const other of before) set(other, home);
    this.settleHomes();
    return false;
  }

  /** Binds an open split to a favorite (it was just created from it). */
  bindSplit(splitId: string, favoriteId: string | null): void {
    const found = this.findSplit(splitId);
    if (!found || found.split.favoriteId === favoriteId) return;
    found.split.favoriteId = favoriteId;
    this.emitChange();
  }

  bindGroup(groupId: string, favoriteId: string | null): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (!group || group.favoriteId === favoriteId) continue;
      group.favoriteId = favoriteId;
      this.emitChange();
      return;
    }
  }

  /**
   * Updates a favorite's saved arrangement from the open split or folder bound to it, before that one closes as a whole
   * or when the user asks. A favorite kept in every space takes the open space's.
   */
  refreshFavorite(favoriteId: string, spaceId = this.activeSpaceId): boolean {
    const favorite = this.getFavorite(favoriteId);
    if (!favorite) return false;
    const split = this.liveSplitOf(favoriteId, spaceId);
    const group = this.liveGroupOf(favoriteId, spaceId);
    const savedSplit = favorite.split && split ? this.savedSplitOf(split.id) : null;
    const savedFolder = favorite.folder && group ? this.savedFolderOf(group.id) : null;
    if (savedSplit) {
      favorite.split = savedSplit;
      favorite.title = savedSplit.name;
    } else if (savedFolder && savedFolder.members.length > 0) {
      favorite.folder = savedFolder;
      favorite.title = savedFolder.name;
    } else return false;
    this.emitChange();
    return true;
  }

  /** A bookmark as a favorite of the open space: its page, or its saved split. One that is there already is not made twice. */
  favoriteBookmark(id: string): Favorite | null {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return null;
    const { split } = bookmark;
    if (!split) return this.addFavorite(bookmark.url, bookmark.title, bookmark.favicon);
    const existing = this.listFavorites().find((f) => f.split && sameData(f.split.root, split.root));
    if (existing) return existing;
    const favorite: Favorite = { id: randomUUID(), url: '', title: bookmark.title || split.name, favicon: null, split, folder: null, spaceId: this.activeSpaceId };
    this.favorites.push(favorite);
    this.emitChange();
    return favorite;
  }

  /** The other way: a favorite's page or saved split as a bookmark of the open space. Null for a folder's tile. */
  bookmarkFavorite(id: string): Bookmark | null {
    const favorite = this.getFavorite(id);
    if (!favorite || favorite.folder) return null;
    const { split } = favorite;
    if (!split) return this.addBookmark(favorite.url, favorite.title, favorite.favicon);
    const existing = this.listBookmarks().find((b) => b.split && sameData(b.split.root, split.root));
    if (existing) return existing;
    const bookmark: Bookmark = { id: randomUUID(), url: '', title: favorite.title || split.name, favicon: null, folder: null, split, spaceId: this.activeSpaceId };
    this.placeBookmark(bookmark);
    this.emitChange();
    return bookmark;
  }

  addSplitBookmark(splitId: string, folder: string | null = null, beforeId?: string): Bookmark | null {
    const saved = this.savedSplitOf(splitId);
    if (!saved) return null;
    const bookmark: Bookmark = { id: randomUUID(), url: '', title: saved.name, favicon: null, folder: folderPath(folder), split: saved, spaceId: this.findSplit(splitId)?.space.id ?? this.activeSpaceId };
    this.placeBookmark(bookmark, beforeId);
    this.emitChange();
    return bookmark;
  }

  /** A split's panes as re-creatable slots (null when an item is missing). */
  savedSplitOf(splitId: string): SavedSplit | null {
    const found = this.findSplit(splitId);
    if (!found) return null;
    let missing = false;
    const root = mapLeaves(found.split.root, (itemId) => {
      const item = this.items.get(itemId);
      if (!item) missing = true;
      return item ? savedSlotOf(item) : { kind: 'web' as const, url: '', title: '' };
    });
    return missing ? null : { name: found.split.name, root };
  }

  removeFavorite(id: string): boolean {
    const index = this.favorites.findIndex((f) => f.id === id);
    if (index === -1) return false;
    this.favorites.splice(index, 1);
    // Whatever was bound to it becomes an ordinary split or folder again.
    for (const space of this.spaces) {
      for (const split of space.splits) if (split.favoriteId === id) split.favoriteId = null;
      for (const group of space.groups) if (group.favoriteId === id) group.favoriteId = null;
    }
    this.emitChange();
    return true;
  }

  updateFavorite(id: string, patch: Partial<Pick<Favorite, 'title' | 'favicon'>>): void {
    const favorite = this.favorites.find((f) => f.id === id);
    if (!favorite) return;
    let changed = false;
    if (patch.title !== undefined && patch.title !== favorite.title) {
      favorite.title = patch.title;
      changed = true;
    }
    if (patch.favicon !== undefined && patch.favicon !== favorite.favicon) {
      favorite.favicon = patch.favicon;
      changed = true;
    }
    if (changed) this.emitChange();
  }

  /**
   * Whether what a tab says of its page may be kept with it. Not a page that crashed or could not be reached (its title
   * says that), nor an agent's tab or a private space's: what those show is not the user's page, and a private title would
   * be written to disk.
   */
  private speaksForPage(item: WebItem): boolean {
    return !item.crashed && item.error === null && item.agent === null && !this.isPrivateItem(item.id);
  }

  /** The open tab whose title and icon a page is kept with: the tab that is being kept, the one in front, or any at its address. */
  pageAt(url: string, itemId?: string): WebItem | undefined {
    const shown = (item: Item | undefined): item is WebItem => item?.kind === 'web' && item.url === url;
    for (const id of [itemId, this.getActiveSpace().activeItemId]) {
      const item = id ? this.items.get(id) : undefined;
      if (shown(item)) return item;
    }
    return [...this.items.values()].filter(shown).find((item) => this.speaksForPage(item));
  }

  /** Favorites take the live title and icon of an open tab at their address (asked after every change, main/app.ts). */
  nameFavorites(): void {
    const byUrl = new Map<string, Favorite[]>();
    for (const favorite of this.favorites) if (isPageFavorite(favorite)) byUrl.set(favorite.url, [...(byUrl.get(favorite.url) ?? []), favorite]);
    for (const item of this.items.values()) {
      if (item.kind !== 'web' || !byUrl.has(item.url)) continue;
      if (!this.speaksForPage(item)) continue;
      for (const favorite of byUrl.get(item.url)!) this.updateFavorite(favorite.id, { title: item.title || favorite.title, favicon: item.favicon ?? favorite.favicon });
      byUrl.delete(item.url);
    }
  }

  /**
   * `toIndex` counts in the row as the favorite's space shows it. A favorite stays in its part of the row: those kept in
   * every space come first, at the same place in every space.
   */
  moveFavorite(id: string, toIndex: number): void {
    const favorite = this.getFavorite(id);
    if (!favorite) return;
    const part = this.favorites.filter((f) => f.spaceId === favorite.spaceId);
    const lead = favorite.spaceId === null ? 0 : this.favorites.filter((f) => f.spaceId === null).length;
    const from = part.indexOf(favorite);
    const to = Math.max(0, Math.min(part.length - 1, toIndex - lead));
    if (from === to) return;
    part.splice(from, 1);
    part.splice(to, 0, favorite);
    let next = 0;
    this.favorites = this.favorites.map((f) => (f.spaceId === favorite.spaceId ? part[next++]! : f));
    this.emitChange();
  }

  /**
   * A removed space's favorites go to the neighbouring space, and its bookmarks into a folder there named after it.
   */
  protected bequeath(gone: Space, heir: Space): void {
    for (const favorite of this.favorites.filter((f) => f.spaceId === gone.id)) {
      // Only a page can already be there: two folders or two splits are distinct even without addresses.
      const shown = isPageFavorite(favorite) && this.favorites.some((f) => f !== favorite && isPageFavorite(f) && f.url === favorite.url && (f.spaceId === null || f.spaceId === heir.id));
      if (shown) this.favorites.splice(this.favorites.indexOf(favorite), 1);
      else favorite.spaceId = heir.id;
    }
    const folder = folderSegment(gone.name) || 'Space';
    const left = this.bookmarks.filter((b) => b.spaceId === gone.id);
    this.bookmarks = this.bookmarks.filter((b) => b.spaceId !== gone.id);
    for (const bookmark of left) {
      bookmark.folder = bookmark.folder ? `${folder}/${bookmark.folder}` : folder;
      this.shelve(bookmark, heir.id);
    }
    for (const path of this.folded.get(gone.id) ?? []) this.foldedIn(heir.id).add(`${folder}/${path}`);
    this.folded.delete(gone.id);
  }

  /**
   * The library as the file has it: what the spaces of private windows keep stands with the space beside, where it goes
   * when their window closes (`bequeath`). A quit closes every window and writes no such space, and what named one would
   * come back in every space.
   */
  protected libraryOnDisk(): { favorites: Favorite[]; bookmarks: Bookmark[]; folded: Map<string, Set<string>> } {
    const here = { favorites: this.favorites, bookmarks: this.bookmarks, folded: this.folded };
    this.favorites = here.favorites.map((f) => ({ ...f }));
    this.bookmarks = here.bookmarks.map((b) => ({ ...b }));
    this.folded = new Map([...here.folded].map(([spaceId, paths]) => [spaceId, new Set(paths)]));
    try {
      for (const space of this.spaces) {
        const heir = this.ephemeral.has(space.id) ? this.heirOf(space.id) : undefined;
        if (heir) this.bequeath(space, heir);
      }
      return { favorites: this.favorites, bookmarks: this.bookmarks, folded: this.folded };
    } finally {
      Object.assign(this, here);
    }
  }

  // ----- the right sidebar's pinned rows (shared/pinboard.ts) --------------------------------

  listPinboard(): readonly PinboardEntry[] {
    return this.pinboard;
  }

  pinboardEntry(id: string): PinboardEntry | undefined {
    return this.pinboard.find((entry) => entry.id === id);
  }

  /** A conversation tab as a pinboard thing: its thread, name, project root and host. */
  protected thingOfConversation(item: AgentItem, space: Space): PinboardThing {
    const groupId = space.groupOf[space.splits.find((sp) => sp.itemIds.includes(item.id))?.id ?? item.id];
    const root = space.groups.find((group) => group.id === groupId)?.root ?? null;
    return { ref: { kind: 'conversation', threadId: item.threadId }, title: item.title, root, hostId: hostOfConversation(item.threadId)?.hostId ?? null };
  }

  /**
   * A tab or project folder as a pinboard thing: a conversation, a project page (its own screen, at the page it shows),
   * or a project (`page` given: that page of it). Null for anything else, and for anything in a private space.
   */
  pinboardThing(what: { itemId?: string; groupId?: string; page?: ProjectPage }, hostId: AgentHostId | null = null): PinboardThing | null {
    if (what.itemId !== undefined) {
      const item = this.items.get(what.itemId);
      const space = this.spaceOfItem(what.itemId);
      if (!item || !space || space.private) return null;
      if (item.kind === 'agent') return this.thingOfConversation(item, space);
      if (item.kind === 'project' && !item.threadId) return this.pinboardThing({ groupId: item.groupId, page: item.page }, hostId);
      return null;
    }
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === what.groupId));
    const group = space?.groups.find((one) => one.id === what.groupId);
    if (!space || !group || group.root === null || space.private) return null;
    if (what.page !== undefined) return { ref: { kind: 'page', root: group.root, page: what.page }, title: group.name, root: group.root, hostId };
    return { ref: { kind: 'project', root: group.root }, title: group.name, root: group.root, hostId };
  }

  /** Pins it at `index` (the end when null). An existing entry for it moves. */
  pinThing(thing: PinboardThing, index: number | null = null): PinboardEntry {
    const { board, entry } = pinOnBoard(this.pinboard, thing, index, randomUUID);
    this.pinboard = board;
    this.mirrorPins();
    this.emitChange();
    return entry;
  }

  movePinboardEntry(id: string, index: number): void {
    if (!this.pinboardEntry(id)) return;
    this.pinboard = moveOnBoard(this.pinboard, id, index);
    this.mirrorPins();
    this.emitChange();
  }

  removePinboardEntry(id: string): boolean {
    if (!this.pinboardEntry(id)) return false;
    this.pinboard = takeOffBoard(this.pinboard, id);
    this.mirrorPins();
    this.emitChange();
    return true;
  }

  /** Updates the title an entry shows while its thing is absent (its name as last seen). */
  renamePinboardEntry(id: string, title: string): void {
    const entry = this.pinboardEntry(id);
    if (!entry || entry.title === title || !title) return;
    entry.title = title.slice(0, 200);
    this.emitChange();
  }

  /**
   * A conversation tab is pinned exactly while it is a pinned row on the right. Its host's pin (T3's, `t3PinsFollow`) and
   * the tab menu follow the pinboard. A private space's tabs keep their own pins.
   */
  protected mirrorPins(): void {
    const pinned = new Set(this.pinboard.flatMap((entry) => (entry.ref.kind === 'conversation' ? [entry.ref.threadId] : [])));
    for (const item of this.items.values()) {
      if (item.kind !== 'agent' || this.spaceOfItem(item.id)?.private) continue;
      item.pinned = pinned.has(item.threadId);
    }
  }
}

/** One folder name: trimmed, no path separators, at most 64 characters. */
function folderSegment(name: string): string {
  return name.replace(/\//g, '∕').trim().slice(0, 64);
}

/** A page icon stored for its site's bookmarks is no larger than the site icon store allows (main/site-icons.ts). */
const ICON_SEEN_MAX = 24 * 1024;

/** A page's site for its icon: the host without "www.", http(s) only. */
function siteOf(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

function savedSlotOf(item: Item): SavedSlot {
  switch (item.kind) {
    case 'web':
      return { kind: 'web', url: item.url, title: item.title };
    case 'terminal':
      return { kind: 'terminal', presetId: item.presetId, cwd: item.cwd, title: item.title };
    case 'board':
      return { kind: 'board', path: item.path, title: item.title };
    case 'agent':
      return { kind: 'agent', presetId: item.presetId, cwd: item.cwd, title: item.title };
    case 'project':
      // A project page is not a slot (savedFolderOf skips it). As a page it would be an empty tab.
      return { kind: 'web', url: '', title: item.title };
  }
}
