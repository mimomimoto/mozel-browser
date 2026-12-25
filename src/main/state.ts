// AppState: spaces and items. No Electron imports, so it can be unit-tested. The main process owns one instance, and
// every mutation ends in a coalesced 'change' event whose payload is the snapshot sent to the chrome renderer.
//
// The class is built in layers, one file each, each extending the one before it: state-core.ts (the data, the windows,
// what every part reads and edits, and the rules restored before anything is shown or saved), state-library.ts
// (bookmarks, favorites, the right sidebar's pins), state-tabs.ts (tabs), state-splits.ts (splits), state-folders.ts
// (folders, trays, projects). This file adds the spaces, what a change sends and what is saved, and building the store
// fresh or from the file (state-file.ts reads every version of it).

import { hexColour } from '../shared/colour.ts';
import { ownGlyph, spaceIconId, type SpaceMark } from '../shared/space-icons.ts';
import type { ListOrder } from '../shared/list-order.ts';
import { parsePinboard } from '../shared/pinboard.ts';
import { panesOnDisk } from '../shared/term-panes.ts';
import { type AppStateSnapshot, type Split, type Item, type PaneLayout, type Space, type SectionName, SECTION_NAMES, type SpaceLens, type TabGroup, type WebItem } from '../shared/ipc.ts';
import { countLeaves, leaves, removeLeaf, type Tree } from '../shared/layout.ts';
import { isStateFile, readStateFile, windowsFrom, type PersistedState, type PersistedWindow } from './state-file.ts';
import { StateFolders } from './state-folders.ts';

export { QUICK_CHATS } from './state-core.ts';
export { CLOSED_SPLIT_PREFIX } from './state-tabs.ts';

/** A folder copy for a snapshot or the file, with its own copies of a tray's maps. */
const copyGroup = (group: TabGroup): TabGroup => ({ ...group, ...(group.landed ? { landed: { ...group.landed } } : {}), ...(group.dayFolds ? { dayFolds: { ...group.dayFolds } } : {}) });

export class AppState extends StateFolders {
  static createDefault(): AppState {
    const state = new AppState();
    state.createSpace('Home');
    return state;
  }

  /** Rebuilds state from a persisted file; invalid entries are dropped, never trusted. */
  static fromPersisted(raw: unknown): AppState | null {
    if (!isStateFile(raw)) return null;
    const state = new AppState();
    const file = readStateFile(raw);
    state.items = file.items;
    state.spaces = file.spaces;
    state.favorites = file.favorites;
    state.archived = file.archived;
    state.archivedProjects = file.archivedProjects;
    state.bookmarks = file.bookmarks;
    state.folded = file.folded;
    state.lastActive = file.lastActive;
    if (state.spaces.length === 0) state.createSpace('Home');
    // What belongs to a space that is gone is not lost: a favorite is kept in every space, a bookmark goes to the first.
    const known = new Set(state.spaces.map((s) => s.id));
    const first = state.spaces[0]!.id;
    for (const favorite of state.favorites) if (favorite.spaceId !== null && !known.has(favorite.spaceId)) favorite.spaceId = null;
    // A split or folder stays bound only to an existing favorite of its own kind.
    for (const space of state.spaces) {
      for (const split of space.splits) if (split.favoriteId && !state.favorites.some((f) => f.id === split.favoriteId && f.split)) split.favoriteId = null;
      for (const group of space.groups) if (group.favoriteId && !state.favorites.some((f) => f.id === group.favoriteId && f.folder)) group.favoriteId = null;
    }
    for (const bookmark of state.bookmarks) if (!known.has(bookmark.spaceId)) bookmark.spaceId = first;
    for (const spaceId of [...state.folded.keys()]) if (!known.has(spaceId)) state.folded.delete(spaceId);
    state.activeSpaceId =
      typeof raw['activeSpaceId'] === 'string' && state.spaces.some((s) => s.id === raw['activeSpaceId'])
        ? raw['activeSpaceId']
        : state.spaces[0]!.id;
    state.restoring = windowsFrom(raw['windows'], known);
    state.pinboard = parsePinboard(raw['pinboard']);
    state.mirrorPins();
    return state;
  }

