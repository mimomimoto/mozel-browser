// StateSplits: AppState's splits, tabs shown side by side: making them, arranging and resizing their panes, closing a
// split and reopening it as one, moving one to another space. Built on state-tabs.ts.

import { randomUUID } from 'node:crypto';
import type { SavedSplit, Split, Space } from '../shared/ipc.ts';
import { MAX_PANES, clampRatio, countLeaves, flipSplit, fromPreset, hasLeaf, leaves, removeLeaf, replaceLeaf, resetRatios, setRatio, splitLeaf, swapLeaves, leaf, type Tree, balancedTree, largestLeaf, splitLeafAuto, arrange, type ArrangePattern, type InsertZone, type Rect, type LayoutKind, type EdgeZone } from '../shared/layout.ts';
import { StateTabs } from './state-tabs.ts';

const CLOSED_SPLITS_LIMIT = 10;

/** Gap between panes in the stage (matches the renderer's GAP), for proportion maths only. */
const STAGE_GAP = 6;

export abstract class StateSplits extends StateTabs {
  // ----- splits (layouts) --------------------------------------------------------------------

  /**
   * Installs a tree as the shown split (null or one leaf means no split). The split holding the active item is replaced
   * when it shares a pane with the tree (a preset over the front tab); otherwise the split holding one of the tree's
   * items, else a new split. Items taken from other splits leave them (a split left with one pane dissolves). Keeps the
   * active item inside. A new split goes in the folder of its first tab that has one (so dropping a project's tab onto
   * another does not create a split outside the project), and its tabs are unpinned, as when a tab joins a split through
   * its header.
   */
  private setRoot(space: Space, root: Tree<string> | null, name?: string): void {
    const current = this.activeSplitOf(space);
    if (!root || countLeaves(root) < 2) {
      const only = root ? leaves(root)[0] : undefined;
      if (current) this.dropSplit(space, current.id);
      if (only && space.itemIds.includes(only)) space.activeItemId = only;
      return;
    }
    const itemIds = leaves(root);
    // Two tabs dropped together while another split is in front leave that split intact.
    const shares = (split: Split): boolean => split.itemIds.some((id) => itemIds.includes(id));
    const target = (current && shares(current) ? current : null) ?? space.splits.find(shares) ?? null;
    // The tabs' folder, read before any of them leaves its split.
    const folder = target ? null : (itemIds.map((id) => this.folderOf(id)).find((groupId) => groupId !== null) ?? null);
    for (const id of itemIds) if (this.items.get(id)?.pinned) this.pinItem(id, false);
    for (const other of [...space.splits]) {
      if (other === target) continue;
      let pruned: Tree<string> | null = other.root;
      for (const id of itemIds) if (pruned) pruned = removeLeaf(pruned, id);
      if (!pruned || countLeaves(pruned) < 2) this.dropSplit(space, other.id);
      else if (pruned !== other.root) {
        other.root = pruned;
        other.itemIds = leaves(pruned);
      }
    }
    if (target) {
      for (const gone of target.itemIds) if (!itemIds.includes(gone)) this.standAlone(space, target.id, gone);
      target.root = root;
      target.itemIds = itemIds;
      if (name) target.name = name;
    } else {
      const split: Split = { id: randomUUID(), name: name?.trim() || 'Split', root, itemIds, collapsed: false, pinned: false, favoriteId: null };
      space.splits.push(split);
      if (folder && space.groups.some((group) => group.id === folder)) space.groupOf[split.id] = folder;
    }
    if (!space.activeItemId || !itemIds.includes(space.activeItemId)) space.activeItemId = itemIds[0]!;
  }

  private activeSplitOf(space: Space): Split | null {
    return space.splits.find((sp) => space.activeItemId !== null && sp.itemIds.includes(space.activeItemId)) ?? null;
  }

  getSplit(splitId: string): Split | undefined {
    return this.findSplit(splitId)?.split;
  }

  renameSplit(splitId: string, name: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    found.split.name = name.trim() || found.split.name;
    const favorite = found.split.favoriteId ? this.favorites.find((f) => f.id === found.split.favoriteId) : undefined;
    if (favorite?.split) {
      favorite.title = found.split.name;
      favorite.split = { ...favorite.split, name: found.split.name };
    }
    this.emitChange();
  }

  toggleSplit(splitId: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    found.split.collapsed = !found.split.collapsed;
    this.emitChange();
  }

  /** Shows the split: its most recently used pane becomes the active item. */
  activateSplit(splitId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const recent = [...found.split.itemIds].sort((a, b) => (this.lastActive.get(b) ?? 0) - (this.lastActive.get(a) ?? 0))[0];
    return recent ? this.activateItem(recent) : false;
  }

