// A terminal tab's own panes (shared/term-panes.ts): split right or down, closed with the tab's own
// session handed on, the keyboard moved, kept on disk and read back. And its shells shown one at a time under a
// strip: a shell added, shown another way, moved along the strip, kept on disk.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TerminalItem, TerminalPane, TerminalPanes } from '../src/shared/ipc.ts';
import { leaves, type Tree } from '../src/shared/layout.ts';
import { chainOf, cycledPane, focusedPane, focusedSession, halfSize, heirOf, laidAlong, MAX_TERMINAL_PANES, paneOfSession, panesOnDisk, parsePanes, sessionsOf, shownSessionsOf, terminalsOf, viewOf, withFocus, withMoved, withoutPane, withSession, withRatio, withShell, withSplit, withView } from '../src/shared/term-panes.ts';

const tab = (patch: Partial<TerminalItem> = {}): TerminalItem => ({ kind: 'terminal', id: 'tab', sessionId: 's0', title: 'zsh', pinned: false, presetId: 'shell', cwd: '/work', tmuxName: null, ...patch });
const pane = (id: string, sessionId = `s-${id}`, cwd = '/work'): TerminalPane => ({ id, sessionId, cwd, tmuxName: null });
const form = (node: Tree<string>): string => (node.kind === 'leaf' ? node.value : `${node.direction === 'row' ? 'r' : 'c'}(${form(node.a)},${form(node.b)})`);

test('a tab of one terminal is its own pane; split right, the new pane stands on its right and has the keyboard', () => {
  const one = tab();
  assert.deepEqual(terminalsOf(one), [{ id: 'tab', sessionId: 's0', cwd: '/work', tmuxName: null }]);
  assert.equal(focusedPane(one), 'tab');
  const panes = withSplit(one, 'tab', pane('b'), 'right')!;
  assert.equal(form(panes.root), 'r(tab,b)');
  assert.equal(panes.focus, 'b');
  const two = tab({ panes });
  assert.deepEqual(sessionsOf(two), ['s0', 's-b']);
  assert.equal(focusedSession(two), 's-b', 'the terminal is the shell with the keyboard');
  assert.equal(focusedSession(one), 's0');
  assert.equal(paneOfSession(two, 's-b'), 'b');
  assert.equal(paneOfSession(two, 's0'), 'tab');
  assert.equal(paneOfSession(two, 'other'), null);
  // Down from the right one: it is split, the left keeps its whole height.
  const three = tab({ panes: withSplit(two, 'b', pane('c'), 'down')! });
  assert.equal(form(three.panes!.root), 'r(tab,c(b,c))');
  assert.deepEqual(terminalsOf(three).map((one) => one.id), ['tab', 'b', 'c']);
  assert.equal(withSplit(three, 'nothing', pane('d'), 'right'), null, 'only a pane of the tab is split');
  assert.equal(withSplit(three, 'b', pane('c'), 'right'), null, 'a pane id is used once');
});

test('a tab holds eight terminals at most', () => {
  let item = tab();
  for (let n = 1; n < MAX_TERMINAL_PANES; n += 1) item = tab({ panes: withSplit(item, focusedPane(item), pane(`p${n}`), n % 2 ? 'right' : 'down')! });
  assert.equal(terminalsOf(item).length, MAX_TERMINAL_PANES);
  assert.equal(withSplit(item, 'tab', pane('more'), 'right'), null);
});

test('closing a pane: its sibling takes the room and the keyboard; the tab of one pane again has no panes', () => {
  const two = tab({ panes: withSplit(tab(), 'tab', pane('b'), 'right')! });
  const patch = withoutPane(two, 'b')!;
  assert.deepEqual(patch, { sessionId: 's0', cwd: '/work', tmuxName: null, panes: null });
  assert.equal(withoutPane(tab(), 'tab'), null, 'a tab of one terminal closes as a tab');
  assert.equal(withoutPane(two, 'none'), null);
  const three = tab({ panes: withSplit(two, 'b', pane('c'), 'down')! });
  // The pane with the keyboard closes: the one that takes its room has it.
  const without = withoutPane(three, 'c')!;
  assert.equal(form(without.panes!.root), 'r(tab,b)');
  assert.equal(without.panes!.focus, 'b');
  // Another closes: the keyboard stays where it is.
  const kept = withoutPane(tab({ panes: { ...three.panes!, focus: 'tab' } }), 'b')!;
  assert.equal(kept.panes!.focus, 'tab');
});

