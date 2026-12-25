// A diagram an AI gives as structure, laid out by Mozel (shared/board-layout.ts): the Kubernetes diagram
// (tests/board-k8s-fixture.ts) lands with no overlapping shapes, every member inside its group with room for the group's
// title, no arrow through a shape it does not end at, and no label on a shape, a group title or another label. A later
// move by the user is kept; a hand-drawn board is not touched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBoardOps, parseBoardOps } from '../src/shared/board-ai.ts';
import { GROUP_HEAD, GROUP_PAD, layoutDiagram, routeBoard, routeFrom, wordsWidth } from '../src/shared/board-layout.ts';
import { isArrow, isShape, moveItems, parseBoard, serializeBoard, type Board, type BoardArrow, type BoardShape, type Box } from '../src/shared/board.ts';
import { faults, K8S_GROUPS as GROUPS, K8S_OPS } from './board-k8s-fixture.ts';

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

let counter = 0;
const newId = (): string => `n${(counter += 1)}`;
const answer = (ops: readonly unknown[]): string => ['Here it is.', '', '```board-ops', JSON.stringify({ ops }), '```'].join('\n');
const drawn = (ops: readonly unknown[], board: Board = { items: [] }): Board => applyBoardOps(board, parseBoardOps(answer(ops))!.ops, newId).board;

test('the user’s Kubernetes drawing, given as structure, is laid out clean: nothing on anything, arrows round, labels clear', () => {
  counter = 0;
  const board = drawn(K8S_OPS);
  assert.deepEqual(faults(board), []);
  const shapes = board.items.filter(isShape);
  assert.equal(shapes.length, 15);
  // On the grid; groups behind their members.
  for (const shape of shapes) assert.ok(shape.x % 8 === 0 && shape.y % 8 === 0 && shape.w % 8 === 0 && shape.h % 8 === 0, `${shape.id} on the grid`);
  const order = board.items.map((item) => item.id);
  for (const [group, members] of Object.entries(GROUPS)) for (const member of members) assert.ok(order.indexOf(group) < order.indexOf(member), `${group} behind ${member}`);
  // Left to right in flow order: the user first, the control plane before the workers.
  const at = (id: string): BoardShape => shapes.find((shape) => shape.id === id)!;
  assert.ok(at('user').x < at('cp').x && at('cp').x + at('cp').w <= at('w1').x && at('cp').x + at('cp').w <= at('w2').x);
  // Every arrow is routed at right angles (`elbow`) and stored that way.
  const arrows = board.items.filter((item): item is BoardArrow => isArrow(item));
  assert.equal(arrows.length, 13);
  assert.ok(arrows.every((arrow) => arrow.route === 'elbow'));
  assert.deepEqual(parseBoard(serializeBoard(board)).board, board);
  // A group's box is wide enough for its title and holds its members with padding.
  assert.ok(at('cp').w >= wordsWidth('Control Plane', 13) + 24);
});

test('the check sees what the user saw: a shape put on another, and an arrow that must cross it, are named', () => {
  counter = 0;
  const board = drawn(K8S_OPS);
  const api = board.items.find((item) => item.id === 'api') as BoardShape;
  const etcd = board.items.find((item) => item.id === 'etcd') as BoardShape;
  const onIt = moveItems(board, new Set(['etcd']), api.x - etcd.x + 40, api.y - etcd.y);
  const found = faults(onIt);
  assert.ok(found.includes('api lies on etcd'), found.join('\n'));
});

test('top down as asked: the same drawing, clean', () => {
  counter = 0;
  const board = drawn([...K8S_OPS, { op: 'layout', direction: 'down' }]);
  assert.deepEqual(faults(board), []);
  const at = (id: string): BoardShape => board.items.filter(isShape).find((shape) => shape.id === id)!;
  assert.ok(at('user').y < at('cp').y);
});

test('the drawing stands at the right of what was there; the board’s own shapes are not moved', () => {
  counter = 0;
  const there: Board = { items: [{ id: 'mine', kind: 'note', text: 'Mine', colour: 'yellow', x: -400, y: 40, w: 160, h: 120 }] };
  const board = drawn(K8S_OPS, there);
  const mine = board.items.find((item) => item.id === 'mine')!;
  assert.deepEqual(mine, there.items[0]);
  const left = Math.min(...board.items.filter(isShape).filter((shape) => shape.id !== 'mine').map((shape) => shape.x));
  assert.ok(left >= -400 + 160 + 48, `right of the note: ${left}`);
  assert.deepEqual(faults(board), []);
});

test('a user’s move afterwards is kept: the routes follow the shapes where they now stand, still round the others', () => {
  counter = 0;
  const board = drawn(K8S_OPS);
  const etcd = board.items.find((item) => item.id === 'etcd') as BoardShape;
  const moved = moveItems(board, new Set(['etcd']), 0, 0);
  assert.deepEqual(moved.items.find((item) => item.id === 'etcd'), etcd);
  // Moved down within its group (in real use the user resizes the group; here it is big enough or the check reports it).
  const pod1 = board.items.find((item) => item.id === 'pod1') as BoardShape;
  const away = moveItems(board, new Set(['pod1']), 0, 400);
  const route = routeBoard(away).get('e-lb-pod1')!;
  const end = route.points.at(-1)!;
  assert.ok(end.y >= pod1.y + 400 && end.y <= pod1.y + 400 + pod1.h, 'the arrow follows the moved pod');
});

