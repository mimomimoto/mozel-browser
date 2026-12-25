// StateCore: the base of AppState (main/state.ts). It holds the store's data, the windows and the space each shows, the
// reads every layer uses, the structure of a space every layer edits (its splits, its folders, a project's folder),
// and the rules restored before anything is shown or saved. A change is announced once per microtask, with the
// snapshot AppState draws.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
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
  /** The folder it stood in (its split's, when it was in one). */
  groupId: string | null;
  /** Closed in a private space: it can be reopened only there, and is not listed elsewhere. */
  private: boolean;
  /** Which came last, among tabs and splits. */
  order: number;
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
  /** The space a window created for itself (New Window, New Private Window), by window key. */
  protected madeBy = new Map<string, string>();
  protected windowBounds = new Map<string, Rect>();
  /** The windows read from the file, until the app has opened them. */
  protected restoring: PersistedWindow[] = [];

  /**
   * Where a page goes that belongs to no space here (a link from another app, a tab whose own space is gone): the space in
   * front or, with a private one in front (whose session it would be loaded with), an ordinary one: one that a window
   * shows, else any, else a new one.
   */
  spaceForOutside(): Space {
    const front = this.getActiveSpace();
    if (!front.private) return front;
    const ordinary = this.spaces.filter((space) => !space.private);
    return ordinary.find((space) => this.windowShowing(space.id) !== null) ?? ordinary[0] ?? this.newSpace('Home', false, undefined);
  }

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
  protected favorites: Favorite[] = [];
  /** The right sidebar's pinned rows (shared/pinboard.ts), per profile, the same in every space and window. */
  protected pinboard: PinboardEntry[] = [];
  protected closed: ClosedEntry[] = [];
  protected closedSplits: Array<{ id: string; saved: SavedSplit; spaceId: string; private: boolean; itemIds: string[]; order: number }> = [];
  /** Counts what was closed (`ClosedEntry.order`). */
  protected closings = 0;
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

  /** Makes this window the one "active" refers to. */
  useWindow(key: string): void {
    this.here = key;
  }

  windowHere(): string {
    return this.here;
  }

  /** A private window's own space, whatever space it shows now; null for any other window. */
  privateSpaceOf(key: string): string | null {
    const own = this.madeBy.get(key);
    return own !== undefined && this.ephemeral.has(own) ? own : null;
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
      this.madeBy.set(key, space.id);
    } else {
      const free = (id: string | null | undefined): Space | undefined => {
        const candidate = id ? this.getSpace(id) : undefined;
        // (A private window's space is its own, also while that window shows another one.)
        return candidate && this.windowShowing(candidate.id) === null && !this.ephemeral.has(candidate.id) ? candidate : undefined;
      };
      space = free(how.spaceId) ?? free(this.idle) ?? this.spaces.find((s) => free(s.id)) ?? this.newSpace(undefined, false, from);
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
   * A window closed. Returns which space it showed and whether that space should go too: a private window's own space
   * always, also when the window had gone to another one, and a space the window created while it holds no tab. The caller
   * removes it, with its tabs and sessions (main/app.ts).
   */
  closeWindow(key: string): { spaceId: string | null; remove: boolean } {
    const spaceId = this.shownIn.get(key) ?? null;
    const made = this.madeBy.get(key);
    const own = this.privateSpaceOf(key);
    this.shownIn.delete(key);
    this.madeBy.delete(key);
    this.windowBounds.delete(key);
    let remove = false;
    if (spaceId !== null) {
      const space = this.getSpace(spaceId);
      remove = made === spaceId && space !== undefined && space.itemIds.length === 0;
      if (!remove && !this.ephemeral.has(spaceId)) this.idle = spaceId;
    }
    if (this.here === key) this.here = [...this.shownIn.keys()].at(-1) ?? key;
    this.emitChange();
    return own === null ? { spaceId, remove } : { spaceId: own, remove: true };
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

  /** The file of this Mac that a tab's address shows, or null for a page of the web (main/app/local-files.ts sets it). */
  fileOfPage: (url: string) => string | null = () => null;

  /** A page's address as it is known outside Mozel: the `file:` address of a file of this Mac, any other as it stands. */
  addressOutside(url: string): string {
    const file = this.fileOfPage(url);
    return file === null ? url : pathToFileURL(file).href;
  }

  /** Items that must never reach disk: web tabs of private spaces. */
  isPrivateItem(itemId: string): boolean {
    return this.spaceOfItem(itemId)?.private === true;
  }

  /** The private space an item stands in; null for one in any other. */
  privateSpaceOfItem(itemId: string): string | null {
    const space = this.spaceOfItem(itemId);
    return space?.private ? space.id : null;
  }

  getSpace(spaceId: string): Space | undefined {
    return this.spaces.find((s) => s.id === spaceId);
  }

  /**
   * The space that inherits from a removed one: the next, else the previous. Never a private window's, which is gone with
   * its window; undefined when there is no other.
   */
  heirOf(spaceId: string): Space | undefined {
    const index = this.spaces.findIndex((s) => s.id === spaceId);
    const stays = (one: Space): boolean => !this.ephemeral.has(one.id);
    return index === -1 ? undefined : (this.spaces.slice(index + 1).find(stays) ?? this.spaces.slice(0, index).findLast(stays));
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

  /** Removes a split object and its folder membership. Its items stay open, each by itself (`standAlone`) but the one `leaving` for elsewhere. */
  protected dropSplit(space: Space, splitId: string, leaving?: string): void {
    for (const itemId of space.splits.find((sp) => sp.id === splitId)?.itemIds ?? []) if (itemId !== leaving) this.standAlone(space, splitId, itemId);
    space.splits = space.splits.filter((sp) => sp.id !== splitId);
    delete space.groupOf[splitId];
  }

  /** The item leaves whatever split holds it; a split left with one pane dissolves. */
  protected leaveSplit(space: Space, itemId: string): void {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!split) return;
    const root = removeLeaf(split.root, itemId);
    if (!root || countLeaves(root) < 2) this.dropSplit(space, split.id, itemId);
    else {
      split.root = root;
      split.itemIds = leaves(root);
    }
  }

  /**
   * A pane becomes a tab of its own: it stands where its split stood, in the split's folder or in none. Not where a
   * project is concerned: a project's tab stays the project's, and a tab shown beside one goes back to its own place.
   */
  protected standAlone(space: Space, splitId: string, itemId: string): void {
    const folder = (memberId: string): TabGroup | undefined => space.groups.find((group) => group.id === space.groupOf[memberId]);
    const [own, shared] = [folder(itemId), folder(splitId)];
    if (own?.root || shared?.root) return;
    if (!shared) {
      delete space.groupOf[itemId];
      return;
    }
    if (shared.tray !== undefined && own !== shared) shared.landed = { ...shared.landed, [itemId]: shared.landed?.[splitId] ?? Date.now() };
    space.groupOf[itemId] = shared.id;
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

  /** The same of a tab wherever it is. */
  isPinned(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    return space !== undefined && this.isPinnedPlace(space, itemId);
  }

  /** Whether a tab stands among the pinned ones: pinned itself, or a pane of a pinned split. */
  protected isPinnedPlace(space: Space, itemId: string): boolean {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return split ? split.pinned : this.items.get(itemId)?.pinned === true;
  }

  /**
   * Where the pinned tabs of a space end among `itemIds`: the place of what is pinned next, and of the first tab after
   * them. 0 with none pinned. The projects' tabs stand before them all (`settleShelves` sees to it), so a list may begin
   * with tabs that are not pinned; a project's own pinned ones are no part of this.
   */
  protected pinnedEnd(space: Space, itemIds: readonly string[] = space.itemIds): number {
    const ofProject = (itemId: string): boolean => this.projectOf(space, space.splits.find((sp) => sp.itemIds.includes(itemId))?.id ?? itemId) !== null;
    return itemIds.findLastIndex((itemId) => this.isPinnedPlace(space, itemId) && !ofProject(itemId)) + 1;
  }

  /**
   * The tab of the list that takes the front when the one at `index` of a space left it: the next, else the previous. Not
   * one that only stands at a favorite or a bookmark, unless nothing else is left.
   */
  protected neighbourAt(space: Space, index: number): string | null {
    const ofList = (itemId: string): boolean => !atHome(this.items.get(itemId));
    return space.itemIds.slice(index).find(ofList) ?? space.itemIds.slice(0, index).findLast(ofList) ?? space.itemIds[index] ?? space.itemIds[index - 1] ?? null;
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
    this.settleEmpty();
  }

  /**
   * The shelves of a space's list: tabs of project folders come first, project by project, then what is pinned, then
   * everything else, each in its existing order. Projects last weeks and pages minutes: mixed, the long-lived tabs would
   * be pushed around by the short-lived ones, and waiting work would move every time. What is pinned stands in no folder
   * but a project's: the list draws it under the pin, and its folder's commands (Close, Move, Bookmark) must not take it
   * along unseen. Enforced wherever the order is read (`settleHomes`), so the sidebar, next tab and n-th tab agree.
   */
  private settleShelves(): void {
    for (const space of this.spaces) {
      const projects = new Set(space.groups.filter((group) => group.root !== null).map((group) => group.id));
      const projectOf = (itemId: string): string | null => {
        const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
        const groupId = space.groupOf[split ? split.id : itemId];
        return groupId !== undefined && projects.has(groupId) ? groupId : null;
      };
      for (const [memberId, groupId] of Object.entries(space.groupOf)) {
        const pinned = (space.splits.find((sp) => sp.id === memberId) ?? this.items.get(memberId))?.pinned === true;
        if (pinned && !projects.has(groupId)) this.leaveGroup(space, memberId);
      }
      // Each project's tabs together, projects in the order of their first tabs.
      const shelves = new Map<string, string[]>();
      const pinned: string[] = [];
      const rest: string[] = [];
      for (const itemId of space.itemIds) {
        const project = projectOf(itemId);
        if (project !== null) shelves.set(project, [...(shelves.get(project) ?? []), itemId]);
        else (this.isPinnedPlace(space, itemId) ? pinned : rest).push(itemId);
      }
      const next = [...[...shelves.values()].flat(), ...pinned, ...rest];
      if (next.some((itemId, index) => itemId !== space.itemIds[index])) space.itemIds = next;
    }
  }

  /** Each space's order as it was last settled, and the last tab each folder held in it. */
  private settledOrder = new Map<string, readonly string[]>();
  private settledLast = new Map<string, string>();

  /**
   * A folder of the user's own with no tab in it keeps its place in the list (`at`, the tab it stands before): that tab
   * gone (closed, moved to another space), it stands before the one that came after it; a folder whose last tab went
   * stays where that tab was. The folders are kept in the order they are drawn, which decides between two empty ones at
   * one place. (A project's folder is in the right sidebar, a tray under its project.)
   */
  private settleEmpty(): void {
    const orders = new Map<string, readonly string[]>();
    const lasts = new Map<string, string>();
    for (const space of this.spaces) {
      const splitOf = new Map(space.splits.flatMap((split) => split.itemIds.map((itemId) => [itemId, split.id] as const)));
      // Each folder's last tab, and how far down the list each folder stands.
      const held = new Map<string, string>();
      const down = new Map<string, number>();
      space.itemIds.forEach((itemId, index) => {
        const groupId = space.groupOf[splitOf.get(itemId) ?? itemId];
        if (groupId === undefined) return;
        held.set(groupId, itemId);
        if (!down.has(groupId)) down.set(groupId, index);
      });
      const before = this.settledOrder.get(space.id) ?? [];
      const own = space.groups.filter((group) => group.root === null && group.tray === undefined);
      for (const group of own) {
        const last = held.get(group.id);
        if (last !== undefined) {
          delete group.at;
          lasts.set(group.id, last);
          continue;
        }
        const from = group.at ?? this.settledLast.get(group.id);
        if (from === undefined || (group.at !== undefined && space.itemIds.includes(from))) continue;
        const was = before.indexOf(from);
        const next = was < 0 ? undefined : before.slice(was + 1).find((itemId) => space.itemIds.includes(itemId));
        if (next === undefined) delete group.at;
        else group.at = next;
      }
      for (const group of own) if (!down.has(group.id)) down.set(group.id, group.at === undefined ? space.itemIds.length : space.itemIds.indexOf(group.at) - 0.5);
      const drawn = own.toSorted((a, b) => down.get(a.id)! - down.get(b.id)!);
      if (drawn.some((group, index) => group !== own[index])) space.groups = space.groups.map((group) => (own.includes(group) ? drawn[own.indexOf(group)]! : group));
      orders.set(space.id, [...space.itemIds]);
    }
    this.settledOrder = orders;
    this.settledLast = lasts;
  }

  /** Tabs are about to leave their places: an empty folder that stands before one of them stands before the next that stays. */
  protected leavePlaces(space: Space, leaving: readonly string[]): void {
    for (const group of space.groups) {
      if (group.at === undefined || !leaving.includes(group.at)) continue;
      const next = space.itemIds.slice(space.itemIds.indexOf(group.at) + 1).find((itemId) => !leaving.includes(itemId));
      if (next === undefined) delete group.at;
      else group.at = next;
    }
  }

  /**
   * Normalizes the trays and their landing times before anything is shown or saved. A project has one tray in a space: a
   * second one (a tray moved in from another space) joins the first, which is the one the list draws. A member with no
   * time (added earlier, or by a path that sets the folder directly: a drop, an undo) counts from when it was last in
   * front, else from now. Members that left are forgotten.
   */
  protected settleTrays(): void {
    const now = Date.now();
    for (const space of this.spaces) {
      const trays = new Map<string, TabGroup>();
      for (const group of [...space.groups]) {
        if (group.tray === undefined) continue;
        const first = trays.get(group.tray);
        if (!first) {
          trays.set(group.tray, group);
          continue;
        }
        for (const [memberId, groupId] of Object.entries(space.groupOf)) if (groupId === group.id) space.groupOf[memberId] = first.id;
        first.landed = { ...group.landed, ...first.landed };
        space.groups = space.groups.filter((one) => one !== group);
      }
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
