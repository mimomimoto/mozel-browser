import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARRANGE_PATTERNS, MAX_PANES, MIN_RATIO, arrange, arrangePatternsFor, arrangedAs, balancedTree, countLeaves, flipSplit, formOf, fromPreset, largestLeaf, layoutRects, leaves, parseTree, removeLeaf, setRatio, splitLeaf, splitLeafAuto, swapLeaves, type Tree } from '../src/shared/layout.ts';
import { shapeOf } from './helpers/layout-shape.ts';

test('presets build trees with the right shape and leaf order', () => {
  const grid = fromPreset('grid', ['a', 'b', 'c', 'd'])!;
  assert.equal(shapeOf(grid), 'grid');
  assert.deepEqual(leaves(grid), ['a', 'b', 'c', 'd']);
  assert.equal(shapeOf(fromPreset('triple', ['a', 'b', 'c'])!), 'triple');
  assert.equal(shapeOf(fromPreset('rows', ['a', 'b'])!), 'rows');
  assert.equal(fromPreset('grid', ['a', 'b']), null);
});

test('splitting, removing, swapping and flipping keep the tree consistent', () => {
  let tree = fromPreset('columns', ['a', 'b'])!;
  tree = splitLeaf(tree, 'b', 'c', 'bottom');
  assert.deepEqual(leaves(tree), ['a', 'b', 'c']);
  assert.equal(shapeOf(tree), 'triple');
  tree = splitLeaf(tree, 'a', 'd', 'left');
  assert.deepEqual(leaves(tree), ['d', 'a', 'b', 'c']);
  assert.equal(shapeOf(tree), 'custom');
  tree = swapLeaves(tree, 'd', 'c');
  assert.deepEqual(leaves(tree), ['c', 'a', 'b', 'd']);
  const removed = removeLeaf(tree, 'a')!;
  assert.deepEqual(leaves(removed), ['c', 'b', 'd']);
  assert.equal(countLeaves(removed), 3);
  assert.equal(removeLeaf(fromPreset('single', ['x'])!, 'x'), null);
  if (removed.kind === 'split') {
    const flipped = flipSplit(removed, removed.id);
    assert.equal(flipped.kind === 'split' && flipped.direction, removed.direction === 'row' ? 'column' : 'row');
    const resized = setRatio(removed, removed.id, 0.99);
    assert.equal(resized.kind === 'split' && resized.ratio, 0.88);
  }
});

test('layoutRects tiles the box with gaps and one divider per split', () => {
  const tree = fromPreset('triple', ['a', 'b', 'c'], 0.5)!;
  const { panes, dividers } = layoutRects(tree, { x: 0, y: 0, width: 206, height: 106 }, 6);
  assert.equal(panes.length, 3);
  assert.equal(dividers.length, 2);
  assert.deepEqual(panes[0]!.rect, { x: 0, y: 0, width: 100, height: 106 });
  assert.deepEqual(panes[1]!.rect, { x: 106, y: 0, width: 100, height: 50 });
  assert.deepEqual(panes[2]!.rect, { x: 106, y: 56, width: 100, height: 50 });
  assert.equal(dividers[0]!.direction, 'row');
  assert.equal(dividers[1]!.direction, 'column');
  assert.equal(dividers[0]!.aIsLeaf && !dividers[0]!.bIsLeaf, true);
});

test('parseTree re-validates leaves and drops broken branches', () => {
  const isString = (v: unknown): v is string => typeof v === 'string';
  const raw = { kind: 'split', direction: 'row', ratio: 0.3, a: { kind: 'leaf', value: 'a' }, b: { kind: 'split', direction: 'column', a: { kind: 'leaf', value: 7 }, b: { kind: 'leaf', value: 'c' } } };
  const tree = parseTree(raw, isString)!;
  assert.deepEqual(leaves(tree), ['a', 'c']);
  assert.equal(tree.kind === 'split' && tree.ratio, 0.3);
  assert.equal(parseTree({ kind: 'leaf', value: 1 }, isString), null);
  assert.equal(parseTree('x', isString), null);
});

