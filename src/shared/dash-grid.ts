// The dashboard's grid: widgets take a few sizes and fall into place by themselves, as widgets and icons on an
// iPhone's home screen do. The board is a grid of
// as many columns as its width holds (each at least `COLUMN_LEAST` pt), always an even number but for one (the sizes are
// one, two and four columns wide: an odd column would stand empty beside a row of Medium ones), rows of a style's row
// pitch. An iPhone's home screen is two Small widgets across; Mozel's default window holds two columns, a wide one eight. A part (the
// Launcher or a widget) takes one of five sizes, in cells: Small 1 × 1, Medium 2 × 1, Large 2 × 2, Wide 4 × 1 and Extra
// large 4 × 2 (iPadOS's small, medium, large and extra large, with Wide for what reads across: the Launcher, a list, a
// trend). Each part keeps the cell the user put it in (`fit`, `place` below); `pack`, which lays
// an order into the grid densely, is kept for a board that has no places yet (one of an older Mozel, a preset just
// applied): it is placed so once, by the first window that shows it, and kept from then on. Pure: no DOM, no clock.

import type { Size } from './widgets.ts';

/** A part's room in cells: columns across, rows down. */
export interface GridSpan {
  cols: number;
  rows: number;
}
/** Where a part stands in the grid: its first column and row, and its room. */
export interface Cell extends GridSpan {
  col: number;
  row: number;
}
export type Cells = Record<string, Cell>;

/** The narrowest a column may be, in pt: a Small widget's figure and its title fit at this width in every style. */
export const COLUMN_LEAST = 200;
/** The most columns a board has, however wide it is. */
export const COLUMNS_MAX = 12;
/** A row in board units down (a style's row pitch over eight: `--dash-uh`), as a row of the first board was. */
export const ROW_UNITS = 8;

/** Each size's room on a board wide enough for it. */
export const SIZE_SPAN: Readonly<Record<Size, GridSpan>> = { S: { cols: 1, rows: 1 }, M: { cols: 2, rows: 1 }, L: { cols: 2, rows: 2 }, W: { cols: 4, rows: 1 }, XL: { cols: 4, rows: 2 } };
/** The sizes from the smallest to the largest: the order the keys and the handle step through. */
export const SIZE_ORDER: readonly Size[] = ['S', 'M', 'L', 'W', 'XL'];
export const SIZE_NAMES: Readonly<Record<Size, string>> = { S: 'Small', M: 'Medium', L: 'Large', W: 'Wide', XL: 'Extra Large' };

/** How many columns a board of this width (pt) holds, with this gutter between two columns: 1, or an even number up to `COLUMNS_MAX`. */
export function columnsFor(width: number, gutter = 0): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  const fit = Math.min(COLUMNS_MAX, Math.floor((width + gutter) / (COLUMN_LEAST + gutter)));
  return fit < 2 ? 1 : fit - (fit % 2);
}

/** The widest a column is drawn, in pt: past it the board stops growing and stands in the middle of the page. */
export const COLUMN_MOST = 420;
/** The smallest the board is drawn, scaled as a whole: a column of `COLUMN_LEAST` seen at 140 pt, its words at 70 %. */
export const ZOOM_LEAST = 0.7;
/** The column widths between which a row keeps the style's pitch; outside them it scales with the column. */
export const ROW_EVEN: readonly [number, number] = [240, 360];

/** How a board is drawn at a width: its columns, a column's width in its own pt, the scale it is drawn at, its rows' scale. */
export interface BoardFit {
  columns: number;
  /** A column's pitch in the board's own pt (before `zoom`). */
  cell: number;
  /** The board drawn smaller as a whole (CSS `zoom`): 1, or between `ZOOM_LEAST` and 1. */
  zoom: number;
  /** The style's row pitch times this. */
  rows: number;
  /** The board is as wide as its columns at `COLUMN_MOST` and stands in the middle. */
  capped: boolean;
  /** Too narrow even scaled: the columns this width holds, the places fitted to them (see "Another width" below). */
  reflowed: boolean;
}

/**
 * How a board arranged at `arranged` columns (null: not placed yet, it takes what this width holds) is drawn on a board
 * `width` pt wide with this gutter, so that the arrangement stays the same as the window changes size. It keeps
 * its columns, and so every part its cell: a column narrows with the window down to `COLUMN_LEAST`; narrower, the board is
 * drawn smaller as a whole (the same picture, smaller) down to `ZOOM_LEAST`; narrower still, the columns this width holds
 * (a re-flow). Wider, columns grow to `COLUMN_MOST`, then the board stands in the middle. Rows keep the
 * style's pitch while a column is 240 to 360 pt and scale with it outside that, so shapes stay near what was arranged. Pure.
 */