test('the tab’s own terminal closes: the pane that takes its room hands the tab its session, folder and tmux name', () => {
  const two = tab({ panes: withSplit(tab(), 'tab', pane('b', 's-b', '/elsewhere'), 'right')! });
  assert.equal(heirOf(two.panes!.root, 'tab'), 'b');
  const patch = withoutPane(two, 'tab')!;
  assert.deepEqual(patch, { sessionId: 's-b', cwd: '/elsewhere', tmuxName: null, panes: null });
  // Three: the room goes to the sibling's nearest pane, which is the tab's own from then on.
  const three = tab({ panes: { ...withSplit(two, 'b', pane('c'), 'down')!, focus: 'tab' } });
  assert.equal(heirOf(three.panes!.root, 'tab'), 'b');
  const after = withoutPane(three, 'tab')!;
  assert.equal(after.sessionId, 's-b');
  assert.equal(form(after.panes!.root), 'c(tab,c)');
  assert.deepEqual(after.panes!.list.map((one) => one.id), ['c']);
  assert.equal(after.panes!.focus, 'tab', 'the keyboard went with the room');
  // The last of a split on the right: the pane before it takes the room.
  assert.equal(heirOf(three.panes!.root, 'c'), 'b');
});

test('a session run again takes the place of the one that ended: the tab’s own, or a pane’s', () => {
  const two = tab({ panes: withSplit(tab(), 'tab', pane('b', 's-b', '/elsewhere'), 'right')! });
  const next = { sessionId: 'again', tmuxName: 'mozel-new' };
  assert.deepEqual(withSession(two, 's0', next), next);
  const patch = withSession(two, 's-b', next)!;
  assert.deepEqual(patch.panes!.list, [{ ...pane('b', 'again', '/elsewhere'), tmuxName: 'mozel-new' }]);
  assert.equal(patch.panes!.root, two.panes!.root);
  assert.equal(withSession(two, 'none', next), null);
});

test('the keyboard moves to a pane, and round the tab in reading order', () => {
  const three = tab({ panes: { ...withSplit(tab({ panes: withSplit(tab(), 'tab', pane('b'), 'right')! }), 'b', pane('c'), 'down')!, focus: 'tab' } });
  assert.equal(cycledPane(three, 1), 'b');
  assert.equal(cycledPane(three, -1), 'c');
  assert.equal(withFocus(three, 'tab'), null, 'it has it already');
  assert.equal(withFocus(three, 'none'), null);
  const at = tab({ panes: withFocus(three, 'c')! });
  assert.equal(focusedPane(at), 'c');
  assert.equal(cycledPane(at, 1), 'tab');
  assert.equal(cycledPane(tab(), 1), 'tab', 'one pane: nowhere to go');
});

test('a divider is set between the stage’s bounds', () => {
  const two = tab({ panes: withSplit(tab(), 'tab', pane('b'), 'right')! });
  const root = two.panes!.root;
  assert.equal(root.kind, 'split');
  const splitId = root.kind === 'split' ? root.id : '';
  const set = withRatio(two, splitId, 0.3)!;
  assert.equal(set.root.kind === 'split' ? set.root.ratio : 0, 0.3);
  assert.equal(withRatio(two, splitId, 0.99)!.root.kind === 'split' ? (withRatio(two, splitId, 0.99)!.root as { ratio: number }).ratio : 0, 0.88);
  assert.equal(withRatio(tab(), splitId, 0.3), null);
});

