// A board as an AI reads and draws it.
// Three things live here, all pure (nothing of Electron or the DOM):
//
// - The board as words: a graph (shapes with their group, edges) in a stable order (reading order: top to bottom, left
//   to right, never the order of drawing), written as an outline, as a Mermaid flowchart and as JSON. The same text goes
//   to the board's conversation before the user's words, into the companion file beside the board (`X.board.md`), and
//   to a project's conversation when the board is handed on. Groups are not kept on the board: a shape that wholly
//   holds other shapes is their group (a box drawn around notes), read from where things lie.
// - The operations an AI returns to draw on the board: one fenced block of the language `board-ops` at the end of its
//   answer, JSON `{"ops": […]}`. Each is checked as data; what does not hold is left out and said. Applied, they make
//   one change of the board (one step of its undo).
// - What the board's conversation is told: its instructions once, and the board whenever it changed.

import {
  BOARD_COLOURS,
  BOARD_VERSION,
  DEFAULT_COLOUR,
  DEFAULT_SIZE,
  GRID,
  MAX_ITEMS,
  MAX_TEXT,
  SHAPE_KINDS,
  boundsOf,
  isArrow,
  isShape,
  moveItems,
  removeItems,
  snap,
  type ArrowEnd,
  type Board,
  type BoardArrow,
  type BoardColour,
  type BoardItem,
  type BoardShape,
  type Box,
  type ShapeKind,
} from './board.ts';
import { fittedSize, layoutDiagram, type LayoutDirection, type LayoutEdge, type LayoutNode } from './board-layout.ts';

/** The fence's language: the block of an answer Mozel applies to the board. */
export const BOARD_OPS_LANG = 'board-ops';
/** The companion file's name: the board's own name with `.md` after it (`Plan.board` → `Plan.board.md`). */
export function companionOf(boardPath: string): string {
  return `${boardPath}.md`;
}
export const BOARD_COMPANION = /\.board\.md$/i;
/** How many operations one block may hold. */
export const MAX_OPS = 200;

// ----- the board as a graph --------------------------------------------------------------------

export interface GraphShape {
  id: string;
  kind: ShapeKind;
  text: string;
  colour: BoardColour;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The smallest shape that wholly holds this one, or null. */
  group: string | null;
}

export interface GraphEdge {
  id: string;
  from: string | { x: number; y: number };
  to: string | { x: number; y: number };
  text: string;
  colour: BoardColour;
}

export interface BoardGraph {
  shapes: GraphShape[];
  edges: GraphEdge[];
}

const holds = (outer: BoardShape, inner: BoardShape): boolean =>
  outer.id !== inner.id && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h && outer.w * outer.h > inner.w * inner.h;

