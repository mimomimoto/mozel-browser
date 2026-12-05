// The dashboard's grid (shared/dash-grid.ts): columns by width, five sizes, an order packed at the first free cell
// (what a board without places is drawn by), never overlapping, never wider than the board; free places (a part stays
// where it is put, the landing rule, another column count); the sizes a handle and the keys step through.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { below, boardFit, cellsOverlap, columnsFor, COLUMN_LEAST, COLUMN_MOST, fit, isFree, nearestSize, pack, place, readingOrder, rowsOf, SIZE_SPAN, spanIn, spotsOf, stepSize, ZOOM_LEAST, type BoardFit, type Cells, type GridSpan } from '../src/shared/dash-grid.ts';
import type { Size } from '../src/shared/widgets.ts';

const of = (sizes: Record<string, Size>, columns: number) => (id: string): GridSpan => spanIn(sizes[id]!, columns);
const pick = ({ columns, cell, zoom, capped, reflowed }: BoardFit) => ({ columns, cell, zoom, capped, reflowed });
const noOverlap = (cells: Cells): boolean => {
  const all = Object.values(cells);
  return all.every((a, i) => all.every((b, j) => i === j || !cellsOverlap(a, b)));
};

test('the columns follow the width: at least 200 pt each, one or an even number up to 12', () => {
  assert.equal(COLUMN_LEAST, 200);
  assert.equal(columnsFor(0), 1);
  assert.equal(columnsFor(400, 14), 1);
  assert.equal(columnsFor(COLUMN_LEAST * 2 + 14, 14), 2);
  // Room for three is two (a third column would stand empty beside Medium ones); for five, four.
  assert.equal(columnsFor(686, 14), 2);
  assert.equal(columnsFor(1000, 14), 4);
  assert.equal(columnsFor(1100, 14), 4);
  assert.equal(columnsFor(1960, 14), 8);
  assert.equal(columnsFor(10_000, 14), 12);
  for (let width = 100; width < 4000; width += 37) {
    const n = columnsFor(width, 14);
    assert.ok(n === 1 || n % 2 === 0, `${width}: ${n}`);
  }
});

test('a size’s room: S 1×1, M 2×1, L 2×2, W 4×1, XL 4×2, never wider than the board (its rows kept)', () => {
  assert.deepEqual(SIZE_SPAN, { S: { cols: 1, rows: 1 }, M: { cols: 2, rows: 1 }, L: { cols: 2, rows: 2 }, W: { cols: 4, rows: 1 }, XL: { cols: 4, rows: 2 } });
  assert.deepEqual(spanIn('XL', 3), { cols: 3, rows: 2 });
  assert.deepEqual(spanIn('L', 1), { cols: 1, rows: 2 });
  assert.deepEqual(spanIn('S', 1), { cols: 1, rows: 1 });
});

test('packing keeps the order, puts each part at the first free cell, fills a gap with what fits after it, and nothing overlaps', () => {
  // 4 columns: L takes the top left 2×2; the W after it cannot stand beside it (2 left) and goes under; the two S fill
  // the gap beside L, in their order.
  const sizes: Record<string, Size> = { a: 'L', b: 'W', c: 'S', d: 'S', e: 'M' };
  const cells = pack(['a', 'b', 'c', 'd', 'e'], of(sizes, 4), 4);
  assert.deepEqual(cells, {
    a: { col: 0, row: 0, cols: 2, rows: 2 },
    b: { col: 0, row: 2, cols: 4, rows: 1 },
    c: { col: 2, row: 0, cols: 1, rows: 1 },
    d: { col: 3, row: 0, cols: 1, rows: 1 },
    e: { col: 2, row: 1, cols: 2, rows: 1 },
  });
  assert.equal(rowsOf(cells), 3);
  assert.equal(noOverlap(cells), true);
  // Another order, another layout: the order is what the user sets.
  const other = pack(['c', 'a', 'b', 'd', 'e'], of(sizes, 4), 4);
  assert.deepEqual(other['c'], { col: 0, row: 0, cols: 1, rows: 1 });
  assert.deepEqual(other['a'], { col: 1, row: 0, cols: 2, rows: 2 });
});

test('packing at every column count from 1 to 12: no overlap, every part within the board, each once', () => {
  const sizes: Record<string, Size> = {};
  const all: Size[] = ['S', 'M', 'L', 'W', 'XL'];
  const order = Array.from({ length: 23 }, (_, i) => `p${i}`);
  order.forEach((id, i) => (sizes[id] = all[(i * 7) % 5]!));
  for (let columns = 1; columns <= 12; columns += 1) {
    const cells = pack([...order, 'p0'], of(sizes, columns), columns);
    assert.equal(Object.keys(cells).length, order.length, `${columns}`);
    assert.equal(noOverlap(cells), true, `${columns}`);
    for (const cell of Object.values(cells)) assert.equal(cell.col + cell.cols <= columns, true, `${columns}`);
  }
  // One column: everything stacked in its order, each as tall as its size.
  const one = pack(['a', 'b', 'c'], of({ a: 'L', b: 'S', c: 'XL' }, 1), 1);
  assert.deepEqual([one['a']!.row, one['b']!.row, one['c']!.row], [0, 2, 3]);
});

