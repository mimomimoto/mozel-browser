// StateCore: the base of AppState (main/state.ts). It holds the store's data, the windows and the space each shows, the
// reads every layer uses, the structure of a space every layer edits (its splits, its folders, a project's folder),
// and the rules restored before anything is shown or saved. A change is announced once per microtask, with the
// snapshot AppState draws.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { atHome } from '../shared/home.ts';
import type { PinboardEntry } from '../shared/pinboard.ts';
import type { AppStateSnapshot, Favorite, Bookmark, SavedSplit, Split, Item, Space, WebItem, ArchivedTab, ArchivedProject, TabGroup } from '../shared/ipc.ts';
import { countLeaves, leaves, removeLeaf, type Rect } from '../shared/layout.ts';
import { makeSpace } from './state-records.ts';
import type { PersistedWindow } from './state-file.ts';

/** The first window's key, opened at start. */
const FIRST_WINDOW = 'w1';

/** The list name of the quick chats folder (tasks without a project). */
export const QUICK_CHATS = 'Quick chats';

export interface ClosedEntry {
  item: Item;
  spaceId: string;
  index: number;
  /** Closed in a private space: it can be reopened only there, and is not listed elsewhere. */
  private: boolean;
}

/**
 * Ordinary pages the lens row's broom closed together, with what restores them: their place in the arranged order,
 * their folder, when each was last used, and which was in front. In memory only.
 */
export interface ClosedPages {
  id: string;
  spaceId: string;
  /** The space's arranged order before any of them closed. */
  order: string[];
  /** The front tab before they closed, and the one left in front after. */
  front: string | null;
  after: string | null;
  pages: Map<string, { item: WebItem; groupId: string | null; lastActive: number | undefined }>;
}

export abstract class StateCore extends EventEmitter {
  protected spaces: Space[] = [];
  /**
   * Windows and their spaces. A window shows one space, and a space is shown in at most one window. `here` is the window
   * "the active space" refers to: the frontmost, or the one whose page asked (main/window-set.ts). With no window open,
   * the active space is the one the last window showed (`idle`).
   */
  protected shownIn = new Map<string, string>();
  protected here = FIRST_WINDOW;
  protected idle = '';
  /** Spaces of private windows: never written to disk, removed with their window. */
  protected ephemeral = new Set<string>();
  /** The space a window created for itself (New Window), by window key. */
  protected madeBy = new Map<string, string>();
  protected windowBounds = new Map<string, Rect>();
  /** The windows read from the file, until the app has opened them. */
  protected restoring: PersistedWindow[] = [];

  /** The space of the window in use. Setting it shows that space there; a space shown in another window raises that window instead ('raise'). */
  protected get activeSpaceId(): string {
    return this.shownIn.get(this.here) ?? this.idle;
  }

  protected set activeSpaceId(spaceId: string) {
    const other = this.windowShowing(spaceId);
    if (other !== null && other !== this.here) {
      this.here = other;
      this.emit('raise', other);
      return;
    }
    if (this.shownIn.has(this.here)) this.shownIn.set(this.here, spaceId);
    this.idle = spaceId;
  }
  protected items = new Map<string, Item>();
  /** Editor tabs from a legacy file that could not be restored (there is no editor), reported to the user once. */
  droppedEditorTabs = 0;
  protected favorites: Favorite[] = [];
  /** The right sidebar's pinned rows (shared/pinboard.ts), per profile, the same in every space and window. */
  protected pinboard: PinboardEntry[] = [];
  protected closed: ClosedEntry[] = [];
  protected closedSplits: Array<{ id: string; saved: SavedSplit; spaceId: string; private: boolean }> = [];
  protected archived: ArchivedTab[] = [];
  /** Projects archived with Mozel's own mark, by root. T3's archived projects are T3's own. */
  protected archivedProjects = new Map<string, ArchivedProject>();
  protected lastActive = new Map<string, number>();
  /** Pages the broom closed together, newest last (`beginClosingPages`). */
  protected closedPages: ClosedPages[] = [];
  /** Every space's bookmarks in one list. A space's own are those carrying its id, in this order. */
  protected bookmarks: Bookmark[] = [];
  /** Space id → its folded bookmark folders. */
  protected folded = new Map<string, Set<string>>();
  private changePending = false;

  /** The parent folder of quick chats (tasks without a project). Its list folder is named "Quick chats". */
  protected quickRoot: string | null = null;

