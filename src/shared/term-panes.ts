// A terminal tab's own panes: more terminals inside one tab, each its own program in the same
// folder, split right or down. The tab's own terminal (its `sessionId`, `cwd`, `tmuxName`) is the
// leaf named by the tab's id; every other leaf is in `panes.list`. A single-terminal tab has no
// `panes`. The tab's own session is always one of its panes: when the pane holding it closes, the
// pane that takes its space hands the tab its session.
//
// By default a tab shows its shells one at a time under a strip of their names, like the tabs of
// one Terminal window: the tree still holds them (its leaves are the strip's order), and Show Side
// by Side or Show Stacked lays them out.
//
// Pure: shared by main (state, persistence) and the renderer (the grid in the stage's pane).

import { ID_PATTERN, type ShellView, type TerminalItem, type TerminalPane, type TerminalPanes } from './ipc.ts';
import { clampRatio, countLeaves, hasLeaf, leaf, leaves, parseTree, removeLeaf, replaceLeaf, setRatio, split, splitLeaf, type SplitDirection, type Tree } from './layout.ts';

/** Maximum terminals per tab, the same as the stage's own panes. */
export const MAX_TERMINAL_PANES = 8;

/** Where a new pane goes beside the one it is split from. */
export type PaneSide = 'right' | 'down';

/** Every terminal of a tab in reading order (left before right, top before bottom); the tab's own as a pane with the tab's id. */
export function terminalsOf(item: TerminalItem): TerminalPane[] {
  const own: TerminalPane = { id: item.id, sessionId: item.sessionId, cwd: item.cwd, tmuxName: item.tmuxName };
  if (!item.panes) return [own];
  const byId = new Map(item.panes.list.map((pane) => [pane.id, pane]));
  return leaves(item.panes.root).flatMap((paneId) => (paneId === item.id ? [own] : byId.has(paneId) ? [byId.get(paneId)!] : []));
}

/** How a tab shows its shells: null for a single-terminal tab (no strip, no split). */
export function viewOf(item: TerminalItem): ShellView | null {
  return item.panes ? (item.panes.view ?? 'split') : null;
}

/** The pane whose terminal has focus: the tab's own when it is not split. */
export function focusedPane(item: TerminalItem): string {
  return item.panes && hasLeaf(item.panes.root, item.panes.focus) ? item.panes.focus : item.id;
}

/** The session of the shell with the keyboard: what "the terminal" is for a paste into the tab, or for the folder it is in. */
export function focusedSession(item: TerminalItem): string {
  return terminalsOf(item).find((pane) => pane.id === focusedPane(item))?.sessionId || item.sessionId;
}

/** The pane showing this session, or null. */
export function paneOfSession(item: TerminalItem, sessionId: string): string | null {
  if (sessionId === '') return null;
  return terminalsOf(item).find((pane) => pane.sessionId === sessionId)?.id ?? null;
}

/** Every session the tab holds (its own first when it is not split). */
export function sessionsOf(item: TerminalItem): string[] {
  return terminalsOf(item)
    .map((pane) => pane.sessionId)
    .filter((sessionId) => sessionId !== '');
}

/** The sessions visible now: the one shown shell when showing one at a time, else all. */
export function shownSessionsOf(item: TerminalItem): string[] {
  if (viewOf(item) !== 'one') return sessionsOf(item);
  const shown = terminalsOf(item).find((pane) => pane.id === focusedPane(item));
  return shown && shown.sessionId !== '' ? [shown.sessionId] : [];
}

/** The tab with `pane` split off `target`, to its right or below, and focused; null when `target` is not one of its panes or the tab is full. An explicit split switches the tab to side by side (no `view`), also when it showed shells one at a time. */
export function withSplit(item: TerminalItem, target: string, pane: TerminalPane, side: PaneSide): TerminalPanes | null {
  const root = item.panes?.root ?? leaf(item.id);
  if (!hasLeaf(root, target) || countLeaves(root) >= MAX_TERMINAL_PANES || hasLeaf(root, pane.id)) return null;
  return { root: splitLeaf(root, target, pane.id, side === 'right' ? 'right' : 'bottom'), list: [...(item.panes?.list ?? []), pane], focus: pane.id };
}