/** Cells as "id col row" words, in reading order: what a board looks like, in one line. */
const words = (cells: Cells): string => readingOrder(cells).map((id) => `${id} ${cells[id]!.col} ${cells[id]!.row}`).join(', ');

test('free places: a part put on an empty cell far from the others stays there, and a gap stays a gap', () => {
  const sizes: Record<string, Size> = { a: 'M', b: 'S', c: 'S' };
  const base = pack(['a', 'b', 'c'], of(sizes, 4), 4);
  assert.equal(words(base), 'a 0 0, b 2 0, c 3 0');
  // c carried to the fifth row: it stands there, and its cell at the top stays empty (nothing slides into it).
  const moved = place(base, 'c', { col: 3, row: 4 }, SIZE_SPAN.S, 4);
  assert.equal(words(moved), 'a 0 0, b 2 0, c 3 4');
  // Drawn again at the same count, every part is where it was put.
  assert.deepEqual(fit(spotsOf(moved), of(sizes, 4), 4), moved);
  // b taken off: its cell stays empty, nothing moves.
  const rest: Cells = { ...moved };
  delete rest['b'];
  assert.deepEqual(fit(spotsOf(rest), of(sizes, 4), 4), rest);
  // A new part with no place goes at the left under every part.
  assert.deepEqual(below(moved), { col: 0, row: 5 });
  assert.equal(isFree(moved, { col: 3, row: 0 }, SIZE_SPAN.S, 4), true);
  assert.equal(isFree(moved, { col: 2, row: 0 }, SIZE_SPAN.M, 4), false);
});

test('the landing rule: the same size trades places; else what is in the way moves straight down just enough, and nothing else moves', () => {
  const sizes: Record<string, Size> = { a: 'M', b: 'M', c: 'S', d: 'S', e: 'W' };
  // a b / c d . . / e (4 columns: a and b Medium side by side, c and d Small under a, e Wide under them).
  const base: Cells = { a: { col: 0, row: 0, cols: 2, rows: 1 }, b: { col: 2, row: 0, cols: 2, rows: 1 }, c: { col: 0, row: 1, cols: 1, rows: 1 }, d: { col: 1, row: 1, cols: 1, rows: 1 }, e: { col: 0, row: 2, cols: 4, rows: 1 } };
  // a onto b (the same size): they trade.
  assert.equal(words(place(base, 'a', { col: 2, row: 0 }, SIZE_SPAN.M, 4)), 'b 0 0, a 2 0, c 0 1, d 1 1, e 0 2');
  // c onto d (the same size): they trade; a and b do not move.
  assert.equal(words(place(base, 'c', { col: 1, row: 1 }, SIZE_SPAN.S, 4)), 'a 0 0, b 2 0, d 0 1, c 1 1, e 0 2');
  // b onto c and d (not its size): both move down below it, and e below them; a stays, b's old cells stay empty.
  assert.equal(words(place(base, 'b', { col: 0, row: 1 }, SIZE_SPAN.M, 4)), 'a 0 0, b 0 1, c 0 2, d 1 2, e 0 3');
  // c to an empty cell: only c moves.
  assert.equal(words(place(base, 'c', { col: 3, row: 1 }, SIZE_SPAN.S, 4)), 'a 0 0, b 2 0, d 1 1, c 3 1, e 0 2');
  // Past the right edge it is kept inside: a Medium at column 3 of 4 stands at 2.
  assert.equal(place(base, 'c', { col: 3, row: 5 }, SIZE_SPAN.M, 4)['c']!.col, 2);
  // Grown in place (d to Medium): what it now covers moves down; nothing moves up.
  assert.equal(words(place(base, 'd', { col: 1, row: 1 }, SIZE_SPAN.M, 4)), 'a 0 0, b 2 0, c 0 1, d 1 1, e 0 2');
  assert.equal(words(place(base, 'c', { col: 0, row: 1 }, SIZE_SPAN.L, 4)), 'a 0 0, b 2 0, c 0 1, d 1 3, e 0 4');
  // A new part (not on the board) dropped on a: a moves down, and what is under it.
  assert.equal(words(place(base, 'n', { col: 0, row: 0 }, SIZE_SPAN.S, 4)), 'n 0 0, b 2 0, a 0 1, c 0 2, d 1 2, e 0 3');
  for (const [id, col, row] of [['a', 1, 3], ['e', 0, 0], ['c', 2, 0], ['d', 0, 0]] as const) assert.ok(noOverlap(place(base, id, { col, row }, spanIn(sizes[id]!, 4), 4)), `${id} to ${col} ${row}`);
});