  /** Appends an item as a new pane right of the split's last pane. */
  addToSplit(splitId: string, itemId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found || !found.space.itemIds.includes(itemId) || found.split.itemIds.includes(itemId) || found.split.itemIds.length >= MAX_PANES) return false;
    const { space, split } = found;
    const item = this.items.get(itemId);
    if (item?.pinned) this.pinItem(itemId, false);
    this.leaveSplit(space, itemId);
    if (!space.splits.includes(split)) return false; // leaving dissolved it (should not happen)
    // The newcomer splits the largest pane along its longer side, so three panes make a T and four a 2×2.
    const target = largestLeaf(split.root, this.stageBox(), STAGE_GAP)?.value ?? split.itemIds[split.itemIds.length - 1]!;
    split.root = splitLeafAuto(split.root, target, itemId, this.stageBox(), STAGE_GAP);
    split.itemIds = leaves(split.root);
    space.activeItemId = itemId;
    this.emitChange();
    return true;
  }

  /** Takes an item out of its split; it stays open as a plain tab right after the split. */
  removeFromSplit(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!space || !split) return false;
    this.standAlone(space, split.id, itemId);
    this.leaveSplit(space, itemId);
    this.emitChange();
    return true;
  }

  /** Moves every pane of the split so the block sits at `toIndex` in the list (reading order). */
  moveSplit(splitId: string, toIndex: number): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    const { space, split } = found;
    const rest = space.itemIds.filter((id) => !split.itemIds.includes(id));
    const to = Math.max(0, Math.min(rest.length, toIndex));
    space.itemIds = [...rest.slice(0, to), ...split.itemIds, ...rest.slice(to)];
    this.emitChange();
  }

  override pinSplit(splitId: string, pinned: boolean): void {
    const found = this.findSplit(splitId);
    if (!found || found.split.pinned === pinned) return;
    found.split.pinned = pinned;
    // Pinned splits go at the front of the list, after pinned tabs; unpinned ones at the first open position.
    const { space, split } = found;
    const rest = space.itemIds.filter((id) => !split.itemIds.includes(id));
    const at = this.pinnedEnd(space, rest);
    space.itemIds = [...rest.slice(0, at), ...split.itemIds, ...rest.slice(at)];
    this.emitChange();
  }

  /** ⌃⌘] / ⌃⌘[: shows the next or previous split of the active space (list order, wrapping). */
  cycleSplit(delta: 1 | -1): boolean {
    const space = this.getActiveSpace();
    const ordered = [...space.splits].sort((a, b) => space.itemIds.indexOf(a.itemIds[0]!) - space.itemIds.indexOf(b.itemIds[0]!));
    if (ordered.length === 0) return false;
    const current = this.activeSplitOf(space);
    const index = current ? ordered.indexOf(current) : -1;
    const next = index === -1 ? (delta === 1 ? ordered[0] : ordered[ordered.length - 1]) : ordered[(index + delta + ordered.length) % ordered.length];
    return next ? this.activateSplit(next.id) : false;
  }

  /**
   * The split as it stands, before its tabs are closed: told when they were, it is listed as closed and comes back as one.
   * Where one of them stayed (the question was answered with no, a page asked to be kept) nothing is listed.
   */
  closingSplit(splitId: string): (() => void) | null {
    const saved = this.savedSplitOf(splitId);
    const found = this.findSplit(splitId);
    if (!saved || !found) return null;
    const { id: spaceId, private: isPrivate } = found.space;
    const itemIds = [...found.split.itemIds];
    return () => {
      if (itemIds.some((id) => this.items.has(id)) || !this.getSpace(spaceId)) return;
      this.closedSplits.push({ id: randomUUID(), saved, spaceId, private: isPrivate, itemIds, order: (this.closings += 1) });
      if (this.closedSplits.length > CLOSED_SPLITS_LIMIT) this.closedSplits.shift();
      this.emitChange();
    };
  }

  /** Takes a closed split off the list to reopen it, where it was: its space becomes the open one first. Its tabs come with it and are listed no more. */
  takeClosedSplit(closedId: string): SavedSplit | null {
    const index = this.closedSplits.findIndex((c) => c.id === closedId && this.closedHere(c));
    if (index === -1) return null;
    const [entry] = this.closedSplits.splice(index, 1);
    if (entry && this.getSpace(entry.spaceId)) this.activeSpaceId = entry.spaceId;
    const own = new Set(entry?.itemIds);
    this.closed = this.closed.filter((one) => !own.has(one.item.id));
    this.emitChange();
    return entry?.saved ?? null;
  }

  /** Dissolves the split; its items stay open as tabs. */
  dissolveSplit(splitId: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    this.dropSplit(found.space, splitId);
    this.emitChange();
  }

  /** Creates a split from a tree of items of the active space (a saved split). */
  createSplitFromTree(root: Tree<string>, name?: string): Split | null {
    const space = this.getActiveSpace();
    const ids = leaves(root);
    if (ids.length < 2 || ids.some((id) => !space.itemIds.includes(id))) return null;
    const same = space.splits.find((sp) => sp.itemIds.length === ids.length && sp.itemIds.every((id) => ids.includes(id)));
    if (same) {
      same.root = root;
      same.itemIds = ids;
      if (name) same.name = name;
      this.activateSplit(same.id);
      this.emitChange();
      return same;
    }
    for (const id of ids) {
      const item = this.items.get(id);
      if (item?.pinned) this.pinItem(id, false);
      this.leaveSplit(space, id);
    }
    const split: Split = { id: randomUUID(), name: name?.trim() || 'Split', root, itemIds: ids, collapsed: false, pinned: false, favoriteId: null };
    space.splits.push(split);
    // Keep the panes together in the list, at the first pane's position.
    const first = Math.min(...ids.map((id) => space.itemIds.indexOf(id)));
    const rest = space.itemIds.filter((id) => !ids.includes(id));
    const to = Math.min(first, rest.length);
    space.itemIds = [...rest.slice(0, to), ...ids, ...rest.slice(to)];
    space.activeItemId = ids[0]!;
    this.emitChange();
    return split;
  }

  /** One of the five presets, filled from the active item outwards. */
  setLayout(kind: LayoutKind, itemIds: string[] = [], ratio?: number): boolean {
    const space = this.getActiveSpace();
    if (kind === 'single') {
      if (!this.activeSplitOf(space)) return false;
      this.setRoot(space, null);
      this.emitChange();
      return true;
    }
    const wanted = { columns: 2, rows: 2, triple: 3, grid: 4 }[kind];
    const chosen: string[] = [];
    for (const itemId of itemIds) if (space.itemIds.includes(itemId) && !chosen.includes(itemId)) chosen.push(itemId);
    if (space.activeItemId && !chosen.includes(space.activeItemId) && chosen.length < wanted) chosen.unshift(space.activeItemId);
    const activeIndex = space.activeItemId ? space.itemIds.indexOf(space.activeItemId) : 0;
    for (let offset = 1; chosen.length < wanted && offset < space.itemIds.length; offset++) {
      for (const candidate of [space.itemIds[activeIndex + offset], space.itemIds[activeIndex - offset]]) {
        if (candidate && !chosen.includes(candidate) && chosen.length < wanted) chosen.push(candidate);
      }
    }
    if (chosen.length < wanted) return false;
    const root = fromPreset(kind, chosen.slice(0, wanted), ratio ?? 0.5);
    if (!root) return false;
    this.setRoot(space, root);
    this.emitChange();
    return true;
  }

  setSplitRatio(nodeId: string, ratio: number): void {
    const split = this.activeSplitOf(this.getActiveSpace());
    if (!split) return;
    split.root = setRatio(split.root, nodeId, clampRatio(ratio));
    this.emitChange();
  }

  flipSplit(splitId: string): void {
    const space = this.getActiveSpace();
    if (!space.layout) return;
    this.setRoot(space, flipSplit(space.layout.root, splitId));
    this.emitChange();
  }

  resetLayoutRatios(): void {
    const split = this.activeSplitOf(this.getActiveSpace());
    if (!split) return;
    split.root = resetRatios(split.root);
    this.emitChange();
  }

  /** Puts `itemId` into pane `pane` (reading order) of the current layout, swapping if already shown. */
  assignPane(pane: number, itemId: string): void {
    const space = this.getActiveSpace();
    if (!space.layout || pane < 0 || pane >= space.layout.itemIds.length || !space.itemIds.includes(itemId)) return;
    const target = space.layout.itemIds[pane]!;
    if (target === itemId) return;
    const root = hasLeaf(space.layout.root, itemId) ? swapLeaves(space.layout.root, target, itemId) : replaceLeaf(space.layout.root, target, leaf(itemId));
    this.setRoot(space, root);
    space.activeItemId = itemId;
    this.emitChange();
  }

  /** Drops one pane; its sibling takes the space. */
  removePane(pane: number): boolean {
    const space = this.getActiveSpace();
    if (!space.layout || pane < 0 || pane >= space.layout.itemIds.length) return false;
    const target = space.layout.itemIds[pane]!;
    this.setRoot(space, removeLeaf(space.layout.root, target));
    this.emitChange();
    return true;
  }

  /** Splits pane `pane` and puts `itemId` on the given side (up to MAX_PANES panes). */
  insertPane(pane: number, itemId: string, zone: InsertZone): boolean {
    const space = this.getActiveSpace();
    if (!space.itemIds.includes(itemId)) return false;
    const current = space.layout?.root ?? (space.activeItemId ? leaf(space.activeItemId) : null);
    if (!current) return false;
    const ids = leaves(current);
    if (ids.includes(itemId) || ids.length >= MAX_PANES || pane < 0 || pane >= ids.length) return false;
    this.setRoot(space, zone === 'auto' ? splitLeafAuto(current, ids[pane]!, itemId, this.stageBox(), STAGE_GAP) : splitLeaf(current, ids[pane]!, itemId, zone));
    space.activeItemId = itemId;
    this.emitChange();
    return true;
  }

  /** Re-tiles a split's panes evenly for their count (2 columns, 1+2, 2×2, rows of 3 or 4), keeping order. */
  tidySplit(splitId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const root = balancedTree(found.split.itemIds);
    if (!root || root.kind === 'leaf') return false;
    found.split.root = root;
    found.split.itemIds = leaves(root);
    this.emitChange();
    return true;
  }

  /**
   * Arranges a split's panes by a pattern (shared/layout.ts). `main` patterns give the larger share to the front pane if
   * it is in the split, else to the first. The others keep their order.
   */
  arrangeSplit(splitId: string, pattern: ArrangePattern): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const ids = found.split.itemIds;
    const front = pattern.startsWith('main') && found.space.activeItemId && ids.includes(found.space.activeItemId) ? found.space.activeItemId : ids[0];
    const root = arrange(pattern.startsWith('main') && front ? [front, ...ids.filter((id) => id !== front)] : ids, pattern);
    if (!root || root.kind === 'leaf') return false;
    found.split.root = root;
    found.split.itemIds = leaves(root);
    this.emitChange();
    return true;
  }

  /** The stage size per window (a split's proportions are computed in the window in use). */
  private stages = new Map<string, { width: number; height: number }>();

  setStageBox(width: number, height: number): void {
    if (width > 0 && height > 0) this.stages.set(this.here, { width, height });
  }

  private stageBox(): Rect {
    const stage = this.stages.get(this.here) ?? { width: 1000, height: 700 };
    return { x: 0, y: 0, width: stage.width, height: stage.height };
  }

  /**
   * Moves a pane of the split to an edge of another (its grip or map cell dragged there, or keys). The target pane
   * shares its space with it on that side, and the moved pane gets focus.
   */
  movePane(pane: number, toPane: number, zone: EdgeZone): boolean {
    const space = this.getActiveSpace();
    const ids = space.layout?.itemIds;
    if (!space.layout || !ids || pane === toPane || pane < 0 || toPane < 0 || pane >= ids.length || toPane >= ids.length) return false;
    const moving = ids[pane]!;
    const rest = removeLeaf(space.layout.root, moving);
    if (!rest) return false;
    this.setRoot(space, splitLeaf(rest, ids[toPane]!, moving, zone));
    space.activeItemId = moving;
    this.emitChange();
    return true;
  }

  swapPanes(pane: number, withPane: number): boolean {
    const space = this.getActiveSpace();
    const ids = space.layout?.itemIds;
    if (!space.layout || !ids || pane === withPane || pane < 0 || withPane < 0 || pane >= ids.length || withPane >= ids.length) return false;
    this.setRoot(space, swapLeaves(space.layout.root, ids[pane]!, ids[withPane]!));
    this.emitChange();
    return true;
  }

  /** Moves a whole split (object and panes) to another space, appended; the panes leave any folder. */
  moveSplitToSpace(splitId: string, spaceId: string): boolean {
    const found = this.findSplit(splitId);
    const target = this.getSpace(spaceId);
    if (!found || !target || found.space.id === target.id) return false;
    const { space, split } = found;
    const ids = [...split.itemIds];
    const project = this.projectOf(space, splitId);
    if (project?.root) {
      const there = this.projectGroupIn(target, project.root, project.name).id;
      target.groupOf[splitId] = there;
      for (const id of ids) if (space.groupOf[id] === project.id) target.groupOf[id] = there;
    }
    for (const id of ids) delete space.groupOf[id];
    const index = space.itemIds.findIndex((id) => ids.includes(id));
    space.itemIds = space.itemIds.filter((id) => !ids.includes(id));
    space.splits = space.splits.filter((sp) => sp.id !== splitId);
    delete space.groupOf[splitId];
    if (space.activeItemId && ids.includes(space.activeItemId)) space.activeItemId = this.neighbourAt(space, index);
    target.itemIds.push(...ids);
    target.splits.push({ ...split, pinned: false, favoriteId: this.keepsFavorite(split.favoriteId, target) });
    target.activeItemId = ids[0]!;
    this.activeSpaceId = target.id;
    if (space.private) this.mirrorPins();
    this.emitChange();
    return true;
  }
}
