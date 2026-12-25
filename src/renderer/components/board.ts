// Draws a board (shared/board.ts): notes, shapes and arrows on a canvas that pans and zooms, with a tool strip under
// it. It holds no file: its pane hands it the text (components/board-pane.ts), and every change comes back as the whole
// text, which the pane keeps, saves and can undo.
//
// Shapes are elements (their words wrap and are edited in place); arrows are lines in one SVG above them. Hit testing
// uses the board model, not the DOM, so a thin arrow and a shape under another are found alike.

import {
  BOARD_COLOURS,
  DEFAULT_COLOUR,
  DEFAULT_SIZE,
  GRID,
  MAX_ITEMS,
  MAX_TEXT,
  arrowLine,
  boundTo,
  boundsOf,
  copyItems,
  emptyBoard,
  insideShape,
  isArrow,
  isShape,
  itemsIn,
  moveItems,
  parseBoard,
  removeItems,
  resized,
  restack,
  serializeBoard,
  shapeAt,
  shapeOf,
  snap,
  withItem,
  type ArrowEnd,
  type Board,
  type BoardArrow,
  type BoardColour,
  type BoardItem,
  type BoardShape,
  type Box,
  type Point,
  type ShapeKind,
} from '../../shared/board.ts';
import { applyBoardOps, type AppliedOps, type BoardOp } from '../../shared/board-ai.ts';
import { fittedSize, routeBoard, routeFrom, type Route } from '../../shared/board-layout.ts';
import { composingKey } from '../lib/composing.ts';
import { clear, h, icon, type IconName } from '../lib/dom.ts';
import { withMod } from '../lib/platform.ts';

type Tool = 'select' | ShapeKind | 'arrow';
type Corner = 'nw' | 'ne' | 'sw' | 'se';
type Side = 'n' | 'e' | 's' | 'w';

const TOOLS: ReadonlyArray<{ tool: Tool; icon: IconName; name: string; key: string }> = [
  { tool: 'select', icon: 'pointer', name: 'Select', key: 'v' },
  { tool: 'note', icon: 'note', name: 'Note', key: 'n' },
  { tool: 'box', icon: 'square', name: 'Box', key: 'r' },
  { tool: 'ellipse', icon: 'circle', name: 'Ellipse', key: 'o' },
  { tool: 'diamond', icon: 'diamond', name: 'Diamond', key: 'd' },
  { tool: 'text', icon: 'type', name: 'Text', key: 't' },
  { tool: 'arrow', icon: 'arrow', name: 'Arrow', key: 'a' },
];
const COLOUR_NAMES: Record<BoardColour, string> = { plain: 'Plain', yellow: 'Yellow', orange: 'Orange', rose: 'Rose', violet: 'Violet', blue: 'Blue', green: 'Green' };
const ZOOM_LEAST = 0.2;
const ZOOM_MOST = 3;
/** A press becomes a drag after this many screen pixels. */
const DRAG_FROM = 3;
/** The board counts as moving until this long after the last wheel event. */
const MOVING_MS = 180;
const SVG = 'http://www.w3.org/2000/svg';
/** Counter for each board's mask id (the mask keeps arrows from running through their labels). */
let maskCount = 0;

/** Copied items, pasteable on any board of this window. The system clipboard gets their words: board items are not text. */
let copied: BoardItem[] = [];
/** What the system clipboard held once they were copied: other words since then are what ⌘V means. */
let copiedBeside: Promise<string | null> = Promise.resolve(null);
/** Gives other apps the words of what was copied; where it has none, the clipboard keeps what it holds. */
async function besideCopied(items: readonly BoardItem[]): Promise<string | null> {
  const words = items.map((item) => item.text.trim()).filter(Boolean).join('\n\n');
  try {
    if (words) await navigator.clipboard.writeText(words);
    return words || (await navigator.clipboard.readText());
  } catch {
    return null;
  }
}

type Gesture =
  | { kind: 'pan'; from: Point; view: Point }
  | { kind: 'move'; from: Point; base: Board; ids: Set<string>; moved: boolean; hit: string; shift: boolean; origin: { board: Board; ids: Set<string> } | null }
  | { kind: 'marquee'; from: Point; to: Point; kept: Set<string> }
  | { kind: 'resize'; id: string; corner: Corner; base: Board }
  | { kind: 'draw'; shape: ShapeKind; from: Point; id: string; base: Board; dragged: boolean }
  | { kind: 'arrow'; id: string; base: Board; from: ArrowEnd; quick: boolean }
  | { kind: 'end'; id: string; which: 'from' | 'to'; base: Board };

/** A shape on the page, and what it was last drawn from: what has not changed is not written again. */
interface DrawnShape {
  el: HTMLElement;
  words: HTMLElement;
  figure: SVGSVGElement;
  item: BoardShape | null;
}

/** An arrow on the page: its line, its head, and its label with the gap in the lines under it. */
interface DrawnArrow {
  group: SVGGElement;
  line: SVGElement | null;
  head: SVGElement;
  points: string;
  label: { el: HTMLElement; gap: SVGElement; text: string | null; size: { w: number; h: number } | null } | null;
}

/** Sets attributes of an SVG part. */
const put = (part: SVGElement, values: Record<string, string | number>): void => {
  for (const [name, value] of Object.entries(values)) part.setAttribute(name, String(value));
};

/** Puts `parts` into `parent` in their order (later ones are in front); one that stands right is not moved. */
const inOrder = (parent: Element, parts: Iterable<Element>): void => {
  let next = parent.firstElementChild;
  for (const part of parts) {
    if (part === next) next = part.nextElementSibling;
    else parent.insertBefore(part, next);
  }
};

interface BoardDeps {
  /** The board changed: its file's whole text. */
  onChange: (text: string) => void;
  /** One step back or forward in the file's history. The pane then hands the text back (`setText`). */
  undo: () => void;
  redo: () => void;
}

export class BoardView {
  readonly el: HTMLElement;
  private readonly view: HTMLElement;
  private readonly world: HTMLElement;
  private readonly shapes: HTMLElement;
  private readonly lines: SVGSVGElement;
  private readonly arrows = document.createElementNS(SVG, 'g');
  /** White but for a gap under each label: it keeps the lines from running through the words. */
  private readonly gaps = document.createElementNS(SVG, 'mask');
  private readonly drawnShapes = new Map<string, DrawnShape>();
  private readonly drawnArrows = new Map<string, DrawnArrow>();
  /** A label was drawn while the board was out of sight. */
  private unmeasured = false;
  private movingTimer = 0;
  /** The zoom the outlines were last drawn for, and what the handles stand round. */
  private outlined = 1;
  private outlineTimer = 0;
  /** What was told of the zoom by itself while it changed (`place`). */
  private readonly outlinedApart = new Set<HTMLElement>();
  private handled: { item: BoardItem | undefined; items: readonly BoardItem[]; zoom: number } | null = null;
  private readonly labels: HTMLElement;
  private readonly chrome: HTMLElement;
  private readonly marquee: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly zoomWords = document.createTextNode('100%');
  private readonly problemEl: HTMLElement;
  private board: Board = emptyBoard();
  private problem: string | null = null;
  private selection = new Set<string>();
  private tool: Tool = 'select';
  /** The colour the next shape gets when one was chosen; null: each kind's default. */
  private colour: BoardColour | null = null;
  private pan: Point = { x: 0, y: 0 };
  private zoom = 1;
  private placed = false;
  private gesture: Gesture | null = null;
  private editing: { id: string; el: HTMLElement } | null = null;
  private space = false;
  private pastes = 0;
  /** The shape an arrow being drawn would end at. */
  private target: string | null = null;