/** Reading order: top to bottom (within a grid step), then left to right, then by id (stable, whatever was drawn first). */
const reading = (a: Box & { id: string }, b: Box & { id: string }): number => {
  const rowA = Math.round(a.y / GRID);
  const rowB = Math.round(b.y / GRID);
  if (rowA !== rowB) return rowA - rowB;
  if (a.x !== b.x) return a.x - b.x;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

const endOf = (end: ArrowEnd): string | { x: number; y: number } => ('shape' in end ? end.shape : { x: Math.round(end.x), y: Math.round(end.y) });
const endKey = (end: string | { x: number; y: number }): string => (typeof end === 'string' ? end : `${end.x},${end.y}`);

/** The board as a graph in a stable order, its groups read from where things lie. Plain text never groups anything. */
export function boardGraph(board: Board): BoardGraph {
  const shapes = board.items.filter(isShape);
  const groupOf = (shape: BoardShape): string | null => {
    let best: BoardShape | null = null;
    for (const other of shapes) {
      if (other.kind === 'text' || !holds(other, shape)) continue;
      if (!best || other.w * other.h < best.w * best.h) best = other;
    }
    return best?.id ?? null;
  };
  const out: GraphShape[] = shapes
    .map((shape) => ({ id: shape.id, kind: shape.kind, text: shape.text, colour: shape.colour, x: Math.round(shape.x), y: Math.round(shape.y), w: Math.round(shape.w), h: Math.round(shape.h), group: groupOf(shape) }))
    .sort(reading);
  const edges: GraphEdge[] = board.items
    .filter(isArrow)
    .map((arrow) => ({ id: arrow.id, from: endOf(arrow.from), to: endOf(arrow.to), text: arrow.text, colour: arrow.colour }))
    .sort((a, b) => `${endKey(a.from)} ${endKey(a.to)} ${a.id}`.localeCompare(`${endKey(b.from)} ${endKey(b.to)} ${b.id}`, 'en'));
  return { shapes: out, edges };
}

const oneLine = (text: string, max = 200): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/**
 * The board as an outline: each shape on a line (`- [kind id] text`, with its colour where it has one), the members of a
 * group indented under it, then the connections (`a → b: label`). The AI's quickest reading, and a person's.
 */
export function boardOutline(graph: BoardGraph): string {
  if (graph.shapes.length === 0 && graph.edges.length === 0) return '(The board is empty.)';
  const byGroup = new Map<string | null, GraphShape[]>();
  for (const shape of graph.shapes) {
    const list = byGroup.get(shape.group) ?? [];
    list.push(shape);
    byGroup.set(shape.group, list);
  }
  const lines: string[] = [];
  const line = (shape: GraphShape, depth: number): void => {
    const words = shape.text.trim() === '' ? '(no text)' : oneLine(shape.text);
    lines.push(`${'  '.repeat(depth)}- [${shape.kind} ${shape.id}${shape.colour === 'plain' ? '' : ` ${shape.colour}`}] ${words}`);
    for (const member of byGroup.get(shape.id) ?? []) line(member, depth + 1);
  };
  for (const shape of byGroup.get(null) ?? []) line(shape, 0);
  // A member of a shape that is itself inside a group (a nest) is reached through its group above; a member whose
  // group lies outside the board's shapes (never: groups are shapes) would be lost, so what was not written is added.
  const written = new Set<string>();
  for (const one of lines) {
    const id = /^\s*- \[\S+ (\S+?)(?: \S+)?\] /.exec(one)?.[1];
    if (id) written.add(id);
  }
  for (const shape of graph.shapes) if (!written.has(shape.id)) line({ ...shape, group: null }, 0);
  if (graph.edges.length > 0) {
    lines.push('', 'Connections:');
    const name = (end: string | { x: number; y: number }): string => (typeof end === 'string' ? end : `(${end.x}, ${end.y})`);
    for (const edge of graph.edges) lines.push(`- ${edge.id}: ${name(edge.from)} → ${name(edge.to)}${edge.text.trim() === '' ? '' : `: ${oneLine(edge.text)}`}`);
  }
  return lines.join('\n');
}

/** A Mermaid label: quotes inside it become Mermaid's entity, line breaks a space. */
const mermaidLabel = (text: string): string => `"${oneLine(text, 120).replace(/"/g, '#quot;')}"`;

/** The shape of a Mermaid node by the board's kind: a note a doubled box, a box plain, an ellipse round, a diamond a rhombus, text a flag. */
function mermaidNode(shape: GraphShape): string {
  const label = mermaidLabel(shape.text.trim() === '' ? shape.id : shape.text);
  switch (shape.kind) {
    case 'note':
      return `${shape.id}[[${label}]]`;
    case 'ellipse':
      return `${shape.id}(${label})`;
    case 'diamond':
      return `${shape.id}{${label}}`;
    case 'text':
      return `${shape.id}>${label}]`;
    default:
      return `${shape.id}[${label}]`;
  }
}

/** The board as a Mermaid flowchart (top down): groups as subgraphs, each other shape a node, each arrow an edge. */
export function boardMermaid(graph: BoardGraph): string {
  const lines = ['flowchart TD'];
  const members = new Map<string | null, GraphShape[]>();
  for (const shape of graph.shapes) {
    const list = members.get(shape.group) ?? [];
    list.push(shape);
    members.set(shape.group, list);
  }
  const isGroup = (id: string): boolean => (members.get(id)?.length ?? 0) > 0;
  const write = (shape: GraphShape, depth: number): void => {
    const pad = '  '.repeat(depth + 1);
    if (isGroup(shape.id)) {
      lines.push(`${pad}subgraph ${shape.id}[${mermaidLabel(shape.text.trim() === '' ? shape.id : shape.text)}]`);
      for (const member of members.get(shape.id) ?? []) write(member, depth + 1);
      lines.push(`${pad}end`);
      return;
    }
    lines.push(`${pad}${mermaidNode(shape)}`);
  };
  for (const shape of members.get(null) ?? []) write(shape, 0);
  // An arrow whose end lies in the open gets a point of its own, drawn once.
  const points = new Map<string, string>();
  const name = (end: string | { x: number; y: number }): string => {
    if (typeof end === 'string') return end;
    const key = endKey(end);
    let id = points.get(key);
    if (!id) {
      id = `p${points.size + 1}`;
      points.set(key, id);
      lines.push(`  ${id}(( ))`);
    }
    return id;
  };
  for (const edge of graph.edges) {
    const from = name(edge.from);
    const to = name(edge.to);
    lines.push(`  ${from} -->${edge.text.trim() === '' ? '' : `|${mermaidLabel(edge.text)}|`} ${to}`);
  }
  return lines.join('\n');
}

/** The graph as JSON, one shape or edge to a line, in the graph's order. */
export function boardGraphJson(graph: BoardGraph): string {
  const rows = (list: readonly unknown[]): string => (list.length === 0 ? '[]' : `[\n    ${list.map((one) => JSON.stringify(one)).join(',\n    ')}\n  ]`);
  return `{\n  "mozel-board": ${BOARD_VERSION},\n  "shapes": ${rows(graph.shapes)},\n  "edges": ${rows(graph.edges)}\n}`;
}

/** The three readings of a board as one text: the outline, the Mermaid graph, the JSON (what the AI is given). */
export function boardDigest(board: Board): string {
  const graph = boardGraph(board);
  return [`### Outline\n\n${boardOutline(graph)}`, `### Graph (Mermaid)\n\n\`\`\`mermaid\n${boardMermaid(graph)}\n\`\`\``, `### JSON\n\n\`\`\`json\n${boardGraphJson(graph)}\n\`\`\``].join('\n\n');
}

/**
 * The companion file beside a board (`X.board.md`): the same three readings under a head that says what it is. Written
 * by Mozel whenever the board is saved, read by anyone (a person, an agent in the folder); edits to it are written over.
 */
export function boardCompanion(board: Board, name: string): string {
  const graph = boardGraph(board);
  const counts = `${graph.shapes.length} ${graph.shapes.length === 1 ? 'shape' : 'shapes'}, ${graph.edges.length} ${graph.edges.length === 1 ? 'connection' : 'connections'}`;
  return `# ${name}\n\n_This file is written by Mozel beside \`${name}.board\` each time the board is saved, for reading by people and AI agents: the board as an outline, as a Mermaid graph and as JSON (shapes in reading order with their group, then connections). Edit the board, not this file._\n\n${counts}.\n\n## Outline\n\n${boardOutline(graph)}\n\n## Graph (Mermaid)\n\n\`\`\`mermaid\n${boardMermaid(graph)}\n\`\`\`\n\n## JSON\n\n\`\`\`json\n${boardGraphJson(graph)}\n\`\`\`\n`;
}

/** A short mark of a text (FNV-1a), to know whether the board changed since it was last told. */
export function boardHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// ----- the operations an AI returns ----------------------------------------------------------

export type BoardOp =
  | { op: 'add'; id: string | null; kind: ShapeKind; text: string; colour: BoardColour | null; x: number | null; y: number | null; w: number | null; h: number | null; in: string | null }
  | { op: 'set'; id: string; text: string | null; colour: BoardColour | null; x: number | null; y: number | null; w: number | null; h: number | null }
  | { op: 'connect'; id: string | null; from: string; to: string; text: string; colour: BoardColour | null }
  | { op: 'group'; id: string | null; text: string; of: string[]; colour: BoardColour | null }
  | { op: 'move'; ids: string[]; dx: number; dy: number }
  | { op: 'remove'; ids: string[] }
  | { op: 'layout'; ids: string[]; direction: LayoutDirection | null };

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const idOf = (value: unknown): string | null => (typeof value === 'string' && ID.test(value) ? value : null);
const idsOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(idOf).filter((id): id is string => id !== null) : idOf(value) ? [idOf(value)!] : []);
const numberOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null);
const textOf = (value: unknown): string | null => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : null);
const colourOf = (value: unknown): BoardColour | null => ((BOARD_COLOURS as readonly unknown[]).includes(value) ? (value as BoardColour) : null);
const kindOf = (value: unknown): ShapeKind | null => ((SHAPE_KINDS as readonly unknown[]).includes(value) ? (value as ShapeKind) : null);