  // ----- windows -----------------------------------------------------------------------------

  /** The window showing this space, or null. */
  windowShowing(spaceId: string): string | null {
    for (const [key, shown] of this.shownIn) if (shown === spaceId) return key;
    return null;
  }

  /** The space this window shows, or null for a window that is not open. */
  spaceShownIn(key: string): string | null {
    return this.shownIn.get(key) ?? null;
  }

  /** The open windows, in opening order. */
  windowKeys(): string[] {
    return [...this.shownIn.keys()];
  }

  /** Makes this window the one "active" refers to. */
  useWindow(key: string): void {
    this.here = key;
  }

  windowHere(): string {
    return this.here;
  }

  /** Whether a space belongs to a private window: never written to disk, removed with its window. */
  isEphemeral(spaceId: string): boolean {
    return this.ephemeral.has(spaceId);
  }

  /**
   * A window opens. `made`: with a new space of its own (New Window). `private`: with a new private space (New Private
   * Window). Otherwise with `spaceId` when no other window shows it, else the last window's space, else the first space
   * no window shows, else a new one. The window becomes the one in use.
   */
  openWindow(key: string, how: { spaceId?: string | null; made?: boolean; private?: boolean; madeHere?: boolean } = {}): Space {
    const from = this.getSpace(this.activeSpaceId);
    this.shownIn.delete(key);
    this.madeBy.delete(key);
    let space: Space | undefined;
    if (how.private || how.made) {
      space = this.newSpace(undefined, how.private === true, from);
      if (how.private) this.ephemeral.add(space.id);
      else this.madeBy.set(key, space.id);
    } else {
      const free = (id: string | null | undefined): Space | undefined => {
        const candidate = id ? this.getSpace(id) : undefined;
        return candidate && this.windowShowing(candidate.id) === null ? candidate : undefined;
      };
      space = free(how.spaceId) ?? free(this.idle) ?? this.spaces.find((s) => this.windowShowing(s.id) === null) ?? this.newSpace(undefined, false, from);
      // A restored window that created its space keeps it as its own (`madeHere`).
      if (how.madeHere && space.id === how.spaceId) this.madeBy.set(key, space.id);
    }
    this.shownIn.set(key, space.id);
    this.here = key;
    this.idle = space.id;
    this.emitChange();
    return space;
  }

  /**
   * A window closed. Returns which space it showed and whether that space should go too: always for a private window,
   * and for a space the window created while it holds no tab. The caller removes it, with its tabs and sessions (main/app.ts).
   */
  closeWindow(key: string): { spaceId: string | null; remove: boolean } {
    const spaceId = this.shownIn.get(key) ?? null;
    const made = this.madeBy.get(key);
    this.shownIn.delete(key);
    this.madeBy.delete(key);
    this.windowBounds.delete(key);
    let remove = false;
    if (spaceId !== null) {
      const space = this.getSpace(spaceId);
      remove = this.ephemeral.has(spaceId) || (made === spaceId && space !== undefined && space.itemIds.length === 0);
      if (!remove) this.idle = spaceId;
    }
    if (this.here === key) this.here = [...this.shownIn.keys()].at(-1) ?? key;
    this.emitChange();
    return { spaceId, remove };
  }

