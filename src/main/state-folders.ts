// StateFolders: AppState's folders: the user's own, a project's folder and its pages, a project's tray of what its agents
// made, drops in the list, moving a folder to another space, and Mozel's own archive mark on a project. Built on
// state-splits.ts.

import { randomUUID } from 'node:crypto';
import { markColour } from '../shared/mark-colour.ts';
import { atHome, type Home } from '../shared/home.ts';
import type { AgentHostId } from '../shared/agent-hosts.ts';
import { foldedUnder, markedIn, sectionKey, type ProjectSection } from '../shared/project-sections.ts';
import { movesIntoTray, TRAY_DAY_KEY } from '../shared/trays.ts';
import { type Space, type ArchivedProject, type TabGroup, type SentTo, PROJECT_PAGE_TITLE, type ProjectItem, type ProjectPage } from '../shared/ipc.ts';
import { QUICK_CHATS } from './state-core.ts';
import { StateSplits } from './state-splits.ts';

export abstract class StateFolders extends StateSplits {
  // ----- tab groups --------------------------------------------------------------------------

  /** A new folder around one item. The item moves to the folder's position. */
  createGroup(itemId: string, name = 'New Folder'): TabGroup | null {
    const space = this.spaceOfItem(itemId);
    if (!space) return null;
    const group: TabGroup = { id: randomUUID(), name: name.trim() || 'New Folder', collapsed: false, favoriteId: null, root: null };
    space.groups.push(group);
    space.groupOf[itemId] = group.id;
    this.emitChange();
    return group;
  }

  /**
   * A project's tray in a space: the left folder holding what the project's agents made and pages kept for it (the right
   * sidebar holds the agents, the left what they made). One per project per space, found by root and created if
   * missing. Its name follows the project's. The front space unless another is named.
   */
  trayFor(root: string, name: string, spaceId: string | null = null): TabGroup {
    const space = (spaceId !== null ? this.getSpace(spaceId) : undefined) ?? this.getActiveSpace();
    const wanted = name.trim().slice(0, 80) || 'Project';
    const had = space.groups.find((group) => group.tray === root);
    if (had) {
      if (had.name !== wanted) {
        had.name = wanted;
        this.emitChange();
      }
      return had;
    }
    const group: TabGroup = { id: randomUUID(), name: wanted, collapsed: false, favoriteId: null, root: null, tray: root };
    space.groups.push(group);
    this.emitChange();
    return group;
  }