test('on disk: no sessions; read back, a leaf that names nothing or names a pane twice goes, and a split of one is none', () => {
  const three = tab({ panes: withSplit(tab({ panes: withSplit(tab(), 'tab', pane('b', 's-b', '/b'), 'right')! }), 'b', pane('c', 's-c', '/c'), 'down')! });
  const disk = JSON.parse(JSON.stringify(panesOnDisk(three.panes))) as TerminalPanes;
  assert.deepEqual(disk.list.map((one) => one.sessionId), ['', '']);
  const read = parsePanes(disk, 'tab')!;
  assert.equal(form(read.root), form(three.panes!.root));
  assert.deepEqual(read.list, [
    { id: 'b', sessionId: '', cwd: '/b', tmuxName: null },
    { id: 'c', sessionId: '', cwd: '/c', tmuxName: null },
  ]);
  assert.equal(read.focus, 'c');
  // A pane that is not in the list leaves its leaf; the tab's own must be there; nonsense is nothing.
  const lost = parsePanes({ ...disk, list: disk.list.slice(0, 1) }, 'tab')!;
  assert.deepEqual(leaves(lost.root), ['tab', 'b']);
  assert.equal(lost.focus, 'tab', 'a focus that names a pane gone is the tab’s own');
  assert.equal(parsePanes({ ...disk, list: [] }, 'tab'), null);
  assert.equal(parsePanes(disk, 'another-tab'), null);
  assert.equal(parsePanes({ root: { kind: 'leaf', value: 'tab' }, list: [], focus: 'tab' }, 'tab'), null);
  assert.equal(parsePanes('nonsense', 'tab'), null);
  assert.equal(parsePanes({ root: { kind: 'split', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: '__proto__' }, b: { kind: 'leaf', value: 'tab' } }, list: [{ id: '__proto__', cwd: '/x' }] }, 'tab'), null, 'an id that is no id is dropped');
  const twice = parsePanes({ root: { kind: 'split', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: 'tab' }, b: { kind: 'split', direction: 'column', ratio: 0.5, a: { kind: 'leaf', value: 'b' }, b: { kind: 'leaf', value: 'b' } } }, list: [{ id: 'b', cwd: '/b' }] }, 'tab')!;
  assert.deepEqual(leaves(twice.root), ['tab', 'b']);
  assert.equal(panesOnDisk(null), null);
});

test('one more shell: a tab of one shows its shells one at a time from then on, the new one last, shown and with the keyboard', () => {
  assert.equal(viewOf(tab()), null, 'one terminal: no strip, no split');
  const two = tab({ panes: withShell(tab(), pane('b'))! });
  assert.equal(viewOf(two), 'one');
  assert.equal(focusedPane(two), 'b');
  assert.deepEqual(terminalsOf(two).map((one) => one.id), ['tab', 'b']);
  // Only the shell shown is in view; every shell is the tab's.
  assert.deepEqual(shownSessionsOf(two), ['s-b']);
  assert.deepEqual(sessionsOf(two), ['s0', 's-b']);
  // A third goes last, whichever is shown.
  const three = tab({ panes: withShell(tab({ panes: withFocus(two, 'tab')! }), pane('c'))! });
  assert.deepEqual(terminalsOf(three).map((one) => one.id), ['tab', 'b', 'c']);
  assert.equal(focusedPane(three), 'c');
  assert.equal(viewOf(three), 'one');
  assert.equal(withShell(three, pane('b')), null, 'a pane id is used once');
  // A tab that shows them side by side gets the new one on the right of the one with the keyboard, side by side.
  const split = tab({ panes: withSplit(tab(), 'tab', pane('b'), 'down')! });
  assert.equal(viewOf(split), 'split');
  const more = tab({ panes: withShell(split, pane('c'))! });
  assert.equal(viewOf(more), 'split');
  assert.equal(form(more.panes!.root), 'c(tab,r(b,c))');
  assert.deepEqual(shownSessionsOf(more), ['s0', 's-b', 's-c']);
  // Eight at most.
  let full = tab();
  for (let n = 1; n < MAX_TERMINAL_PANES; n += 1) full = tab({ panes: withShell(full, pane(`p${n}`))! });
  assert.equal(terminalsOf(full).length, MAX_TERMINAL_PANES);
  assert.equal(withShell(full, pane('more')), null);
});