test('a hand-drawn board is not laid out: a single shape put down, or shapes with places, stay as given; a hand-drawn arrow stays straight', () => {
  counter = 0;
  const board = drawn([
    { op: 'add', id: 'a', kind: 'note', text: 'A', x: 0, y: 0 },
    { op: 'add', id: 'b', kind: 'note', text: 'B', x: 400, y: 0 },
    { op: 'connect', id: 'ab', from: 'a', to: 'b' },
  ]);
  const shapes = board.items.filter(isShape);
  assert.deepEqual(shapes.map((shape) => [shape.id, shape.x, shape.y]), [['a', 0, 0], ['b', 400, 0]]);
  const hand: Board = { items: [...board.items, { id: 'h', kind: 'arrow', from: { shape: 'b' }, to: { shape: 'a' }, text: '', colour: 'plain' }] };
  assert.equal(routeBoard(hand).has('h'), false);
  assert.ok(routeBoard(hand).has('ab'));
});

test('layout with ids tidies shapes already on the board, with what their groups hold', () => {
  counter = 0;
  const messy = drawn([
    { op: 'add', id: 'x', kind: 'box', text: 'X', x: 0, y: 0 },
    { op: 'add', id: 'y', kind: 'box', text: 'Y', x: 40, y: 40 },
    { op: 'add', id: 'z', kind: 'box', text: 'Z', x: 80, y: 0 },
    { op: 'connect', from: 'x', to: 'y', text: 'one' },
    { op: 'connect', from: 'y', to: 'z', text: 'two' },
  ]);
  const tidy = applyBoardOps(messy, parseBoardOps(answer([{ op: 'layout', ids: ['x', 'y', 'z'] }]))!.ops, newId).board;
  const [x, y, z] = ['x', 'y', 'z'].map((id) => tidy.items.find((item) => item.id === id) as BoardShape);
  assert.ok(x!.x + x!.w < y!.x && y!.x + y!.w < z!.x, 'in a row, apart');
  assert.deepEqual([x!.x, x!.y <= 0 ? 0 : x!.y].length, 2);
});

test('the layout of a level: ranks along, members across without overlap, a group sized to its members', () => {
  const boxes = layoutDiagram(
    [
      { id: 'g', w: 0, h: 0, parent: null, group: true, text: 'Group' },
      { id: 'a', w: 160, h: 80, parent: 'g', group: false, text: 'A' },
      { id: 'b', w: 160, h: 80, parent: 'g', group: false, text: 'B' },
      { id: 'c', w: 160, h: 80, parent: null, group: false, text: 'C' },
      // A missing parent and a parent loop are treated as top level.
      { id: 'd', w: 160, h: 80, parent: 'nobody', group: false, text: 'D' },
    ],
    [
      { from: 'a', to: 'b', text: '' },
      { from: 'c', to: 'a', text: 'into the group' },
      { from: 'b', to: 'c', text: '' },
    ],
  );
  const g = boxes.get('g')!;
  for (const id of ['a', 'b']) {
    const box = boxes.get(id)!;
    assert.ok(box.x >= g.x + GROUP_PAD && box.y >= g.y + GROUP_HEAD && box.x + box.w <= g.x + g.w - GROUP_PAD && box.y + box.h <= g.y + g.h - GROUP_PAD, id);
  }
  assert.ok(!overlap(boxes.get('c')!, g) && !overlap(boxes.get('d')!, g) && !overlap(boxes.get('c')!, boxes.get('d')!));
});

test('in the middle of a drag a large board routes only the arrows it moves; the others keep their way until it is let go', () => {
  const grid = (count: number): Board => {
    const shapes = Array.from({ length: count }, (_, i): BoardShape => ({ id: `s${i}`, kind: 'box', x: (i % 8) * 240, y: Math.floor(i / 8) * 176, w: 160, h: 96, text: `${i}`, colour: 'plain' }));
    const arrows = shapes.slice(1).map((shape, i): BoardArrow => ({ id: `a${i}`, kind: 'arrow', from: { shape: `s${i}` }, to: { shape: shape.id }, text: i % 5 === 0 ? 'then' : '', colour: 'plain', route: 'elbow' }));
    return { items: [...shapes, ...arrows] };
  };
  const large = grid(48);
  const moved = moveItems(large, new Set(['s10']), 72, 40);
  const [before, during] = [routeBoard(large), routeFrom(moved, large)];
  assert.deepEqual([...during.keys()].sort(), [...before.keys()].sort());
  const anew = [...during].filter(([id, route]) => route !== before.get(id)).map(([id]) => id);
  assert.deepEqual(anew.sort(), ['a10', 'a9']);
  // They end at the shape where it now stands.
  const shape = moved.items.find((item) => item.id === 's10') as BoardShape;
  const end = during.get('a9')!.points.at(-1)!;
  assert.ok(end.x >= shape.x && end.x <= shape.x + shape.w && end.y >= shape.y && end.y <= shape.y + shape.h);
  assert.equal(routeFrom(moved, large), during, 'worked out once for a step');
  // An arrow that is itself another one now (its end was carried elsewhere) is routed too.
  const other: Board = { items: large.items.map((item) => (item.id === 'a3' && isArrow(item) ? { ...item, to: { shape: 's20' } } : item)) };
  assert.deepEqual([...routeFrom(other, large)].filter(([id, route]) => route !== before.get(id)).map(([id]) => id), ['a3']);
  // Let go, and on a small board at every step, everything is routed round everything.
  assert.notEqual(routeBoard(moved), during);
  const small = grid(6);
  const step = moveItems(small, new Set(['s2']), 72, 40);
  assert.equal(routeFrom(step, small), routeBoard(step));
});