export function boardFit(width: number, gutter: number, arranged: number | null): BoardFit {
  const holds = columnsFor(width - gutter, gutter);
  const columns = Math.max(1, Math.min(COLUMNS_MAX, Math.floor(arranged ?? holds)));
  const rowsOf = (cell: number): number => (cell < ROW_EVEN[0] ? Math.max(COLUMN_LEAST, cell) / ROW_EVEN[0] : cell > ROW_EVEN[1] ? cell / ROW_EVEN[1] : 1);
  if (!(width > 0)) return { columns, cell: COLUMN_LEAST, zoom: 1, rows: 1, capped: false, reflowed: false };
  const each = width / columns;
  if (each > COLUMN_MOST) return { columns, cell: COLUMN_MOST, zoom: 1, rows: rowsOf(COLUMN_MOST), capped: true, reflowed: false };
  if (each >= COLUMN_LEAST || columns === 1) return { columns, cell: each, zoom: 1, rows: rowsOf(each), capped: false, reflowed: false };
  const zoom = each / COLUMN_LEAST;
  if (zoom >= ZOOM_LEAST) return { columns, cell: COLUMN_LEAST, zoom, rows: rowsOf(COLUMN_LEAST), capped: false, reflowed: false };
  const cell = width / holds;
  return { columns: holds, cell, zoom: 1, rows: rowsOf(cell), capped: false, reflowed: true };
}

/** A size's room on a board of `columns` columns: never wider than the board (its rows are kept). */
export function spanIn(size: Size, columns: number): GridSpan {
  const span = SIZE_SPAN[size];
  return { cols: Math.max(1, Math.min(columns, span.cols)), rows: span.rows };
}

/**
 * The parts laid into the grid in their order: each at the first cell, scanning rows from the top and each row from the
 * left, where its room is free (CSS grid's dense flow). No two overlap; a part never stands wider than the board.
 */
export function pack(order: readonly string[], spanOf: (id: string) => GridSpan, columns: number): Cells {
  const cols = Math.max(1, Math.floor(columns));
  const taken: boolean[][] = [];
  const free = (row: number, col: number, span: GridSpan): boolean => {
    for (let r = row; r < row + span.rows; r += 1) for (let c = col; c < col + span.cols; c += 1) if (taken[r]?.[c]) return false;
    return true;
  };
  const out: Cells = {};
  for (const id of order) {
    if (out[id]) continue;
    const want = spanOf(id);
    const span = { cols: Math.max(1, Math.min(cols, Math.floor(want.cols))), rows: Math.max(1, Math.floor(want.rows)) };
    for (let row = 0; out[id] === undefined; row += 1)
      for (let col = 0; col + span.cols <= cols; col += 1) {
        if (!free(row, col, span)) continue;
        for (let r = row; r < row + span.rows; r += 1) for (let c = col; c < col + span.cols; c += 1) (taken[r] ??= [])[c] = true;
        out[id] = { col, row, ...span };
        break;
      }
  }
  return out;
}

/** How many rows the grid has: the lowest bottom of any part (0 for none). */
export function rowsOf(cells: Cells): number {
  let rows = 0;
  for (const cell of Object.values(cells)) rows = Math.max(rows, cell.row + cell.rows);
  return rows;
}

/** Whether two cells share any of the grid. */
export function cellsOverlap(a: Cell, b: Cell): boolean {
  return a.col < b.col + b.cols && b.col < a.col + a.cols && a.row < b.row + b.rows && b.row < a.row + a.rows;
}

// ----- free places -----------------------------------------------------------------------------------
//
// A board keeps each part's cell (`Spot`: its column and row) for the column count it was arranged at; nothing slides to
// fill a gap. Three rules, each the same everywhere:
//
//   - **Landing** (`place`): a part put on cells another holds trades places with it when the two are the same size
//     and the other fits where the first came from; otherwise every part in its way moves straight down, just far
//     enough, and so on below. Nothing ever moves up or sideways, and nothing that is not in the way moves.
//   - **Another width** (`fit`): at the same column count the places are drawn as kept; wider, as kept (room to the
//     right); narrower, a part that still fits stays where it is, and one that crosses the right edge goes to the first
//     free cell at or below its row, from the left, in reading order. What is drawn there is not written back until the
//     user arranges something at that width.
//   - **A new part without a place** (`below`): at the left, under every part.

/** Where a part stands: its first column and row. */
export interface Spot {
  col: number;
  row: number;
}
export type Spots = Record<string, Spot>;

/** The most rows a board holds (a part's row is kept under this). */
export const ROWS_MAX = 400;

/** The parts in reading order: by row from the top, in a row from the left. */
export function readingOrder(spots: Readonly<Record<string, Spot>>): string[] {
  return Object.keys(spots).sort((a, b) => spots[a]!.row - spots[b]!.row || spots[a]!.col - spots[b]!.col || (a < b ? -1 : a > b ? 1 : 0));
}

/** Each part's spot, without its room. */
export function spotsOf(cells: Cells): Spots {
  const out: Spots = {};
  for (const [id, cell] of Object.entries(cells)) out[id] = { col: cell.col, row: cell.row };
  return out;
}

/** A span kept to a board of `columns` columns. */
function within(span: GridSpan, columns: number): GridSpan {
  return { cols: Math.max(1, Math.min(columns, Math.floor(span.cols))), rows: Math.max(1, Math.floor(span.rows)) };
}

