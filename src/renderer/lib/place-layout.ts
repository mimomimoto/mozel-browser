// Layout of the harness picture (components/harness-place.ts): clusters in a ring round the face, pushed apart until
// nothing overlaps, the open part's list under its cluster (which grows to hold it). In a narrow column, the face on
// top and clusters in rows under it. A link's card goes where nothing is written, and its line takes the route that
// crosses the fewest words. Pure (numbers in, boxes out, no DOM) so tests can check it.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LayoutItem {
  key: string;
  /** The diameter of its mark. */
  d: number;
}

export interface LayoutCluster {
  id: string;
  /** Its head's words ("context ≈1.9k"), for its width. */
  head: string;
  items: LayoutItem[];
  /**
   * The part opened in place: its list's row count, whether a "+N more" line follows, and how many link cards stand
   * above the list (`band`: those with no free place beside their part).
   */
  open: { key: string; rows: number; more: boolean; band?: number } | null;
}

export interface PlacedItem {
  key: string;
  /** The centre of its mark. */
  x: number;
  y: number;
  d: number;
  /** Where its name stands, under the mark. */
  label: Box;
}

export interface PlacedCluster {
  id: string;
  box: Box;
  head: Box;
  items: PlacedItem[];
  /** The open part's list, in the box under the pebbles. */
  list: Box | null;
  /** Room above the list for link cards, one under another (`BAND_ROW` each). */
  band: Box | null;
}

export interface PlaceLayout {
  W: number;
  H: number;
  /** The face's centre, and the box of the face with its name and number under it. */
  face: { x: number; y: number; box: Box };
  clusters: PlacedCluster[];
  /** The narrow layout: the face on top, clusters in rows under it. */
  column: boolean;
}

/** Sizes: a pebble column, a pebble row, the head, a list row, the line under a list. */
export const CELL = 108;
const ROW_H = 70;
const HEAD_H = 32;
const LIST_ROW = 30;
const LIST_MORE = 24;
/** A link card in the band above a list, with the gap under it. */
export const BAND_ROW = 48;
/** Line height of the name under a pebble. */
const LABEL_H = 16;
/** Below this width the picture is a column. */
const COLUMN_BELOW = 600;
const PAD = 6;
const GAP = 16;

/** An estimate of a line's width (system sans at `px`), so boxes are made wide enough. */
export function textWidth(text: string, px = 12): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) ?? 0) > 0x2e7f ? px : px * 0.56;
  return width;
}

function size(cluster: LayoutCluster, maxCols: number, W: number): { cols: number; rows: number; w: number; h: number; listH: number; bandH: number } {
  const n = Math.max(1, cluster.items.length);
  const want = n <= 3 ? n : n === 4 ? 2 : 3;
  const cols = Math.max(1, Math.min(want, maxCols));
  const rows = Math.ceil(n / cols);
  let w = Math.max(cols * CELL + 20, textWidth(cluster.head, 12.5) + 30);
  let h = HEAD_H + rows * ROW_H + 4;
  let listH = 0;
  let bandH = 0;
  if (cluster.open) {
    listH = cluster.open.rows * LIST_ROW + (cluster.open.more ? LIST_MORE : 0) + 12;
    bandH = (cluster.open.band ?? 0) * BAND_ROW;
    w = Math.max(w, Math.min(W - 2 * PAD, 340));
    h += listH + bandH;
  }
  return { cols, rows, w: Math.min(w, W - 2 * PAD), h, listH, bandH };
}

function placeItems(cluster: LayoutCluster, box: Box, cols: number, rows: number, listH: number, bandH = 0): { items: PlacedItem[]; list: Box | null; band: Box | null } {
  const items: PlacedItem[] = [];
  const n = cluster.items.length;
  const width = cols * CELL;
  cluster.items.forEach((item, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const inRow = Math.min(cols, n - row * cols);
    const x0 = box.x + (box.w - width) / 2 + ((cols - inRow) * CELL) / 2;
    const x = x0 + col * CELL + CELL / 2;
    const y = box.y + HEAD_H + row * ROW_H + 20;
    items.push({ key: item.key, x, y, d: item.d, label: { x: x - (CELL - 8) / 2, y: y + item.d / 2 + 4, w: CELL - 8, h: LABEL_H } });
  });
  const top = box.y + HEAD_H + rows * ROW_H;
  const band = cluster.open && bandH > 0 ? { x: box.x + 12, y: top + 4, w: box.w - 24, h: bandH - 8 } : null;
  const list = cluster.open ? { x: box.x + 12, y: top + bandH, w: box.w - 24, h: listH - 8 } : null;
  return { items, list, band };
}

const overlap = (a: Box, b: Box, pad = 0): boolean => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;