test('shown side by side, stacked or one at a time: each the same share, in the strip’s order; a split asked for by name lays them out', () => {
  const three = tab({ panes: withShell(tab({ panes: withShell(tab(), pane('b'))! }), pane('c'))! });
  const row = tab({ panes: withView(three, 'row')! });
  assert.equal(viewOf(row), 'split');
  assert.equal(form(row.panes!.root), 'r(tab,r(b,c))');
  assert.ok(laidAlong(row.panes!.root, 'row'));
  assert.ok(!laidAlong(row.panes!.root, 'column'));
  const shares = (node: Tree<string>, whole = 1): number[] => (node.kind === 'leaf' ? [whole] : [...shares(node.a, whole * node.ratio), ...shares(node.b, whole * (1 - node.ratio))]);
  for (const share of shares(row.panes!.root)) assert.ok(Math.abs(share - 1 / 3) < 1e-9, `a third each, not ${share}`);
  assert.equal(row.panes!.focus, 'c', 'the keyboard stays with the shell that had it');
  assert.equal(withView(row, 'row'), null, 'side by side already');
  const column = tab({ panes: withView(row, 'column')! });
  assert.equal(form(column.panes!.root), 'c(tab,c(b,c))');
  const back = tab({ panes: withView(column, 'one')! });
  assert.equal(viewOf(back), 'one');
  assert.equal(withView(back, 'one'), null);
  assert.equal(withView(tab(), 'row'), null, 'one terminal has nothing to show another way');
  // Split Terminal Right from one at a time: side by side from then on, the tree as it was with the new pane in it.
  const splitFromOne = tab({ panes: withSplit(three, 'b', pane('d'), 'right')! });
  assert.equal(viewOf(splitFromOne), 'split');
  assert.deepEqual(terminalsOf(splitFromOne).map((one) => one.id), ['tab', 'b', 'd', 'c']);
  // Eight in a row stay inside the stage's bounds (an eighth each).
  const ids = Array.from({ length: MAX_TERMINAL_PANES }, (_, n) => `p${n}`);
  for (const share of shares(chainOf(ids, 'row')!)) assert.ok(Math.abs(share - 1 / MAX_TERMINAL_PANES) < 1e-9);
  assert.equal(chainOf([], 'row'), null);
});

test('a shell moved along the strip; closing one keeps the way they are shown; the shell shown is kept on disk', () => {
  const four = tab({ panes: withShell(tab({ panes: withShell(tab({ panes: withShell(tab(), pane('b'))! }), pane('c'))! }), pane('d'))! });
  const moved = tab({ panes: withMoved(four, 'd', 0)! });
  assert.deepEqual(terminalsOf(moved).map((one) => one.id), ['d', 'tab', 'b', 'c']);
  assert.equal(focusedPane(moved), 'd', 'the one shown stays shown');
  assert.equal(viewOf(moved), 'one');
  assert.deepEqual(terminalsOf(tab({ panes: withMoved(moved, 'tab', 9)! })).map((one) => one.id), ['d', 'b', 'c', 'tab'], 'past the end is the end');
  assert.equal(withMoved(moved, 'd', 0), null, 'where it is');
  assert.equal(withMoved(moved, 'none', 1), null);
  assert.equal(withMoved(tab({ panes: withView(four, 'row')! }), 'd', 0), null, 'side by side has no strip');
  // The one shown closes: the one after it is shown (the one before, at the end); the tab still shows one at a time.
  const closed = withoutPane(moved, 'd')!;
  assert.equal(closed.panes!.view, 'one');
  assert.equal(closed.panes!.focus, 'tab');
  const last = withoutPane(tab({ panes: withFocus(moved, 'c')! }), 'c')!;
  assert.equal(last.panes!.focus, 'b');
  // Down to one: no panes, no strip; a second shell later shows them one at a time again.
  assert.equal(withoutPane(tab({ panes: withShell(tab(), pane('b'))! }), 'b')!.panes, null);
  // On disk and back: the way, the order and the shell shown.
  const read = parsePanes(JSON.parse(JSON.stringify(panesOnDisk(moved.panes))), 'tab')!;
  assert.equal(read.view, 'one');
  assert.equal(read.focus, 'd');
  assert.deepEqual(leaves(read.root), ['d', 'tab', 'b', 'c']);
  // Panes with no way of their own stand side by side.
  const old = parsePanes(JSON.parse(JSON.stringify(panesOnDisk(withSplit(tab(), 'tab', pane('b'), 'right')))), 'tab')!;
  assert.equal(old.view, undefined);
  assert.equal(viewOf(tab({ panes: old })), 'split');
  assert.equal(parsePanes({ ...JSON.parse(JSON.stringify(panesOnDisk(moved.panes))), view: 'nonsense' }, 'tab')!.view, undefined);
});

test('a new pane starts at half the size of the terminal it is split from', () => {
  assert.deepEqual(halfSize(120, 40, 'right'), { cols: 59, rows: 40 });
  assert.deepEqual(halfSize(120, 40, 'down'), { cols: 120, rows: 19 });
  assert.deepEqual(halfSize(3, 1, 'down'), { cols: 3, rows: 1 });
});
