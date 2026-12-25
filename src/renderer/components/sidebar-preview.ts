// The card under a conversation's row the pointer rests on: its state in a few lines. Rows are redrawn under a resting
// pointer, so the card is looked up by its tab, never kept by its row.

import { h } from '../lib/dom.ts';
import { enter } from '../lib/motion.ts';
import { taskOfItem, taskStateIn, type Store } from '../store.ts';
import { agentCardLines } from '../../shared/tasks.ts';
import type { Sidebar } from './sidebar.ts';

export class RowPreview {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private previewEl: HTMLElement | null = null;
  previewTimer: number | null = null;
  previewFor: string | null = null;
  /** The tab whose preview is due (the pointer came to its row and has not left). */
  previewWaits: string | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
  }

  /** The row of a tab as currently drawn (rows are recreated at every redraw). */
  private rowOf(itemId: string): HTMLElement | null {
    return this.sb.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`);
  }

  /**
   * The card of a conversation under the pointer: its title, its mark and its state in a few lines (what it does or
   * asks, what it changed, its pull request, what is queued). The detail its row leaves out, read on demand; no picture.
   */
  showAgentCard(itemId: string): void {
    this.previewTimer = null;
    this.previewWaits = null;
    const state = this.store.state;
    const item = state.snapshot?.items[itemId];
    const task = item ? taskOfItem(state.tasks, item) : undefined;
    const row = this.rowOf(itemId);
    if (!item || !task || !row || row.classList.contains('active') || !row.matches(':hover')) return;
    this.hidePreview();
    this.previewFor = itemId;
    const thread = state.threads.find((one) => one.id === task.threadId) ?? null;
    const { status } = taskStateIn(state, task);
    const lines = agentCardLines(status, thread, { changes: state.taskChanges[task.id], pull: task.pull });
    const card = h(
      'div',
      { class: 'tab-preview agent-card' },
      h('div', { class: 'text' }, h('div', { class: 'title' }, this.sb.rows.bead(task, state), h('span', {}, item.title)), ...lines.map((line) => h('div', { class: 'host' }, line))),
    );
    this.sb.el.appendChild(card);
    this.previewEl = card;
    this.placePreview(row);
    enter(card, 0, 4);
  }

  /** Under its row, or above it where there is no room below. */
  private placePreview(row: HTMLElement): void {
    const card = this.previewEl;
    if (!card) return;
    const sidebar = this.sb.el.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const height = card.offsetHeight;
    let top = rect.bottom - sidebar.top + 4;
    if (top + height > sidebar.height - 8) top = Math.max(8, rect.top - sidebar.top - height - 4);
    card.style.top = `${top}px`;
  }

  /**
   * After a redraw, the preview stays with its row while the pointer rests on it. It goes when the row is gone or came to
   * the front and, a frame later (once the page knows what the pointer is over), when the rows moved away under it.
   */
  keepPreview(): void {
    const itemId = this.previewFor;
    if (!itemId) return;
    const row = this.rowOf(itemId);
    if (!row || row.classList.contains('active')) {
      this.hidePreview();
      return;
    }
    this.placePreview(row);
    requestAnimationFrame(() => {
      if (this.previewFor !== itemId) return;
      const now = this.rowOf(itemId);
      if (!now || !now.matches(':hover')) this.hidePreview();
    });
  }

  hidePreview(): void {
    this.previewEl?.remove();
    this.previewEl = null;
    this.previewFor = null;
  }
}