  // ----- read --------------------------------------------------------------------------------

  /** The state as the window in use sees it: its space is active, and `elsewhere` names spaces other windows show. */
  override snapshot(): AppStateSnapshot {
    this.settleHomes();
    this.settleTrays();
    const elsewhere = [...this.shownIn].filter(([other]) => other !== this.here).map(([, spaceId]) => spaceId);
    const items: Record<string, Item> = {};
    for (const [itemId, item] of this.items) {
      const file = item.kind === 'web' ? this.fileOfPage(item.url) : null;
      items[itemId] = file === null ? { ...item } : { ...(item as WebItem), file };
    }
    return {
      spaces: this.spaces.map((s) => ({
        ...s,
        itemIds: [...s.itemIds],
        layout: s.layout ? { root: s.layout.root, itemIds: [...s.layout.itemIds], splitId: s.layout.splitId } : null,
        splits: s.splits.map((sp) => ({ ...sp, itemIds: [...sp.itemIds] })),
        groups: s.groups.map(copyGroup),
        groupOf: { ...s.groupOf },
        folds: [...s.folds],
      })),
      activeSpaceId: this.activeSpaceId,
      items,
      favorites: this.listFavorites().map((f) => ({ ...f })),
      bookmarks: this.listBookmarks().map((b) => ({ ...b })),
      pinboard: this.pinboard.map((entry) => ({ ...entry, ref: { ...entry.ref } })),
      archivedProjects: this.listArchivedProjects(),
      collapsedFolders: [...(this.folded.get(this.activeSpaceId) ?? [])],
      lastActive: Object.fromEntries([...this.lastActive].filter(([itemId]) => this.items.has(itemId))),
      ...(elsewhere.length > 0 ? { elsewhere } : {}),
    };
  }

