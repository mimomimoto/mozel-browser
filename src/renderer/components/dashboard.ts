// The dashboard: one page on the stage, the same in every space and window (main keeps the one board; a window only
// shows it). The board is a grid of as many columns as its width holds (shared/dash-grid.ts), and every part, the
// Launcher among them, takes one of five sizes (Small 1 × 1, Medium 2 × 1, Large 2 × 2, Wide 4 × 1, Extra Large 4 × 2).
// Each part stays on the cell it was put on: nothing slides to fill a gap. A part is moved by its head (the Launcher by
// the band at its top) once the pointer has gone 4 px: it follows the pointer, the grid's cells show faintly, the cell
// it would land on is outlined, and what is in its way trades places with it (same size) or moves down (a short glide).
// Its corner handle snaps it between its sizes; its toolbar, its back and its menu name them. ⌥ and an arrow move it one
// cell, ⇧ and an arrow make it a size larger or smaller, at once and never animated. Every layout change can be undone
// (⌘Z, or ⋯ › Undo) and is saved at once; ⋯ › Lock Layout turns moving and sizing off. + in the head (or a
// double-click on the empty board) offers Mozel's own widgets, a Note, Links, and New Widget…, which the chosen AI
// makes through its host. A widget's ⋯ turns it over to its back (same size): its title and words, its source,
// projects, sizes and refresh, what it costs, Refresh Now and Remove. ⋯ › Activity lists what the widgets fetched and
// ran. A key never animates anything here (`keyboardDriven`); reduced motion makes every glide a fade.

