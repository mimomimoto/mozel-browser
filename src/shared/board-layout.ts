// A diagram laid out by Mozel, its arrows routed and their labels placed.
//
// The AI gives a drawing's structure (shapes, the group each stands in, arrows, labels) and Mozel places it:
//
// - `layoutDiagram`: a layered layout (Sugiyama: cycles broken, ranks by longest path, a placeholder in every rank a long
//   arrow passes, crossings reduced by barycentre sweeps, places by isotonic regression towards the neighbours), done
//   group by group from the inside out, so that a group is one block in the layer that holds it and is sized to its
//   members, with room at its top for its title. The gap between two ranks leaves room for the longest label in it.
// - `routeBoard`: each arrow drawn as `route: 'elbow'` is routed orthogonally around every shape that is not one of its
//   ends or a group that holds an end (A* over the lines along the shapes' sides and the channels between them, a bend
//   and a stretch shared with another arrow cost extra), from a port on a side of its first shape to one on its last.
// - its label is placed on a stretch of its route where it sits on no shape, on no group's title and on no other label.
//
// Sizes of words are estimated from their characters (no DOM here); the estimate errs on the wide side. Pure.

import { GRID, isArrow, isShape, snap, type Board, type BoardArrow, type BoardShape, type Box, type Point } from './board.ts';

export type LayoutDirection = 'right' | 'down';

/** Padding inside a group, and the room at its top for its title. */
export const GROUP_PAD = 24;
export const GROUP_HEAD = 40;
/** The space between two shapes of one rank, and the least between two ranks. */
const NODE_GAP = 32;
const RANK_GAP_MIN = 72;
/** The room an arrow keeps from a shape it passes, and the length of its first and last stretch. */
const MARGIN = 14;
/** What a bend costs, in points of length. */
const BEND = 30;
/** Two arrows nearer than this side by side read as one. */
const NEAR = 12;

// ----- words -----

const wide = (code: number): boolean => code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f300);

/** The width of one line of words at `size` points (a CJK character a full em, others a little over half). */
export function wordsWidth(text: string, size: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    width += wide(code) ? size * 1.02 : /[A-Z]/.test(char) ? size * 0.68 : /[mwMW@]/.test(char) ? size * 0.82 : /[il.,:;'|!]/.test(char) ? size * 0.32 : size * 0.58;
  }
  return width;
}

/** An arrow's label as the board draws it (12.5 pt, 6 pt either side, one line a row): its box around its middle. */
export function labelSize(text: string): { w: number; h: number } {
  const lines = text.split('\n');
  return { w: Math.ceil(Math.max(14, ...lines.map((line) => wordsWidth(line, 12.5))) + 12), h: Math.ceil(lines.length * 17 + 2) };
}

/** A group's title (13 pt, bold, 12 pt in from its left): how wide it is. */
function titleWidth(text: string): number {
  const first = text.split('\n')[0] ?? '';
  return Math.ceil(wordsWidth(first, 13) * 1.06) + 24;
}

/** The band at a group's top its title stands in: no arrow runs through it, no label lies on it. */
export function titleBand(group: Box & { text: string }): Box | null {
  if (group.text.trim() === '') return null;
  return { x: group.x, y: group.y, w: Math.min(group.w, titleWidth(group.text)), h: Math.min(group.h, GROUP_HEAD - 6) };
}

/** A size for a shape that its words fit: wider for longer words (to 320), taller for more lines. */
export function fittedSize(kind: BoardShape['kind'], text: string, least: { w: number; h: number }): { w: number; h: number } {
  const inset = kind === 'note' ? 28 : kind === 'ellipse' || kind === 'diamond' ? 0.7 : 24;
  const lines = text.split('\n');
  const longest = Math.max(0, ...lines.map((line) => wordsWidth(line, 14)));
  const room = (w: number): number => (inset < 1 ? w * inset : w - inset);
  let w = least.w;
  while (room(w) < longest && w < 320) w += GRID;
  const perLine = Math.max(1, room(w));
  const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(wordsWidth(line, 14) / perLine)), 0);
  const h = Math.max(least.h, snap(rows * 19.4 + (kind === 'note' ? 28 : 20) + (kind === 'ellipse' || kind === 'diamond' ? 24 : 0) + GRID / 2));
  return { w: snap(w), h };
}

// ----- the layout -----

export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  /** The group it stands in (an id among the nodes), or null. */
  parent: string | null;
  /** A group: sized to its members, its own size is not used. */
  group: boolean;
  text: string;
}

export interface LayoutEdge {
  from: string;
  to: string;
  text: string;
}

interface Member {
  id: string;
  w: number;
  h: number;
  dummy: boolean;
}

/**
 * Places a diagram: every node's box, top-left at (0, 0) for the whole. Groups are sized to their members; a node whose
 * parent is not among the nodes stands at the top. Edges between nodes of different groups count, in each group, between
 * the members that hold their ends.
 */