test('balancedTree tiles 2–8 panes evenly in reading order', () => {
  const box = { x: 0, y: 0, width: 1000, height: 700 };
  assert.equal(shapeOf(balancedTree(['a', 'b'])!), 'columns');
  assert.equal(shapeOf(balancedTree(['a', 'b', 'c'])!), 'triple');
  assert.equal(shapeOf(balancedTree(['a', 'b', 'c', 'd'])!), 'grid');
  for (let n = 2; n <= 8; n++) {
    const items = Array.from({ length: n }, (_, i) => `p${i}`);
    const tree = balancedTree(items)!;
    assert.deepEqual(leaves(tree), items);
    const areas = layoutRects(tree, box, 6).panes.map((p) => p.rect.width * p.rect.height);
    const [min, max] = [Math.min(...areas), Math.max(...areas)];
    // Even counts tile exactly; 5 and 7 put one more tile in the top row (areas within 1.5×); 3 is the classic 1+2.
    if (n !== 3) assert.ok(max / min < 1.6, `${n} panes: areas from ${min} to ${max}`);
  }
  assert.equal(balancedTree([]), null);
  assert.equal(balancedTree(['solo'])!.kind, 'leaf');
});

test('auto insertion splits the largest pane along its longer side: 3 make a T, 4 a 2×2', () => {
  const box = { x: 0, y: 0, width: 1000, height: 700 };
  let tree = fromPreset('columns', ['a', 'b'])!;
  // Both columns are tall: the newest (b) stacks → a | (b / c).
  let target = largestLeaf(tree, box, 6)!.value;
  assert.equal(target, 'b');
  tree = splitLeafAuto(tree, target, 'c', box, 6);
  assert.equal(shapeOf(tree), 'triple');
  // The full-height column a is now the largest and stacks too → a 2×2.
  target = largestLeaf(tree, box, 6)!.value;
  assert.equal(target, 'a');
  tree = splitLeafAuto(tree, target, 'd', box, 6);
  assert.deepEqual(leaves(tree), ['a', 'd', 'b', 'c']);
  const rects = layoutRects(tree, box, 6).panes.map((p) => p.rect);
  assert.equal(new Set(rects.map((r) => r.x)).size, 2, 'two columns');
  assert.equal(new Set(rects.map((r) => r.y)).size, 2, 'two rows');
  // A wide pane gets a neighbour beside it instead.
  const wide = splitLeafAuto(fromPreset('rows', ['x', 'y'])!, 'y', 'z', box, 6);
  const yz = layoutRects(wide, box, 6).panes.filter((p) => p.value !== 'x').map((p) => p.rect);
  assert.equal(yz[0]!.y, yz[1]!.y, 'y and z share a row');
});

