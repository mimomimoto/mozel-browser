// A terminal tab's own panes: more terminals inside the one tab, each its own program in the same folder, split right
// or down as iTerm2 and Warp split. The tab's own terminal (its `sessionId`, `cwd`, `tmuxName`) is the leaf named by
// the tab's id; every other leaf is one of `panes.list`. A tab of one terminal has no `panes`. The tab's own session
// is always one of its panes: when the pane that holds it is closed, the pane that takes its room hands the tab its
// session.
//
// The shells of a tab are shown one at a time by default, under a strip of their names, as the tabs of one Terminal
// window: the tree still holds them (its leaves are the strip's order), and Show Side by Side or Show Stacked lays them
// out again.
//
// Pure: shared by main (the state, what is kept on disk) and the renderer (the grid in the stage's pane).

import { ID_PATTERN, type ShellView, type TerminalItem, type TerminalPane, type TerminalPanes } from './ipc.ts';
import { clampRatio, countLeaves, hasLeaf, leaf, leaves, parseTree, removeLeaf, replaceLeaf, setRatio, split, splitLeaf, type SplitDirection, type Tree } from './layout.ts';

/** As many terminals as one tab holds: as the stage's own panes. */
export const MAX_TERMINAL_PANES = 8;

/** Where a new pane goes beside the one it is split from. */
export type PaneSide = 'right' | 'down';

/** Every terminal of a tab, in reading order (left before right, top before bottom); the tab's own as a pane with the tab's id. */
export function terminalsOf(item: TerminalItem): TerminalPane[] {
  const own: TerminalPane = { id: item.id, sessionId: item.sessionId, cwd: item.cwd, tmuxName: item.tmuxName };
  if (!item.panes) return [own];
  const byId = new Map(item.panes.list.map((pane) => [pane.id, pane]));
  return leaves(item.panes.root).flatMap((paneId) => (paneId === item.id ? [own] : byId.has(paneId) ? [byId.get(paneId)!] : []));
}

/** How a tab shows its shells: null for a tab of one terminal (no strip, no split). */
export function viewOf(item: TerminalItem): ShellView | null {
  return item.panes ? (item.panes.view ?? 'split') : null;
}

/** The pane whose terminal has the keyboard: the tab's own when it is not split. */
export function focusedPane(item: TerminalItem): string {
  return item.panes && hasLeaf(item.panes.root, item.panes.focus) ? item.panes.focus : item.id;
}

/** The pane that shows this session, or null. */
export function paneOfSession(item: TerminalItem, sessionId: string): string | null {
  if (sessionId === '') return null;
  return terminalsOf(item).find((pane) => pane.sessionId === sessionId)?.id ?? null;
}

/** Every session the tab shows (its own first when it is not split). */
export function sessionsOf(item: TerminalItem): string[] {
  return terminalsOf(item)
    .map((pane) => pane.sessionId)
    .filter((sessionId) => sessionId !== '');
}

/** The sessions the tab shows now: the one shell shown when it shows one at a time, else every one of them. */
export function shownSessionsOf(item: TerminalItem): string[] {
  if (viewOf(item) !== 'one') return sessionsOf(item);
  const shown = terminalsOf(item).find((pane) => pane.id === focusedPane(item));
  return shown && shown.sessionId !== '' ? [shown.sessionId] : [];
}

/**
 * The tab with `pane` split off `target`, on its right or below it, and the keyboard in it; null when `target` is none of
 * its panes or it holds as many as it can. A split is asked for by name: the tab shows its shells side by side from then
 * on (no `view`), also when it showed them one at a time.
 */
export function withSplit(item: TerminalItem, target: string, pane: TerminalPane, side: PaneSide): TerminalPanes | null {
  const root = item.panes?.root ?? leaf(item.id);
  if (!hasLeaf(root, target) || countLeaves(root) >= MAX_TERMINAL_PANES || hasLeaf(root, pane.id)) return null;
  return { root: splitLeaf(root, target, pane.id, side === 'right' ? 'right' : 'bottom'), list: [...(item.panes?.list ?? []), pane], focus: pane.id };
}

/**
 * Leaves in one row (or one column), each the same share: the first takes 1/n, the rest share what is left the same way.
 * Null for no leaves.
 */
export function chainOf(ids: readonly string[], direction: SplitDirection): Tree<string> | null {
  if (ids.length === 0) return null;
  const [first, ...rest] = ids;
  const tail = chainOf(rest, direction);
  return tail ? split(direction, leaf(first!), tail, 1 / ids.length) : leaf(first!);
}

