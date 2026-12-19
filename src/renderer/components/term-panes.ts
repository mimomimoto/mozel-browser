// The panes of a split terminal tab: inside the stage pane showing the tab, one cell per terminal, laid out by the
// tab's tree (shared/term-panes.ts) as nested rows and columns with dividers. Cells follow their pane's size by layout
// alone; TerminalHost fits the terminals once their box has a size. While a divider is dragged the terminals keep their
// size (`freeze`) and each is fitted once on release. The DOM is rebuilt only when the tree's form changes: cells are
// kept by pane, so a redraw never takes a terminal out of its cell (a press on it and its keyboard would be lost).
//
// Every terminal tab stands under a strip of its shells' names (`.shs`): one segment each, the focused one raised, a
// dot on one that printed or rang while hidden, a × on hover or focus (not on a tab's only shell), a + at the end. A
// tab that shows its shells one at a time has one cell for the shown shell; the others stay parked (TerminalHost) at
// their size, since a shell is told a new size only when shown. A tab laid out side by side keeps its cells under the
// strip, and pressing a name focuses its pane.

import type { TerminalItem } from '../../shared/ipc.ts';
import { clampRatio, type Tree } from '../../shared/layout.ts';
import { focusedPane, terminalsOf, viewOf } from '../../shared/term-panes.ts';
import { h, icon } from '../lib/dom.ts';

/** The divider's room between two terminals in CSS px (its line is drawn in the middle). */
const GAP = 7;
/** How far a press on a shell's name may move before it becomes a drag along the strip, in CSS px. */
const DRAG_FROM = 4;
/** The longest a shell chosen in the strip is shown before main confirms it. */
const CHOSEN_MS = 2_000;

/** One terminal shown: a tab's own (`paneId` the tab's id) or one of its panes, by its TerminalHost key. */
export interface TermSlot {
  key: string;
  itemId: string;
  paneId: string;
  sessionId: string;
  /** The pane of its tab that has the keyboard. */
  focused: boolean;
}

/**
 * A terminal's key: its tab and session. When the tab's own pane closes, the pane that replaces it takes the tab's
 * session and keeps its key, so its terminal stays the same element with the same screen.
 */
function slotKey(itemId: string, sessionId: string, paneId: string): string {
  return sessionId ? `${itemId}|${sessionId}` : `${itemId}|-${paneId}`;
}

/** Every terminal a tab shows. */
export function slotsOf(item: TerminalItem): TermSlot[] {
  const focus = focusedPane(item);
  return terminalsOf(item).map((pane) => ({ key: slotKey(item.id, pane.sessionId, pane.id), itemId: item.id, paneId: pane.id, sessionId: pane.sessionId, focused: pane.id === focus }));
}

interface TermPanesDeps {
  /** A divider was released (or double-clicked): the tab's split at this ratio. */
  onRatio: (itemId: string, splitId: string, ratio: number) => void;
  /** While a divider is dragged its tab's terminals keep their size, and are fitted once on release. */
  freeze: (keys: string[]) => void;
  thaw: () => void;
  /** A pane was pressed: the tab is told (the terminal takes the keyboard itself). */
  onPress: (itemId: string, paneId: string) => void;
  /** A shell's name was pressed, or chosen with Return or Space: show that shell with the keyboard. */
  onShow: (itemId: string, paneId: string) => void;
  /** The strip's +: one more shell, shown. */
  onNewShell: (itemId: string) => void;
  /** A shell's × (or Delete on its name): close it, asking first while a program runs in it. */
  onCloseShell: (itemId: string, paneId: string) => void;
  /** The strip's menu: a shell's (`paneId`), or the strip's own. */
  onStripMenu: (itemId: string, paneId: string | null) => void;
  /** A shell's name dragged along the strip and released at `index`. */
  onMoveShell: (itemId: string, paneId: string, index: number) => void;
}

/** One shell's name in the strip. */
interface Segment {
  paneId: string;
  sessionId: string;
  el: HTMLElement;
  title: HTMLElement;
  dot: HTMLElement;
}

/** The strip over every terminal tab. */
interface Strip {
  el: HTMLElement;
  list: HTMLElement;
  add: HTMLButtonElement;
  segments: Map<string, Segment>;
  /** A name is being dragged: the list keeps the drag's order until release. */
  dragging: boolean;
  /** Its tab shows shells one at a time (names can be dragged), or lays them out (they cannot). */
  mode: 'one' | 'split';
}