/** Leaves in one row (or column) with equal shares: the first takes 1/n, the rest split the remainder the same way. Null for no leaves. */
export function chainOf(ids: readonly string[], direction: SplitDirection): Tree<string> | null {
  if (ids.length === 0) return null;
  const [first, ...rest] = ids;
  const tail = chainOf(rest, direction);
  return tail ? split(direction, leaf(first!), tail, 1 / ids.length) : leaf(first!);
}

/** The tab with one more shell, shown and focused. A single-terminal tab switches to one at a time (the default) with the new shell last in the strip; one at a time adds it last; side by side adds it right of the focused one. Null when the tab is full or the id is taken. */
export function withShell(item: TerminalItem, pane: TerminalPane): TerminalPanes | null {
  const order = terminalsOf(item).map((one) => one.id);
  if (order.length >= MAX_TERMINAL_PANES || order.includes(pane.id)) return null;
  const view = viewOf(item) ?? 'one';
  if (view === 'split') return withSplit(item, focusedPane(item), pane, 'right');
  return { root: chainOf([...order, pane.id], 'row')!, list: [...(item.panes?.list ?? []), pane], focus: pane.id, view: 'one' };
}

/** How a tab's shells are asked to stand: one at a time, or side by side in a row or a column. */
export type ShellsAs = 'one' | 'row' | 'column';

/** The tab with its shells shown another way: one at a time under the strip, or all side by side ('row') or stacked ('column') with equal shares, in strip order (no `view` means side by side). Null for a single-terminal tab, or when nothing changes. */
export function withView(item: TerminalItem, view: ShellsAs): TerminalPanes | null {
  const panes = item.panes;
  if (!panes) return null;
  if (view === 'one') return panes.view === 'one' ? null : { ...panes, view: 'one' };
  const root = chainOf(terminalsOf(item).map((one) => one.id), view)!;
  if (viewOf(item) === 'split' && formOf(root) === formOf(panes.root)) return null;
  return { root, list: panes.list, focus: panes.focus };
}

/** The tab with one shell moved to `index` in the strip; null when it shows shells side by side, or nothing moves. */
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

/** Every split of the tree goes along `direction`: its shells in one row, or one column. */
export function laidAlong(node: Tree<string>, direction: SplitDirection): boolean {
  return node.kind === 'leaf' || (node.direction === direction && laidAlong(node.a, direction) && laidAlong(node.b, direction));
}

/** A tree's form: its directions and leaves, without ids or ratios. */
function formOf(node: Tree<string>): string {
  return node.kind === 'leaf' ? node.value : `${node.direction}(${formOf(node.a)},${formOf(node.b)})`;
}

/** The pane that takes `target`'s space when it closes: the sibling's leaf nearest to it (the first of a sibling below or right, the last of one above or left). Null when `target` is the only pane or not a pane. */
export function heirOf(root: Tree<string>, target: string): string | null {
  if (root.kind === 'leaf') return null;
  if (root.a.kind === 'leaf' && root.a.value === target) return leaves(root.b)[0] ?? null;
  if (root.b.kind === 'leaf' && root.b.value === target) return leaves(root.a).at(-1) ?? null;
  return (hasLeaf(root.a, target) ? heirOf(root.a, target) : null) ?? (hasLeaf(root.b, target) ? heirOf(root.b, target) : null);
}

