// Split-tree layouts: a pane arrangement is a binary tree whose splits are vertical ('row':
// a left, b right) or horizontal ('column': a top, b bottom) with a ratio, and whose leaves hold
// a payload (an item id in the live layout, a scene slot in a saved scene). Every pane edge can
// be split again, every divider can be dragged, so any arrangement is reachable, not only the
// five presets. Pure functions, shared by main (state) and the renderer (stage, thumbnails).

export type SplitDirection = 'row' | 'column';

export type Tree<L> = { kind: 'leaf'; value: L } | { kind: 'split'; id: string; direction: SplitDirection; ratio: number; a: Tree<L>; b: Tree<L> };

export type LayoutNode = Tree<string>;

export type LayoutPreset = 'single' | 'columns' | 'rows' | 'triple' | 'grid';
export type LayoutShape = LayoutPreset | 'custom';
export type EdgeZone = 'left' | 'right' | 'top' | 'bottom';
/** Where a new pane goes: an edge of the target, or 'auto' (the target's longer side, so the tiles stay close to square). */
export type InsertZone = EdgeZone | 'auto';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MAX_PANES = 8;

export const PAGE_BAR_END = 0;
export const MIN_RATIO = 0.12;
export const MAX_RATIO = 0.88;

export function clampRatio(ratio: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

let counter = 0;
/** Ids for split nodes; unique enough within one app run plus what is persisted. */
export function splitId(): string {
  counter += 1;
  return `s${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function leaf<L>(value: L): Tree<L> {
  return { kind: 'leaf', value };
}

export function split<L>(direction: SplitDirection, a: Tree<L>, b: Tree<L>, ratio = 0.5, id = splitId()): Tree<L> {
  return { kind: 'split', id, direction, ratio: clampRatio(ratio), a, b };
}

/** Leaf payloads in reading order (left before right, top before bottom). */
export function leaves<L>(node: Tree<L>): L[] {
  return node.kind === 'leaf' ? [node.value] : [...leaves(node.a), ...leaves(node.b)];
}

export function countLeaves<L>(node: Tree<L>): number {
  return node.kind === 'leaf' ? 1 : countLeaves(node.a) + countLeaves(node.b);
}

export function mapLeaves<A, B>(node: Tree<A>, fn: (value: A, index: number) => B): Tree<B> {
  let index = 0;
  const walk = (n: Tree<A>): Tree<B> => {
    if (n.kind === 'leaf') return { kind: 'leaf', value: fn(n.value, index++) };
    return { ...n, a: walk(n.a), b: walk(n.b) };
  };
  return walk(node);
}

/** The five classic arrangements as trees. `items` must hold enough leaves for the preset. */
export function fromPreset<L>(kind: LayoutPreset, items: L[], ratio = 0.5): Tree<L> | null {
  const [a, b, c, d] = items;
  switch (kind) {
    case 'single':
      return a === undefined ? null : leaf(a);
    case 'columns':
      return a === undefined || b === undefined ? null : split('row', leaf(a), leaf(b), ratio);
    case 'rows':
      return a === undefined || b === undefined ? null : split('column', leaf(a), leaf(b), ratio);
    case 'triple':
      return a === undefined || b === undefined || c === undefined ? null : split('row', leaf(a), split('column', leaf(b), leaf(c)), ratio);
    case 'grid':
      return a === undefined || b === undefined || c === undefined || d === undefined
        ? null
        : split('column', split('row', leaf(a), leaf(b), ratio), split('row', leaf(c), leaf(d), ratio), 0.5);
  }
}

/** Which preset a tree looks like, for the layout icon; anything else is 'custom'. */
export function shapeOf<L>(node: Tree<L>): LayoutShape {
  if (node.kind === 'leaf') return 'single';
  const n = countLeaves(node);
  if (n === 2) return node.direction === 'row' ? 'columns' : 'rows';
  if (n === 3 && node.direction === 'row' && node.a.kind === 'leaf' && node.b.kind === 'split' && node.b.direction === 'column') return 'triple';
  if (
    n === 4 &&
    node.direction === 'column' &&
    node.a.kind === 'split' &&
    node.b.kind === 'split' &&
    node.a.direction === 'row' &&
    node.b.direction === 'row' &&
    node.a.a.kind === 'leaf' &&
    node.a.b.kind === 'leaf' &&
    node.b.a.kind === 'leaf' &&
    node.b.b.kind === 'leaf'
  ) {
    return 'grid';
  }
  return 'custom';
}

export function hasLeaf<L>(node: Tree<L>, value: L): boolean {
  return node.kind === 'leaf' ? node.value === value : hasLeaf(node.a, value) || hasLeaf(node.b, value);
}

export function replaceLeaf<L>(node: Tree<L>, target: L, replacement: Tree<L>): Tree<L> {
  if (node.kind === 'leaf') return node.value === target ? replacement : node;
  return { ...node, a: replaceLeaf(node.a, target, replacement), b: replaceLeaf(node.b, target, replacement) };
}

/** Removes a leaf; its sibling takes the parent's place. Null when the tree would be empty. */
export function removeLeaf<L>(node: Tree<L>, target: L): Tree<L> | null {
  if (node.kind === 'leaf') return node.value === target ? null : node;
  const a = removeLeaf(node.a, target);
  const b = removeLeaf(node.b, target);
  if (a === null) return b;
  if (b === null) return a;
  return { ...node, a, b };
}

/** Splits the pane holding `target`: the new leaf goes on the chosen side. */
/** Equal tiles for 2–8 panes, in reading order: a row of two, one beside two stacked, a 2×2, then rows of three or four. */
export function balancedTree<L>(items: L[]): Tree<L> | null {
  const [a, b, c, d] = items;
  if (a === undefined) return null;
  if (b === undefined) return leaf(a);
  if (c === undefined) return split('row', leaf(a), leaf(b));
  if (d === undefined) return split('row', leaf(a), split('column', leaf(b), leaf(c)));
  const rowOf = (row: L[]): Tree<L> => {
    const [p, q, r, s] = row;
    if (q === undefined) return leaf(p!);
    if (r === undefined) return split('row', leaf(p!), leaf(q));
    if (s === undefined) return split('row', leaf(p!), split('row', leaf(q), leaf(r)), 1 / 3);
    return split('row', split('row', leaf(p!), leaf(q)), split('row', leaf(r), leaf(s)));
  };
  const n = Math.min(items.length, 8);
  const top = items.slice(0, Math.ceil(n / 2));
  const bottom = items.slice(Math.ceil(n / 2), n);
  return split('column', rowOf(top), rowOf(bottom));
}

/**
 * Ways to arrange a split's panes all at once. `main` patterns give one
 * pane (the first of `items`) the larger share and line the others up beside or below it.
 */
export const ARRANGE_PATTERNS = ['columns', 'rows', 'grid', 'main-left', 'main-top'] as const;
export type ArrangePattern = (typeof ARRANGE_PATTERNS)[number];
/** The share of the main pane in a `main` pattern. */
export const MAIN_SHARE = 0.6;

/**
 * `items` in one line, each with the same share. Halved again and again, not peeled off one by
 * one: a ratio is taken of what is left beside a divider's gap, so every level that is not
 * needed makes the tiles a little less equal (four in a row peeled off differed by a gap's
 * width; halved, they are the same).
 */
function lineOf<L>(items: L[], direction: SplitDirection): Tree<L> | null {
  if (items.length === 0) return null;
  if (items.length === 1) return leaf(items[0]!);
  const half = Math.ceil(items.length / 2);
  return split(direction, lineOf(items.slice(0, half), direction)!, lineOf(items.slice(half), direction)!, half / items.length);
}

/** `items` (reading order, at most MAX_PANES of them) arranged by a pattern; null for none. */
export function arrange<L>(items: L[], pattern: ArrangePattern): Tree<L> | null {
  const list = items.slice(0, MAX_PANES);
  const [main, ...rest] = list;
  if (main === undefined) return null;
  if (rest.length === 0) return leaf(main);
  switch (pattern) {
    case 'columns':
      return lineOf(list, 'row');
    case 'rows':
      return lineOf(list, 'column');
    case 'grid': {
      // Two rows from three panes on (a stage is wider than it is tall), the longer row above: 3 = 2 + 1, 5 = 3 + 2, 7 = 4 + 3.
      const rows = list.length <= 2 ? 1 : Math.max(2, Math.floor(Math.sqrt(list.length)));
      const perRow = Math.ceil(list.length / rows);
      const lines: Tree<L>[] = [];
      for (let at = 0; at < list.length; at += perRow) lines.push(lineOf(list.slice(at, at + perRow), 'row')!);
      const stack = (from: number, to: number): Tree<L> => {
        if (to - from === 1) return lines[from]!;
        const half = from + Math.ceil((to - from) / 2);
        return split('column', stack(from, half), stack(half, to), (half - from) / (to - from));
      };
      return stack(0, lines.length);
    }
    case 'main-left':
      return split('row', leaf(main), lineOf(rest, 'column')!, rest.length > 1 ? MAIN_SHARE : 0.5);
    case 'main-top':
      return split('column', leaf(main), lineOf(rest, 'row')!, rest.length > 1 ? MAIN_SHARE : 0.5);
  }
}

/** A tree's form without its leaves and split ids: two trees with the same picture have the same form. */
export function formOf<L>(node: Tree<L>): string {
  return node.kind === 'leaf' ? '·' : `${node.direction === 'row' ? 'r' : 'c'}${Math.round(node.ratio * 100)}(${formOf(node.a)},${formOf(node.b)})`;
}

/** The patterns that give different pictures for `count` panes: two for a pair (the others repeat them), all five from three on. */
export function arrangePatternsFor(count: number): ArrangePattern[] {
  if (count < 2) return [];
  const seen = new Set<string>();
  const slots = Array.from({ length: Math.min(count, MAX_PANES) }, (_, index) => index);
  return ARRANGE_PATTERNS.filter((pattern) => {
    const form = formOf(arrange(slots, pattern)!);
    if (seen.has(form)) return false;
    seen.add(form);
    return true;
  });
}

/** The pattern a tree is arranged in right now, if it is one of them as it stands. */
export function arrangedAs<L>(node: Tree<L>): ArrangePattern | null {
  const form = formOf(node);
  const items = leaves(node);
  return arrangePatternsFor(items.length).find((pattern) => formOf(arrange(items, pattern)!) === form) ?? null;
}

/** The pane with the most area; ties go to the later one in reading order (the newest tile). */
export function largestLeaf<L>(node: Tree<L>, box: Rect, gap: number): { value: L; rect: Rect } | null {
  let best: { value: L; rect: Rect } | null = null;
  for (const pane of layoutRects(node, box, gap).panes) {
    if (!best || pane.rect.width * pane.rect.height >= best.rect.width * best.rect.height) best = { value: pane.value, rect: pane.rect };
  }
  return best;
}

/** Splits `target` along its longer side, the new pane after it: tall panes stack, wide panes go side by side. */
export function splitLeafAuto<L>(node: Tree<L>, target: L, value: L, box: Rect, gap: number): Tree<L> {
  const rect = layoutRects(node, box, gap).panes.find((p) => p.value === target)?.rect;
  const zone: EdgeZone = rect && rect.height > rect.width ? 'bottom' : 'right';
  return splitLeaf(node, target, value, zone);
}

export function splitLeaf<L>(node: Tree<L>, target: L, value: L, zone: EdgeZone, ratio = 0.5): Tree<L> {
  const direction: SplitDirection = zone === 'left' || zone === 'right' ? 'row' : 'column';
  const first = zone === 'left' || zone === 'top';
  if (node.kind === 'leaf') {
    if (node.value !== target) return node;
    const fresh = leaf(value);
    return first ? split(direction, fresh, node, ratio) : split(direction, node, fresh, ratio);
  }
  return { ...node, a: splitLeaf(node.a, target, value, zone, ratio), b: splitLeaf(node.b, target, value, zone, ratio) };
}

export function swapLeaves<L>(node: Tree<L>, x: L, y: L): Tree<L> {
  if (node.kind === 'leaf') return node.value === x ? leaf(y) : node.value === y ? leaf(x) : node;
  return { ...node, a: swapLeaves(node.a, x, y), b: swapLeaves(node.b, x, y) };
}

export function setRatio<L>(node: Tree<L>, id: string, ratio: number): Tree<L> {
  if (node.kind === 'leaf') return node;
  if (node.id === id) return { ...node, ratio: clampRatio(ratio) };
  return { ...node, a: setRatio(node.a, id, ratio), b: setRatio(node.b, id, ratio) };
}

export function flipSplit<L>(node: Tree<L>, id: string): Tree<L> {
  if (node.kind === 'leaf') return node;
  if (node.id === id) return { ...node, direction: node.direction === 'row' ? 'column' : 'row' };
  return { ...node, a: flipSplit(node.a, id), b: flipSplit(node.b, id) };
}

/** Every split node's ratio set back to one half. */
export function resetRatios<L>(node: Tree<L>): Tree<L> {
  if (node.kind === 'leaf') return node;
  return { ...node, ratio: 0.5, a: resetRatios(node.a), b: resetRatios(node.b) };
}

export function findSplit<L>(node: Tree<L>, id: string): Extract<Tree<L>, { kind: 'split' }> | null {
  if (node.kind === 'leaf') return null;
  if (node.id === id) return node;
  return findSplit(node.a, id) ?? findSplit(node.b, id);
}

export interface Placement<L> {
  value: L;
  rect: Rect;
}

export interface DividerPlacement {
  splitId: string;
  direction: SplitDirection;
  /** The gap between the two children, as a rectangle (the handle sits inside it). */
  rect: Rect;
  /** Whether each side is a single pane (dragging past the edge may close it). */
  aIsLeaf: boolean;
  bIsLeaf: boolean;
  /** The split's own box, for converting mouse positions to ratios. */
  box: Rect;
}

/** Pane rectangles (reading order) and divider gaps for a tree inside a box. */
export function layoutRects<L>(node: Tree<L>, box: Rect, gap: number): { panes: Placement<L>[]; dividers: DividerPlacement[] } {
  const panes: Placement<L>[] = [];
  const dividers: DividerPlacement[] = [];
  const walk = (n: Tree<L>, r: Rect): void => {
    if (n.kind === 'leaf') {
      panes.push({ value: n.value, rect: r });
      return;
    }
    if (n.direction === 'row') {
      const aw = Math.max(0, Math.round((r.width - gap) * n.ratio));
      const bw = Math.max(0, r.width - gap - aw);
      walk(n.a, { x: r.x, y: r.y, width: aw, height: r.height });
      dividers.push({ splitId: n.id, direction: 'row', rect: { x: r.x + aw, y: r.y, width: gap, height: r.height }, aIsLeaf: n.a.kind === 'leaf', bIsLeaf: n.b.kind === 'leaf', box: r });
      walk(n.b, { x: r.x + aw + gap, y: r.y, width: bw, height: r.height });
    } else {
      const ah = Math.max(0, Math.round((r.height - gap) * n.ratio));
      const bh = Math.max(0, r.height - gap - ah);
      walk(n.a, { x: r.x, y: r.y, width: r.width, height: ah });
      dividers.push({ splitId: n.id, direction: 'column', rect: { x: r.x, y: r.y + ah, width: r.width, height: gap }, aIsLeaf: n.a.kind === 'leaf', bIsLeaf: n.b.kind === 'leaf', box: r });
      walk(n.b, { x: r.x, y: r.y + ah + gap, width: r.width, height: bh });
    }
  };
  walk(node, box);
  return { panes, dividers };
}

/** Re-validates a tree from disk; leaves must pass `isValue`. Null when unusable. */
export function parseTree<L>(raw: unknown, isValue: (value: unknown) => value is L, depth = 0): Tree<L> | null {
  if (typeof raw !== 'object' || raw === null || depth > 12) return null;
  const r = raw as Record<string, unknown>;
  if (r['kind'] === 'leaf') return isValue(r['value']) ? { kind: 'leaf', value: r['value'] } : null;
  if (r['kind'] !== 'split' || (r['direction'] !== 'row' && r['direction'] !== 'column')) return null;
  const a = parseTree(r['a'], isValue, depth + 1);
  const b = parseTree(r['b'], isValue, depth + 1);
  if (!a || !b) return a ?? b;
  return { kind: 'split', id: typeof r['id'] === 'string' && r['id'] ? r['id'] : splitId(), direction: r['direction'], ratio: clampRatio(typeof r['ratio'] === 'number' ? r['ratio'] : 0.5), a, b };
}
