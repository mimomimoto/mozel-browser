// The right sidebar's tiles and pinned rows (shared/pinboard.ts): one place per thing, kept by what
// lasts, carried over from the pins of before, followed by a conversation's own pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOnPinboard, moveOnBoard, parsePinboard, pinboardAway, pinboardIn, pinboardTitle, pinOnBoard, takeOffBoard, type PinboardEntry } from '../src/shared/pinboard.ts';
import { AppState } from '../src/main/state.ts';
import { PROJECT_PAGE_TITLE } from '../src/shared/ipc.ts';

let n = 0;
const makeId = () => `e${(n += 1)}`;
const project = (root: string) => ({ ref: { kind: 'project' as const, root }, title: root.slice(1), root, hostId: null });
const talk = (threadId: string) => ({ ref: { kind: 'conversation' as const, threadId }, title: threadId, root: null, hostId: null });

test('a thing stands once: put again, it moves (keeping its id) to the place and index asked for', () => {
  let board: PinboardEntry[] = [];
  board = pinOnBoard(board, project('/a'), 'favorite', null, makeId).board;
  board = pinOnBoard(board, project('/b'), 'favorite', null, makeId).board;
  board = pinOnBoard(board, talk('t3-x'), 'pinned', null, makeId).board;
  const a = findOnPinboard(board, { kind: 'project', root: '/a' })!;
  board = pinOnBoard(board, project('/a'), 'pinned', 0, makeId).board;
  assert.equal(board.length, 3);
  assert.deepEqual(pinboardIn(board, 'favorite').map((e) => e.title), ['b']);
  assert.deepEqual(pinboardIn(board, 'pinned').map((e) => e.title), ['a', 't3-x']);
  assert.equal(findOnPinboard(board, a.ref)!.id, a.id);
  board = moveOnBoard(board, a.id, 'pinned', 5);
  assert.deepEqual(pinboardIn(board, 'pinned').map((e) => e.title), ['t3-x', 'a']);
  board = moveOnBoard(board, a.id, 'favorite', 0);
  assert.deepEqual(pinboardIn(board, 'favorite').map((e) => e.title), ['a', 'b']);
  assert.deepEqual(takeOffBoard(board, a.id).map((e) => e.title), ['b', 't3-x']);
});

test('read from a file: what names nothing, twice the same thing, or a bad id is left out; none at all is null', () => {
  assert.equal(parsePinboard(undefined), null);
  const read = parsePinboard([
    { id: 'p1', place: 'pinned', ref: { kind: 'project', root: '/r' }, title: 'r', root: '/elsewhere', hostId: 'orca' },
    { id: 'f1', place: 'favorite', ref: { kind: 'page', root: '/r', page: 'changes' }, title: 'r', root: null, hostId: 'nobody' },
    { id: 'p2', place: 'favorite', ref: { kind: 'project', root: '/r' }, title: 'again' },
    { id: 'bad id', place: 'favorite', ref: { kind: 'conversation', threadId: 't3-a' } },
    { id: 'x', place: 'somewhere', ref: { kind: 'conversation', threadId: 't3-a' } },
    { id: 'y', place: 'pinned', ref: { kind: 'project', root: 'relative' } },
    { id: 'z', place: 'pinned', ref: { kind: 'page', root: '/r', page: 'nope' } },
  ])!;
  // A page kept as a favorite before favorites were projects only is a pinned row now.
  assert.deepEqual(
    read.map((e) => [e.id, e.place, e.root, e.hostId]),
    [
      ['p1', 'pinned', '/r', 'orca'],
      ['f1', 'pinned', '/r', null],
    ],
  );
  assert.equal(pinboardTitle(read[1]!, (page) => PROJECT_PAGE_TITLE[page]), 'r · Changes');
  // An entry kept while Mozel linked with Paseo is read with no host: Paseo is no host any more.
  assert.deepEqual(parsePinboard([{ id: 'p3', place: 'pinned', ref: { kind: 'project', root: '/r' }, title: 'r', root: '/r', hostId: 'paseo' }])!.map((e) => [e.id, e.hostId]), [['p3', null]]);
  assert.throws(() => pinOnBoard([], talk('t3-y'), 'favorite', null, makeId), /Only a project can be a favorite/);
});