  /** What goes to disk. Terminal items keep their preset and cwd so a fresh shell can be spawned. */
  serialize(): PersistedState {
    this.settleHomes();
    this.settleTrays();
    const items: Record<string, Item> = {};
    const kept = this.spaces.filter((s) => !this.ephemeral.has(s.id));
    const gone = new Set(this.spaces.filter((s) => this.ephemeral.has(s.id)).flatMap((s) => s.itemIds));
    for (const [itemId, item] of this.items) {
      if (gone.has(itemId)) continue;
      // (What a page made is gone with it: such a tab cannot come back.)
      if (item.kind === 'web' && (this.isPrivateItem(itemId) || item.url.startsWith('blob:'))) continue;
      if (item.kind === 'web') {
        items[itemId] = { ...item, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, video: false, pip: false, zoom: 100, asleep: false, poppedOut: false };
      } else if (item.kind === 'terminal') {
        items[itemId] = { ...item, sessionId: '', ...(item.panes !== undefined ? { panes: panesOnDisk(item.panes) } : {}) };
      } else {
        items[itemId] = { ...item };
      }
    }
    const active = this.ephemeral.has(this.activeSpaceId) ? (kept.find((s) => s.id === this.idle) ?? kept[0])?.id : this.activeSpaceId;
    const library = this.libraryOnDisk();
    const windows: PersistedWindow[] = [...this.shownIn]
      .filter(([key, spaceId]) => !this.ephemeral.has(spaceId) && this.privateSpaceOf(key) === null)
      .map(([key, spaceId]) => ({ spaceId, bounds: this.windowBounds.get(key) ?? null, made: this.madeBy.get(key) === spaceId }));
    return {
      version: 1,
      spaces: kept.map((s) => {
        const itemIds = s.itemIds.filter((itemId) => itemId in items);
        const activeItemId = s.activeItemId && itemIds.includes(s.activeItemId) ? s.activeItemId : (itemIds[0] ?? null);
        const splits: Split[] = [];
        for (const sp of s.splits) {
          let root: Tree<string> | null = sp.root;
          for (const itemId of sp.itemIds) if (!(itemId in items) && root) root = removeLeaf(root, itemId);
          if (root && countLeaves(root) >= 2) splits.push({ ...sp, root, itemIds: leaves(root) });
        }
        const splitIds = splits.map((sp) => sp.id);
        const groupOf = Object.fromEntries(Object.entries(s.groupOf).filter(([id]) => itemIds.includes(id) || splitIds.includes(id)));
        const active = splits.find((sp) => activeItemId && sp.itemIds.includes(activeItemId));
        const layout: PaneLayout | null = active ? { root: active.root, itemIds: [...active.itemIds], splitId: active.id } : null;
        const groupIds = new Set(s.groups.map((g) => g.id));
        // When a tab landed in a tray is written for the tabs that are (not for a private space's pages).
        const groups = s.groups.map((g) => ({ ...copyGroup(g), ...(g.landed ? { landed: Object.fromEntries(Object.entries(g.landed).filter(([id]) => groupOf[id] === g.id)) } : {}) }));
        const lens = s.lens?.kind === 'project' && !groupIds.has(s.lens.groupId) ? null : s.lens;
        return { id: s.id, name: s.name, glyph: s.glyph, icon: s.icon, colour: s.colour, private: s.private, itemIds, activeItemId, projectRoot: s.projectRoot, layout, splits, groups, groupOf, lens: lens ? { ...lens } : null, order: s.order, folds: [...s.folds] };
      }),
      activeSpaceId: active ?? this.activeSpaceId,
      items,
      favorites: library.favorites,
      archived: this.archived.map((t) => ({ ...t })),
      lastActive: Object.fromEntries([...this.lastActive].filter(([itemId]) => itemId in items)),
      bookmarks: library.bookmarks,
      pinboard: this.pinboard.map((entry) => ({ ...entry, ref: { ...entry.ref } })),
      archivedProjects: this.listArchivedProjects(),
      foldedFolders: Object.fromEntries([...library.folded].filter(([spaceId, paths]) => paths.size > 0 && !this.ephemeral.has(spaceId)).map(([spaceId, paths]) => [spaceId, [...paths]])),
      windows,
    };
  }

  // ----- spaces ------------------------------------------------------------------------------

  createSpace(name?: string, isPrivate = false): Space {
    const space = this.newSpace(name, isPrivate, this.spaces.find((s) => s.id === this.activeSpaceId));
    this.activeSpaceId = space.id;
    this.emitChange();
    return space;
  }

  /** Adds a space at the end of the strip without showing it; the space in use stays in front (for imported spaces). */
  addSpace(name: string): Space {
    const space = this.newSpace(name, false, this.getActiveSpace());
    this.emitChange();
    return space;
  }

  activateSpace(spaceId: string): boolean {
    if (!this.getSpace(spaceId) || this.activeSpaceId === spaceId) return false;
    this.activeSpaceId = spaceId;
    this.emitChange();
    return true;
  }

  /** Activates the next or previous space, skipping those other windows show. */
  activateSpaceByOffset(offset: number): void {
    const ring = this.spaces.filter((s) => s.id === this.activeSpaceId || this.windowShowing(s.id) === null);
    const index = ring.findIndex((s) => s.id === this.activeSpaceId);
    const next = ring[(index + offset + ring.length) % ring.length];
    if (next) this.activateSpace(next.id);
  }