export function layoutDiagram(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[], direction: LayoutDirection = 'right'): Map<string, Box> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parentOf = (id: string): string | null => {
    const parent = byId.get(id)?.parent ?? null;
    return parent !== null && byId.has(parent) && byId.get(parent)!.group ? parent : null;
  };
  // A parent chain that loops is cut where it comes back.
  const safeParent = new Map<string, string | null>();
  for (const node of nodes) {
    const seen = new Set([node.id]);
    let parent = parentOf(node.id);
    let cursor = parent;
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = parentOf(cursor);
    }
    if (cursor !== null) parent = null;
    safeParent.set(node.id, parent);
  }
  const children = new Map<string | null, string[]>();
  for (const node of nodes) {
    const parent = safeParent.get(node.id) ?? null;
    const list = children.get(parent) ?? [];
    list.push(node.id);
    children.set(parent, list);
  }
  const chain = (id: string): string[] => {
    const out = [id];
    let parent = safeParent.get(id) ?? null;
    while (parent !== null) {
      out.push(parent);
      parent = safeParent.get(parent) ?? null;
    }
    return out;
  };
  const out = new Map<string, Box>();
  const across = direction === 'right';

  /** Lays out the members of `parent` (null: the top), returns the size of what they take; boxes relative to (0, 0). */
  const level = (parent: string | null): { w: number; h: number; boxes: Map<string, Box> } => {
    const ids = children.get(parent) ?? [];
    const boxes = new Map<string, Box>();
    const size = new Map<string, { w: number; h: number }>();
    for (const id of ids) {
      const node = byId.get(id)!;
      if (node.group) {
        const inner = level(id);
        const titleRoom = titleWidth(node.text);
        const w = snap(Math.max(inner.w + GROUP_PAD * 2, titleRoom + GROUP_PAD, GRID * 12) + GRID / 2 - 0.01);
        const h = snap(Math.max(inner.h + GROUP_HEAD + GROUP_PAD, GRID * 8) + GRID / 2 - 0.01);
        const shift = { x: Math.round((w - GROUP_PAD * 2 - inner.w) / 2 / GRID) * GRID + GROUP_PAD, y: GROUP_HEAD };
        for (const [inside, box] of inner.boxes) boxes.set(inside, { ...box, x: box.x + shift.x, y: box.y + shift.y });
        size.set(id, { w, h });
      } else size.set(id, { w: node.w, h: node.h });
    }
    // The member of this level that holds an end, for every edge.
    const here = new Set(ids);
    const rep = (id: string): string | null => chain(id).find((one) => here.has(one)) ?? null;
    const links: Array<{ from: string; to: string; label: number }> = [];
    for (const edge of edges) {
      if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
      const a = rep(edge.from);
      const b = rep(edge.to);
      if (a === null || b === null || a === b) continue;
      const along = edge.text.trim() === '' ? 0 : across ? labelSize(edge.text).w : labelSize(edge.text).h;
      const had = links.find((one) => one.from === a && one.to === b);
      if (had) had.label = Math.max(had.label, along);
      else links.push({ from: a, to: b, label: along });
    }
    const placed = layered(
      ids.map((id) => ({ id, ...(across ? { w: size.get(id)!.w, h: size.get(id)!.h } : { w: size.get(id)!.h, h: size.get(id)!.w }) })),
      links,
    );
    let w = 0;
    let h = 0;
    for (const id of ids) {
      const at = placed.get(id)!;
      const own = size.get(id)!;
      const box = across ? { x: at.rank, y: at.cross, w: own.w, h: own.h } : { x: at.cross, y: at.rank, w: own.w, h: own.h };
      boxes.set(id, box);
      w = Math.max(w, box.x + box.w);
      h = Math.max(h, box.y + box.h);
      // What a group holds moves with it.
      if (byId.get(id)!.group) {
        const stack = [...(children.get(id) ?? [])];
        while (stack.length > 0) {
          const inside = stack.pop()!;
          const rel = boxes.get(inside);
          if (rel) boxes.set(inside, { ...rel, x: rel.x + box.x, y: rel.y + box.y });
          stack.push(...(children.get(inside) ?? []));
        }
      }
    }
    return { w, h, boxes };
  };
  const top = level(null);
  for (const [id, box] of top.boxes) out.set(id, box);
  return out;
}

/**
 * One level, laid out in layers: `w` along the ranks, `h` across them (the caller turns them for top-down). Returns each
 * member's place: `rank` the start along, `cross` the start across. Placeholders of long links take room but are not returned.
 */
