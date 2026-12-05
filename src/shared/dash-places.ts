// Where each part of the dashboard stands, free in place and in size. A part (the Launcher or a widget) has a place in
// board units: the board is always 48
// units wide (a unit is a 48th of its width) and as long as it needs to be (a unit is a style's row pitch over eight:
// 22.25 pt in Quiet Desk). 48 divides into halves, thirds, quarters, sixths and eighths, so tidy layouts stay possible,
// while a step of a unit (about 24 to 40 pt across, 20 down) is too fine to read as a cell. Nothing here packs by itself:
// a gap stays where the user leaves it. Pure: no DOM, no clock.

/** A part's place: its left and top, its width and height, in board units. */
export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Places = Record<string, Place>;
/** The least a part may be: its width and height in units. */
export interface Least {
  w: number;
  h: number;
}

/** The board's width in units. */
export const UNITS = 48;
/** The tallest a part may be, in units (48: six of the old rows). */
export const MAX_H = 48;
/** The deepest a part's top may stand (a board longer than this is a file gone wrong, not a layout). */
export const MAX_Y = 2000;
/** One column of the old four-column board in units across, one of its rows in units down. */
export const OLD_COL = 12;
export const OLD_ROW = 8;

/** Whether two places share any of the board (touching edges do not). */
export function overlaps(a: Place, b: Place): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Whether two places are the same. */
export function samePlace(a: Place | undefined, b: Place | undefined): boolean {
  return a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** A place kept within the board and its part's range: at least `least`, at most the board's width and `MAX_H`. */
export function clampPlace(place: Place, least: Least): Place {
  const w = Math.max(Math.min(least.w, UNITS), Math.min(UNITS, Math.round(place.w)));
  const h = Math.max(Math.min(least.h, MAX_H), Math.min(MAX_H, Math.round(place.h)));
  const x = Math.max(0, Math.min(UNITS - w, Math.round(place.x)));
  const y = Math.max(0, Math.min(MAX_Y, Math.round(place.y)));
  return { x, y, w, h };
}

/** The ids in reading order: by their tops, then their lefts (then their ids, so that the order is always the same). */
export function readingOrder(places: Places): string[] {
  return Object.keys(places).sort((a, b) => places[a]!.y - places[b]!.y || places[a]!.x - places[b]!.x || (a < b ? -1 : a > b ? 1 : 0));
}

/** The board's depth: the lowest bottom of any part (0 for none). */
export function bottomOf(places: Places): number {
  let bottom = 0;
  for (const place of Object.values(places)) bottom = Math.max(bottom, place.y + place.h);
  return bottom;
}

/** Puts `place` below every place of `settled` it overlaps, as little as it takes (it only moves down). */
function below(place: Place, settled: readonly Place[]): Place {
  const out = { ...place };
  for (let moved = true; moved; ) {
    moved = false;
    for (const one of settled)
      if (overlaps(out, one)) {
        out.y = one.y + one.h;
        moved = true;
      }
  }
  return out;
}

/**
 * The layout with the part `id` at `place` and every part in its way moved down only as far as it must, worked out from
 * `base` (the layout a drag began with) every time: a part pushed aside comes back once the drag moves on, and nothing
 * that was pushed stays pushed. A part that is not in the way does not move; a gap stays a gap.
 */
export function settle(base: Places, id: string, place: Place): Places {
  const out: Places = { [id]: { ...place } };
  const settled: Place[] = [out[id]!];
  for (const other of readingOrder(base)) {
    if (other === id) continue;
    const moved = below(base[other]!, settled);
    out[other] = moved;
    settled.push(moved);
  }
  return out;
}

/** Whether a part of this size may stand at `x`, `y` among `places` (but `skip`). */
function freeAt(places: Places, x: number, y: number, w: number, h: number, skip?: string): boolean {
  const at = { x, y, w, h };
  for (const [id, place] of Object.entries(places)) if (id !== skip && overlaps(at, place)) return false;
  return true;
}

/** The first place where a part of this size fits, scanning from the top, each row from the left. */
export function firstFree(places: Places, w: number, h: number, skip?: string): { x: number; y: number } {
  const width = Math.min(UNITS, w);
  const deepest = bottomOf(places);
  for (let y = 0; y <= deepest; y += 1) for (let x = 0; x + width <= UNITS; x += 1) if (freeAt(places, x, y, width, h, skip)) return { x, y };
  return { x: 0, y: deepest };
}

/**
 * The free place for a part of this size nearest to `at` (its top left wanted there): `at` itself when it fits. A step
 * across counts about as much as one and a half down, as a unit across is wider than one down on most boards.
 */
export function nearestFree(places: Places, w: number, h: number, at: { x: number; y: number }, skip?: string): { x: number; y: number } {
  const width = Math.min(UNITS, w);
  const want = { x: Math.max(0, Math.min(UNITS - width, Math.round(at.x))), y: Math.max(0, Math.round(at.y)) };
  if (freeAt(places, want.x, want.y, width, h, skip)) return want;
  const deepest = Math.max(bottomOf(places), want.y);
  let best: { x: number; y: number } | null = null;
  let bestCost = Infinity;
  for (let y = 0; y <= deepest; y += 1)
    for (let x = 0; x + width <= UNITS; x += 1) {
      const cost = ((x - want.x) * 1.5) ** 2 + (y - want.y) ** 2;
      if (cost < bestCost && freeAt(places, x, y, width, h, skip)) {
        best = { x, y };
        bestCost = cost;
      }
    }
  return best ?? { x: want.x, y: deepest };
}

/** Tidy Up: every vertical gap closed. In reading order each part rises as far as it can; none moves sideways. */
export function tidy(places: Places): Places {
  const out: Places = {};
  const settled: Place[] = [];
  for (const id of readingOrder(places)) {
    const place = places[id]!;
    let top = 0;
    for (const one of settled) if (one.x < place.x + place.w && place.x < one.x + one.w) top = Math.max(top, one.y + one.h);
    const risen = { ...place, y: Math.min(place.y, top) };
    out[id] = risen;
    settled.push(risen);
  }
  return out;
}

/** A narrow board: one column, the parts in reading order, each as wide as the board and as tall as it is. */
export function stacked(places: Places): Places {
  const out: Places = {};
  let y = 0;
  for (const id of readingOrder(places)) {
    const place = places[id]!;
    out[id] = { x: 0, y, w: UNITS, h: place.h };
    y += place.h;
  }
  return out;
}

/** The ids whose places differ between two layouts (one that is in one only counts too). */
export function changedIds(a: Places, b: Places): string[] {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...ids].filter((id) => !samePlace(a[id], b[id]));
}

