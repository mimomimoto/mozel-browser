// The orders of a space's list (shared/list-order.ts, main/state.ts): as arranged, newest first, oldest first, by kind.
// A view over the list's top level; the arranged order underneath never changes by a sort, and a row placed by hand on
// the top level is the arranged order again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState } from '../src/main/state.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { KIND_ORDER, kindOfTab, lastUsed, listOrderFrom, orderMembers, type ListMember } from '../src/shared/list-order.ts';
import { ValidationError } from '../src/shared/validate.ts';

const member = (key: string, kind: ListMember['kind'], ...ids: string[]): ListMember => ({ key, kind, ids: ids.length > 0 ? ids : [key] });

test('newest and oldest first go by when each member was last in front: a folder or a split by its newest tab', () => {
  const members = [member('a', 'web'), member('folder', 'folder', 'f1', 'f2'), member('b', 'terminal'), member('split', 'split', 's1', 's2'), member('never', 'web')];
  const times = { a: 100, f1: 50, f2: 400, b: 300, s1: 200, s2: 10 };
  assert.equal(lastUsed(members[1]!, times), 400);
  assert.equal(lastUsed(members[4]!, times), 0, 'never in front: no time');
  assert.deepEqual(orderMembers(members, 'newest', times).map((one) => one.key), ['folder', 'b', 'split', 'a', 'never']);
  assert.deepEqual(orderMembers(members, 'oldest', times).map((one) => one.key), ['never', 'a', 'split', 'b', 'folder']);
  // As arranged is the order given, and the given list is never changed.
  assert.deepEqual(orderMembers(members, 'arranged', times).map((one) => one.key), ['a', 'folder', 'b', 'split', 'never']);
  assert.deepEqual(members.map((one) => one.key), ['a', 'folder', 'b', 'split', 'never']);
  // Ties keep the arranged order, both ways; a time that is not a number counts as none.
  const tied = [member('x', 'web'), member('y', 'web'), member('z', 'web')];
  assert.deepEqual(orderMembers(tied, 'newest', { x: 5, y: 5, z: Number.NaN }).map((one) => one.key), ['x', 'y', 'z']);
  assert.deepEqual(orderMembers(tied, 'oldest', { x: 5, y: 5, z: Number.NaN }).map((one) => one.key), ['z', 'x', 'y']);
});

test('by kind: pages, agents, terminals, boards, then splits and folders, each kind as arranged', () => {
  assert.deepEqual(KIND_ORDER, ['web', 'agent', 'terminal', 'board', 'split', 'folder']);
  const members = [member('folder', 'folder', 'f'), member('t1', 'terminal'), member('p1', 'web'), member('board', 'board'), member('chat', 'agent'), member('p2', 'web'), member('sp', 'split', 's1', 's2'), member('t2', 'terminal')];
  assert.deepEqual(orderMembers(members, 'kind', {}).map((one) => one.key), ['p1', 'p2', 'chat', 't1', 't2', 'board', 'sp', 'folder']);
  // What a tab is: a task's agent in a terminal is an agent; a board a board (the editor and its notes are gone).
  assert.equal(kindOfTab({ kind: 'web' }, false), 'web');
  assert.equal(kindOfTab({ kind: 'agent' }, false), 'agent');
  assert.equal(kindOfTab({ kind: 'terminal' }, true), 'agent');
  assert.equal(kindOfTab({ kind: 'terminal' }, false), 'terminal');
  assert.equal(kindOfTab({ kind: 'board' }, false), 'board');
});

test('a space keeps its order across a restart; an unknown one in a file or a message is refused', () => {
  const state = AppState.createDefault();
  const spaceId = state.getActiveSpace().id;
  assert.equal(state.getActiveSpace().order, 'arranged', 'a new space is as arranged');
  state.setOrder(spaceId, 'newest');
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  assert.equal(saved.spaces[0]!['order'], 'newest');
  assert.equal(AppState.fromPersisted(saved)!.getActiveSpace().order, 'newest');
  for (const bad of ['random', '__proto__', 3, null, undefined]) {
    saved.spaces[0]!['order'] = bad;
    assert.equal(AppState.fromPersisted(saved)!.getActiveSpace().order, 'arranged', String(bad));
  }
  assert.equal(listOrderFrom('kind'), 'kind');
  assert.equal(listOrderFrom('Kind'), 'arranged');
  const schema = invokeSchemas['space:order'];
  assert.deepEqual(schema.parse({ spaceId, order: 'oldest' }), { spaceId, order: 'oldest' });
  assert.throws(() => schema.parse({ spaceId, order: 'random' }), ValidationError);
  assert.equal(state.createSpace('Two').order, 'arranged');
});

test('a sort never moves the arranged order; a row placed by hand on the top level returns the list to it, in the same change', () => {
  const state = AppState.createDefault();
  const spaceId = state.getActiveSpace().id;
  const [a, b, c] = ['https://a.example', 'https://b.example', 'https://c.example'].map((url) => state.createWebItem(url, { background: true }));
  const arranged = [...state.getActiveSpace().itemIds];
  state.setOrder(spaceId, 'newest');
  state.activateItem(a!.id);
  assert.deepEqual(state.getActiveSpace().itemIds, arranged, 'a sort and a tab in front change nothing underneath');
  // Into a folder, or among the pinned, the arranged order is what every view shows: the view stays.
  const folder = state.createGroup(c!.id, 'Reading')!;
  state.dropMember('item', b!.id, c!.id, true, folder.id, false);
  assert.equal(state.getActiveSpace().order, 'newest');
  state.dropMember('item', a!.id, null, false, null, true);
  assert.equal(state.getActiveSpace().order, 'newest');
  // On the top level: as arranged again, with the row where it was dropped.
  state.dropMember('item', a!.id, c!.id, false, null, false);
  assert.equal(state.getActiveSpace().order, 'arranged');
  assert.equal(state.getActiveSpace().itemIds.indexOf(a!.id) + 1, state.getActiveSpace().itemIds.indexOf(c!.id), 'just before the row it was dropped on');
  // A folder moved by hand is a hand arrangement too.
  state.setOrder(spaceId, 'kind');
  state.dropMember('group', folder.id, null, false, null, false);
  assert.equal(state.getActiveSpace().order, 'arranged');
});

test('the snapshot says when each open tab was last opened or brought to the front', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example', { background: true });
  const b = state.createWebItem('https://b.example', { background: true });
  const before = state.snapshot().lastActive[b.id]!;
  assert.equal(typeof state.snapshot().lastActive[a.id], 'number');
  state.activateItem(a.id);
  assert.ok(state.snapshot().lastActive[a.id]! >= before);
  state.closeItem(b.id);
  assert.equal(b.id in state.snapshot().lastActive, false, 'a closed tab is not named');
  // It is kept on disk and read back.
  const back = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  assert.equal(back.snapshot().lastActive[a.id], state.snapshot().lastActive[a.id]);
});