test('another column count: wider keeps every place; narrower keeps what still fits and moves only what crosses the edge, in reading order', () => {
  const sizes: Record<string, Size> = { a: 'S', b: 'S', c: 'S', d: 'S', w: 'W', m: 'M' };
  const four = pack(['a', 'b', 'c', 'd', 'w', 'm'], of(sizes, 4), 4);
  assert.equal(words(four), 'a 0 0, b 1 0, c 2 0, d 3 0, w 0 1, m 0 2');
  // Wider (eight): the places are kept; the Wide one is as wide as four columns there.
  const eight = fit(spotsOf(four), of(sizes, 8), 8);
  assert.equal(words(eight), words(four));
  assert.equal(eight['w']!.cols, 4);
  // Narrower (two): a and b stay; c and d cross the edge and take the first free cells at or below their row, from the
  // left; the Wide one (two wide there) and the Medium one move down past them.
  const two = fit(spotsOf(four), of(sizes, 2), 2);
  assert.equal(words(two), 'a 0 0, b 1 0, c 0 1, d 1 1, w 0 2, m 0 3');
  assert.ok(noOverlap(two));
  // A board packed at four and drawn at two is what packing at two drew for the same order (the old board looks the same).
  assert.equal(words(two), words(pack(['a', 'b', 'c', 'd', 'w', 'm'], of(sizes, 2), 2)));
  // A gap made at four stays at four, and is not filled at two either by a part that still fits.
  const gap = place(four, 'b', { col: 1, row: 5 }, SIZE_SPAN.S, 4);
  assert.equal(fit(spotsOf(gap), of(sizes, 2), 2)['b']!.row, 5);
  // Back to four: as it was arranged.
  assert.deepEqual(fit(spotsOf(gap), of(sizes, 4), 4), gap);
  // Overlapping places (a hand-edited file) are settled: the later in reading order moves down.
  assert.ok(noOverlap(fit({ a: { col: 0, row: 0 }, m: { col: 0, row: 0 } }, of(sizes, 4), 4)));
});

test('the sizes a handle and the keys step through: only those offered, nearest to the room the hand left', () => {
  const list: Size[] = ['M', 'L', 'W', 'XL'];
  assert.equal(nearestSize(list, 1, 1, 8), 'M');
  assert.equal(nearestSize(list, 2, 2, 8), 'L');
  assert.equal(nearestSize(list, 4, 1, 8), 'W');
  assert.equal(nearestSize(list, 5, 3, 8), 'XL');
  assert.equal(nearestSize(['S', 'M'], 3, 3, 8), 'M');
  assert.equal(stepSize(list, 'M', 1), 'L');
  assert.equal(stepSize(list, 'XL', 1), null);
  assert.equal(stepSize(list, 'M', -1), null);
  assert.equal(stepSize(['S', 'M'], 'L', 1), 'S');
});

test('another window width keeps the columns the board was arranged at: narrower columns, then the whole drawn smaller, then a re-flow only past 70 %', () => {
  // Arranged at four: from 1680 pt (420 a column) down to 800 (200) the four columns stay, at their width.
  for (const width of [1680, 1240, 1000, 800]) assert.deepEqual(pick(boardFit(width, 10, 4)), { columns: 4, cell: width / 4, zoom: 1, capped: false, reflowed: false });
  // Narrower: still four columns, drawn at 200 pt and the whole scaled, down to 70 % (a column seen at 140 pt).
  const scaled = boardFit(640, 10, 4);
  assert.deepEqual(pick(scaled), { columns: 4, cell: COLUMN_LEAST, zoom: 0.8, capped: false, reflowed: false });
  assert.equal(boardFit(560, 10, 4).zoom, ZOOM_LEAST);
  // Narrower still: the columns the width holds (the places fitted to them, as for another width).
  assert.deepEqual(pick(boardFit(540, 10, 4)), { columns: columnsFor(530, 10), cell: 540 / columnsFor(530, 10), zoom: 1, capped: false, reflowed: true });
  // Wider than 420 a column: the board stops at 420 each and stands in the middle.
  assert.deepEqual(pick(boardFit(2400, 10, 4)), { columns: 4, cell: COLUMN_MOST, zoom: 1, capped: true, reflowed: false });
  // Eight columns arranged on a wide window, seen on a 1240 pt board: still eight, scaled (155 pt a column).
  const eight = boardFit(1240, 10, 8);
  assert.equal(eight.columns, 8);
  assert.ok(Math.abs(eight.zoom - 0.775) < 1e-9);
  // A board not placed yet takes what its width holds, as before.
  assert.equal(boardFit(1240, 10, null).columns, columnsFor(1230, 10));
  // Rows keep the style's pitch for columns of 240 to 360 pt, and scale with a column outside it.
  assert.equal(boardFit(1200, 10, 4).rows, 1);
  assert.equal(boardFit(1680, 10, 4).rows, 420 / 360);
  assert.equal(boardFit(880, 10, 4).rows, 220 / 240);
  assert.equal(boardFit(640, 10, 4).rows, 200 / 240);
});
