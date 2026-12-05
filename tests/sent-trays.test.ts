// What is sent to a project's conversation goes into that project's tray on the left, under the day it landed, a page
// and a board alike; made when missing, nothing twice, a tab the user took out by hand stays out, a private space moves
// nothing, and all of it comes back after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { dayKey, movesIntoTray, trayDays } from '../src/shared/trays.ts';

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const atlas = { root: '/work/atlas', name: 'atlas' };
const sent = (threadId: string, title = 'Build onboarding') => ({ threadId, title, at: 1_700_000_000_000 });

test('a sent page moves into its project’s tray, made when missing; sent again, nothing is made twice', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const page = state.createWebItem('https://bank.example', { spaceId: home.id });
  assert.equal(state.sendIntoTray(page.id, sent('t-1'), atlas), true);
  const tray = home.groups.find((group) => group.tray === atlas.root);
  assert.ok(tray, 'the tray was made');
  assert.equal(tray.name, 'atlas');
  assert.equal(state.folderOf(page.id), tray.id);
  const item = state.getItem(page.id);
  assert.equal(item?.kind === 'web' ? item.sent?.threadId : null, 't-1');
  // Again, and to another conversation of the same project: the same tray, no second one, the last mark.
  assert.equal(state.sendIntoTray(page.id, sent('t-2', 'Board AI'), atlas), false, 'already there: not moved');
  assert.equal(home.groups.filter((group) => group.tray === atlas.root).length, 1);
  assert.equal(state.folderOf(page.id), tray.id);
  const again = state.getItem(page.id);
  assert.deepEqual(again?.kind === 'web' ? again.sent : null, sent('t-2', 'Board AI'));
  assert.equal(state.groupItemIds(tray.id).length, 1);
});

test('a board goes into the same tray; the tray draws pages and boards under one day, in the order they landed', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const page = state.createWebItem('https://docs.example', { spaceId: home.id });
  const board = state.createBoardItem({ path: '/notes/2026-11-28 06.01.board' }, { spaceId: home.id });
  state.sendIntoTray(page.id, sent('t-1'), atlas);
  state.sendIntoTray(board.id, sent('t-3', 'Board AI'), atlas);
  const tray = home.groups.find((group) => group.tray === atlas.root)!;
  assert.deepEqual(state.groupItemIds(tray.id), [page.id, board.id]);
  const landed = state.snapshot().spaces[0]!.groups.find((group) => group.id === tray.id)!.landed;
  const days = trayDays(state.groupItemIds(tray.id).map((id) => ({ id })), landed, {}, Date.now());
  assert.deepEqual(days.map((day) => [day.key, day.items.map((one) => one.id)]), [[dayKey(Date.now()), [page.id, board.id]]]);
});

test('a tab sent to another project’s conversation goes to that project’s tray', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const page = state.createWebItem('https://bank.example', { spaceId: home.id });
  state.sendIntoTray(page.id, sent('t-1'), atlas);
  assert.equal(state.sendIntoTray(page.id, sent('t-9', 'Beacon'), { root: '/work/beacon', name: 'beacon' }), true);
  assert.equal(state.folderOf(page.id), home.groups.find((group) => group.tray === '/work/beacon')?.id);
});

test('taken out of its tray by hand, a tab loses its mark and stays where the user put it at the next send', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const page = state.createWebItem('https://bank.example', { spaceId: home.id });
  state.sendIntoTray(page.id, sent('t-1'), atlas);
  const tray = home.groups.find((group) => group.tray === atlas.root)!;
  // A drop among the loose tabs, as `list:drop` makes it.
  const before = state.placesOf([page.id]);
  state.dropMember('item', page.id, null, true, null, false);
  state.keptByHand(before);
  const out = state.getItem(page.id);
  assert.equal(state.folderOf(page.id), null);
  assert.equal(out?.kind === 'web' ? (out.sent ?? null) : 'x', null, 'the mark went with the move');
  assert.equal(out?.kind === 'web' ? out.stayPut : false, true);
  assert.equal(state.sendIntoTray(page.id, sent('t-1'), atlas), false, 'not moved again');
  assert.equal(state.folderOf(page.id), null);
  const marked = state.getItem(page.id);
  assert.equal(marked?.kind === 'web' ? marked.sent?.threadId : null, 't-1', 'it still says where it was sent');
  // A move inside the tray is no taking out: a second tab reordered there keeps its place in a later send.
  const other = state.createWebItem('https://t3.example', { spaceId: home.id });
  state.sendIntoTray(other.id, sent('t-1'), atlas);
  const inside = state.placesOf([other.id]);
  state.dropMember('item', other.id, null, true, tray.id, false);
  state.keptByHand(inside);
  const kept = state.getItem(other.id);
  assert.equal(kept?.kind === 'web' ? (kept.stayPut ?? false) : true, false);
  // A tray dissolved by hand: what it held stays loose.
  const third = state.createWebItem('https://third.example', { spaceId: home.id });
  state.sendIntoTray(third.id, sent('t-1'), atlas);
  const held = state.placesOf(state.groupItemIds(tray.id));
  state.ungroup(tray.id);
  state.keptByHand(held);
  assert.equal(state.sendIntoTray(third.id, sent('t-1'), atlas), false);
  assert.equal(state.folderOf(third.id), null);
});

