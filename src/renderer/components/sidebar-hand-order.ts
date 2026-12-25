// The right sidebar's order by hand (shared/right-order.ts): a host's projects, a project's conversations under a
// host, Orca's bots and teams. Rows are dragged within their place, and their menu offers Move Up and Move Down.

import type { AgentHostId } from '../../shared/agent-hosts.ts';
import { api } from '../lib/api.ts';
import { agentsKey, BOTS_KEY, moved, ordered, projectsKey, stepped, TEAMS_KEY, withAbsent } from '../../shared/right-order.ts';
import type { Store, UiState } from '../store.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';
import type { SidebarEntry } from './sidebar-common.ts';

export class HandOrder {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  /**
   * The right sidebar's manually ordered places, each as the last render listed it in full (by key: a host's projects,
   * a project's conversations under a host, Orca's bots and teams). Not while searching.
   */
  orderLists = new Map<string, string[]>();
  /** The row being dragged within such a place. Kept here because rows are redrawn during a drag. */
  orderDrag: { key: string; id: string } | null = null;
  /** The row whose menu last offered Move Up and Move Down, by the token it was asked with. */
  private orderAsked: { token: string; key: string; id: string } | null = null;
  /** Until this time the right list draws without animation (a move chosen in a menu opened by a key). */
  orderStillUntil = 0;
  /** A row's menu is being opened by a key, so its Move Up and Move Down do not animate. */
  menuByKey = false;
  private orderSeq = 0;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
  }

  /** A project's conversations under a host in the user's manual order; its other rows keep their place. */
  byHand(entries: SidebarEntry[], key: string, state: UiState): SidebarEntry[] {
    const kept = state.rightOrder[key];
    const isAgent = (entry: SidebarEntry): boolean => entry.kind === 'item' && entry.item.kind === 'agent';
    const agents = entries.filter(isAgent);
    if (!kept || agents.length < 2) return entries;
    const sorted = ordered(agents, kept, (entry) => (entry.kind === 'item' && entry.item.kind === 'agent' ? entry.item.threadId : ''));
    let at = 0;
    return entries.map((entry) => (isAgent(entry) ? sorted[at++]! : entry));
  }

  /**
   * Marks a project's block under a host as a member of that host's project order, and its conversation rows (a lead's
   * own, not a helper's in its nest, which moves with its lead) as members of the project's conversation order there.
   * The full lists are kept for a drop or a Move Up / Move Down.
   */
  markOrder(block: HTMLElement, hostId: AgentHostId, root: string, entries: SidebarEntry[]): void {
    block.dataset['orderKey'] = projectsKey(hostId);
    block.dataset['orderId'] = root;
    const head = block.querySelector<HTMLElement>(':scope > .tab-group-head');
    if (head) head.dataset['flip'] = `project:${hostId}:${root}`;
    const key = agentsKey(hostId, root);
    const ids: string[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'item' || entry.item.kind !== 'agent') continue;
      const row = block.querySelector<HTMLElement>(`:scope > .item[data-id="${CSS.escape(entry.item.id)}"]`);
      if (!row) continue;
      row.dataset['orderKey'] = key;
      row.dataset['orderId'] = entry.item.threadId;
      ids.push(entry.item.threadId);
    }
    this.orderLists.set(key, ids);
  }

  /**
   * Orca's bots (or teams) in the user's order: the shelf draws them in Orca's order (which assigns their face hues), and
   * each row with its chats' nest is moved into place here. Each row is dragged among its kind, and its menu offers
   * Move Up and Move Down.
   */
  arrangeShelf(shelf: HTMLElement[], part: 'bots' | 'groups', state: UiState, searching: boolean): HTMLElement[] {
    const wrap = shelf[0];
    if (!wrap) return shelf;
    const key = part === 'bots' ? BOTS_KEY : TEAMS_KEY;
    const units: Array<{ id: string; els: HTMLElement[] }> = [];
    for (const child of [...wrap.children] as HTMLElement[]) {
      const id = child.classList.contains('obt-bot') ? (part === 'bots' ? child.dataset['bot'] : child.dataset['group']) : undefined;
      if (id) units.push({ id, els: [child] });
      else units.at(-1)?.els.push(child);
    }
    const sorted = ordered(units, state.rightOrder[key], (unit) => unit.id);
    if (sorted.some((unit, index) => unit !== units[index])) wrap.replaceChildren(...sorted.flatMap((unit) => unit.els));
    if (searching) return shelf;
    this.orderLists.set(key, sorted.map((unit) => unit.id));
    for (const unit of sorted) this.orderRow(unit.els[0]!, key, unit.id);
    return shelf;
  }

  /** Makes a bot's or team's row part of its kind's order: draggable among them, with a menu (Move Up, Move Down, Remove from Mozel). */
  private orderRow(row: HTMLElement, key: string, id: string): void {
    row.dataset['orderKey'] = key;
    row.dataset['orderId'] = id;
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      this.sb.preview.hidePreview();
      this.orderDrag = { key, id };
      row.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', `${key}:${id}`);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      this.orderDrag = null;
      row.classList.remove('dragging');
      this.sb.drops.clearDropMarkers();
    });
    row.addEventListener('dragover', (event) => {
      if (this.orderDrag?.key !== key || this.orderDrag.id === id) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = row.getBoundingClientRect();
      this.sb.drops.clearDropMarkers();
      row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
    row.addEventListener('drop', (event) => {
      if (this.orderDrag?.key !== key) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = row.getBoundingClientRect();
      this.orderDropOn(row, event.clientY > rect.top + rect.height / 2);
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      void api.invoke('bot:menu', { x: event.clientX, y: event.clientY, kind: key === BOTS_KEY ? 'bot' : 'group', id, ...this.orderMenuOf(row) }).catch(this.actions.report);
    });
  }

  /** The order key and id of a row (or a project's block) that has a manual order; null otherwise. */
  orderOf(el: HTMLElement): { key: string; id: string } | null {
    const key = el.dataset['orderKey'];
    const id = el.dataset['orderId'];
    return this.side === 'right' && key && id ? { key, id } : null;
  }

  /** Drops what is carried on `target`: when both share an order, the whole list with it moved there (one change). */
  orderDropOn(target: HTMLElement, after: boolean): boolean {
    const drag = this.orderDrag;
    const on = this.orderOf(target);
    if (!drag || !on || on.key !== drag.key) return false;
    this.orderDrag = null;
    if (this.sb.dragging) this.actions.dragItem(null);
    this.sb.drops.clearDropMarkers();
    if (on.id !== drag.id) this.setHandOrder(on.key, moved(this.orderLists.get(on.key) ?? [], drag.id, on.id, after));
    return true;
  }

  /** Move Up and Move Down for a row's menu, where its order is manual and it can move. */
  orderMenuOf(el: HTMLElement): { order: { token: string; up: boolean; down: boolean; keys: boolean } } | Record<string, never> {
    const of = this.orderOf(el);
    const list = of ? this.orderLists.get(of.key) : undefined;
    if (!of || !list || list.length < 2) return {};
    const at = list.indexOf(of.id);
    if (at === -1) return {};
    this.orderSeq += 1;
    const token = `o${this.orderSeq}`;
    this.orderAsked = { token, key: of.key, id: of.id };
    return { order: { token, up: at > 0, down: at < list.length - 1, keys: this.menuByKey } };
  }

  /** Move Up or Move Down chosen in the menu asked with `token` (main sends it back): moves the row one place. */
  orderMove(token: string, by: -1 | 1, keys: boolean): void {
    const asked = this.orderAsked;
    if (!asked || asked.token !== token) return;
    if (keys) this.orderStillUntil = performance.now() + 1000;
    this.setHandOrder(asked.key, stepped(this.orderLists.get(asked.key) ?? [], asked.id, by));
  }

  /** Draws an order's new list at once and has main persist it (main notifies every window). */
  private setHandOrder(key: string, next: string[] | null): void {
    if (!next) return;
    const { rightOrder, threads } = this.store.state;
    // (Of conversations, those their hosts still list: one archived or deleted has no place to come back to.)
    const ids = withAbsent(rightOrder[key], next, key.split(':')[1] === 'agents' ? (id) => threads.some((thread) => thread.id === id) : () => true);
    this.store.update((state) => ({ rightOrder: { ...state.rightOrder, [key]: ids } }));
    void api.invoke('right-order:set', { key, ids }).catch(this.actions.report);
  }
}