test('why an entry is away: its host off or out of reach; a conversation whose tab is not there', () => {
  const card = (kind: 'connected' | 'not-running', enabled = true) => [{ hostId: 'orca' as const, name: 'Orca', enabled, kind }];
  const ofOrca = { ref: { kind: 'conversation' as const, threadId: 'orca-a1' }, hostId: null };
  assert.equal(pinboardAway(ofOrca, card('connected'), true), null);
  assert.equal(pinboardAway(ofOrca, card('connected', false), false), 'Orca is off');
  assert.equal(pinboardAway(ofOrca, [], false), 'Orca is off');
  // Out of reach, its rows stay as they were: what is still there opens.
  assert.equal(pinboardAway(ofOrca, card('not-running'), true), null);
  assert.equal(pinboardAway(ofOrca, card('not-running'), false), 'Orca is not running');
  assert.equal(pinboardAway(ofOrca, card('connected'), false), 'Not open: settled, or gone from its host');
  // A project of no host's: never away (a press makes its folder again).
  assert.equal(pinboardAway({ ref: { kind: 'project', root: '/r' }, hostId: null }, [], false), null);
});

/** A profile with a project's folder holding two conversations, one of them pinned. */
function profile(extra: Record<string, unknown> = {}): AppState {
  const agent = (id: string, threadId: string, pinned: boolean) => ({ kind: 'agent', id, threadId, title: `Talk ${id}`, pinned, presetId: 'orca', cwd: '/repo' });
  return AppState.fromPersisted({
    version: 1,
    spaces: [{ id: 's1', name: 'Work', itemIds: ['a1', 'a2'], activeItemId: 'a1', groups: [{ id: 'g1', name: 'repo', collapsed: false, favoriteId: null, root: '/repo' }], groupOf: { a1: 'g1', a2: 'g1' }, splits: [] }],
    activeSpaceId: 's1',
    items: { a1: agent('a1', 'orca-one', true), a2: agent('a2', 'orca-two', false) },
    favorites: [],
    ...extra,
  })!;
}

test('a file from before: a pinned conversation becomes a pinned row on the right, with its project and host', () => {
  const state = profile();
  assert.deepEqual(
    state.listPinboard().map((e) => [e.place, e.ref, e.title, e.root, e.hostId]),
    [['pinned', { kind: 'conversation', threadId: 'orca-one' }, 'Talk a1', '/repo', 'orca']],
  );
  // Written and read again: the same, and nothing is carried over twice.
  const again = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  assert.equal(again.listPinboard().length, 1);
  assert.equal(again.snapshot().pinboard?.length, 1);
});

test('a conversation is pinned while it is a pinned row: its pin puts it there, taking the row off unpins it; it is never a tile', () => {
  const state = profile({ pinboard: [] });
  // The file says it has a pinboard (empty): the row's old pin is not one any more.
  assert.equal(state.getItem('a1')!.pinned, false);
  state.pinItem('a2', true);
  assert.deepEqual(state.listPinboard().map((e) => [e.place, e.title]), [['pinned', 'Talk a2']]);
  const entry = state.listPinboard()[0]!;
  assert.throws(() => state.movePinboardEntry(entry.id, 'favorite', 0), /Only a project/);
  assert.equal(state.getItem('a2')!.pinned, true);
  state.removePinboardEntry(entry.id);
  assert.equal(state.getItem('a2')!.pinned, false);
  // A project is a tile or a pinned row, and moves between them.
  const tile = state.pinThing(state.pinboardThing({ groupId: 'g1' })!, 'favorite');
  state.movePinboardEntry(tile.id, 'pinned', 0);
  assert.deepEqual(state.listPinboard().map((e) => [e.place, e.ref.kind]), [['pinned', 'project']]);
});

test('a host turned off closes the tab; its pin stays on the pinboard, and the tab made again comes back pinned', () => {
  const state = profile();
  state.closeItem('a1');
  assert.equal(state.listPinboard().length, 1);
  const made = state.createAgentItem({ threadId: 'orca-one', title: 'Talk a1', presetId: 'orca', cwd: '/repo' });
  assert.equal(made.pinned, true);
});

test('what can be put there: a conversation, a project’s folder, a page of it; a web tab cannot', () => {
  const state = profile({ pinboard: [] });
  assert.equal(state.pinboardThing({ itemId: 'a1' })?.ref.kind, 'conversation');
  assert.deepEqual(state.pinboardThing({ groupId: 'g1' })?.ref, { kind: 'project', root: '/repo' });
  assert.deepEqual(state.pinboardThing({ groupId: 'g1', page: 'wiki' })?.ref, { kind: 'page', root: '/repo', page: 'wiki' });
  const web = state.createWebItem('https://example.com');
  assert.equal(state.pinboardThing({ itemId: web.id }), null);
});

test('a pinned conversation put into a folder stays pinned (its host makes its tab again, then files it)', () => {
  const state = profile();
  state.closeItem('a1');
  const made = state.createAgentItem({ threadId: 'orca-one', title: 'Talk a1', presetId: 'orca', cwd: '/repo' });
  assert.equal(state.addToGroup(made.id, 'g1'), true);
  assert.equal(state.getItem(made.id)!.pinned, true);
  assert.deepEqual(state.listPinboard().map((e) => e.place), ['pinned']);
});
