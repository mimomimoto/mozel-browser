// The left list's search row and the ordinary section's tools: the field and its magnifier, the order of the list
// (by hand, by time, by kind) and the broom that closes the ordinary pages. What the search knows of each tab.

import type { Item, Space, SpaceLens, Split } from '../../shared/ipc.ts';
import { sessionsOf } from '../../shared/term-panes.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { h, icon } from '../lib/dom.ts';
import { enter } from '../lib/motion.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';
import { threadCalls } from '../../shared/agent.ts';
import { inLens, liveLens } from '../../shared/lens.ts';
import { LIST_ORDERS, MEMBER_SAYS, ORDER_SAYS, orderMembers, type ListMember, type ListOrder, type MemberKind } from '../../shared/list-order.ts';
import { filterOn, NO_FILTER, TRAIT_SAYS, type TabFacts, type TabKind, type TabTrait } from '../../shared/tab-filter.ts';
import { folderGlyph, kindTile } from '../lib/kind-icon.ts';
import { itemTitle } from '../../shared/items.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';
import type { SidebarEntry } from './sidebar-common.ts';

/** The icon of an order (null: the generic sort icon, shown while the list is in manual order). */
function orderGlyph(order: ListOrder | null, size: number): SVGSVGElement {
  return icon(order === null ? 'sort' : order === 'arranged' ? 'gripv' : order === 'newest' ? 'newest' : order === 'oldest' ? 'oldest' : 'kinds', size);
}

