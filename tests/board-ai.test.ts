// shared/board-ai.ts: a board as an AI reads it (outline, Mermaid, JSON, in a stable order, groups read from where
// things lie), the operations an AI returns and how they land on the board, and what the conversation is told.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBoard, serializeBoard, type Board, type BoardArrow, type BoardShape } from '../src/shared/board.ts';
import {
  BOARD_CHAT_INSTRUCTIONS,
  BOARD_COMPANION,
  applyBoardOps,
  boardCompanion,
  boardDigest,
  boardGraph,
  boardHandoff,
  boardHash,
  boardMermaid,
  boardMessageBefore,
  boardOpsBlocks,
  boardOutline,
  companionOf,
  drewWords,
  parseBoardOps,
} from '../src/shared/board-ai.ts';

const shape = (id: string, kind: BoardShape['kind'], x: number, y: number, w = 160, h = 80, text = '', colour: BoardShape['colour'] = 'plain'): BoardShape => ({ id, kind, x, y, w, h, text, colour });
const arrow = (id: string, from: BoardArrow['from'], to: BoardArrow['to'], text = ''): BoardArrow => ({ id, kind: 'arrow', from, to, text, colour: 'plain' });
/** Drawn in no particular order: a group box drawn last, its two notes inside it, a diamond at the right, an arrow. */
const sample = (): Board => ({
  items: [shape('b', 'note', 48, 80, 160, 120, 'Second note', 'yellow'), shape('d', 'diamond', 400, 40, 152, 112, 'Worth it?'), arrow('bd', { shape: 'b' }, { shape: 'd' }, 'then'), shape('a', 'note', 48, -80, 160, 120, 'First "note"', 'yellow'), shape('g', 'box', 0, -144, 256, 368, 'Phase 1'), shape('t', 'text', 600, 0, 200, 32, 'A loose word'), arrow('free', { shape: 'd' }, { x: 700, y: 300 })],
});
let counter = 0;
const newId = (): string => `n${(counter += 1)}`;

test('the graph is in reading order, whatever was drawn first, and a shape that holds others is their group', () => {
  const graph = boardGraph(sample());
  assert.deepEqual(graph.shapes.map((one) => [one.id, one.group]), [['g', null], ['a', 'g'], ['t', null], ['d', null], ['b', 'g']]);
  assert.deepEqual(graph.edges.map((one) => one.id), ['bd', 'free']);
  assert.deepEqual(graph.edges[1]!.to, { x: 700, y: 300 });
  // The same board drawn in another order reads the same.
  const shuffled: Board = { items: [...sample().items].reverse() };
  assert.deepEqual(boardGraph(shuffled), graph);
  // Plain text never groups anything, and a shape does not group one as large as itself.
  const twins: Board = { items: [shape('x', 'box', 0, 0), shape('y', 'box', 0, 0), shape('w', 'text', -100, -100, 1000, 1000)] };
  assert.deepEqual(boardGraph(twins).shapes.map((one) => one.group), [null, null, null]);
});

test('the outline nests members under their group and lists connections; the Mermaid graph has subgraphs, shapes and labels', () => {
  const graph = boardGraph(sample());
  assert.equal(
    boardOutline(graph),
    ['- [box g] Phase 1', '  - [note a yellow] First "note"', '  - [note b yellow] Second note', '- [text t] A loose word', '- [diamond d] Worth it?', '', 'Connections:', '- bd: b → d: then', '- free: d → (700, 300)'].join('\n'),
  );
  const mermaid = boardMermaid(graph);
  assert.equal(
    mermaid,
    ['flowchart TD', '  subgraph g["Phase 1"]', '    a[["First #quot;note#quot;"]]', '    b[["Second note"]]', '  end', '  t>"A loose word"]', '  d{"Worth it?"}', '  b -->|"then"| d', '  p1(( ))', '  d --> p1'].join('\n'),
  );
  assert.equal(boardOutline(boardGraph({ items: [] })), '(The board is empty.)');
  // The digest holds all three readings; the companion file names the board and says what it is.
  const digest = boardDigest(sample());
  assert.ok(digest.includes('### Outline') && digest.includes('```mermaid') && digest.includes('```json') && digest.includes('"shapes": [') && digest.includes('"group":"g"'));
  const companion = boardCompanion(sample(), 'Plan');
  assert.ok(companion.startsWith('# Plan\n') && companion.includes('`Plan.board`') && companion.includes('5 shapes, 2 connections'));
  assert.equal(companionOf('notes/Plan.board'), 'notes/Plan.board.md');
  assert.ok(BOARD_COMPANION.test('Plan.board.md') && !BOARD_COMPANION.test('Plan.board'));
  // The hash is of the words: the same board gives the same, a changed one another.
  assert.equal(boardHash(digest), boardHash(boardDigest(sample())));
  assert.notEqual(boardHash(digest), boardHash(boardDigest({ items: sample().items.slice(1) })));
});

