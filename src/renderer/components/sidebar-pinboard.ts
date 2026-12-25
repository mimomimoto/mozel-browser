// The right sidebar's pinned rows (shared/pinboard.ts), under the pin rule at its top: each the row or the folder the
// list would draw, or a row of its own for what the list has none for. Drops onto them pin, drops elsewhere unpin.

import { HOST_SECTIONS, type Item, type Space, type TabGroup, type AgentItem } from '../../shared/ipc.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import { pinboardAway, pinboardKey, pinboardTitle, type PinboardEntry } from '../../shared/pinboard.ts';
import { PROJECT_PAGE_TITLE, type ProjectPage } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import type { Store, UiState } from '../store.ts';
import { projectOf } from '../../shared/lens.ts';
import { kindTile } from '../lib/kind-icon.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';
import type { SidebarEntry } from './sidebar-common.ts';


/** The icon of a project's page, where a pinned row shows one page of a project. */
const PAGE_SIGN: Record<ProjectPage, Parameters<typeof icon>[0]> = { home: 'grid', changes: 'branch', setup: 'layers', team: 'layers', wiki: 'note', evals: 'check', board: 'board', settings: 'settings' };

export class PinboardRows {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  /** The right sidebar's pin rule and pinned rows; made on both sides, placed on the right. */
  pbPinRule: HTMLElement;
  pbPins: HTMLElement;
  /** The tile or pinned row being dragged, by its entry's id. */
  private pbDragging: string | null = null;
  /** The right's pinboard at the last render, for resolving a drop that names its entry by tab or folder. */
  pbBoard: readonly PinboardEntry[] = [];

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.pbPinRule = this.sb.rules.makeRule('pinned', 'pb-pin-rule', icon('pin', 12));
    this.pbPins = h('div', { class: 'pb-pins', hidden: true, attrs: { role: 'group', 'aria-label': 'Pinned projects and conversations' } });
  }

  /** The tab of an entry's conversation, its project's lead folder, and whether it can be shown now. */
  private pinboardLive(entry: PinboardEntry, state: UiState, projects: ReadonlyMap<string, { lead: TabGroup }>): { item: AgentItem | undefined; group: TabGroup | undefined; live: boolean } {
    if (entry.ref.kind === 'conversation') {
      const threadId = entry.ref.threadId;
      const item = Object.values(state.snapshot?.items ?? {}).find((one): one is AgentItem => one.kind === 'agent' && one.threadId === threadId);
      // A tab of a private space that is not in front does not belong to this list.
      const space = item ? this.store.spaceOfItem(item.id) : undefined;
      const shown = item !== undefined && (!space?.private || space.id === state.snapshot?.activeSpaceId);
      return { item: shown ? item : undefined, group: undefined, live: shown };
    }
    const group = projects.get(entry.ref.root)?.lead;
    return { item: undefined, group, live: group !== undefined };
  }

  /** Whether what an entry names is in front. */
  private pinboardInFront(entry: PinboardEntry, item: AgentItem | undefined, group: TabGroup | undefined): boolean {
    const front = this.store.activeItem();
    if (!front) return false;
    if (entry.ref.kind === 'conversation') return item !== undefined && front.id === item.id;
    if (!group) return false;
    const root = entry.ref.root;
    const ofRoot = (groupId: string | null): boolean => groupId !== null && (this.store.spaceOfGroup(groupId)?.groups.find((one) => one.id === groupId)?.root ?? null) === root;
    if (entry.ref.kind === 'page') return front.kind === 'project' && !front.threadId && front.page === entry.ref.page && ofRoot(front.groupId);
    return (front.kind === 'project' && ofRoot(front.groupId)) || ofRoot(projectOf(front, this.store.activeSpace()));
  }

  /**
   * The pinned rows under the pin rule, at the top of the right sidebar: each the row or the folder the list would draw,
   * in its own section, dimmed with the reason while its host is off.
   */
  drawPinboard(
    state: UiState,
    board: readonly PinboardEntry[],
    projects: ReadonlyMap<string, { lead: TabGroup; homes: Array<{ space: Space; group: TabGroup }> }>,
    entriesOf: (homes: Array<{ space: Space; group: TabGroup }>) => SidebarEntry[],
    activeId: string | null,
    inLayout: Set<string>,
    search: { sift: (group: TabGroup, entries: SidebarEntry[]) => SidebarEntry[] | null; hit: (words: readonly string[]) => boolean; itemHit: (item: Item) => boolean; searching: boolean },
  ): void {
    // The pinned rows under their rule; folded, the rule stays and shows when what is in front is there.
    const pins = board;
    clear(this.pbPins);
    let drawn = 0;
    for (const entry of pins) {
      const { item, group, live } = this.pinboardLive(entry, state, projects);
      const away = pinboardAway(entry, state.hosts, live);
      const wrap = h('div', { class: 'pb-pin', dataset: { entry: entry.id } });
      // Searching, a pinned row shows as a list row would (the right's search narrows the pins too).
      const entries = entry.ref.kind === 'project' && group ? search.sift(group, entriesOf(projects.get(entry.ref.root)!.homes)) : null;
      if (search.searching && (item ? !search.itemHit(item) : group && entry.ref.kind === 'project' ? entries === null : !search.hit([pinboardTitle(entry, (page) => PROJECT_PAGE_TITLE[page])]))) continue;
      drawn += 1;
      if (entry.ref.kind === 'conversation' && item) wrap.appendChild(this.sb.rows.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
      else if (entry.ref.kind === 'project' && group) {
        const block = this.sb.blocks.tabGroup(group, entries ?? [], activeId, inLayout, state);
        if (away) {
          block.classList.add('pb-off');
          block.querySelector('.tab-group-head')?.setAttribute('title', away);
        }
        wrap.appendChild(block);
      } else wrap.appendChild(this.pinRow(entry, away, live, group, state));
      this.pbPins.appendChild(wrap);
    }
    this.pbPinRule.hidden = drawn === 0;
    this.sb.rules.markRule(this.pbPinRule, 'pinned', 'pinned projects and conversations');
    this.pbPins.hidden = drawn === 0 || this.sb.rules.folded('pinned');
    const front = pins.some((entry) => {
      const { item, group } = this.pinboardLive(entry, state, projects);
      return this.pinboardInFront(entry, item, group);
    });
    this.pbPinRule.classList.toggle('holds-front', front && this.pbPinRule.classList.contains('folded'));
  }

  /** A pinned row the list has no row for: a project's page, a project without a folder now, a conversation whose tab is away. */
  private pinRow(entry: PinboardEntry, away: string | null, live: boolean, group: TabGroup | undefined, state: UiState): HTMLElement {
    const name = pinboardTitle(entry, (page) => PROJECT_PAGE_TITLE[page]);
    const front = entry.ref.kind === 'page' && this.pinboardInFront(entry, undefined, group);
    const sign = entry.ref.kind === 'page' ? icon(PAGE_SIGN[entry.ref.page], 14) : entry.ref.kind === 'project' ? projectMarkOf(state.projectIcons, entry.root, 14) : kindTile('agent', 14);
    const row: HTMLElement = h(
      'div',
      {
        class: `item pb-row${away ? ' pb-away' : ''}${!live && !away ? ' pb-closed' : ''}${front ? ' active' : ''}`,
        title: away ? `${name} · ${away}` : name,
        dataset: { id: `pb:${entry.id}`, entry: entry.id },
        attrs: { draggable: 'true' },
        on: {
          click: () => void api.invoke('pinboard:open', { id: entry.id }).catch(this.actions.report),
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('pinboard:context-menu', { id: entry.id }).catch(this.actions.report);
          },
          dragstart: (event) => {
            this.pbDragging = entry.id;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `pinboard:${entry.id}`);
          },
          dragend: () => {
            this.pbDragging = null;
            row.classList.remove('dragging');
            this.pbMark(null);
          },
        },
      },
      h('span', { class: 'ico' }, sign),
      h('span', { class: 'label' }, name),
      h('span', { class: 'trail' }, away ? h('span', { class: 'pb-why' }, away) : null),
    );
    return row;
  }

  /** What is carried, as the pinboard reads it: one of its own entries, or a tab or a project folder from the list. */
  private pbCarried(): { id: string | null; add: { itemId?: string; groupId?: string } | null; hostId?: AgentHostId } {
    if (this.pbDragging) return { id: this.pbDragging, add: null };
    const items = this.store.state.snapshot?.items ?? {};
    const itemId = this.sb.dragging;
    if (itemId && !this.sb.draggingSplit) {
      const item = items[itemId];
      if (item?.kind === 'agent') return { id: this.pbBoard.find((entry) => entry.ref.kind === 'conversation' && entry.ref.threadId === item.threadId)?.id ?? null, add: { itemId } };
      if (item?.kind === 'project' && !item.threadId) return { id: null, add: { itemId } };
      return { id: null, add: null };
    }
    const groupId = this.sb.draggingGroup;
    if (groupId) {
      const root = this.store.spaceOfGroup(groupId)?.groups.find((one) => one.id === groupId)?.root ?? null;
      if (root === null) return { id: null, add: null };
      // The host whose rule it was dragged from: its tile's corner mark.
      const from = this.sb.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"].dragging`)?.dataset['host'];
      const hostId = HOST_SECTIONS.map((section) => section.slice('host:'.length)).find((one) => one === from) as AgentHostId | undefined;
      return { id: this.pbBoard.find((entry) => entry.ref.kind === 'project' && pinboardKey(entry.ref) === pinboardKey({ kind: 'project', root }))?.id ?? null, add: { groupId }, ...(hostId ? { hostId } : {}) };
    }
    return { id: null, add: null };
  }

  /** The drop mark: before or after a pinned row, or nowhere. */
  private pbMark(at: { el: HTMLElement; after: boolean } | null): void {
    for (const el of this.sb.el.querySelectorAll('.pb-pin.drop-before, .pb-pin.drop-after')) el.classList.remove('drop-before', 'drop-after');
    this.pbPins.classList.remove('drop');
    this.pbPinRule.classList.remove('drop');
    if (at) at.el.classList.add(at.after ? 'drop-after' : 'drop-before');
  }

  /** Where a drop lands among the pinned rows: the index among them all (a search leaves some out of sight), and the mark to draw. */
  private pbSpot(event: DragEvent): { index: number; mark: { el: HTMLElement; after: boolean } | null } {
    const parts = [...this.pbPins.querySelectorAll<HTMLElement>(':scope > .pb-pin')];
    const at = (el: HTMLElement): number => this.pbBoard.findIndex((entry) => entry.id === el.dataset['entry']);
    for (const el of parts) {
      const r = el.getBoundingClientRect();
      if (event.clientY < r.top + r.height / 2) return { index: at(el), mark: { el, after: false } };
    }
    const last = parts.at(-1);
    return last ? { index: at(last) + 1, mark: { el: last, after: true } } : { index: this.pbBoard.length, mark: null };
  }

  /** The pinboard's drops: onto the pinned rows and their rule, and out of it onto the rest of the list. */
  installPinboardDrops(): void {
    // A pinned row takes anything the pinboard holds.
    const takes = (carried: ReturnType<PinboardRows['pbCarried']>): boolean => carried.id !== null || carried.add !== null;
    const over = (event: DragEvent): void => {
      const carried = this.pbCarried();
      if (!takes(carried)) return;
      event.preventDefault();
      // Handled before the rows inside see it: a pinned row is a pinboard position here, not a row to drop beside.
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const spot = this.pbSpot(event);
      this.pbMark(spot.mark);
      (spot.mark ? this.pbPins : this.pbPinRule).classList.add('drop');
    };
    const drop = (event: DragEvent): void => {
      const carried = this.pbCarried();
      if (!takes(carried)) return;
      event.preventDefault();
      event.stopPropagation();
      const { index } = this.pbSpot(event);
      this.pbMark(null);
      this.pbDragging = null;
      this.sb.drops.cancelDrag();
      this.actions.dragItem(null);
      const done = carried.id
        ? (() => {
            // An entry removed ahead of the spot shifts the index by one.
            const from = this.pbBoard.findIndex((entry) => entry.id === carried.id);
            return api.invoke('pinboard:move', { id: carried.id, toIndex: from !== -1 && from < index ? index - 1 : index });
          })()
        : api.invoke('pinboard:add', { ...carried.add, toIndex: index, ...(carried.hostId ? { hostId: carried.hostId } : {}) });
      void done.catch(this.actions.report);
    };
    for (const el of [this.pbPins, this.pbPinRule]) {
      el.addEventListener('dragover', over, true);
      el.addEventListener('drop', drop, true);
      el.addEventListener('dragleave', (event) => {
        if (!el.contains(event.relatedTarget as Node | null)) this.pbMark(null);
      });
    }
    // Dropped anywhere else in the right sidebar, a pinboard entry goes back to its host's list: a row of its own is
    // unpinned; a pinned tab or folder lands where the list puts it and is unpinned too. While something pinnable is
    // dragged and nothing is pinned yet, the pin rule shows where it goes (set by a class a frame after the drag starts,
    // like the left's bookmarks' rule, so nothing is redrawn under the drag).
    this.sb.el.addEventListener('dragstart', () =>
      requestAnimationFrame(() => {
        const carried = this.pbCarried();
        this.sb.el.classList.toggle('pb-carrying', carried.id !== null || carried.add !== null);
      }),
    );
    for (const name of ['dragend', 'drop'] as const) document.addEventListener(name, () => this.sb.el.classList.remove('pb-carrying'), true);
    const inBoard = (target: EventTarget | null): boolean => target instanceof Node && (this.pbPins.contains(target) || this.pbPinRule.contains(target));
    const room = this.sb.el.querySelector<HTMLElement>('.projects') ?? this.sb.el;
    room.addEventListener(
      'dragover',
      (event) => {
        if (inBoard(event.target)) return;
        // A pinboard entry may be dropped anywhere here (a row or a folder of the list takes it as usual).
        if (this.pbDragging || this.pbCarried().id) {
          event.preventDefault();
          this.pbMark(null);
        }
      },
      true,
    );
    room.addEventListener(
      'drop',
      (event) => {
        if (inBoard(event.target)) return;
        const carried = this.pbCarried();
        if (!carried.id) return;
        if (this.pbDragging) {
          event.preventDefault();
          event.stopPropagation();
          this.pbDragging = null;
        }
        void api.invoke('pinboard:remove', { id: carried.id }).catch(this.actions.report);
      },
      true,
    );
  }
}