  /** Stores a window's screen bounds for the next start. */
  setWindowBounds(key: string, bounds: Rect): void {
    if (this.shownIn.has(key)) this.windowBounds.set(key, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
  }

  /** The windows the file names (each space once, never a private one), returned once for the app to open at start. */
  takeWindowsToRestore(): PersistedWindow[] {
    const out = this.restoring;
    this.restoring = [];
    return out;
  }

  /** The state as one window's page sees it: its space is the active one. */
  snapshotFor(key: string): AppStateSnapshot {
    const was = this.here;
    this.here = key;
    try {
      return this.snapshot();
    } finally {
      this.here = was;
    }
  }

  // ----- read --------------------------------------------------------------------------------

  /** What a change sends: the state as the window in use sees it (main/state.ts). */
  abstract snapshot(): AppStateSnapshot;

  /** Items that must never reach disk: web tabs of private spaces. */
  isPrivateItem(itemId: string): boolean {
    return this.spaceOfItem(itemId)?.private === true;
  }

  getSpace(spaceId: string): Space | undefined {
    return this.spaces.find((s) => s.id === spaceId);
  }

  getActiveSpace(): Space {
    return this.getSpace(this.activeSpaceId) ?? this.spaces[0]!;
  }

  listSpaces(): readonly Space[] {
    return this.spaces;
  }

  /** A web tab by its id; undefined for any other kind. */
  webItem(itemId: string): WebItem | undefined {
    const item = this.items.get(itemId);
    return item?.kind === 'web' ? item : undefined;
  }

  /** Every web tab, unordered. */
  webItems(): WebItem[] {
    return [...this.items.values()].filter((item): item is WebItem => item.kind === 'web');
  }

  getItem(itemId: string): Item | undefined {
    return this.items.get(itemId);
  }

  listItems(): Item[] {
    return [...this.items.values()];
  }

  getActiveItem(): Item | undefined {
    const space = this.getActiveSpace();
    return space.activeItemId ? this.items.get(space.activeItemId) : undefined;
  }

  spaceOfItem(itemId: string): Space | undefined {
    return this.spaces.find((s) => s.itemIds.includes(itemId));
  }

  // ----- spaces, splits and folders: what every part reads and edits -------------------------

  /** A new space at the end of the strip, not shown yet, starting with the colours of `from`. */
  protected newSpace(name: string | undefined, isPrivate: boolean, from: Space | undefined): Space {
    const space = makeSpace({
      id: randomUUID(),
      name: name?.trim() || (isPrivate ? 'Private' : `Space ${this.spaces.length + 1}`),
      glyph: null,
      icon: null,
      colour: from?.colour ?? null,
      accent: from?.accent ?? null,
      private: isPrivate,
      groups: [],
      groupOf: {},
      itemIds: [],
      activeItemId: null,
      projectRoot: null,
      splits: [],
      lens: null,
      order: 'arranged',
      folds: [],
    });
    this.spaces.push(space);
    return space;
  }

  protected findSplit(splitId: string): { space: Space; split: Split } | null {
    for (const space of this.spaces) {
      const split = space.splits.find((sp) => sp.id === splitId);
      if (split) return { space, split };
    }
    return null;
  }

  /** Removes a split object (its items stay open) and its folder membership. */
  protected dropSplit(space: Space, splitId: string): void {
    space.splits = space.splits.filter((sp) => sp.id !== splitId);
    delete space.groupOf[splitId];
  }

  /** The item leaves whatever split holds it; a split left with one pane dissolves. */
  protected leaveSplit(space: Space, itemId: string): void {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!split) return;
    const root = removeLeaf(split.root, itemId);
    if (!root || countLeaves(root) < 2) this.dropSplit(space, split.id);
    else {
      split.root = root;
      split.itemIds = leaves(root);
    }
  }

  /** A project's folder in a given space, created when missing. */
  protected projectGroupIn(space: Space, root: string, name: string): TabGroup {
    const existing = space.groups.find((group) => group.root === root);
    if (existing) return existing;
    // The folder of quick chats is named QUICK_CHATS, not after its folder on disk.
    const named = root === this.quickRoot ? QUICK_CHATS : name;
    const group: TabGroup = { id: randomUUID(), name: named.trim().slice(0, 80) || 'Project', collapsed: false, favoriteId: null, root };
    space.groups.push(group);
    return group;
  }

  /** The project folder a member is in, if its folder is one. */
  protected projectOf(space: Space, memberId: string): TabGroup | null {
    const groupId = space.groupOf[memberId];
    return space.groups.find((group) => group.id === groupId && group.root !== null) ?? null;
  }

  /** The folder a tab stands in (its split's, when it is in one), or null. */
  folderOf(itemId: string): string | null {
    const space = this.spaceOfItem(itemId);
    if (!space) return null;
    const split = space.splits.find((s) => s.itemIds.includes(itemId));
    return space.groupOf[split ? split.id : itemId] ?? null;
  }

