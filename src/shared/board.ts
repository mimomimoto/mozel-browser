// A board: notes, shapes and arrows on a canvas, kept as a file (`*.board`, JSON) in a folder
// the user chose, like any note. This is what a board is and how its parts lie; the page that
// draws one is renderer/components/board.ts, and the editor opens the file (it holds the text,
// saves it and takes it back from the disk). Pure.

export const BOARD_VERSION = 1;
/** The file's name ends with this. */
export const BOARD_FILE = /\.board$/i;

/** Colours by name, not by value: a board reads on paper and on the dark surface alike. */
export const BOARD_COLOURS = ['plain', 'yellow', 'orange', 'rose', 'violet', 'blue', 'green'] as const;
export type BoardColour = (typeof BOARD_COLOURS)[number];

export const SHAPE_KINDS = ['note', 'box', 'ellipse', 'diamond', 'text'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export interface Point {
  x: number;
  y: number;
}
export interface Box extends Point {
  w: number;
  h: number;
}

export interface BoardShape extends Box {
  id: string;
  kind: ShapeKind;
  text: string;
  colour: BoardColour;
}

/** Where an arrow ends: at a shape (it follows the shape) or at a place of its own. */
export type ArrowEnd = { shape: string } | Point;

export interface BoardArrow {
  id: string;
  kind: 'arrow';
  from: ArrowEnd;
  to: ArrowEnd;
  text: string;
  colour: BoardColour;
  /**
   * How it is drawn: straight from shape to shape (none, as a hand draws it), or `elbow`, routed at right angles around
   * the shapes between its ends with its label on a clear stretch (what an AI's drawing gets, shared/board-layout.ts).
   */
  route?: 'elbow';
}

export type BoardItem = BoardShape | BoardArrow;

/** The items from back to front. */
export interface Board {
  items: BoardItem[];
}

export const GRID = 8;
export const MAX_ITEMS = 2000;
export const MAX_TEXT = 4000;
const FAR = 100_000;
const SMALLEST = 16;
const LARGEST = 4000;

/** How large a shape is when it is put down with a click. */
export const DEFAULT_SIZE: Record<ShapeKind, { w: number; h: number }> = {
  note: { w: 160, h: 120 },
  box: { w: 160, h: 80 },
  ellipse: { w: 144, h: 96 },
  diamond: { w: 152, h: 112 },
  text: { w: 200, h: 32 },
};
export const DEFAULT_COLOUR: Record<ShapeKind, BoardColour> = { note: 'yellow', box: 'plain', ellipse: 'plain', diamond: 'plain', text: 'plain' };

export function emptyBoard(): Board {
  return { items: [] };
}

export function isArrow(item: BoardItem): item is BoardArrow {
  return item.kind === 'arrow';
}
export function isShape(item: BoardItem): item is BoardShape {
  return item.kind !== 'arrow';
}
export function boundTo(end: ArrowEnd): string | null {
  return 'shape' in end ? end.shape : null;
}

export function snap(value: number, grid = GRID): number {
  return Math.round(value / grid) * grid;
}

const within = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const whole = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null);
const idOf = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : null);
const colourOf = (value: unknown): BoardColour => ((BOARD_COLOURS as readonly unknown[]).includes(value) ? (value as BoardColour) : 'plain');
const textOf = (value: unknown): string => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');

function endOf(value: unknown): ArrowEnd | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const shape = idOf(raw['shape']);
  if (shape) return { shape };
  const x = whole(raw['x']);
  const y = whole(raw['y']);
  return x === null || y === null ? null : { x: within(x, -FAR, FAR), y: within(y, -FAR, FAR) };
}

/**
 * A board from the text of its file. An empty file is an empty board. A file that is not a
 * board gives `problem`: the page then shows nothing and writes nothing over it. Inside a board
 * each item is read as data: what does not hold (an unknown kind, an arrow to a shape that is
 * not there, a second item with the same id) is left out.
 */