import { cellsOfBoard, costOf, EVERY_ORDER, EVERY_SAYS, EVERY_MS, floorOf, floorOfSource, KINDS, LAUNCHER_ID, LINKS_MAX, NOTE_MAX, SIZES_OF, sizeOfPart, sizesOf, typeOfForm, type ActivityEntry, type DashboardView, type Every, type Link, type Size, type WidgetProposal, type WidgetSpec, type WidgetState } from '../../shared/widgets.ts';
import { bottomOf, type Place, type Places } from '../../shared/dash-places.ts';
import { below, boardFit, fit, isFree, nearestSize, place, readingOrder, ROW_UNITS, ROWS_MAX, SIZE_NAMES, SIZE_ORDER, spanIn, spotsOf, stepSize, type BoardFit, type Cells, type GridSpan, type Spot } from '../../shared/dash-grid.ts';
import { linesOfLinks, linksFromLines, TEMPLATE_OF, TEMPLATE_SAYS, TEMPLATES, type Template } from '../../shared/widget-make.ts';
import type { InvokeRequest } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { DURATION, EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';
import { withMod } from '../lib/platform.ts';
import { agoShort, errLine, faceBody, fitRows, headPeriods, setLinkIcons, timeSpot } from './widgets.ts';
import { headNote, makeCalendarFace, makeTodoFace, viewFor, type AgendaActions, type AgendaFace } from './agenda-faces.ts';
import { dayOf } from '../../shared/agenda.ts';
import { DASH_STYLE_SAYS, DASH_STYLES, dashboardName, DEFAULT_DASH_STYLE, rowsFewer, type DashStyle } from '../../shared/dash-styles.ts';
import { ChartLines, dateLine, styleLines, titleSign } from './dash-look.ts';
import type { Launcher } from './launcher.ts';
import { AddPanel, type Shelf } from './dash-gallery.ts';
import { boxOf, kindSpec, miniature, partOf } from './dash-mini.ts';
import { CATALOG, LAST_BOARD } from '../../shared/dash-gallery.ts';
import { QUOTES_FLOOR, QUOTES_MAX, symbolsFrom } from '../../shared/quotes.ts';

export interface DashboardDeps {
  launcher: Launcher;
  /** An https address in a new tab, or a tab of Mozel's to the front; the dashboard steps aside. */
  open: (link: Link) => void;
  report: (error: unknown) => void;
}

/** The ids of the board's own animations: a part gliding to its place. */
const GLIDE = 'dash-glide';
/** A press on a part's head starts a move only past this distance, so a plain click stays a click. */
const THRESHOLD = 4;
/** Room under the last part, in units (a row): somewhere to carry a part to, and to double-click on. */
const ROOM_BELOW = ROW_UNITS;
/** How many layout changes can be undone (for as long as the window is open). */
const HISTORY = 50;
/** How long the line that offers Undo stays after a widget is removed. */
const TOAST_MS = 6000;
/** Key moves of one part within this long of each other are one step to undo. */
const KEY_RUN_MS = 1500;

/**
 * The board's layout: each part's cell on a grid of `columns` columns, and its size. Drawn at another column count it
 * is fitted there (`fit`, shared/dash-grid.ts).
 */
interface Layout {
  columns: number;
  cells: Cells;
  sizes: Record<string, Size>;
}

/** A cell of the board as this window draws it, for a part put there (a double-click, a drop from the catalogue). */
interface At extends Spot {
  columns: number;
}
/** Where the catalogue or a card was opened on the board: the cell, and the point for the card. */
interface BoardSpot {
  at: At;
  clientX: number;
  clientY: number;
}

/**
 * A part carried by its head: where it was pressed, the grab inside its cell, the layout the carry began with, and the
 * outline of where it would land.
 */
interface Carry {
  kind: 'move';
  id: string;
  el: HTMLElement;
  x: number;
  y: number;
  grabX: number;
  grabY: number;
  base: Layout;
  /** Its place in `base` (where it is drawn from while it follows the pointer). */
  from: Place;
  moved: boolean;
  last: { x: number; y: number };
  slot: HTMLElement | null;
}
/** A part sized by its handle: where the press began, the layout then, its place then, the size it would take now. */
interface Sizing {
  kind: 'size';
  id: string;
  el: HTMLElement;
  x: number;
  y: number;
  base: Layout;
  from: Place;
  at: Size;
  frame: HTMLElement;
  last: { x: number; y: number };
  /** The board's top on the screen when the press began: a scroll since moves the hand within the board. */
  top: number;
}
/**
 * A widget card carried from Add's Widgets onto the board (`id` is the entry's id): its room, the layout then, where
 * it would land. `there`: the part already on the board (Mozel's own widgets appear once), shown instead of added.
 */
interface Bringing {
  kind: 'bring';
  id: string;
  title: string;
  there: string | null;
  /** A ready-made ticker: let go on a cell, its Stocks… card opens there (as its Add… does). */
  stocks: boolean;
  /** What follows the pointer: the widget itself, drawn as it will stand; null draws its name. */
  face: HTMLElement | null;
  span: GridSpan;
  x: number;
  y: number;
  base: Layout;
  moved: boolean;
  last: { x: number; y: number };
  slot: HTMLElement | null;
  ghost: HTMLElement | null;
  /** The cell it would land on now; null while the pointer is off the board. */
  at: Spot | null;
}
type Gesture = Carry | Sizing | Bringing;
/** The id a part carried from the catalogue has in a preview (never a widget's). */
const BRINGING = 'w-bringing';

/** One change of the layout that can be undone and done again. */
type Step = { says: string; at: number; key?: string } & ({ kind: 'layout'; before: Layout; after: Layout } | { kind: 'add'; id: string } | { kind: 'remove'; id: string } | { kind: 'board' } | { kind: 'gallery'; id: string });

/** A layout's cells and sizes as one string: what moves parts on the board. */
const layoutSig = (layout: Layout): string =>
  JSON.stringify([
    layout.columns,
    Object.keys(layout.cells)
      .sort()
      .map((id) => [id, layout.cells[id]!.col, layout.cells[id]!.row, layout.sizes[id]]),
  ]);
/** Whether keys typed at this element are the element's own (a field, a list to choose from). */
const editable = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
/** A grid cell as a place in board units: a column across, a row `ROW_UNITS` down (what the stylesheet draws). */
const placeOfCell = (cell: { col: number; row: number; cols: number; rows: number }): Place => ({ x: cell.col, y: cell.row * ROW_UNITS, w: cell.cols, h: cell.rows * ROW_UNITS });

/** What a maker card (+ › Note, Links, New Widget…, Stocks…) makes. */
type Maker = 'note' | 'links' | 'make' | 'stocks';

export class DashboardPage {
  readonly el: HTMLElement;
  private readonly deps: DashboardDeps;
  private readonly layer: HTMLElement;
  private readonly board: HTMLElement;
  private readonly head: HTMLElement;
  private readonly activityEl: HTMLElement;
  /** The note whose words are being edited in place. */
  private writing: string | null = null;
  private view: DashboardView | null = null;
  private readonly parts = new Map<string, HTMLElement>();
  private readonly sigs = new Map<string, string>();
  /** Each part's size handle (its bottom right corner), made once and kept over its redraws. */
  private readonly handles = new Map<string, HTMLElement>();
  /** The widget whose back is up, if any. */
  private turned: string | null = null;
  private activityOpen = false;
  /** The ⋯ menu, a part's menu, the catalogue or a maker card, whichever is up, and what opened it. */
  private menu: HTMLElement | null = null;
  private menuFrom: HTMLElement | null = null;
  private menuOff: (() => void) | null = null;
  /** What the card that is up does when it goes (New Widget… drops the proposal it shows). */
  private menuOnClose: (() => void) | null = null;
  private shown = false;
  private ticker: number | null = null;
  /** When each widget began to be read with nothing to show yet: "Reading…" after a second. */
  private readonly readingSince = new Map<string, number>();
  private gesture: Gesture | null = null;
  /** The layout drawn while a part is carried or sized (the order or the size it would leave). */
  private preview: Layout | null = null;
  /** Ends what the pointer holds (a carry or a resize); `true`: as it began. */
  private release: ((cancel: boolean) => void) | null = null;
  private scroller: number | null = null;
  /** A widget asked for from the catalogue or made, greeted when it is drawn. */
  private adding: { id: string; motion: boolean } | null = null;
  /** The next board from main that moves parts glides them (true) or puts them there (false): a press or a key. */
  private glideNext: boolean | null = null;
  /** The layout last drawn, and at how many columns. */
  private drawnSig = '';
  /** How many columns the board has now (the count it was arranged at; `boardFit` in shared/dash-grid.ts). */
  private columns = 4;
  /** How the board is drawn at this width: a column's width, the scale of the whole, the rows' scale. */
  private fitted: BoardFit = { columns: 4, cell: 200, zoom: 1, rows: 1, capped: false, reflowed: false };
  /** A board without places was sent to main to be placed, and its answer has not come yet. */
  private placing = false;
  /** Said to a screen reader: what a key or a drop changed. */
  private readonly sayEl: HTMLElement;
  private readingTimer: number | null = null;
  /** The keyboard was asked for before the Launcher was drawn. */
  private wantsFocus = false;
  /** How the board is drawn (chosen in the head): `data-ds` on `.dash`. */
  private style: DashStyle = DEFAULT_DASH_STYLE;
  /** Star Chart's graticule and ticks, from the parts' places. */
  private readonly chart: ChartLines;
  /**
   * The face of each to-do and calendar widget (agenda-faces.ts): one element each, kept over every redraw and changed
   * in place, so that typed text, the keyboard, an open card and the scroll stay where they are.
   */
  private readonly agendaFaces = new Map<string, AgendaFace>();
  /** What was just deleted from a widget, with the press that puts it back (its Undo line, 8 s). */
  private readonly undos = new Map<string, { says: string; redo: () => void; timer: number }>();
  /** What can be undone, and what was undone and can be done again (for as long as this window is open). */
  private readonly done: Step[] = [];
  private readonly undone: Step[] = [];
  /** The line under the board that says what was removed, with Undo. */
  private toastEl: HTMLElement | null = null;
  private toastTimer: number | null = null;
  /** Each widget's box when its face was last drawn: a face is drawn again for a box that changed. */
  private readonly boxSeen = new Map<string, string>();
  private readonly boxes: ResizeObserver;
  /** What is typed on a widget's back (its title, a Note's words, Links' lines), kept over its redraws until saved. */
  private readonly drafts = new Map<string, { title?: string; text?: string }>();
  /** What the back's line under Save says now (Saved, or what was wrong), by widget. */
  private readonly backSaid = new Map<string, string>();
  /** The gallery's card while it is up, and the shelf it was last on. */
  private gallery: AddPanel | null = null;
  private shelf: Shelf = 'widgets';

  constructor(root: HTMLElement, deps: DashboardDeps) {
    this.deps = deps;
    this.layer = root;
    this.head = h('div', { class: 'dash-head' });
    this.board = h('div', { class: 'dash-board', attrs: { role: 'list', 'aria-label': dashboardName('') } });
    this.activityEl = h('aside', { class: 'dash-activity', hidden: true, attrs: { 'aria-label': 'Activity' } });
    this.sayEl = h('div', { class: 'sr-only', attrs: { role: 'status', 'aria-live': 'polite' } });
    // Each part is described by the keys that move and size it (said, never shown in the window).
    const keys = h('p', { class: 'sr-only', id: 'dash-arrange-keys' }, 'Option and an arrow key move it one cell that way; Shift and an arrow key make it a size larger or smaller.');
    this.el = h('div', { class: 'dash', dataset: { ds: this.style } }, this.head, this.board, this.activityEl, this.sayEl, keys);
    this.chart = new ChartLines(this.el, this.board, () => this.chartPlaces(), () => this.fitted.zoom);
    root.classList.add('dash-layer');
    root.append(this.el);
    this.el.addEventListener('keydown', (event) => this.onKey(event));
    this.board.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.board.addEventListener('dblclick', (event) => this.onEmpty(event));
    this.board.addEventListener('contextmenu', (event) => this.onContext(event));
    // ⌘Z and ⇧⌘Z while the board is in front and the keyboard is not in a field: the layout's own undo (the Edit
    // menu's Undo acts on text, and is left to a field).
    window.addEventListener('keydown', (event) => this.onUndoKey(event), true);
    // The page's width sets how the board is drawn: its columns stay the ones it was arranged at, a column narrows or
    // grows, and the whole is drawn smaller; only when that is too small are the places refitted to another count (at
    // once: no hand moved anything).
    new ResizeObserver(() => {
      const columns = this.columnsNow();
      if (columns !== this.columns) {
        this.columns = columns;
        this.release?.(true);
        this.draw();
      } else this.setRows(this.shownPlaces());
    }).observe(this.el);
    // A widget's face is drawn for its real box: again whenever the box changes (a size, the window).
    this.boxes = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const id = el.dataset['widget'];
        if (!id || id === LAUNCHER_ID || !el.isConnected || this.parts.get(id) !== el) continue;
        if (this.boxSeen.get(id) === boxKey(el)) continue;
        // A kept to-do or calendar face reads its own box and chooses its view itself: drawing the widget again here would
        // only redraw what it holds around it (a draft, an open card, a rename), never what its box needs.
        const kept = this.agendaFaces.get(id)?.el;
        if (kept && this.turned !== id && kept.parentElement?.parentElement === el) {
          this.boxSeen.set(id, boxKey(el));
          continue;
        }
        this.sigs.delete(id);
        this.drawPart(id);
      }
    });
    // A press outside a turned widget turns it back.
    this.el.addEventListener(
      'pointerdown',
      (event) => {
        if (this.turned === null) return;
        const part = this.parts.get(this.turned);
        if (part && !part.contains(event.target as Node)) this.turn(null);
      },
      true,
    );
    this.drawHead();
    // The board as main has it now (later changes come as `dashboard:update`).
    void api.invoke('dashboard:get').then((view) => {
      if (this.view === null) this.render(view);
    }, deps.report);
  }

  /** The page came to the front, or left it: main measures Mozel's own values only while a window shows it. */
  setShown(on: boolean): void {
    if (this.shown === on) return;
    this.shown = on;
    void api.invoke('dashboard:visible', { on }).catch(() => undefined);
    if (on) {
      this.ticker = window.setInterval(() => this.tick(), 15_000);
      if (this.view === null) void api.invoke('dashboard:get').then((view) => this.render(view), this.deps.report);
      // (Laid out on the next frame: a board without places is placed at the width it is shown at.)
      else requestAnimationFrame(() => this.placeIfNeeded());
    } else {
      if (this.ticker !== null) window.clearInterval(this.ticker);
      this.ticker = null;
      this.release?.(true);
      this.closeMenu();
      if (this.turned !== null) this.turn(null, true);
    }
  }

  /** The keyboard to the Launcher's field. */
  focusLauncher(): void {
    // Before the first board has come from main the Launcher is not on the page yet: it takes the keyboard once drawn.
    if (this.deps.launcher.el.isConnected) this.deps.launcher.focus();
    else this.wantsFocus = true;
  }

  /** The name the user gave the dashboard (Settings): the board's name for a screen reader. */
  setName(name: string): void {
    this.board.setAttribute('aria-label', dashboardName(name));
  }

  /** A style chosen (in the head, or in another window): drawn at once, with no motion (a style changes no place, only how each part looks). */
  setStyle(style: DashStyle): void {
    if (style === this.style) return;
    this.style = style;
    this.el.dataset['ds'] = style;
    this.sigs.clear();
    this.closeMenu();
    this.drawHead();
    this.columns = this.columnsNow();
    this.draw();
  }

  render(view: DashboardView): void {
    setLinkIcons(view.linkIcons);
    this.view = view;
    const now = Date.now();
    for (const [id, state] of Object.entries(view.states)) {
      if (state.reading && state.data === null) {
        if (!this.readingSince.has(id)) this.readingSince.set(id, now);
      } else this.readingSince.delete(id);
    }
    // While a part is carried or sized, the board waits (a part drawn anew under the pointer would lose the press).
    if (!this.release) {
      const moves = this.sigNow() !== this.drawnSig;
      const motion = moves ? this.glideNext : null;
      if (moves) this.glideNext = null;
      const before = motion === null ? null : this.rects();
      this.draw();
      if (before) this.glide(before, null, motion!);
    }
    this.drawHead();
    if (this.gallery && view.gallery) this.gallery.update(view.gallery);
    if (this.activityOpen) void this.loadActivity();
    // A widget read for a second with nothing to show says so ("Reading…"): drawn again when its second is up.
    const due = Math.min(...[...this.readingSince.values()].map((since) => since + 1_000).filter((when) => when > now));
    if (Number.isFinite(due) && this.readingTimer === null)
      this.readingTimer = window.setTimeout(() => {
        this.readingTimer = null;
        if (!this.release) this.draw();
      }, due - now + 20);
  }

  // ----- the grid --------------------------------------------------------------------------------------------------------

  /**
   * How many columns the board has at the page's width: the count it was arranged at, while a column of it can be
   * drawn (narrower, or the whole board smaller); else what the width holds. Keeps how it is drawn in `fitted`.
   */
  private columnsNow(): number {
    const page = getComputedStyle(this.el);
    const inner = this.el.clientWidth - (parseFloat(page.paddingLeft) || 0) - (parseFloat(page.paddingRight) || 0);
    if (inner <= 0) return this.columns;
    const gutter = parseFloat(page.getPropertyValue('--dash-gx')) || 0;
    // The board's box reaches half a gutter past each side of the page's padding.
    this.fitted = boardFit(inner + gutter, gutter, this.view?.board.grid?.columns ?? null);
    return this.fitted.columns;
  }

  /** The board's layout as this window draws it now (main's places fitted to these columns, or its order packed). */
  private layoutNow(): Layout {
    const board = this.view?.board;
    if (!board) return { columns: this.columns, cells: {}, sizes: {} };
    const sizes: Record<string, Size> = {};
    for (const id of board.order) sizes[id] = sizeOfPart(board, id);
    return { columns: this.columns, cells: cellsOfBoard(board, this.columns), sizes };
  }

  /** The layout and the column count, as one string: a change of either moves parts. */
  private sigNow(): string {
    return `${this.columns}:${layoutSig(this.layoutNow())}`;
  }

  /** A layout's cells on the board's grid now: as they are at its own count, fitted at another. */
  private cellsOf(layout: Layout): Cells {
    if (layout.columns === this.columns) return layout.cells;
    return fit(spotsOf(layout.cells), (id) => spanIn(layout.sizes[id] ?? 'M', this.columns), this.columns);
  }

  /** The room a part of this size takes on the board now. */
  private spanOf(size: Size): GridSpan {
    return spanIn(size, this.columns);
  }

  /** A layout with `id` landed at `at` at `size` (the landing rule, `place`), from `base` at the board's columns now. */
  private landed(base: Layout, id: string, at: Spot, size: Size): Layout {
    const cells = place(this.cellsOf(base), id, at, this.spanOf(size), this.columns);
    return { columns: this.columns, cells, sizes: { ...base.sizes, [id]: size } };
  }

  /**
   * A board with no places yet (from an older Mozel, or a preset just applied) is placed as this window draws it, once:
   * main packs its order at these columns and keeps that; from then on nothing moves by itself.
   */
  private placeIfNeeded(): void {
    const view = this.view;
    if (!view || view.board.grid !== null || !this.shown || this.placing || this.board.getBoundingClientRect().width <= 0) return;
    this.placing = true;
    void api.invoke('dashboard:place', { columns: this.columnsNow() }).then(
      () => (this.placing = false),
      (error: unknown) => {
        this.placing = false;
        this.deps.report(error);
      },
    );
  }

  /** A layout's places in board units (a column across, a row `ROW_UNITS` down). */
  private placesOf(layout: Layout): Places {
    const out: Places = {};
    for (const [id, cell] of Object.entries(this.cellsOf(layout))) out[id] = placeOfCell(cell);
    return out;
  }

  /** Whether parts can be moved and sized now: not while the layout is locked. */
  private arrangeable(): boolean {
    return !!this.view && !this.view.board.locked;
  }

  /** The places as they are drawn now: a carry's or a resize's preview, else the board's. */
  private shownPlaces(): Places {
    return this.placesOf(this.preview ?? this.layoutNow());
  }

  /** Star Chart's lines: each part's place as drawn, and the board's depth to the lowest part. */
  private chartPlaces(): { places: Places; rows: number; columns: number } {
    const places = this.shownPlaces();
    return { places, rows: bottomOf(places), columns: this.columns };
  }

  // ----- drawing -------------------------------------------------------------------------------------------------------

  private draw(): void {
    const view = this.view;
    if (!view) return;
    const now = Date.now();
    this.columns = this.columnsNow();
    this.placeIfNeeded();
    const shown = this.shownPlaces();
    // The parts in reading order as drawn (the order the keyboard and a screen reader go through them in).
    const drawnCells = this.cellsOf(this.preview ?? this.layoutNow());
    const wanted = [...readingOrder(drawnCells), ...view.board.order.filter((id) => !drawnCells[id])];
    this.drawnSig = this.sigNow();
    this.el.classList.toggle('locked', view.board.locked);
    this.el.dataset['columns'] = String(this.columns);
    let made: HTMLElement | null = null;
    for (const [id, el] of this.parts)
      if (!wanted.includes(id)) {
        el.remove();
        this.boxes.unobserve(el);
        this.parts.delete(id);
        this.sigs.delete(id);
        this.handles.delete(id);
        this.boxSeen.delete(id);
        this.agendaFaces.delete(id);
        this.drafts.delete(id);
      }
    const focused = document.activeElement instanceof HTMLElement && this.board.contains(document.activeElement) ? document.activeElement : null;
    let cursor: Element | null = this.board.firstElementChild;
    for (const id of wanted) {
      let el = this.parts.get(id);
      if (!el) {
        el = id === LAUNCHER_ID ? this.makeLauncher() : h('section', { class: 'wg', dataset: { widget: id }, attrs: { role: 'listitem' } });
        this.parts.set(id, el);
        if (id !== LAUNCHER_ID) this.boxes.observe(el);
        if (this.adding?.id === id) made = el;
      }
      if (el === cursor) cursor = cursor.nextElementSibling;
      else this.board.insertBefore(el, cursor);
      const place = shown[id];
      if (place && !(this.gesture?.kind === 'move' && this.gesture.moved && this.gesture.id === id)) placeEl(el, place);
    }
    // A part moved in the board's order keeps the keyboard it had.
    if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    this.setRows(shown);
    for (const id of wanted) this.drawPart(id, now);
    if (made && this.adding) {
      const { motion } = this.adding;
      this.adding = null;
      this.greet(made, motion);
    }
    this.chart.set(this.style === 'star-chart');
    this.chart.soon();
    if (this.wantsFocus && this.deps.launcher.el.isConnected) {
      this.wantsFocus = false;
      this.deps.launcher.focus();
    }
  }

  /** Draws one part (its face for its box), when what it shows changed. */
  private drawPart(id: string, now = Date.now()): void {
    const view = this.view;
    const el = this.parts.get(id);
    if (!view || !el) return;
    if (id === LAUNCHER_ID) this.drawLauncherPart(el, view);
    else {
      const spec = view.board.widgets.find((one) => one.id === id);
      const state = view.states[id];
      if (spec && state) this.drawWidget(el, spec, state, now, view);
    }
  }

  /** The board as deep as its lowest part and a row of room under it, and at least the page's height; its column's width. */
  private setRows(shown: Places): void {
    this.setUnit();
    const rows = bottomOf(shown) + ROOM_BELOW;
    this.board.style.setProperty('--rows', String(rows));
    const fill = this.el.clientHeight - this.board.offsetTop - (parseFloat(getComputedStyle(this.el).paddingBottom) || 0);
    this.board.style.minHeight = `${Math.max(0, Math.floor(fill / this.fitted.zoom))}px`;
  }

  /**
   * How the board is drawn (`fitted`): a column's pitch (`--dash-u`) and the board as wide as its columns, half a
   * gutter past the page's padding each side (centred once its columns are at their widest); the style's row pitch
   * scaled (`--dash-uh`); and the whole drawn smaller (CSS `zoom`) when a column would be narrower than it can be.
   */
  private setUnit(): void {
    const fit = this.fitted;
    const style = this.board.style;
    const set = (name: string, value: string): void => {
      if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
    };
    const zoom = fit.zoom === 1 ? '' : fit.zoom.toFixed(4);
    if (style.zoom !== zoom) style.zoom = zoom;
    set('--dash-u', `${fit.cell.toFixed(4)}px`);
    const page = getComputedStyle(this.el);
    const pitch = parseFloat(page.getPropertyValue('--dash-uh')) || 19.75;
    if (fit.rows === 1) style.removeProperty('--dash-uh');
    else set('--dash-uh', `${(pitch * fit.rows).toFixed(4)}px`);
    const gutter = parseFloat(page.getPropertyValue('--dash-gx')) || 0;
    set('width', `${(fit.columns * fit.cell).toFixed(4)}px`);
    // A margin under `zoom` is scaled with it: half a gutter as seen.
    const side = fit.capped ? 'auto' : `${(-gutter / 2 / fit.zoom).toFixed(4)}px`;
    set('margin-left', side);
    set('margin-right', side);
  }

  private makeLauncher(): HTMLElement {
    // The band at its top is what moves it (its field takes every press of its own).
    const grip = h('div', { class: 'launch-grip', attrs: { 'aria-hidden': 'true' } });
    return h('section', { class: 'wg launch', dataset: { widget: LAUNCHER_ID }, attrs: { role: 'listitem', 'aria-label': 'Launcher' } }, grip, this.deps.launcher.el);
  }

  /** What a part says it is: its name and size, and the keys that move and size it while they can. */
  private label(el: HTMLElement, name: string, size: Size): void {
    el.tabIndex = 0;
    el.setAttribute('aria-label', `${name}, ${SIZE_NAMES[size]}`);
    el.dataset['size'] = size;
    if (this.arrangeable()) el.setAttribute('aria-describedby', 'dash-arrange-keys');
    else el.removeAttribute('aria-describedby');
  }

  private drawLauncherPart(el: HTMLElement, view: DashboardView): void {
    const size = view.board.launcher.size;
    const sig = JSON.stringify([size, this.arrangeable()]);
    if (this.sigs.get(LAUNCHER_ID) === sig) return;
    this.sigs.set(LAUNCHER_ID, sig);
    el.className = `wg launch size-${size}`;
    this.label(el, 'Launcher', size);
    el.querySelector(':scope > .wg-tools')?.remove();
    const tools = this.tools(LAUNCHER_ID, size);
    const handle = this.handleOf(LAUNCHER_ID);
    if (tools) el.append(tools);
    el.append(handle);
  }

  /**
   * A part's toolbar, in its head beside ⋯ (over the time), shown while the pointer or the keyboard is in the part,
   * never while the layout is locked: its sizes as small shapes of their cells (the current one pressed), then Edit
   * (its back) and Remove. The Launcher has its two sizes only.
   */
  private tools(id: string, size: Size): HTMLElement | null {
    const view = this.view;
    if (!view || !this.arrangeable()) return null;
    const name = this.titleOf(id);
    const sizes = SIZE_ORDER.filter((one) => sizesOf(view.board, id).includes(one)).map((one) =>
      h('button', { class: `wg-tool wg-tool-size${one === size ? ' on' : ''}`, type: 'button', title: `${SIZE_NAMES[one]} (${spanWords(one)})`, dataset: { part: `tool-size-${one}` }, attrs: { 'aria-pressed': String(one === size) }, on: { click: () => this.setSize(id, one) } }, sizeGlyph(one)),
    );
    const widget = id !== LAUNCHER_ID;
    return h(
      'div',
      { class: 'wg-tools', attrs: { role: 'toolbar', 'aria-label': `Arrange “${name}”` } },
      ...sizes,
      widget ? h('i', { class: 'wg-tools-sep', attrs: { 'aria-hidden': 'true' } }) : null,
      widget ? h('button', { class: 'wg-tool', type: 'button', title: `Edit “${name}”`, dataset: { part: 'tool-edit' }, on: { click: () => this.turn(id) } }, icon('pencil', 13)) : null,
      widget ? h('button', { class: 'wg-tool wg-tool-remove', type: 'button', title: `Remove “${name}”`, dataset: { part: 'tool-remove' }, on: { click: () => this.remove(id) } }, icon('trash', 13)) : null,
    );
  }

  /** A part's size handle: its bottom right corner, which snaps it between its sizes (hidden while the layout is locked). */
  private handleOf(id: string): HTMLElement {
    let made = this.handles.get(id);
    if (!made) {
      made = h('div', { class: 'wg-edge', dataset: { edge: 'se' }, attrs: { 'aria-hidden': 'true' } });
      this.handles.set(id, made);
    }
    return made;
  }

  private drawWidget(el: HTMLElement, spec: WidgetSpec, state: WidgetState, now: number, view: DashboardView): void {
    // A note being edited in place is not redrawn while its field is up.
    if (this.writing === spec.id && el.querySelector('.wg-note-edit')) return;
    const readingLong = (this.readingSince.get(spec.id) ?? now) <= now - 1_000;
    const spot = timeSpot(spec, state, now, readingLong);
    const turned = this.turned === spec.id;
    const undo = this.undos.get(spec.id)?.says ?? null;
    // (What the to-do and calendar widgets choose from is theirs alone: another widget is not drawn again for it.)
    const agendaSig = spec.sources.some((source) => source.kind === 'todos' || source.kind === 'calendar') ? (view.agenda ?? null) : null;
    const sig = JSON.stringify([spec, state, spot.stale, readingLong, turned, state.data ? Math.floor(now / 60_000) : 0, this.style, agendaSig, undo, this.arrangeable(), this.columns]);
    if (this.sigs.get(spec.id) === sig) return;
    this.sigs.set(spec.id, sig);
    const size = spec.layout.size;
    const own = spec.sources[0]?.kind === 'note' ? ' wg-note' : spec.sources[0]?.kind === 'links' ? ' wg-links' : '';
    el.className = `wg size-${size} form-${spec.view.form}${spec.view.mode ? ` mode-${spec.view.mode}` : ''}${own}${turned ? ' turned' : ''}${state.error ? ' failed' : ''}${el.classList.contains('dragging') ? ' dragging' : ''}`;
    this.label(el, spec.title, size);
    const focusedPart = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? (document.activeElement.dataset['part'] ?? null) : null;
    const time = h('span', { class: `wa${spot.stale ? ' stale' : ''}`, title: spot.title }, spot.stale ? clockSign() : null, spot.text);
    const more = h('button', { class: 'iconbtn sm wg-more', type: 'button', dataset: { part: 'more' }, title: `Edit “${spec.title}”: its title, size, source and refresh`, attrs: { 'aria-expanded': String(turned) }, on: { click: () => this.turn(spec.id) } }, icon('more', 14));
    // What the style draws beside the body: Morning Paper's sentence and Source line, Mission's As-of foot (dash-look.ts).
    const lines = styleLines(this.style, spec, state, now, view.agenda?.backend);
    const agenda = this.agendaActions(spec, view);
    // A to-do or calendar widget's face (kept over redraws: `agendaFaces`) in its place, a failure under it; a change
    // that failed, or one to undo, in one line; how many to-dos are left beside the title.
    const kept = this.agendaFace(spec, state, now, agenda);
    const note = headNote(spec, state, now);
    const fresh = h(
      'div',
      { class: 'wg-face', attrs: turned ? { 'aria-hidden': 'true' } : {} },
      // The head is what moves the widget (a press that goes 4 px); its ⋯ and anything else pressable keep their press.
      h('div', { class: 'wh' }, titleSign(this.style, spec, state, now), h('h3', { class: 'wt' }, spec.title), note ? h('span', { class: 'agf-note' }, note) : null, size !== 'S' && !turned ? headPeriods(spec, state, size, { period: (id, period) => this.call('dashboard:set-period', { id, period }) }) : null, time, turned ? null : this.tools(spec.id, size), more),
      lines.lead,
      kept ? h('i', { dataset: { slot: 'face' } }) : faceBody(spec, state, size, now, { open: (link) => this.deps.open(link), retry: (id) => this.call('dashboard:refresh', { id }), approve: (key) => this.call('dashboard:approve', { key }), period: (id, period) => this.call('dashboard:set-period', { id, period }), ...(agenda ? { agenda } : {}) }, rowsFewer(this.style)),
      kept && state.error ? errLine(spec, state, { retry: (id) => this.call('dashboard:refresh', { id }) }) : null,
      this.changeLine(spec.id, state, now),
      lines.foot,
    );
    const keptFace = kept ? [kept] : [];
    const face = keptFace.length > 0 ? this.morph(el.querySelector(':scope > .wg-face'), fresh, keptFace) : fresh;
    face.inert = turned;
    if (turned) face.setAttribute('aria-hidden', 'true');
    else face.removeAttribute('aria-hidden');
    // The back is kept while it is up (what is typed in its fields stays); drawn anew when it is turned to.
    const backWas = el.querySelector<HTMLElement>(':scope > .wg-back');
    const keepBack = turned && backWas !== null && backWas.contains(document.activeElement) && editable(document.activeElement);
    const back = turned ? (keepBack ? backWas : this.back(spec, state)) : null;
    const wanted: HTMLElement[] = [face, ...(back ? [back] : []), this.handleOf(spec.id)];
    for (const child of [...el.children]) if (!wanted.includes(child as HTMLElement)) child.remove();
    wanted.forEach((node, i) => {
      if (el.children[i] !== node) el.insertBefore(node, el.children[i] ?? null);
    });
    // The rows its box has room for, the rest said as "and 3 more" (widgets.ts); drawn again when the box changes.
    if (!turned) fitRows(face);
    // A note's words are edited where they stand: a press on them turns them into a field.
    const noteSource = spec.sources[0]?.kind === 'note' ? spec.sources[0] : null;
    const words = noteSource && !turned ? face.querySelector<HTMLElement>('.dg') : null;
    if (words && noteSource) {
      words.classList.add('wg-note-words');
      words.tabIndex = 0;
      words.setAttribute('role', 'button');
      words.setAttribute('aria-label', `Write in “${spec.title}”`);
      words.title = 'Click to write';
      const begin = (event: Event): void => {
        event.preventDefault();
        this.writeNote(el, spec.id, noteSource.text, words);
      };
      words.addEventListener('click', begin);
      words.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) begin(event);
      });
    }
    this.boxSeen.set(spec.id, boxKey(el));
    // The keyboard stays where it was: on a part that was drawn anew (a checkbox, Done), or where it is when that part was kept.
    if (focusedPart && !(document.activeElement instanceof HTMLElement && el.contains(document.activeElement))) el.querySelector<HTMLElement>(`[data-part="${CSS.escape(focusedPart)}"]`)?.focus({ preventScroll: true });
  }

  /**
   * A note's words as a field in their place: saved when the field is left or with ⌘Return, put back as they were with
   * Escape. Nothing else of the widget moves.
   */
  private writeNote(el: HTMLElement, id: string, text: string, words: HTMLElement): void {
    if (this.writing === id) return;
    this.writing = id;
    const field: HTMLTextAreaElement = h('textarea', { class: 'wg-note-edit', dataset: { part: 'note-edit' }, attrs: { 'aria-label': `Words of “${this.titleOf(id)}”`, spellcheck: 'true', maxlength: '4000' } });
    field.value = text;
    let done = false;
    const end = (save: boolean): void => {
      if (done) return;
      done = true;
      this.writing = null;
      const next = field.value;
      this.sigs.delete(id);
      if (save && next !== text) this.call('dashboard:configure', { id, text: next });
      this.draw();
      if (!save) requestAnimationFrame(() => el.querySelector<HTMLElement>('.wg-note-words')?.focus({ preventScroll: true }));
    };
    field.addEventListener('blur', () => end(true));
    field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        end(false);
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        field.blur();
      }
    });
    // A press inside the field is the field's: it never starts carrying the widget.
    field.addEventListener('pointerdown', (event) => event.stopPropagation());
    words.replaceWith(field);
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }

  /** Every minute, and while a widget is read: the times at the top right (an old one turns strong). */
  private tick(): void {
    if (!this.shown || this.release) return;
    const date = this.head.querySelector('.dash-date');
    if (date) date.textContent = dateLine(Date.now());
    this.draw();
  }

  // ----- the back of a widget ---------------------------------------------------------------------------------------

  private back(spec: WidgetSpec, state: WidgetState): HTMLElement {
    const view = this.view!;
    // The sizes its form is offered, in the grid's order, the one it has pressed.
    const sizes = SIZE_ORDER.filter((size) => sizesOf(view.board, spec.id).includes(size));
    const sizable = this.arrangeable();
    const own = view.agenda?.backend === 'own';
    const reads = readsOf(spec, own);
    const byProjects = spec.sources.some((source) => source.kind === 'program' || source.kind === 'local.files' || source.kind === 'local.git');
    const cost = costOf(spec);
    const reading = Object.entries(cost.reads).map(([program, n]) => `${n} reads a day with ${program}`);
    const costs = [spec.model.use === 'none' ? 'No model' : cost.tokensPerDay ? `${cost.runs} runs, ${Math.round(cost.tokensPerDay.low / 1000)}k to ${Math.round(cost.tokensPerDay.high / 1000)}k tokens a day` : '', ...reading, cost.fetches > 0 ? `${cost.fetches} fetches a day` : ''].filter(Boolean).join(' · ') || 'Nothing leaves this Mac';
    const floor = floorOf(spec);
    const kind = spec.sources[0]?.kind ?? 'test';
    const mine = kind === 'note' || kind === 'links';
    const chosen = spec.projects.mode === 'chosen' ? spec.projects.chosen : null;
    const row = (label: string, ...content: Array<Node | null>): HTMLElement => h('div', { class: 'back-row' }, h('span', { class: 'back-label' }, label), h('div', { class: 'back-chips' }, ...content));
    const chip = (text: string, on: boolean, title: string, click: (() => void) | null, part: string, dim = false): HTMLElement =>
      click ? h('button', { class: `fchip back-chip${on ? ' on' : ''}${dim ? ' dim' : ''}`, type: 'button', title, dataset: { part }, attrs: { 'aria-pressed': String(on), ...(dim ? { 'aria-disabled': 'true' } : {}) }, on: { click: () => (dim ? undefined : click()) } }, text) : h('span', { class: `fchip back-chip still${on ? ' on' : ''}`, title }, text);
    const everyChip = (every: Every): HTMLElement => {
      const allowed = EVERY_MS[every] >= floor || every === 'manual';
      // Mozel's own measures are read only in sight, every minute at most; the to-dos and the agenda at any interval.
      const inSightOnly = KINDS[kind].while === 'in-sight' && kind.startsWith('mozel.');
      const offered = allowed && !(inSightOnly && EVERY_MS[every] > 60_000 && every !== 'manual');
      const why = !allowed ? `${reads[0] ?? 'It'} is read at most every ${spec.sources[0] ? floorOfSource(spec.sources[0]).says : KINDS[kind].floorSays}` : !offered ? 'Mozel’s own values are measured while the dashboard is in sight' : `Read ${every === 'manual' ? 'when you press Refresh Now' : every === 'live' ? 'every 10 seconds while in sight' : `at most every ${EVERY_SAYS[every]}`}`;
      return chip(EVERY_SAYS[every], spec.refresh.every === every, why, () => this.call('dashboard:set-refresh', { id: spec.id, every }), `every-${every}`, !offered);
    };
    const projectChips = byProjects
      ? [
          chip('All', spec.projects.mode === 'all', 'Every project open in Mozel', () => this.call('dashboard:set-projects', { id: spec.id, mode: 'all', chosen: [] }), 'projects-all'),
          ...view.projects.map((project) => {
            const on = chosen?.includes(project.id) ?? false;
            const next = chosen ? (on ? chosen.filter((one) => one !== project.id) : [...chosen, project.id]) : [project.id];
            return chip(project.name, on, on ? `Leave ${project.name} out` : `Only the projects chosen, with ${project.name}`, () => this.call('dashboard:set-projects', next.length === 0 ? { id: spec.id, mode: 'all', chosen: [] } : { id: spec.id, mode: 'chosen', chosen: next }), `project-${project.id}`);
          }),
        ]
      : [];
    return h(
      'div',
      { class: 'wg-back', attrs: { role: 'group', 'aria-label': `${spec.title}, its back` } },
      h('div', { class: 'back-head' }, h('span', { class: 'wt' }, spec.title), h('button', { class: 'btn sm ghost back-done', type: 'button', dataset: { part: 'done' }, on: { click: () => this.turn(null) } }, 'Done')),
      ...this.editRows(spec),
      mine ? null : row('Type', chip(typeOfForm(spec.view.form), true, `Draws a ${spec.shape} as ${spec.view.form}`, null, 'type')),
      row('Size', ...sizes.map((size) => chip(SIZE_NAMES[size], spec.layout.size === size, sizable ? `${SIZE_NAMES[size]}: ${spanWords(size)}` : 'The layout is locked', () => this.setSize(spec.id, size), `size-${size}`, !sizable))),
      // A web source that names the page a person reads links to it.
      row('Source', ...reads.map((words, i) => {
        const source = spec.sources[i];
        const page = source?.kind === 'web' ? source.page : undefined;
        return page
          ? h('button', { class: 'fchip back-chip back-link', type: 'button', title: `Open ${page}`, dataset: { part: 'source' }, on: { click: () => this.deps.open(page) } }, words, icon('external', 11))
          : chip(words, false, words, null, 'source');
      })),
      byProjects ? row('Projects', ...projectChips) : null,
      ...this.agendaRows(spec, view),
      ...this.quoteRows(spec),
      // What the user wrote is not read from anywhere: nothing to refresh.
      mine ? null : row('Refresh', ...EVERY_ORDER.map(everyChip)),
      h('div', { class: 'back-costs' }, mine ? 'Nothing is read or sent: your words stay on this Mac' : costs),
      ...state.notes.map((note) => h('div', { class: 'back-note' }, note)),
      h('div', { class: 'back-acts' }, mine ? null : h('button', { class: 'btn sm ghost', type: 'button', dataset: { part: 'refresh' }, disabled: state.ask !== null, on: { click: () => this.call('dashboard:refresh', { id: spec.id }) } }, icon('reload', 12), 'Refresh Now'), h('button', { class: 'btn sm ghost back-keep', type: 'button', dataset: { part: 'save-to-gallery' }, title: 'Keep this widget as it is in Add › Widgets, to add again', on: { click: () => this.saveToGallery(spec.id) } }, 'Save to Widgets'), h('button', { class: 'btn sm ghost back-remove', type: 'button', dataset: { part: 'remove' }, on: { click: () => this.remove(spec.id) } }, 'Remove')),
    );
  }

  /**
   * The back's Edit section: the widget's title, and a Note's words or Links' addresses ("Title https://…", one per
   * line). Return in the title saves; Save saves all of it; what is typed survives a redraw until it is saved.
   */
  private editRows(spec: WidgetSpec): HTMLElement[] {
    const source = spec.sources[0];
    const draft = this.drafts.get(spec.id) ?? {};
    const keep = (patch: { title?: string; text?: string }): void => void this.drafts.set(spec.id, { ...(this.drafts.get(spec.id) ?? {}), ...patch });
    const title = h('input', { class: 'back-field wg-title-field', type: 'text', dataset: { part: 'title' }, attrs: { 'aria-label': 'Title', maxlength: '60', spellcheck: 'false' } });
    title.value = draft.title ?? spec.title;
    title.addEventListener('input', () => keep({ title: title.value }));
    title.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      this.saveEdit(spec.id);
    });
    const rows: HTMLElement[] = [h('label', { class: 'back-row back-edit' }, h('span', { class: 'back-label' }, 'Title'), title)];
    if (source?.kind === 'note' || source?.kind === 'links') {
      const text = h('textarea', { class: 'back-field back-text', dataset: { part: 'text' }, attrs: { 'aria-label': source.kind === 'note' ? 'Words' : 'Links, one a line: a title, then its https address', rows: '4', maxlength: String(NOTE_MAX), spellcheck: source.kind === 'note' ? 'true' : 'false', placeholder: source.kind === 'links' ? 'Docs https://example.org/docs' : '' } });
      text.value = draft.text ?? (source.kind === 'note' ? source.text : linesOfLinks(source.links));
      text.addEventListener('input', () => keep({ text: text.value }));
      // ⌘Return saves from the words (Return is a new line).
      text.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing || !withMod(event)) return;
        event.preventDefault();
        this.saveEdit(spec.id);
      });
      rows.push(h('label', { class: 'back-row back-edit' }, h('span', { class: 'back-label' }, source.kind === 'note' ? 'Words' : 'Links'), text));
    }
    rows.push(h('div', { class: 'back-row back-edit-acts' }, h('span', { class: 'back-label' }), h('button', { class: 'btn sm primary back-save', type: 'button', dataset: { part: 'save' }, on: { click: () => this.saveEdit(spec.id) } }, 'Save'), h('span', { class: 'back-said', attrs: { role: 'status' } }, this.backSaid.get(spec.id) ?? '')));
    return rows;
  }

  /** What the back's Edit place holds, kept by main (checked there as any change is); said in its line. */
  private saveEdit(id: string): void {
    const spec = this.view?.board.widgets.find((one) => one.id === id);
    const el = this.parts.get(id);
    if (!spec || !el) return;
    const title = el.querySelector<HTMLInputElement>('.wg-title-field')?.value.trim() ?? '';
    const text = el.querySelector<HTMLTextAreaElement>('.back-text')?.value;
    const source = spec.sources[0];
    const change: InvokeRequest<'dashboard:configure'> = { id, ...(title !== '' && title !== spec.title ? { title } : {}) };
    if (text !== undefined && source?.kind === 'note') change.text = text;
    if (text !== undefined && source?.kind === 'links') {
      const { links, skipped } = linksFromLines(text);
      if (skipped > 0) {
        this.tellBack(id, `${skipped === 1 ? 'A line is' : `${skipped} lines are`} not a title and an https address${links.length >= LINKS_MAX ? `, or past the ${LINKS_MAX} a widget holds` : ''}`);
        return;
      }
      change.links = links;
    }
    void api.invoke('dashboard:configure', change).then(
      () => {
        this.drafts.delete(id);
        this.tellBack(id, 'Saved');
        this.say('Saved');
      },
      (error: unknown) => this.tellBack(id, errorWords(error)),
    );
  }

  /** The back's line under Save: kept over its redraws (a save redraws the widget) until the back is turned again. */
  private tellBack(id: string, words: string): void {
    this.backSaid.set(id, words);
    const line = this.parts.get(id)?.querySelector<HTMLElement>('.back-said');
    if (line) line.textContent = words;
  }

  /** Turns a widget over to its back, or back to its face. A press glides (120 ms); a key shows the other side at once. */
  private turn(id: string | null, instant = keyboardDriven()): void {
    const was = this.turned;
    if (was === id) return;
    this.turned = id;
    if (was !== null) this.backSaid.delete(was);
    this.board.classList.toggle('instant', instant);
    for (const one of [was, id]) if (one !== null) this.sigs.delete(one);
    this.draw();
    if (id !== null) this.parts.get(id)?.querySelector<HTMLElement>('.back-done')?.focus({ preventScroll: true });
    else if (was !== null) this.parts.get(was)?.querySelector<HTMLElement>('.wg-more')?.focus({ preventScroll: true });
    if (instant) requestAnimationFrame(() => this.board.classList.remove('instant'));
  }

  // ----- removing, and putting back ------------------------------------------------------------------------------------

  /** Takes a widget off (its back's Remove, its menu's): its gap stays; the line under the board offers Undo. */
  private remove(id: string): void {
    const title = this.titleOf(id);
    this.turned = null;
    this.glideNext = !keyboardDriven();
    void api.invoke('dashboard:remove', { id }).then(() => {
      this.record({ says: 'Remove', at: Date.now(), kind: 'remove', id });
      this.toast(`Removed “${title}”`, true);
      // The keyboard was in the widget that went: it goes to Undo, where it can take the removal back.
      this.toastEl?.querySelector<HTMLElement>('.dash-toast-undo')?.focus({ preventScroll: true });
      this.say(`${title} removed`);
    }, this.deps.report);
  }

  // ----- the layout: kept here at once, sent to main, and undone ----------------------------------------------------------

  /**
   * A size chosen (the back's chips, the part's menu, its toolbar): it keeps its top left (moved left if it would pass
   * the right edge); what it now covers moves down. A press glides; a key puts it there at once.
   */
  private setSize(id: string, size: Size): void {
    const view = this.view;
    if (!view || !this.arrangeable() || !sizesOf(view.board, id).includes(size)) return;
    const now = this.layoutNow();
    const cell = now.cells[id];
    if (now.sizes[id] === size || !cell) return;
    this.commit(this.landed(now, id, cell, size), 'Resize', !keyboardDriven());
    this.say(`${this.titleOf(id)}: ${SIZE_NAMES[size]}`);
  }

  /**
   * A new layout, drawn at once here and kept by main (and on disk); one step to undo. `motion`: the parts that moved
   * glide (a press) or are put in place at once (a key); null when they stand where they go already (a drop, the end of
   * a resize). `key`: a run of key presses of one part, which is one step.
   */
  private commit(next: Layout, says: string, motion: boolean | null, key?: string): void {
    const view = this.view;
    if (!view) return;
    const was = this.layoutNow();
    if (layoutSig(was) === layoutSig(next)) return;
    const last = this.done.at(-1);
    const now = Date.now();
    if (key && last?.kind === 'layout' && last.key === key && now - last.at < KEY_RUN_MS) {
      last.after = next;
      last.at = now;
    } else this.record({ says, at: now, ...(key ? { key } : {}), kind: 'layout', before: was, after: next });
    this.setLayout(next, motion);
  }

  /** Puts the board in this layout (here at once, then in main); what main refuses is drawn again as main has it. */
  private setLayout(layout: Layout, motion: boolean | null): void {
    const view = this.view;
    if (!view) return;
    const before = motion === null ? null : this.rects();
    // Only the parts on the board now (an undo may name one taken off since), each at a size it is offered; one the
    // layout does not name goes under the rest.
    const columns = layout.columns;
    const cells: Cells = {};
    for (const id of view.board.order) {
      const given = layout.sizes[id];
      const size = given && sizesOf(view.board, id).includes(given) ? given : sizeOfPart(view.board, id);
      if (id === LAUNCHER_ID) view.board.launcher = { size: size as 'M' | 'W' };
      else {
        const spec = view.board.widgets.find((one) => one.id === id);
        if (spec && spec.layout.size !== size) spec.layout = { ...spec.layout, size };
      }
      const cell = layout.cells[id];
      if (cell) cells[id] = { col: cell.col, row: cell.row, ...spanIn(size, columns) };
      this.sigs.delete(id);
    }
    for (const id of view.board.order) if (!cells[id]) cells[id] = { ...below(cells), ...spanIn(sizeOfPart(view.board, id), columns) };
    view.board.grid = { columns, spots: spotsOf(cells) };
    view.board.order = readingOrder(view.board.grid.spots);
    this.draw();
    if (before) this.glide(before, null, motion!);
    const parts = view.board.order.map((id) => ({ id, size: sizeOfPart(view.board, id), col: cells[id]!.col, row: cells[id]!.row }));
    void api.invoke('dashboard:arrange', { columns, parts }).catch((error: unknown) => {
      this.deps.report(error);
      void api.invoke('dashboard:get').then((fresh) => this.render(fresh), this.deps.report);
    });
  }

  private record(step: Step): void {
    this.done.push(step);
    if (this.done.length > HISTORY) this.done.shift();
    this.undone.length = 0;
  }

  /** ⌘Z, ⋯ › Undo, the toast's Undo: the last change of the layout taken back. */
  private undoLayout(): void {
    const step = this.done.pop();
    if (!step) {
      this.say('Nothing to undo');
      return;
    }
    this.undone.push(step);
    this.apply(step, 'undo');
    this.hideToast();
    this.say(`Undone: ${step.says}`);
  }

  /** ⇧⌘Z, ⋯ › Redo: what was undone, done again. */
  private redoLayout(): void {
    const step = this.undone.pop();
    if (!step) {
      this.say('Nothing to redo');
      return;
    }
    this.done.push(step);
    this.apply(step, 'redo');
    this.say(`Redone: ${step.says}`);
  }

  private apply(step: Step, way: 'undo' | 'redo'): void {
    const motion = !keyboardDriven();
    if (step.kind === 'layout') this.setLayout(way === 'undo' ? step.before : step.after, motion);
    // A dashboard put in place of the board: the board before is `d-last`, and putting it back keeps this one there.
    else if (step.kind === 'board') void api.invoke('dashboard:apply', { id: LAST_BOARD }).catch(this.deps.report);
    else if (step.kind === 'gallery') void api.invoke(way === 'undo' ? 'dashboard:gallery-restore' : 'dashboard:gallery-remove', { id: step.id }).catch(this.deps.report);
    else {
      // Undo of an add takes it off again (main keeps it to put back); undo of a removal puts it back as it was.
      const off = (step.kind === 'add') === (way === 'undo');
      this.glideNext = motion;
      if (off) void api.invoke('dashboard:remove', { id: step.id }).catch(this.deps.report);
      else void api.invoke('dashboard:restore', { id: step.id }).catch(this.deps.report);
    }
  }

  /** What the next Undo and Redo would take back or do again ("Undo Move"), or null. */
  private undoSays(): { undo: string | null; redo: string | null } {
    return { undo: this.done.at(-1)?.says ?? null, redo: this.undone.at(-1)?.says ?? null };
  }

  private onUndoKey(event: KeyboardEvent): void {
    if (!this.shown || event.defaultPrevented || event.isComposing || event.altKey || !withMod(event)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z') return;
    const target = event.target;
    // Only on the board (or with the keyboard nowhere), never in a field: there the Edit menu's Undo takes back text.
    if (target instanceof Node && target !== document.body && !this.layer.contains(target)) return;
    if (editable(target) || this.release) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) this.redoLayout();
    else this.undoLayout();
  }

  // ----- the line under the board ---------------------------------------------------------------------------------------

  /** What was just removed or tidied, with Undo, for six seconds. It comes up from under the board; a key keeps it still. */
  private toast(words: string, undo: boolean): void {
    this.hideToast(true);
    const el = h('div', { class: 'dash-toast', attrs: { role: 'status' } }, h('span', { class: 'dash-toast-words' }, words), undo ? h('button', { class: 'btn sm ghost dash-toast-undo', type: 'button', on: { click: () => this.undoLayout() } }, 'Undo') : null);
    this.layer.append(el);
    this.toastEl = el;
    if (!keyboardDriven()) el.animate(prefersReducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.base, easing: EASE_OUT });
    this.toastTimer = window.setTimeout(() => this.hideToast(), TOAST_MS);
  }

  private hideToast(now = false): void {
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = null;
    const el = this.toastEl;
    this.toastEl = null;
    if (!el) return;
    // The keyboard on its Undo goes back to the board.
    const had = el.contains(document.activeElement);
    if (now || keyboardDriven()) el.remove();
    else void el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.fast, easing: EASE_OUT }).finished.then(() => el.remove(), () => el.remove());
    if (had) this.board.querySelector<HTMLElement>(':scope > .wg')?.focus({ preventScroll: true });
  }

  // ----- the board's units and its glide ----------------------------------------------------------------------------------

  /** A column's pitch and a unit down in pt as the board is drawn now, and the gutters between parts (the style's). */
  private metrics(): { u: number; uh: number; gx: number; gy: number } {
    const style = getComputedStyle(this.board);
    // As seen on the screen: the board's own lengths times its zoom.
    const z = this.fitted.zoom;
    return { u: this.board.getBoundingClientRect().width / this.columns, uh: (parseFloat(style.getPropertyValue('--dash-uh')) || 20) * z, gx: (parseFloat(style.getPropertyValue('--dash-gx')) || 0) * z, gy: (parseFloat(style.getPropertyValue('--dash-gy')) || 0) * z };
  }

  /** Where each part of the board (and a carry's outline) is seen now (one that glides, where it is in its glide). */
  private rects(): Map<HTMLElement, DOMRect> {
    const out = new Map<HTMLElement, DOMRect>();
    for (const el of this.board.querySelectorAll<HTMLElement>(':scope > .wg, :scope > .dash-slot')) out.set(el, el.getBoundingClientRect());
    return out;
  }

  /**
   * The parts that changed places glide from where they were seen to their places (FLIP: transform only, 200 ms, the
   * strong ease-out), from wherever an earlier glide had taken them, so a glide can be overtaken by the next. Without
   * motion (a key) every glide under way ends where it goes; with less motion asked for, a part that moved fades back in
   * where it is now.
   */
  private glide(before: Map<HTMLElement, DOMRect>, skip: HTMLElement | null, motion: boolean): void {
    const els = [...before.keys()].filter((el) => el !== skip && el.isConnected);
    for (const el of els) for (const one of el.getAnimations()) if (one.id === GLIDE) one.cancel();
    if (!motion) return;
    const moved: Array<[HTMLElement, number, number]> = [];
    for (const el of els) {
      const was = before.get(el)!;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) moved.push([el, dx, dy]);
    }
    const less = prefersReducedMotion();
    for (const [el, dx, dy] of moved) {
      const one = less ? el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: DURATION.fast, easing: 'ease-out' }) : el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: DURATION.base, easing: EASE_OUT });
      one.id = GLIDE;
    }
  }

  private say(words: string): void {
    this.sayEl.textContent = '';
    requestAnimationFrame(() => (this.sayEl.textContent = words));
  }

  private titleOf(id: string): string {
    return id === LAUNCHER_ID ? 'Launcher' : (this.view?.board.widgets.find((one) => one.id === id)?.title ?? '');
  }

  /** "column 2, row 3": where a part stands, as said to a screen reader. */
  private placeSays(id: string): string {
    const cell = this.cellsOf(this.layoutNow())[id];
    return cell ? `column ${cell.col + 1}, row ${cell.row + 1}` : '';
  }

  /** Follows the pointer until it is let go (or Escape, or the page is put away: then it ends as it began). */
  private hold(move: (event: PointerEvent) => void, end: (cancel: boolean) => void): void {
    const onMove = (event: PointerEvent): void => move(event);
    const onUp = (): void => finish(false);
    const onCancel = (): void => finish(true);
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    };
    const finish = (cancel: boolean): void => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onEscape, true);
      if (this.release === finish) this.release = null;
      end(cancel);
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onEscape, true);
    this.release = finish;
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || this.release || !this.view || !this.arrangeable()) return;
    const target = event.target as HTMLElement;
    const el = target.closest<HTMLElement>('.dash-board > .wg[data-widget]');
    const id = el?.dataset['widget'];
    const base = this.layoutNow();
    const from = id ? this.placesOf(base)[id] : undefined;
    if (!el || !id || !from || this.parts.get(id) !== el) return;
    const edge = target.closest<HTMLElement>('.wg-edge');
    if (edge && el.contains(edge)) {
      event.preventDefault();
      this.startSizing(el, id, base, from, event);
      return;
    }
    // The head of the side that is up (the Launcher's band); never a button, a field or a link in it.
    const handle = target.closest('.wh, .back-head, .launch-grip');
    if (!handle || !el.contains(handle) || target.closest('button, a, input, select, textarea, label')) return;
    const m = this.metrics();
    const board = this.board.getBoundingClientRect();
    this.gesture = { kind: 'move', id, el, x: event.clientX, y: event.clientY, grabX: event.clientX - board.left - from.x * m.u, grabY: event.clientY - board.top - from.y * m.uh, base, from, moved: false, last: { x: event.clientX, y: event.clientY }, slot: null };
    this.hold(
      (e) => this.onCarry(e),
      (cancel) => this.endCarry(cancel),
    );
  }

  // ----- moving a part: it follows the pointer, an outline shows where it lands, what is in its way steps aside -----------

  private onCarry(event: PointerEvent): void {
    const carry = this.gesture;
    if (carry?.kind !== 'move') return;
    carry.last = { x: event.clientX, y: event.clientY };
    if (!carry.moved) {
      if (Math.hypot(event.clientX - carry.x, event.clientY - carry.y) < THRESHOLD) return;
      carry.moved = true;
      this.closeMenu();
      for (const one of carry.el.getAnimations()) if (one.id === GLIDE) one.cancel();
      carry.el.classList.add('dragging');
      this.board.classList.add('arranging');
      this.drawCells(this.shownPlaces());
      carry.slot = h('div', { class: 'dash-slot', attrs: { 'aria-hidden': 'true' } });
      placeEl(carry.slot, carry.from);
      this.board.append(carry.slot);
    }
    this.carry(carry);
    this.edgeScroll();
  }

  /**
   * The carried part stands exactly where the pointer has it; it lands on the cell its top left is nearest to, by the
   * landing rule applied to the layout the carry began with (the same size trades places, else what is in the way moves
   * down); every other part stays where it is.
   */
  private carry(carry: Carry): void {
    const m = this.metrics();
    const board = this.board.getBoundingClientRect();
    const left = carry.last.x - board.left - carry.grabX;
    const top = carry.last.y - board.top - carry.grabY;
    const next = this.landed(carry.base, carry.id, this.cellNear(left, top), carry.base.sizes[carry.id] ?? 'M');
    if (layoutSig(next) !== layoutSig(this.preview ?? carry.base)) this.showPreview(next, carry.el, carry.slot);
    // Inside the board, lengths are its own (before its zoom).
    const z = this.fitted.zoom;
    carry.el.style.transform = `translate(${(left - carry.from.x * m.u) / z}px, ${(top - carry.from.y * m.uh) / z}px)`;
  }

  /** The cell whose top left is nearest to this point of the board (pt from its top left), kept to the board. */
  private cellNear(left: number, top: number): Spot {
    const m = this.metrics();
    return { col: Math.max(0, Math.min(this.columns - 1, Math.round(left / m.u))), row: Math.max(0, Math.min(ROWS_MAX - 1, Math.round(top / (m.uh * ROW_UNITS)))) };
  }

  /** A carry's or a resize's layout drawn: the parts that move glide there (but the one in hand), the outline with them. */
  private showPreview(next: Layout, hand: HTMLElement | null, slot: HTMLElement | null, slotId = this.gesture?.kind === 'bring' ? BRINGING : this.gesture!.id): void {
    const before = this.rects();
    this.preview = next;
    const shown = this.shownPlaces();
    for (const [id, el] of this.parts) if (el !== hand || this.gesture?.kind === 'size') if (shown[id]) placeEl(el, shown[id]);
    if (slot && shown[slotId]) placeEl(slot, shown[slotId]);
    this.setRows(shown);
    this.drawCells(shown);
    this.glide(before, hand, true);
    this.chart.soon();
  }

  /**
   * While a part is carried, sized or brought: the empty cells of the grid, faint, so that they can be seen and aimed
   * at (only the empty ones: parts are translucent, and a layer under them would show through). Null takes them away.
   */
  private drawCells(shown: Places | null): void {
    for (const el of this.board.querySelectorAll(':scope > .dash-cell')) el.remove();
    if (!shown) return;
    const taken = new Set<string>();
    for (const place of Object.values(shown)) for (let c = place.x; c < place.x + place.w; c += 1) for (let r = place.y / ROW_UNITS; r < (place.y + place.h) / ROW_UNITS; r += 1) taken.add(`${c} ${r}`);
    const rows = bottomOf(shown) / ROW_UNITS + ROOM_BELOW / ROW_UNITS + 2;
    const cells: HTMLElement[] = [];
    for (let r = 0; r < rows; r += 1)
      for (let c = 0; c < this.columns; c += 1) {
        if (taken.has(`${c} ${r}`)) continue;
        const el = h('div', { class: 'dash-cell', attrs: { 'aria-hidden': 'true' } });
        placeEl(el, { x: c, y: r * ROW_UNITS, w: 1, h: ROW_UNITS });
        cells.push(el);
      }
    this.board.prepend(...cells);
  }

  /** Near the top or the bottom of the page while a part is carried or sized, the page scrolls (faster the nearer the edge). */
  private edgeScroll(): void {
    if (this.scroller !== null) return;
    const step = (): void => {
      this.scroller = null;
      const gesture = this.gesture;
      if (!gesture || (gesture.kind !== 'size' && !gesture.moved)) return;
      const view = this.el.getBoundingClientRect();
      const y = gesture.last.y;
      const by = y < view.top + 48 ? -(view.top + 48 - y) / 3 : y > view.bottom - 48 ? (y - (view.bottom - 48)) / 3 : 0;
      if (by === 0) return;
      const was = this.el.scrollTop;
      this.el.scrollTop += Math.max(-18, Math.min(18, by));
      if (this.el.scrollTop !== was) {
        if (gesture.kind === 'move') this.carry(gesture);
        else if (gesture.kind === 'bring') this.bring(gesture);
        else this.sizeTo(gesture);
      }
      this.scroller = requestAnimationFrame(step);
    };
    this.scroller = requestAnimationFrame(step);
  }

  /** Let go: the part settles from the pointer into its place (200 ms); Escape puts everything back as it was. */
  private endCarry(cancel: boolean): void {
    const carry = this.gesture;
    if (carry?.kind !== 'move') return;
    this.gesture = null;
    if (this.scroller !== null) cancelAnimationFrame(this.scroller);
    this.scroller = null;
    if (!carry.moved) {
      // A press that did not carry: what main sent meanwhile is drawn now.
      this.draw();
      return;
    }
    this.board.classList.remove('arranging');
    this.drawCells(null);
    const motion = !keyboardDriven();
    const before = this.rects();
    carry.slot?.remove();
    const next = cancel ? null : this.preview;
    this.preview = null;
    carry.el.style.transform = '';
    carry.el.classList.remove('dragging');
    // It stays above the others while it settles.
    carry.el.classList.add('settling');
    if (next && layoutSig(next) !== layoutSig(carry.base)) {
      this.commit(next, 'Move', null);
      this.say(`${this.titleOf(carry.id)} moved: ${this.placeSays(carry.id)}`);
    } else this.draw();
    this.glide(before, null, motion);
    const done = (): void => carry.el.classList.remove('settling');
    const settling = carry.el.getAnimations().find((one) => one.id === GLIDE);
    if (settling) settling.finished.then(done, done);
    else done();
  }

  // ----- sizing a part: its corner is dragged, and it snaps to the size nearest the hand -------------------------------------

  private startSizing(el: HTMLElement, id: string, base: Layout, from: Place, event: PointerEvent): void {
    const view = this.view;
    if (!view) return;
    this.closeMenu();
    for (const one of el.getAnimations()) if (one.id === GLIDE) one.cancel();
    const frame = h('div', { class: 'dash-sizer', attrs: { 'aria-hidden': 'true' } });
    this.board.append(frame);
    this.gesture = { kind: 'size', id, el, x: event.clientX, y: event.clientY, base, from, at: base.sizes[id] ?? 'M', frame, last: { x: event.clientX, y: event.clientY }, top: this.board.getBoundingClientRect().top };
    el.dataset['sizing'] = '';
    this.board.classList.add('sizing');
    this.drawCells(this.shownPlaces());
    this.board.dataset['edge'] = 'nwse';
    this.sizeTo(this.gesture);
    this.hold(
      (e) => {
        const sizing = this.gesture;
        if (sizing?.kind !== 'size') return;
        sizing.last = { x: e.clientX, y: e.clientY };
        this.sizeTo(sizing);
        this.edgeScroll();
      },
      (cancel) => this.endSizing(cancel),
    );
  }

  /**
   * The frame follows the hand from the part's top left (kept); the part takes, at once, the size it is offered whose
   * room is nearest to the frame's in whole cells, and what it now covers moves down (worked out from the layout the
   * press began with). Never a size in between: what lands is always one of the five.
   */
  private sizeTo(sizing: Sizing): void {
    const m = this.metrics();
    const { from } = sizing;
    const scrolled = this.board.getBoundingClientRect();
    // How far the hand went, in the board (a scroll under way counts).
    const dx = sizing.last.x - sizing.x;
    const dy = sizing.last.y - sizing.y + (sizing.top - scrolled.top);
    const l = from.x * m.u;
    const t = from.y * m.uh;
    const pitch = m.uh * ROW_UNITS;
    // At most the board's width from its left: a part at the board's right edge still grows (it moves left to fit).
    const r = Math.max(l + m.u * 0.5, Math.min(l + this.columns * m.u, (from.x + from.w) * m.u + dx));
    const b = Math.max(t + pitch * 0.5, (from.y + from.h) * m.uh + dy);
    const z = this.fitted.zoom;
    sizing.frame.style.transform = `translate(${(l + m.gx / 2) / z}px, ${(t + m.gy / 2) / z}px)`;
    sizing.frame.style.width = `${Math.max(0, r - l - m.gx) / z}px`;
    sizing.frame.style.height = `${Math.max(0, b - t - m.gy) / z}px`;
    const offered = sizesOf(this.view!.board, sizing.id);
    const size = nearestSize(offered, Math.max(1, Math.round((r - l) / m.u)), Math.max(1, Math.round((b - t) / pitch)), this.columns);
    if (size === sizing.at && this.preview) return;
    sizing.at = size;
    const cell = sizing.base.cells[sizing.id]!;
    this.showPreview(this.landed(sizing.base, sizing.id, cell, size), sizing.el, null);
    sizing.frame.dataset['size'] = SIZE_NAMES[size];
  }

  private endSizing(cancel: boolean): void {
    const sizing = this.gesture;
    if (sizing?.kind !== 'size') return;
    this.gesture = null;
    if (this.scroller !== null) cancelAnimationFrame(this.scroller);
    this.scroller = null;
    sizing.frame.remove();
    delete sizing.el.dataset['sizing'];
    this.board.classList.remove('sizing');
    this.drawCells(null);
    delete this.board.dataset['edge'];
    const next = cancel ? null : this.preview;
    const before = this.rects();
    this.preview = null;
    if (next && layoutSig(next) !== layoutSig(sizing.base)) {
      this.commit(next, 'Resize', null);
      this.say(`${this.titleOf(sizing.id)}: ${SIZE_NAMES[sizing.at]}`);
    } else this.draw();
    this.glide(before, sizing.el, !keyboardDriven());
  }

  // ----- bringing a card of Add onto a cell -------------------------------------------------------------------------------

  private onBring(event: PointerEvent): void {
    const bring = this.gesture;
    if (bring?.kind !== 'bring') return;
    bring.last = { x: event.clientX, y: event.clientY };
    if (!bring.moved) {
      if (Math.hypot(event.clientX - bring.x, event.clientY - bring.y) < THRESHOLD) return;
      bring.moved = true;
      // Add steps aside (to come back if nothing lands); the part's outline follows the pointer, the cell it would land on
      // is marked (or, for one on the board already, the part it is).
      this.gallery?.stepAside(true);
      this.board.classList.add('arranging');
      this.drawCells(this.shownPlaces());
      bring.slot = h('div', { class: 'dash-slot', hidden: true, attrs: { 'aria-hidden': 'true' } });
      const m = this.metrics();
      bring.ghost = bring.face && !bring.there ? h('div', { class: 'dash-ghost with-face', attrs: { 'aria-hidden': 'true' } }, bring.face) : h('div', { class: `dash-ghost${bring.there ? ' there' : ''}`, attrs: { 'aria-hidden': 'true' } }, h('span', {}, bring.title), bring.there ? h('em', {}, 'On the board already') : null);
      bring.ghost.style.width = `${Math.max(0, bring.span.cols * m.u - m.gx) / this.fitted.zoom}px`;
      bring.ghost.style.height = `${Math.max(0, bring.span.rows * m.uh * ROW_UNITS - m.gy) / this.fitted.zoom}px`;
      this.board.append(bring.slot, bring.ghost);
    }
    this.bring(bring);
    this.edgeScroll();
  }

  /**
   * The outline stands where the pointer has it, held by the middle of its first cell (so that the cell under the
   * pointer is the one its top left lands on); over the board, the cell it would land on is outlined.
   */
  private bring(bring: Bringing): void {
    const m = this.metrics();
    const board = this.board.getBoundingClientRect();
    const left = bring.last.x - board.left - m.u / 2;
    const top = bring.last.y - board.top - (m.uh * ROW_UNITS) / 2;
    if (bring.ghost) bring.ghost.style.transform = `translate(${(left + m.gx / 2) / this.fitted.zoom}px, ${(top + m.gy / 2) / this.fitted.zoom}px)`;
    const page = this.el.getBoundingClientRect();
    const over = bring.last.x >= board.left && bring.last.x <= board.right && bring.last.y >= Math.max(board.top, page.top) && bring.last.y <= page.bottom;
    bring.at = over ? this.cellNear(left, top) : null;
    if (bring.there) {
      // Never a second: the outline stands on the part it already is, and nothing moves.
      const was = this.shownPlaces()[bring.there];
      if (bring.slot) {
        bring.slot.hidden = bring.at === null || !was;
        if (was) placeEl(bring.slot, was);
      }
      return;
    }
    const next = bring.at ? this.landed(bring.base, BRINGING, bring.at, bring.base.sizes[BRINGING]!) : bring.base;
    if (bring.slot) bring.slot.hidden = bring.at === null;
    if (layoutSig(next) !== layoutSig(this.preview ?? bring.base)) this.showPreview(next, null, bring.slot, BRINGING);
  }

  /** Let go over the board: it is added on that cell (main lands it by the same rule). Off the board, or Escape: nothing. */
  private endBringing(cancel: boolean): void {
    const bring = this.gesture;
    if (bring?.kind !== 'bring') return;
    this.gesture = null;
    if (this.scroller !== null) cancelAnimationFrame(this.scroller);
    this.scroller = null;
    if (!bring.moved) return;
    this.board.classList.remove('arranging');
    this.drawCells(null);
    const before = this.rects();
    bring.slot?.remove();
    bring.ghost?.remove();
    this.preview = null;
    this.landFromGallery(bring, cancel ? null : bring.at, before);
  }

  /**
   * A press on a card of Add's Widgets: a plain click is the card's own (it adds); once the pointer has gone 4 pt the
   * card is carried, at the entry's own size, as a row of the catalogue is.
   */
  private pickFromGallery(entry: string, event: PointerEvent): void {
    if (this.release || !this.view || !this.arrangeable() || !this.gallery) return;
    const one = this.view.gallery?.widgets.find((w) => w.id === entry);
    if (!one) return;
    // No text is selected while the card is carried (a press on its Add still focuses and clicks it).
    if (!(event.target as HTMLElement).closest('button')) event.preventDefault();
    const base = this.layoutNow();
    const spec = one.spec ?? CATALOG.find((entry) => entry.id === one.id)?.spec ?? null;
    const face = spec ? partOf(spec, one.size, this.style, this.view.states[one.id]).el : null;
    this.gesture = { kind: 'bring', id: one.id, title: one.name, there: one.onBoard ? one.id : null, stocks: one.stocks && !one.id.startsWith('c-u-'), face, span: this.spanOf(one.size), x: event.clientX, y: event.clientY, base: { ...base, sizes: { ...base.sizes, [BRINGING]: one.size } }, moved: false, last: { x: event.clientX, y: event.clientY }, slot: null, ghost: null, at: null };
    this.hold(
      (e) => this.onBring(e),
      (cancel) => this.endBringing(cancel),
    );
  }

  /**
   * A card of Add let go: on a cell it is added there by the landing rule, as its Add would add it (a ready-made ticker
   * opens its Stocks… card on that cell first; one of Mozel's own on the board already is shown, never added twice). Off
   * the board, or Escape: nothing, and Add comes back as it was.
   */
  private landFromGallery(bring: Bringing, at: Spot | null, before: Map<HTMLElement, DOMRect>): void {
    if (!at) {
      this.draw();
      this.glide(before, null, !keyboardDriven());
      const panel = this.gallery;
      if (!panel) return;
      panel.stepAside(false);
      if (!prefersReducedMotion()) panel.el.animate([{ opacity: 0, transform: 'scale(0.98)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.fast, easing: EASE_OUT });
      panel.el.querySelector<HTMLElement>(`[data-preset="${CSS.escape(bring.id)}"] .dgl-add`)?.focus({ preventScroll: true });
      return;
    }
    const cell = { ...at, columns: this.columns };
    if (bring.there) {
      this.closeMenu();
      this.draw();
      this.showThere(bring.there);
      return;
    }
    if (bring.stocks) {
      const from = this.menuFrom ?? this.head.querySelector<HTMLElement>('.dash-add') ?? this.board;
      const box = this.board.getBoundingClientRect();
      const m = this.metrics();
      this.openStocks(from, { at: cell, clientX: box.left + at.col * m.u, clientY: box.top + at.row * m.uh * ROW_UNITS }, bring.id);
      // What stepped aside for the outline goes back until the card's Add to Board puts the ticker there.
      this.draw();
      this.glide(before, null, true);
      return;
    }
    this.addEntry(bring.id, cell);
  }

  /** One of Mozel's own that is on the board already (its card in Add dropped, or its On the Board pressed): into sight, flashed, said. */
  private showThere(id: string): void {
    const el = this.parts.get(id);
    if (!el) return;
    const less = prefersReducedMotion();
    el.scrollIntoView({ block: 'nearest', behavior: less || keyboardDriven() ? 'auto' : 'smooth' });
    const mark = h('div', { class: 'dash-here', attrs: { 'aria-hidden': 'true' } });
    const was = this.shownPlaces()[id];
    if (was) placeEl(mark, was);
    this.board.append(mark);
    // A ring in the accent that fades (opacity only, as Reduce Motion keeps), then goes.
    void mark.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: 1100, easing: 'ease-out' }).finished.then(
      () => mark.remove(),
      () => mark.remove(),
    );
    el.focus({ preventScroll: true });
    this.say(`${this.titleOf(id)} is on the board already`);
  }

  // ----- keys ----------------------------------------------------------------------------------------------------------

  /**
   * On a part (the part itself has the keyboard): ⌥ and an arrow move it one cell that way (what it lands on trades
   * places with it or moves down); ⇧ and an arrow make it a size larger (→, ↓) or smaller (←, ↑) among those it is
   * offered. At once, never animated; what changed is announced.
   */
  private onKey(event: KeyboardEvent): void {
    // (A menu's rows only: the gallery's card scrolls with the arrows, and its shelves take ← and → themselves.)
    if (this.menu && this.menu.contains(event.target as Node) && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && !editable(event.target) && this.menu.querySelector('.dash-menu-row')) {
      event.preventDefault();
      const rows = [...this.menu.querySelectorAll<HTMLElement>('.dash-menu-row:not([aria-disabled="true"])')];
      const at = rows.indexOf(event.target as HTMLElement);
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows[to]?.focus();
      return;
    }
    if (event.key === 'Escape' && this.menu) {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
      return;
    }
    if (event.key === 'Escape' && this.turned !== null) {
      event.preventDefault();
      event.stopPropagation();
      this.turn(null, true);
      return;
    }
    if (event.key === 'Escape' && this.activityOpen) {
      event.preventDefault();
      event.stopPropagation();
      this.setActivity(false);
      return;
    }
    if (!this.view || this.release || event.metaKey || event.ctrlKey) return;
    const el = event.target instanceof HTMLElement && event.target.matches('.dash-board > .wg') ? event.target : null;
    const id = el?.dataset['widget'];
    if (!id || !this.view.board.order.includes(id) || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || event.altKey === event.shiftKey) return;
    event.preventDefault();
    if (!this.arrangeable()) {
      this.say('The layout is locked');
      return;
    }
    const now = this.layoutNow();
    const later = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    // A run of keys on one part is one step to undo.
    const run = `keys:${id}`;
    if (event.altKey) {
      // One cell that way; what it lands on trades places with it (the same size) or moves down.
      const cell = now.cells[id];
      if (!cell) return;
      const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      const to = { col: cell.col + dx, row: cell.row + dy };
      if (to.col < 0 || to.row < 0 || to.col + cell.cols > this.columns || to.row >= ROWS_MAX) {
        this.say(`${this.titleOf(id)} is at the ${dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'top' : 'bottom'} edge`);
        return;
      }
      this.commit(this.landed(now, id, to, now.sizes[id] ?? 'M'), 'Move', false, run);
      this.say(`${this.titleOf(id)}: ${this.placeSays(id)}`);
    } else {
      const size = stepSize(sizesOf(this.view.board, id), now.sizes[id] ?? 'M', later ? 1 : -1);
      if (size === null) {
        this.say(later ? `${this.titleOf(id)} is as large as it goes` : `${this.titleOf(id)} is as small as it goes`);
        return;
      }
      this.commit(this.landed(now, id, now.cells[id]!, size), 'Resize', false, run);
      this.say(`${this.titleOf(id)}: ${SIZE_NAMES[size]}`);
    }
    this.parts.get(id)?.focus({ preventScroll: true });
    this.parts.get(id)?.scrollIntoView({ block: 'nearest' });
  }

  // ----- the head: + (Add Widget) and ⋯ (Undo, Redo, Tidy Up, Lock Layout, Activity) ----------------------------------------

  private drawHead(): void {
    const asks = this.asks();
    const sig = JSON.stringify([this.style, this.undoSays(), this.view?.board.locked ?? false, asks.map((one) => one.key)]);
    if (this.head.dataset['sig'] === sig && this.head.childElementCount > 0) return;
    this.head.dataset['sig'] = sig;
    // A menu that is up stays up (it is the head's child): only the buttons are drawn again.
    const menu = this.menu && this.head.contains(this.menu) ? this.menu : null;
    const from = this.menuFrom?.classList.contains('dash-more') ? 'more' : this.menuFrom?.classList.contains('dash-add') ? 'add' : this.menuFrom?.classList.contains('dash-style') ? 'style' : null;
    if (menu) this.closeMenu();
    const active = document.activeElement instanceof HTMLElement && this.head.contains(document.activeElement) ? document.activeElement : null;
    const had = active ? (['.dash-style', '.dash-more', '.dash-add'].find((one) => active.matches(one)) ?? null) : null;
    clear(this.head);
    // Morning Paper's head: the day and the time, as a paper's dateline.
    if (this.style === 'morning-paper') this.head.append(h('span', { class: 'dash-date' }, dateLine(Date.now())));
    const says = DASH_STYLE_SAYS[this.style];
    this.head.append(
      h('span', { class: 'spacer' }),
      // Two or more widgets waiting for permission (a fresh preset is mostly these): one press reviews them all.
      ...(asks.length >= 2 ? [h('button', { class: 'btn sm dash-allow-all', type: 'button', title: 'Review what the widgets on this board ask to read, and allow them together', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, on: { click: (event) => this.openAsks(event.currentTarget as HTMLElement) } }, `Allow ${asks.length}…`)] : []),
      // The style: the current style's specimen, which opens the menu of five.
      h('button', { class: 'iconbtn sm dash-style', type: 'button', title: `Style: ${says.name}`, attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Dashboard style: ${says.name}` }, on: { click: (event) => this.toggleStyles(event.currentTarget as HTMLElement) } }, this.specimen(this.style)),
      h('button', { class: 'iconbtn sm dash-add', type: 'button', title: 'Add', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, on: { click: (event) => this.toggleAdd(event.currentTarget as HTMLElement) } }, icon('plus', 16)),
      h('button', { class: 'iconbtn sm dash-more', type: 'button', title: 'Undo, tidy up or lock the board, or see what its widgets did', attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, on: { click: (event) => (this.menu && this.menuFrom === event.currentTarget ? this.closeMenu() : this.openMenu(event.currentTarget as HTMLElement)) } }, icon('more', 18)),
    );
    if (from === 'more') this.openMenu(this.head.querySelector<HTMLElement>('.dash-more')!, false);
    if (from === 'style') this.toggleStyles(this.head.querySelector<HTMLElement>('.dash-style')!, false);
    // The keyboard stays on the button it was on (the head is drawn anew when what Undo would take back changes).
    if (had && !this.menu) this.head.querySelector<HTMLElement>(had)?.focus({ preventScroll: true });
  }

  /** What the board's widgets wait for a leave to read, one per leave (two widgets of one host ask once). */
  private asks(): Array<{ key: string; says: string; titles: string[] }> {
    const view = this.view;
    if (!view) return [];
    const out = new Map<string, { key: string; says: string; titles: string[] }>();
    for (const spec of view.board.widgets) {
      const ask = view.states[spec.id]?.ask;
      if (!ask) continue;
      const one = out.get(ask.key) ?? { key: ask.key, says: ask.says, titles: [] };
      one.titles.push(spec.title);
      out.set(ask.key, one);
    }
    return [...out.values()];
  }

  /** The leaves the board waits for, each in its own words and the widgets it is for; Allow All gives each of them. */
  private openAsks(from: HTMLElement): void {
    this.closeMenu();
    const asks = this.asks();
    if (asks.length === 0) return;
    const allow = (): void => {
      this.closeMenu(true);
      for (const one of asks) this.call('dashboard:approve', { key: one.key });
      this.say(`Allowed ${asks.length} ${asks.length === 1 ? 'source' : 'sources'}`);
    };
    const card = h(
      'div',
      { class: 'dash-menu dash-asks', attrs: { role: 'dialog', 'aria-label': 'What the widgets ask' } },
      h('p', { class: 'dash-asks-lead' }, 'Each reads only after you allow it, at most as often as it says.'),
      h(
        'ul',
        { class: 'dash-asks-list' },
        ...asks.map((one) => h('li', {}, h('span', { class: 'dash-asks-says' }, one.says), h('span', { class: 'dash-asks-for' }, one.titles.join(', ')))),
      ),
      h('div', { class: 'dash-asks-acts' }, h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => this.closeMenu(true) } }, 'Cancel'), h('button', { class: 'btn sm primary dash-asks-allow', type: 'button', on: { click: allow } }, `Allow All ${asks.length}`)),
    );
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeMenu(true);
      }
    });
    this.head.append(card);
    this.holdMenu(card, from);
    card.querySelector<HTMLElement>('.dash-asks-allow')?.focus({ preventScroll: true });
  }

  /** A style's specimen: "Aa" in the face and on the frame its widgets' titles have (dash-styles.css, `.ds-spec`). */
  private specimen(style: DashStyle): HTMLElement {
    return h('span', { class: 'ds-spec', dataset: { ds: style }, attrs: { 'aria-hidden': 'true' } }, style === 'star-chart' ? h('i', {}) : null, h('b', {}, 'Aa'));
  }

  /**
   * The styles, from the head: the five in the set's order, each with its specimen, its name and what it is for, the
   * current one checked. A press or Return draws the board in it at once and keeps it; the menu goes, and the keyboard
   * is back on the button. Opened by a press it fades in; by a key it is there at once.
   */
  private toggleStyles(from: HTMLElement, focus = true): void {
    if (this.menu && this.menuFrom === from && focus) {
      this.closeMenu();
      return;
    }
    const byKey = keyboardDriven();
    this.closeMenu();
    const rows = DASH_STYLES.map((id) => {
      const on = id === this.style;
      return h(
        'button',
        { class: `dash-menu-row ds-choice${on ? ' on' : ''}`, type: 'button', dataset: { part: `style-${id}` }, attrs: { role: 'menuitemradio', 'aria-checked': String(on) }, on: { click: () => this.chooseStyle(id) } },
        this.specimen(id),
        h('span', { class: 'ds-choice-words' }, h('span', { class: 'ds-choice-name' }, DASH_STYLE_SAYS[id].name), h('span', { class: 'ds-choice-for' }, DASH_STYLE_SAYS[id].for)),
        on ? icon('check', 14) : h('i', { class: 'ds-choice-room' }),
      );
    });
    const menu = h('div', { class: 'dash-menu ds-menu', attrs: { role: 'menu', 'aria-label': 'Dashboard style' } }, ...rows);
    this.head.append(menu);
    menu.style.right = `${this.head.getBoundingClientRect().right - from.getBoundingClientRect().right}px`;
    this.holdMenu(menu, from);
    if (focus) menu.querySelector<HTMLElement>('.ds-choice.on')?.focus({ preventScroll: true });
    if (focus && !byKey) menu.animate(prefersReducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.fast, easing: EASE_OUT });
  }

  /** A style chosen in the head: the board in it at once, the keyboard back on the button, kept (Settings' `dashboardStyle`). */
  private chooseStyle(style: DashStyle): void {
    this.closeMenu(true);
    this.setStyle(style);
    this.say(`Style: ${DASH_STYLE_SAYS[style].name}`);
    void api.invoke('settings:set', { dashboardStyle: style }).catch(this.deps.report);
  }

  /** A menu's row: a press runs it and puts the menu away; one that cannot run now says so and stays. */
  private menuRow(words: string, run: (() => void) | null, part: string): HTMLElement {
    return h('button', { class: 'dash-menu-row', type: 'button', dataset: { part }, attrs: { role: 'menuitem', ...(run ? {} : { 'aria-disabled': 'true' }) }, on: { click: () => (run ? (this.closeMenu(true), run()) : undefined) } }, words);
  }

  private openMenu(from: HTMLElement, focus = true): void {
    this.closeMenu();
    const view = this.view;
    const { undo, redo } = this.undoSays();
    const locked = view?.board.locked ?? false;
    const menu = h(
      'div',
      { class: 'dash-menu', attrs: { role: 'menu', 'aria-label': 'Board' } },
      this.menuRow(undo ? `Undo ${undo}` : 'Undo', undo ? () => this.undoLayout() : null, 'undo'),
      this.menuRow(redo ? `Redo ${redo}` : 'Redo', redo ? () => this.redoLayout() : null, 'redo'),
      h('div', { class: 'dash-menu-sep', attrs: { role: 'separator' } }),
      this.menuRow(locked ? 'Unlock Layout' : 'Lock Layout', () => this.setLocked(!locked), 'lock'),
      h('div', { class: 'dash-menu-sep', attrs: { role: 'separator' } }),
      this.menuRow('Save Board…', () => this.openSaveBoard(from), 'save-board-menu'),
      this.menuRow('Activity', () => this.setActivity(true), 'activity'),
    );
    this.head.append(menu);
    this.holdMenu(menu, from);
    if (focus) menu.querySelector<HTMLElement>('.dash-menu-row:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }

  /** ⋯ › Lock Layout: moving and sizing are off (the edges and the grab go) until it is unlocked; kept by main. */
  private setLocked(on: boolean): void {
    const view = this.view;
    if (!view) return;
    view.board.locked = on;
    this.sigs.clear();
    this.draw();
    this.drawHead();
    this.say(on ? 'The layout is locked' : 'The layout is unlocked');
    void api.invoke('dashboard:lock', { on }).catch(this.deps.report);
  }

  /** A menu is up (the ⋯ menu, a part's menu or the catalogue): a press outside it, or Escape, puts it away. */
  private holdMenu(menu: HTMLElement, from: HTMLElement): void {
    this.menu = menu;
    this.menuFrom = from;
    if (from instanceof HTMLButtonElement) from.setAttribute('aria-expanded', 'true');
    const outside = (event: PointerEvent): void => {
      if (menu.contains(event.target as Node) || from.contains(event.target as Node)) return;
      if (this.menu === menu) this.closeMenu();
    };
    document.addEventListener('pointerdown', outside, true);
    this.menuOff = () => document.removeEventListener('pointerdown', outside, true);
  }

  /** Puts the menu away; `back`: the keyboard goes back to what opened it. */
  private closeMenu(back = false): void {
    const onClose = this.menuOnClose;
    this.menuOnClose = null;
    onClose?.();
    this.menuOff?.();
    this.menuOff = null;
    if (this.gallery && this.menu === this.gallery.el) this.gallery = null;
    this.menu?.remove();
    this.menu = null;
    const from = this.menuFrom;
    this.menuFrom = null;
    if (from instanceof HTMLButtonElement) from.setAttribute('aria-expanded', 'false');
    if (back && from?.isConnected) from.focus({ preventScroll: true });
  }

  /** Puts a menu at the pointer, in the page (it scrolls with the board), turned in where the page ends. */
  private atPointer(menu: HTMLElement, clientX: number, clientY: number): void {
    menu.classList.add('at-point');
    this.el.append(menu);
    const page = this.el.getBoundingClientRect();
    const left = Math.min(clientX - page.left, this.el.clientWidth - menu.offsetWidth - 8);
    const below = page.bottom - clientY >= menu.offsetHeight + 8;
    const top = (below ? clientY - page.top : clientY - page.top - menu.offsetHeight) + this.el.scrollTop;
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(this.el.scrollTop + 8, top)}px`;
  }

  // ----- a double-click or a right-click on the empty board, a right-click on a part ---------------------------------------

  /** The cell under this point of the board: a part added there stands on it (what it would cover moves down). */
  private cellAt(clientX: number, clientY: number): At {
    const m = this.metrics();
    const board = this.board.getBoundingClientRect();
    const col = Math.max(0, Math.min(this.columns - 1, Math.floor((clientX - board.left) / m.u)));
    const row = Math.max(0, Math.min(ROWS_MAX - 1, Math.floor((clientY - board.top) / (m.uh * ROW_UNITS))));
    return { col, row, columns: this.columns };
  }

  /** A double-click on the empty board: the catalogue opens there, and what is chosen stands on that cell. */
  private onEmpty(event: MouseEvent): void {
    if (event.target !== this.board || this.release) return;
    event.preventDefault();
    this.toggleAdd(this.board, { at: this.cellAt(event.clientX, event.clientY), clientX: event.clientX, clientY: event.clientY });
  }

  /**
   * A right-click: on the empty board the catalogue (as a double-click); on a part its menu (Edit Widget, its sizes,
   * Refresh Now, Remove; the Launcher its sizes); a field keeps its own, and so does a part of a face that opened a menu
   * of its own (a to-do's row: it prevented the default first).
   */
  private onContext(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (this.release || event.defaultPrevented || editable(target)) return;
    if (target === this.board) {
      this.onEmpty(event);
      return;
    }
    const el = target.closest<HTMLElement>('.dash-board > .wg[data-widget]');
    const id = el?.dataset['widget'];
    const view = this.view;
    if (!el || !id || !view?.board.order.includes(id)) return;
    event.preventDefault();
    this.closeMenu();
    const widget = id !== LAUNCHER_ID;
    const now = sizeOfPart(view.board, id);
    const locked = view.board.locked;
    const sizes = SIZE_ORDER.filter((size) => sizesOf(view.board, id).includes(size)).map((size) =>
      h('button', { class: 'dash-menu-row dash-size-row', type: 'button', dataset: { part: `size-${size}` }, attrs: { role: 'menuitemradio', 'aria-checked': String(size === now), ...(locked ? { 'aria-disabled': 'true' } : {}) }, on: { click: () => (locked ? undefined : (this.closeMenu(true), this.setSize(id, size))) } }, h('span', {}, SIZE_NAMES[size]), h('em', {}, spanWords(size)), size === now ? icon('check', 13) : h('i', { class: 'ds-choice-room' })),
    );
    const menu = h(
      'div',
      { class: 'dash-menu', attrs: { role: 'menu', 'aria-label': this.titleOf(id) } },
      widget ? this.menuRow('Edit Widget', () => this.turn(id), 'edit') : null,
      widget ? h('div', { class: 'dash-menu-sep', attrs: { role: 'separator' } }) : null,
      ...sizes,
      widget ? h('div', { class: 'dash-menu-sep', attrs: { role: 'separator' } }) : null,
      widget ? this.menuRow('Refresh Now', view.states[id]?.ask ? null : () => this.call('dashboard:refresh', { id }), 'refresh') : null,
      widget ? this.menuRow('Remove', () => this.remove(id), 'remove') : null,
    );
    this.atPointer(menu, event.clientX, event.clientY);
    this.holdMenu(menu, el);
    menu.querySelector<HTMLElement>('.dash-menu-row:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }

  // ----- adding: Mozel's own widgets, your own, and new ones, from + in the head or at a spot of the board -----------

  /**
   * +, or a double-click on an empty cell (then aimed at that cell): Add, the one place to add from. A second press on +
   * puts it away.
   */
  private toggleAdd(from: HTMLElement, spot?: BoardSpot): void {
    if (this.menu && this.menuFrom === from && !spot) {
      this.closeMenu();
      return;
    }
    this.openAdd(from, spot);
  }

  /** The first free place for a part of this size, reading the board from the top left: where a press in Add puts it. */
  private firstFree(size: Size): At {
    const cells = this.cellsOf(this.layoutNow());
    const span = this.spanOf(size);
    for (let row = 0; row < ROWS_MAX; row += 1) for (let col = 0; col + span.cols <= this.columns; col += 1) if (isFree(cells, { col, row }, span, this.columns)) return { col, row, columns: this.columns };
    return { col: 0, row: 0, columns: this.columns };
  }

  /** ⋯ › Save Board…: the board as it stands, kept under a name, to apply again from Add › Boards. */
  private openSaveBoard(from: HTMLElement): void {
    this.closeMenu();
    const field = h('input', { class: 'dgl-field', type: 'text', dataset: { part: 'save-name' }, attrs: { 'aria-label': 'Name for this board', maxlength: '40', spellcheck: 'false', placeholder: 'My dashboard' } });
    const said = h('p', { class: 'dgl-said', attrs: { role: 'status' } });
    const save = (): void => {
      const name = field.value.trim() || 'My dashboard';
      void api.invoke('dashboard:save-board', { name }).then(
        () => {
          if (this.menu === card) this.closeMenu(true);
          this.toast(`Saved “${name}” in Add › Boards`, false);
          this.say(`Saved “${name}” in Add, Boards`);
        },
        (error: unknown) => (said.textContent = errorWords(error)),
      );
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        save();
      }
    });
    const card = h(
      'div',
      { class: 'dash-save', attrs: { role: 'dialog', 'aria-label': 'Save Board' } },
      h('h2', { class: 'dmk-head' }, 'Save Board'),
      field,
      said,
      h('div', { class: 'dash-save-acts' }, h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => this.closeMenu(true) } }, 'Cancel'), h('button', { class: 'btn sm primary', type: 'button', dataset: { part: 'save-board' }, on: { click: save } }, 'Save')),
    );
    this.placeMenu(card, from);
    this.holdMenu(card, from);
    field.focus({ preventScroll: true });
  }

  /** A menu or a card from + (under it, turned in at the head's right) or at a spot of the board. */
  private placeMenu(el: HTMLElement, from: HTMLElement, spot?: { clientX: number; clientY: number }): void {
    if (spot) this.atPointer(el, spot.clientX, spot.clientY);
    else {
      // Its place is set before it enters the page: without one it would stand at the head's start (some 600 px to the
      // left of where it goes) for a frame.
      el.style.right = `${this.head.getBoundingClientRect().right - from.getBoundingClientRect().right}px`;
      this.head.append(el);
    }
  }

  /**
   * A maker card, where the catalogue was: a Note (a title, the words), Links (a title, a line per link) or New
   * Widget… (what it should show, in words; a kind; a size), each with its sizes and one button. A Note and Links go on
   * the board at once; New Widget… asks the AI chosen for dashboard widgets, through its host, and says so while it
   * waits; an error is shown in the card, and nothing is added then. Escape puts the card away.
   */
  private openMaker(maker: Maker, from: HTMLElement, spot?: BoardSpot, entry = 't-stocks'): void {
    if (maker === 'stocks') {
      this.openStocks(from, spot, entry);
      return;
    }
    const byKey = keyboardDriven();
    this.closeMenu();
    const at = spot?.at;
    const form = maker === 'note' ? 'text' : 'list';
    let template: Template = 'any';
    let size: Size = maker === 'note' ? 'M' : maker === 'links' ? 'M' : 'M';
    const offered = (): readonly Size[] => {
      const kind = template;
      if (maker !== 'make') return SIZE_ORDER.filter((one) => SIZES_OF[form].includes(one));
      return kind === 'any' ? SIZE_ORDER : SIZE_ORDER.filter((one) => SIZES_OF[TEMPLATE_OF[kind].form].includes(one));
    };
    const said = h('p', { class: 'dmk-said', attrs: { role: 'status' } });
    const field = (label: string, el: HTMLElement): HTMLElement => h('label', { class: 'dmk-row' }, h('span', { class: 'dmk-label' }, label), el);
    const title = h('input', { class: 'dmk-field dmk-title', type: 'text', attrs: { maxlength: '60', spellcheck: 'false', placeholder: maker === 'note' ? 'Note' : 'Links' } });
    const text = h('textarea', { class: 'dmk-field dmk-text', attrs: { rows: maker === 'make' ? '3' : '5', maxlength: String(maker === 'make' ? 600 : NOTE_MAX), spellcheck: maker === 'links' ? 'false' : 'true', placeholder: maker === 'make' ? 'The newest releases of my projects on GitHub' : maker === 'links' ? 'Docs https://example.org/docs\nhttps://example.org/status' : 'What to keep in sight' } });
    const chipRow = (label: string, part: string): HTMLElement => h('div', { class: 'dmk-row', attrs: { role: 'group', 'aria-label': label } }, h('span', { class: 'dmk-label' }, label), h('div', { class: 'dmk-chips', dataset: { part } }));
    const sizesRow = chipRow('Size', 'dmk-sizes');
    const kindsRow = maker === 'make' ? chipRow('Kind', 'dmk-kinds') : null;
    // The chips are made once and marked in place, so that the one pressed keeps the keyboard; sizes a kind is not
    // offered are hidden, not taken out.
    // Each size with the cells it takes; each kind a picture of it, drawn by the board's renderer with sample values.
    const sizeChips = SIZE_ORDER.map((one) => h('button', { class: 'fchip back-chip dmk-size', type: 'button', title: `${SIZE_NAMES[one]}: ${spanWords(one)}`, dataset: { part: `dmk-size-${one}` }, on: { click: () => ((size = one), drawChips()) } }, sizeGlyph(one), h('span', {}, SIZE_NAMES[one])));
    const kindChips =
      maker === 'make'
        ? TEMPLATES.map((one) =>
            h(
              'button',
              { class: 'dmk-kind', type: 'button', title: one === 'any' ? 'Your AI chooses how to show it' : TEMPLATE_OF[one].for, dataset: { part: `dmk-kind-${one}` }, on: { click: () => ((template = one), drawChips()) } },
              one === 'any' ? h('div', { class: 'dmk-kind-any', attrs: { 'aria-hidden': 'true' } }, 'Your AI’s choice') : miniature(kindSpec(TEMPLATE_SAYS[one], TEMPLATE_OF[one].shape, TEMPLATE_OF[one].form, 'M'), 'M', this.style, { width: 96, height: 52 }).el,
              h('span', { class: 'dmk-kind-name' }, TEMPLATE_SAYS[one]),
            ),
          )
        : [];
    // The kind chosen at the size chosen, as it would stand, with sample values; with Any, the room it takes.
    const sample = maker === 'make' ? h('div', { class: 'dmk-sample', dataset: { part: 'dmk-sample' } }) : null;
    sizesRow.querySelector('.dmk-chips')!.append(...sizeChips);
    kindsRow?.querySelector('.dmk-chips')!.append(...kindChips);
    const drawChips = (): void => {
      const sizes = offered();
      if (!sizes.includes(size)) size = sizes.includes('M') ? 'M' : sizes[0]!;
      SIZE_ORDER.forEach((one, i) => {
        const chip = sizeChips[i]!;
        chip.hidden = !sizes.includes(one);
        chip.classList.toggle('on', one === size);
        chip.setAttribute('aria-pressed', String(one === size));
      });
      TEMPLATES.forEach((one, i) => {
        const chip = kindChips[i];
        if (!chip) return;
        chip.classList.toggle('on', one === template);
        chip.setAttribute('aria-pressed', String(one === template));
      });
      if (sample) {
        const room = { width: 300, height: 132 };
        if (template === 'any') {
          const box = boxOf(size);
          const zoom = Math.min(1, room.width / box.w, room.height / box.h);
          const any = h('div', { class: 'dmk-sample-any' }, `${SIZE_NAMES[size]}: your AI chooses the kind`);
          any.style.width = `${Math.round(box.w * zoom)}px`;
          any.style.height = `${Math.round(box.h * zoom)}px`;
          sample.replaceChildren(any);
        } else {
          const kind = TEMPLATE_OF[template];
          sample.replaceChildren(miniature(kindSpec(TEMPLATE_SAYS[template], kind.shape, kind.form, size), size, this.style, room).el, h('span', { class: 'dmk-sample-says' }, `${TEMPLATE_SAYS[template]}, ${SIZE_NAMES[size]}, with sample values`));
        }
      }
    };
    drawChips();
    const go = h('button', { class: 'btn sm primary dmk-go', type: 'button', dataset: { part: 'dmk-go' } }, maker === 'make' ? 'Make Widget' : 'Add to Board');
    const cancel = h('button', { class: 'btn sm ghost dmk-cancel', type: 'button', on: { click: () => this.closeMenu(true) } }, 'Cancel');
    const heading = maker === 'make' ? 'New Widget' : maker === 'note' ? 'New Note' : 'New Links';
    const acts = h('div', { class: 'dmk-acts' }, cancel, go);
    // New Widget… has two steps: the words, then what the AI proposes, drawn as it will stand, before it is added.
    const fields = h(
      'div',
      { class: 'dmk-form' },
      maker === 'make' ? field('What should it show?', text) : field('Title', title),
      maker === 'make' ? null : field(maker === 'note' ? 'Words' : 'Links, a line each', text),
      kindsRow,
      sizesRow,
      sample,
      maker === 'make' ? h('p', { class: 'dmk-hint' }, 'Made by Mozel’s own AI for dashboard widgets (Settings › Agents), through its host. You see it before it is added; it reads only what you allow on its face.') : null,
    );
    const review = h('div', { class: 'dmk-review', hidden: true });
    const card = h('div', { class: 'dash-maker', dataset: { maker }, attrs: { role: 'dialog', 'aria-label': heading } }, h('h2', { class: 'dmk-head' }, heading), fields, review, said, acts);
    // The proposal shown now: dropped in main if the card goes without Add (Cancel, Escape, a press outside it).
    let proposed: string | null = null;
    const drop = (): void => {
      if (proposed) void api.invoke('dashboard:discard', { id: proposed }).catch(() => undefined);
      proposed = null;
    };
    this.menuOnClose = drop;
    /** Back to the words, as they were typed: the proposal is dropped. */
    const changeWords = (): void => {
      drop();
      review.hidden = true;
      review.replaceChildren();
      fields.hidden = false;
      card.classList.remove('reviewing');
      said.textContent = '';
      acts.replaceChildren(cancel, go);
      go.disabled = false;
      text.focus({ preventScroll: true });
    };
    const showProposal = (proposal: WidgetProposal): void => {
      proposed = proposal.spec.id;
      fields.hidden = true;
      review.hidden = false;
      card.classList.add('reviewing');
      card.removeAttribute('aria-busy');
      said.textContent = '';
      review.replaceChildren(...this.proposalRows(proposal));
      const add = h('button', { class: 'btn sm primary dmk-add', type: 'button', dataset: { part: 'dmk-add' } }, 'Add to Board');
      const again = h('button', { class: 'btn sm ghost dmk-again', type: 'button', dataset: { part: 'dmk-again' }, on: { click: changeWords } }, 'Change Words');
      acts.replaceChildren(cancel, again, add);
      add.addEventListener('click', () => {
        const id = proposed;
        if (!id) return;
        add.disabled = true;
        const motion = !keyboardDriven();
        void api.invoke('dashboard:adopt', { id, ...(at ? { at } : {}) }).then(
          ({ id: made }) => {
            proposed = null;
            if (this.menu === card) this.closeMenu();
            this.record({ says: 'Add', at: Date.now(), kind: 'add', id: made });
            this.greetSoon(made, motion);
          },
          (error: unknown) => {
            add.disabled = false;
            said.textContent = errorWords(error);
          },
        );
      });
      // The preview is laid out now: its rows fitted to its box, and the card kept in the page where it opened.
      const face = review.querySelector<HTMLElement>('.dmk-part > .wg-face');
      if (face) fitRows(face);
      if (spot) this.atPointer(card, spot.clientX, spot.clientY);
      add.focus({ preventScroll: true });
      this.say(`Proposed: ${proposal.spec.title}. Add to Board, Change Words or Cancel.`);
    };
    const submit = (): void => {
      said.textContent = '';
      if (maker === 'make') {
        const words = text.value.trim();
        if (words.length < 3) {
          said.textContent = 'Say in a few words what it should show';
          text.focus();
          return;
        }
        go.disabled = true;
        card.setAttribute('aria-busy', 'true');
        said.textContent = 'Asking the AI for a widget… this can take a minute';
        void api.invoke('dashboard:propose', { words, size, template }).then(
          (proposal) => {
            if (this.menu !== card) {
              // The card went while the AI answered: nothing is shown, and nothing is kept.
              void api.invoke('dashboard:discard', { id: proposal.spec.id }).catch(() => undefined);
              return;
            }
            showProposal(proposal);
          },
          (error: unknown) => {
            go.disabled = false;
            card.removeAttribute('aria-busy');
            said.textContent = errorWords(error);
          },
        );
        return;
      }
      const motion = !keyboardDriven();
      let request: InvokeRequest<'dashboard:create'>;
      if (maker === 'note') request = { kind: 'note', title: title.value.trim() || 'Note', size, text: text.value, ...(at ? { at } : {}) };
      else {
        const { links, skipped } = linksFromLines(text.value);
        if (skipped > 0 || links.length === 0) {
          said.textContent = links.length === 0 && skipped === 0 ? 'Write a link a line: a title, then its https address' : `${skipped === 1 ? 'A line is' : `${skipped} lines are`} not a title and an https address${links.length >= LINKS_MAX ? `, or past the ${LINKS_MAX} a widget holds` : ''}`;
          text.focus();
          return;
        }
        request = { kind: 'links', title: title.value.trim() || 'Links', size, links, ...(at ? { at } : {}) };
      }
      go.disabled = true;
      void api.invoke('dashboard:create', request).then(
        ({ id }) => {
          if (this.menu === card) this.closeMenu();
          this.record({ says: 'Add', at: Date.now(), kind: 'add', id });
          this.greetSoon(id, motion);
        },
        (error: unknown) => {
          go.disabled = false;
          said.textContent = errorWords(error);
        },
      );
    };
    go.addEventListener('click', submit);
    // Return in the title adds; ⌘Return adds from the words (Return there is a new line, or the description's end).
    title.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    });
    text.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && (withMod(event) || maker === 'make') && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    this.placeMenu(card, from, spot);
    this.holdMenu(card, from);
    (maker === 'make' ? text : title).focus({ preventScroll: true });
    if (!byKey) card.animate(prefersReducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.fast, easing: EASE_OUT });
  }

  /**
   * What New Widget… proposes, before it is added: the widget drawn by the board's own renderer at the size it will
   * stand at (made smaller only when the card is narrower), with what it read just now or made-up values in its shape
   * (marked Sample); then its plan in four rows (what it shows, what it reads from where, how often, who made it) and,
   * if it waits for permission, the Allow it will ask for on its face. The preview presses nothing.
   */
  private proposalRows(proposal: WidgetProposal): HTMLElement[] {
    const { spec } = proposal;
    const now = Date.now();
    const size = spec.layout.size;
    const span = this.spanOf(size);
    const m = this.metrics();
    const w = Math.max(160, span.cols * m.u - m.gx);
    const ht = Math.max(96, span.rows * m.uh * ROW_UNITS - m.gy);
    const state: WidgetState = { id: spec.id, data: proposal.data, at: now, reading: false, error: null, why: null, ask: null, notes: [], access: null, wrote: null };
    const none = (): void => undefined;
    const face = h('div', { class: 'wg-face' }, h('div', { class: 'wh' }, titleSign(this.style, spec, state, now), h('h3', { class: 'wt' }, spec.title)), faceBody(spec, state, size, now, { open: none, retry: none, approve: none }, rowsFewer(this.style)));
    const part = h('section', { class: `wg size-${size} form-${spec.view.form}${spec.view.mode ? ` mode-${spec.view.mode}` : ''} dmk-part`, attrs: { 'aria-hidden': 'true' } }, face);
    part.inert = true;
    // The card is at most 520 pt wide (its padding inside): a wider widget is drawn whole and made smaller.
    const room = 492;
    const scale = Math.min(1, room / w);
    part.style.width = `${w}px`;
    part.style.height = `${ht}px`;
    if (scale < 1) part.style.transform = `scale(${scale.toFixed(4)})`;
    const stage = h('div', { class: 'dmk-stage' }, part, h('span', { class: `dmk-tag${proposal.sample ? ' sample' : ''}` }, proposal.sample ? 'Sample values' : 'Read just now'));
    stage.style.height = `${Math.ceil(ht * scale)}px`;
    stage.style.width = `${Math.ceil(w * scale)}px`;
    const row = (label: string, words: string): HTMLElement => h('div', { class: 'dmk-plan-row' }, h('dt', {}, label), h('dd', {}, words));
    const plan = h(
      'dl',
      { class: 'dmk-plan', attrs: { 'aria-label': `What “${spec.title}” is` } },
      row('Shows', `${spec.title}: ${typeOfForm(spec.view.form)}, ${SIZE_NAMES[size]}`),
      row('Reads', readsOf(spec, this.view?.agenda?.backend === 'own').join(' · ') || 'Nothing'),
      row('Refresh', refreshWords(spec)),
      row('Made by', proposal.by),
    );
    const out: HTMLElement[] = [stage, plan];
    if (proposal.ask) out.push(h('p', { class: 'dmk-ask' }, icon('shield', 13), h('span', {}, `Before it reads, it asks on its face: ${proposal.ask.says}`)));
    if (proposal.error) out.push(h('p', { class: 'dmk-hint' }, `It could not be read for the preview (${proposal.error}): sample values are shown.`));
    else if (proposal.sample && !proposal.ask) out.push(h('p', { class: 'dmk-hint' }, 'It reads once it is on the board.'));
    for (const note of proposal.notes) out.push(h('p', { class: 'dmk-hint' }, note));
    return out;
  }

  // ----- the gallery and the stock prices ---------------------------------------------------------------------------------

  /**
   * Add, over the board under the head: its three tabs, the one last seen first; aimed at a cell when it was opened on
   * one (a press then adds there), else a press adds to the first free place. A press outside it or Escape puts it away;
   * by a press it comes in as a menu does, by a key at once.
   */
  private openAdd(from: HTMLElement, spot?: BoardSpot): void {
    const byKey = keyboardDriven();
    this.closeMenu();
    const view = this.view;
    if (!view?.gallery) return;
    const at = spot?.at;
    const sizeOf = (id: string): Size => view.gallery?.widgets.find((one) => one.id === id)?.size ?? 'M';
    const where = (id: string): At => at ?? this.firstFree(sizeOf(id));
    const panel = new AddPanel(
      {
        apply: (id, name) => this.applyPreset(id, name),
        add: (id) => this.addEntry(id, where(id)),
        addStocks: (id) => (id.startsWith('c-u-') ? this.addEntry(id, where(id)) : this.openStocks(from, spot, id)),
        pick: (id, event) => this.pickFromGallery(id, event),
        show: (id) => {
          this.closeMenu();
          this.showThere(id);
        },
        make: (kind) => this.openMaker(kind, from, spot),
        remove: (id, name, mine) => this.removePreset(id, name, mine),
        showHidden: () => this.call('dashboard:gallery-show-hidden', undefined),
        close: () => this.closeMenu(true),
        shelf: (shelf) => (this.shelf = shelf),
      },
      this.shelf,
      { style: this.style, states: view.states, aim: at ? `column ${at.col + 1}, row ${at.row + 1}` : null },
    );
    this.gallery = panel;
    panel.update(view.gallery);
    this.el.append(panel.el);
    panel.el.style.top = `${this.el.scrollTop + 44}px`;
    this.holdMenu(panel.el, from);
    if (from instanceof HTMLButtonElement) from.setAttribute('aria-expanded', 'true');
    panel.el.querySelector<HTMLElement>('.dgl-tab.on')?.focus({ preventScroll: true });
    if (!byKey) panel.el.animate(prefersReducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.98)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.base, easing: EASE_OUT });
  }

  /**
   * A dashboard preset in place of the board (main keeps the board before as "Your last board"): the layout's history
   * begins again from it, and the line under the board offers Undo, which puts the board before back.
   */
  private applyPreset(id: string, name: string): void {
    this.closeMenu();
    this.turned = null;
    this.glideNext = null;
    void api.invoke('dashboard:apply', { id }).then(({ name: applied }) => {
      this.done.length = 0;
      this.undone.length = 0;
      this.record({ says: id === LAST_BOARD ? 'Put Back' : `Apply ${name}`, at: Date.now(), kind: 'board' });
      this.toast(id === LAST_BOARD ? 'Your last board is back' : `“${applied}” is your board now`, true);
      this.toastEl?.querySelector<HTMLElement>('.dash-toast-undo')?.focus({ preventScroll: true });
      this.say(id === LAST_BOARD ? 'Your last board is back' : `${applied} applied. Undo puts your board back.`);
    }, this.deps.report);
  }

  /** Mozel's preset hidden, or the user's own deleted: one step to undo, offered in the line under the board. */
  private removePreset(id: string, name: string, mine: boolean): void {
    void api.invoke('dashboard:gallery-remove', { id }).then(() => {
      this.record({ says: mine ? 'Delete' : 'Hide', at: Date.now(), kind: 'gallery', id });
      this.toast(mine ? `Deleted “${name}”` : `Hid “${name}”`, true);
      this.say(mine ? `${name} deleted` : `${name} hidden`);
    }, this.deps.report);
  }

  /** A catalogue widget on the board: at a spot of the board, or the end. One step to undo. */
  private addEntry(entry: string, at?: At): void {
    const motion = !keyboardDriven();
    this.closeMenu();
    void api.invoke('dashboard:add-entry', { entry, ...(at ? { at } : {}) }).then(({ id }) => {
      this.record({ says: 'Add', at: Date.now(), kind: 'add', id });
      this.greetSoon(id, motion);
    }, this.deps.report);
  }

  /** The back's Save to Widgets: the widget as it is now, an entry of the user's own in Add › Widgets. */
  private saveToGallery(id: string): void {
    const title = this.titleOf(id);
    void api.invoke('dashboard:save-widget', { id }).then(
      () => {
        this.tellBack(id, 'Saved to Widgets');
        this.say(`${title} saved to Add › Widgets`);
      },
      (error: unknown) => this.tellBack(id, errorWords(error)),
    );
  }

  /** The paces a ticker is offered: never under its floor (fifteen minutes, a run of the AI each), up to a day, and By Hand. */
  private quotePaces(): Every[] {
    return EVERY_ORDER.filter((every) => every !== 'live' && (every === 'manual' || EVERY_MS[every] >= QUOTES_FLOOR));
  }

  /**
   * Stocks… (+, or a ticker's card in the Gallery): a title, the symbols (commas or spaces between), how often (fifteen
   * minutes to a day, or by hand), a size. The prices are looked up by the user's AI (the line under the symbols says so).
   * Add to Board puts it on the board; nothing is sent until the user allows it on the widget's face.
   */
  private openStocks(from: HTMLElement, spot: BoardSpot | undefined, entry: string): void {
    const byKey = keyboardDriven();
    this.closeMenu();
    const at = spot?.at;
    const base = CATALOG.find((one) => one.id === entry) ?? CATALOG.find((one) => one.id === 't-stocks')!;
    const source = base.spec.sources[0]!;
    let every: Every = base.spec.refresh.every;
    let size: Size = base.spec.layout.size;
    const said = h('p', { class: 'dmk-said', attrs: { role: 'status' } });
    const field = (label: string, el: HTMLElement): HTMLElement => h('label', { class: 'dmk-row' }, h('span', { class: 'dmk-label' }, label), el);
    const title = h('input', { class: 'dmk-field dmk-title', type: 'text', attrs: { maxlength: '60', spellcheck: 'false', placeholder: base.spec.title } });
    const symbols = h('input', { class: 'dmk-field dmk-symbols', type: 'text', dataset: { part: 'dmk-symbols' }, attrs: { spellcheck: 'false', autocapitalize: 'characters', placeholder: 'AAPL, MSFT, 7203.JP, ^SPX' } });
    symbols.value = source.kind === 'quotes' ? source.symbols.join(', ') : '';
    const chipRow = (label: string, part: string): HTMLElement => h('div', { class: 'dmk-row', attrs: { role: 'group', 'aria-label': label } }, h('span', { class: 'dmk-label' }, label), h('div', { class: 'dmk-chips', dataset: { part } }));
    const paceRow = chipRow('Refresh', 'dmk-paces');
    const sizesRow = chipRow('Size', 'dmk-sizes');
    const hint = h('p', { class: 'dmk-hint dmk-where' });
    const paceChips = EVERY_ORDER.filter((one) => one !== 'live').map((one) => h('button', { class: 'fchip back-chip', type: 'button', dataset: { part: `dmk-every-${one}` }, on: { click: () => ((every = one), draw()) } }, EVERY_SAYS[one]));
    const sizeChips = SIZE_ORDER.filter((one) => SIZES_OF.sparkline.includes(one)).map((one) => h('button', { class: 'fchip back-chip', type: 'button', title: `${SIZE_NAMES[one]}: ${spanWords(one)}`, dataset: { part: `dmk-size-${one}` }, on: { click: () => ((size = one), draw()) } }, SIZE_NAMES[one]));
    paceRow.querySelector('.dmk-chips')!.append(...paceChips);
    sizesRow.querySelector('.dmk-chips')!.append(...sizeChips);
    hint.textContent = 'Your AI for dashboard widgets (Settings › Agents) looks the prices up through its host: one run each refresh, every 15 minutes at most. Mozel itself asks no quote service.';
    const draw = (): void => {
      const paces = this.quotePaces();
      if (!paces.includes(every)) every = '1h';
      const mark = (chip: HTMLElement, on: boolean): void => {
        chip.classList.toggle('on', on);
        chip.setAttribute('aria-pressed', String(on));
      };
      EVERY_ORDER.filter((one) => one !== 'live').forEach((one, i) => {
        paceChips[i]!.hidden = !paces.includes(one);
        mark(paceChips[i]!, one === every);
      });
      SIZE_ORDER.filter((one) => SIZES_OF.sparkline.includes(one)).forEach((one, i) => mark(sizeChips[i]!, one === size));
    };
    draw();
    const go = h('button', { class: 'btn sm primary dmk-go', type: 'button', dataset: { part: 'dmk-go' } }, 'Add to Board');
    const cancel = h('button', { class: 'btn sm ghost dmk-cancel', type: 'button', on: { click: () => this.closeMenu(true) } }, 'Cancel');
    const card = h('div', { class: 'dash-maker', dataset: { maker: 'stocks' }, attrs: { role: 'dialog', 'aria-label': 'New Stocks' } }, h('h2', { class: 'dmk-head' }, 'New Stocks'), field('Title', title), field('Symbols', symbols), hint, paceRow, sizesRow, said, h('div', { class: 'dmk-acts' }, cancel, go));
    const submit = (): void => {
      const { symbols: list, skipped } = symbolsFrom(symbols.value);
      if (list.length === 0 || skipped.length > 0) {
        said.textContent = list.length === 0 ? 'Write one symbol or more: AAPL, 7203.JP, ^SPX' : `Not a symbol, or past the ${QUOTES_MAX} a widget shows: ${skipped.slice(0, 3).join(', ')}`;
        symbols.focus();
        return;
      }
      go.disabled = true;
      const motion = !keyboardDriven();
      void api.invoke('dashboard:add-entry', { entry: base.id, symbols: list, every, size, ...(title.value.trim() ? { title: title.value.trim() } : {}), ...(at ? { at } : {}) }).then(
        ({ id }) => {
          if (this.menu === card) this.closeMenu();
          this.record({ says: 'Add', at: Date.now(), kind: 'add', id });
          this.greetSoon(id, motion);
        },
        (error: unknown) => {
          go.disabled = false;
          said.textContent = errorWords(error);
        },
      );
    };
    go.addEventListener('click', submit);
    for (const input of [title, symbols])
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          submit();
        }
      });
    this.placeMenu(card, from, spot);
    this.holdMenu(card, from);
    symbols.focus({ preventScroll: true });
    if (!byKey) card.animate(prefersReducedMotion() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.fast, easing: EASE_OUT });
  }

  /** A ticker's back: its symbols (Save keeps them). Who looks the prices up (the user's AI) is in its reads line. */
  private quoteRows(spec: WidgetSpec): HTMLElement[] {
    const source = spec.sources[0];
    if (source?.kind !== 'quotes') return [];
    const field = h('input', { class: 'back-field back-symbols', type: 'text', dataset: { part: 'symbols' }, attrs: { 'aria-label': 'Symbols', spellcheck: 'false', autocapitalize: 'characters' } });
    field.value = source.symbols.join(', ');
    const save = (): void => {
      const { symbols, skipped } = symbolsFrom(field.value);
      if (symbols.length === 0 || skipped.length > 0) {
        this.tellBack(spec.id, symbols.length === 0 ? 'Write one symbol or more' : `Not a symbol: ${skipped.slice(0, 3).join(', ')}`);
        return;
      }
      void api.invoke('dashboard:set-quotes', { id: spec.id, symbols }).then(() => this.tellBack(spec.id, 'Saved'), (error: unknown) => this.tellBack(spec.id, errorWords(error)));
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        save();
      }
    });
    return [
      h('div', { class: 'back-row back-edit' }, h('span', { class: 'back-label' }, 'Symbols'), h('div', { class: 'back-symbols-row' }, field, h('button', { class: 'btn sm back-symbols-save', type: 'button', dataset: { part: 'symbols-save' }, on: { click: save } }, 'Save'))),
    ];
  }

  /** A widget made in a card: greeted when it is drawn (it may be drawn already, if main's update came before the answer). */
  private greetSoon(id: string, motion: boolean): void {
    const el = this.parts.get(id);
    if (el) this.greet(el, motion);
    else {
      this.adding = { id, motion };
      this.glideNext = motion;
    }
  }

  /** The widget just added is drawn: into sight, the keyboard on its ⋯, and said. */
  private greet(el: HTMLElement, motion: boolean): void {
    const less = prefersReducedMotion();
    if (motion) el.animate(less ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: less ? DURATION.fast : DURATION.base, easing: EASE_OUT });
    el.scrollIntoView({ block: 'nearest', behavior: motion && !less ? 'smooth' : 'auto' });
    el.querySelector<HTMLElement>('.wg-more')?.focus({ preventScroll: true });
    this.say(`${this.titleOf(el.dataset['widget'] ?? '')} added`);
  }

  // ----- the Activity ----------------------------------------------------------------------------------------------------

  private setActivity(open: boolean): void {
    this.activityOpen = open;
    this.activityEl.hidden = !open;
    this.el.classList.toggle('with-activity', open);
    if (open) void this.loadActivity().then(() => this.activityEl.querySelector<HTMLElement>('.activity-close')?.focus({ preventScroll: true }));
    else this.head.querySelector<HTMLElement>('.dash-more')?.focus({ preventScroll: true });
  }

  private async loadActivity(): Promise<void> {
    let entries: ActivityEntry[];
    try {
      entries = await api.invoke('dashboard:activity');
    } catch (error) {
      this.deps.report(error);
      return;
    }
    const now = Date.now();
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const today = entries.filter((entry) => entry.at >= midnight.getTime());
    const fetches = today.filter((entry) => entry.kind === 'fetch').length;
    const programs = new Map<string, number>();
    for (const entry of today) if (entry.kind === 'read') programs.set(entry.what.split(' ')[0]!, (programs.get(entry.what.split(' ')[0]!) ?? 0) + 1);
    const runs = today.filter((entry) => entry.kind === 'model').length;
    // What the user changed through a widget (a to-do ticked or added): counted apart, never as a read.
    const changes = today.filter((entry) => entry.kind === 'write').length;
    const summary = `Today: ${[`${runs} ${runs === 1 ? 'run' : 'runs'}`, `${fetches} ${fetches === 1 ? 'fetch' : 'fetches'}`, ...[...programs].map(([program, n]) => `${n} ${n === 1 ? 'read' : 'reads'} with ${program}`), ...(changes > 0 ? [`${changes} ${changes === 1 ? 'change' : 'changes'}`] : [])].join(' · ')}`;
    const list = h('ol', { class: 'activity-list' });
    for (const entry of entries.slice(0, 200))
      list.append(
        h(
          'li',
          { class: `activity-row${entry.ok ? '' : ' failed'}` },
          h('span', { class: 'act-what' }, entry.what),
          h('span', { class: 'act-for' }, entry.title),
          h('span', { class: 'act-figs' }, [new Date(entry.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), `${entry.ms} ms`, entry.bytes === null ? '' : entry.bytes >= 1024 ? `${Math.round(entry.bytes / 1024)} KB` : `${entry.bytes} B`, entry.note].filter(Boolean).join(' · ')),
          h('time', { class: 'act-ago', attrs: { datetime: new Date(entry.at).toISOString() } }, agoShort(entry.at, now)),
        ),
      );
    this.activityEl.replaceChildren(
      h('div', { class: 'activity-head' }, h('h2', {}, 'Activity'), h('span', { class: 'spacer' }), h('button', { class: 'iconbtn sm activity-close', type: 'button', title: 'Close the Activity', on: { click: () => this.setActivity(false) } }, icon('x', 12))),
      h('p', { class: 'activity-sum' }, summary),
      entries.length === 0 ? h('p', { class: 'activity-empty' }, 'Nothing was fetched, run or changed yet. Mozel’s own measures stay on this Mac and are not listed.') : list,
    );
  }

  // ----- the to-do and calendar widgets -----------------------------------------------------------------------------------

  /** What a press on a to-do or calendar widget does: each sent to main, which checks the row and writes it. */
  private agendaActions(spec: WidgetSpec, view: DashboardView): AgendaActions | undefined {
    if (!view.agenda || !spec.sources.some((source) => source.kind === 'todos' || source.kind === 'calendar')) return undefined;
    const id = spec.id;
    return {
      backend: view.agenda.backend,
      check: (key, done) => this.call('dashboard:todo-done', { id, key, done }),
      remove: (key, title) => this.removeRow(id, key, title),
      openEvent: (key) => this.call('dashboard:event-open', { id, key }),
      requestAccess: () => this.call('dashboard:request-access', { id }),
      openPrivacy: () => this.call('dashboard:open-privacy', { id }),
      rename: (key, title) => this.call('dashboard:todo-rename', { id, key, title }),
      due: (key, due) => this.call('dashboard:todo-due', { id, key, due }),
      openTodo: (key) => this.call('dashboard:todo-open', { id, key }),
      add: (title, due, list) => {
        const sent = Date.now();
        return api.invoke('dashboard:todo-add', { id, title, due, ...(list ? { list } : {}) }).then(
          // Main says a change that failed on the widget's face; the words go back to a field left empty.
          () => !((this.view?.states[id]?.wrote?.at ?? 0) >= sent),
          (error: unknown) => {
            this.deps.report(error);
            return false;
          },
        );
      },
      addEvent: (title, day, time) => this.call('dashboard:event-add', { id, title, day, time }),
      openLink: (link) => this.deps.open(link),
      lists: view.agenda.lists,
    };
  }

  /** The kept face of a to-do or calendar widget with something to show, updated with what main sent (else null). */
  private agendaFace(spec: WidgetSpec, state: WidgetState, now: number, agenda: AgendaActions | undefined): HTMLElement | null {
    const mode = spec.view.mode;
    if (!agenda || (mode !== 'todo' && mode !== 'agenda') || state.access || state.ask || state.data?.shape !== 'items') {
      this.agendaFaces.delete(spec.id);
      return null;
    }
    let face = this.agendaFaces.get(spec.id);
    if (!face) {
      face = mode === 'todo' ? makeTodoFace() : makeCalendarFace();
      this.agendaFaces.set(spec.id, face);
    }
    face.update({ spec, data: state.data, error: state.error, wrote: state.wrote?.at ?? null, now, agenda });
    return face.el;
  }

  /** A change that failed (its one line, for five minutes), or one just made that can be taken back (Undo, 8 s). */
  private changeLine(id: string, state: WidgetState, now: number): HTMLElement | null {
    const undo = this.undos.get(id);
    if (undo) return h('div', { class: 'wg-undo', attrs: { role: 'status' } }, h('span', { class: 'err-words' }, undo.says), h('button', { class: 'btn sm ghost wg-undo-btn', type: 'button', dataset: { part: 'undo' }, on: { click: () => this.undo(id) } }, 'Undo'));
    const wrote = state.wrote;
    if (!wrote || now - wrote.at > 5 * 60_000) return null;
    return h('div', { class: 'errline wg-wrote', attrs: { role: 'status' } }, icon('alert', 12), h('span', { class: 'err-words', title: wrote.says }, wrote.says));
  }

  /**
   * A row of Mozel's own list or calendar deleted at once, with an Undo for 8 seconds that puts it back as it was (its
   * title and day, and an event's time); the keyboard goes to Undo, where the row's button was.
   */
  private removeRow(id: string, key: string, title: string): void {
    const data = this.view?.states[id]?.data;
    const item = data?.shape === 'items' ? data.items.find((one) => one.key === key) : undefined;
    if (!item) return;
    const start = item.time ? (item.allDay ? null : Date.parse(item.time)) : null;
    const day = item.time ? (/^\d{4}-\d{2}-\d{2}$/.test(item.time) ? item.time : dayOf(Date.parse(item.time))) : null;
    const redo = key.startsWith('oe:')
      ? () => this.call('dashboard:event-add', { id, title: item.title, day: day ?? dayOf(Date.now()), time: start === null ? null : `${String(new Date(start).getHours()).padStart(2, '0')}:${String(new Date(start).getMinutes()).padStart(2, '0')}` })
      : () => this.call('dashboard:todo-add', { id, title: item.title, due: day });
    const was = this.undos.get(id);
    if (was) window.clearTimeout(was.timer);
    const timer = window.setTimeout(() => {
      if (this.undos.get(id)?.timer !== timer) return;
      this.undos.delete(id);
      this.sigs.delete(id);
      if (!this.release) this.draw();
    }, 8_000);
    this.undos.set(id, { says: `Deleted “${title}”`, redo, timer });
    this.call('dashboard:row-delete', { id, key });
    this.sigs.delete(id);
    this.draw();
    this.parts.get(id)?.querySelector<HTMLElement>('.wg-undo-btn')?.focus({ preventScroll: true });
  }

  private undo(id: string): void {
    const undo = this.undos.get(id);
    if (!undo) return;
    window.clearTimeout(undo.timer);
    this.undos.delete(id);
    undo.redo();
    this.sigs.delete(id);
    this.draw();
    this.parts.get(id)?.querySelector<HTMLElement>('.tdf-add-input')?.focus({ preventScroll: true });
  }

  /**
   * The back's rows of a to-do or calendar widget: what it shows (to-dos due by today, within the week, or all; a
   * calendar's view, by its box or named) and which lists or calendars it reads (the Mac's). A new event of Mozel's own
   * is added on its face.
   */
  private agendaRows(spec: WidgetSpec, view: DashboardView): HTMLElement[] {
    const source = spec.sources.find((one): one is Extract<WidgetSpec['sources'][number], { kind: 'todos' | 'calendar' }> => one.kind === 'todos' || one.kind === 'calendar');
    if (!source || !view.agenda) return [];
    const row = (label: string, ...content: Node[]): HTMLElement => h('div', { class: 'back-row' }, h('span', { class: 'back-label' }, label), h('div', { class: 'back-chips' }, ...content));
    const todos = source.kind === 'todos';
    const showChip = (show: InvokeRequest<'dashboard:set-show'>['show'], words: string, title: string): HTMLElement => {
      const on = (spec.view.show ?? (todos ? 'all' : 'auto')) === show;
      return h('button', { class: `fchip back-chip${on ? ' on' : ''}`, type: 'button', title, dataset: { part: `show-${show}` }, attrs: { 'aria-pressed': String(on) }, on: { click: () => this.call('dashboard:set-show', { id: spec.id, show }) } }, words);
    };
    // Auto names the view its box shows now (the face's own measure: the size of its body).
    const body = this.parts.get(spec.id)?.querySelector<HTMLElement>('.wg-face .agf');
    const auto = body ? viewFor(body.clientWidth, body.clientHeight) : null;
    const shows = todos
      ? row('Show', showChip('today', 'Today', 'Overdue and due today'), showChip('week', 'Week', 'Overdue, today and the next seven days'), showChip('all', 'All', 'Every to-do, also later ones and those with no date'))
      : row('View', showChip('auto', 'Auto', `By the widget’s size${auto ? `: now ${auto === 'next' ? 'what comes next' : `the ${auto}`}` : ''}`), showChip('agenda', 'Agenda', 'A row for each event, by day'), showChip('day', 'Day', 'Today’s hours, the events at their times'), showChip('week', 'Week', 'Seven days side by side'));
    if (view.agenda.backend === 'own') return [shows];
    const chosen = todos ? source.lists : source.calendars;
    const choices = todos ? view.agenda.lists : view.agenda.calendars;
    const chip = (words: string, on: boolean, title: string, next: string[], part: string): HTMLElement => h('button', { class: `fchip back-chip${on ? ' on' : ''}`, type: 'button', title, dataset: { part }, attrs: { 'aria-pressed': String(on) }, on: { click: () => this.call('dashboard:set-lists', { id: spec.id, chosen: next }) } }, words);
    const chips = [
      chip('All', chosen.length === 0, todos ? 'Every list in Reminders' : 'Every calendar on this Mac', [], 'lists-all'),
      ...choices.map((list) => {
        const on = chosen.includes(list.id);
        const next = on ? chosen.filter((one) => one !== list.id) : [...chosen, list.id];
        const named = list.account ? `${list.title} · ${list.account}` : list.title;
        return chip(list.title, on, on ? `Leave ${named} out` : `Only the ones chosen, with ${named}`, next, `list-${list.id}`);
      }),
    ];
    return [shows, row(todos ? 'Lists' : 'Calendars', ...chips)];
  }

  /**
   * Puts what `fresh` holds into `old` (the element on the page now), leaving each kept element where it is: a field
   * being typed in is never taken out of the page (it would lose its words and the keyboard). `fresh` marks a kept
   * element's place with `[data-slot]`; one that is not on the page yet is put there. Returns the element on the page.
   */
  private morph(old: Element | null, fresh: HTMLElement, kept: readonly HTMLElement[]): HTMLElement {
    const keptOf = (node: Node): HTMLElement | undefined => (node instanceof HTMLElement && node.dataset['slot'] ? kept.find((one) => one.dataset['keep'] === node.dataset['slot']) : undefined);
    if (!(old instanceof HTMLElement) || !kept.some((one) => one.parentNode === old)) {
      for (const slot of [...fresh.querySelectorAll<HTMLElement>('[data-slot]')]) {
        const one = keptOf(slot);
        if (one) slot.replaceWith(one);
        else slot.remove();
      }
      return fresh;
    }
    const slots = [...fresh.childNodes].map(keptOf).filter((one): one is HTMLElement => one !== undefined);
    for (const child of [...old.childNodes]) if (!slots.includes(child as HTMLElement)) child.remove();
    let cursor: Node | null = old.firstChild;
    for (const node of [...fresh.childNodes]) {
      const one = keptOf(node);
      if (one) {
        if (one !== cursor) old.insertBefore(one, cursor);
        cursor = one.nextSibling;
      } else if (!(node instanceof HTMLElement && node.dataset['slot'])) old.insertBefore(node, cursor);
    }
    old.className = fresh.className;
    for (const name of ['role', 'aria-label']) {
      const value = fresh.getAttribute(name);
      if (value === null) old.removeAttribute(name);
      else old.setAttribute(name, value);
    }
    return old;
  }

  private call<K extends 'dashboard:refresh' | 'dashboard:approve' | 'dashboard:set-refresh' | 'dashboard:set-projects' | 'dashboard:todo-done' | 'dashboard:todo-add' | 'dashboard:todo-rename' | 'dashboard:todo-due' | 'dashboard:todo-open' | 'dashboard:set-show' | 'dashboard:row-delete' | 'dashboard:event-add' | 'dashboard:event-open' | 'dashboard:request-access' | 'dashboard:open-privacy' | 'dashboard:set-lists' | 'dashboard:set-quotes' | 'dashboard:set-period' | 'dashboard:gallery-show-hidden' | 'dashboard:configure'>(channel: K, payload: InvokeRequest<K>): void {
    void (api.invoke as (channel: K, payload: InvokeRequest<K>) => Promise<unknown>)(channel, payload).catch(this.deps.report);
  }
}