test('the last board-ops block of an answer is the one read; each operation is read as data', () => {
  const answer = ['Here is a plan.', '', '```board-ops', '{"ops":[{"op":"add","id":"x","kind":"note","text":"One"}]}', '```', '', 'And a better one:', '', '````board-ops', '{"ops":[', '  {"op":"add","id":"two","kind":"box","text":"Two","colour":"blue","x":10,"y":14},', '  {"op":"set","id":"a","text":"Renamed","w":200},', '  {"op":"connect","from":"a","to":"two","text":"next"},', '  {"op":"group","id":"grp","text":"Later","of":["two","d"]},', '  {"op":"move","ids":["d"],"dx":16,"dy":-8},', '  {"op":"remove","ids":["t"]},', '  {"op":"paint","id":"a"},', '  {"op":"connect","from":"a","to":"a"},', '  "nonsense"', ']}', '````'].join('\n');
  assert.equal(boardOpsBlocks(answer).length, 2);
  const read = parseBoardOps(answer)!;
  assert.deepEqual(read.ops.map((op) => op.op), ['add', 'set', 'connect', 'group', 'move', 'remove']);
  assert.deepEqual(read.problems, ['Operation 7 (paint): not an operation Mozel knows (add, set, connect, group, move, remove, layout)', 'Operation 8 (connect): an arrow joins two shapes, not one with itself', 'Operation 9 is not an object']);
  assert.equal(parseBoardOps('No drawing here.\n```json\n{"ops":[]}\n```'), null);
  assert.deepEqual(parseBoardOps('```board-ops\nnot json\n```'), { ops: [], problems: ['The board-ops block is not JSON'] });
  assert.deepEqual(parseBoardOps('```board-ops\n{"items":[]}\n```'), { ops: [], problems: ['The board-ops block holds no "ops" list'] });
  // A bare list is a list of operations too.
  assert.equal(parseBoardOps('```board-ops\n[{"op":"remove","ids":["a"]}]\n```')!.ops.length, 1);
});