interface Grid {
  itemId: string;
  el: HTMLElement;
  /** What lies under the strip: the one cell, or the tree of cells. */
  body: HTMLElement;
  /** One shell at a time (a one-shell tab too), or all of them laid out by the tree. */
  mode: 'one' | 'split';
  /** The tree's form without ratios: a new form rebuilds the grid. */
  form: string;
  cells: Map<string, HTMLElement>;
  /** Each split's first side and its own box, by split id. */
  splits: Map<string, { first: HTMLElement; box: HTMLElement; direction: 'row' | 'column' }>;
  /** The keys of its terminals, for a divider's freeze. */
  keys: string[];
  dragging: boolean;
  strip: Strip;
  /** One at a time: the cell the shown shell stands in. */
  shownCell: HTMLElement;
}

export class TermPanes {
  private readonly grids = new Map<string, Grid>();
  private readonly deps: TermPanesDeps;
  /** The tabs as last placed, by id (`news` asks whether a session is a hidden shell). */
  private items = new Map<string, TerminalItem>();
  /** Sessions that printed or rang while their tab showed another shell: a dot on their name until shown. */
  private readonly unseen = new Set<string>();
  /** A shell chosen in the strip, by tab: shown at once until the tab's state agrees (`asShown`). */
  private readonly chosen = new Map<string, { paneId: string; at: number }>();

  constructor(deps: TermPanesDeps) {
    this.deps = deps;
  }

  /**
   * Where each terminal goes. Every tab gets a grid in its host with its strip on top. A one-at-a-time tab puts the shown
   * shell in its single cell and parks the others (no place); a laid-out tab puts each in its cell. Grids of tabs no
   * longer shown go. The focus ring marks only the front tab's focused pane (`front`), not a tab beside it in a stage
   * split. `titleOf` names a shell as its bar does (its session's title: the program's, else the shell's).
   */
  place(items: readonly TerminalItem[], hosts: ReadonlyMap<string, HTMLElement>, front: string | null, titleOf: (sessionId: string) => string = () => ''): Map<string, HTMLElement> {
    const out = new Map<string, HTMLElement>();
    const kept = new Set<string>();
    this.items = new Map(items.map((item) => [item.id, item]));
    this.forgetUnseen(items);
    for (const item of items) {
      const host = hosts.get(item.id);
      if (!host) continue;
      const slots = slotsOf(item);
      kept.add(item.id);
      const grid = this.gridFor(item);
      if (grid.el.parentElement !== host) host.appendChild(grid.el);
      grid.keys = slots.map((slot) => slot.key);
      if (grid.mode === 'one') {
        const shown = slots.find((slot) => slot.focused) ?? slots[0]!;
        grid.shownCell.dataset['pane'] = shown.paneId;
        out.set(shown.key, grid.shownCell);
      } else {
        const focus = focusedPane(item);
        for (const slot of slots) {
          const cell = grid.cells.get(slot.paneId);
          if (!cell) continue;
          out.set(slot.key, cell);
          cell.classList.toggle('focus', item.id === front && slot.paneId === focus);
        }
      }
      this.drawStrip(grid, item, titleOf);
    }
    for (const [itemId, grid] of this.grids) {
      if (kept.has(itemId)) continue;
      grid.el.remove();
      this.grids.delete(itemId);
    }
    return out;
  }

  /**
   * Shows a shell chosen in the strip at once (laid out side by side: gives it the keyboard), before main answers, so
   * what is typed right after the press goes to it. The caller redraws.
   */
  choose(itemId: string, paneId: string): void {
    this.chosen.set(itemId, { paneId, at: performance.now() });
  }

  /**
   * The tab as this page shows it: with the strip's chosen shell shown until the tab's state agrees, or for `CHOSEN_MS`
   * at most (if main did not take it, the tab is as main says).
   */
  asShown(item: TerminalItem): TerminalItem {
    const chosen = this.chosen.get(item.id);
    if (!chosen) return item;
    const panes = item.panes;
    if (!panes || panes.focus === chosen.paneId || performance.now() - chosen.at > CHOSEN_MS || !terminalsOf(item).some((pane) => pane.id === chosen.paneId)) {
      this.chosen.delete(item.id);
      return item;
    }
    return { ...item, panes: { ...panes, focus: chosen.paneId } };
  }

  /**
   * A session printed or rang: in a one-at-a-time tab showing another shell, its name gets a dot until shown.
   * TerminalHost reports only output after the shell settled (not its first prompt) and not the redraw after a resize.
   */
  news(sessionId: string): void {
    if (this.unseen.has(sessionId)) return;
    for (const item of this.items.values()) {
      if (viewOf(item) !== 'one') continue;
      const pane = terminalsOf(item).find((one) => one.sessionId === sessionId);
      if (!pane || pane.id === focusedPane(item)) continue;
      this.unseen.add(sessionId);
      const segment = this.grids.get(item.id)?.strip?.segments.get(pane.id);
      if (segment) this.markSegment(segment, item);
    }
  }