  /** Direct members: item ids and split ids, in list order. */
  groupMembers(groupId: string): string[] {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      const out: string[] = [];
      for (const id of space.itemIds) {
        const split = space.splits.find((sp) => sp.itemIds.includes(id));
        if (split) {
          if (space.groupOf[split.id] === groupId && !out.includes(split.id)) out.push(split.id);
        } else if (space.groupOf[id] === groupId) out.push(id);
      }
      return out;
    }
    return [];
  }

  /** Every item in the folder, including the panes of its splits, in list order. */
  groupItemIds(groupId: string): string[] {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      return space.itemIds.filter((id) => {
        const split = space.splits.find((sp) => sp.itemIds.includes(id));
        return split ? space.groupOf[split.id] === groupId : space.groupOf[id] === groupId;
      });
    }
    return [];
  }

  /** Leaving keeps the folder even when empty: folders are containers the user made. */
  protected leaveGroup(space: Space, itemId: string): void {
    delete space.groupOf[itemId];
  }

  // ----- rules restored before anything is shown or saved ------------------------------------

  /**
   * A tab shows at its favorite or bookmark only while that place is available to it (a page, of this space or every
   * space, one tab each) and while the tab is standalone: pinned, in a folder or in a split it is a list tab. This
   * restores the rule after any change. It runs before anything is shown or saved, so no operation has to enforce it.
   */
  protected settleHomes(): void {
    for (const space of this.spaces) {
      const taken = new Set<string>();
      for (const itemId of space.itemIds) {
        const item = this.items.get(itemId);
        if (!atHome(item)) continue;
        const alone = !item.pinned && !(itemId in space.groupOf) && !space.splits.some((sp) => sp.itemIds.includes(itemId));
        const favoriteId = item.favoriteId ?? null;
        const bookmarkId = item.kind === 'web' ? item.bookmarkId : null;
        const favorite = favoriteId !== null ? this.favorites.find((f) => f.id === favoriteId) : undefined;
        const bookmark = favoriteId === null && bookmarkId !== null ? this.bookmarks.find((b) => b.id === bookmarkId) : undefined;
        const home =
          favorite && !favorite.split && !favorite.folder && (favorite.spaceId === null || favorite.spaceId === space.id)
            ? `favorite:${favorite.id}`
            : bookmark && !bookmark.split && bookmark.spaceId === space.id
              ? `bookmark:${bookmark.id}`
              : null;
        if (alone && home !== null && !taken.has(home)) {
          taken.add(home);
          if (favoriteId !== null && item.kind === 'web') item.bookmarkId = null;
          continue;
        }
        item.favoriteId = null;
        if (item.kind === 'web') item.bookmarkId = null;
      }
    }
    this.settleShelves();
  }

  /**
   * Two shelves: in a space's list, tabs of project folders come first, project by project, then everything else, each in
   * its existing order. Projects last weeks and pages minutes: mixed, the long-lived tabs would be pushed around by the
   * short-lived ones, and waiting work would move every time. Enforced wherever the order is read (`settleHomes`), so the
   * sidebar, next tab and n-th tab agree.
   */
  private settleShelves(): void {
    for (const space of this.spaces) {
      const projects = new Set(space.groups.filter((group) => group.root !== null).map((group) => group.id));
      if (projects.size === 0) continue;
      const projectOf = (itemId: string): string | null => {
        const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
        const groupId = space.groupOf[split ? split.id : itemId];
        return groupId !== undefined && projects.has(groupId) ? groupId : null;
      };
      // Each project's tabs together, projects in the order of their first tabs.
      const shelves = new Map<string, string[]>();
      const rest: string[] = [];
      for (const itemId of space.itemIds) {
        const project = projectOf(itemId);
        if (project === null) rest.push(itemId);
        else shelves.set(project, [...(shelves.get(project) ?? []), itemId]);
      }
      const next = [...[...shelves.values()].flat(), ...rest];
      if (next.some((itemId, index) => itemId !== space.itemIds[index])) space.itemIds = next;
    }
  }

  /**
   * Normalizes the trays' landing times before anything is shown or saved. A member with no time (added earlier, or by a
   * path that sets the folder directly: a drop, an undo) counts from when it was last in front, else from now. Members
   * that left are forgotten.
   */
  protected settleTrays(): void {
    const now = Date.now();
    for (const space of this.spaces) {
      for (const group of space.groups) {
        if (group.tray === undefined) continue;
        const members = Object.keys(space.groupOf).filter((memberId) => space.groupOf[memberId] === group.id);
        const landed: Record<string, number> = {};
        for (const memberId of members) landed[memberId] = group.landed?.[memberId] ?? this.lastActive.get(memberId) ?? now;
        group.landed = landed;
      }
    }
  }

  // ----- internals ---------------------------------------------------------------------------

  protected emitChange(): void {
    if (this.changePending) return;
    this.changePending = true;
    queueMicrotask(() => {
      this.changePending = false;
      this.settleHomes();
      this.emit('change', this.snapshot());
    });
  }
}