/**
 * The tab with one more shell, shown and with the keyboard: a tab of one terminal shows its shells one at a time
 * from now on (the default), with the new one last in the strip; one that shows them one at a time gets it
 * last; one that shows them side by side gets it on the right of the one with the keyboard. Null when it holds as many as
 * it can or the id is taken.
 */
export function withShell(item: TerminalItem, pane: TerminalPane): TerminalPanes | null {
  const order = terminalsOf(item).map((one) => one.id);
  if (order.length >= MAX_TERMINAL_PANES || order.includes(pane.id)) return null;
  const view = viewOf(item) ?? 'one';
  if (view === 'split') return withSplit(item, focusedPane(item), pane, 'right');
  return { root: chainOf([...order, pane.id], 'row')!, list: [...(item.panes?.list ?? []), pane], focus: pane.id, view: 'one' };
}

/**
 * The tab with its shells shown another way: one at a time under the strip, or all of them side by side ('row') or
 * stacked ('column'), each the same share, in the strip's order (no `view`: side by side is what a tab without one does).
 * Null for a tab of one terminal, or when nothing would change.
 */
export function withView(item: TerminalItem, view: 'one' | 'row' | 'column'): TerminalPanes | null {
  const panes = item.panes;
  if (!panes) return null;
  if (view === 'one') return panes.view === 'one' ? null : { ...panes, view: 'one' };
  const root = chainOf(terminalsOf(item).map((one) => one.id), view)!;
  if (viewOf(item) === 'split' && formOf(root) === formOf(panes.root)) return null;
  return { root, list: panes.list, focus: panes.focus };
}

/** The tab with one shell moved to `index` in the strip; null when it shows its shells side by side, or nothing moves. */
export function withMoved(item: TerminalItem, paneId: string, index: number): TerminalPanes | null {
  if (viewOf(item) !== 'one') return null;
  const order = terminalsOf(item).map((one) => one.id);
  const from = order.indexOf(paneId);
  const to = Math.max(0, Math.min(order.length - 1, Math.round(index)));
  if (from === -1 || from === to) return null;
  order.splice(from, 1);
  order.splice(to, 0, paneId);
  return { ...item.panes!, root: chainOf(order, 'row')! };
}

/** Every split of the tree goes along `direction`: its shells stand in one row, or in one column. */
export function laidAlong(node: Tree<string>, direction: SplitDirection): boolean {
  return node.kind === 'leaf' || (node.direction === direction && laidAlong(node.a, direction) && laidAlong(node.b, direction));
}

/** A tree's form: its directions and leaves, without ids or ratios. */
function formOf(node: Tree<string>): string {
  return node.kind === 'leaf' ? node.value : `${node.direction}(${formOf(node.a)},${formOf(node.b)})`;
}

/**
 * The pane that takes the room of `target` when it goes: the sibling's leaf nearest to it (the first of the sibling below
 * or on the right, the last of the one above or on the left). Null when `target` is the only pane or none of them.
 */
export function heirOf(root: Tree<string>, target: string): string | null {
  if (root.kind === 'leaf') return null;
  if (root.a.kind === 'leaf' && root.a.value === target) return leaves(root.b)[0] ?? null;
  if (root.b.kind === 'leaf' && root.b.value === target) return leaves(root.a).at(-1) ?? null;
  return (hasLeaf(root.a, target) ? heirOf(root.a, target) : null) ?? (hasLeaf(root.b, target) ? heirOf(root.b, target) : null);
}

/** What a tab becomes when one of its panes is closed: a patch for it. Null when the pane is the tab's last (the tab closes instead) or none of its panes. */
export function withoutPane(item: TerminalItem, paneId: string): Pick<TerminalItem, 'sessionId' | 'cwd' | 'tmuxName' | 'panes'> | null {
  const panes = item.panes;
  if (!panes || !hasLeaf(panes.root, paneId)) return null;
  const heir = heirOf(panes.root, paneId);
  let root = removeLeaf(panes.root, paneId);
  if (!root || heir === null) return null;
  let list = panes.list.filter((pane) => pane.id !== paneId);
  let own = { sessionId: item.sessionId, cwd: item.cwd, tmuxName: item.tmuxName };
  let focus = panes.focus === paneId || !hasLeaf(root, panes.focus) ? heir : panes.focus;
  if (paneId === item.id) {
    // The tab's own terminal went: the pane that takes its room is the tab's own from now on, with its session.
    const next = list.find((pane) => pane.id === heir);
    if (!next) return null;
    own = { sessionId: next.sessionId, cwd: next.cwd, tmuxName: next.tmuxName };
    list = list.filter((pane) => pane.id !== heir);
    root = replaceLeaf(root, heir, leaf(item.id));
    if (focus === heir) focus = item.id;
  }
  return { ...own, panes: countLeaves(root) < 2 ? null : { root, list, focus, ...(panes.view ? { view: panes.view } : {}) } };
}

