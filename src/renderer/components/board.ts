// The page that draws a board (shared/board.ts): notes, shapes and arrows on a canvas that is
// moved and zoomed, with a strip of tools under it. It holds no file: its pane hands it the
// text of one (components/board-pane.ts), and every change comes back as the whole text, which the
// pane keeps, saves and can undo.
//
// Shapes are elements (their words wrap and are edited in place); arrows are lines in one
// drawing above them. What lies under the pointer is worked out from the board itself, not asked
// of the page, so that a thin arrow and a shape under another are found alike.

import {
  BOARD_COLOURS,
  DEFAULT_COLOUR,
  DEFAULT_SIZE,
  GRID,
  MAX_ITEMS,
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
import { routeBoard } from '../../shared/board-layout.ts';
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
/** A press becomes a drag after this many pixels of the screen. */
const DRAG_FROM = 3;
const SVG = 'http://www.w3.org/2000/svg';
/** Each board's own name for the mask that keeps its arrows from running through their labels. */
let maskCount = 0;

/** What was copied on a board, for a paste on any board of this window. Not the system's clipboard: a board's items are no text. */
let copied: BoardItem[] = [];

type Gesture =
  | { kind: 'pan'; from: Point; view: Point }
  | { kind: 'move'; from: Point; base: Board; ids: Set<string>; moved: boolean; hit: string; shift: boolean; origin: { board: Board; ids: Set<string> } | null }
  | { kind: 'marquee'; from: Point; to: Point; kept: Set<string> }
  | { kind: 'resize'; id: string; corner: Corner; base: Board }
  | { kind: 'draw'; shape: ShapeKind; from: Point; id: string; base: Board; dragged: boolean }
  | { kind: 'arrow'; id: string; base: Board; from: ArrowEnd; quick: boolean }
  | { kind: 'end'; id: string; which: 'from' | 'to'; base: Board };

export interface BoardDeps {
  /** The board changed: its file's whole text. */
  onChange: (text: string) => void;
  /** One step back, or forward again, in the file's own history. The pane then hands the text back (`setText`). */
  undo: () => void;
  redo: () => void;
}

export class BoardView {
  readonly el: HTMLElement;
  private readonly view: HTMLElement;
  private readonly world: HTMLElement;
  private readonly shapes: HTMLElement;
  private readonly lines: SVGSVGElement;
  private readonly labels: HTMLElement;
  private readonly chrome: HTMLElement;
  private readonly marquee: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly zoomWords: HTMLElement;
  private readonly problemEl: HTMLElement;
  private board: Board = emptyBoard();
  private problem: string | null = null;
  private selection = new Set<string>();
  private tool: Tool = 'select';
  /** The colour the next shape gets when one was chosen; null: each kind's own. */
  private colour: BoardColour | null = null;
  private pan: Point = { x: 0, y: 0 };
  private zoom = 1;
  private placed = false;
  private gesture: Gesture | null = null;
  private editing: { id: string; el: HTMLElement } | null = null;
  private space = false;
  private pastes = 0;
  /** The shape an arrow that is being drawn would end at. */
  private target: string | null = null;

  private readonly deps: BoardDeps;

  constructor(deps: BoardDeps) {
    this.deps = deps;
    this.lines = document.createElementNS(SVG, 'svg');
    this.lines.setAttribute('class', 'board-lines');
    this.lines.setAttribute('aria-hidden', 'true');
    this.shapes = h('div', { class: 'board-shapes' });
    this.labels = h('div', { class: 'board-labels' });
    this.chrome = h('div', { class: 'board-chrome' });
    this.world = h('div', { class: 'board-world' }, this.shapes, this.lines, this.labels, this.chrome);
    this.marquee = h('div', { class: 'board-marquee', hidden: true });
    this.view = h('div', { class: 'board-view', attrs: { tabindex: '0', role: 'application', 'aria-label': 'Board' } }, this.world, this.marquee);
    this.tools = h('div', { class: 'board-tools', attrs: { role: 'toolbar', 'aria-label': 'Tools' } });
    this.zoomWords = h('button', { class: 'board-zoom-words', title: 'Actual size', attrs: { 'aria-label': 'Zoom: actual size' }, on: { click: () => this.zoomTo(1) } }, '100%');
    const zoom = h(
      'div',
      { class: 'board-zoom', attrs: { role: 'group', 'aria-label': 'Zoom' } },
      h('button', { class: 'iconbtn sm', title: 'Zoom out', attrs: { 'aria-label': 'Zoom out' }, on: { click: () => this.zoomTo(this.zoom / 1.25) } }, icon('minus', 14)),
      this.zoomWords,
      h('button', { class: 'iconbtn sm', title: 'Zoom in', attrs: { 'aria-label': 'Zoom in' }, on: { click: () => this.zoomTo(this.zoom * 1.25) } }, icon('plus', 14)),
      h('button', { class: 'iconbtn sm', title: 'Show everything', attrs: { 'aria-label': 'Show everything' }, on: { click: () => this.showAll() } }, icon('expand', 14)),
    );
    this.problemEl = h('div', { class: 'board-problem', hidden: true });
    this.el = h('div', { class: 'board' }, this.view, this.tools, zoom, this.problemEl);
    // Placed the first time the view has a size: on a loaded machine the pane may have no size yet when the board is first
    // shown, and a board placed then would keep its origin at the top-left corner.
    const sized = new ResizeObserver(() => {
      if (this.view.clientWidth === 0) return;
      sized.disconnect();
      this.shown();
    });
    sized.observe(this.view);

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

  /** The file's text: read anew when it changed on disk, was undone, or is shown for the first time. */
  setText(text: string): void {
    const read = parseBoard(text);
    this.endEdit(false);
    this.gesture = null;
    this.board = read.board;
    this.problem = read.problem;
    this.selection = new Set([...this.selection].filter((id) => this.board.items.some((item) => item.id === id)));
    this.render();
  }

  /** How many things are on the board, for the pane's status line. */
  get count(): number {
    return this.board.items.length;
  }

  get broken(): boolean {
    return this.problem !== null;
  }

  focus(): void {
    this.view.focus({ preventScroll: true });
  }

  /**
   * A drawing an AI returned (shared/board-ai.ts): applied as one change, what it touched selected, and brought into
   * sight where it landed outside the view.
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

  /** The board is in the page and has a size: the first time, everything on it is brought into sight. */
  shown(): void {
    if (this.placed || this.view.clientWidth === 0) return;
    this.placed = true;
    this.showAll();
  }

  // ----- drawing -----------------------------------------------------------------------------

  private change(board: Board, select?: Iterable<string>): void {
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
    this.world.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    this.world.style.setProperty('--z', String(this.zoom));
    // The grid moves and grows with the board; under a third of its size the dots would run together.
    const step = GRID * 2 * this.zoom * (this.zoom < 0.5 ? 4 : 1);
    this.view.style.backgroundSize = `${step}px ${step}px`;
    this.view.style.backgroundPosition = `${this.pan.x}px ${this.pan.y}px`;
    this.zoomWords.textContent = `${Math.round(this.zoom * 100)}%`;
    this.renderShapes();
    this.renderLines();
    this.renderChrome();
    for (const button of this.tools.querySelectorAll<HTMLElement>('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset['tool'] === this.tool));
    const shown = this.shownColour();
    for (const button of this.tools.querySelectorAll<HTMLElement>('[data-colour]')) button.setAttribute('aria-pressed', String(button.dataset['colour'] === shown));
  }

  /** The colour the strip marks: the one every selected item has, else the one chosen for what comes next. */
  private shownColour(): BoardColour | null {
    const colours = new Set(this.board.items.filter((item) => this.selection.has(item.id)).map((item) => item.colour));
    return colours.size === 1 ? [...colours][0]! : this.selection.size === 0 ? this.colour : null;
  }

  private renderShapes(): void {
    const present = new Map<string, HTMLElement>();
    for (const el of this.shapes.querySelectorAll<HTMLElement>(':scope > .board-shape')) present.set(el.dataset['id'] ?? '', el);
    let before: Element | null = this.shapes.firstElementChild;
    const holds = this.holders();
    for (const item of this.board.items) {
      if (!isShape(item)) continue;
      let el = present.get(item.id);
      present.delete(item.id);
      if (!el) {
        el = h('div', { class: 'board-shape', dataset: { id: item.id } }, this.figure(), h('div', { class: 'board-text', attrs: { spellcheck: 'false' } }));
      }
      // In the order of the board: the later a shape, the further in front.
      if (el !== before) this.shapes.insertBefore(el, before);
      else before = el.nextElementSibling;
      el.className = `board-shape k-${item.kind} c-${item.colour}${this.selection.has(item.id) ? ' selected' : ''}${this.target === item.id ? ' target' : ''}${this.editing?.id === item.id ? ' editing' : ''}${holds.has(item.id) ? ' holds' : ''}`;
      el.style.left = `${item.x}px`;
      el.style.top = `${item.y}px`;
      el.style.width = `${item.w}px`;
      el.style.height = `${item.h}px`;
      const words = el.querySelector<HTMLElement>('.board-text')!;
      // The words that are being typed are the element's own until they are done.
      if (this.editing?.id !== item.id && words.textContent !== item.text) words.textContent = item.text;
      this.drawFigure(el.querySelector<SVGSVGElement>('.board-figure')!, item);
    }
    for (const el of present.values()) el.remove();
  }

  /**
   * The shapes that wholly hold another (a group; the same reading as shared/board-ai.ts): their words stand at their
   * top. Plain text holds nothing. On a board of many hundreds of shapes nothing is marked (the reading is quadratic, and
   * a drag redraws at every move).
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

  /** The outline of a shape, drawn to its size: a rounded box, an ellipse, a diamond. A note is a sheet; plain text has none. */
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

  private readonly gapsId = `board-label-gaps-${(maskCount += 1)}`;

  private renderLines(): void {
    while (this.lines.firstChild) this.lines.firstChild.remove();
    clear(this.labels);
    const groups: SVGGElement[] = [];
    for (const item of this.board.items) {
      if (!isArrow(item)) continue;
      const path = this.pathOf(item);
      if (!path) continue;
      const group = document.createElementNS(SVG, 'g');
      group.setAttribute('class', `board-arrow c-${item.colour}${this.selection.has(item.id) ? ' selected' : ''}`);
      group.dataset['id'] = item.id;
      let stroke: SVGElement;
      if (path.points.length === 2) {
        stroke = document.createElementNS(SVG, 'line');
        for (const [name, value] of Object.entries({ x1: path.points[0]!.x, y1: path.points[0]!.y, x2: path.points[1]!.x, y2: path.points[1]!.y })) stroke.setAttribute(name, String(value));
      } else {
        // Routed at right angles: one line through its bends.
        stroke = document.createElementNS(SVG, 'polyline');
        stroke.setAttribute('points', path.points.map((point) => `${point.x},${point.y}`).join(' '));
      }
      // The head: two short strokes back from the end, at 26 degrees to the last stretch.
      const tip = path.points.at(-1)!;
      const before = path.points.at(-2)!;
      const angle = Math.atan2(tip.y - before.y, tip.x - before.x);
      const head = document.createElementNS(SVG, 'path');
      const back = (turn: number): string => `${tip.x - 11 * Math.cos(angle + turn)},${tip.y - 11 * Math.sin(angle + turn)}`;
      head.setAttribute('d', `M${back(0.45)} L${tip.x},${tip.y} L${back(-0.45)}`);
      group.append(stroke, head);
      this.lines.appendChild(group);
      groups.push(group);
      if (item.text !== '' || this.editing?.id === item.id) {
        const label = h('div', { class: `board-label${this.editing?.id === item.id ? ' editing' : ''}`, dataset: { id: item.id }, attrs: { spellcheck: 'false' } }, item.text);
        label.style.left = `${path.label.x}px`;
        label.style.top = `${path.label.y}px`;
        this.labels.appendChild(label);
      }
    }
    this.gapUnderLabels(groups);
  }

  /**
   * No line runs through a label's words: the label's ground lets the surface show through, so the arrows are masked
   * where a label lies, measured as drawn.
   */
  private gapUnderLabels(groups: readonly SVGGElement[]): void {
    const labels = [...this.labels.querySelectorAll<HTMLElement>('.board-label')];
    if (labels.length === 0 || groups.length === 0) return;
    const far = 100_000;
    const mask = document.createElementNS(SVG, 'mask');
    mask.id = this.gapsId;
    for (const [name, value] of Object.entries({ maskUnits: 'userSpaceOnUse', x: -far, y: -far, width: far * 2, height: far * 2 })) mask.setAttribute(name, String(value));
    const whole = document.createElementNS(SVG, 'rect');
    for (const [name, value] of Object.entries({ x: -far, y: -far, width: far * 2, height: far * 2, fill: 'white' })) whole.setAttribute(name, String(value));
    mask.appendChild(whole);
    for (const label of labels) {
      const w = label.offsetWidth;
      const h = label.offsetHeight;
      const x = Number.parseFloat(label.style.left) - w / 2;
      const y = Number.parseFloat(label.style.top) - h / 2;
      const gap = document.createElementNS(SVG, 'rect');
      for (const [name, value] of Object.entries({ x: x - 2, y, width: w + 4, height: h, rx: 5, fill: 'black' })) gap.setAttribute(name, String(value));
      mask.appendChild(gap);
    }
    const defs = document.createElementNS(SVG, 'defs');
    defs.appendChild(mask);
    this.lines.insertBefore(defs, this.lines.firstChild);
    for (const group of groups) group.setAttribute('mask', `url(#${this.gapsId})`);
  }

  /** What shows that something is selected, and what it can be taken by: corners to size a shape, dots to draw an arrow from it, the ends of an arrow. */
  private renderChrome(): void {
    clear(this.chrome);
    const selected = this.board.items.filter((item) => this.selection.has(item.id));
    const quiet = this.editing !== null || (this.gesture !== null && this.gesture.kind !== 'marquee');
    if (selected.length === 1 && !quiet) {
      const only = selected[0]!;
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
   * How an arrow is drawn: its route at right angles where it is an elbow arrow with a way round
   * (shared/board-layout.ts), else straight from outline to outline; its label's middle. Null for an arrow of no length.
   */
  private pathOf(arrow: BoardArrow): { points: Point[]; label: Point } | null {
    const routed = arrow.route === 'elbow' ? routeBoard(this.board).get(arrow.id) : undefined;
    if (routed && routed.points.length >= 2) {
      const first = routed.points[0]!;
      const last = routed.points.at(-1)!;
      return { points: routed.points, label: routed.label ?? { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 } };
    }
    const line = arrowLine(this.board, arrow);
    return line ? { points: [line.from, line.to], label: { x: (line.from.x + line.to.x) / 2, y: (line.from.y + line.to.y) / 2 } } : null;
  }

  /** The item under a point: an arrow near it first (arrows are drawn above the shapes), else the shape in front. */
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
    // What is under `about` (the middle of the view, unless a pointer says otherwise) stays under it.
    const at = about ?? { x: this.view.clientWidth / 2, y: this.view.clientHeight / 2 };
    this.pan = { x: at.x - ((at.x - this.pan.x) / this.zoom) * next, y: at.y - ((at.y - this.pan.y) / this.zoom) * next };
    this.zoom = next;
    this.render();
  }

  /** Everything on the board in sight, no larger than it is; an empty board shows its origin in the middle. */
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
    this.render();
  }

  /** Makes ids that `board` does not use, and does not make one twice. */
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

  /** A colour for what is selected, and for what is drawn next. */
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
    // A press inside the words that are being typed is the text field's.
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
        // With ⌥ held, what is dragged away is a copy (and a press that drags nowhere leaves none).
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
    if (this.board.items.length >= MAX_ITEMS) return;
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
        break;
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
          // A copy that was taken nowhere is not kept.
          this.board = gesture.origin.board;
          this.selection = gesture.origin.ids;
          this.render();
        } else {
          // A click on one of several that are selected leaves that one selected.
          if (!gesture.shift && this.selection.size > 1) this.selection = new Set([gesture.hit]);
          this.render();
        }
        return;
      case 'resize':
        this.change(this.board);
        return;
      case 'end': {
        // An end that was let go on its arrow's other shape, or on no length at all, goes back.
        const arrow = this.board.items.find((item) => item.id === gesture.id);
        if (arrow && isArrow(arrow) && arrowLine(this.board, arrow)) this.change(withItem<BoardArrow>(this.board, gesture.id, (item) => ({ ...item, from: this.settled(item.from), to: this.settled(item.to) })));
        else {
          this.board = gesture.base;
          this.render();
        }
        return;
      }
      case 'draw': {
        // A click without a drag puts the shape down at its usual size, its middle where the click was.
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
          // Let go on the shape it came from: no arrow.
          this.board = gesture.base;
          this.render();
          return;
        } else if (gesture.quick && from) {
          // Drawn from a shape's dot into the open: another shape like it, joined by the arrow, ready for its words.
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

  /** An end's place of its own, on the grid. */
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
    // On the open board: a note, there, ready for its words.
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
    // A pinch (and a wheel with the modifier) zooms about the pointer; anything else moves the board.
    if (event.ctrlKey || event.metaKey) {
      this.zoomTo(this.zoom * Math.exp(-event.deltaY * 0.01), { x: event.clientX - rect.left, y: event.clientY - rect.top });
      return;
    }
    this.pan = { x: this.pan.x - event.deltaX, y: this.pan.y - event.deltaY };
    this.render();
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

  /** A note, a box and plain text grow downwards with their words while they are typed. */
  private readonly editTyped = (): void => {
    const editing = this.editing;
    const shape = editing ? shapeOf(this.board, editing.id) : null;
    if (!editing || !shape) return;
    const needed = this.heightFor(shape, editing.el);
    if (needed > shape.h) (editing.el.parentElement as HTMLElement).style.height = `${needed}px`;
  };

  /** The height a shape needs for the words in `el`: its own, or more when they do not fit (ellipses and diamonds keep theirs). */
  private heightFor(shape: BoardShape, el: HTMLElement): number {
    if (shape.kind === 'ellipse' || shape.kind === 'diamond') return shape.h;
    // Plain text is as tall as its words (its element takes its height from them).
    if (shape.kind === 'text') return Math.max(GRID * 3, Math.ceil(el.scrollHeight / GRID) * GRID);
    const frame = el.parentElement as HTMLElement;
    const space = frame.clientHeight - el.clientHeight;
    return Math.max(shape.h, Math.ceil((el.scrollHeight + space) / GRID) * GRID);
  }

  /** The words that were typed become the item's (or are thrown away). Plain text with no words is taken off the board. */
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
    // While an input method composes a word, its keys are its own.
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
        this.paste(this.board.items.filter((item) => this.selection.has(item.id)), GRID * 2);
      } else if ((key === 'c' || key === 'x') && this.selection.size > 0) {
        done();
        copied = this.board.items.filter((item) => this.selection.has(item.id)).map((item) => ({ ...item }));
        this.pastes = 0;
        if (key === 'x') this.change(removeItems(this.board, this.selection), []);
      } else if (key === 'v' && copied.length > 0) {
        done();
        this.pastes += 1;
        this.paste(copied, GRID * 3 * this.pastes);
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

  private paste(items: readonly BoardItem[], offset: number): void {
    const copy = copyItems(this.board, items, offset, offset, this.idsFor(this.board));
    if (copy.ids.length > 0) this.change(copy.board, copy.ids);
  }
}
