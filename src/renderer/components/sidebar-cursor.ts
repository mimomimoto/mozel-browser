// The list's keyboard cursor: Up and Down walk the visible rows, Enter opens, Left and Right fold and unfold or move
// between a split's panes. Its ring is drawn only while the keyboard is in the list and has moved it.

import { HOST_IDS } from '../../shared/agent-hosts.ts';
import { api } from '../lib/api.ts';
import type { Store } from '../store.ts';
import { filterOn } from '../../shared/tab-filter.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';

export class ListCursor {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
  }

  /**
   * Visible rows in reading order, as the list shows them: projects, bookmarks and their folders, pinned rows, the rest.
   * Headers count as rows; a split's row is one stop with a cell per pane (`moveCursor`).
   */
  private rows(): HTMLElement[] {
    return [...this.sb.listEl.querySelectorAll<HTMLElement>('.item, .tab-group-head, .ptray-day, .pane-cell, .bmk, .bmk-folder, .parch-row')].filter((row) => row.getClientRects().length > 0);
  }

  private keyOf(row: HTMLElement): string {
    if (row.dataset['id']) return row.dataset['id'];
    if (row.classList.contains('bmk-folder')) return `bookmark-folder:${row.dataset['path'] ?? ''}`;
    if (row.classList.contains('ptray-day')) return `day:${row.dataset['group'] ?? ''}:${row.dataset['day'] ?? ''}`;
    const block = row.closest<HTMLElement>('.tab-group');
    if (block && !block.dataset['group'] && block.dataset['tray']) return `tray:${block.dataset['tray']}`;
    return block?.dataset['group'] ? `group:${block.dataset['group']}${block.dataset['hostView'] ? `@${block.dataset['hostView']}` : ''}` : '';
  }

  applyCursor(): void {
    for (const el of this.sb.el.querySelectorAll('.kbd')) el.classList.remove('kbd');
    const focused = document.activeElement;
    if (!this.sb.kbdKey || !this.sb.cursorLive || (focused !== this.sb.listEl && focused !== this.sb.browsing.pinnedEl)) return;
    const row = this.rows().find((r) => this.keyOf(r) === this.sb.kbdKey);
    row?.classList.add('kbd');
  }

  /**
   * Up and Down move from row to row. A split's row is one stop: the cursor lands on its front pane (else its first) and
   * leaves for the row above or below; Left and Right move between its panes.
   */
  moveCursor(delta: number): void {
    const rows = this.rows();
    if (rows.length === 0) return;
    const index = rows.findIndex((r) => this.keyOf(r) === this.sb.kbdKey);
    const splitRow = (row: HTMLElement | undefined): Element | null => row?.closest('.panes-row') ?? null;
    const from = index === -1 ? null : splitRow(rows[index]);
    let next = index === -1 ? (delta > 0 ? 0 : rows.length - 1) : index + delta;
    while (from && rows[next] && splitRow(rows[next]) === from) next += delta;
    next = Math.max(0, Math.min(rows.length - 1, next));
    let target = rows[next]!;
    const into = splitRow(target);
    if (into && into !== from) target = into.querySelector<HTMLElement>('.pane-cell.active') ?? into.querySelector<HTMLElement>('.pane-cell') ?? target;
    this.sb.kbdKey = this.keyOf(target);
    this.sb.cursorLive = true;
    this.applyCursor();
    target.scrollIntoView({ block: 'nearest' });
  }

  /** Up and Down move, Enter opens (or toggles a header), Right expands, Left collapses (or jumps to the folder); in a split's row Left and Right move between panes. */
  onListKey(event: KeyboardEvent): void {
    // A field handles its own keys, and so does a rule's button (Return there folds its section, not the cursor's row).
    if ((event.target as HTMLElement).closest('input, .side-rule')) return;
    const row = this.rows().find((r) => this.keyOf(r) === this.sb.kbdKey) ?? null;
    // The row's context menu (with Move Up and Move Down) from the keyboard: the menu key, or ⇧F10.
    if (row && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
      event.preventDefault();
      this.sb.handOrder.menuByKey = true;
      const box = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(box.left + 24), clientY: Math.round(box.bottom - 2) }));
      this.sb.handOrder.menuByKey = false;
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        this.moveCursor(event.key === 'ArrowDown' ? 1 : -1);
        return;
      case 'Enter':
        // On a button in the list (a folder's chevron, a tab's ×, a chip) Return is that button's, not the cursor's row's.
        if (!row || (event.target as HTMLElement).closest('button, [role="button"]')) return;
        event.preventDefault();
        if (row.matches('.item, .pane-cell, .bmk')) row.click();
        // An Archived row: Return unarchives (a project still in the list has no such button).
        else if (row.matches('.parch-row')) row.querySelector<HTMLElement>('.parch-unarchive')?.click();
        else row.querySelector<HTMLElement>('.name')?.parentElement?.click();
        return;
      case 'ArrowRight':
      case 'ArrowLeft': {
        if (!row) return;
        const wantOpen = event.key === 'ArrowRight';
        // Inside a split's row: the next or previous pane.
        if (row.classList.contains('pane-cell')) {
          event.preventDefault();
          const cells = [...(row.closest('.panes-row')?.querySelectorAll<HTMLElement>('.pane-cell') ?? [])];
          const next = cells[cells.indexOf(row) + (wantOpen ? 1 : -1)];
          if (next) {
            this.sb.kbdKey = this.keyOf(next);
            this.sb.cursorLive = true;
            this.applyCursor();
          }
          return;
        }
        // A bookmark folder opens and folds like a folder of tabs.
        if (row.classList.contains('bmk-folder')) {
          event.preventDefault();
          if (row.classList.contains('collapsed') === wantOpen) void api.invoke('bookmark:folder-toggle', { folder: row.dataset['path'] ?? '' }).catch(this.actions.report);
          return;
        }
        // A tray's day too.
        if (row.classList.contains('ptray-day')) {
          event.preventDefault();
          if (row.classList.contains('folded') === wantOpen) row.click();
          return;
        }
        const block = row.closest<HTMLElement>('.tab-group');
        if (!block) return;
        event.preventDefault();
        const collapsed = block.classList.contains('collapsed');
        const isHeader = !row.classList.contains('item');
        if (!isHeader && !wantOpen) {
          // Left on a row inside a block: jump to the block's header, in a tray to its day's.
          let day: Element | null = row.classList.contains('in-day') ? row : null;
          while (day && !day.classList.contains('ptray-day')) day = day.previousElementSibling;
          const head = (day as HTMLElement | null) ?? block.querySelector<HTMLElement>('.tab-group-head');
          if (head) {
            this.sb.kbdKey = this.keyOf(head);
            this.sb.cursorLive = true;
            this.applyCursor();
          }
          return;
        }
        // A project's head in a host's section folds in that section only.
        const hostOfBlock = HOST_IDS.find((one) => one === block.dataset['host']);
        if (isHeader && collapsed === wantOpen && block.dataset['group']) void api.invoke('group:toggle', { groupId: block.dataset['group'], ...(hostOfBlock ? { hostId: hostOfBlock } : {}) }).catch(this.actions.report);
        return;
      }
      case 'Escape':
        this.sb.kbdKey = null;
        this.applyCursor();
        // On the right, Escape in the list ends its search, as in the field.
        if (this.side === 'right' && filterOn(this.sb.filter)) {
          this.sb.projects.closeProjectSearch();
          return;
        }
        // End the focus on a project: the list shows everything again.
        if (this.sb.search.lensOf(this.store.activeSpace())?.kind === 'project') this.sb.search.setLens(null);
        return;
      default:
        return;
    }
  }
}