/** The picture's layout at a width: a ring round the face, or a column when narrow. */
export function layoutPlace(clusters: ReadonlyArray<LayoutCluster>, width: number, face: { w: number; h: number } = { w: 150, h: 120 }): PlaceLayout {
  const W = Math.max(240, Math.floor(width));
  const maxCols = Math.max(1, Math.floor((W - 2 * PAD - 20) / CELL));
  if (W < COLUMN_BELOW || clusters.length === 0) {
    // The face on top, then clusters in centred rows, each as wide as it needs; an open one takes a row.
    const faceBox = { x: (W - face.w) / 2, y: 8, w: face.w, h: face.h };
    let y = faceBox.y + faceBox.h + 10;
    const out: PlacedCluster[] = [];
    const sized = clusters.map((one) => ({ one, s: size(one, maxCols, W) }));
    let at = 0;
    while (at < sized.length) {
      const row: typeof sized = [];
      let used = 0;
      while (at < sized.length) {
        const next = sized[at]!;
        const wide = next.one.open !== null;
        if (row.length > 0 && (wide || row.some((one) => one.one.open !== null) || used + 12 + next.s.w > W - 2 * PAD)) break;
        row.push(next);
        used += (row.length > 1 ? 12 : 0) + next.s.w;
        at += 1;
      }
      const tall = Math.max(...row.map((one) => one.s.h));
      let x = (W - used) / 2;
      for (const { one, s } of row) {
        const box = { x, y, w: s.w, h: tall };
        const { items, list, band } = placeItems(one, { ...box, h: s.h }, s.cols, s.rows, s.listH, s.bandH);
        out.push({ id: one.id, box, head: { x: box.x + 14, y: box.y + 8, w: textWidth(one.head, 12.5) + 4, h: 18 }, items, list, band });
        x += s.w + 12;
      }
      y += tall + 12;
    }
    return { W, H: Math.ceil(y + 4), face: { x: W / 2, y: faceBox.y + 36, box: faceBox }, clusters: out, column: true };
  }
  const H0 = 560;
  const cx = W / 2;
  const cy = H0 / 2;
  const Rx = W * 0.31;
  // Fewer clusters stand nearer the face: a ring of three is not spread over the height of one of eight.
  const Ry = Math.min(205, 110 + clusters.length * 14);
  const boxes = clusters.map((one, index) => {
    const s = size(one, maxCols, W);
    const a = -Math.PI / 2 + (index / clusters.length) * Math.PI * 2;
    return { one, s, x: cx + Rx * Math.cos(a) - s.w / 2, y: cy + Ry * Math.sin(a) - s.h / 2, w: s.w, h: s.h };
  });
  const faceBox = { x: cx - face.w / 2, y: cy - face.h / 2, w: face.w, h: face.h };
  const clampX = (b: Box): void => {
    b.x = Math.max(PAD, Math.min(W - b.w - PAD, b.x));
  };
  for (const b of boxes) clampX(b);
  // Push overlapping boxes apart along the axis of least overlap (the other axis at an edge); the face stays.
  for (let round = 0; round < 240; round++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      const A = boxes[i]!;
      const others: Array<Box & { fixed?: boolean }> = [...boxes.slice(i + 1), { ...faceBox, fixed: true }];
      for (const B of others) {
        const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x) + GAP;
        const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y) + GAP;
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const dx = A.x + A.w / 2 - (B.x + B.w / 2);
        const dy = A.y + A.h / 2 - (B.y + B.h / 2);
        const kA = B.fixed ? 1 : 0.5;
        const kB = B.fixed ? 0 : 0.5;
        if (ox <= oy) {
          const ax = A.x;
          const bx = B.x;
          const m = (dx >= 0 ? 1 : -1) * ox;
          A.x += m * kA;
          if (!B.fixed) B.x -= m * kB;
          clampX(A);
          if (!B.fixed) clampX(B);
          if (Math.abs(A.x - ax) + Math.abs(B.x - bx) < ox * 0.5) {
            const n = (dy >= 0 ? 1 : -1) * oy;
            A.y += n * kA;
            if (!B.fixed) B.y -= n * kB;
          }
        } else {
          const n = (dy >= 0 || (dy === 0 && i % 2 === 0) ? 1 : -1) * oy;
          A.y += n * kA;
          if (!B.fixed) B.y -= n * kB;
        }
      }
    }
    if (!moved) break;
  }
  const minY = Math.min(faceBox.y, ...boxes.map((b) => b.y));
  const shift = 8 - minY;
  faceBox.y += shift;
  const out: PlacedCluster[] = boxes.map((b) => {
    const box = { x: b.x, y: b.y + shift, w: b.w, h: b.h };
    const { items, list, band } = placeItems(b.one, box, b.s.cols, b.s.rows, b.s.listH, b.s.bandH);
    return { id: b.one.id, box, head: { x: box.x + 14, y: box.y + 8, w: textWidth(b.one.head, 12.5) + 4, h: 18 }, items, list, band };
  });
  const bottom = Math.max(faceBox.y + faceBox.h, ...out.map((c) => c.box.y + c.box.h));
  return { W, H: Math.ceil(bottom + 10), face: { x: cx, y: faceBox.y + 36, box: faceBox }, clusters: out, column: false };
}