  private readonly deps: BoardDeps;

  constructor(deps: BoardDeps) {
    this.deps = deps;
    this.lines = document.createElementNS(SVG, 'svg');
    this.lines.setAttribute('class', 'board-lines');
    this.lines.setAttribute('aria-hidden', 'true');
    const far = 100_000;
    const area = { x: -far, y: -far, width: far * 2, height: far * 2 };
    this.gaps.id = `board-label-gaps-${(maskCount += 1)}`;
    put(this.gaps, { maskUnits: 'userSpaceOnUse', ...area });
    const whole = document.createElementNS(SVG, 'rect');
    put(whole, { ...area, fill: 'white' });
    this.gaps.appendChild(whole);
    this.lines.append(this.gaps, this.arrows);
    this.shapes = h('div', { class: 'board-shapes' });
    this.labels = h('div', { class: 'board-labels' });
    this.chrome = h('div', { class: 'board-chrome' });
    this.world = h('div', { class: 'board-world' }, this.shapes, this.lines, this.labels, this.chrome);
    this.marquee = h('div', { class: 'board-marquee', hidden: true });
    this.view = h('div', { class: 'board-view', attrs: { tabindex: '0', role: 'application', 'aria-label': 'Board' } }, this.world, this.marquee);
    this.tools = h('div', { class: 'board-tools', attrs: { role: 'toolbar', 'aria-label': 'Tools' } });
    // The keyboard goes back to the board, as from the other tools (a key pressed on a button means nothing to it).
    const press = (act: () => void) => ({ click: () => (act(), this.focus()) });
    const zoom = h(
      'div',
      { class: 'board-zoom', attrs: { role: 'group', 'aria-label': 'Zoom' } },
      h('button', { class: 'iconbtn sm', title: 'Zoom out', attrs: { 'aria-label': 'Zoom out' }, on: press(() => this.zoomTo(this.zoom / 1.25)) }, icon('minus', 14)),
      h('button', { class: 'board-zoom-words', title: 'Actual size', attrs: { 'aria-label': 'Zoom: actual size' }, on: press(() => this.zoomTo(1)) }, this.zoomWords),
      h('button', { class: 'iconbtn sm', title: 'Zoom in', attrs: { 'aria-label': 'Zoom in' }, on: press(() => this.zoomTo(this.zoom * 1.25)) }, icon('plus', 14)),
      h('button', { class: 'iconbtn sm', title: 'Show everything', attrs: { 'aria-label': 'Show everything' }, on: press(() => this.showAll()) }, icon('expand', 14)),
    );
    this.problemEl = h('div', { class: 'board-problem', hidden: true });
    this.el = h('div', { class: 'board' }, this.view, this.tools, zoom, this.problemEl);
    // Placed the first time the view has a size: the pane may have no size yet when the board is first shown, and a board
    // placed then would keep its origin at the top-left corner.
    new ResizeObserver(() => this.shown()).observe(this.view);

    this.view.addEventListener('pointerdown', (event) => this.pressed(event));
    this.view.addEventListener('pointermove', (event) => this.moved(event));
    this.view.addEventListener('pointerup', (event) => this.released(event));
    this.view.addEventListener('pointercancel', () => this.cancel());
    this.view.addEventListener('dblclick', (event) => this.doubled(event));
    this.view.addEventListener('wheel', (event) => this.wheeled(event), { passive: false });
    this.el.addEventListener('keydown', (event) => this.keyed(event));
    this.el.addEventListener('keyup', (event) => {
      if (event.key === ' ') this.setSpace(false);
    });
    this.view.addEventListener('blur', () => this.setSpace(false));
    this.renderTools();
    this.render();
  }

  // ----- from the pane ---------------------------------------------------------------------

  /** The file's text: reread when it changed on disk, was undone, or is shown for the first time. */
  setText(text: string): void {
    const read = parseBoard(text);
    this.endEdit(false);
    this.gesture = null;
    this.board = read.board;
    this.problem = read.problem;
    this.selection = new Set([...this.selection].filter((id) => this.board.items.some((item) => item.id === id)));
    this.render();
  }

  /** The file could not be read: that is said in the board's place, and nothing can be drawn that would be kept nowhere. */
  refuse(problem: string): void {
    this.problem = problem;
    this.render();
  }

  /** The item count, for the pane's status line. */
  get count(): number {
    return this.board.items.length;
  }

  get broken(): boolean {
    return this.problem !== null;
  }

  focus(): void {
    this.view.focus({ preventScroll: true });
  }

  /** Takes the words being typed, as leaving them would: until then they are on the page alone. */
  takeWords(): void {
    this.endEdit(true);
  }

  /**
   * Applies an AI's drawing (shared/board-ai.ts) as one change, selects what it touched, and scrolls it into view when
   * it landed outside.
   */
  applyOps(ops: readonly BoardOp[]): AppliedOps {
    if (this.problem !== null) return { board: this.board, applied: 0, ids: [], problems: ['The file is not a board'] };
    this.endEdit(true);
    const result = applyBoardOps(this.board, ops, this.idsFor(this.board));
    if (result.applied === 0) return result;
    this.change(result.board, result.ids);
    const touched = boundsOf(this.board, new Set(result.ids));
    if (touched && !this.inSight(touched)) this.showAll();
    return result;
  }

  /** Whether a box of the board lies wholly inside the view. */
  private inSight(box: Box): boolean {
    const a = this.toScreen({ x: box.x, y: box.y });
    const b = this.toScreen({ x: box.x + box.w, y: box.y + box.h });
    return a.x >= 0 && a.y >= 0 && b.x <= this.view.clientWidth && b.y <= this.view.clientHeight;
  }

  /** The board is in the page and has a size: the first time, everything on it is fitted into view. */
  shown(): void {
    if (this.view.clientWidth === 0) return;
    // Labels drawn out of sight had no size to leave a gap for.
    if (this.unmeasured) this.gapUnderLabels();
    if (this.placed) return;
    this.placed = true;
    this.showAll();
  }

  // ----- drawing -----------------------------------------------------------------------------

  private change(board: Board, select?: Iterable<string>): void {
    // Ends a drag under way: its next step would start from the board before, without this (an AI's drawing, a Delete).
    if (this.gesture && 'base' in this.gesture) this.gesture = this.target = null;
    this.board = board;
    if (select) this.selection = new Set(select);
    this.render();
    this.deps.onChange(serializeBoard(board));
  }