/** The fenced `board-ops` blocks of an answer, last one first (an answer draws once: the last block is the one applied). */
export function boardOpsBlocks(answer: string): string[] {
  const out: string[] = [];
  const fence = new RegExp(`(^|\\n)(\`{3,})${BOARD_OPS_LANG}[^\\n]*\\n([\\s\\S]*?)\\n\\2(?=\\n|$)`, 'g');
  for (const match of answer.matchAll(fence)) out.push(match[3] ?? '');
  return out.reverse();
}

/** One operation read as data, or why it is not one. */
function readOp(raw: unknown, index: number): { op: BoardOp } | { problem: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { problem: `Operation ${index + 1} is not an object` };
  const value = raw as Record<string, unknown>;
  const where = `Operation ${index + 1} (${typeof value['op'] === 'string' ? value['op'] : '?'})`;
  switch (value['op']) {
    case 'add': {
      const kind = kindOf(value['kind']) ?? 'note';
      return { op: { op: 'add', id: idOf(value['id']), kind, text: textOf(value['text']) ?? '', colour: colourOf(value['colour']), x: numberOf(value['x']), y: numberOf(value['y']), w: numberOf(value['w']), h: numberOf(value['h']), in: idOf(value['in']) } };
    }
    case 'set': {
      const id = idOf(value['id']);
      if (!id) return { problem: `${where}: no id` };
      return { op: { op: 'set', id, text: textOf(value['text']), colour: colourOf(value['colour']), x: numberOf(value['x']), y: numberOf(value['y']), w: numberOf(value['w']), h: numberOf(value['h']) } };
    }
    case 'connect': {
      const from = idOf(value['from']);
      const to = idOf(value['to']);
      if (!from || !to) return { problem: `${where}: from and to name shapes by id` };
      if (from === to) return { problem: `${where}: an arrow joins two shapes, not one with itself` };
      return { op: { op: 'connect', id: idOf(value['id']), from, to, text: textOf(value['text']) ?? '', colour: colourOf(value['colour']) } };
    }
    case 'group': {
      const of = idsOf(value['of']);
      if (of.length === 0) return { problem: `${where}: "of" names the shapes to group` };
      return { op: { op: 'group', id: idOf(value['id']), text: textOf(value['text']) ?? '', of, colour: colourOf(value['colour']) } };
    }
    case 'move': {
      const ids = idsOf(value['ids'] ?? value['id']);
      const dx = numberOf(value['dx']) ?? 0;
      const dy = numberOf(value['dy']) ?? 0;
      if (ids.length === 0) return { problem: `${where}: "ids" names what moves` };
      return { op: { op: 'move', ids, dx, dy } };
    }
    case 'remove': {
      const ids = idsOf(value['ids'] ?? value['id']);
      if (ids.length === 0) return { problem: `${where}: "ids" names what goes` };
      return { op: { op: 'remove', ids } };
    }
    case 'layout': {
      const direction = value['direction'] === 'down' || value['direction'] === 'right' ? value['direction'] : null;
      return { op: { op: 'layout', ids: idsOf(value['ids'] ?? value['id']), direction } };
    }
    default:
      return { problem: `${where}: not an operation Mozel knows (add, set, connect, group, move, remove, layout)` };
  }
}

