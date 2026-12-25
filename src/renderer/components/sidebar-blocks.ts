// The blocks of the list: a folder (or a project, or a tray) with its head and rows, a split as one row of cells,
// the days of a tray, and a conversation's nest. The patterns a split can be arranged in.

import type { Item, Split, TabGroup, AgentItem } from '../../shared/ipc.ts';
import { foldedUnder, type ProjectSection } from '../../shared/project-sections.ts';
import { sessionsOf } from '../../shared/term-panes.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { bringUpTo, h, icon } from '../lib/dom.ts';
import { enter } from '../lib/motion.ts';
import { projectMarkOf, tintMark } from '../lib/project-mark.ts';
import { taskOfItem, type Store, type UiState } from '../store.ts';
import { parentOf, subagentHasRow, type Task } from '../../shared/tasks.ts';
import { dayFolded, dayName, trayDays } from '../../shared/trays.ts';
import { filterOn } from '../../shared/tab-filter.ts';
import { MAX_PANES, arrange, arrangePatternsFor, arrangedAs, type ArrangePattern } from '../../shared/layout.ts';
import { layoutGlyph } from '../lib/layout-glyph.ts';
import { folderGlyph, itemIcon, splitGlyph } from '../lib/kind-icon.ts';
import { itemTitle } from '../../shared/items.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';
import type { SidebarEntry } from './sidebar-common.ts';

/** A sign in its chosen colour, or as it is. */
function tinted<T extends HTMLElement | SVGElement>(sign: T, colour: string | undefined): T {
  if (colour) tintMark(sign, colour);
  return sign;
}

/** The names of the patterns a split can be arranged in. */
const ARRANGE_SAYS: Record<ArrangePattern, string> = { columns: 'Columns', rows: 'Rows', grid: 'Grid', 'main-left': 'Main pane on the left', 'main-top': 'Main pane on top' };

