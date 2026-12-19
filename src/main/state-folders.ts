// StateFolders: AppState's folders: the user's own, a project's folder and its pages, a project's tray of what its agents
// made, drops in the list, moving a folder to another space, and Mozel's own archive mark on a project. Built on
// state-splits.ts.

import { randomUUID } from 'node:crypto';
import { markColour } from '../shared/mark-colour.ts';
import { atHome } from '../shared/home.ts';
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
   * of the project's retention: in front, in the space's layout, pinned, or at a favorite or bookmark.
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
      const held = space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false) || item.pinned || atHome(item);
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
   * A project folder's page (overview, changes, automations), one of each. An open one comes to the front; otherwise it is
   * created in the folder, the overview first among the folder's tabs. With `inSpaceId` (the window's space, from the
   * right sidebar) and the folder in another space, the page moves into that space's folder for the project, as
   * `showHere` moves a tab.
   */
  openProjectPage(groupId: string, page: ProjectPage, threadId: string | null = null, inSpaceId: string | null = null): ProjectItem | null {
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === groupId && group.root !== null));
    const group = space?.groups.find((one) => one.id === groupId);
    if (!space || !group) return null;
    const elsewhere = inSpaceId !== null && inSpaceId !== space.id && this.windowShowing(space.id) === null && this.getSpace(inSpaceId) !== undefined;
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
    if (!found) {
      const item = this.items.get(memberId);
      // A conversation's pin is a right-sidebar row, not a list position, so it stays pinned inside a folder.
      if (item?.pinned && item.kind !== 'agent') this.pinItem(memberId, false);
      this.leaveSplit(space, memberId);
    }
    // A tray records when each tab landed, which decides its day folder.
    const target = space.groups.find((g) => g.id === groupId);
    if (target?.tray !== undefined && space.groupOf[memberId] !== groupId) target.landed = { ...(target.landed ?? {}), [memberId]: Date.now() };
    space.groupOf[memberId] = groupId;
    // Keep members together: place the new member right after the folder's last item.
    const others = this.groupItemIds(groupId).filter((id) => !moving.includes(id));
    const anchorId = others.length ? others[others.length - 1] : null;
    if (anchorId) {
      const rest = space.itemIds.filter((id) => !moving.includes(id));
      const at = rest.indexOf(anchorId) + 1;
      space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    }
    this.emitChange();
    return true;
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
        if (group.collapsed && space.activeItemId && space.groupOf[space.activeItemId] === groupId) {
          const outside = space.itemIds.find((id) => space.groupOf[id] !== groupId);
          if (outside) space.activeItemId = outside;
        }
        this.emitChange();
        return;
      }
    }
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
   */
  dropMember(kind: 'item' | 'split' | 'group', id: string, anchor: string | null, after: boolean, groupId: string | null, pinned: boolean, spaceId: string | null = null): boolean {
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
      item.pinned = pinned;
      if (groupId) space.groupOf[id] = groupId;
      else delete space.groupOf[id];
      moving = [id];
    } else if (kind === 'split') {
      const split = space.splits.find((sp) => sp.id === id);
      if (!split) return false;
      split.pinned = pinned;
      if (groupId) space.groupOf[id] = groupId;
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
      if (moving.length === 0) {
        // An empty folder has no rows to move; reorder it among the folders instead.
        const groups = space.groups;
        const from = groups.findIndex((g) => g.id === id);
        const [group] = groups.splice(from, 1);
        if (group) groups.push(group);
        if (byHand) space.order = 'arranged';
        this.emitChange();
        return true;
      }
    }
    // Splits and folders dropped among another split's rows land beside that split.
    if (kind !== 'item' && anchor !== null) {
      const anchorSplit = space.splits.find((sp) => sp.itemIds.includes(anchor!));
      if (anchorSplit && !moving.includes(anchor)) anchor = after ? anchorSplit.itemIds[anchorSplit.itemIds.length - 1]! : anchorSplit.itemIds[0]!;
    }
    const rest = space.itemIds.filter((itemId) => !moving.includes(itemId));
    let at: number;
    if (anchor === null || moving.includes(anchor)) {
      // End of the pinned region when pinning, end of the list otherwise.
      at = pinned ? rest.filter((itemId) => this.isPinnedPlace(space, itemId)).length : rest.length;
    } else {
      at = rest.indexOf(anchor) + (after ? 1 : 0);
    }
    space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (byHand) space.order = 'arranged';
    this.emitChange();
    return true;
  }

  /** The folder an item belongs to, directly or through its split. */
  private folderOfItem(space: Space, itemId: string): string | null {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return (split ? space.groupOf[split.id] : space.groupOf[itemId]) ?? null;
  }

  private isPinnedPlace(space: Space, itemId: string): boolean {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return split ? split.pinned : this.items.get(itemId)?.pinned === true;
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
    space.itemIds = space.itemIds.filter((id) => !ids.includes(id));
    if (space.activeItemId && ids.includes(space.activeItemId)) space.activeItemId = space.itemIds[0] ?? null;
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
    for (const id of ids) {
      const item = this.items.get(id);
      if (item) item.pinned = false;
    }
    group.favoriteId = this.keepsFavorite(group.favoriteId, target);
    if (!joins) target.groups.push(group);
    target.itemIds.push(...ids);
    if (ids[0]) target.activeItemId = ids[0];
    this.activeSpaceId = target.id;
    this.emitChange();
    return true;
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
    if (collapsed && space.activeItemId && this.folderOfItem(space, space.activeItemId)) {
      const outside = space.itemIds.find((id) => !this.folderOfItem(space, id));
      if (outside) space.activeItemId = outside;
    }
    this.emitChange();
  }

  // ----- archived projects -------------------------------------------------------------------

  /**
   * Archives a project with Mozel's own mark: its folder moves from the right sidebar's list to its Archived section, in
   * every space. Nothing is closed, moved or deleted. False when already archived.
   */
  archiveProject(root: string, name: string, now = Date.now(), section?: ProjectSection): boolean {
    // Per right-sidebar section: a host's, or Mozel's own (null). Without a section, a legacy mark that applies to every
    // section (only marks read from an older profile have none).
    const key = section === undefined ? `*|${root}` : sectionKey(root, section);
    if (this.archivedProjects.has(key)) return false;
    this.archivedProjects.set(key, { root, name: name.trim().slice(0, 80) || (root.split(/[\\/]/).filter(Boolean).pop() ?? root), archivedAt: now, ...(section !== undefined ? { hostId: section } : {}) });
    this.emitChange();
    return true;
  }

  /** Removes Mozel's mark from a project in one section (none: the legacy all-sections mark). False when it had none. */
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