  private render(): void {
    this.el.dataset['tool'] = this.tool;
    this.el.classList.toggle('panning', this.space || this.gesture?.kind === 'pan');
    this.problemEl.hidden = this.problem === null;
    this.problemEl.textContent = this.problem ?? '';
    this.view.hidden = this.problem !== null;
    this.tools.hidden = this.problem !== null;
    this.renderShapes();
    this.renderLines();
    this.place();
    const shown = this.shownColour();
    for (const button of this.tools.querySelectorAll<HTMLElement>('[data-tool], [data-colour]')) {
      const pressed = String(button.dataset['tool'] === this.tool || (shown !== null && button.dataset['colour'] === shown));
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
  }

  /**
   * Where the board stands and how large: nothing on it is drawn again (a label being typed stays the element it is), and
   * only what changed is written: a node put into the page here, or a variable set, has the styles of the whole board
   * worked out again (16 ms for 500 things); new letters in the same text node cost nothing.
   */
  private place(): void {
    this.world.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    // The grid moves and scales with the board; below half size the dot spacing quadruples so the dots do not run together.
    const step = GRID * 2 * this.zoom * (this.zoom < 0.5 ? 4 : 1);
    this.view.style.backgroundSize = `${step}px ${step}px`;
    this.view.style.backgroundPosition = `${this.pan.x}px ${this.pan.y}px`;
    const words = `${Math.round(this.zoom * 100)}%`;
    if (this.zoomWords.data !== words) this.zoomWords.data = words;
    // Outlines and handles are as thick on the screen at any zoom. Said to the whole board, the zoom would have the styles
    // of everything on it worked out again: while it changes it is said to what is outlined now, at its end to all.
    window.clearTimeout(this.outlineTimer);
    if (this.zoom !== this.outlined || this.outlinedApart.size > 0) {
      for (const el of [this.chrome, ...[...this.selection, this.target ?? ''].flatMap((id) => this.drawnShapes.get(id)?.el ?? [])]) {
        el.style.setProperty('--z', String(this.zoom));
        this.outlinedApart.add(el);
      }
      this.outlineTimer = window.setTimeout(() => this.outline(), MOVING_MS);
    }
    this.renderChrome();
  }

  private outline(): void {
    this.outlined = this.zoom;
    this.world.style.setProperty('--z', String(this.zoom));
    for (const el of this.outlinedApart) el.style.removeProperty('--z');
    this.outlinedApart.clear();
  }

  /** While the board is panned it is a layer of its own, moved as it is; at rest it is drawn sharp at its zoom. */
  private moving(): void {
    this.world.classList.add('moving');
    window.clearTimeout(this.movingTimer);
    this.movingTimer = window.setTimeout(() => this.world.classList.remove('moving'), MOVING_MS);
  }

  /** The colour the strip marks: the one every selected item has, else the one chosen for new items. */
  private shownColour(): BoardColour | null {
    const colours = new Set(this.board.items.filter((item) => this.selection.has(item.id)).map((item) => item.colour));
    return colours.size === 1 ? [...colours][0]! : this.selection.size === 0 ? this.colour : null;
  }

  private renderShapes(): void {
    const { drawnShapes } = this;
    const holds = this.holders();
    // What is gone goes first: the others then stand in their places, and none is moved.
    const there = new Set(this.board.items.map((item) => item.id));
    for (const [id, drawn] of drawnShapes) {
      if (there.has(id)) continue;
      drawnShapes.delete(id);
      drawn.el.remove();
    }
    const present: Element[] = [];
    for (const item of this.board.items) {
      if (!isShape(item)) continue;
      let drawn = drawnShapes.get(item.id);
      if (!drawn) {
        const words = h('div', { class: 'board-text', attrs: { spellcheck: 'false' } });
        const figure = this.figure();
        drawn = { el: h('div', { class: 'board-shape', dataset: { id: item.id } }, figure, words), words, figure, item: null };
        drawnShapes.set(item.id, drawn);
      }
      const { el, words } = drawn;
      present.push(el);
      const editing = this.editing?.id === item.id;
      const look = `board-shape k-${item.kind} c-${item.colour}${this.selection.has(item.id) ? ' selected' : ''}${this.target === item.id ? ' target' : ''}${editing ? ' editing' : ''}${holds.has(item.id) ? ' holds' : ''}`;
      if (el.className !== look) el.className = look;
      if (drawn.item === item) continue;
      // Words being typed belong to the element until editing ends.
      drawn.item = editing ? null : item;
      el.style.left = `${item.x}px`;
      el.style.top = `${item.y}px`;
      el.style.width = `${item.w}px`;
      el.style.height = `${item.h}px`;
      if (!editing && words.textContent !== item.text) words.textContent = item.text;
      this.drawFigure(drawn.figure, item);
    }
    inOrder(this.shapes, present);
  }

  /**
   * Shapes that wholly contain another (a group, the same rule as shared/board-ai.ts): their words go to the top. Plain
   * text contains nothing. On a board of many hundreds of shapes nothing is marked (the check is quadratic, and a drag
   * redraws at every move).
   */
  private holders(): Set<string> {
    const out = new Set<string>();
    const shapes = this.board.items.filter(isShape);
    if (shapes.length > 400) return out;
    for (const outer of shapes) {
      if (outer.kind === 'text') continue;
      for (const inner of shapes) {
        if (inner === outer || inner.x < outer.x || inner.y < outer.y || inner.x + inner.w > outer.x + outer.w || inner.y + inner.h > outer.y + outer.h || outer.w * outer.h <= inner.w * inner.h) continue;
        out.add(outer.id);
        break;
      }
    }
    return out;
  }

  private figure(): SVGSVGElement {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'board-figure');
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  }

  /** A shape's outline at its size: a rounded box, an ellipse, a diamond. A note is a sheet; plain text has none. */
  private drawFigure(svg: SVGSVGElement, shape: BoardShape): void {
    const key = `${shape.kind} ${shape.w} ${shape.h}`;
    if (svg.dataset['key'] === key) return;
    svg.dataset['key'] = key;
    svg.setAttribute('viewBox', `0 0 ${shape.w} ${shape.h}`);
    while (svg.firstChild) svg.firstChild.remove();
    if (shape.kind === 'text') return;
    const inset = 1;
    let part: SVGElement;
    if (shape.kind === 'ellipse') {
      part = document.createElementNS(SVG, 'ellipse');
      for (const [name, value] of Object.entries({ cx: shape.w / 2, cy: shape.h / 2, rx: shape.w / 2 - inset, ry: shape.h / 2 - inset })) part.setAttribute(name, String(value));
    } else if (shape.kind === 'diamond') {
      part = document.createElementNS(SVG, 'polygon');
      part.setAttribute('points', `${shape.w / 2},${inset} ${shape.w - inset},${shape.h / 2} ${shape.w / 2},${shape.h - inset} ${inset},${shape.h / 2}`);
    } else {
      part = document.createElementNS(SVG, 'rect');
      for (const [name, value] of Object.entries({ x: inset, y: inset, width: shape.w - inset * 2, height: shape.h - inset * 2, rx: shape.kind === 'note' ? 3 : 9 })) part.setAttribute(name, String(value));
    }
    svg.appendChild(part);
  }

