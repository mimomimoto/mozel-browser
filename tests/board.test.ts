// shared/board.ts: what a board is, how it is written to its file, and how its parts lie.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOARD_FILE,
  MAX_ITEMS,
  arrowLine,
  boundsOf,
  copyItems,
  emptyBoard,
  itemAt,
  itemsIn,
  moveItems,
  outlinePoint,
  parseBoard,
  removeItems,
  resized,
  restack,
  serializeBoard,
  shapeAt,
  snap,
  type Board,
  type BoardArrow,
  type BoardShape,
} from '../src/shared/board.ts';

const shape = (id: string, kind: BoardShape['kind'], x: number, y: number, w = 100, h = 60, text = ''): BoardShape => ({ id, kind, x, y, w, h, text, colour: 'plain' });
const arrow = (id: string, from: BoardArrow['from'], to: BoardArrow['to']): BoardArrow => ({ id, kind: 'arrow', from, to, text: '', colour: 'plain' });
const sample = (): Board => ({ items: [shape('a', 'box', 0, 0), shape('b', 'ellipse', 300, 0), arrow('ab', { shape: 'a' }, { shape: 'b' }), shape('n', 'note', 0, 200, 160, 120, 'memo')] });

test('a board is written one item to a line and read back as it was', () => {
  const board = sample();
  const text = serializeBoard(board);
  assert.deepEqual(parseBoard(text), { board, problem: null });
  // Three lines open the file, one holds each of the four items, two close it; it ends with a line break.
  assert.equal(text.split('\n').length, 10);
  assert.equal(text.split('\n')[3], '    {"id":"a","kind":"box","x":0,"y":0,"w":100,"h":60,"text":"","colour":"plain"},');
  assert.ok(text.endsWith('}\n'));
  assert.equal(serializeBoard(emptyBoard()), '{\n  "mozel-board": 1,\n  "items": []\n}\n');
  assert.deepEqual(parseBoard(serializeBoard(emptyBoard())), { board: emptyBoard(), problem: null });
  // A file with nothing in it yet is an empty board.
  assert.deepEqual(parseBoard(''), { board: emptyBoard(), problem: null });
  assert.deepEqual(parseBoard('  \n'), { board: emptyBoard(), problem: null });
  assert.ok(BOARD_FILE.test('Plan.board') && BOARD_FILE.test('a/b/Plan.BOARD') && !BOARD_FILE.test('Plan.board.md'));
});

test('a file that is not a board says so and gives nothing to draw or to write over', () => {
  for (const text of ['{', 'hello', '[]', '{"items": []}', '{"mozel-board": "1", "items": []}', '{"mozel-board": 1}', 'null', '42']) {
    const read = parseBoard(text);
    assert.deepEqual(read.board, emptyBoard(), text);
    assert.ok(read.problem && read.problem.length > 10, text);
  }
  assert.equal(parseBoard('{"mozel-board": 2, "items": []}').problem, 'This board was made by a newer Mozel.');
});