  /**
   * A page or board was sent to a project's conversation from the Agent picker. It shows that conversation's mark (the
   * last one it was sent to) and moves into the project's tray in its space, listed under Browser or Board, unless it
   * stays put (`movesIntoTray`: a private space, a tab the user took out of a tray, a place the user gave it). `project`
   * is the conversation's project (root and name), or null. Sending again creates nothing twice. Returns whether it moved.
   */
  sendIntoTray(itemId: string, sent: SentTo, project: { root: string; name: string } | null): boolean {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!space || (item?.kind !== 'web' && item?.kind !== 'board')) return false;
    item.sent = { threadId: sent.threadId, title: sent.title.slice(0, 200), at: sent.at };
    const groupId = space.groupOf[itemId];
    const folder = groupId !== undefined ? space.groups.find((group) => group.id === groupId) : undefined;
    const moves =
      project !== null &&
      movesIntoTray(
        {
          private: space.private,
          stayPut: item.stayPut === true,
          pinned: item.pinned,
          atHome: item.kind === 'web' && (item.favoriteId !== null || item.bookmarkId !== null),
          inSplit: space.splits.some((split) => split.itemIds.includes(itemId)),
          folder: folder ? { tray: folder.tray ?? null } : null,
        },
        project.root,
      );
    if (!moves) {
      this.emitChange();
      return false;
    }
    this.addToGroup(itemId, this.trayFor(project.root, project.name, space.id).id);
    return true;
  }

  /** The current place of each tab (its folder and whether that is a tray), for `keptByHand` after a manual move. */
  placesOf(itemIds: readonly string[]): Map<string, { groupId: string; tray: boolean } | null> {
    return new Map(
      itemIds.map((itemId) => {
        const groupId = this.folderOf(itemId);
        const tray = groupId !== null && this.spaces.some((space) => space.groups.some((group) => group.id === groupId && group.tray !== undefined));
        return [itemId, groupId === null ? null : { groupId, tray }];
      }),
    );
  }

  /**
   * After the user moved tabs by hand (a drop, a folder menu, Move to Space, a dissolved tray), a sent tab that left its
   * tray loses its mark and later sends do not move it. `before` is `placesOf` from before the move.
   */
  keptByHand(before: ReadonlyMap<string, { groupId: string; tray: boolean } | null>): void {
    let changed = false;
    for (const [itemId, was] of before) {
      const item = this.items.get(itemId);
      if ((item?.kind !== 'web' && item?.kind !== 'board') || !item.sent || !was?.tray) continue;
      if (this.items.has(itemId) && this.folderOf(itemId) === was.groupId) continue;
      item.sent = null;
      item.stayPut = true;
      changed = true;
    }
    if (changed) this.emitChange();
  }

  /** Folds or opens a tray's day folder, by its day (`YYYY-MM-DD`). */
  foldTrayDay(groupId: string, key: string, folded: boolean): void {
    const group = this.spaces.flatMap((space) => space.groups).find((one) => one.id === groupId && one.tray !== undefined);
    if (!group || !TRAY_DAY_KEY.test(key)) return;
    group.dayFolds = { ...(group.dayFolds ?? {}), [key]: folded };
    this.emitChange();
  }

  /**
   * A tray's pages (web tabs directly in it, not in a split), with when each landed and whether it must stay regardless
   * of the project's retention: in front, in the space's layout, pinned, at a favorite or bookmark, or in use
   * (`inUse`).
   */
  trayPages(groupId: string): Array<{ id: string; at: number; held: boolean }> {
    this.settleTrays();
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === groupId && group.tray !== undefined));
    const group = space?.groups.find((one) => one.id === groupId);
    if (!space || !group) return [];
    const out: Array<{ id: string; at: number; held: boolean }> = [];
    for (const itemId of space.itemIds) {
      if (space.groupOf[itemId] !== groupId) continue;
      const item = this.items.get(itemId);
      if (item?.kind !== 'web') continue;
      const held = space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false) || item.pinned || atHome(item) || this.inUse(item);
      out.push({ id: itemId, at: group.landed?.[itemId] ?? Date.now(), held });
    }
    return out;
  }

  /** An empty folder in the active space. Folders live until dissolved, even when empty. */
  createEmptyGroup(name = 'New Folder'): TabGroup {
    const space = this.getActiveSpace();
    const group: TabGroup = { id: randomUUID(), name: name.trim() || 'New Folder', collapsed: false, favoriteId: null, root: null };
    space.groups.push(group);
    this.emitChange();
    return group;
  }

  /**
   * A project's folder in the open space, where its tasks' tabs gather among the other tabs. Created when the space has
   * none for that project (the first task, or after the user dissolved it).
   */
  projectGroup(root: string, name: string): TabGroup {
    const group = this.projectGroupIn(this.getActiveSpace(), root, name);
    this.emitChange();
    return group;
  }

  /**
   * A project's folder for things with no window of their own (a T3 Code thread, main/t3/link.ts): where that project's
   * folder already is in a non-private space, else in the front space, never in a private one.
   */
  sharedProjectGroup(root: string, name: string): { group: TabGroup; spaceId: string } | null {
    const open = this.spaces.filter((space) => !space.private);
    const holding = open.find((space) => space.groups.some((group) => group.root === root));
    const active = this.getActiveSpace();
    const space = holding ?? (active.private ? open[0] : active);
    if (!space) return null;
    const group = this.projectGroupIn(space, root, name);
    this.emitChange();
    return { group, spaceId: space.id };
  }

  /**
   * A host's conversation stands in the folder of the project its host has it in: one that stands anywhere else (made a
   * project there, moved by hand, left in no folder) goes into that folder, in its own space. In a split it stays beside
   * what it is shown with, whichever project that is of: it goes home when it leaves (`standAlone`).
   */
  homeConversation(itemId: string, root: string, name: string): void {
    const space = this.spaceOfItem(itemId);
    if (!space || space.private || space.groups.find((group) => group.id === space.groupOf[itemId])?.root === root) return;
    const home = this.projectGroupIn(space, root, name);
    if (!space.splits.some((split) => split.itemIds.includes(itemId))) return void this.addToGroup(itemId, home.id);
    space.groupOf[itemId] = home.id;
    this.emitChange();
  }

  /**
   * Where new things land, by the front space's lens (things belong where they were opened): a project focus means that
   * project, everything or Browsing means no project.
   */
  landingProject(): TabGroup | null {
    const space = this.getActiveSpace();
    const lens = space.lens;
    return lens?.kind === 'project' ? (space.groups.find((group) => group.id === lens.groupId && group.root !== null) ?? null) : null;
  }

  /** Moves a new tab into the landing project (computed before the tab was created, since creating it changes the front). */
  landByMode(itemId: string, project: TabGroup | null): void {
    const space = this.spaceOfItem(itemId);
    if (!project || !space || !space.groups.some((group) => group.id === project.id)) return;
    space.groupOf[itemId] = project.id;
    this.emitChange();
  }

  /**
   * A project folder's page (overview, changes, …), one of each. An open one comes to the front; otherwise it is
   * created in the folder, the overview first among the folder's tabs. With `inSpaceId` (the window's space, from the
   * right sidebar) and the folder in another space, the page moves into that space's folder for the project, as
   * `showHere` moves a tab.
   */
  openProjectPage(groupId: string, page: ProjectPage, threadId: string | null = null, inSpaceId: string | null = null): ProjectItem | null {
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === groupId && group.root !== null));
    const group = space?.groups.find((one) => one.id === groupId);
    if (!space || !group) return null;
    const elsewhere = inSpaceId !== null && inSpaceId !== space.id && this.windowShowing(space.id) === null && this.getSpace(inSpaceId)?.private === space.private;
    for (const item of this.items.values()) {
      if (item.kind !== 'project' || item.groupId !== groupId) continue;
      // The project's own screen is one tab that switches to the requested page. An agent's page is its own tab.
      const own = threadId === null ? !item.threadId : item.threadId === threadId && item.page === page;
      if (!own) continue;
      if (item.page !== page) this.updateItem<ProjectItem>(item.id, { page, title: PROJECT_PAGE_TITLE[page] });
      if (elsewhere) this.moveItemToSpace(item.id, inSpaceId);
      else {
        this.activeSpaceId = space.id;
        this.activateItem(item.id);
      }
      this.emitChange();
      return this.items.get(item.id) as ProjectItem;
    }
    const item: ProjectItem = { kind: 'project', id: randomUUID(), groupId, page, title: PROJECT_PAGE_TITLE[page], pinned: false, threadId };
    const members = this.groupItemIds(groupId);
    this.insertItem(item, { spaceId: space.id });
    space.groupOf[item.id] = groupId;
    // The project's screen comes first in its folder; an agent's page right after that agent's tab.
    const agentTab = threadId === null ? undefined : members.find((id) => { const one = this.items.get(id); return one?.kind === 'agent' && one.threadId === threadId; });
    const at = threadId === null ? members[0] : (agentTab ?? members.at(-1));
    if (at !== undefined) {
      space.itemIds = space.itemIds.filter((id) => id !== item.id);
      const index = space.itemIds.indexOf(at);
      space.itemIds.splice(threadId === null ? index : index + 1, 0, item.id);
    }
    if (elsewhere) this.moveItemToSpace(item.id, inSpaceId);
    this.emitChange();
    return item;
  }

  /**
   * Sets the quick chats root. A quick chats folder still named after its folder on disk (such as "scratch") is renamed
   * QUICK_CHATS. A user-given name stays.
   */
  setQuickRoot(root: string): void {
    this.quickRoot = root;
    let renamed = false;
    for (const space of this.spaces)
      for (const group of space.groups)
        if (group.root === root && group.name === root.split(/[\\/]/).filter(Boolean).at(-1)) {
          group.name = QUICK_CHATS;
          renamed = true;
        }
    if (renamed) this.emitChange();
  }

  /** A member goes into a folder. A tray notes when: its day folder is the day a tab or split landed. */
  private land(space: Space, memberId: string, groupId: string): void {
    const target = space.groups.find((g) => g.id === groupId);
    if (target?.tray !== undefined && space.groupOf[memberId] !== groupId) target.landed = { ...target.landed, [memberId]: Date.now() };
    space.groupOf[memberId] = groupId;
  }

  /** Puts an item or a whole split into a folder. An item inside a split leaves the split first. */
  addToGroup(memberId: string, groupId: string): boolean {
    const found = this.findSplit(memberId);
    let space = found?.space ?? this.spaceOfItem(memberId);
    // A folder of another space (the right sidebar lists every space's projects): a tab moves there first, quietly. A
    // split stays in its space.
    const holding = this.spaces.find((one) => one.groups.some((g) => g.id === groupId));
    if (space && holding && holding.id !== space.id && !found && this.moveItemToSpace(memberId, holding.id, true)) space = holding;
    if (!space || !space.groups.some((g) => g.id === groupId)) return false;
    const moving = found ? found.split.itemIds : [memberId];
    if (found?.split.pinned) this.pinSplit(memberId, false);
    if (!found) {
      const item = this.items.get(memberId);
      // A conversation's pin is a right-sidebar row, not a list position, so it stays pinned inside its project's folder.
      if (item?.pinned && (item.kind !== 'agent' || space.groups.find((g) => g.id === groupId)?.root === null)) this.pinItem(memberId, false);
      this.leaveSplit(space, memberId);
    }
    this.leavePlaces(space, moving);
    this.land(space, memberId, groupId);
    // Keep members together: place the new member right after the folder's last item.
    const others = this.groupItemIds(groupId).filter((id) => !moving.includes(id));
    const anchorId = others.length ? others[others.length - 1] : null;
    if (anchorId) {
      const rest = space.itemIds.filter((id) => !moving.includes(id));
      const at = rest.indexOf(anchorId) + 1;
      space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    } else {
      // An empty folder put somewhere by hand stays there, and its first tab comes to it.
      const place = space.groups.find((g) => g.id === groupId)?.at;
      const rest = space.itemIds.filter((id) => !moving.includes(id));
      const at = place === undefined ? -1 : rest.indexOf(place);
      if (at >= 0) space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    }
    this.emitChange();
    return true;
  }

  /** A page of a tray opened again lands there anew: it stands under today, and what the project keeps counts it from now. */
  landAgain(itemId: string): void {
    const space = this.spaceOfItem(itemId);
    const tray = space?.groups.find((group) => group.id === space.groupOf[itemId] && group.tray !== undefined);
    if (!tray) return;
    tray.landed = { ...(tray.landed ?? {}), [itemId]: Date.now() };
    this.emitChange();
  }

  removeFromGroup(memberId: string): void {
    const space = this.findSplit(memberId)?.space ?? this.spaceOfItem(memberId);
    if (!space || !(memberId in space.groupOf)) return;
    this.leaveGroup(space, memberId);
    this.emitChange();
  }

  renameGroup(groupId: string, name: string): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (group) {
        group.name = name.trim() || group.name;
        const favorite = group.favoriteId ? this.favorites.find((f) => f.id === group.favoriteId) : undefined;
        if (favorite?.folder) {
          favorite.title = group.name;
          favorite.folder = { ...favorite.folder, name: group.name };
        }
        this.emitChange();
        return;
      }
    }
  }

  /** Sets the colour of a folder's sign, or none. */
  setGroupColour(groupId: string, colour: string | null): void {
    const next = markColour(colour);
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (!group) continue;
      if ((group.colour ?? null) === next) return;
      if (next) group.colour = next;
      else delete group.colour;
      this.emitChange();
      return;
    }
  }

  toggleGroup(groupId: string, hostId?: AgentHostId): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (group) {
        // A project folded in one host's section: only that section changes.
        if (hostId !== undefined && group.root !== null) {
          group.hostFolds = { ...(group.hostFolds ?? {}), [hostId]: !foldedUnder(group, hostId) };
          this.emitChange();
          return;
        }
        group.collapsed = !group.collapsed;
        // A collapsed group hides its rows: the active item moves out of it so something is shown.
        if (group.collapsed && space.activeItemId && this.folderOfItem(space, space.activeItemId) === groupId) space.activeItemId = this.besideFolded(space, space.activeItemId) ?? space.activeItemId;
        this.emitChange();
        return;
      }
    }
  }

  /**
   * The tab that takes the front when the folder around the one in front folds: the next of the left list that is in
   * sight, else the one before it; null when there is none. Never a project's tab or a conversation: those stand in the
   * right sidebar, where a fold (per host) moves nothing.
   */
  private besideFolded(space: Space, itemId: string): string | null {
    const groupOf = (id: string): TabGroup | undefined => {
      const groupId = this.folderOfItem(space, id);
      return space.groups.find((group) => group.id === groupId);
    };
    const inSight = (id: string): boolean => {
      const item = this.items.get(id);
      const group = groupOf(id);
      return !(item?.kind === 'agent' && item.quick !== true) && !atHome(item) && (group === undefined || (group.root === null && !group.collapsed));
    };
    const at = space.itemIds.indexOf(itemId);
    return space.itemIds.slice(at + 1).find(inSight) ?? space.itemIds.slice(0, at).findLast(inSight) ?? null;
  }

  /** Dissolves the group; its items stay open. */
  ungroup(groupId: string): void {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      space.groups = space.groups.filter((g) => g.id !== groupId);
      this.forgetLens(space, groupId);
      for (const [itemId, gid] of Object.entries(space.groupOf)) if (gid === groupId) delete space.groupOf[itemId];
      // A project's pages go with its folder.
      for (const item of [...this.items.values()]) if (item.kind === 'project' && item.groupId === groupId) this.closeItem(item.id);
      this.emitChange();
      return;
    }
  }

  /** A folder was removed: a lens focused on it ends and the list shows everything. */
  private forgetLens(space: Space, groupId: string): void {
    if (space.lens?.kind === 'project' && space.lens.groupId === groupId) space.lens = null;
  }

  /**
   * One sidebar drop. `anchor` is the item the member landed next to (null means the end). The member takes that place's
   * folder and pinned state, a tab leaves its split, and a folder's tabs (and its splits' panes) move as one block and
   * never nest in another folder. A member placed by hand at the list's top level defines the arranged order, so a sorted
   * view switches to it in the same change (inside a folder or among pinned items the arranged order applies in every
   * view, and the view stays). `spaceId` is the space of the list that received the drop (the right sidebar lists every
   * space's projects): a tab from another space moves there first, quietly. A split or folder lands in its own space only.
   * `beside`: let go above or below a folder with no tab in it, which stands before a tab (`TabGroup.at`) and has none to
   * be the anchor.
   */
  dropMember(kind: 'item' | 'split' | 'group', id: string, anchor: string | null, after: boolean, groupId: string | null, pinned: boolean, spaceId: string | null = null, beside: { groupId: string; after: boolean } | null = null): boolean {
    let space = kind === 'item' ? this.spaceOfItem(id) : kind === 'split' ? this.findSplit(id)?.space : this.spaces.find((s) => s.groups.some((g) => g.id === id));
    if (!space) return false;
    if (kind === 'item' && spaceId !== null && spaceId !== space.id) {
      const target = this.getSpace(spaceId);
      if (!target || !this.moveItemToSpace(id, target.id, true)) return false;
      space = target;
    }
    const byHand = kind === 'group' || (groupId === null && !pinned);
    if (anchor !== null && !space.itemIds.includes(anchor)) return false;
    if (groupId !== null && !space.groups.some((g) => g.id === groupId)) return false;
    const empty = beside ? space.groups.find((g) => g.id === beside.groupId && this.groupItemIds(g.id).length === 0) : undefined;
    // The folder it leaves, and what that holds before it goes.
    const left = kind === 'group' ? undefined : space.groups.find((g) => g.id === this.folderOf(id));
    const leftHeld = left ? this.groupItemIds(left.id) : [];
    let moving: string[];
    if (kind === 'item') {
      if (groupId !== null && anchor === null) return false;
      this.leaveSplit(space, id);
      const item = this.items.get(id);
      if (!item) return false;
      // Whatever lands among the tabs becomes a list tab, wherever it belonged before.
      if (item.kind === 'web') {
        item.favoriteId = null;
        item.bookmarkId = null;
      }
      if (groupId) this.land(space, id, groupId);
      else delete space.groupOf[id];
      // A quick chat is pinned as by its menu. A project's conversation is pinned on the right alone, wherever its row goes.
      if (item.kind !== 'agent') item.pinned = pinned;
      else if (item.quick === true && item.pinned !== pinned) this.pinConversation(item, space, pinned);
      moving = [id];
    } else if (kind === 'split') {
      const split = space.splits.find((sp) => sp.id === id);
      if (!split) return false;
      split.pinned = pinned;
      if (groupId) this.land(space, id, groupId);
      else delete space.groupOf[id];
      moving = [...split.itemIds];
    } else {
      if (groupId === id) return false;
      moving = this.groupItemIds(id);
      // A folder dropped among another folder's rows lands next to that whole folder.
      if (anchor !== null) {
        const anchorGroup = this.folderOfItem(space, anchor);
        if (anchorGroup && anchorGroup !== id) {
          const block = this.groupItemIds(anchorGroup);
          anchor = after ? (block[block.length - 1] ?? anchor) : (block[0] ?? anchor);
        }
      }
    }
    // Splits and folders dropped among another split's rows land beside that split.
    if (kind !== 'item' && anchor !== null) {
      const anchorSplit = space.splits.find((sp) => sp.itemIds.includes(anchor!));
      if (anchorSplit && !moving.includes(anchor)) anchor = after ? anchorSplit.itemIds[anchorSplit.itemIds.length - 1]! : anchorSplit.itemIds[0]!;
    }
    // Folders with no tab in them stand before a tab. Those that stand before one that goes now, and the folder this very
    // drop empties, stand before the next that stays.
    this.leavePlaces(space, moving);
    if (left && left.root === null && left.tray === undefined && left.id !== groupId && leftHeld.every((itemId) => moving.includes(itemId))) {
      const next = space.itemIds.slice(space.itemIds.indexOf(leftHeld.at(-1)!) + 1).find((itemId) => !moving.includes(itemId));
      if (next !== undefined) left.at = next;
    }
    // (Asked for now: what goes may have been the tab that folder stood before.)
    if (empty) {
      anchor = empty.at ?? null;
      after = false;
    }
    if (kind === 'group' && moving.length === 0) {
      this.placeEmpty(space, id, anchor, after, empty && beside ? { group: empty, after: beside.after } : null);
      space.order = 'arranged';
      this.emitChange();
      return true;
    }
    // Let go right before a tab, or at the end, it lands under the empty folders there, or between two of them.
    if (anchor === null ? groupId === null && !pinned : !after && !moving.includes(anchor)) this.landUnder(space, anchor, moving[0]!, empty && beside ? { group: empty, after: beside.after } : null);
    const rest = space.itemIds.filter((itemId) => !moving.includes(itemId));
    let at: number;
    if (anchor === null || moving.includes(anchor)) {
      // End of the pinned region when pinning, end of the list otherwise.
      at = pinned ? this.pinnedEnd(space, rest) : rest.length;
    } else {
      at = rest.indexOf(anchor) + (after ? 1 : 0);
    }
    space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (byHand) space.order = 'arranged';
    this.emitChange();
    return true;
  }

  /** The empty folders that stand before `anchor` (null: at the end), in the order they are drawn. */
  private emptyBefore(space: Space, anchor: string | null): TabGroup[] {
    return space.groups.filter((g) => g.root === null && g.tray === undefined && (g.at ?? null) === anchor && this.groupItemIds(g.id).length === 0);
  }

  /** An empty folder let go next to `anchor` (null: at the end), or above or below another empty folder. */
  private placeEmpty(space: Space, groupId: string, anchor: string | null, after: boolean, beside: { group: TabGroup; after: boolean } | null): void {
    const group = space.groups.find((g) => g.id === groupId)!;
    const at = anchor === null ? null : after ? (space.itemIds[space.itemIds.indexOf(anchor) + 1] ?? null) : anchor;
    const there = this.emptyBefore(space, at).filter((one) => one !== group);
    // After a tab it is the first of the empty folders under that tab, before one the last of those above it.
    const next = beside ? (beside.after ? there[there.indexOf(beside.group) + 1] : beside.group) : after ? there[0] : undefined;
    space.groups = space.groups.filter((one) => one !== group);
    space.groups.splice(next ? space.groups.indexOf(next) : space.groups.length, 0, group);
    if (at === null) delete group.at;
    else group.at = at;
  }

  /** `first` lands right before `anchor` (null: at the end): the empty folders above the place it was let go at stand before it now. */
  private landUnder(space: Space, anchor: string | null, first: string, beside: { group: TabGroup; after: boolean } | null): void {
    const there = this.emptyBefore(space, anchor);
    const above = beside ? there.slice(0, there.indexOf(beside.group) + (beside.after ? 1 : 0)) : there;
    for (const group of above) group.at = first;
  }

  /** The folder an item belongs to, directly or through its split. */
  private folderOfItem(space: Space, itemId: string): string | null {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return (split ? space.groupOf[split.id] : space.groupOf[itemId]) ?? null;
  }

  /**
   * The other tabs of the place a tab stands in (its folder, or the tabs in no folder), for Close Others. What stands
   * apart is not among them: a pinned tab, a pinned split's panes, a tab shown at a favorite or a bookmark (it is no row).
   */
  othersBeside(itemId: string): string[] {
    const space = this.spaceOfItem(itemId);
    if (!space) return [];
    const place = this.folderOf(itemId);
    return space.itemIds.filter((id) => id !== itemId && !this.isPinnedPlace(space, id) && !atHome(this.items.get(id)) && this.folderOf(id) === place);
  }

  /** Moves a folder with everything in it (tabs and splits) to another space, appended. */
  moveGroupToSpace(groupId: string, spaceId: string): boolean {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const target = this.getSpace(spaceId);
    if (!space || !target || space.id === target.id) return false;
    const group = space.groups.find((g) => g.id === groupId)!;
    const members = this.groupMembers(groupId);
    const ids = this.groupItemIds(groupId);
    space.groups = space.groups.filter((g) => g.id !== groupId);
    this.forgetLens(space, groupId);
    const index = space.itemIds.findIndex((id) => ids.includes(id));
    space.itemIds = space.itemIds.filter((id) => !ids.includes(id));
    if (space.activeItemId && ids.includes(space.activeItemId)) space.activeItemId = this.neighbourAt(space, index);
    // If the other space already has a folder for the project, everything joins it (one folder per project).
    const joins = group.root ? (target.groups.find((g) => g.root === group.root) ?? null) : null;
    for (const memberId of members) {
      delete space.groupOf[memberId];
      const split = space.splits.find((sp) => sp.id === memberId);
      if (split) {
        space.splits = space.splits.filter((sp) => sp.id !== memberId);
        target.splits.push({ ...split, pinned: false, favoriteId: this.keepsFavorite(split.favoriteId, target) });
      }
      target.groupOf[memberId] = joins ? joins.id : groupId;
    }
    // Panes of its splits that are the folder's own go on being so.
    for (const id of ids) {
      if (space.groupOf[id] === groupId) target.groupOf[id] = joins ? joins.id : groupId;
      delete space.groupOf[id];
    }
    for (const [id, group] of Object.entries(space.groupOf)) if (group === groupId) delete space.groupOf[id];
    for (const id of ids) {
      const item = this.items.get(id);
      if (item && item.kind !== 'agent') item.pinned = false;
    }
    group.favoriteId = this.keepsFavorite(group.favoriteId, target);
    if (!joins) target.groups.push(group);
    target.itemIds.push(...ids);
    if (ids[0]) target.activeItemId = ids[0];
    this.activeSpaceId = target.id;
    if (space.private) this.mirrorPins();
    this.emitChange();
    return true;
  }

  /**
   * A tab let go on the favorites or the bookmarks is shown there from then on, wherever it stood: it leaves its folder,
   * its split or the pinned tabs, which a page kept by a key or a menu does not (`keepItem`).
   */
  carryHome(itemId: string, home: Home): boolean {
    if (this.keepItem(itemId, home)) return true;
    const space = this.getActiveSpace();
    if (!space.itemIds.includes(itemId)) return false;
    this.leaveSplit(space, itemId);
    this.leaveGroup(space, itemId);
    this.pinItem(itemId, false);
    return this.keepItem(itemId, home);
  }

  /** Opens or closes every folder and split of the active space. */
  collapseAll(collapsed: boolean): void {
    const space = this.getActiveSpace();
    for (const g of space.groups) {
      g.collapsed = collapsed;
      // Every section too.
      delete g.hostFolds;
    }
    for (const sp of space.splits) sp.collapsed = collapsed;
    if (collapsed && space.activeItemId && this.folderOfItem(space, space.activeItemId)) space.activeItemId = this.besideFolded(space, space.activeItemId) ?? space.activeItemId;
    this.emitChange();
  }

  // ----- archived projects -------------------------------------------------------------------

  /**
   * Archives a project with Mozel's own mark: its folder moves from the right sidebar's list to its Archived section, in
   * every space. Nothing is closed, moved or deleted. False when already archived.
   */
  archiveProject(root: string, name: string, now = Date.now(), section?: ProjectSection): boolean {
    // Per right-sidebar section: a host's, or Mozel's own (null). A mark without a section applies to every one of them.
    const key = section === undefined ? `*|${root}` : sectionKey(root, section);
    if (this.archivedProjects.has(key)) return false;
    this.archivedProjects.set(key, { root, name: name.trim().slice(0, 80) || (root.split(/[\\/]/).filter(Boolean).pop() ?? root), archivedAt: now, ...(section !== undefined ? { hostId: section } : {}) });
    this.emitChange();
    return true;
  }

  /** Removes Mozel's mark from a project in one section (none given: the mark for every section). False when it had none. */
  unarchiveProject(root: string, section?: ProjectSection): boolean {
    if (!this.archivedProjects.delete(section === undefined ? `*|${root}` : sectionKey(root, section))) return false;
    this.emitChange();
    return true;
  }

  /** Whether Mozel's mark hides the project in this section (none given: in any). */
  isProjectArchived(root: string, section?: ProjectSection): boolean {
    const marks = [...this.archivedProjects.values()];
    return section === undefined ? marks.some((mark) => mark.root === root) : markedIn(marks, root, section);
  }

  /** Mozel's archived projects, newest first. */
  listArchivedProjects(): ArchivedProject[] {
    return [...this.archivedProjects.values()].sort((a, b) => b.archivedAt - a.archivedAt).map((one) => ({ ...one }));
  }

  /** Whether any non-private space has a folder for this project. */
  hasProjectFolder(root: string): boolean {
    return this.spaces.some((space) => !space.private && space.groups.some((group) => group.root === root));
  }
}