  private renderLines(): void {
    const { drawnArrows } = this;
    const routes = this.routes();
    const paths = new Map(this.board.items.filter(isArrow).map((item) => [item.id, this.pathOf(item, routes)]));
    for (const [id, drawn] of drawnArrows) {
      if (paths.get(id)) continue;
      drawnArrows.delete(id);
      drawn.group.remove();
      this.dropLabel(drawn);
    }
    const present: DrawnArrow[] = [];
    for (const item of this.board.items) {
      const path = isArrow(item) ? paths.get(item.id) : null;
      if (!isArrow(item) || !path) continue;
      let drawn = drawnArrows.get(item.id);
      if (!drawn) {
        const group = document.createElementNS(SVG, 'g');
        group.dataset['id'] = item.id;
        const head = document.createElementNS(SVG, 'path');
        group.appendChild(head);
        drawn = { group, line: null, head, points: '', label: null };
        drawnArrows.set(item.id, drawn);
      }
      const { group } = drawn;
      present.push(drawn);
      const look = `board-arrow c-${item.colour}${this.selection.has(item.id) ? ' selected' : ''}`;
      if (group.getAttribute('class') !== look) group.setAttribute('class', look);
      const points = path.points.map((point) => `${point.x},${point.y}`).join(' ');
      if (points !== drawn.points) {
        drawn.points = points;
        this.drawArrow(drawn, path.points);
      }
      this.drawLabel(drawn, item, path.label);
    }
    inOrder(this.arrows, present.map(({ group }) => group));
    inOrder(this.labels, present.flatMap(({ label }) => (label ? [label.el] : [])));
    this.gapUnderLabels();
  }

  /** An arrow's line (one through its bends where it is routed at right angles) and its head: two short strokes back from the end, at 26 degrees to the last segment. */
  private drawArrow(drawn: DrawnArrow, points: readonly Point[]): void {
    const kind = points.length === 2 ? 'line' : 'polyline';
    if (drawn.line?.tagName !== kind) {
      const line = document.createElementNS(SVG, kind);
      if (drawn.line) drawn.line.replaceWith(line);
      else drawn.group.insertBefore(line, drawn.head);
      drawn.line = line;
    }
    const tip = points.at(-1)!;
    const before = points.at(-2)!;
    put(drawn.line, kind === 'line' ? { x1: before.x, y1: before.y, x2: tip.x, y2: tip.y } : { points: drawn.points });
    const angle = Math.atan2(tip.y - before.y, tip.x - before.x);
    const back = (turn: number): string => `${tip.x - 11 * Math.cos(angle + turn)},${tip.y - 11 * Math.sin(angle + turn)}`;
    put(drawn.head, { d: `M${back(0.45)} L${tip.x},${tip.y} L${back(-0.45)}` });
  }

  private drawLabel(drawn: DrawnArrow, item: BoardArrow, at: Point): void {
    const editing = this.editing?.id === item.id;
    if (item.text === '' && !editing) return this.dropLabel(drawn);
    if (!drawn.label) {
      const gap = document.createElementNS(SVG, 'rect');
      put(gap, { rx: 5, fill: 'black' });
      this.gaps.appendChild(gap);
      drawn.label = { el: h('div', { class: 'board-label', dataset: { id: item.id }, attrs: { spellcheck: 'false' } }), gap, text: null, size: null };
    }
    const { label } = drawn;
    label.el.classList.toggle('editing', editing);
    if (!editing && label.text !== item.text) {
      if (label.el.textContent !== item.text) label.el.textContent = item.text;
      label.text = item.text;
      label.size = null;
    }
    // (While its words are typed they are the element's, and its size may change with each.)
    if (editing) label.text = null;
    label.el.style.left = `${at.x}px`;
    label.el.style.top = `${at.y}px`;
  }

  private dropLabel(drawn: DrawnArrow): void {
    drawn.label?.el.remove();
    drawn.label?.gap.remove();
    drawn.label = null;
  }

  /**
   * No line runs through a label's words: labels have a translucent background, so the arrows are masked where a label
   * lies, measured as drawn (once for its words: a measurement lays the page out).
   */
  private gapUnderLabels(): void {
    const labels = [...this.drawnArrows.values()].flatMap(({ label }) => (label ? [label] : []));
    for (const label of labels) if (!label.size?.w || label.text === null) label.size = { w: label.el.offsetWidth, h: label.el.offsetHeight };
    this.unmeasured = labels.some(({ size }) => size!.w === 0);
    for (const { el, gap, size } of labels) put(gap, { x: Number.parseFloat(el.style.left) - size!.w / 2 - 2, y: Number.parseFloat(el.style.top) - size!.h / 2, width: size!.w + 4, height: size!.h });
    // One mask over all the arrows: one on each would draw the board's width again for every arrow.
    if (labels.length > 0) this.arrows.setAttribute('mask', `url(#${this.gaps.id})`);
    else this.arrows.removeAttribute('mask');
  }