test('each item of a file is read as data: what does not hold is left out', () => {
  const text = JSON.stringify({
    'mozel-board': 1,
    items: [
      { id: 'a', kind: 'box', x: 0.4, y: 10.6, w: 100, h: 60, text: 'A', colour: 'blue', onclick: 'x' },
      { id: 'a', kind: 'note', x: 0, y: 0, w: 10, h: 10 }, // the same id again
      { id: 'b', kind: 'hexagon', x: 0, y: 0, w: 10, h: 10 },
      { id: 'c', kind: 'note', x: '0', y: 0, w: 10, h: 10 },
      { id: 'no good', kind: 'note', x: 0, y: 0, w: 10, h: 10 },
      { id: 'd', kind: 'ellipse', x: 1e9, y: -1e9, w: 1, h: 99999, text: 7, colour: 'neon' },
      { id: 'e', kind: 'arrow', from: { shape: 'a' }, to: { x: 5, y: 6 }, text: 'to', colour: 'rose' },
      { id: 'f', kind: 'arrow', from: { shape: 'gone' }, to: { shape: 'a' } },
      { id: 'g', kind: 'arrow', from: { shape: 'a' }, to: { shape: 'a' } },
      { id: 'h', kind: 'arrow', from: { shape: 'a' } },
      'x',
      null,
    ],
  });
  assert.deepEqual(parseBoard(text), {
    problem: null,
    board: {
      items: [
        { id: 'a', kind: 'box', x: 0, y: 11, w: 100, h: 60, text: 'A', colour: 'blue' },
        { id: 'd', kind: 'ellipse', x: 100000, y: -100000, w: 16, h: 4000, text: '', colour: 'plain' },
        { id: 'e', kind: 'arrow', from: { shape: 'a' }, to: { x: 5, y: 6 }, text: 'to', colour: 'rose' },
      ],
    },
  });
  // No more than a board holds.
  const many = JSON.stringify({ 'mozel-board': 1, items: Array.from({ length: MAX_ITEMS + 50 }, (_, i) => ({ id: `s${i}`, kind: 'box', x: i, y: 0, w: 20, h: 20 })) });
  assert.equal(parseBoard(many).board.items.length, MAX_ITEMS);
});

test('an arrow runs from outline to outline of the shapes it holds on to', () => {
  const board = sample();
  const line = arrowLine(board, board.items[2] as BoardArrow)!;
  // A box of 100 × 60 at the origin and an ellipse of the same size 300 to its right: the line leaves the box at its right edge and meets the ellipse at its left.
  assert.deepEqual(line, { from: { x: 100, y: 30 }, to: { x: 300, y: 30 } });
  // A diamond is left where the straight line crosses its edge.
  const diamond = shape('d', 'diamond', 0, 0, 100, 100);
  assert.deepEqual(outlinePoint(diamond, { x: 150, y: 150 }), { x: 75, y: 75 });
  assert.deepEqual(outlinePoint(diamond, { x: 50, y: 50 }), { x: 50, y: 50 });
  const circle = shape('c', 'ellipse', 0, 0, 100, 100);
  const out = outlinePoint(circle, { x: 150, y: 150 });
  assert.ok(Math.abs(Math.hypot(out.x - 50, out.y - 50) - 50) < 0.001);
  // An end with a place of its own is that place; an arrow of no length is not drawn.
  // (The note is 160 × 120 at (0, 200): the line to its centre from below left crosses its lower edge at x = 50.)
  assert.deepEqual(arrowLine(board, arrow('x', { x: 10, y: 400 }, { shape: 'n' })), { from: { x: 10, y: 400 }, to: { x: 50, y: 320 } });
  assert.equal(arrowLine(board, arrow('x', { x: 1, y: 1 }, { x: 1, y: 1 })), null);
  assert.equal(arrowLine(board, arrow('x', { shape: 'gone' }, { x: 1, y: 1 })), null);
});

test('what lies at a point is the item in front; a corner of an ellipse is not the ellipse', () => {
  const board = sample();
  assert.equal(itemAt(board, { x: 50, y: 30 })?.id, 'a');
  assert.equal(itemAt(board, { x: 200, y: 32 })?.id, 'ab');
  assert.equal(itemAt(board, { x: 200, y: 60 }), null);
  assert.equal(itemAt(board, { x: 302, y: 2 }), null);
  assert.equal(itemAt(board, { x: 350, y: 30 })?.id, 'b');
  const stacked: Board = { items: [shape('under', 'box', 0, 0), shape('over', 'box', 50, 0)] };
  assert.equal(itemAt(stacked, { x: 75, y: 30 })?.id, 'over');
  assert.equal(shapeAt(stacked, { x: 75, y: 30 }, 'over')?.id, 'under');
  assert.equal(shapeAt(board, { x: 200, y: 30 }), null);
});