test('operations land on the board as one change: placed, grouped, connected, moved, removed; what does not hold is said', () => {
  counter = 0;
  const board = sample();
  const read = parseBoardOps(
    ['```board-ops', JSON.stringify({ ops: [
      { op: 'add', id: 'two', kind: 'box', text: 'Two', colour: 'blue', x: 10, y: 14 },
      { op: 'add', kind: 'note', text: 'Placed by Mozel' },
      { op: 'add', id: 'd', kind: 'ellipse', text: 'Id in use' },
      { op: 'add', id: 'inner', kind: 'note', text: 'Inside Phase 1', in: 'g' },
      { op: 'set', id: 'a', text: 'Renamed', w: 203 },
      { op: 'set', id: 'bd', text: 'later' },
      { op: 'connect', id: 'e1', from: 'a', to: 'two', text: 'next' },
      { op: 'connect', from: 'a', to: 'nowhere' },
      { op: 'group', id: 'grp', text: 'Later', of: ['two', 'd'] },
      { op: 'move', ids: ['d', 'ghost'], dx: 16, dy: -8 },
      { op: 'remove', ids: ['t'] },
      { op: 'remove', ids: ['ghost'] },
    ] }), '```'].join('\n'),
  )!;
  const result = applyBoardOps(board, read.ops, newId);
  const shapes = result.board.items.filter((one): one is BoardShape => one.kind !== 'arrow');
  const byId = (id: string): BoardShape => shapes.find((one) => one.id === id)!;
  // Placed where asked, on the grid; without a place, in a column at the right of everything; an id in use gets Mozel's.
  assert.deepEqual([byId('two').x, byId('two').y, byId('two').colour], [8, 16, 'blue']);
  const placed = shapes.find((one) => one.text === 'Placed by Mozel')!;
  assert.equal(placed.id, 'n1');
  assert.ok(placed.x >= 800 + 48, `right of everything: ${placed.x}`);
  const taken = shapes.find((one) => one.text === 'Id in use')!;
  assert.equal(taken.id, 'n2');
  assert.equal(taken.y, placed.y + placed.h + 24);
  // Inside the group: under its last member, and the group grew to hold it.
  const inner = byId('inner');
  assert.deepEqual([inner.x, inner.y], [24, 224]);
  const group = byId('g');
  assert.ok(group.y + group.h >= inner.y + inner.h + 24);
  // Set: only the fields given; a text of 203 lands on the grid; an arrow's label too.
  assert.deepEqual([byId('a').text, byId('a').w, byId('a').h], ['Renamed', 200, 120]);
  assert.equal((result.board.items.find((one) => one.id === 'bd') as BoardArrow).text, 'later');
  // Connected, and the new group's box stands behind everything.
  assert.deepEqual(result.board.items.find((one) => one.id === 'e1'), { id: 'e1', kind: 'arrow', from: { shape: 'a' }, to: { shape: 'two' }, text: 'next', colour: 'plain', route: 'elbow' });
  assert.equal(result.board.items[0]!.id, 'grp');
  assert.ok(byId('grp').x <= 8 - 24 && byId('grp').text === 'Later');
  // Moved by the grid, removed with its arrows; the ghost is named.
  assert.deepEqual([byId('d').x, byId('d').y], [416, 32]);
  assert.equal(shapes.some((one) => one.id === 't'), false);
  assert.deepEqual(result.problems, ['connect: nowhere is no shape on the board', 'remove: none of the items named is on the board']);
  assert.equal(result.applied, 10);
  assert.ok(result.ids.includes('two') && result.ids.includes('grp') && result.ids.includes('d') && !result.ids.includes('t'));
  // What came out is a board the file reads back whole.
  assert.deepEqual(parseBoard(serializeBoard(result.board)).board, result.board);
  assert.equal(drewWords(read.ops, result.applied), 'Drew on the board: 4 added, 2 connected, 1 grouped, 2 changed, 1 moved, 2 removed');
  assert.equal(drewWords(read.ops, 0), 'Nothing of the drawing could be applied');
});

test('the conversation is told its instructions once, and the board when it goes; the hand-off names the board first', () => {
  const digest = boardDigest(sample());
  const first = boardMessageBefore('Plan', digest, true);
  assert.ok(first.startsWith(BOARD_CHAT_INSTRUCTIONS));
  assert.ok(first.includes('The board “Plan”:\n\n### Outline') && first.endsWith('\n\n'));
  const changed = boardMessageBefore('Plan', digest, false);
  assert.ok(changed.startsWith('The board changed since you last saw it; it is now “Plan”:'));
  assert.ok(!changed.includes(BOARD_CHAT_INSTRUCTIONS));
  assert.equal(boardMessageBefore('Plan', null, false), '');
  assert.ok(BOARD_CHAT_INSTRUCTIONS.includes('board-ops') && BOARD_CHAT_INSTRUCTIONS.includes('"op":"group"'));
  const handoff = boardHandoff('Plan', sample());
  assert.equal(handoff.split('\n')[0], 'Brainstorm from the board “Plan”');
  assert.ok(handoff.includes('### JSON'));
});