/**
 * The operations of an answer: its last `board-ops` block, read as JSON `{"ops": […]}` (or a bare list). Null where the
 * answer has no such block. What does not hold is left out and named in `problems`.
 */
export function parseBoardOps(answer: string): { ops: BoardOp[]; problems: string[] } | null {
  const [block] = boardOpsBlocks(answer);
  if (block === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch {
    return { ops: [], problems: ['The board-ops block is not JSON'] };
  }
  const list = Array.isArray(parsed) ? parsed : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as Record<string, unknown>)['ops']) ? ((parsed as Record<string, unknown>)['ops'] as unknown[]) : null;
  if (!list) return { ops: [], problems: ['The board-ops block holds no "ops" list'] };
  const ops: BoardOp[] = [];
  const problems: string[] = [];
  if (list.length > MAX_OPS) problems.push(`Only the first ${MAX_OPS} operations are applied`);
  list.slice(0, MAX_OPS).forEach((raw, index) => {
    const read = readOp(raw, index);
    if ('op' in read) ops.push(read.op);
    else problems.push(read.problem);
  });
  return { ops, problems };
}

export interface AppliedOps {
  board: Board;
  /** How many operations changed the board. */
  applied: number;
  /** The ids of what was added or changed (selected on the board after). */
  ids: string[];
  problems: string[];
}