  /** Selection handles: corners to resize a shape, dots to draw an arrow from it, the ends of an arrow. */
  private renderChrome(): void {
    const quiet = this.editing !== null || (this.gesture !== null && this.gesture.kind !== 'marquee');
    const only = this.selection.size === 1 && !quiet ? this.board.items.find((item) => this.selection.has(item.id)) : undefined;
    this.renderMarquee();
    // The handles of the same thing at the same zoom stay as they are.
    if (this.handled?.item === only && (only === undefined || (this.handled!.zoom === this.zoom && this.handled!.items === this.board.items))) return;
    this.handled = { item: only, items: this.board.items, zoom: this.zoom };
    clear(this.chrome);
    if (only) {
      if (isShape(only)) {
        for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
          const handle = h('div', { class: 'board-handle', dataset: { corner } });
          handle.style.left = `${corner.endsWith('w') ? only.x : only.x + only.w}px`;
          handle.style.top = `${corner.startsWith('n') ? only.y : only.y + only.h}px`;
          this.chrome.appendChild(handle);
        }
        const gap = 14 / this.zoom;
        const places: Record<Side, Point> = { n: { x: only.x + only.w / 2, y: only.y - gap }, e: { x: only.x + only.w + gap, y: only.y + only.h / 2 }, s: { x: only.x + only.w / 2, y: only.y + only.h + gap }, w: { x: only.x - gap, y: only.y + only.h / 2 } };
        for (const side of ['n', 'e', 's', 'w'] as const) {
          const dot = h('div', { class: 'board-link', title: 'Drag for an arrow', dataset: { side } });
          dot.style.left = `${places[side].x}px`;
          dot.style.top = `${places[side].y}px`;
          this.chrome.appendChild(dot);
        }
      } else {
        const path = this.pathOf(only);
        if (path) {
          for (const which of ['from', 'to'] as const) {
            const at = which === 'from' ? path.points[0]! : path.points.at(-1)!;
            const end = h('div', { class: 'board-end', dataset: { end: which } });
            end.style.left = `${at.x}px`;
            end.style.top = `${at.y}px`;
            this.chrome.appendChild(end);
          }
        }
      }
    }
  }

  private renderMarquee(): void {
    const gesture = this.gesture;
    this.marquee.hidden = gesture?.kind !== 'marquee';
    if (gesture?.kind === 'marquee') {
      const a = this.toScreen(gesture.from);
      const b = this.toScreen(gesture.to);
      this.marquee.style.left = `${Math.min(a.x, b.x)}px`;
      this.marquee.style.top = `${Math.min(a.y, b.y)}px`;
      this.marquee.style.width = `${Math.abs(b.x - a.x)}px`;
      this.marquee.style.height = `${Math.abs(b.y - a.y)}px`;
    }
  }

  private renderTools(): void {
    clear(this.tools);
    for (const entry of TOOLS) {
      this.tools.appendChild(
        h('button', { class: 'board-tool', title: entry.name, dataset: { tool: entry.tool }, attrs: { 'aria-label': entry.name, 'aria-pressed': 'false' }, on: { click: () => this.pick(entry.tool) } }, icon(entry.icon, 16)),
      );
    }
    this.tools.appendChild(h('span', { class: 'board-rule', attrs: { 'aria-hidden': 'true' } }));
    for (const colour of BOARD_COLOURS) {
      this.tools.appendChild(
        h('button', { class: `board-colour c-${colour}`, title: COLOUR_NAMES[colour], dataset: { colour }, attrs: { 'aria-label': COLOUR_NAMES[colour], 'aria-pressed': 'false' }, on: { click: () => this.paint(colour) } }, h('i', {})),
      );
    }
  }

  // ----- places ------------------------------------------------------------------------------

  private toWorld(event: { clientX: number; clientY: number }): Point {
    const rect = this.view.getBoundingClientRect();
    return { x: (event.clientX - rect.left - this.pan.x) / this.zoom, y: (event.clientY - rect.top - this.pan.y) / this.zoom };
  }

  private toScreen(point: Point): Point {
    return { x: point.x * this.zoom + this.pan.x, y: point.y * this.zoom + this.pan.y };
  }

  /**
   * An arrow's path: its right-angle route for an elbow arrow that has one (shared/board-layout.ts), else straight from
   * outline to outline; plus its label's middle. Null for an arrow of no length.
   */
  private pathOf(arrow: BoardArrow, routes = this.routes()): { points: Point[]; label: Point } | null {
    const routed = arrow.route === 'elbow' ? routes.get(arrow.id) : undefined;
    if (routed && routed.points.length >= 2) {
      const first = routed.points[0]!;
      const last = routed.points.at(-1)!;
      return { points: routed.points, label: routed.label ?? { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 } };
    }
    const line = arrowLine(this.board, arrow);
    return line ? { points: [line.from, line.to], label: { x: (line.from.x + line.to.x) / 2, y: (line.from.y + line.to.y) / 2 } } : null;
  }

  /**
   * The routes of the elbow arrows. While something is dragged on a board too large to route at every step, only the
   * arrows it moves are routed; the others keep their way until it is let go.
   */
  private routes(): Map<string, Route> {
    const gesture = this.gesture;
    return gesture && 'base' in gesture ? routeFrom(this.board, gesture.base) : routeBoard(this.board);
  }

  /** The item under a point: an arrow near it first (arrows are drawn above the shapes), else the frontmost shape. */
  private under(point: Point): BoardItem | null {
    const slop = 7 / this.zoom;
    for (let index = this.board.items.length - 1; index >= 0; index -= 1) {
      const item = this.board.items[index]!;
      if (!isArrow(item)) continue;
      const path = this.pathOf(item);
      if (!path) continue;
      for (let k = 1; k < path.points.length; k += 1) {
        const from = path.points[k - 1]!;
        const to = path.points[k]!;
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (length === 0) continue;
        const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / (length * length);
        const t = Math.min(1, Math.max(0, along));
        if (Math.hypot(point.x - (from.x + t * (to.x - from.x)), point.y - (from.y + t * (to.y - from.y))) <= slop) return item;
      }
    }
    for (let index = this.board.items.length - 1; index >= 0; index -= 1) {
      const item = this.board.items[index]!;
      if (isShape(item) && insideShape(item, point)) return item;
    }
    return null;
  }

  /** The menu's Zoom In, Zoom Out and Actual Size, in the steps of the board's own buttons, about the middle. */
  zoomStep(delta: number | null): void {
    if (this.problem !== null) return;
    this.zoomTo(delta === null ? 1 : delta > 0 ? this.zoom * 1.25 : this.zoom / 1.25);
  }

  private zoomTo(zoom: number, about?: Point): void {
    const next = Math.min(ZOOM_MOST, Math.max(ZOOM_LEAST, zoom));
    // What is under `about` (the view's middle unless a pointer gives it) stays under it.
    const at = about ?? { x: this.view.clientWidth / 2, y: this.view.clientHeight / 2 };
    this.pan = { x: at.x - ((at.x - this.pan.x) / this.zoom) * next, y: at.y - ((at.y - this.pan.y) / this.zoom) * next };
    this.zoom = next;
    this.place();
  }

  /** Fits everything into view without enlarging; an empty board shows its origin in the middle. */
  private showAll(): void {
    const bounds = boundsOf(this.board);
    const width = this.view.clientWidth;
    const height = this.view.clientHeight;
    if (!bounds || width === 0) {
      this.zoom = 1;
      this.pan = { x: Math.round(width / 2), y: Math.round(height / 2) };
    } else {
      const margin = 64;
      this.zoom = Math.min(1, Math.max(ZOOM_LEAST, Math.min((width - margin * 2) / Math.max(bounds.w, 1), (height - margin * 2 - 40) / Math.max(bounds.h, 1))));
      this.pan = { x: Math.round(width / 2 - (bounds.x + bounds.w / 2) * this.zoom), y: Math.round((height - 40) / 2 - (bounds.y + bounds.h / 2) * this.zoom) };
    }
    this.place();
  }

  /** Returns an id generator that avoids the ids `board` uses and never repeats. */
  private idsFor(board: Board): () => string {
    const taken = new Set(board.items.map((item) => item.id));
    return () => {
      for (;;) {
        const bytes = crypto.getRandomValues(new Uint8Array(6));
        const id = [...bytes].map((byte) => (byte % 36).toString(36)).join('');
        if (taken.has(id)) continue;
        taken.add(id);
        return id;
      }
    };
  }

  // ----- the strip of tools ------------------------------------------------------------------

  private pick(tool: Tool): void {
    this.endEdit(true);
    this.tool = tool;
    this.render();
    this.focus();
  }

  /** A colour for the selection and for new items. */
  private paint(colour: BoardColour): void {
    this.colour = colour;
    if (this.selection.size > 0) this.change({ items: this.board.items.map((item) => (this.selection.has(item.id) ? { ...item, colour } : item)) });
    else this.render();
    this.focus();
  }

  // ----- the pointer -------------------------------------------------------------------------

  private pressed(event: PointerEvent): void {
    if (this.problem !== null || event.button === 2) return;
    const target = event.target instanceof Element ? event.target : null;
    // A press inside the words being typed belongs to the text field.
    if (this.editing && target?.closest('.editing')) return;
    this.endEdit(true);
    this.focus();
    this.view.setPointerCapture(event.pointerId);
    const at = this.toWorld(event);
    if (event.button === 1 || this.space) {
      this.gesture = { kind: 'pan', from: { x: event.clientX, y: event.clientY }, view: { ...this.pan } };
      this.render();
      return;
    }
    const handle = target?.closest<HTMLElement>('.board-handle');
    const link = target?.closest<HTMLElement>('.board-link');
    const end = target?.closest<HTMLElement>('.board-end');
    const only = this.selection.size === 1 ? [...this.selection][0]! : null;
    if (handle && only) {
      this.gesture = { kind: 'resize', id: only, corner: handle.dataset['corner'] as Corner, base: this.board };
    } else if (link && only) {
      this.startArrow({ shape: only }, at, true);
    } else if (end && only) {
      this.gesture = { kind: 'end', id: only, which: end.dataset['end'] as 'from' | 'to', base: this.board };
    } else if (this.tool === 'arrow') {
      const from = shapeAt(this.board, at);
      this.startArrow(from ? { shape: from.id } : { x: snap(at.x), y: snap(at.y) }, at, false);
    } else if (this.tool !== 'select') {
      if (this.board.items.length >= MAX_ITEMS) return;
      const id = this.idsFor(this.board)();
      const from = { x: snap(at.x), y: snap(at.y) };
      const base = this.board;
      this.board = { items: [...base.items, { id, kind: this.tool, x: from.x, y: from.y, w: GRID * 2, h: GRID * 2, text: '', colour: this.colour ?? DEFAULT_COLOUR[this.tool] }] };
      this.selection = new Set([id]);
      this.gesture = { kind: 'draw', shape: this.tool, from, id, base, dragged: false };
    } else {
      const hit = this.under(at);
      if (!hit) {
        const kept = event.shiftKey ? new Set(this.selection) : new Set<string>();
        this.selection = new Set(kept);
        this.gesture = { kind: 'marquee', from: at, to: at, kept };
      } else {
        if (event.shiftKey) {
          if (this.selection.has(hit.id)) this.selection.delete(hit.id);
          else this.selection.add(hit.id);
        } else if (!this.selection.has(hit.id)) {
          this.selection = new Set([hit.id]);
        }
        let base = this.board;
        let ids = new Set(this.selection);
        let origin: { board: Board; ids: Set<string> } | null = null;
        // With ⌥ held, the drag moves a copy (a press that does not move leaves none).
        if (event.altKey && ids.size > 0) {
          origin = { board: base, ids: new Set(ids) };
          const copy = copyItems(base, base.items.filter((item) => ids.has(item.id)), 0, 0, this.idsFor(base));
          base = copy.board;
          ids = new Set(copy.ids);
          this.board = base;
          this.selection = new Set(ids);
        }
        if (ids.size > 0) this.gesture = { kind: 'move', from: { x: event.clientX, y: event.clientY }, base, ids, moved: false, hit: hit.id, shift: event.shiftKey, origin };
      }
    }
    this.render();
  }

  private startArrow(from: ArrowEnd, at: Point, quick: boolean): void {
    // (From a shape's dot it may bring a second shape with it.)
    if (this.board.items.length >= (quick ? MAX_ITEMS - 1 : MAX_ITEMS)) return;
    const id = this.idsFor(this.board)();
    const base = this.board;
    const arrow: BoardArrow = { id, kind: 'arrow', from, to: { x: at.x, y: at.y }, text: '', colour: 'plain' };
    this.board = { items: [...base.items, arrow] };
    this.gesture = { kind: 'arrow', id, base, from, quick };
  }

  private moved(event: PointerEvent): void {
    const gesture = this.gesture;
    if (!gesture) return;
    const at = this.toWorld(event);
    switch (gesture.kind) {
      case 'pan':
        this.pan = { x: gesture.view.x + event.clientX - gesture.from.x, y: gesture.view.y + event.clientY - gesture.from.y };
        this.moving();
        this.place();
        return;
      case 'move': {
        const dx = event.clientX - gesture.from.x;
        const dy = event.clientY - gesture.from.y;
        if (!gesture.moved && Math.hypot(dx, dy) < DRAG_FROM) return;
        gesture.moved = true;
        this.board = moveItems(gesture.base, gesture.ids, snap(dx / this.zoom), snap(dy / this.zoom));
        break;
      }
      case 'marquee': {
        gesture.to = at;
        const area: Box = { x: Math.min(gesture.from.x, at.x), y: Math.min(gesture.from.y, at.y), w: Math.abs(at.x - gesture.from.x), h: Math.abs(at.y - gesture.from.y) };
        this.selection = new Set([...gesture.kept, ...itemsIn(this.board, area)]);
        break;
      }
      case 'resize': {
        const shape = shapeOf(gesture.base, gesture.id);
        if (!shape) return;
        const box = resized(shape, gesture.corner, { x: snap(at.x), y: snap(at.y) }, GRID * 2);
        this.board = withItem<BoardShape>(gesture.base, gesture.id, (item) => ({ ...item, ...box }));
        break;
      }
      case 'draw': {
        const to = { x: snap(at.x), y: snap(at.y) };
        if (!gesture.dragged && Math.hypot(to.x - gesture.from.x, to.y - gesture.from.y) < GRID) return;
        gesture.dragged = true;
        const box: Box = { x: Math.min(gesture.from.x, to.x), y: Math.min(gesture.from.y, to.y), w: Math.max(GRID * 2, Math.abs(to.x - gesture.from.x)), h: Math.max(GRID * 2, Math.abs(to.y - gesture.from.y)) };
        this.board = withItem<BoardShape>(this.board, gesture.id, (item) => ({ ...item, ...box }));
        break;
      }
      case 'arrow': {
        const over = shapeAt(gesture.base, at, boundTo(gesture.from));
        this.target = over?.id ?? null;
        this.board = withItem<BoardArrow>(this.board, gesture.id, (item) => ({ ...item, to: over ? { shape: over.id } : { x: at.x, y: at.y } }));
        break;
      }
      case 'end': {
        const arrow = gesture.base.items.find((item) => item.id === gesture.id);
        if (!arrow || !isArrow(arrow)) return;
        const other = boundTo(gesture.which === 'from' ? arrow.to : arrow.from);
        const over = shapeAt(gesture.base, at, other);
        this.target = over?.id ?? null;
        this.board = withItem<BoardArrow>(gesture.base, gesture.id, (item) => ({ ...item, [gesture.which]: over ? { shape: over.id } : { x: at.x, y: at.y } }));
        break;
      }
    }
    this.render();
  }

  private released(event: PointerEvent): void {
    const gesture = this.gesture;
    this.gesture = null;
    this.target = null;
    if (this.view.hasPointerCapture(event.pointerId)) this.view.releasePointerCapture(event.pointerId);
    if (!gesture) return;
    const at = this.toWorld(event);
    switch (gesture.kind) {
      case 'pan':
      case 'marquee':
        this.render();
        return;
      case 'move':
        if (gesture.moved) {
          this.change(this.board);
        } else if (gesture.origin) {
          // A copy that was not moved is dropped.
          this.board = gesture.origin.board;
          this.selection = gesture.origin.ids;
          this.render();
        } else {
          // A click on one of several selected items leaves only that one selected.
          if (!gesture.shift && this.selection.size > 1) this.selection = new Set([gesture.hit]);
          this.render();
        }
        return;
      case 'resize':
        this.change(this.board);
        return;
      case 'end': {
        // An end released on its arrow's other shape, or at zero length, snaps back.
        const arrow = this.board.items.find((item) => item.id === gesture.id);
        if (arrow && isArrow(arrow) && arrowLine(this.board, arrow)) this.change(withItem<BoardArrow>(this.board, gesture.id, (item) => ({ ...item, from: this.settled(item.from), to: this.settled(item.to) })));
        else {
          this.board = gesture.base;
          this.render();
        }
        return;
      }
      case 'draw': {
        // A click without a drag places the shape at its default size, centred on the click.
        let board = this.board;
        if (!gesture.dragged) {
          const size = DEFAULT_SIZE[gesture.shape];
          board = withItem<BoardShape>(board, gesture.id, (item) => ({ ...item, x: snap(gesture.from.x - size.w / 2), y: snap(gesture.from.y - size.h / 2), w: size.w, h: size.h }));
        }
        this.tool = 'select';
        this.change(board, [gesture.id]);
        this.startEdit(gesture.id);
        return;
      }
      case 'arrow': {
        const over = shapeAt(gesture.base, at, boundTo(gesture.from));
        const from = boundTo(gesture.from) !== null ? shapeOf(gesture.base, boundTo(gesture.from)!) : null;
        let board = this.board;
        let select = gesture.id;
        let edit: string | null = null;
        if (over) {
          board = withItem<BoardArrow>(board, gesture.id, (item) => ({ ...item, to: { shape: over.id } }));
        } else if (gesture.quick && from && insideShape(from, at)) {
          // Released on the shape it came from: no arrow.
          this.board = gesture.base;
          this.render();
          return;
        } else if (gesture.quick && from) {
          // Drawn from a shape's dot into empty space: a copy of the shape there, joined by the arrow, ready for its words.
          const id = this.idsFor(board)();
          const twin: BoardShape = { ...from, id, text: '', x: snap(at.x - from.w / 2), y: snap(at.y - from.h / 2) };
          board = { items: [...withItem<BoardArrow>(board, gesture.id, (item) => ({ ...item, to: { shape: id } })).items, twin] };
          select = id;
          edit = id;
        } else {
          board = withItem<BoardArrow>(board, gesture.id, (item) => ({ ...item, to: { x: snap(at.x), y: snap(at.y) } }));
        }
        const arrow = board.items.find((item) => item.id === gesture.id);
        if (!arrow || !isArrow(arrow) || !arrowLine(board, arrow)) {
          // Too short to be an arrow (a click): nothing is added.
          this.board = gesture.base;
          this.render();
          return;
        }
        this.tool = 'select';
        this.change(board, [select]);
        if (edit) this.startEdit(edit);
        return;
      }
    }
  }

  /** A free end, snapped to the grid. */
  private settled(end: ArrowEnd): ArrowEnd {
    return 'shape' in end ? end : { x: snap(end.x), y: snap(end.y) };
  }

  private cancel(): void {
    const gesture = this.gesture;
    this.gesture = null;
    this.target = null;
    if (gesture?.kind === 'move' && gesture.origin) {
      this.board = gesture.origin.board;
      this.selection = gesture.origin.ids;
    } else if (gesture && 'base' in gesture) this.board = gesture.base;
    this.render();
  }

  private doubled(event: MouseEvent): void {
    if (this.problem !== null || this.editing) return;
    const at = this.toWorld(event);
    const hit = this.under(at);
    if (hit) {
      this.selection = new Set([hit.id]);
      this.startEdit(hit.id);
      return;
    }
    // On empty board: a note there, ready for its words.
    if (this.board.items.length >= MAX_ITEMS) return;
    const size = DEFAULT_SIZE.note;
    const id = this.idsFor(this.board)();
    this.change({ items: [...this.board.items, { id, kind: 'note', x: snap(at.x - size.w / 2), y: snap(at.y - size.h / 2), w: size.w, h: size.h, text: '', colour: this.colour ?? DEFAULT_COLOUR.note }] }, [id]);
    this.startEdit(id);
  }

  private wheeled(event: WheelEvent): void {
    if (this.problem !== null) return;
    event.preventDefault();
    const rect = this.view.getBoundingClientRect();
    // A pinch (or a wheel with the modifier) zooms about the pointer; anything else pans.
    if (event.ctrlKey || event.metaKey) {
      this.zoomTo(this.zoom * Math.exp(-event.deltaY * 0.01), { x: event.clientX - rect.left, y: event.clientY - rect.top });
      return;
    }
    this.pan = { x: this.pan.x - event.deltaX, y: this.pan.y - event.deltaY };
    this.moving();
    this.place();
  }

  private setSpace(down: boolean): void {
    if (this.space === down) return;
    this.space = down;
    this.el.classList.toggle('panning', down || this.gesture?.kind === 'pan');
  }

  // ----- words -------------------------------------------------------------------------------

  private startEdit(id: string): void {
    const item = this.board.items.find((candidate) => candidate.id === id);
    if (!item || this.problem !== null) return;
    this.editing = { id, el: this.view };
    this.render();
    const el = isShape(item) ? this.shapes.querySelector<HTMLElement>(`.board-shape[data-id="${id}"] .board-text`) : this.labels.querySelector<HTMLElement>(`.board-label[data-id="${id}"]`);
    if (!el) {
      this.editing = null;
      return;
    }
    this.editing = { id, el };
    el.contentEditable = 'plaintext-only';
    el.addEventListener('blur', this.editBlurred);
    el.addEventListener('input', this.editTyped);
    el.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  private readonly editBlurred = (): void => this.endEdit(true);

  /** A note, a box and plain text grow downwards with their words while typed. */
  private readonly editTyped = (): void => {
    const editing = this.editing;
    const shape = editing ? shapeOf(this.board, editing.id) : null;
    if (!editing || !shape) return;
    const needed = this.heightFor(shape, editing.el);
    if (needed > shape.h) (editing.el.parentElement as HTMLElement).style.height = `${needed}px`;
  };

  /** The height a shape needs for the words in `el`: its own, or more when they overflow (ellipses and diamonds keep theirs). */
  private heightFor(shape: BoardShape, el: HTMLElement): number {
    if (shape.kind === 'ellipse' || shape.kind === 'diamond') return shape.h;
    // Plain text is as tall as its words (its element takes its height from them).
    if (shape.kind === 'text') return Math.max(GRID * 3, Math.ceil(el.scrollHeight / GRID) * GRID);
    const frame = el.parentElement as HTMLElement;
    const space = frame.clientHeight - el.clientHeight;
    return Math.max(shape.h, Math.ceil((el.scrollHeight + space) / GRID) * GRID);
  }

  /** Commits (or discards) the typed words. Plain text with no words is removed from the board. */
  private endEdit(keep: boolean): void {
    const editing = this.editing;
    if (!editing) return;
    this.editing = null;
    const el = editing.el;
    el.removeEventListener('blur', this.editBlurred);
    el.removeEventListener('input', this.editTyped);
    const item = this.board.items.find((candidate) => candidate.id === editing.id);
    const text = (el.innerText ?? '').replace(/\n$/, '').slice(0, 4000);
    const shape = item && isShape(item) ? item : null;
    const height = shape && keep ? this.heightFor(shape, el) : 0;
    el.contentEditable = 'false';
    // What is on the page is the words as typed, not the item's.
    const drawn = this.drawnShapes.get(editing.id);
    if (drawn) drawn.item = null;
    if (el.parentElement instanceof HTMLElement && shape) el.parentElement.style.height = `${shape.h}px`;
    if (!item || !keep) {
      this.render();
      return;
    }
    if (shape?.kind === 'text' && text.trim() === '') {
      this.change(removeItems(this.board, new Set([shape.id])), []);
      return;
    }
    if (text === item.text && (!shape || height === shape.h)) {
      this.render();
      return;
    }
    this.change(withItem<BoardItem>(this.board, item.id, (old) => (isShape(old) ? { ...old, text, h: height } : { ...old, text })));
  }

  // ----- keys --------------------------------------------------------------------------------

  private keyed(event: KeyboardEvent): void {
    // While an input method composes a word, its keys belong to it.
    if (composingKey(event) || this.problem !== null) return;
    const mod = withMod(event);
    if (this.editing) {
      if (event.key === 'Escape' || (event.key === 'Enter' && mod)) {
        event.preventDefault();
        this.endEdit(true);
        this.focus();
      }
      // Everything else is typing.
      event.stopPropagation();
      return;
    }
    if (event.target !== this.view) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const done = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (mod && !event.altKey) {
      if (key === 'z') {
        done();
        if (event.shiftKey) this.deps.redo();
        else this.deps.undo();
      } else if (key === 'y') {
        done();
        this.deps.redo();
      } else if (key === 'a') {
        done();
        this.selection = new Set(this.board.items.map((item) => item.id));
        this.render();
      } else if (key === 'd' && this.selection.size > 0) {
        done();
        this.paste(this.board.items.filter((item) => this.selection.has(item.id)), { x: GRID * 2, y: GRID * 2 });
      } else if ((key === 'c' || key === 'x') && this.selection.size > 0) {
        done();
        copied = this.board.items.filter((item) => this.selection.has(item.id)).map((item) => ({ ...item }));
        this.pastes = 0;
        copiedBeside = besideCopied(copied);
        if (key === 'x') this.change(removeItems(this.board, this.selection), []);
      } else if (key === 'v') {
        done();
        void this.pasteHeld();
      }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (key === ' ') {
      done();
      this.setSpace(true);
      return;
    }
    if (key === 'Escape') {
      done();
      if (this.gesture) this.cancel();
      else if (this.tool !== 'select') this.pick('select');
      else if (this.selection.size > 0) {
        this.selection = new Set();
        this.render();
      }
      return;
    }
    if ((key === 'Delete' || key === 'Backspace') && this.selection.size > 0) {
      done();
      this.change(removeItems(this.board, this.selection), []);
      return;
    }
    if (key === 'Enter' && this.selection.size === 1) {
      done();
      this.startEdit([...this.selection][0]!);
      return;
    }
    const step = event.shiftKey ? GRID * 4 : GRID;
    const nudge: Record<string, Point> = { ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 }, ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step } };
    const by = nudge[key];
    if (by && this.selection.size > 0) {
      done();
      this.change(moveItems(this.board, this.selection, by.x, by.y));
      return;
    }
    if ((key === ']' || key === '[') && this.selection.size > 0) {
      done();
      this.change(restack(this.board, this.selection, key === ']' ? 'front' : 'back'));
      return;
    }
    const tool = event.shiftKey ? undefined : TOOLS.find((entry) => entry.key === key);
    if (tool) {
      done();
      this.pick(tool.tool);
    }
  }

  /** ⌘V: what was copied on a board, or, where other words were copied since (in a page, a terminal, another app), a note of them. */
  private async pasteHeld(): Promise<void> {
    const beside = await copiedBeside;
    const words = await navigator.clipboard.readText().catch(() => '');
    if (!this.view.isConnected || this.problem !== null || this.editing) return;
    if (copied.length > 0 && (words === beside || words.trim() === '')) {
      this.pastes += 1;
      this.paste(copied, this.landing(copied));
    } else if (words.trim() !== '' && this.board.items.length < MAX_ITEMS) this.noteOf(words.trim().slice(0, MAX_TEXT));
  }

  /** A note of these words, as large as they need, in the middle of what is seen. */
  private noteOf(text: string): void {
    const size = fittedSize('note', text, DEFAULT_SIZE.note);
    const { clientWidth, clientHeight } = this.view;
    const middle = { x: (clientWidth / 2 - this.pan.x) / this.zoom, y: (clientHeight / 2 - this.pan.y) / this.zoom };
    // One pasted onto another stands a step beside it.
    let [x, y] = [snap(middle.x - size.w / 2), snap(middle.y - size.h / 2)];
    while (this.board.items.some((item) => item.kind !== 'arrow' && item.x === x && item.y === y)) [x, y] = [x + GRID * 3, y + GRID * 3];
    const id = this.idsFor(this.board)();
    this.change({ items: [...this.board.items, { id, kind: 'note', x, y, w: size.w, h: size.h, text, colour: this.colour ?? DEFAULT_COLOUR.note }] }, [id]);
  }

  private paste(items: readonly BoardItem[], by: Point): void {
    const copy = copyItems(this.board, items, by.x, by.y, this.idsFor(this.board));
    if (copy.ids.length > 0) this.change(copy.board, copy.ids);
  }

  /** How far from their originals pasted items land: a step beside them, or where that is out of sight, in the middle of the view. */
  private landing(items: readonly BoardItem[]): Point {
    const beside = GRID * 3 * this.pastes;
    const box = boundsOf({ items: [...items] });
    if (!box) return { x: beside, y: beside };
    const { clientWidth: width, clientHeight: height } = this.view;
    const a = this.toScreen({ x: box.x + beside, y: box.y + beside });
    const b = this.toScreen({ x: box.x + beside + box.w, y: box.y + beside + box.h });
    if (b.x > 0 && b.y > 0 && a.x < width && a.y < height) return { x: beside, y: beside };
    // Each paste a step further, as beside the originals.
    const step = GRID * 3 * ((this.pastes - 1) % 8);
    return {
      x: snap((width / 2 - this.pan.x) / this.zoom - box.x - box.w / 2) + step,
      y: snap((height / 2 - this.pan.y) / this.zoom - box.y - box.h / 2) + step,
    };
  }
}