test('a private space moves nothing into a project; a pinned tab, a pane of a split and a folder of the user’s stay', () => {
  const state = AppState.createDefault();
  const secret = state.createSpace('Private', true);
  const page = state.createWebItem('https://secret.example', { spaceId: secret.id });
  assert.equal(state.sendIntoTray(page.id, sent('t-1'), atlas), false);
  assert.equal(state.getSpace(secret.id)!.groups.length, 0, 'no tray is made in a private space');
  const home = state.listSpaces()[0]!;
  const pinned = state.createWebItem('https://pinned.example', { spaceId: home.id });
  state.pinItem(pinned.id, true);
  assert.equal(state.sendIntoTray(pinned.id, sent('t-1'), atlas), false);
  const mine = state.createWebItem('https://mine.example', { spaceId: home.id });
  state.createGroup(mine.id, 'Reading');
  assert.equal(state.sendIntoTray(mine.id, sent('t-1'), atlas), false);
  assert.equal(state.sendIntoTray(state.createWebItem('https://none.example', { spaceId: home.id }).id, sent('t-1'), null), false, 'a conversation of no project: the tab stays');
  // The rule itself.
  const loose = { private: false, stayPut: false, pinned: false, atHome: false, inSplit: false, folder: null };
  assert.equal(movesIntoTray(loose, '/a'), true);
  assert.equal(movesIntoTray({ ...loose, inSplit: true }, '/a'), false);
  assert.equal(movesIntoTray({ ...loose, atHome: true }, '/a'), false);
  assert.equal(movesIntoTray({ ...loose, folder: { tray: '/a' } }, '/a'), false);
  assert.equal(movesIntoTray({ ...loose, folder: { tray: '/b' } }, '/a'), true);
  assert.equal(movesIntoTray({ ...loose, folder: { tray: null } }, '/a'), false);
});

test('a restart keeps the tray, the marks, what the user took out, and a folded day', async () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const page = state.createWebItem('https://bank.example', { spaceId: home.id });
  const board = state.createBoardItem({ path: '/notes/plan.board' }, { spaceId: home.id });
  const out = state.createWebItem('https://out.example', { spaceId: home.id });
  state.sendIntoTray(page.id, sent('t-1'), atlas);
  state.sendIntoTray(board.id, sent('t-3', 'Board AI'), atlas);
  state.sendIntoTray(out.id, sent('t-1'), atlas);
  const before = state.placesOf([out.id]);
  state.removeFromGroup(out.id);
  state.keptByHand(before);
  const tray = home.groups.find((group) => group.tray === atlas.root)!;
  state.foldTrayDay(tray.id, '2026-11-30', true);
  await tick();
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.ok(restored);
  const back = restored.getSpace(home.id)!.groups.find((group) => group.id === tray.id);
  assert.deepEqual(back?.dayFolds, { '2026-11-30': true });
  assert.equal(restored.folderOf(page.id), tray.id);
  assert.equal(restored.folderOf(board.id), tray.id);
  const p = restored.getItem(page.id);
  const b = restored.getItem(board.id);
  const o = restored.getItem(out.id);
  assert.deepEqual(p?.kind === 'web' ? p.sent : null, sent('t-1'));
  assert.deepEqual(b?.kind === 'board' ? b.sent : null, sent('t-3', 'Board AI'));
  assert.equal(o?.kind === 'web' ? o.stayPut : false, true);
  assert.equal(restored.sendIntoTray(out.id, sent('t-1'), atlas), false);
  // A file with odd values keeps none of them.
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { items: Record<string, Record<string, unknown>>; spaces: Array<{ groups: Array<Record<string, unknown>> }> };
  saved.items[page.id]!['sent'] = { threadId: '../x', title: 'x', at: 'now' };
  saved.items[out.id]!['stayPut'] = 'yes';
  saved.spaces[0]!.groups.find((group) => group['id'] === tray.id)!['dayFolds'] = { '2026-11-30': true, 'files:2026-11-29': true, '2026-11-28': 'yes' };
  const odd = AppState.fromPersisted(saved)!;
  const op = odd.getItem(page.id);
  assert.equal(op?.kind === 'web' ? (op.sent ?? null) : 'x', null);
  const oo = odd.getItem(out.id);
  assert.equal(oo?.kind === 'web' ? (oo.stayPut ?? false) : true, false);
  assert.deepEqual(odd.getSpace(home.id)!.groups.find((group) => group.id === tray.id)?.dayFolds, { '2026-11-30': true });
});