/**
 * A part's place on the board, in units (the stylesheet turns them into points with the style's unit and gutters); also
 * as `data-place` ("x y w h"), what a test reads as drawn.
 */
function placeEl(el: HTMLElement, at: Place): void {
  el.style.setProperty('--x', String(at.x));
  el.style.setProperty('--y', String(at.y));
  el.style.setProperty('--w', String(at.w));
  el.style.setProperty('--h', String(at.h));
  el.dataset['place'] = `${at.x} ${at.y} ${at.w} ${at.h}`;
  // The same in the grid's cells: its column and row, and its room ("col row cols rows").
  el.dataset['cell'] = `${at.x} ${at.y / ROW_UNITS} ${at.w} ${at.h / ROW_UNITS}`;
}

/** What each of a widget's sources reads, in a few words ("gh · prs.of-projects", "www.cisa.gov", "This Mac · memory"). */
function readsOf(spec: WidgetSpec, own: boolean): string[] {
  return spec.sources.map((source) => (source.kind === 'program' ? `${source.program} · ${source.read}` : source.kind === 'web' ? `${new URL(source.url).hostname}` : source.kind === 'mcp' ? `MCP · ${source.server}` : source.kind === 'mozel.metrics' ? `This Mac · ${source.measure.join(', ')}` : source.kind === 'mozel.usage' ? `Your hosts and the agents’ logs · ${source.of} by ${source.by.join(', ')}` : source.kind === 'mozel.plan' ? 'Your hosts and the providers · plan usage' : source.kind === 'local.files' ? 'This Mac · lockfiles' : source.kind === 'todos' ? (own ? 'Mozel · its own list' : 'This Mac · Reminders') : source.kind === 'calendar' ? (own ? 'Mozel · its own calendar' : 'This Mac · Calendar') : source.kind === 'note' ? 'Your words, on this Mac' : source.kind === 'links' ? 'Your links, on this Mac' : source.kind === 'quotes' ? `Your AI · ${source.symbols.length} symbols` : source.kind));
}