test('a split is arranged by a pattern: every pane keeps its place in the order and gets its share', () => {
  const box = { x: 0, y: 0, width: 1200, height: 800 };
  const rectsOf = (tree: Tree<string>) => new Map(layoutRects(tree, box, 0).panes.map((p) => [p.value, p.rect]));
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  for (let n = 2; n <= MAX_PANES; n++) {
    const items = names.slice(0, n);
    for (const pattern of ARRANGE_PATTERNS) {
      const tree = arrange(items, pattern)!;
      assert.deepEqual(leaves(tree), items, `${pattern} of ${n}: the order is kept`);
      const rects = rectsOf(tree);
      const area = [...rects.values()].reduce((sum, r) => sum + r.width * r.height, 0);
      assert.ok(Math.abs(area - box.width * box.height) < 1, `${pattern} of ${n}: the panes fill the stage`);
      // No divider stands closer to an edge than a divider may be dragged.
      const ratios: number[] = [];
      const walk = (node: Tree<string>): void => {
        if (node.kind === 'leaf') return;
        ratios.push(node.ratio);
        walk(node.a);
        walk(node.b);
      };
      walk(tree);
      assert.ok(ratios.every((r) => r >= MIN_RATIO && r <= 1 - MIN_RATIO), `${pattern} of ${n}: ratios ${ratios.join(' ')}`);
    }
    // Columns are as wide as each other and as tall as the stage; rows the other way round.
    const columns = [...rectsOf(arrange(items, 'columns')!).values()];
    assert.ok(columns.every((r) => Math.abs(r.width - box.width / n) < 1 && r.height === box.height), `${n} columns: ${columns.map((r) => r.width).join(' ')}`);
    const rows = [...rectsOf(arrange(items, 'rows')!).values()];
    assert.ok(rows.every((r) => Math.abs(r.height - box.height / n) < 1 && r.width === box.width), `${n} rows: ${rows.map((r) => r.height).join(' ')}`);
  }
  // The main pane has six tenths, the others share what is left: beside it, one above the other; below it, side by side.
  const left = rectsOf(arrange(['a', 'b', 'c', 'd'], 'main-left')!);
  assert.deepEqual([left.get('a')!.width, left.get('a')!.height], [720, 800]);
  assert.ok(['b', 'c', 'd'].every((name) => left.get(name)!.x === 720 && left.get(name)!.width === 480 && Math.abs(left.get(name)!.height - 800 / 3) < 1));
  const top = rectsOf(arrange(['a', 'b', 'c', 'd'], 'main-top')!);
  assert.deepEqual([top.get('a')!.width, top.get('a')!.height], [1200, 480]);
  assert.ok(['b', 'c', 'd'].every((name) => top.get(name)!.y === 480 && top.get(name)!.height === 320 && top.get(name)!.width === 400));
  // A grid is as square as the count allows, the longer rows above.
  const rowsOfGrid = (n: number): number[] => {
    const rects = [...rectsOf(arrange(names.slice(0, n), 'grid')!).values()];
    return [...new Set(rects.map((r) => r.y))].sort((x, y) => x - y).map((y) => rects.filter((r) => r.y === y).length);
  };
  assert.deepEqual([4, 5, 6, 7, 8].map(rowsOfGrid), [[2, 2], [3, 2], [3, 3], [4, 3], [4, 4]]);
  // Nothing to arrange, and one pane alone.
  assert.equal(arrange([], 'grid'), null);
  assert.equal(arrange(['solo'], 'main-left')!.kind, 'leaf');
  // More than a split can hold: the first eight.
  assert.equal(countLeaves(arrange([...names, 'i', 'j'], 'grid')!), MAX_PANES);
});

test('only the patterns that look different are offered, and a tree knows which one it is', () => {
  assert.deepEqual(arrangePatternsFor(1), []);
  // A pair: beside each other or one above the other; the others would be the same picture.
  assert.deepEqual(arrangePatternsFor(2), ['columns', 'rows']);
  // Three: the grid is offered because a grid of three is two above one, which no other pattern is.
  assert.deepEqual(arrangePatternsFor(3), ['columns', 'rows', 'grid', 'main-left', 'main-top']);
  assert.deepEqual(arrangePatternsFor(4), ['columns', 'rows', 'grid', 'main-left', 'main-top']);
  for (let n = 2; n <= MAX_PANES; n++) {
    const items = Array.from({ length: n }, (_, i) => `p${i}`);
    for (const pattern of arrangePatternsFor(n)) assert.equal(arrangedAs(arrange(items, pattern)!), pattern, `${pattern} of ${n}`);
  }
  // A divider that was dragged: no pattern any more.
  const columns = arrange(['a', 'b', 'c'], 'columns') as Extract<Tree<string>, { kind: 'split' }>;
  const dragged = setRatio(columns, columns.id, 0.5);
  assert.notEqual(formOf(dragged), formOf(columns));
  assert.equal(arrangedAs(dragged), null);
});