/** A cell kept to the board: its left edge where its room still fits, never above the first row. */
function clampCell(col: number, row: number, span: GridSpan, columns: number): Cell {
  return { col: Math.max(0, Math.min(columns - span.cols, Math.round(col))), row: Math.max(0, Math.min(ROWS_MAX - 1, Math.round(row))), ...span };
}

/** The cell moved down until it overlaps none of `settled` (each step to the bottom of what it still meets). */
function down(cell: Cell, settled: readonly Cell[]): Cell {
  const out = { ...cell };
  for (;;) {
    let bottom = -1;
    for (const one of settled) if (cellsOverlap(out, one)) bottom = Math.max(bottom, one.row + one.rows);
    if (bottom === -1) return out;
    out.row = bottom;
  }
}

/** Whether a part of `span` at `spot` meets none of `cells` (but those named in `except`). */
export function isFree(cells: Cells, spot: Spot, span: GridSpan, columns: number, except: readonly string[] = []): boolean {
  const cell = { ...spot, ...within(span, columns) };
  if (cell.col < 0 || cell.row < 0 || cell.col + cell.cols > columns) return false;
  return Object.entries(cells).every(([id, one]) => except.includes(id) || !cellsOverlap(cell, one));
}

/**
 * The parts at their kept spots on a board of `columns` columns (each at its room there, `spanOf`): see "Another
 * width" above. No two overlap; the result is the same for the same input.
 */
export function fit(spots: Readonly<Record<string, Spot>>, spanOf: (id: string) => GridSpan, columns: number): Cells {
  const cols = Math.max(1, Math.floor(columns));
  const out: Cells = {};
  const settled: Cell[] = [];
  for (const id of readingOrder(spots)) {
    const spot = spots[id]!;
    const span = within(spanOf(id), cols);
    let cell: Cell;
    if (spot.col + span.cols <= cols) cell = down(clampCell(spot.col, spot.row, span, cols), settled);
    else {
      // It crosses the right edge: the first free cell at or below its row, from the left.
      cell = clampCell(0, spot.row, span, cols);
      for (let row = cell.row; ; row += 1) {
        const free = Array.from({ length: cols - span.cols + 1 }, (_, col) => ({ col, row, ...span })).find((one) => !settled.some((other) => cellsOverlap(one, other)));
        if (free) {
          cell = free;
          break;
        }
      }
    }
    out[id] = cell;
    settled.push(cell);
  }
  return out;
}

/**
 * The board with `id` landed at `at` (its top left) at the room `span`: see "Landing" above. `cells` is the board as it
 * stands (with `id` where it was, if it was on it). Kept to the board's columns.
 */
export function place(cells: Cells, id: string, at: Spot, span: GridSpan, columns: number): Cells {
  const cols = Math.max(1, Math.floor(columns));
  const room = within(span, cols);
  const landed = clampCell(at.col, at.row, room, cols);
  const from = cells[id];
  const others = Object.keys(cells).filter((one) => one !== id);
  const hit = others.filter((one) => cellsOverlap(landed, cells[one]!));
  // The same size, and room where the first came from: the two trade places.
  if (from && hit.length === 1) {
    const other = cells[hit[0]!]!;
    const back = { ...other, col: from.col, row: from.row };
    if (other.cols === landed.cols && other.rows === landed.rows && back.col + back.cols <= cols && !cellsOverlap(back, landed) && others.every((one) => one === hit[0] || !cellsOverlap(back, cells[one]!))) {
      const out: Cells = { ...cells, [id]: landed, [hit[0]!]: back };
      return out;
    }
  }
  const out: Cells = { [id]: landed };
  const settled: Cell[] = [landed];
  // The others from the top: each stays, or moves straight down just past what it meets.
  const order = readingOrder(Object.fromEntries(others.map((one) => [one, cells[one]!])));
  for (const one of order) {
    const cell = down(cells[one]!, settled);
    out[one] = cell;
    settled.push(cell);
  }
  return out;
}

/** Where a part with no place of its own goes: at the left, under every part. */
export function below(cells: Cells): Spot {
  return { col: 0, row: rowsOf(cells) };
}

/** The offered size whose room on this board is nearest to `cols` by `rows` (a handle let go there); ties to the smaller. */
export function nearestSize(offered: readonly Size[], cols: number, rows: number, columns: number): Size {
  let best: Size = offered[0] ?? 'M';
  let bestCost = Infinity;
  for (const size of SIZE_ORDER) {
    if (!offered.includes(size)) continue;
    const span = spanIn(size, columns);
    const cost = Math.abs(span.cols - cols) + Math.abs(span.rows - rows);
    if (cost < bestCost) {
      best = size;
      bestCost = cost;
    }
  }
  return best;
}

/** The next offered size up (`+1`) or down (`-1`) from `size`, or null at the end. */
export function stepSize(offered: readonly Size[], size: Size, by: 1 | -1): Size | null {
  const sizes = SIZE_ORDER.filter((one) => offered.includes(one));
  const at = sizes.indexOf(size);
  if (at === -1) return sizes[0] ?? null;
  return sizes[at + by] ?? null;
}