  /** `glyph`, when given, is the space's text mark: a custom glyph (replacing the icon), or null for its letter. */
  renameSpace(spaceId: string, name: string, glyph?: string | null): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    space.name = name.trim() || space.name;
    if (glyph !== undefined) this.markSpace(space, glyph === null ? null : { glyph });
    this.emitChange();
  }

  /** What a space's disc shows: a built-in icon, a custom glyph, or neither (its first letter). */
  setSpaceMark(spaceId: string, mark: SpaceMark): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    const before = `${space.icon} ${space.glyph}`;
    this.markSpace(space, mark);
    if (`${space.icon} ${space.glyph}` !== before) this.emitChange();
  }

  /** Sets the icon or the glyph, never both. A glyph of only spaces counts as none. */
  private markSpace(space: Space, mark: SpaceMark): void {
    const icon = mark && 'icon' in mark ? spaceIconId(mark.icon) : null;
    space.icon = icon;
    space.glyph = icon === null && mark && 'glyph' in mark ? ownGlyph(mark.glyph) : null;
  }

  /** The space list's lens: a focus on a project's folder, or null for everything. */
  setLens(spaceId: string, lens: SpaceLens | null): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    if (lens?.kind === 'project' && !space.groups.some((g) => g.id === lens.groupId && g.root !== null)) return;
    const next = lens ? { ...lens } : null;
    if (JSON.stringify(next) === JSON.stringify(space.lens)) return;
    space.lens = next;
    this.emitChange();
  }

  /** Folds or unfolds a section of a space's list. Only the drawing changes. */
  setFold(spaceId: string, section: SectionName, folded: boolean): void {
    const space = this.getSpace(spaceId);
    if (!space || space.folds.includes(section) === folded) return;
    space.folds = folded ? SECTION_NAMES.filter((one) => one === section || space.folds.includes(one)) : space.folds.filter((one) => one !== section);
    this.emitChange();
  }

  /** The order a space's list is shown in (shared/list-order.ts). The arranged order is untouched. */
  setOrder(spaceId: string, order: ListOrder): void {
    const space = this.getSpace(spaceId);
    if (!space || space.order === order) return;
    space.order = order;
    this.emitChange();
  }

  /** A space's colour, or with no space named every space's; null is Shore, the app's own. */
  setColour(spaceId: string | null, colour: string | null): void {
    const next = hexColour(colour);
    const changed = this.spaces.filter((space) => (spaceId === null || space.id === spaceId) && space.colour !== next);
    if (changed.length === 0) return;
    for (const space of changed) space.colour = next;
    this.emitChange();
  }


  moveSpace(spaceId: string, toIndex: number): void {
    const from = this.spaces.findIndex((s) => s.id === spaceId);
    if (from === -1) return;
    const [space] = this.spaces.splice(from, 1);
    if (!space) return;
    this.spaces.splice(Math.max(0, Math.min(toIndex, this.spaces.length)), 0, space);
    this.emitChange();
  }

  /**
   * Removes a space and its items and returns the removed item ids. Never removes the last space (those of private
   * windows do not count, they go with their windows) unless `evenLast` (a window's own space that goes with it), in which
   * case a new space replaces it.
   */
  removeSpace(spaceId: string, evenLast = false): string[] {
    const index = this.spaces.findIndex((s) => s.id === spaceId);
    if (index === -1 || (!evenLast && !this.heirOf(spaceId))) return [];
    const heir = this.heirOf(spaceId) ?? this.newSpace('Home', false, undefined);
    const [space] = this.spaces.splice(index, 1);
    const removed = space!.itemIds;
    for (const itemId of removed) this.items.delete(itemId);
    // Tabs closed in a private space go with it, so "reopen" never carries its pages into another space.
    if (space!.private) {
      this.closed = this.closed.filter((entry) => entry.spaceId !== spaceId);
      this.closedSplits = this.closedSplits.filter((entry) => entry.spaceId !== spaceId);
    }
    this.bequeath(space!, heir);
    // A window that showed it shows the neighbouring space, else the nearest one no other window shows, else a new one.
    for (const [key, shown] of this.shownIn) {
      if (shown !== spaceId) continue;
      const near = [...this.spaces.slice(index), ...this.spaces.slice(0, index).reverse()];
      this.shownIn.set(key, (near.find((s) => this.windowShowing(s.id) === null && !this.ephemeral.has(s.id)) ?? this.newSpace(undefined, false, heir)).id);
    }
    if (this.idle === spaceId) this.idle = heir.id;
    this.ephemeral.delete(spaceId);
    for (const [key, made] of [...this.madeBy]) if (made === spaceId) this.madeBy.delete(key);
    this.emitChange();
    return removed;
  }
}