// ----- a link's card and its line --------------------------------------------------------------------------------

/**
 * Where a link's card goes: the nearest spot round its anchor (below its name, beside, above, then further out) that
 * covers no word (`hard`), no placed card and not the list; over a pebble (`soft`) only if nothing else is free.
 */
export function placeCard(anchor: { x: number; y: number; r: number }, card: { w: number; h: number }, hard: ReadonlyArray<Box>, soft: ReadonlyArray<Box>, placed: ReadonlyArray<Box>, bounds: { W: number; H: number }): Box;
export function placeCard(anchor: { x: number; y: number; r: number }, card: { w: number; h: number }, hard: ReadonlyArray<Box>, soft: ReadonlyArray<Box>, placed: ReadonlyArray<Box>, bounds: { W: number; H: number }, onlyFree: true): Box | null;
export function placeCard(anchor: { x: number; y: number; r: number }, card: { w: number; h: number }, hard: ReadonlyArray<Box>, soft: ReadonlyArray<Box>, placed: ReadonlyArray<Box>, bounds: { W: number; H: number }, onlyFree = false): Box | null {
  const { x: ax, y: ay, r } = anchor;
  const { w, h } = card;
  const spots: Array<[number, number]> = [
    [ax - w / 2, ay + r + 24],
    [ax + r + 12, ay - h / 2],
    [ax - r - 12 - w, ay - h / 2],
    [ax - w / 2, ay - r - h - 8],
  ];
  for (let d = 46; d <= 320; d += 22) for (let t = 0; t < 16; t++) spots.push([ax + Math.cos((t / 16) * Math.PI * 2) * d * 1.3 - w / 2, ay + Math.sin((t / 16) * Math.PI * 2) * d - h / 2]);
  for (const strict of onlyFree ? [true] : [true, false]) {
    for (const [x, y] of spots) {
      const box = { x, y, w, h };
      if (x < 4 || y < 4 || x + w > bounds.W - 4 || y + h > bounds.H - 4) continue;
      if (hard.some((one) => overlap(box, one, 3)) || placed.some((one) => overlap(box, one, 6))) continue;
      if (strict && soft.some((one) => overlap(box, one, 2))) continue;
      return box;
    }
  }
  if (onlyFree) return null;
  return { x: Math.max(4, Math.min(bounds.W - w - 4, ax - w / 2)), y: Math.max(4, Math.min(bounds.H - h - 4, ay + r + 24)), w, h };
}

type Point = { x: number; y: number };
type Segment = { kind: 'line'; to: Point } | { kind: 'curve'; c1: Point; c2: Point; to: Point };

function pathOf(start: Point, segments: ReadonlyArray<Segment>): string {
  const n = (v: number): string => String(Math.round(v * 10) / 10);
  return `M${n(start.x)} ${n(start.y)} ${segments.map((s) => (s.kind === 'line' ? `L${n(s.to.x)} ${n(s.to.y)}` : `C${n(s.c1.x)} ${n(s.c1.y)} ${n(s.c2.x)} ${n(s.c2.y)} ${n(s.to.x)} ${n(s.to.y)}`)).join(' ')}`;
}

function samples(start: Point, segments: ReadonlyArray<Segment>, step = 3): Point[] {
  const out: Point[] = [start];
  let from = start;
  for (const s of segments) {
    const length = Math.hypot(s.to.x - from.x, s.to.y - from.y) + (s.kind === 'curve' ? Math.hypot(s.c1.x - from.x, s.c1.y - from.y) : 0);
    const count = Math.max(2, Math.ceil(length / step));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      if (s.kind === 'line') out.push({ x: from.x + (s.to.x - from.x) * t, y: from.y + (s.to.y - from.y) * t });
      else {
        const u = 1 - t;
        out.push({ x: u * u * u * from.x + 3 * u * u * t * s.c1.x + 3 * u * t * t * s.c2.x + t * t * t * s.to.x, y: u * u * u * from.y + 3 * u * u * t * s.c1.y + 3 * u * t * t * s.c2.y + t * t * t * s.to.y });
      }
    }
    from = s.to;
  }
  return out;
}