/** A patch for a tab when one of its panes closes. Null when it is the tab's last pane (the tab closes instead) or not one of its panes. */
export function withoutPane(item: TerminalItem, paneId: string): Pick<TerminalItem, 'sessionId' | 'cwd' | 'folder' | 'tmuxName' | 'panes'> | null {
  const panes = item.panes;
  if (!panes || !hasLeaf(panes.root, paneId)) return null;
  const heir = heirOf(panes.root, paneId);
  let root = removeLeaf(panes.root, paneId);
  if (!root || heir === null) return null;
  let list = panes.list.filter((pane) => pane.id !== paneId);
  let own: Pick<TerminalItem, 'sessionId' | 'cwd' | 'folder' | 'tmuxName'> = { sessionId: item.sessionId, cwd: item.cwd, tmuxName: item.tmuxName };
  let focus = panes.focus === paneId || !hasLeaf(root, panes.focus) ? heir : panes.focus;
  if (paneId === item.id) {
    // The tab's own terminal closed: the pane taking its space becomes the tab's own, with its session.
    const next = list.find((pane) => pane.id === heir);
    if (!next) return null;
    own = { sessionId: next.sessionId, cwd: next.cwd, tmuxName: next.tmuxName, ...(item.folder ? { folder: null } : {}) };
    list = list.filter((pane) => pane.id !== heir);
    root = replaceLeaf(root, heir, leaf(item.id));
    if (focus === heir) focus = item.id;
  }
  return { ...own, panes: countLeaves(root) < 2 ? null : { root, list, focus, ...(panes.view ? { view: panes.view } : {}) } };
}

/** A patch for a tab: another session in the place of one that ended. Null when the tab does not hold it. */
export function withSession(item: TerminalItem, ended: string, next: Pick<TerminalPane, 'sessionId' | 'tmuxName'>): Partial<Pick<TerminalItem, 'sessionId' | 'tmuxName' | 'panes'>> | null {
  if (item.sessionId === ended) return next;
  if (!item.panes?.list.some((pane) => pane.sessionId === ended)) return null;
  return { panes: { ...item.panes, list: item.panes.list.map((pane) => (pane.sessionId === ended ? { ...pane, ...next } : pane)) } };
}

/** The tab with focus in `paneId`; null when that is not one of its panes or already has focus. */
export function withFocus(item: TerminalItem, paneId: string): TerminalPanes | null {
  if (!item.panes || !hasLeaf(item.panes.root, paneId) || item.panes.focus === paneId) return null;
  return { ...item.panes, focus: paneId };
}

/** The pane `step` panes from the focused one, in reading order, wrapping at the ends. */
export function cycledPane(item: TerminalItem, step: number): string {
  const order = terminalsOf(item).map((pane) => pane.id);
  const at = order.indexOf(focusedPane(item));
  if (order.length < 2 || at === -1) return focusedPane(item);
  return order[(((at + step) % order.length) + order.length) % order.length]!;
}

/** The tab with one of its dividers at `ratio` (clamped to the stage's bounds). */
export function withRatio(item: TerminalItem, splitId: string, ratio: number): TerminalPanes | null {
  if (!item.panes) return null;
  return { ...item.panes, root: setRatio(item.panes.root, splitId, clampRatio(ratio)) };
}

const isPaneId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && ID_PATTERN.test(value);

/** A tab's panes read from disk: every leaf is the tab's own id or one pane of the list, none twice, the tab's own among them; sessions are '' (each gets one when Mozel starts). Null for a single-terminal tab or unusable data. */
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
  // A leaf naming nothing is dropped, as is a second leaf for the same pane (the first stays). Its sibling takes its space.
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
  // One at a time only when it says so: a stored tab without `view` shows its shells side by side.
  return { root, list: list.filter((pane) => shown.has(pane.id)), focus, ...(record['view'] === 'one' ? { view: 'one' as const } : {}) };
}

/** What is stored: no session (a pane gets one when Mozel starts). */
export function panesOnDisk(panes: TerminalPanes | null | undefined): TerminalPanes | null {
  return panes ? { ...panes, list: panes.list.map((pane) => ({ ...pane, sessionId: '' })) } : null;
}

/** A new pane's starting size from the terminal it is split from: half its columns or rows, minus the divider and the second terminal's margins. The pane's first fit corrects it, so the program gets one size near its final one, not a default it would draw a first prompt for. */
export function halfSize(cols: number, rows: number, side: PaneSide): { cols: number; rows: number } {
  if (side === 'right') return { cols: Math.max(2, Math.floor((cols - 2) / 2)), rows: Math.max(1, rows) };
  return { cols: Math.max(2, cols), rows: Math.max(1, Math.floor((rows - 2) / 2)) };
}