export class BlockRows {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  /** The layouts a split can be arranged in, open beside its row. */
  private arrangePop: HTMLElement | null = null;
  editingGroup: string | null = null;
  /** Conversations whose nest was folded by a press while one of its tabs was in front (that tab): it stays folded. */
  private readonly nestShut = new Map<string, string | null>();
  /** A nest folded by a press while children in it asked (their thread ids): it opens again only for a new ask. */
  private readonly askShut = new Map<string, string>();
  editingSplit: string | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
  }

  // ----- the patterns a split can be arranged in ---------------------------------------------

  /** The patterns for this split's number of panes, each drawn as it will look, beside the split's row. */
  private showArrange(splitId: string): void {
    this.hideArrange();
    const split = this.store.activeSpace()?.splits.find((sp) => sp.id === splitId);
    if (!split) return;
    this.actions.hold('arrange');
    const slots = split.itemIds.map((_, index) => index);
    const now = arrangedAs(split.root);
    const pop = h('div', { class: 'arrange-pop', dataset: { split: splitId }, attrs: { role: 'group', 'aria-label': `Arrange the panes of ${split.name}` } });
    for (const pattern of arrangePatternsFor(split.itemIds.length)) {
      pop.appendChild(
        h(
          'button',
          {
            class: `pattern${pattern === now ? ' on' : ''}`,
            title: ARRANGE_SAYS[pattern],
            dataset: { pattern },
            attrs: { 'aria-label': ARRANGE_SAYS[pattern], 'aria-pressed': String(pattern === now) },
            on: {
              click: () => {
                void api.invoke('split:arrange', { splitId, pattern }).catch(this.actions.report);
                this.hideArrange();
              },
            },
          },
          layoutGlyph(arrange(slots, pattern)!, 30, 22, 2),
        ),
      );
    }
    pop.addEventListener('keydown', (event) => {
      const buttons = [...pop.querySelectorAll<HTMLElement>('button')];
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.hideArrange();
        this.sb.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"] .panes-grip`)?.focus();
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        buttons[(at + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
    });
    this.arrangePop = pop;
    this.sb.el.appendChild(pop);
    this.sb.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"] .panes-grip`)?.setAttribute('aria-expanded', 'true');
    // Under the split's row when there is room, else above it.
    const row = this.sb.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(splitId)}"]`);
    const side = this.sb.el.getBoundingClientRect();
    const anchor = row?.getBoundingClientRect() ?? side;
    const height = pop.getBoundingClientRect().height;
    const below = anchor.bottom + 4 + height <= side.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 4 - side.top : anchor.top - 4 - height - side.top)}px`;
    if (!keyboardDriven()) enter(pop, 0, 4);
    (pop.querySelector<HTMLElement>('.pattern.on') ?? pop.querySelector<HTMLElement>('.pattern'))?.focus();
    window.setTimeout(() => document.addEventListener('pointerdown', this.onArrangeOutside, true), 0);
  }

  private hideArrange(): void {
    if (!this.arrangePop) return;
    for (const grip of this.sb.el.querySelectorAll('.panes-grip[aria-expanded="true"]')) grip.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.onArrangeOutside, true);
    this.arrangePop.remove();
    this.arrangePop = null;
    this.actions.release('arrange');
  }

  private onArrangeOutside = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    // The button that opened it closes it with its own click.
    if (target.closest?.('.panes-grip')) return;
    if (this.arrangePop && !this.arrangePop.contains(target)) this.hideArrange();
  };

  /**
   * The right sidebar shows each conversation of a split as an ordinary row, in its own project, with a small split icon at
   * its end; the pages stay in the left list.
   */
  markSplit(row: HTMLElement, item: Item, state: UiState): void {
    const split = this.side === 'right' && item.kind === 'agent' ? this.store.spaceOfItem(item.id)?.splits.find((one) => one.itemIds.includes(item.id)) : undefined;
    if (!split) return;
    const others = split.itemIds.flatMap((id) => ((one) => (one && one.kind !== 'agent' ? [itemTitle(one)] : []))(state.snapshot?.items[id]));
    const says = others.length > 0 ? `In a split with ${others.join(', ')}` : 'In a split';
    row.querySelector('.trail')?.prepend(h('span', { class: 'row-split', title: says, attrs: { role: 'img', 'aria-label': says } }, splitGlyph(split.root, 12)));
  }

  /**
   * A split as one row of the list, divided into a cell per pane. Its sign (the split's panes, drawn) sits
   * where a tab's icon would: pressed, it offers the arrangement patterns, and the row is dragged by it (to move the
   * split, into a folder, onto Favorites or Bookmarks). Each cell shows its pane's icon and title. A press on a cell
   * brings the split forward with that pane in front (lit); a cell dragged out removes its page from the split; a tab
   * dropped on a cell joins the split beside it (or swaps places, from the same split). Narrow cells show only their
   * icons (a container query per cell). On hover, a × closes the split after confirming.
   */
  splitBlock(split: Split, activeId: string | null, state: UiState): HTMLElement {
    const snap = state.snapshot;
    const ids = split.itemIds;
    const n = ids.length;
    const shown = this.store.activeSpace()?.layout?.splitId === split.id;
    const panes = ids.map((id) => snap?.items[id]).filter((item): item is Item => item !== undefined);
    const names = panes.map((item) => itemTitle(item));
    const arrangeOpen = this.arrangePop?.dataset['split'] === split.id;
    const grip = h(
      'button',
      {
        class: 'panes-grip',
        type: 'button',
        title: `${split.name} · arrange its panes · drag to move the split`,
        attrs: { 'aria-label': `Arrange the panes of ${split.name}`, 'aria-haspopup': 'true', 'aria-expanded': String(arrangeOpen) },
        on: {
          click: (event) => {
            event.stopPropagation();
            if (this.arrangePop?.dataset['split'] === split.id) this.hideArrange();
            else this.showArrange(split.id);
          },
        },
      },
      splitGlyph(split.root, 16),
    );
    const cells = panes.map((item, pane) => this.paneCell(item, pane, split, shown && item.id === activeId, state));
    const naming =
      this.editingSplit === split.id
        ? this.sb.inlineRename(`split:${split.id}`, split.name, (value) => void api.invoke('split:rename', { splitId: split.id, name: value }).catch(this.actions.report), () => (this.editingSplit = null), 'name')
        : null;
    const close = h(
      'button',
      {
        class: 'iconbtn sm panes-close',
        type: 'button',
        title: 'Close every tab in the split',
        attrs: { 'aria-label': `Close the ${n} tabs of the split` },
        on: {
          click: (event) => {
            event.stopPropagation();
            // Asked beside the split's row; the row is redrawn while the question is up, so it is looked up by split each time.
            const at = (): HTMLElement | null => this.sb.el.querySelector<HTMLElement>(`.panes-row[data-split="${CSS.escape(split.id)}"]`);
            void confirmed(destroyQuestion({ icon: 'layout', title: `Close ${n} tabs in “${split.name}”?`, deed: `Close ${n} Tabs` }), at).then((yes) => {
              if (yes) void api.invoke('split:close', { splitId: split.id }).catch(this.actions.report);
            });
          },
        },
      },
      icon('x', 12),
    );
    /** The place the split stands in: what is let go beside it takes the same. */
    const place = (): { groupId: string | null; pinned: boolean } => ({ groupId: this.store.activeSpace()?.groupOf[split.id] ?? null, pinned: split.pinned });
    const row: HTMLElement = h(
      'div',
      {
        // Two lines when a cell says what it runs on, as tall as the rows beside it.
        class: `panes-row${shown ? ' shown' : ''}${shown && state.focus ? ' focused' : ''}${cells.some((cell) => cell.querySelector('.item-words')) ? ' speaks' : ''}`,
        dataset: { split: split.id, panes: String(n) },
        attrs: { role: 'group', 'aria-label': `Split: ${names.join(', ')}`, draggable: 'true' },
        on: {
          // The row is dragged as a whole from its sign or from between its cells; a drag that starts on a cell drags that pane.
          dragstart: (event) => {
            const from = event.target as HTMLElement;
            if (from.closest('.pane-cell, input')) {
              if (from.closest('input')) event.preventDefault();
              return;
            }
            this.sb.preview.hidePreview();
            this.hideArrange();
            this.sb.draggingSplit = split.id;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `split:${split.id}`);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          },
          dragend: (event) => {
            if ((event.target as HTMLElement).closest('.pane-cell')) return;
            this.sb.draggingSplit = null;
            row.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
          },
          // A tab dropped on the row's sign joins the split as its last pane (on a cell: beside that pane).
          dragover: (event) => {
            if (this.sb.dragging && !ids.includes(this.sb.dragging) && n < MAX_PANES) {
              event.preventDefault();
              event.stopPropagation();
              this.sb.drops.clearDropMarkers();
              row.classList.add('drop');
              return;
            }
            // A bookmark, a bookmark folder or a favorite lands before or after the split, as beside a row.
            if ((this.sb.draggingBookmark || this.sb.draggingFavorite || this.sb.draggingFolder !== null) && this.sb.drops.takes(place())) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
            }
          },
          dragleave: (event) => {
            if (!row.contains(event.relatedTarget as Node | null)) row.classList.remove('drop', 'drop-before', 'drop-after');
          },
          drop: (event) => {
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            row.classList.remove('drop', 'drop-before', 'drop-after');
            if (this.sb.dragging && !ids.includes(this.sb.dragging) && n < MAX_PANES) {
              event.preventDefault();
              event.stopPropagation();
              const dragging = this.sb.dragging;
              this.actions.dragItem(null);
              void api.invoke('split:add', { splitId: split.id, itemId: dragging }).catch(this.actions.report);
              return;
            }
            if (!this.sb.drops.takes(place())) return;
            const anchor = after ? (ids[n - 1] ?? null) : (ids[0] ?? null);
            if (this.sb.draggingFolder !== null) {
              event.preventDefault();
              event.stopPropagation();
              this.sb.drops.clearDropMarkers();
              void this.sb.bookmarks.landFolderFromLibrary(anchor, after, event.altKey);
            } else if (this.sb.draggingBookmark || this.sb.draggingFavorite) {
              event.preventDefault();
              event.stopPropagation();
              this.sb.drops.clearDropMarkers();
              void this.sb.bookmarks.landFromLibrary(anchor, after, place(), event.altKey);
            }
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('split:context-menu', { splitId: split.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
        },
      },
      grip,
      ...(naming ? [naming] : cells),
      split.favoriteId ? h('span', { class: 'panes-fav', title: 'In Favorites', attrs: { role: 'img', 'aria-label': 'In Favorites' } }, icon('star', 10)) : null,
      close,
    );
    // Another split or a folder dropped on it lands before or after it.
    this.sb.drops.installBlockReorder(row, split.id, () => ({ first: split.itemIds[0] ?? null, last: split.itemIds[split.itemIds.length - 1] ?? null, ...place() }));
    return row;
  }

  /** Brings the cell of a split's pane up to what its page says now, where it stands. */
  refreshCell(cell: HTMLElement, item: Item, state: UiState): void {
    const split = this.store.activeSpace()?.splits.find((one) => one.itemIds.includes(item.id));
    if (!split) return;
    bringUpTo(cell, this.paneCell(item, split.itemIds.indexOf(item.id), split, cell.classList.contains('active'), state), ['loading', 'asleep']);
    const names = split.itemIds.flatMap((id) => (state.snapshot?.items[id] ? [itemTitle(state.snapshot.items[id])] : []));
    cell.closest('.panes-row')?.setAttribute('aria-label', `Split: ${names.join(', ')}`);
  }

  /** One pane of a split's row: a button named for what it shows (the front pane is lit and current), draggable out. */
  private paneCell(item: Item, pane: number, split: Split, lit: boolean, state: UiState): HTMLElement {
    const ids = split.itemIds;
    const title = itemTitle(item);
    const task = taskOfItem(state.tasks, item);
    // The cell shows what its row would: that it asks something, or waits for the user.
    const waits = (item.kind === 'web' && state.asking.includes(item.id)) || (item.kind === 'terminal' && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId)));
    const classes = ['pane-cell'];
    if (lit) classes.push('active');
    if (item.kind === 'web' && item.loading) classes.push('loading');
    if (item.kind === 'web' && item.asleep) classes.push('asleep');
    const cell: HTMLElement = h(
      'div',
      {
        class: classes.join(' '),
        title,
        dataset: { id: item.id, pane: String(pane) },
        attrs: { role: 'button', draggable: 'true', 'aria-label': `Show ${title}`, ...(lit ? { 'aria-current': 'true' } : {}) },
        on: {
          click: (event) => {
            this.sb.kbdKey = item.id;
            // A pointer press (not Enter on the cursor's cell, which also arrives as a click).
            if (event.detail > 0) this.sb.cursorLive = false;
            this.actions.activateItem(item.id);
          },
          auxclick: (event) => {
            if (event.button === 1) this.actions.closeItem(item.id);
          },
          contextmenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            void api.invoke('item:context-menu', { itemId: item.id }).catch(this.actions.report);
          },
          // Dragged out of the row, the page leaves the split and lands where it is dropped: beside a row, at the end, in a folder.
          dragstart: (event) => {
            this.sb.preview.hidePreview();
            this.hideArrange();
            this.sb.dragging = item.id;
            cell.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', item.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            this.actions.dragItem(item.id);
          },
          dragend: () => {
            this.sb.dragging = null;
            cell.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
            this.actions.dragItem(null);
          },
          // A tab dropped on a pane joins the split beside it; a pane of the same split swaps places with it.
          dragover: (event) => {
            if (!this.sb.dragging || this.sb.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            this.sb.drops.clearDropMarkers();
            cell.classList.add(ids.includes(this.sb.dragging) ? 'drop-swap' : 'drop-into');
          },
          dragleave: () => cell.classList.remove('drop-swap', 'drop-into'),
          drop: (event) => {
            if (!this.sb.dragging || this.sb.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            const dragging = this.sb.dragging;
            this.sb.drops.clearDropMarkers();
            this.actions.dragItem(null);
            const from = ids.indexOf(dragging);
            void this.sb.drops.ensureShown(item.id).then(() => {
              if (from !== -1) this.actions.swapPanes(from, pane);
              else if (ids.length < MAX_PANES) this.actions.insertPane(pane, dragging, 'auto'); // the pane splits along its longer side
              else this.actions.assignPane(pane, dragging);
            });
          },
        },
      },
      h('span', { class: 'ico' }, task ? this.sb.rows.figure(task, state, 14) : itemIcon(item)),
      h('span', { class: 'label' }, title),
      waits ? h('span', { class: 'dot attention', title: 'Waits for you', attrs: { role: 'img', 'aria-label': 'Waits for you' } }) : null,
    );
    return cell;
  }

  /** A named, collapsible group of rows. Header: chevron, name (double-click renames), count, close-all. */
  tabGroup(folder: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState, section: ProjectSection = null): HTMLElement {
    // In a host's section a project has its own fold, and what its head does (fold, archive, its menu, a new conversation)
    // applies to that section alone.
    const group: TabGroup = section !== null && folder.root !== null ? { ...folder, collapsed: foldedUnder(folder, section) } : folder;
    const inSection = section !== null && folder.root !== null ? { hostId: section } : {};
    const memberIds = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'item') memberIds.add(e.item.id);
      else {
        memberIds.add(e.split.id);
        for (const id of e.split.itemIds) memberIds.add(id);
      }
    }
    const tabCount = entries.reduce((sum, e) => sum + (e.kind === 'item' ? 1 : e.split.itemIds.length), 0);
    const members = { length: entries.length };
    // On the left a folder with a root is one no linked host knows: an ordinary folder (chevron, Dissolve, Close; no
    // Archive, no new conversation, no project page).
    const project = group.root !== null && this.side === 'right';
    // A project's tray: named after its project (not renamable), in the projects' order (not draggable).
    const tray = group.tray !== undefined;
    const toggleGroup = (event: MouseEvent | KeyboardEvent): void => {
      // ⌥ folds or unfolds every folder and split at once.
      if (event.altKey) void api.invoke('sidebar:collapse-all', { collapsed: !group.collapsed }).catch(this.actions.report);
      else void api.invoke('group:toggle', { groupId: group.id, ...inSection }).catch(this.actions.report);
    };
    const name =
      this.editingGroup === group.id
        ? this.groupNameField(group)
        : h(
            'span',
            {
              class: 'name',
              title: tray ? group.name : 'Double-click to rename',
              // A project's head has no chevron: its name is the keyboard control that folds it and reports whether its agents and
              // pages are shown (a folder of tabs keeps its chevron for that).
              ...(project ? { attrs: { role: 'button', tabindex: '0', 'aria-expanded': String(!group.collapsed), 'aria-label': group.name } } : {}),
              on: {
                dblclick: (e) => {
                  e.stopPropagation();
                  // A tray is not renamed (its name is its project's): its first click toggled it, and the double-click toggles it back.
                  if (tray) return void api.invoke('group:toggle', { groupId: group.id }).catch(this.actions.report);
                  window.clearTimeout(this.sb.groupClickTimer);
                  // A project's first click toggled it at once: a double-click renames and toggles it back.
                  if (project) void api.invoke('group:toggle', { groupId: group.id, ...inSection }).catch(this.actions.report);
                  this.editingGroup = group.id;
                  this.sb.render(this.store.state);
                },
                keydown: (e) => {
                  if (!project || (e.key !== 'Enter' && e.key !== ' ')) return;
                  // Handled here: the list's own keys would act on its cursor's row.
                  e.preventDefault();
                  e.stopPropagation();
                  toggleGroup(e);
                },
              },
            },
            group.name,
          );
    const head: HTMLElement = h(
      'div',
      {
        class: `group-head tab-group-head${project ? ' project-head' : ''}${tray ? ' ptray-head' : ''}`,
        attrs: { draggable: tray ? 'false' : 'true' },
        on: {
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.sb.preview.hidePreview();
            this.sb.draggingGroup = group.id;
            this.sb.handOrder.orderDrag = this.sb.handOrder.orderOf(block);
            block.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `folder:${group.id}`);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          },
          dragend: () => {
            this.sb.draggingGroup = null;
            block.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
          },
          click: (event) => {
            if ((event.target as HTMLElement).closest('button, input')) return;
            if (event.detail > 1) return; // the second click of a double-click: renaming, not toggling
            const toggle = () => void api.invoke('group:toggle', { groupId: group.id }).catch(this.actions.report);
            // A project's head folds and unfolds at the first press wherever it is pressed (a double-click on its name still
            // renames: its second click is ignored above). Rename is also in its menu.
            if (project || tray) return toggleGroup(event);
            if ((event.target as HTMLElement).closest('.name')) {
              // The name renames on double-click: wait long enough to tell the two apart.
              window.clearTimeout(this.sb.groupClickTimer);
              this.sb.groupClickTimer = window.setTimeout(() => {
                if (this.editingGroup !== group.id) toggle();
              }, 260);
            } else toggle();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('group:context-menu', { groupId: group.id, x: event.clientX, y: event.clientY, ...inSection, ...(group.root !== null && !project && !tray ? { ordinary: true } : {}), ...this.sb.handOrder.orderMenuOf(block) }).catch(this.actions.report);
          },
        },
      },
      // In the icon's place: a project's own icon, the same at rest, on hover and with focus; a user folder keeps the
      // folder icon that becomes its chevron.
      project
        ? h('span', { class: 'ico', attrs: { 'aria-hidden': 'true' } }, projectMarkOf(state.projectIcons, group.root, 14))
        : h(
            'button',
            { class: `iconbtn sm chev lead${group.collapsed ? '' : ' open'}`, title: group.collapsed ? 'Expand folder' : 'Collapse folder', attrs: { 'aria-expanded': String(!group.collapsed) }, on: { click: (e) => { e.stopPropagation(); toggleGroup(e); } } },
            // In the icon's place: a folder (a tray: its project's picture), which becomes the chevron on hover. A user folder has
            // its chosen colour; a tray, its project's mark in the project's colour.
            h('span', { class: 'ico' }, tray ? projectMarkOf(state.projectIcons, group.tray!, 14) : tinted(folderGlyph(14), group.colour)),
            icon('chevron', 12),
          ),
      name,
      group.favoriteId ? h('span', { class: 'fav-mark', title: 'In Favorites', attrs: { role: 'img', 'aria-label': 'In Favorites' } }, icon('star', 10)) : null,
      // The folder shows one mark per task, in order: folded, it still shows who waits and who works.
      group.collapsed ? this.sb.rows.leadsOf(entries, state) : null,
      h('span', { class: 'spacer' }),
      h(
        'span',
        { class: 'actions' },
        // A project's folder starts the next task for that project. In a host's section the desk opens on it with that
        // host's agents.
        project && group.root ? h('button', { class: 'iconbtn sm new-task', title: `New conversation in ${group.name}`, on: { click: () => this.actions.newTask(group.root!, section ?? undefined) } }, icon('plus', 12)) : null,
        // The project's own page: its setup (skills, MCP servers, Auto, scripts) and its conversations to review.
        project
          ? h(
              'button',
              {
                class: 'iconbtn sm proj-settings',
                type: 'button',
                title: `Settings of ${group.name}: who runs its agents, its skills and MCP servers, its scripts and variables`,
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    void api.invoke('project:page', { groupId: group.id, page: 'settings' }).catch(this.actions.report);
                  },
                  dblclick: (event) => event.stopPropagation(),
                },
              },
              icon('settings', 12),
            )
          : null,
        // A project's only way out of the list: Archive (nothing is closed or deleted); it comes back from Archived at the bottom.
        project
          ? h(
              'button',
              {
                class: 'iconbtn sm proj-archive',
                type: 'button',
                title: `Archive ${group.name}: it leaves the list, and nothing is closed or deleted (its conversations and files are kept). Archived, at the bottom, brings it back`,
                attrs: { 'aria-label': `Archive ${group.name}` },
                on: { click: (event) => { event.stopPropagation(); void api.invoke('project:archive', { groupId: group.id, hostId: section }).catch(this.actions.report); }, dblclick: (event) => event.stopPropagation() },
              },
              icon('archive', 12),
            )
          : null,
        // What the project's tray keeps: its last days or its newest pages, in a card under the head.
        tray
          ? h(
              'button',
              {
                class: `iconbtn sm tray-keep${this.sb.browsing.trayKeepOpen === group.id ? ' on' : ''}`,
                type: 'button',
                title: `What ${group.name}’s tray keeps: the pages of its last days, or its newest pages`,
                attrs: { 'aria-label': `What ${group.name}’s tray keeps`, 'aria-haspopup': 'dialog', 'aria-expanded': String(this.sb.browsing.trayKeepOpen === group.id) },
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    if (this.sb.browsing.trayKeepOpen === group.id) this.sb.browsing.hideTrayKeep(true);
                    else this.sb.browsing.showTrayKeep(group.id, group.tray!, group.name);
                  },
                  dblclick: (event) => event.stopPropagation(),
                },
              },
              icon('settings', 12),
            )
          : null,
        project ? null : h('button', { class: 'iconbtn sm', title: 'Dissolve folder (keep the tabs)', on: { click: () => void api.invoke('group:ungroup', { groupId: group.id }).catch(this.actions.report) } }, icon('single', 12)),
        project ? null : h(
          'button',
          {
            class: 'iconbtn sm',
            // Like a split's: the tabs close and the folder goes with them (an empty one goes at once).
            title: tabCount === 0 ? 'Remove the folder' : 'Close the folder and its tabs',
            on: {
              click: () => {
                const close = (): void => void api.invoke('group:close', { groupId: group.id }).catch(this.actions.report);
                if (tabCount < 2) return close();
                const row = (): HTMLElement | null => this.sb.el.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(group.id)}"] .tab-group-head`);
                void confirmed(destroyQuestion({ icon: 'folder', title: `Close ${tabCount} tabs in “${group.name}”?`, deed: `Close ${tabCount} Tabs` }), row).then((yes) => {
                  if (yes) close();
                });
              },
            },
          },
          icon('x', 12),
        ),
      ),
    );
    /** The item or split being dragged, unless it is already a member of this folder. */
    const incoming = (): string | null => {
      const id = this.sb.draggingSplit ?? this.sb.drops.tab();
      return id && !memberIds.has(id) && this.sb.drops.joins(group.id) ? id : null;
    };
    /** A bookmark or a favorite opens in a folder let go on its head too, not only between its rows (an empty one has none). */
    const saved = (): boolean => this.side === 'left' && this.sb.drops.carriesSaved();
    const collapsed = group.collapsed && !filterOn(this.sb.filter);
    const block: HTMLElement = h('div', { class: `group tab-group${collapsed ? ' collapsed' : ''}${members.length === 0 ? ' empty' : ''}`, dataset: { group: group.id } }, head);
    // The project's own screen (overview, changes, …) has no row: its folder's head stands for it.
    const front = activeId !== null ? state.snapshot?.items[activeId] : undefined;
    if (group.root !== null && front?.kind === 'project' && front.groupId === group.id && !front.threadId) head.classList.add('holds-front');
    // Folded, the head takes the front row's highlight when the page in front is in it.
    if (collapsed && activeId !== null && memberIds.has(activeId)) head.classList.add('holds-front');
    if (members.length === 0 && !collapsed && !tray) block.appendChild(h('div', { class: 'group-empty', title: 'Drop tabs or splits here' }));
    // Another folder dragged over this one lands before or after it (not over a tray: trays keep the projects' order).
    if (!tray) this.sb.drops.installBlockReorder(block, group.id, () => {
      const home = this.store.spaceOfGroup(group.id);
      const ids = home?.itemIds ?? [];
      const own = ids.filter((id) => memberIds.has(id) || memberIds.has(home?.splits.find((sp) => sp.itemIds.includes(id))?.id ?? ''));
      return { first: own[0] ?? null, last: own[own.length - 1] ?? null, groupId: null, pinned: false };
    });
    block.addEventListener('dragover', (event) => {
      if (!incoming() && !saved()) return;
      if ((event.target as HTMLElement).closest('.item, .panes-row')) return; // rows and splits handle their own drops
      event.preventDefault();
      head.classList.add('drop');
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) head.classList.remove('drop');
    });
    block.addEventListener('drop', (event) => {
      const id = incoming();
      if (!id && !saved()) return;
      if ((event.target as HTMLElement).closest('.item, .panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      head.classList.remove('drop');
      if (!id) return void this.sb.bookmarks.landFromLibrary(null, false, { groupId: group.id, pinned: false }, event.altKey);
      if (this.sb.dragging) this.actions.dragItem(null);
      void api.invoke('group:add', { itemId: id, groupId: group.id }).catch(this.actions.report);
    });
    if (!collapsed && tray) this.trayDayRows(block, group, entries, activeId, inLayout, state);
    else if (!collapsed) {
      const nest = group.root !== null ? this.nestOf(entries, state.tasks) : null;
      for (const e of entries) {
        if (e.kind === 'split') {
          block.appendChild(this.splitBlock(e.split, activeId, state));
          continue;
        }
        if (nest && e.item.kind === 'project' && !e.item.threadId) continue;
        if (nest?.childIds.has(e.item.id)) continue;
        const row = this.sb.rows.itemRow(e.item, e.item.id === activeId, inLayout.has(e.item.id), state);
        this.markSplit(row, e.item, state);
        block.appendChild(row);
        if (nest && e.item.kind === 'agent') this.agentNest(block, row, e.item, nest.children.get(e.item.threadId) ?? [], group.id, activeId, inLayout, state);
      }
      // Tasks saved for later in this project: after its tabs, as a ring.
      if (group.root !== null) for (const draft of state.drafts.filter((one) => one.folder === group.root)) block.appendChild(this.sb.rows.draftRow(draft, state));
    }
    return block;
  }

  /**
   * A tray's rows in one folder per day, right under the project: Today, Yesterday, then dates, newest first, by the day
   * each tab or split landed in the tray, whatever its kind (each row shows its kind's sign). A day with nothing has no
   * folder. Today and Yesterday start open, older days folded, until the user toggles one (kept in the tray). A day's
   * head is indented one step, its rows half a step more.
   */
  private trayDayRows(block: HTMLElement, group: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState): void {
    const now = Date.now();
    const dated = entries.map((entry) => ({ id: entry.kind === 'split' ? entry.split.id : entry.item.id, entry }));
    for (const day of trayDays(dated, group.landed, state.snapshot?.lastActive ?? {}, now)) {
      const shut = dayFolded(day.at, now, group.dayFolds, day.key) && !filterOn(this.sb.filter);
      const words = dayName(day.at, now);
      const foldDay = (): void => void api.invoke('tray:fold-day', { groupId: group.id, key: day.key, folded: !shut }).catch(this.actions.report);
      const dayHead = h(
        'div',
        {
          class: `group-head ptray-day${shut ? ' folded' : ''}`,
          dataset: { day: day.key, group: group.id },
          // A press anywhere on the head folds it, like a tray's; it is not draggable (days keep their order).
          on: {
            click: (event) => {
              if (!(event.target as HTMLElement).closest('button')) foldDay();
            },
          },
        },
        h(
          'button',
          {
            class: `iconbtn sm chev lead${shut ? '' : ' open'}`,
            type: 'button',
            title: shut ? `Show ${words}` : `Hide ${words}`,
            attrs: { 'aria-expanded': String(!shut), 'aria-label': `${words} in ${group.name}` },
            on: {
              click: (event) => {
                event.stopPropagation();
                foldDay();
              },
            },
          },
          // In the folder icon's place, the calendar; on hover it becomes the chevron that folds it.
          h('span', { class: 'ico' }, icon('calendar', 12)),
          icon('chevron', 12),
        ),
        h('span', { class: 'name' }, words),
      );
      // Folded, it stands for the tab in front when that tab is in it (in one of its splits too).
      const holds = (one: SidebarEntry): boolean => activeId !== null && (one.kind === 'split' ? one.split.itemIds.includes(activeId) : one.item.id === activeId);
      if (shut && day.items.some((one) => holds(one.entry))) dayHead.classList.add('holds-front');
      block.appendChild(dayHead);
      if (shut) continue;
      for (const { entry } of day.items) {
        const rows = entry.kind === 'split' ? [this.splitBlock(entry.split, activeId, state)] : [this.sb.rows.itemRow(entry.item, entry.item.id === activeId, inLayout.has(entry.item.id), state)];
        for (const row of rows) {
          row.classList.add('in-day');
          block.appendChild(row);
        }
      }
    }
  }

  /**
   * In a project's folder, what belongs to one of its conversations, by thread: its own pages (Agent setup), the
   * terminal opened beside it, the pages lent to it, its branches, and the tasks its agent started through Mozel's door.
   * A branch of a branch goes in the nest of the first conversation that is nobody's branch here, so nothing is hidden.
   */
  private nestOf(entries: SidebarEntry[], tasks: readonly Task[]): { children: Map<string, Item[]>; childIds: Set<string> } {
    const items = entries.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
    // A lead may be in a split (beside a page): its helpers still belong to it, not to rows of their own.
    const inSplits = entries.flatMap((e) => (e.kind === 'split' ? e.split.itemIds.map((id) => this.store.state.snapshot?.items[id]).filter((item): item is Item => item !== undefined) : []));
    const agents = new Map([...items, ...inSplits].filter((item): item is AgentItem => item.kind === 'agent').map((item) => [item.threadId, item]));
    // The conversation that asked for each task, by the task's own conversation.
    const askedBy = new Map(
      tasks.flatMap((task) => {
        const parent = parentOf(task);
        return task.threadId && parent ? [[task.threadId, parent] as const] : [];
      }),
    );
    const ownerOf = (item: Item): string | null => {
      const of = item.kind === 'terminal' ? (item.of ?? null) : item.kind === 'agent' ? (item.of ?? askedBy.get(item.threadId) ?? null) : item.kind === 'web' ? (item.agent?.threadId ?? null) : item.kind === 'project' ? (item.threadId ?? null) : null;
      return of !== null && agents.has(of) && !(item.kind === 'agent' && item.threadId === of) ? of : null;
    };
    const top = (threadId: string): string => {
      let at = threadId;
      for (let step = 0; step < 16; step += 1) {
        const agent = agents.get(at);
        const up = agent ? ownerOf(agent) : null;
        if (up === null) break;
        at = up;
      }
      return at;
    };
    const children = new Map<string, Item[]>();
    const childIds = new Set<string>();
    // A host's helper (a sub-agent with no transcript of its own; T3 Code keeps them inside their lead) has no row: it
    // shows as part of its lead (the grains on its figure, the lead's twinkle, the helper line in the lead's
    // conversation). Only while it waits for the user does it appear under its lead, until answered (a row of its own
    // would open an empty conversation).
    const hidden = new Set(tasks.filter((task) => task.threadId !== null && !subagentHasRow(task, this.store.state.threads.find((thread) => thread.id === task.threadId)?.status)).map((task) => task.threadId!));
    for (const item of items) {
      const owner = ownerOf(item);
      if (owner === null) continue;
      childIds.add(item.id);
      if (item.kind === 'agent' && hidden.has(item.threadId)) continue;
      const at = top(owner);
      children.set(at, [...(children.get(at) ?? []), item]);
    }
    return { children, childIds };
  }

  /**
   * A conversation's nest: the caret at the end of its row opens it, and it opens by itself when one of its tabs comes
   * to the front. It holds a lead's team and its tabs (the branch and its changes are shown in the chat). A conversation
   * with nothing of its own has no caret.
   */
  private agentNest(block: HTMLElement, row: HTMLElement, agent: AgentItem, children: Item[], groupId: string, activeId: string | null, inLayout: Set<string>, state: UiState): void {
    const task = state.tasks.find((one) => one.threadId === agent.threadId);
    // A lead with agents of its own: its team (members, what was said, its switch) gets a page of its own. A host's helper
    // shown here while it asks is not a team member.
    const hasKids = children.some((child) => child.kind === 'agent' && state.tasks.find((one) => one.threadId === child.threadId)?.subagent !== true);
    const isLead = task !== undefined && parentOf(task) === null;
    const teamRow = hasKids && isLead && !children.some((child) => child.kind === 'project' && child.page === 'team');
    if (children.length === 0 && !teamRow) return;
    const holdsFront = activeId !== null && children.some((child) => child.id === activeId);
    // Opened by a press it stays open, across restarts too (kept on the conversation's tab). A helper that waits for the
    // user appears under its lead: the nest opens while one asks, unless the user folded it while the same ones asked.
    const asking = children.flatMap((child) => (child.kind === 'agent' && state.threads.find((one) => one.id === child.threadId)?.status === 'waiting' ? [child.threadId] : [])).join(' ');
    if (asking === '') this.askShut.delete(agent.id);
    const open = agent.nestOpen === true || (holdsFront && this.nestShut.get(agent.id) !== activeId) || (asking !== '' && this.askShut.get(agent.id) !== asking);
    const caret = h(
      'button',
      {
        class: `nest-caret${open ? ' open' : ''}`,
        type: 'button',
        title: open ? 'Fold what belongs to this conversation' : 'What belongs to this conversation: its terminals and pages, the tasks it started',
        attrs: { 'aria-expanded': String(open), 'aria-label': `${open ? 'Fold' : 'Show'} what belongs to ${agent.title}` },
        on: {
          mousedown: (event) => event.stopPropagation(),
          click: (event) => {
            event.stopPropagation();
            if (open) this.nestShut.set(agent.id, activeId);
            else this.nestShut.delete(agent.id);
            if (open && asking !== '') this.askShut.set(agent.id, asking);
            else this.askShut.delete(agent.id);
            void api.invoke('item:nest', { itemId: agent.id, open: !open }).catch(this.actions.report);
            this.sb.render(this.store.state);
          },
        },
      },
      icon('chevron', 11),
    );
    // Folded, the agents it started appear small before its caret, each in its current state (one that waits shows its dot).
    const kids = open ? [] : children.flatMap((child) => (child.kind === 'agent' ? (state.tasks.filter((one) => one.threadId === child.threadId).slice(0, 1)) : []));
    if (kids.length > 0) row.append(h('span', { class: 'nest-minis', attrs: { 'aria-hidden': 'true' } }, ...kids.slice(0, 4).map((kid) => this.sb.rows.figure(kid, state, 11))));
    row.append(caret);
    if (!open) return;
    const nest = h('div', { class: 'agent-nest', dataset: { of: agent.id }, attrs: { role: 'group', 'aria-label': `What belongs to ${agent.title}` } });
    if (teamRow)
      nest.append(
        h(
          'button',
          {
            class: 'nest-row nest-team',
            type: 'button',
            title: 'Its team: who is in it, whether they talk to each other, and what was said',
            on: { click: () => void api.invoke('project:page', { groupId, page: 'team', threadId: agent.threadId }).catch(this.actions.report) },
          },
          h('span', { class: 'ico' }, icon('list', 13)),
          h('span', { class: 'label' }, 'Team'),
        ),
      );
    for (const child of children) nest.append(this.sb.rows.itemRow(child, child.id === activeId, inLayout.has(child.id), state));
    block.append(nest);
  }

  private groupNameField(group: TabGroup): HTMLElement {
    return this.sb.inlineRename(
      `group:${group.id}`,
      group.name,
      (name) => void api.invoke('group:rename', { groupId: group.id, name }).catch(this.actions.report),
      () => (this.editingGroup = null),
      'name',
    );
  }
}