/** The gap between a shape Mozel places and what stands beside it. */
const PLACE_GAP = 24;
/** Padding inside a group's box, and the room for its label at the top. */
const GROUP_PAD = 24;
const GROUP_HEAD = 32;

/**
 * The operations applied to a board, in order, as one change. An `add` without a place is put down in a column at the
 * right of everything (or under the last member of the group it is put `in`, which grows to hold it); an id already in
 * use, or none, gets one of Mozel's. `newId` makes ids the board does not use.
 */
export function applyBoardOps(board: Board, ops: readonly BoardOp[], newId: () => string): AppliedOps {
  let items: BoardItem[] = [...board.items];
  const problems: string[] = [];
  const ids: string[] = [];
  let applied = 0;
  // The drawing Mozel lays out: what was added without a place, the groups made of it, and the
  // group each stands in; a `layout` op without ids names the drawing's direction, one with ids tidies what is there.
  const auto = new Set<string>();
  const parents = new Map<string, string>();
  let direction: LayoutDirection | null = null;
  const tidy: Array<{ ids: string[]; direction: LayoutDirection }> = [];
  const shapeOf = (id: string): BoardShape | null => {
    const item = items.find((one) => one.id === id);
    return item && isShape(item) ? item : null;
  };
  const has = (id: string): boolean => items.some((one) => one.id === id);
  const take = (wanted: string | null): string => (wanted && !has(wanted) ? wanted : newId());
  /** The next free place in the column at the right of everything: beside the board's right edge, flowing down. */
  let column: { x: number; y: number } | null = null;
  const place = (size: { w: number; h: number }, into: string | null): { x: number; y: number } => {
    const group = into ? shapeOf(into) : null;
    if (group) {
      const members = items.filter(isShape).filter((one) => one.id !== group.id && holds(group, one));
      const bottom = members.length > 0 ? Math.max(...members.map((one) => one.y + one.h)) : group.y + GROUP_HEAD;
      return { x: snap(group.x + GROUP_PAD), y: snap(bottom + (members.length > 0 ? PLACE_GAP : 0)) };
    }
    if (!column) {
      const bounds = boundsOf({ items });
      column = bounds ? { x: snap(bounds.x + bounds.w + PLACE_GAP * 2), y: snap(bounds.y) } : { x: 0, y: 0 };
    }
    const at = { ...column };
    column.y = at.y + size.h + PLACE_GAP;
    return at;
  };
  /** A group grows to hold a shape put inside it. */
  const grow = (groupId: string, shape: BoardShape): void => {
    const group = shapeOf(groupId);
    if (!group) return;
    const right = Math.max(group.x + group.w, shape.x + shape.w + GROUP_PAD);
    const bottom = Math.max(group.y + group.h, shape.y + shape.h + GROUP_PAD);
    items = items.map((one) => (one.id === groupId && isShape(one) ? { ...one, w: right - one.x, h: bottom - one.y } : one));
  };
  for (const op of ops) {
    switch (op.op) {
      case 'add': {
        if (items.length >= MAX_ITEMS) {
          problems.push('The board is full');
          break;
        }
        // Without a size, one its words fit (a long name widens its box instead of running over it).
        const fitted = fittedSize(op.kind, op.text, DEFAULT_SIZE[op.kind]);
        const size = { w: op.w !== null ? Math.max(GRID * 2, op.w) : fitted.w, h: op.h !== null ? Math.max(GRID * 2, op.h) : fitted.h };
        const at = op.x !== null && op.y !== null ? { x: snap(op.x), y: snap(op.y) } : place(size, op.in);
        const id = take(op.id);
        if (op.x === null || op.y === null) auto.add(id);
        if (op.in && shapeOf(op.in)) parents.set(id, op.in);
        const shape: BoardShape = { id, kind: op.kind, text: op.text, colour: op.colour ?? DEFAULT_COLOUR[op.kind], ...at, ...size };
        items.push(shape);
        if (op.in && shapeOf(op.in)) grow(op.in, shape);
        ids.push(id);
        applied += 1;
        break;
      }
      case 'set': {
        const item = items.find((one) => one.id === op.id);
        if (!item) {
          problems.push(`set: no item ${op.id} on the board`);
          break;
        }
        items = items.map((one) => {
          if (one.id !== op.id) return one;
          if (isArrow(one)) return { ...one, ...(op.text !== null ? { text: op.text } : {}), ...(op.colour ? { colour: op.colour } : {}) };
          return {
            ...one,
            ...(op.text !== null ? { text: op.text } : {}),
            ...(op.colour ? { colour: op.colour } : {}),
            ...(op.x !== null ? { x: snap(op.x) } : {}),
            ...(op.y !== null ? { y: snap(op.y) } : {}),
            ...(op.w !== null ? { w: Math.max(GRID * 2, snap(op.w)) } : {}),
            ...(op.h !== null ? { h: Math.max(GRID * 2, snap(op.h)) } : {}),
          };
        });
        ids.push(op.id);
        applied += 1;
        break;
      }
      case 'connect': {
        if (!shapeOf(op.from) || !shapeOf(op.to)) {
          problems.push(`connect: ${!shapeOf(op.from) ? op.from : op.to} is no shape on the board`);
          break;
        }
        if (items.length >= MAX_ITEMS) {
          problems.push('The board is full');
          break;
        }
        const id = take(op.id);
        const arrow: BoardArrow = { id, kind: 'arrow', from: { shape: op.from }, to: { shape: op.to }, text: op.text, colour: op.colour ?? 'plain', route: 'elbow' };
        items.push(arrow);
        ids.push(id);
        applied += 1;
        break;
      }
      case 'group': {
        const members = op.of.map(shapeOf).filter((one): one is BoardShape => one !== null);
        if (members.length === 0) {
          problems.push('group: none of the shapes named is on the board');
          break;
        }
        if (items.length >= MAX_ITEMS) {
          problems.push('The board is full');
          break;
        }
        const bounds = boundsOf({ items: members }, new Set(members.map((one) => one.id)))!;
        const id = take(op.id);
        const box: BoardShape = {
          id,
          kind: 'box',
          text: op.text,
          colour: op.colour ?? 'plain',
          x: snap(bounds.x - GROUP_PAD),
          y: snap(bounds.y - GROUP_HEAD),
          w: snap(bounds.w + GROUP_PAD * 2),
          h: snap(bounds.h + GROUP_HEAD + GROUP_PAD),
        };
        // Behind its members, so that they stay in front and in reach.
        items = [box, ...items];
        for (const member of members) parents.set(member.id, id);
        if (members.every((member) => auto.has(member.id))) auto.add(id);
        ids.push(id);
        applied += 1;
        break;
      }
      case 'move': {
        const known = op.ids.filter(has);
        if (known.length === 0) {
          problems.push('move: none of the items named is on the board');
          break;
        }
        items = moveItems({ items }, new Set(known), snap(op.dx), snap(op.dy)).items;
        ids.push(...known);
        applied += 1;
        break;
      }
      case 'remove': {
        const known = op.ids.filter(has);
        if (known.length === 0) {
          problems.push('remove: none of the items named is on the board');
          break;
        }
        items = removeItems({ items }, new Set(known)).items;
        for (const id of known) auto.delete(id);
        applied += 1;
        break;
      }
      case 'layout': {
        if (op.ids.length === 0) direction = op.direction ?? 'right';
        else {
          const known = op.ids.filter((id) => shapeOf(id) !== null);
          if (known.length === 0) {
            problems.push('layout: none of the shapes named is on the board');
            break;
          }
          tidy.push({ ids: known, direction: op.direction ?? 'right' });
          ids.push(...known);
        }
        applied += 1;
        break;
      }
    }
  }
  // The drawing: what Mozel placed, less what stands in a group that was there before (it was put in that group).
  const drawing = new Set([...auto].filter((id) => shapeOf(id) !== null));
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of drawing) {
      const parent = parents.get(id);
      if (parent !== undefined && !drawing.has(parent)) {
        drawing.delete(id);
        changed = true;
      }
    }
  }
  const linked = items.some((item) => isArrow(item) && 'shape' in item.from && 'shape' in item.to && drawing.has(item.from.shape) && drawing.has(item.to.shape));
  const nested = [...drawing].some((id) => parents.has(id));
  if (drawing.size >= 2 && (linked || nested || direction !== null)) items = laidOut(items, drawing, (id) => parents.get(id) ?? null, direction ?? 'right', null);
  for (const one of tidy) {
    const graph = boardGraph({ items });
    const groupOf = new Map(graph.shapes.map((shape) => [shape.id, shape.group]));
    const chosen = new Set(one.ids);
    // What a named group holds goes with it.
    for (const shape of graph.shapes) {
      let group = shape.group;
      while (group !== null && !chosen.has(group)) group = groupOf.get(group) ?? null;
      if (group !== null) chosen.add(shape.id);
    }
    const bounds = boundsOf({ items }, chosen);
    items = laidOut(items, chosen, (id) => groupOf.get(id) ?? null, one.direction, bounds ? { x: snap(bounds.x), y: snap(bounds.y) } : null);
  }
  const left = new Set(items.map((one) => one.id));
  return { board: { items }, applied, ids: [...new Set(ids)].filter((id) => left.has(id)), problems };
}