  /** Dots go when their shell is shown, when its tab shows every shell, or when it is no longer a tab's shell. */
  private forgetUnseen(items: readonly TerminalItem[]): void {
    if (this.unseen.size === 0) return;
    const hidden = new Set<string>();
    for (const item of items) {
      if (viewOf(item) !== 'one') continue;
      const focus = focusedPane(item);
      for (const pane of terminalsOf(item)) if (pane.id !== focus && pane.sessionId !== '') hidden.add(pane.sessionId);
    }
    for (const sessionId of [...this.unseen]) if (!hidden.has(sessionId)) this.unseen.delete(sessionId);
  }

  // ----- the strip ----------------------------------------------------------------------------------------------------

  /** The strip's parts: the list of names (a tab list, one stop in the tab order) and the +. */
  private strip(itemId: string): Strip {
    const list = h('div', { class: 'shs-list', role: 'tablist', attrs: { 'aria-label': 'Shells' } });
    const add = h('button', { class: 'shs-add', type: 'button', title: 'New shell' }, icon('plus', 14));
    // A press keeps the keyboard on the shown shell; the new shell takes it.
    add.addEventListener('mousedown', (event) => event.preventDefault());
    add.addEventListener('click', () => {
      leaveStrip();
      this.deps.onNewShell(itemId);
    });
    const el = h('div', { class: 'shs' }, list, add);
    const strip: Strip = { el, list, add, segments: new Map(), dragging: false, mode: 'one' };
    // The strip's own menu on its empty part; a name has its own (below).
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const segment = (event.target as Element | null)?.closest<HTMLElement>('.shs-seg');
      this.deps.onStripMenu(itemId, segment?.dataset['pane'] ?? null);
    });
    list.addEventListener('keydown', (event) => this.onStripKey(strip, itemId, event));
    return strip;
  }

  /** Updates the names in the strip's order: words, shown or not, dot, tab stop. */
  private drawStrip(grid: Grid, item: TerminalItem, titleOf: (sessionId: string) => string): void {
    const strip = grid.strip;
    strip.mode = grid.mode;
    // A tab's only shell closes with the tab: its name has no × (and Delete ignores it).
    strip.el.classList.toggle('single', terminalsOf(item).length < 2);
    const panes = terminalsOf(item);
    const shown = focusedPane(item);
    const had = strip.list.contains(document.activeElement);
    let lost = false;
    for (const [paneId, segment] of strip.segments) {
      if (panes.some((pane) => pane.id === paneId)) continue;
      if (segment.el.contains(document.activeElement)) lost = true;
      segment.el.remove();
      strip.segments.delete(paneId);
    }
    for (const pane of panes) {
      let segment = strip.segments.get(pane.id);
      if (!segment) {
        segment = this.segment(strip, item.id, pane.id);
        strip.segments.set(pane.id, segment);
      }
      segment.sessionId = pane.sessionId;
      const words = titleOf(pane.sessionId) || (pane.id === item.id ? item.title : '') || 'Shell';
      if (segment.title.textContent !== words) segment.title.textContent = words;
      if (segment.el.title !== words) segment.el.title = words;
      const on = pane.id === shown;
      segment.el.classList.toggle('on', on);
      segment.el.setAttribute('aria-selected', String(on));
      this.markSegment(segment, item);
    }
    // The tab's order, unless a name is being dragged (the drag's order stands until release).
    if (!strip.dragging) {
      const want = panes.map((pane) => strip.segments.get(pane.id)!.el);
      if (want.some((el, index) => strip.list.children[index] !== el) || strip.list.children.length !== want.length) strip.list.replaceChildren(...want);
    }
    // One tab stop: the name with the keyboard while it is in the strip, else the shown one.
    const cursor = had ? (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.shs-seg')?.dataset['pane'] : undefined;
    const stop = cursor !== undefined && strip.segments.has(cursor) ? cursor : shown;
    for (const [paneId, segment] of strip.segments) segment.el.tabIndex = paneId === stop ? 0 : -1;
    // The focused name was closed with Delete: the keyboard stays in the strip, on the shown one.
    if (lost) strip.segments.get(shown)?.el.focus();
  }

  /** A name's dot, and what a screen reader hears of it. */
  private markSegment(segment: Segment, item: TerminalItem): void {
    const news = segment.sessionId !== '' && this.unseen.has(segment.sessionId) && segment.paneId !== focusedPane(item);
    segment.el.classList.toggle('news', news);
    segment.el.setAttribute('aria-label', news ? `${segment.title.textContent ?? ''}, new output` : (segment.title.textContent ?? ''));
  }

  private segment(strip: Strip, itemId: string, paneId: string): Segment {
    const title = h('span', { class: 'shs-title' });
    const dot = h('span', { class: 'shs-dot', attrs: { 'aria-hidden': 'true' } });
    // The × is for the pointer (a tab's children are not separate parts to a screen reader); Delete closes from the keyboard.
    const close = h('button', { class: 'shs-close', type: 'button', title: 'Close shell', tabIndex: -1, attrs: { 'aria-hidden': 'true' } }, icon('x', 12));
    // The name and dot sit centred in a box of their own: the segment is the container a narrow strip queries.
    const el = h('div', { class: 'shs-seg', role: 'tab', dataset: { pane: paneId }, attrs: { 'aria-selected': 'false' } }, close, h('span', { class: 'shs-in' }, title, dot));
    const segment: Segment = { paneId, sessionId: '', el, title, dot };
    close.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      this.deps.onCloseShell(itemId, paneId);
    });
    // A press shows the shell on release, unless the name was dragged meanwhile; the keyboard goes to the shown shell,
    // not the strip.
    el.addEventListener('mousedown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const startX = down.clientX;
      let dragged = false;
      // Laid out side by side the order is the layout's: names are pressed, not dragged.
      const movable = strip.mode === 'one' && strip.segments.size > 1;
      const move = (event: MouseEvent): void => {
        if (!movable || (!dragged && Math.abs(event.clientX - startX) < DRAG_FROM)) return;
        if (!dragged) {
          dragged = true;
          strip.dragging = true;
          el.classList.add('dragging');
          strip.list.classList.add('dragging');
        }
        // The name takes the place whose middle the pointer passed (names have equal widths).
        const others = [...strip.list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child !== el);
        const before = others.find((other) => {
          const box = other.getBoundingClientRect();
          return event.clientX < box.left + box.width / 2;
        });
        if (before ? el.nextElementSibling !== before : strip.list.lastElementChild !== el) strip.list.insertBefore(el, before ?? null);
      };
      const up = (): void => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        if (!dragged) {
          leaveStrip();
          this.deps.onShow(itemId, paneId);
          return;
        }
        el.classList.remove('dragging');
        strip.list.classList.remove('dragging');
        strip.dragging = false;
        this.deps.onMoveShell(itemId, paneId, [...strip.list.children].indexOf(el));
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    return segment;
  }

  /** Keyboard in the strip: arrows (and Home, End) move between names, Return or Space shows, Delete closes. */
  private onStripKey(strip: Strip, itemId: string, event: KeyboardEvent): void {
    const at = (event.target as Element | null)?.closest<HTMLElement>('.shs-seg');
    if (!at || event.isComposing) return;
    const names = [...strip.list.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    const index = names.indexOf(at);
    const go = (to: number): void => {
      const next = names[(to + names.length) % names.length];
      if (!next) return;
      for (const name of names) name.tabIndex = name === next ? 0 : -1;
      next.focus();
    };
    const paneId = at.dataset['pane'] ?? '';
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        go(index + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        go(index - 1);
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(names.length - 1);
        break;
      case 'Enter':
      case ' ':
        leaveStrip();
        this.deps.onShow(itemId, paneId);
        break;
      case 'Delete':
      case 'Backspace':
        if (names.length > 1) this.deps.onCloseShell(itemId, paneId);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // ----- all at once --------------------------------------------------------------------------------------------------

  /**
   * A tab's grid: the strip over what is under it, kept while the tab is shown (so a focused name keeps the keyboard).
   * One at a time: one cell. Laid out: the tree of cells, kept while its form stays (ratios reset) and rebuilt when it changes.
   */
  private gridFor(item: TerminalItem): Grid {
    const mode = viewOf(item) === 'split' ? 'split' : 'one';
    let grid = this.grids.get(item.id);
    if (!grid) {
      const strip = this.strip(item.id);
      const body = h('div', { class: 'tp-body' });
      grid = { itemId: item.id, el: h('div', { class: 'tp-grid' }, strip.el, body), body, mode, form: '', cells: new Map(), splits: new Map(), keys: [], dragging: false, strip, shownCell: h('div', { class: 'tp-cell tp-shown' }) };
      this.grids.set(item.id, grid);
      if (mode === 'one') body.replaceChildren(grid.shownCell);
    }
    if (grid.mode !== mode) {
      grid.mode = mode;
      grid.form = '';
      grid.cells = new Map();
      if (mode === 'one') grid.body.replaceChildren(grid.shownCell);
    }
    grid.el.classList.toggle('tp-one', mode === 'one');
    if (mode === 'one') return grid;
    const root = item.panes!.root;
    const form = formOf(root);
    if (grid.form !== form) {
      grid.form = form;
      grid.splits.clear();
      const cells = new Map<string, HTMLElement>();
      const build = (node: Tree<string>): HTMLElement => {
        if (node.kind === 'leaf') {
          const cell = grid.cells.get(node.value) ?? this.cell(grid, node.value);
          cells.set(node.value, cell);
          return cell;
        }
        const first = build(node.a);
        const second = build(node.b);
        const divider = h('div', { class: `tp-divider ${node.direction === 'row' ? 'vertical' : 'horizontal'}`, role: 'separator', title: 'Drag to resize · double-click to centre', attrs: { 'aria-orientation': node.direction === 'row' ? 'vertical' : 'horizontal' } });
        const box = h('div', { class: 'tp-split', dataset: { dir: node.direction } }, first, divider, second);
        first.classList.add('tp-first');
        second.classList.remove('tp-first');
        second.style.removeProperty('flex-basis');
        grid.splits.set(node.id, { first, box, direction: node.direction });
        this.installDivider(grid, divider, node.id);
        return box;
      };
      const top = build(root);
      top.classList.remove('tp-first');
      top.style.removeProperty('flex-basis');
      grid.cells = cells;
      grid.body.replaceChildren(top);
    }
    // Current ratios (a divider being dragged keeps its own).
    if (!grid.dragging) this.setRatios(grid, root);
    return grid;
  }

  private cell(grid: Grid, paneId: string): HTMLElement {
    const cell = h('div', { class: 'tp-cell', dataset: { pane: paneId } });
    // A press anywhere in a pane gives it the keyboard (the terminal also takes the press); its tab is told.
    cell.addEventListener('mousedown', () => {
      if (!cell.classList.contains('focus')) this.deps.onPress(grid.itemId, paneId);
    });
    return cell;
  }

  private setRatios(grid: Grid, node: Tree<string>): void {
    if (node.kind === 'leaf') return;
    const split = grid.splits.get(node.id);
    if (split) split.first.style.flexBasis = basis(node.ratio);
    this.setRatios(grid, node.a);
    this.setRatios(grid, node.b);
  }

  private installDivider(grid: Grid, divider: HTMLElement, splitId: string): void {
    divider.addEventListener('dblclick', () => {
      const split = grid.splits.get(splitId);
      if (split) split.first.style.flexBasis = basis(0.5);
      this.deps.onRatio(grid.itemId, splitId, 0.5);
    });
    divider.addEventListener('mousedown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      down.stopPropagation();
      const split = grid.splits.get(splitId);
      if (!split) return;
      const across = split.direction === 'row';
      let ratio: number | null = null;
      grid.dragging = true;
      divider.classList.add('active');
      grid.el.classList.add('resizing', across ? 'across' : 'down');
      // The terminals keep their size until release, then each gets one size (a program redraws once).
      this.deps.freeze(grid.keys);
      const move = (event: MouseEvent): void => {
        const box = split.box.getBoundingClientRect();
        const size = (across ? box.width : box.height) - GAP;
        if (size <= 0) return;
        const at = (across ? event.clientX - box.left : event.clientY - box.top) - GAP / 2;
        ratio = clampRatio(at / size);
        split.first.style.flexBasis = basis(ratio);
      };
      const up = (): void => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        divider.classList.remove('active');
        grid.el.classList.remove('resizing', 'across', 'down');
        grid.dragging = false;
        this.deps.thaw();
        if (ratio !== null) this.deps.onRatio(grid.itemId, splitId, ratio);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }
}

/**
 * Moves the keyboard off the strip for the shell about to be shown. The terminal takes it when placed (TerminalHost
 * focuses the front shell unless focus is somewhere that keeps it, and the strip is such a place).
 */
function leaveStrip(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('.shs')) active.blur();
}

/** The first side's share of a split, after taking off the divider's room. */
function basis(ratio: number): string {
  return `calc((100% - ${GAP}px) * ${ratio.toFixed(4)})`;
}

/** A tree's form: its splits' directions and ids and its leaves, without ratios. */
function formOf(node: Tree<string>): string {
  return node.kind === 'leaf' ? node.value : `${node.direction}:${node.id}(${formOf(node.a)},${formOf(node.b)})`;
}