/** The tab with the keyboard in `paneId`; null when that is none of its panes or has it already. */
export function withFocus(item: TerminalItem, paneId: string): TerminalPanes | null {
  if (!item.panes || !hasLeaf(item.panes.root, paneId) || item.panes.focus === paneId) return null;
  return { ...item.panes, focus: paneId };
}

/** The pane `step` panes on from the one with the keyboard, in reading order, round at the ends. */
export function cycledPane(item: TerminalItem, step: number): string {
  const order = terminalsOf(item).map((pane) => pane.id);
  const at = order.indexOf(focusedPane(item));
  if (order.length < 2 || at === -1) return focusedPane(item);
  return order[(((at + step) % order.length) + order.length) % order.length]!;
}

/** The tab with one of its dividers at `ratio` (kept between the stage's bounds). */
export function withRatio(item: TerminalItem, splitId: string, ratio: number): TerminalPanes | null {
  if (!item.panes) return null;
  return { ...item.panes, root: setRatio(item.panes.root, splitId, clampRatio(ratio)) };
}

const isPaneId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && ID_PATTERN.test(value);

/**
 * A tab's panes as read from disk: every leaf the tab's own id or one pane of the list, none twice, the tab's own among
 * them; sessions are '' (each gets one when Mozel starts). Null for a tab of one terminal or anything that cannot be used.
 */
export function parsePanes(raw: unknown, itemId: string): TerminalPanes | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const list: TerminalPane[] = [];
  for (const entry of Array.isArray(record['list']) ? record['list'] : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const one = entry as Record<string, unknown>;
    if (!isPaneId(one['id']) || one['id'] === itemId || list.some((pane) => pane.id === one['id'])) continue;
    list.push({ id: one['id'], sessionId: '', cwd: typeof one['cwd'] === 'string' ? one['cwd'] : '', tmuxName: typeof one['tmuxName'] === 'string' && one['tmuxName'] ? one['tmuxName'] : null });
  }
  const known = new Set([itemId, ...list.map((pane) => pane.id)]);
  const parsed = parseTree(record['root'], isPaneId);
  if (!parsed) return null;
  // A leaf that names nothing goes; so does a second leaf of the same pane (the first stays). Its sibling takes its room.
  const seen = new Set<string>();
  const keep = (node: Tree<string>): Tree<string> | null => {
    if (node.kind === 'leaf') {
      if (!known.has(node.value) || seen.has(node.value)) return null;
      seen.add(node.value);
      return node;
    }
    const a = keep(node.a);
    const b = keep(node.b);
    if (a === null || b === null) return a ?? b;
    return { ...node, a, b };
  };
  const root = keep(parsed);
  if (!root || !hasLeaf(root, itemId) || countLeaves(root) < 2 || countLeaves(root) > MAX_TERMINAL_PANES) return null;
  const shown = new Set(leaves(root));
  const focus = isPaneId(record['focus']) && shown.has(record['focus']) ? record['focus'] : itemId;
  // One at a time only when it says so: a tab kept without a `view` shows its shells side by side.
  return { root, list: list.filter((pane) => shown.has(pane.id)), focus, ...(record['view'] === 'one' ? { view: 'one' as const } : {}) };
}

/** What goes to disk: no session (a pane gets one when Mozel starts). */
export function panesOnDisk(panes: TerminalPanes | null | undefined): TerminalPanes | null {
  return panes ? { ...panes, list: panes.list.map((pane) => ({ ...pane, sessionId: '' })) } : null;
}

/**
 * The size a new pane's program starts at, from the size of the terminal it is split from: half of its columns or of
 * its rows, less the room the divider and the second terminal's margins take. A guess the pane's first fit corrects, so
 * that the program is told one size, near its last, and not a default it would draw a first prompt for.
 */
export function halfSize(cols: number, rows: number, side: PaneSide): { cols: number; rows: number } {
  if (side === 'right') return { cols: Math.max(2, Math.floor((cols - 2) / 2)), rows: Math.max(1, rows) };
  return { cols: Math.max(2, cols), rows: Math.max(1, Math.floor((rows - 2) / 2)) };
}