/**
 * The shapes named laid out as a diagram (shared/board-layout.ts): each group sized to what it holds, the arrows among
 * them routed at right angles. The whole stands at `anchor`, or at the right of everything else on the board; groups go
 * behind, the outer behind the inner.
 */
function laidOut(items: BoardItem[], chosen: ReadonlySet<string>, parentOf: (id: string) => string | null, direction: LayoutDirection, anchor: { x: number; y: number } | null): BoardItem[] {
  const shapes = items.filter(isShape).filter((shape) => chosen.has(shape.id));
  const parent = (id: string): string | null => {
    const p = parentOf(id);
    return p !== null && chosen.has(p) ? p : null;
  };
  const groups = new Set(shapes.map((shape) => parent(shape.id)).filter((id): id is string => id !== null));
  const nodes: LayoutNode[] = shapes.map((shape) => ({ id: shape.id, w: shape.w, h: shape.h, parent: parent(shape.id), group: groups.has(shape.id), text: shape.text }));
  const edges: LayoutEdge[] = items.filter(isArrow).flatMap((arrow) => ('shape' in arrow.from && 'shape' in arrow.to && chosen.has(arrow.from.shape) && chosen.has(arrow.to.shape) ? [{ from: arrow.from.shape, to: arrow.to.shape, text: arrow.text }] : []));
  const boxes = layoutDiagram(nodes, edges, direction);
  let at = anchor;
  if (!at) {
    const others = new Set(items.filter((item) => !chosen.has(item.id) && !(isArrow(item) && 'shape' in item.from && 'shape' in item.to && chosen.has(item.from.shape) && chosen.has(item.to.shape))).map((item) => item.id));
    const bounds = others.size > 0 ? boundsOf({ items }, others) : null;
    at = bounds ? { x: snap(bounds.x + bounds.w + PLACE_GAP * 4), y: snap(bounds.y) } : { x: 0, y: 0 };
  }
  const placed = items.map((item): BoardItem => {
    if (isArrow(item)) return 'shape' in item.from && 'shape' in item.to && chosen.has(item.from.shape) && chosen.has(item.to.shape) ? { ...item, route: 'elbow' } : item;
    const box = boxes.get(item.id);
    if (!box) return item;
    return { ...item, x: at.x + box.x, y: at.y + box.y, ...(groups.has(item.id) ? { w: box.w, h: box.h } : {}) };
  });
  const depth = (id: string): number => {
    let count = 0;
    for (let p = parent(id); p !== null && count < 50; p = parent(p)) count += 1;
    return count;
  };
  const back = placed.filter((item) => groups.has(item.id)).sort((p, q) => depth(p.id) - depth(q.id));
  return [...back, ...placed.filter((item) => !groups.has(item.id))];
}