export class TabSearch {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  /** The ordinary section's tools at its rule's right end: the broom and the order. */
  restTools: HTMLElement;
  private restToolsSig = '';
  filterEl: HTMLElement;
  private filterInput: HTMLInputElement;
  /** The place of the kind and trait chips, under the search row: empty, since the search is its words alone. */
  private filterChips: HTMLElement;
  /** The search row under the favorites: the focus lock, the field, the magnifier. */
  lensRow: HTMLElement;
  /** The lock of a focus on one project, at the start of the search row; a press ends the focus. */
  private focusChip: HTMLElement;
  private searchBtn!: HTMLButtonElement;
  /** The search is in use: its field has focus, or has words, a chip or the order by need is on. */
  private searching = false;
  private lensSig = '';
  private orderPop: HTMLElement | null = null;
  /** The tab in front at the last render: another tab coming to the front from outside the view ends the view. */
  lensFront: string | null = null;
  /** What the broom would close now: the ordinary pages the list shows, counted at the last render. */
  sweepIds: string[] = [];
  /** The list is ordered by what its tabs need (the filter panel's switch; it ends with the panel). */
  byNeed = false;
  private byNeedBtn!: HTMLButtonElement;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.restTools = h('span', { class: 'rule-tools' });
    this.filterInput = h('input', { class: 'filter-input', type: 'search', placeholder: 'Search tabs', spellcheck: false, attrs: { 'aria-label': 'Search tabs', autocomplete: 'off' } });
    this.filterInput.addEventListener('input', () => {
      this.sb.filter = { ...this.sb.filter, text: this.filterInput.value.trim() };
      this.sb.render(this.store.state);
    });
    this.filterInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeFilter();
      } else if (event.key === 'Enter') {
        const first = this.sb.listEl.querySelector<HTMLElement>('.item, .pane-cell');
        first?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.sb.listEl.focus();
        this.sb.cursor.moveCursor(1);
      }
    });
    this.filterChips = h('div', { class: 'filter-chips', attrs: { role: 'group', 'aria-label': 'Show only' } });
    // Escape from a chip closes the filter, as from the field.
    this.filterChips.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.closeFilter();
    });
    // Under the search row while the search is in use: the order by need, then a chip per kind and trait.
    this.byNeedBtn = h(
      'button',
      {
        class: 'iconbtn sm by-need',
        title: 'Arrange by need: what needs you, what works, what waits for review, then the rest',
        attrs: { 'aria-pressed': 'false', 'aria-label': 'Arrange by need' },
        on: {
          click: () => {
            this.byNeed = !this.byNeed;
            this.byNeedBtn.setAttribute('aria-pressed', String(this.byNeed));
            this.byNeedBtn.classList.toggle('on', this.byNeed);
            this.sb.render(this.store.state);
          },
        },
      },
      icon('layers', 12),
    );
    this.filterEl = h('div', { class: 'filter-panel', hidden: true }, this.byNeedBtn, this.filterChips);
    // Escape from anywhere in the panel ends it, as from the field and the chips.
    this.filterEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this.closeFilter();
    });
    // The search row under the favorites: the field, the magnifier at the end, the focus lock at the start. The magnifier
    // starts a search (focusing the field) or ends one; pressing it does not take focus from the field first.
    this.searchBtn = h(
      'button',
      {
        class: 'iconbtn search-btn',
        type: 'button',
        title: 'Search tabs',
        attrs: { 'aria-label': 'Search tabs', 'aria-pressed': 'false' },
        on: { mousedown: (event) => event.preventDefault(), click: () => (this.searching ? this.closeFilter() : this.openFilter()) },
      },
      icon('search', 14),
    );
    this.focusChip = h('span', { class: 'search-focus', hidden: true });
    // The field and its magnifier, nothing between them; what waits is shown on its own row.
    this.lensRow = h('div', { class: 'search-row', attrs: { role: 'search' } }, this.focusChip, this.filterInput, this.searchBtn);
    // In use while focus is in the row or the panel under it, or while words, a chip or the order by need are on.
    const inSearch = (node: EventTarget | null): boolean => node instanceof Node && (this.lensRow.contains(node) || this.filterEl.contains(node));
    for (const part of [this.lensRow, this.filterEl]) {
      part.addEventListener('focusin', (event) => {
        if (this.searching || (event.target as HTMLElement).closest('.search-focus')) return;
        this.searching = true;
        this.sb.render(this.store.state);
      });
      part.addEventListener('focusout', (event) => {
        if (!this.searching || inSearch(event.relatedTarget) || filterOn(this.sb.filter) || this.byNeed) return;
        this.searching = false;
        this.sb.render(this.store.state);
      });
    }
  }

  // ----- search -----------------------------------------------------------------

  /** `/` in the chrome, or the magnifier: focuses the search field and opens the panel under it. */
  openFilter(): void {
    this.searching = true;
    this.sb.render(this.store.state);
    this.filterInput.focus();
    this.filterInput.select();
  }

  private closeFilter(): void {
    this.sb.filter = NO_FILTER;
    this.byNeed = false;
    this.byNeedBtn.setAttribute('aria-pressed', 'false');
    this.byNeedBtn.classList.remove('on');
    this.filterInput.value = '';
    this.searching = false;
    this.filterEl.hidden = true;
    this.sb.render(this.store.state);
    this.sb.listEl.focus();
  }

  // ----- the row above the list ------------------------------

  /**
   * The left list's view. A focus on one project (shared/lens.ts) narrows nothing here, since projects are in the right
   * sidebar: the list shows the whole space, and the lock is not drawn.
   */
  lensOf(space: Space | null | undefined): SpaceLens | null {
    return liveLens(space) === null ? null : null;
  }

  inLens(item: Item, lens: SpaceLens | null, space: Space | null | undefined): boolean {
    return inLens(item, lens, space);
  }

  setLens(lens: SpaceLens | null): void {
    const space = this.store.activeSpace();
    if (!space) return;
    this.closeOrders();
    void api.invoke('space:lens', { spaceId: space.id, lens: lens ? { kind: 'project', groupId: lens.groupId } : null }).catch(this.actions.report);
  }

  /**
   * Draws the search row: the panel under it while the search is in use, the magnifier on, and at the row's start the
   * lock of a focus on one project (set from its folder's menu; a press ends it), with the project's sign and the bead
   * of its most urgent tab, no count. Redrawn only when it changes, so presses and focus are not lost.
   */
  drawLensRow(space: Space | null | undefined, all: readonly Item[], facts: ReadonlyMap<string, TabFacts>): void {
    if (filterOn(this.sb.filter) || this.byNeed) this.searching = true;
    // No chips under the field: the search is its words.
    this.filterEl.hidden = true;
    this.lensRow.classList.toggle('on', this.searching);
    this.searchBtn.classList.toggle('on', this.searching);
    this.searchBtn.setAttribute('aria-pressed', String(this.searching));
    this.searchBtn.title = this.searching ? 'End the search' : 'Search tabs';
    this.searchBtn.setAttribute('aria-label', this.searchBtn.title);
    const lens = this.lensOf(space);
    const focus = lens ? (space?.groups.find((group) => group.id === lens.groupId) ?? null) : null;
    const held = focus ? all.filter((item) => !item.pinned && this.inLens(item, lens, space)).map((item) => item.id) : [];
    let bead: string | null = null;
    for (const need of ['calls', 'works', 'review'] as const) {
      if (bead === null && held.some((id) => facts.get(id)?.traits.has(need))) bead = need === 'calls' ? 'waits' : need;
    }
    const focusMark = focus?.root ? projectMarkKey(this.store.state.projectIcons[focus.root]) : '';
    const sig = JSON.stringify([focus?.id ?? null, focus?.name ?? null, focusMark, bead]);
    if (sig === this.lensSig) return;
    this.lensSig = sig;
    if (focus) this.closeOrders();
    const back = document.activeElement instanceof HTMLElement && this.focusChip.contains(document.activeElement);
    this.focusChip.hidden = focus === null;
    this.focusChip.replaceChildren(
      ...(focus
        ? [
            h(
              'button',
              {
                class: 'fchip lens-chip lens-focus on',
                type: 'button',
                title: `Only “${focus.name}” · press to show everything`,
                dataset: { lens: 'focus', part: 'focus' },
                attrs: { 'aria-pressed': 'true', 'aria-label': `Focus on ${focus.name}` },
                on: { click: () => this.setLens(null) },
              },
              // Locked at rest; unlocked on hover or focus, which is what a press does.
              h('span', { class: 'lens-lock' }, icon('lock', 13), icon('unlock', 13)),
              projectMarkOf(this.store.state.projectIcons, focus.root, 13),
              bead ? h('span', { class: `bead ${bead}`, attrs: { 'aria-hidden': 'true' } }) : null,
            ),
          ]
        : []),
    );
    if (back) this.focusChip.querySelector<HTMLElement>('button')?.focus();
  }

  /**
   * The ordinary section's tools at the right end of its rule: the broom, which closes the ordinary pages the section
   * shows, and the order. Redrawn only when they change; focus stays where it was.
   */
  drawRestTools(space: Space | null | undefined): void {
    const order = space?.order ?? 'arranged';
    const sweep = this.sweepIds.length;
    const sig = JSON.stringify([sweep, order, this.orderPop !== null]);
    if (sig === this.restToolsSig) return;
    this.restToolsSig = sig;
    const at = document.activeElement instanceof HTMLElement && this.restTools.contains(document.activeElement) ? (document.activeElement.closest<HTMLElement>('[data-part]')?.dataset['part'] ?? null) : null;
    this.restTools.replaceChildren(
      h(
        'button',
        {
          class: 'iconbtn lens-tool lens-sweep',
          type: 'button',
          title: sweep === 0 ? 'No ordinary pages to close here' : 'Close the ordinary pages · pinned tabs, favorites, splits, your own folders, and what is not a page stay',
          dataset: { part: 'sweep' },
          attrs: { 'aria-label': sweep === 0 ? 'No ordinary pages to close here' : 'Close the ordinary pages', ...(sweep === 0 ? { 'aria-disabled': 'true' } : {}) },
          on: { click: () => this.closeOrdinary() },
        },
        icon('broom', 13),
      ),
      h(
        'button',
        {
          class: `iconbtn lens-tool lens-sort${order !== 'arranged' ? ' on' : ''}`,
          type: 'button',
          title: order === 'arranged' ? `Sort: ${ORDER_SAYS[order]}` : `Sort: ${ORDER_SAYS[order]} · dragging a row returns to ${ORDER_SAYS.arranged}`,
          dataset: { part: 'sort', order },
          attrs: {
            'aria-label': order === 'arranged' ? `Sort: ${ORDER_SAYS[order]}` : `Sort: ${ORDER_SAYS[order]}. Dragging a row returns to ${ORDER_SAYS.arranged}`,
            'aria-haspopup': 'menu',
            'aria-expanded': String(this.orderPop !== null),
          },
          on: { click: () => (this.orderPop ? this.closeOrders(true) : this.showOrders()) },
        },
        orderGlyph(order === 'arranged' ? null : order, 13),
      ),
    );
    if (at) this.restTools.querySelector<HTMLElement>(`[data-part="${at}"]`)?.focus();
  }

  /** The broom: after confirming, closes the ordinary pages the list shows (main asks each page as a manual close does); the toast offers Undo. */
  private closeOrdinary(): void {
    const space = this.store.activeSpace();
    const ids = [...this.sweepIds];
    if (!space) return;
    // Nothing to close: a press says so, unless the last sweep's toast with its Undo is up (it explains why, and Undo is
    // worth more than a second message).
    if (ids.length === 0) {
      if (!this.store.state.toastUndo) this.actions.report('No ordinary pages to close here');
      return;
    }
    const n = ids.length;
    void confirmed(
      destroyQuestion({
        icon: 'trash',
        title: `Close ${n} ordinary ${n === 1 ? 'page' : 'pages'}?`,
        detail: 'Pinned tabs, favorites, splits, your own folders, and what is not a page stay. Undo brings them back.',
        deed: `Close ${n} ${n === 1 ? 'Page' : 'Pages'}`,
      }),
      () => this.restTools.querySelector<HTMLElement>('.lens-sweep'),
    ).then((yes) => {
      if (!yes) return;
      void api
        .invoke('pages:close-ordinary', { spaceId: space.id, itemIds: ids })
        .then(({ closeId, count }) => {
          if (closeId) this.actions.closedPages(closeId, count);
        })
        .catch(this.actions.report);
    });
  }

  /** The orders as icons in a small menu under their button: a press chooses and closes it. */
  private showOrders(): void {
    const space = this.store.activeSpace();
    if (!space || this.lensOf(space)?.kind === 'project') return;
    this.closeOrders();
    const pop = h('div', { class: 'order-pop', attrs: { role: 'menu', 'aria-label': 'Sort the list' } });
    for (const one of LIST_ORDERS) {
      const on = one === space.order;
      pop.append(
        h(
          'button',
          {
            class: `order-opt${on ? ' on' : ''}`,
            type: 'button',
            title: one === 'arranged' ? `${ORDER_SAYS[one]} · the order you dragged` : one === 'kind' ? `${ORDER_SAYS[one]} · pages, agents, terminals, boards` : `${ORDER_SAYS[one]} · by when each was last in front`,
            dataset: { order: one },
            attrs: { role: 'menuitemradio', 'aria-checked': String(on), 'aria-label': ORDER_SAYS[one], tabindex: '-1' },
            on: { click: () => this.setOrder(one) },
          },
          orderGlyph(one, 15),
        ),
      );
    }
    pop.addEventListener('keydown', (event) => {
      const options = [...pop.querySelectorAll<HTMLElement>('.order-opt')];
      const at = options.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeOrders(true);
      } else if (event.key === 'Tab') {
        this.closeOrders();
      } else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (at + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
        options[next]?.focus();
      }
    });
    // Beside its button on the ordinary section's rule: under it when there is room, else above (the rule may be anywhere
    // in the list).
    this.sb.el.appendChild(pop);
    this.orderPop = pop;
    const button = this.restTools.querySelector<HTMLElement>('.lens-sort');
    button?.setAttribute('aria-expanded', 'true');
    const side = this.sb.el.getBoundingClientRect();
    const anchor = button?.getBoundingClientRect() ?? side;
    const height = pop.getBoundingClientRect().height;
    const below = anchor.bottom + 4 + height <= side.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 4 - side.top : anchor.top - 4 - height - side.top)}px`;
    // Opened by a key it appears at once; by the pointer it animates in from its button.
    if (!keyboardDriven()) enter(pop, 0, 4);
    (pop.querySelector<HTMLElement>('.order-opt.on') ?? pop.querySelector<HTMLElement>('.order-opt'))?.focus();
    window.setTimeout(() => document.addEventListener('pointerdown', this.onOrdersOutside, true), 0);
  }

  /** Closes the orders menu; `back`: focus returns to its button. */
  private closeOrders(back = false): void {
    if (!this.orderPop) return;
    document.removeEventListener('pointerdown', this.onOrdersOutside, true);
    this.orderPop.remove();
    this.orderPop = null;
    const button = this.restTools.querySelector<HTMLElement>('.lens-sort');
    button?.setAttribute('aria-expanded', 'false');
    if (back) button?.focus();
  }

  private onOrdersOutside = (event: PointerEvent): void => {
    if ((event.target as HTMLElement | null)?.closest?.('.order-pop, .lens-sort')) return;
    this.closeOrders();
  };

  /** Shows the list in another order: a view over the manual order, which stays (main keeps it per space). */
  private setOrder(order: ListOrder): void {
    const space = this.store.activeSpace();
    this.closeOrders(true);
    if (!space) return;
    // Chosen now, it reads the current times, wherever the pointer is.
    this.sb.times = { ...(this.store.state.snapshot?.lastActive ?? {}) };
    void api.invoke('space:order', { spaceId: space.id, order }).catch(this.actions.report);
  }

  /**
   * The open list's top level in the space's order (shared/list-order.ts): the projects' shelf, then the rest (by kind,
   * the projects keep theirs since they are all one kind). Folders and splits move as a whole and keep their own order.
   * Returns the tabs in drawing order and, by kind, where each kind begins (its head's tab).
   */
  ordered(open: readonly Item[], order: ListOrder, space: Space, facts: ReadonlyMap<string, TabFacts>): { walk: Item[]; heads: Map<string, { kind: MemberKind; count: number }> } {
    const members: Array<ListMember & { items: Item[]; project: boolean }> = [];
    const byKey = new Map<string, (typeof members)[number]>();
    for (const item of open) {
      const split = space.splits.find((one) => one.itemIds.includes(item.id));
      const groupId = space.groupOf[split ? split.id : item.id];
      const group = groupId !== undefined ? space.groups.find((one) => one.id === groupId) : undefined;
      const key = group ? `group:${group.id}` : split ? `split:${split.id}` : item.id;
      let member = byKey.get(key);
      if (!member) {
        member = { key, ids: [], items: [], kind: group ? 'folder' : split ? 'split' : (facts.get(item.id)?.kind ?? 'web'), project: group !== undefined && group.root !== null };
        byKey.set(key, member);
        members.push(member);
      }
      member.items.push(item);
      (member.ids as string[]).push(item.id);
    }
    // The order is a tool of the ordinary section (it sits on that section's rule): the projects keep theirs.
    const upper = orderMembers(
      members.filter((member) => member.project),
      'arranged',
      this.sb.times,
    );
    const lower = orderMembers(
      members.filter((member) => !member.project),
      order,
      this.sb.times,
    );
    const heads = new Map<string, { kind: MemberKind; count: number }>();
    if (order === 'kind') {
      const begun = new Map<MemberKind, { kind: MemberKind; count: number }>();
      for (const member of lower) {
        let head = begun.get(member.kind);
        if (!head) {
          head = { kind: member.kind, count: 0 };
          begun.set(member.kind, head);
          // Pages come first, right under the ordinary section's rule, whose sign is already the globe.
          if (!(begun.size === 1 && member.kind === 'web')) heads.set(member.items[0]!.id, head);
        }
        head.count += member.items.length;
      }
    }
    return { walk: [...upper, ...lower].flatMap((member) => member.items), heads };
  }

  /** Where a kind begins in the order by kind: its sign and a hairline, its name and count for screen readers and the tooltip. */
  kindHead(kind: MemberKind): HTMLElement {
    const glyph = kind === 'web' ? icon('globe', 12) : kind === 'split' ? icon('columns', 12) : kind === 'folder' ? folderGlyph(12) : kindTile(kind, 13);
    return h('div', { class: 'kind-head', title: MEMBER_SAYS[kind], dataset: { kind }, attrs: { role: 'separator', 'aria-label': MEMBER_SAYS[kind] } }, h('span', { class: 'kind-sign' }, glyph));
  }

  /**
   * The list arranged by need: what needs the user, what works, what waits for review, then the rest, each section
   * headed by its bead and a count (its name is the tooltip). A split stays whole, where its most urgent tab is. Folders
   * wait until the arrangement ends; rows cannot be dragged in it (an order by need is not the list's order).
   */
  drawByNeed(open: readonly Item[], facts: readonly TabFacts[], splitOf: (id: string) => Split | undefined, activeId: string | null, inLayout: ReadonlySet<string>, state: UiState): HTMLElement[] {
    const out: HTMLElement[] = [];
    const traits = new Map(facts.map((one) => [one.id, one.traits]));
    const NEEDS = ['calls', 'works', 'review'] as const;
    const need = (id: string): number => {
      const has = traits.get(id);
      const at = NEEDS.findIndex((one) => has?.has(one));
      return at < 0 ? NEEDS.length : at;
    };
    const sections: SidebarEntry[][] = [[], [], [], []];
    const placed = new Set<string>();
    for (const item of open) {
      const split = splitOf(item.id);
      if (split) {
        if (placed.has(split.id)) continue;
        placed.add(split.id);
        sections[Math.min(...split.itemIds.map(need))]!.push({ kind: 'split', split });
      } else sections[need(item.id)]!.push({ kind: 'item', item });
    }
    const heads = [
      { says: TRAIT_SAYS.calls, glyph: () => h('span', { class: 'bead waits' }) },
      { says: TRAIT_SAYS.works, glyph: () => h('span', { class: 'bead works' }) },
      { says: TRAIT_SAYS.review, glyph: () => h('span', { class: 'bead review' }) },
      { says: 'The rest', glyph: () => h('span', { class: 'need-rest' }) },
    ];
    sections.forEach((entries, index) => {
      if (entries.length === 0) return;
      const head = heads[index]!;
      out.push(h('div', { class: 'need-head', title: head.says, attrs: { role: 'heading', 'aria-level': '3', 'aria-label': head.says } }, head.glyph()));
      for (const entry of entries) {
        for (const row of entry.kind === 'split' ? [this.sb.blocks.splitBlock(entry.split, activeId, state)] : [this.sb.rows.itemRow(entry.item, entry.item.id === activeId, inLayout.has(entry.item.id), state)]) {
          for (const one of [row, ...row.querySelectorAll<HTMLElement>('[draggable]')]) one.removeAttribute('draggable');
          out.push(row);
        }
      }
    });
    return out;
  }

  /** What the filter knows of a tab: its kind, what it needs or does now, and the words it can be found by. */
  factsOf(item: Item, state: UiState, copies: ReadonlySet<string>): TabFacts {
    const task = taskOfItem(state.tasks, item);
    const traits = new Set<TabTrait>();
    // A path matches by its last two parts: every path holds the home folder's name, which would match everything.
    const tail = (place: string | null | undefined): string => (place ? place.split('/').filter(Boolean).slice(-2).join('/') : '');
    const words: string[] = [itemTitle(item)];
    const kind: TabKind = item.kind === 'web' ? 'web' : item.kind === 'agent' || (item.kind === 'terminal' && task) ? 'agent' : item.kind === 'terminal' ? 'terminal' : 'board';
    if (task) {
      const { bead } = taskStateIn(state, task);
      // Asleep, it calls for nobody until it wakes (threadCalls).
      if ((bead === 'waits' || bead === 'failed') && this.sb.rows.asleep(task, state) === null) traits.add('calls');
      if (bead === 'works') traits.add('works');
      if (bead === 'review') traits.add('review');
      const thread = task.threadId ? state.threads.find((one) => one.id === task.threadId) : undefined;
      words.push(task.title, task.branch ?? '', task.pull ? `#${task.pull.number}` : '', thread?.lastSaid ?? '', ...(task.labels ?? []));
    } else if (item.kind === 'agent') {
      const thread = state.threads.find((one) => one.id === item.threadId);
      if (thread && threadCalls(thread)) traits.add('calls');
      if (thread && (thread.status === 'working' || thread.status === 'starting')) traits.add('works');
      words.push(thread?.lastSaid ?? '');
    }
    if (item.kind === 'web') {
      words.push(item.url);
      if (state.asking.includes(item.id)) traits.add('calls');
      if (item.audible && !item.muted) traits.add('playing');
      if (item.asleep) traits.add('asleep');
      if (copies.has(item.id)) traits.add('duplicate');
    }
    if (item.kind === 'terminal') {
      words.push(tail(item.cwd));
      if (!task && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId))) traits.add('calls');
    }
    if (item.kind === 'agent') words.push(tail(item.cwd));
    if (item.kind === 'board') words.push(tail(item.path));
    return { id: item.id, kind, traits, words: words.filter((word) => word !== ''), ...(task?.labels?.length ? { labels: task.labels } : {}) };
  }
}