export function parseBoard(text: string): { board: Board; problem: string | null } {
  if (text.trim() === '') return { board: emptyBoard(), problem: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { board: emptyBoard(), problem: 'This file is not a board: its text is not JSON.' };
  }
  const raw = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  if (!raw || typeof raw['mozel-board'] !== 'number' || !Array.isArray(raw['items'])) return { board: emptyBoard(), problem: 'This file is not a board Mozel can read.' };
  if (raw['mozel-board'] > BOARD_VERSION) return { board: emptyBoard(), problem: 'This board was made by a newer Mozel.' };
  const items: BoardItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw['items'].slice(0, MAX_ITEMS)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const id = idOf(item['id']);
    if (!id || seen.has(id)) continue;
    if (item['kind'] === 'arrow') {
      const from = endOf(item['from']);
      const to = endOf(item['to']);
      if (!from || !to) continue;
      seen.add(id);
      items.push({ id, kind: 'arrow', from, to, text: textOf(item['text']), colour: colourOf(item['colour']), ...(item['route'] === 'elbow' ? { route: 'elbow' as const } : {}) });
      continue;
    }
    if (!(SHAPE_KINDS as readonly unknown[]).includes(item['kind'])) continue;
    const [x, y, w, h] = [whole(item['x']), whole(item['y']), whole(item['w']), whole(item['h'])];
    if (x === null || y === null || w === null || h === null) continue;
    seen.add(id);
    items.push({ id, kind: item['kind'] as ShapeKind, x: within(x, -FAR, FAR), y: within(y, -FAR, FAR), w: within(w, SMALLEST, LARGEST), h: within(h, SMALLEST, LARGEST), text: textOf(item['text']), colour: colourOf(item['colour']) });
  }
  // An arrow holds on to shapes that are there, and not to one shape at both ends.
  const shapes = new Set(items.filter(isShape).map((item) => item.id));
  const held = (end: ArrowEnd): boolean => boundTo(end) === null || shapes.has(boundTo(end)!);
  return { board: { items: items.filter((item) => !isArrow(item) || (held(item.from) && held(item.to) && !(boundTo(item.from) !== null && boundTo(item.from) === boundTo(item.to)))) }, problem: null };
}

/** The text of a board's file: one item to a line, so that two versions can be compared line by line. */
export function serializeBoard(board: Board): string {
  const end = (value: ArrowEnd): ArrowEnd => ('shape' in value ? { shape: value.shape } : { x: Math.round(value.x), y: Math.round(value.y) });
  const lines = board.items.map((item) =>
    JSON.stringify(
      isArrow(item)
        ? { id: item.id, kind: 'arrow', from: end(item.from), to: end(item.to), text: item.text, colour: item.colour, ...(item.route === 'elbow' ? { route: 'elbow' } : {}) }
        : { id: item.id, kind: item.kind, x: Math.round(item.x), y: Math.round(item.y), w: Math.round(item.w), h: Math.round(item.h), text: item.text, colour: item.colour },
    ),
  );
  return `{\n  "mozel-board": ${BOARD_VERSION},\n  "items": [${lines.length > 0 ? `\n    ${lines.join(',\n    ')}\n  ` : ''}]\n}\n`;
}

export function shapeOf(board: Board, id: string): BoardShape | null {
  const item = board.items.find((candidate) => candidate.id === id);
  return item && isShape(item) ? item : null;
}