/** What the conversation says of a drawing that landed: "Drew on the board: 3 added, 1 connected". */
export function drewWords(ops: readonly BoardOp[], applied: number): string {
  if (applied === 0) return 'Nothing of the drawing could be applied';
  const count = (kind: BoardOp['op']): number => ops.filter((op) => op.op === kind).length;
  const parts = [
    [count('add'), 'added'],
    [count('connect'), 'connected'],
    [count('group'), 'grouped'],
    [count('set'), 'changed'],
    [count('move'), 'moved'],
    [count('remove'), 'removed'],
    [count('layout'), 'laid out'],
  ] as const;
  return `Drew on the board: ${parts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(', ')}`;
}

// ----- what the conversation is told ---------------------------------------------------------

/** What the agent of a board's conversation is told with the first message, before the board itself (T3 owns its own instructions). */
export const BOARD_CHAT_INSTRUCTIONS = [
  'You brainstorm with the user on a whiteboard in Mozel, in a panel beside it. The board holds notes, boxes, ellipses, diamonds, plain text and arrows; a shape that holds other shapes is their group.',
  // Where the rest of Mozel is learnt (decision 0018), inside the instructions: an old message's are taken off by their first and last sentence.
  'If you have Mozel’s MCP server (named “mozel”), mozel://guide and mozel://state say what Mozel is and what is open, and its tools can arrange Mozel’s window, each change asked of the user first.',
  'Mozel gives you the board with the user’s words: the first time, and again whenever it changed (an outline, a Mermaid graph and JSON with every id and position). A message without it means the board is as you last saw it. Think with the user: ask, propose structure, name what is missing, keep answers short.',
  `To draw on the board, end your answer with exactly one fenced block whose language is ${BOARD_OPS_LANG}, holding JSON {"ops": [...]}. Mozel applies it at once as one change the user can undo. Operations:`,
  '{"op":"add","id":"new-id","kind":"note|box|ellipse|diamond|text","text":"...","colour":"plain|yellow|orange|rose|violet|blue|green","in":"group-id"} (a group is a box added before its members, each member naming it with "in"; groups may hold groups);',
  '{"op":"connect","id":"new-id","from":"shape-id","to":"shape-id","text":"label"} (a label of one to three words);',
  '{"op":"set","id":"...","text":"...","colour":"..."} (only the fields given change);',
  '{"op":"group","id":"new-id","text":"label","of":["id","id"]} (a box drawn around shapes already there);',
  '{"op":"layout","direction":"right|down"} (the direction of this drawing: right is the default, down for hierarchies and flows read top to bottom);',
  '{"op":"layout","ids":["..."],"direction":"right|down"} (tidies shapes already on the board, with what their groups hold);',
  '{"op":"move","ids":["..."],"dx":0,"dy":0}; {"op":"remove","ids":["..."]}.',
  'Give structure, not places: Mozel lays a drawing out itself (layers in the direction of the arrows, every group sized to what it holds, arrows routed round shapes at right angles, labels where they cover nothing) and puts it beside what is on the board. Leave out x, y, w and h; give them only to put one shape at a place the user asked for, and then the drawing is not laid out.',
  'Ids are short words of letters, digits, - and _ (40 at most): use the ids Mozel gave for what is there, new ones for what you add. Keep each text short enough for its shape. Say in one line what you drew, outside the block. Draw only when the user asks for it or agrees to it; never when they only ask a question.',
].join(' ');

/**
 * What stands before the user's words in a message to a board's conversation: the instructions once (the first
 * message), and the board (its digest) when it goes: the first time, or when it changed since it was last told.
 */
export function boardMessageBefore(name: string, digest: string | null, first: boolean): string {
  const parts: string[] = [];
  if (first) parts.push(BOARD_CHAT_INSTRUCTIONS);
  if (digest !== null) parts.push(`${first ? 'The board' : 'The board changed since you last saw it; it is now'} “${oneLine(name, 120)}”:\n\n${digest}`);
  return parts.length === 0 ? '' : `${parts.join('\n\n')}\n\n`;
}


/**
 * What a project's conversation is given when the board is handed on: a line naming the board, then its three
 * readings. The first line names the thread.
 */
export function boardHandoff(name: string, board: Board): string {
  return `Brainstorm from the board “${oneLine(name, 120)}”\n\nThe board below was drawn in Mozel’s whiteboard (notes, shapes and arrows; a shape that holds others is their group). Take it as the brief: its structure, its words, its connections.\n\n${boardDigest(board)}\n`;
}