function layered(members: Array<{ id: string; w: number; h: number }>, links: Array<{ from: string; to: string; label: number }>): Map<string, { rank: number; cross: number }> {
  const index = new Map(members.map((member, i) => [member.id, i]));
  // Cycles: an edge that goes back in a depth-first walk is turned round.
  const outs = members.map(() => [] as number[]);
  for (const link of links) outs[index.get(link.from)!]!.push(index.get(link.to)!);
  const state = members.map(() => 0);
  const flipped = new Set<string>();
  const walk = (v: number): void => {
    state[v] = 1;
    for (const w of outs[v]!) {
      if (state[w] === 1) flipped.add(`${v}>${w}`);
      else if (state[w] === 0) walk(w);
    }
    state[v] = 2;
  };
  members.forEach((_, v) => {
    if (state[v] === 0) walk(v);
  });
  const edges: Array<{ a: number; b: number; label: number }> = [];
  for (const link of links) {
    const a = index.get(link.from)!;
    const b = index.get(link.to)!;
    if (flipped.has(`${a}>${b}`)) edges.push({ a: b, b: a, label: link.label });
    else edges.push({ a, b, label: link.label });
  }
  // Ranks: the longest path from a source; then a source with followers moves up to just before the nearest of them.
  const rank = members.map(() => 0);
  for (let pass = 0; pass < members.length; pass += 1) {
    let moved = false;
    for (const edge of edges) {
      if (rank[edge.b]! < rank[edge.a]! + 1) {
        rank[edge.b] = rank[edge.a]! + 1;
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (let v = 0; v < members.length; v += 1) {
    if (edges.some((edge) => edge.b === v)) continue;
    const next = edges.filter((edge) => edge.a === v).map((edge) => rank[edge.b]!);
    if (next.length > 0) rank[v] = Math.max(rank[v]!, Math.min(...next) - 1);
  }
  // Placeholders: one in each rank a long edge passes through.
  const all: Member[] = members.map((member) => ({ ...member, dummy: false }));
  const rankOf = [...rank];
  const chains: Array<{ a: number; b: number }> = [];
  for (const edge of edges) {
    let previous = edge.a;
    for (let r = rank[edge.a]! + 1; r < rank[edge.b]!; r += 1) {
      const dummy = all.length;
      all.push({ id: `\u0000${dummy}`, w: 0, h: 12, dummy: true });
      rankOf.push(r);
      chains.push({ a: previous, b: dummy });
      previous = dummy;
    }
    chains.push({ a: previous, b: edge.b });
  }
  const ranks = Math.max(0, ...rankOf) + 1;
  const layers: number[][] = Array.from({ length: ranks }, () => []);
  // The first order: as the members came (the AI's order), placeholders after.
  all.forEach((_, v) => layers[rankOf[v]!]!.push(v));
  const up = all.map(() => [] as number[]);
  const down = all.map(() => [] as number[]);
  for (const chain of chains) {
    down[chain.a]!.push(chain.b);
    up[chain.b]!.push(chain.a);
  }
  const positionIn = (layer: number[]): Map<number, number> => new Map(layer.map((v, i) => [v, i]));
  const crossings = (order: number[][]): number => {
    let count = 0;
    for (let r = 0; r + 1 < order.length; r += 1) {
      const next = positionIn(order[r + 1]!);
      const pairs: Array<[number, number]> = [];
      order[r]!.forEach((v, i) => {
        for (const w of down[v]!) pairs.push([i, next.get(w)!]);
      });
      for (let i = 0; i < pairs.length; i += 1) for (let j = i + 1; j < pairs.length; j += 1) if ((pairs[i]![0] - pairs[j]![0]) * (pairs[i]![1] - pairs[j]![1]) < 0) count += 1;
    }
    return count;
  };
  let best = layers.map((layer) => [...layer]);
  let bestCount = crossings(best);
  let order = layers.map((layer) => [...layer]);
  for (let sweep = 0; sweep < 12 && bestCount > 0; sweep += 1) {
    const downward = sweep % 2 === 0;
    const range = downward ? Array.from({ length: ranks - 1 }, (_, i) => i + 1) : Array.from({ length: ranks - 1 }, (_, i) => ranks - 2 - i);
    for (const r of range) {
      const fixed = positionIn(order[downward ? r - 1 : r + 1]!);
      const own = positionIn(order[r]!);
      const centre = (v: number): number => {
        const near = (downward ? up[v]! : down[v]!).map((w) => fixed.get(w)!).filter((p) => p !== undefined);
        return near.length === 0 ? own.get(v)! : near.reduce((sum, p) => sum + p, 0) / near.length;
      };
      order[r] = [...order[r]!].sort((a, b) => centre(a) - centre(b) || own.get(a)! - own.get(b)!);
    }
    const count = crossings(order);
    if (count < bestCount) {
      best = order.map((layer) => [...layer]);
      bestCount = count;
    }
  }
  order = best;
  // Along: each rank as wide as its widest member; between two ranks the least gap, or room for the widest label in it.
  const rankWidth = Array.from({ length: ranks }, (_, r) => Math.max(0, ...order[r]!.map((v) => all[v]!.w)));
  const gapAfter = Array.from({ length: ranks }, () => RANK_GAP_MIN);
  for (const edge of edges) {
    if (edge.label === 0) continue;
    const from = Math.min(rank[edge.a]!, rank[edge.b]!);
    const to = Math.max(rank[edge.a]!, rank[edge.b]!);
    // A label stands in one gap of those its edge crosses: the first that has the room, else the first.
    for (let r = from; r < Math.max(from + 1, to); r += 1) gapAfter[r] = Math.max(gapAfter[r]!, edge.label + 40);
  }
  const rankStart: number[] = [];
  let along = 0;
  for (let r = 0; r < ranks; r += 1) {
    rankStart.push(along);
    along += rankWidth[r]! + gapAfter[r]!;
  }
  // Across: packed in order, then pulled towards the middle of their neighbours (least squares, order kept).
  const cross = all.map(() => 0);
  for (const layer of order) {
    let at = 0;
    for (const v of layer) {
      cross[v] = at;
      at += all[v]!.h + (all[v]!.dummy ? NODE_GAP / 2 : NODE_GAP);
    }
  }
  const middle = (v: number): number => cross[v]! + all[v]!.h / 2;
  for (let pass = 0; pass < 8; pass += 1) {
    const sequence = pass % 2 === 0 ? order : [...order].reverse();
    for (const layer of sequence) {
      const wanted = layer.map((v) => {
        const near = [...up[v]!, ...down[v]!];
        if (near.length === 0) return cross[v]!;
        const centres = near.map(middle).sort((a, b) => a - b);
        const median = centres.length % 2 === 1 ? centres[(centres.length - 1) / 2]! : (centres[centres.length / 2 - 1]! + centres[centres.length / 2]!) / 2;
        return median - all[v]!.h / 2;
      });
      const offsets: number[] = [];
      let sum = 0;
      layer.forEach((v, i) => {
        offsets.push(sum);
        sum += all[v]!.h + (all[v]!.dummy || (layer[i + 1] !== undefined && all[layer[i + 1]!]!.dummy) ? NODE_GAP / 2 : NODE_GAP);
      });
      const fitted = isotonic(wanted.map((want, i) => want - offsets[i]!));
      layer.forEach((v, i) => {
        cross[v] = fitted[i]! + offsets[i]!;
      });
    }
  }
  const least = Math.min(0, ...cross);
  const outMap = new Map<string, { rank: number; cross: number }>();
  members.forEach((member, v) => {
    const r = rankOf[v]!;
    outMap.set(member.id, { rank: snap(rankStart[r]! + (rankWidth[r]! - member.w) / 2), cross: snap(cross[v]! - least) });
  });
  // Snapping may bring two neighbours closer than the gap: pushed apart again, in order.
  for (const layer of order) {
    let end = -Infinity;
    for (const v of layer) {
      if (all[v]!.dummy) continue;
      const place = outMap.get(all[v]!.id)!;
      if (place.cross < end + NODE_GAP) place.cross = snap(end + NODE_GAP + GRID / 2 - 0.01);
      end = place.cross + all[v]!.h;
    }
  }
  return outMap;
}

/** Least-squares fit of a non-decreasing sequence (pool adjacent violators). */
function isotonic(values: number[]): number[] {
  const blocks: Array<{ sum: number; count: number }> = [];
  for (const value of values) {
    blocks.push({ sum: value, count: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2]!.sum / blocks[blocks.length - 2]!.count > blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.count) {
      const last = blocks.pop()!;
      blocks[blocks.length - 1]!.sum += last.sum;
      blocks[blocks.length - 1]!.count += last.count;
    }
  }
  return blocks.flatMap((block) => Array.from({ length: block.count }, () => block.sum / block.count));
}

// ----- routes -----

export interface Route {
  /** From the first shape's side to the last shape's side; the head at the last point. */
  points: Point[];
  /** The middle of the label's box, or null for an arrow without words. */
  label: Point | null;
}

/** Whether `inner` lies wholly in `outer` and is smaller (the board's reading of a group, shared/board-ai.ts). */
const holdsBox = (outer: BoardShape, inner: BoardShape): boolean =>
  outer.id !== inner.id && outer.kind !== 'text' && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h && outer.w * outer.h > inner.w * inner.h;

const overlaps = (a: Box, b: Box, pad = 0): boolean => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

type Side = 'n' | 'e' | 's' | 'w';
const OUT: Record<Side, Point> = { n: { x: 0, y: -1 }, e: { x: 1, y: 0 }, s: { x: 0, y: 1 }, w: { x: -1, y: 0 } };

interface Port {
  side: Side;
  key: string;
  at: Point;
  stub: Point;
  cost: number;
}

function portsOf(shape: BoardShape): Port[] {
  const out: Port[] = [];
  const square = shape.kind === 'box' || shape.kind === 'note' || shape.kind === 'text';
  const fractions = square ? [0.5, 0.3, 0.7] : [0.5];
  for (const side of ['n', 'e', 's', 'w'] as const) {
    for (const f of fractions) {
      const at = side === 'n' ? { x: shape.x + shape.w * f, y: shape.y } : side === 's' ? { x: shape.x + shape.w * f, y: shape.y + shape.h } : side === 'e' ? { x: shape.x + shape.w, y: shape.y + shape.h * f } : { x: shape.x, y: shape.y + shape.h * f };
      const snapped = { x: Math.round(at.x), y: Math.round(at.y) };
      out.push({ side, key: `${shape.id}:${side}:${f}`, at: snapped, stub: { x: snapped.x + OUT[side].x * MARGIN, y: snapped.y + OUT[side].y * MARGIN }, cost: f === 0.5 ? 0 : 10 });
    }
  }
  return out;
}

/** The boxes nothing may run through or lie on, as the route of one arrow sees them. */
interface Obstacle extends Box {
  id: string;
}

const routeCache = new WeakMap<readonly unknown[], Map<string, Route>>();
/** The same for a board in the middle of a drag (`routeFrom`). */
const dragCache = new WeakMap<readonly unknown[], Map<string, Route>>();
/** From this many arrows times shapes on, a board is not routed whole at every step of a drag (about 5 ms). */
const MANY = 1500;

/**
 * The routes of a board's elbow arrows (`route: 'elbow'`) with their labels' places, worked out once a board (kept while
 * the board's items are the same list). An arrow with no way around what stands between its ends is drawn straight.
 */
export function routeBoard(board: Board): Map<string, Route> {
  const cached = routeCache.get(board.items);
  if (cached) return cached;
  const out = routed(board, null);
  routeCache.set(board.items, out);
  return out;
}

/**
 * The routes in the middle of a drag that began on the board `before`. A board of many arrows is not routed whole at each
 * step: only the arrows that changed, or hold on to a shape that did, are routed anew, round the others as they were.
 */
export function routeFrom(board: Board, before: Board): Map<string, Route> {
  const arrows = board.items.reduce((count, item) => (isArrow(item) && item.route === 'elbow' ? count + 1 : count), 0);
  if (arrows * (board.items.length - arrows) < MANY) return routeBoard(board);
  const cached = dragCache.get(board.items);
  if (cached) return cached;
  const was = new Map(before.items.map((item) => [item.id, item]));
  const now = new Map(board.items.map((item) => [item.id, item]));
  const same = (id: string): boolean => was.get(id) === now.get(id);
  const kept = new Map([...routeBoard(before)].filter(([id]) => {
    const arrow = now.get(id);
    return arrow !== undefined && isArrow(arrow) && same(id) && [arrow.from, arrow.to].every((end) => !('shape' in end) || same(end.shape));
  }));
  const out = routed(board, kept);
  dragCache.set(board.items, out);
  return out;
}

/** Every elbow arrow's route; those `kept` stay as they are, and the others go round them. */
function routed(board: Board, kept: ReadonlyMap<string, Route> | null): Map<string, Route> {
  const out = new Map<string, Route>(kept ?? []);
  const arrows = board.items.filter((item): item is BoardArrow => isArrow(item) && item.route === 'elbow');
  if (arrows.length === 0) return out;
  const shapes = board.items.filter(isShape);
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  // Groups and what holds what, on boards of a size where that can be read (the renderer's own bound).
  const few = shapes.length <= 400;
  const ancestors = new Map<string, Set<string>>();
  const groups = new Set<string>();
  if (few) {
    for (const inner of shapes) {
      const holders = new Set<string>();
      for (const outer of shapes) if (holdsBox(outer, inner)) holders.add(outer.id);
      ancestors.set(inner.id, holders);
      for (const id of holders) groups.add(id);
    }
  }
  const usedPorts = new Map<string, number>();
  const usedRuns = new Map<string, number>();
  const drawnRuns: Array<{ a: Point; b: Point }> = [];
  // A group's sides count as drawn: an arrow along one would read as the group's own line.
  for (const id of groups) {
    const g = byId.get(id)!;
    const corners = [{ x: g.x, y: g.y }, { x: g.x + g.w, y: g.y }, { x: g.x + g.w, y: g.y + g.h }, { x: g.x, y: g.y + g.h }];
    corners.forEach((corner, k) => drawnRuns.push({ a: corner, b: corners[(k + 1) % 4]! }));
  }
  const placedLabels: Box[] = [];
  for (const arrow of kept ? arrows : []) {
    const route = kept!.get(arrow.id);
    if (!route) continue;
    for (let k = 1; k < route.points.length; k += 1) drawnRuns.push({ a: route.points[k - 1]!, b: route.points[k]! });
    if (route.label) placedLabels.push({ x: route.label.x - labelSize(arrow.text).w / 2, y: route.label.y - labelSize(arrow.text).h / 2, ...labelSize(arrow.text) });
  }
  const bands: Box[] = few ? [...groups].map((id) => titleBand(byId.get(id)!)).filter((band): band is Box => band !== null) : [];
  // Shorter arrows first: they have the fewest ways round.
  const ordered = arrows
    .filter((arrow) => !kept?.has(arrow.id))
    .map((arrow) => {
      const a = 'shape' in arrow.from ? byId.get(arrow.from.shape) : undefined;
      const b = 'shape' in arrow.to ? byId.get(arrow.to.shape) : undefined;
      return { arrow, a, b, span: a && b ? Math.abs(a.x + a.w / 2 - b.x - b.w / 2) + Math.abs(a.y + a.h / 2 - b.y - b.h / 2) : Infinity };
    })
    .sort((p, q) => p.span - q.span);
  for (const { arrow, a, b } of ordered) {
    if (!a || !b || a.id === b.id) continue;
    const ends = new Set([a.id, b.id]);
    const around = new Set([...(ancestors.get(a.id) ?? []), ...(ancestors.get(b.id) ?? [])]);
    // Every other shape is passed at a distance, also one inside a group that is an end; the ends themselves and the
    // groups that hold an end are not passed round (the arrow runs inside them), but their titles are.
    const obstacles: Obstacle[] = [];
    const hard: Obstacle[] = [];
    for (const shape of shapes) {
      if (ends.has(shape.id)) {
        hard.push({ id: shape.id, x: shape.x, y: shape.y, w: shape.w, h: shape.h });
        continue;
      }
      if (around.has(shape.id)) continue;
      obstacles.push({ id: shape.id, x: shape.x - MARGIN, y: shape.y - MARGIN, w: shape.w + MARGIN * 2, h: shape.h + MARGIN * 2 });
    }
    for (const id of around) {
      const band = titleBand(byId.get(id)!);
      if (band) hard.push({ id: `${id}:title`, ...band });
    }
    const route = findRoute(a, b, [...obstacles, ...hard], usedPorts, usedRuns, drawnRuns);
    if (!route) {
      out.set(arrow.id, { points: straight(a, b), label: arrow.text === '' ? null : midpointOf(straight(a, b)) });
      continue;
    }
    for (const key of route.ports) usedPorts.set(key, (usedPorts.get(key) ?? 0) + 1);
    for (const key of route.runs) usedRuns.set(key, (usedRuns.get(key) ?? 0) + 1);
    for (let k = 1; k < route.points.length; k += 1) drawnRuns.push({ a: route.points[k - 1]!, b: route.points[k]! });
    const label = arrow.text.trim() === '' ? null : placeLabel(route.points, labelSize(arrow.text), shapes.filter((shape) => !groups.has(shape.id)), [...groups].map((id) => byId.get(id)!), bands, placedLabels);
    if (label) placedLabels.push(label.box);
    out.set(arrow.id, { points: route.points, label: label ? label.at : null });
  }
  return out;
}

function straight(a: BoardShape, b: BoardShape): Point[] {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return [ca, cb];
}

function midpointOf(points: Point[]): Point {
  return { x: (points[0]!.x + points.at(-1)!.x) / 2, y: (points[0]!.y + points.at(-1)!.y) / 2 };
}

/** A small binary heap of states by their cost. */
class Heap {
  private items: Array<{ f: number; s: number }> = [];
  get size(): number {
    return this.items.length;
  }
  push(f: number, s: number): void {
    const items = this.items;
    items.push({ f, s });
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent]!.f <= items[i]!.f) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }
  pop(): { f: number; s: number } {
    const items = this.items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let least = i;
        if (l < items.length && items[l]!.f < items[least]!.f) least = l;
        if (r < items.length && items[r]!.f < items[least]!.f) least = r;
        if (least === i) break;
        [items[least], items[i]] = [items[i]!, items[least]!];
        i = least;
      }
    }
    return top;
  }
}

