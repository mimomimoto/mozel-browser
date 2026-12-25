// Where a drag on the list ends. Every drop of a tab, split or folder goes through one request to main (`dropHere`),
// so nothing is half-moved; blocks take drops before or after them. What is carried, for parts that accept a drop.

import { rowProjectOf } from '../../shared/lens.ts';
import { api } from '../lib/api.ts';
import type { Store } from '../store.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';

export class ListDrops {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
  }

  /** Drops what is carried at the end of the ordinary list: in the empty room under the last row, or on its rule. */
  landAtEnd(event: DragEvent): void {
    if (this.sb.draggingFolder !== null) {
      event.preventDefault();
      void this.sb.bookmarks.landFolderFromLibrary(null, false, event.altKey);
      return;
    }
    if (this.sb.draggingBookmark || this.sb.draggingFavorite) {
      event.preventDefault();
      void this.sb.bookmarks.landFromLibrary(null, false, { groupId: null, pinned: false }, event.altKey);
      return;
    }
    if (!this.tab() && !this.sb.draggingSplit && !this.sb.draggingGroup) return;
    event.preventDefault();
    this.dropHere(null, false, { groupId: null, pinned: false });
  }

  /**
   * The one way a sidebar drag ends on the list: the dragged tab, split or folder lands next to `anchor` (null: the end)
   * and takes that place's folder and pinned state. Main applies it as one change, so nothing is half-moved. `beside`: a
   * folder with no tab in it, above or below which it was let go.
   */
  dropHere(anchor: string | null, after: boolean, place: { groupId: string | null; pinned: boolean }, beside?: { groupId: string; after: boolean }): void {
    const kind = this.sb.draggingGroup ? 'group' : this.sb.draggingSplit ? 'split' : this.tab() ? 'item' : null;
    const id = this.sb.draggingGroup ?? this.sb.draggingSplit ?? this.tab();
    if (!kind || !id) return;
    if (kind === 'group' && (place.groupId === id || place.pinned)) return; // folders do not nest or pin
    if (this.sb.dragging) this.actions.dragItem(null);
    // The drop's space: the anchor's, the folder's, else the open space's. A tab from another space moves there first
    // (the right sidebar draws every space's projects).
    const spaceId = (anchor !== null ? this.store.spaceOfItem(anchor) : place.groupId !== null ? this.store.spaceOfGroup(place.groupId) : this.store.activeSpace())?.id;
    void api.invoke('list:drop', { kind, id, anchor, after, groupId: kind === 'group' ? null : place.groupId, pinned: kind === 'group' ? false : place.pinned, ...(beside ? { beside } : {}), ...(spaceId ? { spaceId } : {}) }).catch(this.actions.report);
  }

  /**
   * The tab that is carried, where this list can hold its row. A project's conversation and its overview are drawn in the
   * right sidebar alone: on the left they join a page in a split and land nowhere else (they would leave their project,
   * and be seen in neither place).
   */
  tab(): string | null {
    const item = this.sb.dragging ? this.store.state.snapshot?.items[this.sb.dragging] : undefined;
    return this.sb.side === 'left' && (item?.kind === 'project' || (item?.kind === 'agent' && item.quick !== true)) ? null : this.sb.dragging;
  }

  /**
   * Whether a folder takes the tab that is carried. On the right a conversation is of the project its host has it in (a
   * quick chat of none): it changes its place there and joins no other's folder, which it would leave at the host's next word.
   */
  joins(groupId: string | null): boolean {
    const item = this.sb.dragging ? this.store.state.snapshot?.items[this.sb.dragging] : undefined;
    if (this.sb.side !== 'right' || item?.kind !== 'agent') return true;
    const rootOf = (id: string | null): string | null => (id === null ? null : (this.store.spaceOfGroup(id)?.groups.find((group) => group.id === id)?.root ?? null));
    const own = rootOf(rowProjectOf(item, this.store.spaceOfItem(item.id)));
    return own !== null && rootOf(groupId) === own;
  }

  /** What is carried is a folder: one of tabs, one of bookmarks, or a folder's tile. */
  private carriesFolder(): boolean {
    const favorite = this.sb.draggingFavorite ? this.store.state.snapshot?.favorites.find((one) => one.id === this.sb.draggingFavorite) : undefined;
    return this.sb.draggingGroup !== null || this.sb.draggingFolder !== null || Boolean(favorite?.folder);
  }

  /** What is carried is one bookmark or favorite (a page or a split): it opens where a tab would land. */
  carriesSaved(): boolean {
    return (this.sb.draggingBookmark !== null || this.sb.draggingFavorite !== null) && !this.carriesFolder();
  }

  /** Whether a row's place takes what is carried: a folder lands neither under the pin nor in a tray nor in itself. */
  takes(place: { groupId: string | null; pinned: boolean }): boolean {
    if (!this.carriesFolder()) return true;
    const folder = place.groupId !== null ? this.store.activeSpace()?.groups.find((group) => group.id === place.groupId) : undefined;
    return !place.pinned && folder?.tray === undefined && (place.groupId === null || place.groupId !== this.sb.draggingGroup);
  }

  /** The folder an item sits in, directly or through its split. */
  folderOf(itemId: string): string | null {
    const space = this.store.spaceOfItem(itemId);
    if (!space) return null;
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return (split ? space.groupOf[split.id] : space.groupOf[itemId]) ?? null;
  }

  /**
   * A block (split or folder) accepts before/after drops of other splits and folders: the dragged block lands beside
   * it. `bounds()` gives this block's first and last tab (null when empty) and its place.
   */
  installBlockReorder(block: HTMLElement, selfId: string, bounds: () => { first: string | null; last: string | null; groupId: string | null; pinned: boolean }): void {
    const accepts = (): boolean => (this.sb.draggingSplit !== null && this.sb.draggingSplit !== selfId) || (this.sb.draggingGroup !== null && this.sb.draggingGroup !== selfId && this.takes(bounds()));
    block.addEventListener('dragover', (event) => {
      if (!accepts()) return;
      // A split dropped inside a folder block (not on its rows) joins it: let the folder handle that.
      if (this.sb.draggingSplit && block.classList.contains('tab-group') && !(event.target as HTMLElement).closest('.panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = block.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      block.classList.toggle('drop-after', after);
      block.classList.toggle('drop-before', !after);
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) block.classList.remove('drop-before', 'drop-after');
    });
    block.addEventListener('drop', (event) => {
      if (!accepts()) return;
      if (this.sb.draggingSplit && block.classList.contains('tab-group') && !(event.target as HTMLElement).closest('.panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      const after = block.classList.contains('drop-after');
      block.classList.remove('drop-before', 'drop-after');
      // A project among its host's projects on the right: only its order changes.
      if (this.sb.handOrder.orderDropOn(block, after)) return;
      const b = bounds();
      const anchor = after ? b.last : b.first;
      this.dropHere(anchor, after, { groupId: b.groupId, pinned: b.pinned }, b.first === null ? { groupId: selfId, after } : undefined);
    });
  }

  /** Pane operations act on the shown split: show this one first when it is not. */
  ensureShown(itemId: string): Promise<void> {
    const space = this.store.spaceOfItem(itemId);
    const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!split || space?.layout?.splitId === split.id) return Promise.resolve();
    return api.invoke('split:activate', { splitId: split.id }).then(() => undefined);
  }

  /** Drag mode ended without the source's dragend (it was re-rendered or the drag was cancelled): forget every drag. */
  cancelDrag(): void {
    this.sb.dragging = null;
    this.sb.handOrder.orderDrag = null;
    this.sb.draggingSplit = null;
    this.sb.draggingGroup = null;
    this.sb.draggingBookmark = null;
    this.sb.draggingFolder = null;
    this.sb.draggingSpace = null;
    this.sb.draggingFavorite = null;
    this.clearDropMarkers();
    this.sb.bookmarks.markBookmarkSpot(null);
    this.sb.openEl.classList.remove('drop-end');
    this.sb.el.classList.remove('carrying');
    for (const el of this.sb.el.querySelectorAll('.dragging, .drop, .drop-target')) el.classList.remove('dragging', 'drop', 'drop-target');
    for (const el of this.sb.spaces.spacesEl.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  }

  clearDropMarkers(): void {
    for (const el of this.sb.el.querySelectorAll('.item.drop-before, .item.drop-after, .item.drop-swap, .item.drop-into, .group.drop-before, .group.drop-after, .panes-row.drop-before, .panes-row.drop-after, .panes-row.drop, .pane-cell.drop-swap, .pane-cell.drop-into')) el.classList.remove('drop-before', 'drop-after', 'drop-swap', 'drop-into', 'drop');
  }

  /** What is being dragged can become a bookmark: a tab, a split, a folder, a favorite. */
  carriesPage(): boolean {
    return Boolean(this.sb.dragging || this.sb.draggingSplit || this.sb.draggingGroup || this.sb.draggingFavorite);
  }

  /** What is being dragged can land among the tabs. */
  lands(): boolean {
    return this.carries() && (this.sb.dragging === null || this.tab() !== null);
  }

  /** What is being dragged can move to another space: a tab, a split, a folder, a favorite, a bookmark or a bookmark folder. */
  carries(): boolean {
    return Boolean(this.sb.dragging || this.sb.draggingSplit || this.sb.draggingGroup || this.sb.draggingFavorite || this.sb.draggingBookmark || this.sb.draggingFolder !== null);
  }
}