test('moving a shape takes the ends of its arrows along; removing it takes the arrows away', () => {
  const board = sample();
  const moved = moveItems(board, new Set(['b']), 0, 200);
  assert.deepEqual(arrowLine(moved, moved.items[2] as BoardArrow)!.to, outlinePoint(moved.items[1] as BoardShape, { x: 50, y: 30 }));
  assert.deepEqual((moved.items[0] as BoardShape).x, 0);
  // An arrow that is moved by itself moves the ends that are its own, not the ones at a shape.
  const free: Board = { items: [shape('a', 'box', 0, 0), arrow('f', { shape: 'a' }, { x: 300, y: 300 })] };
  assert.deepEqual((moveItems(free, new Set(['f']), 10, -10).items[1] as BoardArrow).to, { x: 310, y: 290 });
  assert.deepEqual((moveItems(free, new Set(['f']), 10, -10).items[1] as BoardArrow).from, { shape: 'a' });
  assert.deepEqual(removeItems(board, new Set(['a'])).items.map((item) => item.id), ['b', 'n']);
  assert.deepEqual(removeItems(board, new Set(['ab'])).items.map((item) => item.id), ['a', 'b', 'n']);
});

test('copies stand in front; an arrow copied with both its shapes joins the copies, with one of them it keeps the other', () => {
  const board = sample();
  let next = 0;
  const newId = (): string => `c${(next += 1)}`;
  const all = copyItems(board, board.items.slice(0, 3), 40, 40, newId);
  assert.deepEqual(all.ids, ['c1', 'c2', 'c3']);
  assert.deepEqual(all.board.items.slice(4), [
    { ...(board.items[0] as BoardShape), id: 'c1', x: 40, y: 40 },
    { ...(board.items[1] as BoardShape), id: 'c2', x: 340, y: 40 },
    { ...(board.items[2] as BoardArrow), id: 'c3', from: { shape: 'c1' }, to: { shape: 'c2' } },
  ]);
  const part = copyItems(board, [board.items[0]!, board.items[2]!], 0, 100, newId);
  assert.deepEqual((part.board.items.at(-1) as BoardArrow).from, { shape: 'c4' });
  assert.deepEqual((part.board.items.at(-1) as BoardArrow).to, { shape: 'b' });
  // Pasted into a board that does not hold the other shape, such an arrow is left out.
  const elsewhere = copyItems(emptyBoard(), [board.items[0]!, board.items[2]!], 0, 0, newId);
  assert.deepEqual(elsewhere.board.items.map((item) => item.kind), ['box']);
});

test('order, bounds, what a rectangle holds, a corner dragged, and the grid', () => {
  const board = sample();
  assert.deepEqual(restack(board, new Set(['a']), 'front').items.map((item) => item.id), ['b', 'ab', 'n', 'a']);
  assert.deepEqual(restack(board, new Set(['n', 'b']), 'back').items.map((item) => item.id), ['b', 'n', 'a', 'ab']);
  assert.deepEqual(boundsOf(board), { x: 0, y: 0, w: 400, h: 320 });
  assert.deepEqual(boundsOf(board, new Set(['n'])), { x: 0, y: 200, w: 160, h: 120 });
  assert.equal(boundsOf(emptyBoard()), null);
  assert.deepEqual(itemsIn(board, { x: -10, y: -10, w: 450, h: 100 }), ['a', 'b', 'ab']);
  // The box begins left of this one; the arrow between the two shapes lies wholly in it.
  assert.deepEqual(itemsIn(board, { x: 10, y: -10, w: 450, h: 100 }), ['b', 'ab']);
  const box = { x: 100, y: 100, w: 100, h: 60 };
  assert.deepEqual(resized(box, 'se', { x: 260, y: 200 }), { x: 100, y: 100, w: 160, h: 100 });
  assert.deepEqual(resized(box, 'nw', { x: 60, y: 80 }), { x: 60, y: 80, w: 140, h: 80 });
  // Dragged past the corner that stays, it stops at its least size and does not turn inside out.
  assert.deepEqual(resized(box, 'se', { x: 0, y: 0 }), { x: 100, y: 100, w: 16, h: 16 });
  assert.deepEqual(resized(box, 'nw', { x: 900, y: 900 }), { x: 184, y: 144, w: 16, h: 16 });
  assert.deepEqual([snap(11), snap(12), snap(-3) + 0, snap(-5)], [8, 16, 0, -8]);
});