const inside = (p: Point, b: Box): boolean => p.x > b.x - 1 && p.x < b.x + b.w + 1 && p.y > b.y - 1 && p.y < b.y + b.h + 1;

/**
 * The line from a row of the open list to a card: a few shapes are tried (a curve, round the list's gutter, gutter then
 * curve, an arc) and the one crossing the fewest words is kept. Returns the words it still crosses, which get a plate
 * of the ground under them so the line passes beneath.
 */
export function routeWire(row: Box, card: Box, hard: ReadonlyArray<Box>, list: Box | null): { d: string; crossed: number[] } {
  const side = card.x + card.w / 2 >= row.x + row.w / 2 ? 1 : -1;
  const s = { x: side > 0 ? row.x + row.w : row.x, y: row.y + row.h / 2 };
  const e = { x: side > 0 ? card.x : card.x + card.w, y: card.y + card.h / 2 };
  const t = { x: card.x + card.w / 2, y: e.y > s.y ? card.y : card.y + card.h };
  const g = list ? (side > 0 ? list.x + list.w + 10 : list.x - 10) : s.x + side * 10;
  const pull = Math.max(30, Math.abs(e.x - s.x) / 2);
  const shapes: Segment[][] = [
    [{ kind: 'curve', c1: { x: s.x + side * pull, y: s.y }, c2: { x: e.x - side * pull, y: e.y }, to: e }],
    [{ kind: 'line', to: { x: g, y: s.y } }, { kind: 'line', to: { x: g, y: e.y } }, { kind: 'line', to: e }],
    [{ kind: 'line', to: { x: g, y: s.y } }, { kind: 'curve', c1: { x: g + side * 40, y: s.y }, c2: { x: t.x, y: t.y + (t.y > s.y ? -60 : 60) }, to: t }],
    [{ kind: 'curve', c1: { x: s.x + side * 60, y: s.y - 80 }, c2: { x: t.x, y: t.y - 80 * Math.sign(t.y - s.y || 1) }, to: t }],
  ];
  let best = { d: pathOf(s, shapes[0]!), crossed: [] as number[], cost: Infinity };
  for (const shape of shapes) {
    const points = samples(s, shape);
    let cost = 0;
    const crossed = new Set<number>();
    hard.forEach((box, index) => {
      const hits = points.filter((p) => inside(p, box)).length;
      if (hits > 0) {
        cost += hits;
        crossed.add(index);
      }
    });
    if (cost < best.cost) best = { d: pathOf(s, shape), crossed: [...crossed], cost };
  }
  return { d: best.d, crossed: best.crossed };
}

/** A link between two rows of one list: a bracket in the gutter on the side with room, and where its word goes. */
export function bracket(a: Box, b: Box, list: Box, W: number, word: { w: number; h: number }): { d: string; at: Box } {
  const right = list.x + list.w + 14 + word.w < W;
  const gx = right ? list.x + list.w + 10 : list.x - 10;
  const ax = right ? a.x + a.w : a.x;
  const bx = right ? b.x + b.w : b.x;
  const ay = a.y + a.h / 2;
  const by = b.y + b.h / 2;
  const at = { x: right ? gx + 6 : gx - 6 - word.w, y: (ay + by) / 2 - word.h / 2, w: word.w, h: word.h };
  return { d: `M${ax} ${ay} H${gx} V${by} H${bx}`, at: { ...at, x: Math.max(4, Math.min(W - word.w - 4, at.x)) } };
}

/**
 * What must stay readable (`hard`: cluster heads, pebble names, the open list, the face, and any caller boxes) and what
 * a card may cover only when nothing else is free (`soft`: the pebbles). Each word box carries its key
 * ("head:<cluster>" or the item's key) so a line's crossings can be found.
 */
export function boxesOf(L: PlaceLayout, more: ReadonlyArray<Box> = []): { hard: Array<Box & { key?: string }>; soft: Box[] } {
  const hard: Array<Box & { key?: string }> = [];
  const soft: Box[] = [];
  for (const one of L.clusters) {
    hard.push({ ...one.head, key: `head:${one.id}` });
    for (const item of one.items) {
      hard.push({ ...item.label, key: item.key });
      soft.push({ x: item.x - item.d / 2, y: item.y - item.d / 2, w: item.d, h: item.d });
    }
    if (one.list) hard.push(one.list);
  }
  hard.push(L.face.box, ...more);
  return { hard, soft };
}

/** A row of the open list by its index. */
export function rowBox(list: Box, index: number): Box {
  return { x: list.x, y: list.y + 6 + index * LIST_ROW, w: list.w, h: LIST_ROW - 4 };
}