export function centreOf(box: Box): Point {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/** Where the line from a shape's centre towards `toward` leaves the shape. */
export function outlinePoint(shape: BoardShape, toward: Point): Point {
  const centre = centreOf(shape);
  const dx = toward.x - centre.x;
  const dy = toward.y - centre.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return centre;
  const rx = shape.w / 2;
  const ry = shape.h / 2;
  let t: number;
  if (shape.kind === 'ellipse') t = 1 / Math.hypot(dx / rx, dy / ry);
  else if (shape.kind === 'diamond') t = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
  else t = Math.min(Math.abs(dx) > 0 ? rx / Math.abs(dx) : Infinity, Math.abs(dy) > 0 ? ry / Math.abs(dy) : Infinity);
  return { x: centre.x + dx * t, y: centre.y + dy * t };
}

/** The place an arrow's end aims at: the centre of its shape, or its own place. Null when its shape is gone. */
export function aimOf(board: Board, end: ArrowEnd): Point | null {
  const id = boundTo(end);
  if (id === null) return end as Point;
  const shape = shapeOf(board, id);
  return shape ? centreOf(shape) : null;
}

/** The line an arrow is drawn as: from outline to outline of the shapes it holds on to. Null when it has no length. */
export function arrowLine(board: Board, arrow: BoardArrow): { from: Point; to: Point } | null {
  const a = aimOf(board, arrow.from);
  const b = aimOf(board, arrow.to);
  if (!a || !b) return null;
  const fromShape = boundTo(arrow.from) !== null ? shapeOf(board, boundTo(arrow.from)!) : null;
  const toShape = boundTo(arrow.to) !== null ? shapeOf(board, boundTo(arrow.to)!) : null;
  const from = fromShape ? outlinePoint(fromShape, b) : a;
  const to = toShape ? outlinePoint(toShape, a) : b;
  return Math.hypot(to.x - from.x, to.y - from.y) < 1 ? null : { from, to };
}

export function insideShape(shape: BoardShape, point: Point): boolean {
  const centre = centreOf(shape);
  const dx = Math.abs(point.x - centre.x) / (shape.w / 2);
  const dy = Math.abs(point.y - centre.y) / (shape.h / 2);
  if (shape.kind === 'ellipse') return dx * dx + dy * dy <= 1;
  if (shape.kind === 'diamond') return dx + dy <= 1;
  return dx <= 1 && dy <= 1;
}

function distanceToLine(point: Point, a: Point, b: Point): number {
  const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = length === 0 ? 0 : within(((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length, 0, 1);
  return Math.hypot(point.x - (a.x + t * (b.x - a.x)), point.y - (a.y + t * (b.y - a.y)));
}

/** The item in front at `point`: a shape the point lies in, an arrow it lies within `slop` of. */
export function itemAt(board: Board, point: Point, slop = 6): BoardItem | null {
  for (let index = board.items.length - 1; index >= 0; index -= 1) {
    const item = board.items[index]!;
    if (isShape(item)) {
      if (insideShape(item, point)) return item;
      continue;
    }
    const line = arrowLine(board, item);
    if (line && distanceToLine(point, line.from, line.to) <= slop) return item;
  }
  return null;
}

/** The shape in front at `point`, leaving `except` out (an arrow does not end at the shape it starts from). */
export function shapeAt(board: Board, point: Point, except: string | null = null): BoardShape | null {
  for (let index = board.items.length - 1; index >= 0; index -= 1) {
    const item = board.items[index]!;
    if (isShape(item) && item.id !== except && insideShape(item, point)) return item;
  }
  return null;
}

export function boxOf(board: Board, item: BoardItem): Box | null {
  if (isShape(item)) return { x: item.x, y: item.y, w: item.w, h: item.h };
  const line = arrowLine(board, item);
  if (!line) return null;
  const x = Math.min(line.from.x, line.to.x);
  const y = Math.min(line.from.y, line.to.y);
  return { x, y, w: Math.abs(line.to.x - line.from.x), h: Math.abs(line.to.y - line.from.y) };
}

/** The box around the items named (all of them when none is named); null for nothing. */
export function boundsOf(board: Board, ids?: ReadonlySet<string>): Box | null {
  let out: Box | null = null;
  for (const item of board.items) {
    if (ids && !ids.has(item.id)) continue;
    const box = boxOf(board, item);
    if (!box) continue;
    if (!out) {
      out = { ...box };
      continue;
    }
    const right = Math.max(out.x + out.w, box.x + box.w);
    const bottom = Math.max(out.y + out.h, box.y + box.h);
    out.x = Math.min(out.x, box.x);
    out.y = Math.min(out.y, box.y);
    out.w = right - out.x;
    out.h = bottom - out.y;
  }
  return out;
}

/** The items that lie wholly inside `area`. */
export function itemsIn(board: Board, area: Box): string[] {
  return board.items
    .filter((item) => {
      const box = boxOf(board, item);
      return box !== null && box.x >= area.x && box.y >= area.y && box.x + box.w <= area.x + area.w && box.y + box.h <= area.y + area.h;
    })
    .map((item) => item.id);
}

const shifted = (end: ArrowEnd, dx: number, dy: number): ArrowEnd => ('shape' in end ? end : { x: end.x + dx, y: end.y + dy });

/** The items named, moved. An arrow that is named moves the ends it holds by itself; an end at a shape goes where the shape goes. */
export function moveItems(board: Board, ids: ReadonlySet<string>, dx: number, dy: number): Board {
  return {
    items: board.items.map((item) => {
      if (!ids.has(item.id)) return item;
      if (isArrow(item)) return { ...item, from: shifted(item.from, dx, dy), to: shifted(item.to, dx, dy) };
      return { ...item, x: within(item.x + dx, -FAR, FAR), y: within(item.y + dy, -FAR, FAR) };
    }),
  };
}

/** Without the items named, and without the arrows that held on to a shape among them. */
export function removeItems(board: Board, ids: ReadonlySet<string>): Board {
  const gone = (end: ArrowEnd): boolean => boundTo(end) !== null && ids.has(boundTo(end)!);
  return { items: board.items.filter((item) => !ids.has(item.id) && !(isArrow(item) && (gone(item.from) || gone(item.to)))) };
}

/**
 * Copies of the items named, in front of everything, moved by (dx, dy). An arrow among them
 * holds on to the copy of a shape that was copied with it, and to the shape itself otherwise.
 * `newId` makes an id that is not in use. Returns the board and the ids of the copies.
 */
export function copyItems(board: Board, source: readonly BoardItem[], dx: number, dy: number, newId: () => string): { board: Board; ids: string[] } {
  const room = MAX_ITEMS - board.items.length;
  const taken = source.slice(0, Math.max(0, room));
  const copyOf = new Map<string, string>();
  for (const item of taken) copyOf.set(item.id, newId());
  const there = new Set(board.items.filter(isShape).map((item) => item.id));
  const rebound = (end: ArrowEnd): ArrowEnd | null => {
    const id = boundTo(end);
    if (id === null) return shifted(end, dx, dy);
    if (copyOf.has(id)) return { shape: copyOf.get(id)! };
    return there.has(id) ? end : null;
  };
  const copies: BoardItem[] = [];
  for (const item of taken) {
    const id = copyOf.get(item.id)!;
    if (isShape(item)) {
      copies.push({ ...item, id, x: item.x + dx, y: item.y + dy });
      continue;
    }
    const from = rebound(item.from);
    const to = rebound(item.to);
    if (from && to) copies.push({ ...item, id, from, to });
  }
  return { board: { items: [...board.items, ...copies] }, ids: copies.map((item) => item.id) };
}

/** The items named, in front of all others (or behind them), in the order they had. */
export function restack(board: Board, ids: ReadonlySet<string>, where: 'front' | 'back'): Board {
  const named = board.items.filter((item) => ids.has(item.id));
  const rest = board.items.filter((item) => !ids.has(item.id));
  return { items: where === 'front' ? [...rest, ...named] : [...named, ...rest] };
}

/** One item replaced by a changed copy of itself. */
export function withItem<T extends BoardItem>(board: Board, id: string, change: (item: T) => T): Board {
  return { items: board.items.map((item) => (item.id === id ? change(item as T) : item)) };
}

/** A shape's box after one of its corners was dragged to `point`: the opposite corner stays, and it keeps a least size. */
export function resized(shape: Box, corner: 'nw' | 'ne' | 'sw' | 'se', point: Point, least = SMALLEST): Box {
  const left = corner === 'nw' || corner === 'sw';
  const top = corner === 'nw' || corner === 'ne';
  const fixedX = left ? shape.x + shape.w : shape.x;
  const fixedY = top ? shape.y + shape.h : shape.y;
  const w = within(left ? fixedX - point.x : point.x - fixedX, least, LARGEST);
  const h = within(top ? fixedY - point.y : point.y - fixedY, least, LARGEST);
  return { x: left ? fixedX - w : fixedX, y: top ? fixedY - h : fixedY, w, h };
}