/**
 * A board of the old form laid out as its stylesheet did: four columns, each part in its order at the first cell from the
 * top left where its span fits (CSS grid's `grid-auto-flow: row dense`), then scaled to units (a column 12, a row 8). The
 * board looks as it did after the update, only as wide as the stage.
 */
export function fromFlow(order: readonly string[], spans: Readonly<Record<string, { cols: number; rows: number }>>, columns = 4): Places {
  const taken: boolean[][] = [];
  const free = (row: number, col: number, cols: number, rows: number): boolean => {
    for (let r = row; r < row + rows; r += 1) for (let c = col; c < col + cols; c += 1) if (taken[r]?.[c]) return false;
    return true;
  };
  const out: Places = {};
  for (const id of order) {
    const span = spans[id] ?? { cols: 1, rows: 1 };
    const cols = Math.max(1, Math.min(columns, span.cols));
    const rows = Math.max(1, span.rows);
    for (let row = 0; out[id] === undefined; row += 1)
      for (let col = 0; col + cols <= columns; col += 1) {
        if (!free(row, col, cols, rows)) continue;
        for (let r = row; r < row + rows; r += 1) for (let c = col; c < col + cols; c += 1) (taken[r] ??= [])[c] = true;
        out[id] = { x: col * OLD_COL, y: row * OLD_ROW, w: cols * OLD_COL, h: rows * OLD_ROW };
        break;
      }
  }
  return out;
}

/**
 * A set of places made whole for the parts `ids` (in the order a missing one is placed): a place of a part not there is
 * dropped, each one kept within the board and its part's range, two that overlap settled in reading order (the later
 * moves down), and a part without a place put at the first free place for the size it wants.
 */
export function wholePlaces(places: Readonly<Record<string, Place | undefined>>, ids: readonly string[], least: (id: string) => Least, wanted: (id: string) => Least): Places {
  const kept: Places = {};
  for (const id of ids) {
    const place = places[id];
    if (place) kept[id] = clampPlace(place, least(id));
  }
  const out: Places = {};
  const settled: Place[] = [];
  for (const id of readingOrder(kept)) {
    const place = below(kept[id]!, settled);
    out[id] = place;
    settled.push(place);
  }
  for (const id of ids) {
    if (out[id]) continue;
    const size = clampPlace({ x: 0, y: 0, ...wanted(id) }, least(id));
    out[id] = { ...size, ...firstFree(out, size.w, size.h) };
  }
  return out;
}

/** Whether no two places of a layout overlap. */
export function noOverlap(places: Places): boolean {
  const all = Object.values(places);
  for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) if (overlaps(all[i]!, all[j]!)) return false;
  return true;
}