const DIRS: Point[] = [OUT.n, OUT.e, OUT.s, OUT.w];
const dirIndex = (d: Point): number => DIRS.findIndex((one) => one.x === d.x && one.y === d.y);

/**
 * The cheapest orthogonal way from a port of `a` to a port of `b` that runs through no obstacle: A* over the grid of the
 * obstacles' sides, the channels between them and the ports' own lines; a state is a crossing and the way it was entered.
 */
function findRoute(a: BoardShape, b: BoardShape, obstacles: readonly Obstacle[], usedPorts: ReadonlyMap<string, number>, usedRuns: ReadonlyMap<string, number>, drawn: ReadonlyArray<{ a: Point; b: Point }>): { points: Point[]; ports: string[]; runs: string[] } | null {
  /** What running beside another arrow costs: closer than a channel's width along a stretch of it reads as one line. */
  const beside = (p: Point, q: Point): number => {
    let extra = 0;
    for (const run of drawn) {
      if (p.y === q.y && run.a.y === run.b.y) {
        const gap = Math.abs(run.a.y - p.y);
        const along = Math.min(Math.max(p.x, q.x), Math.max(run.a.x, run.b.x)) - Math.max(Math.min(p.x, q.x), Math.min(run.a.x, run.b.x));
        if (gap < NEAR && along > 0) extra += along * 2 + 24;
      } else if (p.x === q.x && run.a.x === run.b.x) {
        const gap = Math.abs(run.a.x - p.x);
        const along = Math.min(Math.max(p.y, q.y), Math.max(run.a.y, run.b.y)) - Math.max(Math.min(p.y, q.y), Math.min(run.a.y, run.b.y));
        if (gap < NEAR && along > 0) extra += along * 2 + 24;
      }
    }
    return extra;
  };
  const from = portsOf(a);
  const to = portsOf(b);
  // The region looked in: both ends and a margin round them (an obstacle far away does not matter).
  const span = { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x + a.w, b.x + b.w), y1: Math.max(a.y + a.h, b.y + b.h) };
  const reach = 240;
  const region = { x: span.x0 - reach, y: span.y0 - reach, w: span.x1 - span.x0 + reach * 2, h: span.y1 - span.y0 + reach * 2 };
  const near = obstacles.filter((one) => overlaps(one, region));
  const xs = new Set<number>([region.x, region.x + region.w]);
  const ys = new Set<number>([region.y, region.y + region.h]);
  for (const one of near) {
    xs.add(one.x).add(one.x + one.w);
    ys.add(one.y).add(one.y + one.h);
  }
  for (const port of [...from, ...to]) {
    xs.add(port.stub.x);
    ys.add(port.stub.y);
  }
  const withChannels = (values: Set<number>): number[] => {
    const sorted = [...values].sort((p, q) => p - q);
    const out = [...sorted];
    for (let i = 0; i + 1 < sorted.length; i += 1) if (sorted[i + 1]! - sorted[i]! > MARGIN * 2) out.push(Math.round((sorted[i]! + sorted[i + 1]!) / 2));
    return [...new Set(out)].sort((p, q) => p - q);
  };
  const X = withChannels(xs);
  const Y = withChannels(ys);
  if (X.length * Y.length > 60_000) return null;
  const xi = new Map(X.map((x, i) => [x, i]));
  const yi = new Map(Y.map((y, i) => [y, i]));
  const inside = (x: number, y: number): boolean => near.some((one) => x > one.x && x < one.x + one.w && y > one.y && y < one.y + one.h);
  const W = X.length;
  const blockedCell = new Map<number, boolean>();
  const pointBlocked = (i: number, j: number): boolean => {
    const key = j * W + i;
    let known = blockedCell.get(key);
    if (known === undefined) {
      known = inside(X[i]!, Y[j]!);
      blockedCell.set(key, known);
    }
    return known;
  };
  const runBlocked = (i: number, j: number, i2: number, j2: number): boolean => inside((X[i]! + X[i2]!) / 2, (Y[j]! + Y[j2]!) / 2);
  const goals = new Map<number, Port[]>();
  for (const port of to) {
    const i = xi.get(port.stub.x);
    const j = yi.get(port.stub.y);
    if (i === undefined || j === undefined || pointBlocked(i, j)) continue;
    const key = j * W + i;
    goals.set(key, [...(goals.get(key) ?? []), port]);
  }
  if (goals.size === 0) return null;
  const goalPoints = [...goals.keys()].map((key) => ({ x: X[key % W]!, y: Y[Math.floor(key / W)]! }));
  const h = (x: number, y: number): number => Math.min(...goalPoints.map((g) => Math.abs(g.x - x) + Math.abs(g.y - y)));
  // A state: crossing × the way it was entered (0..3), and two more ids for the start and the end.
  const states = W * Y.length * 4;
  const cost = new Float64Array(states + 1).fill(Infinity);
  const back = new Int32Array(states + 1).fill(-1);
  const startPort = new Map<number, Port>();
  const heap = new Heap();
  for (const port of from) {
    const i = xi.get(port.stub.x);
    const j = yi.get(port.stub.y);
    if (i === undefined || j === undefined || pointBlocked(i, j)) continue;
    const s = (j * W + i) * 4 + dirIndex(OUT[port.side]);
    const g = port.cost + MARGIN + (usedPorts.get(port.key) ?? 0) * 80;
    if (g < cost[s]!) {
      cost[s] = g;
      startPort.set(s, port);
      heap.push(g + h(port.stub.x, port.stub.y), s);
    }
  }
  const END = states;
  let endPort: Port | null = null;
  let endFrom = -1;
  let reached = false;
  while (heap.size > 0) {
    const { f, s } = heap.pop();
    if (s === END) {
      reached = f <= cost[END]! + 0.001;
      break;
    }
    const g = cost[s]!;
    if (f - h(X[(s >> 2) % W]!, Y[Math.floor((s >> 2) / W)]!) > g + 0.001) continue;
    const cell = s >> 2;
    const dir = s & 3;
    const i = cell % W;
    const j = Math.floor(cell / W);
    // At a goal: in through the port, turning if it must.
    for (const port of goals.get(cell) ?? []) {
      const inward = dirIndex({ x: -OUT[port.side].x, y: -OUT[port.side].y });
      const turn = inward === dir ? 0 : (inward + 2) % 4 === dir ? BEND * 3 : BEND;
      const total = g + turn + MARGIN + port.cost + (usedPorts.get(port.key) ?? 0) * 80;
      if (total < cost[END]!) {
        cost[END] = total;
        endPort = port;
        endFrom = s;
        heap.push(total, END);
      }
    }
    for (let d = 0; d < 4; d += 1) {
      if ((d + 2) % 4 === dir) continue;
      const step = DIRS[d]!;
      const i2 = i + step.x;
      const j2 = j + step.y;
      if (i2 < 0 || j2 < 0 || i2 >= W || j2 >= Y.length) continue;
      if (pointBlocked(i2, j2) || runBlocked(i, j, i2, j2)) continue;
      const length = Math.abs(X[i2]! - X[i]!) + Math.abs(Y[j2]! - Y[j]!);
      const runKey = `${Math.min(X[i]!, X[i2]!)},${Math.min(Y[j]!, Y[j2]!)},${d % 2}`;
      const shared = usedRuns.get(runKey) ?? 0;
      const next = g + length + (d === dir ? 0 : BEND) + shared * (length * 2 + 24) + beside({ x: X[i]!, y: Y[j]! }, { x: X[i2]!, y: Y[j2]! });
      const s2 = (j2 * W + i2) * 4 + d;
      if (next < cost[s2]!) {
        cost[s2] = next;
        back[s2] = s;
        heap.push(next + h(X[i2]!, Y[j2]!), s2);
      }
    }
  }
  if (!reached || !endPort || endFrom < 0) return null;
  const cells: number[] = [];
  let s = endFrom;
  let first = s;
  while (s >= 0) {
    cells.push(s);
    first = s;
    s = back[s]!;
  }
  cells.reverse();
  const start = startPort.get(first);
  if (!start) return null;
  const raw: Point[] = [start.at, ...cells.map((one) => ({ x: X[(one >> 2) % W]!, y: Y[Math.floor((one >> 2) / W)]! })), endPort.at];
  const runs: string[] = [];
  for (let k = 1; k < cells.length; k += 1) {
    const p = raw[k]!;
    const q = raw[k + 1]!;
    runs.push(`${Math.min(p.x, q.x)},${Math.min(p.y, q.y)},${p.y === q.y ? 1 : 0}`);
  }
  return { points: simplify(raw), ports: [start.key, endPort.key], runs };
}