/** How often a widget reads, in words ("At most every 15 min", "When you press Refresh Now"). */
function refreshWords(spec: WidgetSpec): string {
  const every = spec.refresh.every;
  return every === 'manual' ? 'When you press Refresh Now' : every === 'live' ? 'Every 10 seconds while in sight' : every === '1d' ? `Daily${spec.refresh.at ? ` at ${spec.refresh.at}` : ''}` : `At most every ${EVERY_SAYS[every]}`;
}

/** A part's box as laid out: what its face was drawn for. */
function boxKey(el: HTMLElement): string {
  return `${el.clientWidth}x${el.clientHeight}`;
}

/** A size as a small shape: a grid of four cells by two, the cells it takes filled (Small one, Extra Large all eight). */
function sizeGlyph(size: Size): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 17 9', width: '17', height: '9', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
  const span = spanIn(size, 4);
  for (let row = 0; row < 2; row += 1)
    for (let col = 0; col < 4; col += 1) {
      const cell = document.createElementNS(ns, 'rect');
      const on = col < span.cols && row < span.rows;
      for (const [name, value] of Object.entries({ x: String(col * 4.25), y: String(row * 4.75), width: '3.5', height: '4', rx: '1', fill: 'currentColor', opacity: on ? '1' : '0.28' })) cell.setAttribute(name, value);
      svg.append(cell);
    }
  return svg;
}

/** "2 × 1": a size's room in cells, columns by rows. */
function spanWords(size: Size): string {
  const span = spanIn(size, 12);
  return `${span.cols} × ${span.rows}`;
}

/** What went wrong, in main's words (without Electron's wrapping of an invoke's error). */
function errorWords(error: unknown): string {
  const words = error instanceof Error ? error.message : String(error);
  return words.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 400) || 'It could not be made';
}

/** The hollow clock of a value that is old. */
function clockSign(): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', width: '11', height: '11', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) el.setAttribute(name, value);
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('cx', '8');
  circle.setAttribute('cy', '8');
  circle.setAttribute('r', '6');
  const hands = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  hands.setAttribute('d', 'M8 4.8V8l2.2 1.4');
  el.append(circle, hands);
  return el;
}