/** The points where a route turns (straight runs as one). */
function simplify(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    const last = out.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    const before = out.at(-2);
    if (last && before && ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))) out[out.length - 1] = point;
    else out.push(point);
  }
  return out;
}

/**
 * Where an arrow's label goes: on a stretch of its route long enough to hold it, where it lies on no shape, on no group's
 * title, on no other label, and across no group's edge; the longest stretch first, its middle first. Where no place is
 * clear, the place that overlaps least.
 */
function placeLabel(points: readonly Point[], size: { w: number; h: number }, shapes: readonly Box[], groups: readonly Box[], bands: readonly Box[], labels: readonly Box[]): { at: Point; box: Box } | null {
  if (points.length < 2) return null;
  const candidates: Point[] = [];
  const runs = points.slice(1).map((p, k) => ({ a: points[k]!, b: p, length: Math.abs(p.x - points[k]!.x) + Math.abs(p.y - points[k]!.y) })).sort((p, q) => q.length - p.length);
  for (const run of runs) {
    const horizontal = run.a.y === run.b.y;
    const need = (horizontal ? size.w : size.h) + 8;
    const mid = { x: (run.a.x + run.b.x) / 2, y: (run.a.y + run.b.y) / 2 };
    candidates.push(mid);
    if (run.length <= need) continue;
    const room = (run.length - need) / 2;
    for (let shift = GRID; shift <= room; shift += GRID) {
      for (const sign of [1, -1]) {
        const k = (sign * shift) / run.length;
        candidates.push({ x: mid.x + (run.b.x - run.a.x) * k, y: mid.y + (run.b.y - run.a.y) * k });
      }
    }
  }
  let best: { at: Point; box: Box; score: number } | null = null;
  for (const at of candidates) {
    const box = { x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h };
    let score = 0;
    for (const shape of shapes) if (overlaps(box, shape, 4)) score += 1000;
    for (const band of bands) if (overlaps(box, band, 2)) score += 600;
    for (const label of labels) if (overlaps(box, label, 4)) score += 800;
    for (const group of groups) {
      const within = box.x >= group.x && box.y >= group.y && box.x + box.w <= group.x + group.w && box.y + box.h <= group.y + group.h;
      if (!within && overlaps(box, group)) score += 200;
    }
    if (score === 0) return { at, box };
    if (!best || score < best.score) best = { at, box, score };
  }
  return best ? { at: best.at, box: best.box } : null;
}
