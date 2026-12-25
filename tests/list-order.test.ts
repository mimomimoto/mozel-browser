// The orders of a space's list (shared/list-order.ts, main/state.ts): as arranged, newest first, oldest first, by kind.
// A sort is a view over the list's top level: the arranged order underneath never changes, and a row placed by hand on
// the top level switches back to the arranged order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState } from '../src/main/state.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { KIND_ORDER, lastUsed, listOrderFrom, orderMembers, placedFolders, type ListMember } from '../src/shared/list-order.ts';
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

/** The open space's list from top to bottom as the sidebar draws it: a tab by its address, a folder by its name in brackets, with its tabs. */
function drawn(state: AppState): string[] {
  const { spaces, activeSpaceId } = state.snapshot();
  const space = spaces.find((one) => one.id === activeSpaceId)!;
  const word = (itemId: string): string => new URL((state.getItem(itemId) as { url: string }).url).host[0]!;
  const out: string[] = [];
  const done = new Set<string>();
  const folder = (group: { id: string; name: string }): void => {
    if (done.has(group.id)) return;
    done.add(group.id);
    out.push(`[${group.name}${space.itemIds.filter((itemId) => space.groupOf[itemId] === group.id).map((itemId) => ` ${word(itemId)}`).join('')}]`);
  };
  const placed = placedFolders(space);
  space.itemIds.forEach((itemId, index) => {
    for (const { group, place } of placed) if (place <= index) folder(group);
    const group = space.groups.find((one) => one.id === space.groupOf[itemId]);
    if (group) folder(group);
    else out.push(word(itemId));
  });
  for (const group of space.groups) folder(group);
  return out;
}

test('a folder with no tab in it stands where it was put, whatever comes and goes around it, and over a restart', async () => {
  const state = AppState.createDefault();
  const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string, string, string];
  const e = state.createEmptyGroup('E').id;
  await tick();
  assert.deepEqual(drawn(state), ['a', 'b', 'c', 'd', '[E]'], 'a new one is at the end');
  // Let go above b.
  assert.equal(state.dropMember('group', e, b, false, null, false), true);
  assert.deepEqual(drawn(state), ['a', '[E]', 'b', 'c', 'd']);
  const again = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  assert.deepEqual(drawn(again), ['a', '[E]', 'b', 'c', 'd'], 'after a restart');
  // The tab it stands before is closed.
  state.closeItem(b);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E]', 'c', 'd']);
  // Tabs let go under a (above the folder), and above c (under the folder).
  state.dropMember('item', d, a, true, null, false);
  assert.deepEqual(drawn(state), ['a', 'd', '[E]', 'c']);
  state.dropMember('item', d, c, false, null, false);
  assert.deepEqual(drawn(state), ['a', '[E]', 'd', 'c']);
  // The tab it stands before is dragged away: the folder stays.
  state.dropMember('item', d, null, false, null, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E]', 'c', 'd']);
  // Its first tab comes to where it stands.
  state.addToGroup(d, e);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E d]', 'c']);
  // The last tab closed, or dragged out: it stays there, above or under what was dragged out.
  state.dropMember('item', d, c, false, null, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E]', 'd', 'c']);
  state.addToGroup(d, e);
  await tick();
  state.dropMember('item', d, a, true, null, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', 'd', '[E]', 'c']);
  state.addToGroup(d, e);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E d]', 'c']);
  state.closeItem(d);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[E]', 'c']);
  // Pinned, the tab it stands before leaves the list's rest.
  state.pinItem(c, true);
  await tick();
  assert.deepEqual(drawn(state), ['c', 'a', '[E]']);
});

test('let go above or below an empty folder, a folder or a tab lands there', async () => {
  const state = AppState.createDefault();
  const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
  const [a, , c] = ['a', 'b', 'c'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string, string];
  const [e, f, g] = ['E', 'F', 'G'].map((name) => state.createEmptyGroup(name).id) as [string, string, string];
  await tick();
  assert.deepEqual(drawn(state), ['a', 'b', 'c', '[E]', '[F]', '[G]']);
  const beside = (id: string, groupId: string, after: boolean): void => void state.dropMember('group', id, null, after, null, false, null, { groupId, after });
  // Among those at the end.
  beside(g, e, true);
  assert.deepEqual(drawn(state), ['a', 'b', 'c', '[E]', '[G]', '[F]']);
  beside(f, e, false);
  assert.deepEqual(drawn(state), ['a', 'b', 'c', '[F]', '[E]', '[G]']);
  // Among the tabs, then beside one that stands there.
  state.dropMember('group', e, a, true, null, false);
  assert.deepEqual(drawn(state), ['a', '[E]', 'b', 'c', '[F]', '[G]']);
  beside(g, e, false);
  assert.deepEqual(drawn(state), ['a', '[G]', '[E]', 'b', 'c', '[F]']);
  beside(f, g, true);
  assert.deepEqual(drawn(state), ['a', '[G]', '[F]', '[E]', 'b', 'c']);
  // A folder with a tab in it between two of them, then under the last at the end.
  state.dropMember('group', f, null, false, null, false);
  state.addToGroup(c, f);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[E]', 'b', '[F c]']);
  beside(f, g, true);
  assert.deepEqual(drawn(state), ['a', '[G]', '[F c]', '[E]', 'b']);
  // The folder right under an empty one, to above it and back: its own tab is what the empty one stood before.
  state.dropMember('group', e, c, false, null, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[E]', '[F c]', 'b']);
  beside(f, e, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[F c]', '[E]', 'b']);
  beside(f, e, true);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[E]', '[F c]', 'b']);
  // What stood between two of them goes: they keep their order, whichever was made first.
  beside(f, g, true);
  await tick();
  beside(g, e, true);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[F c]', '[E]', '[G]', 'b']);
  state.dropMember('group', g, c, false, null, false);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[F c]', '[E]', 'b']);
  beside(f, e, true);
  await tick();
  assert.deepEqual(drawn(state), ['a', '[G]', '[E]', '[F c]', 'b']);
  beside(f, g, true);
  await tick();
  // To the end by the blank part of the list: under everything, the empty ones too.
  state.dropMember('group', e, null, false, null, false);
  assert.deepEqual(drawn(state), ['a', '[G]', '[F c]', 'b', '[E]']);
  state.dropMember('item', a, null, false, null, false);
  assert.deepEqual(drawn(state), ['[G]', '[F c]', 'b', '[E]', 'a']);
  // What does not name a tab of the space is no place.
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ groups: Array<Record<string, unknown>> }> };
  for (const bad of ['no-such-tab', 7, null]) {
    for (const group of saved.spaces[0]!.groups) if (group['name'] === 'G') group['at'] = bad;
    assert.deepEqual(drawn(AppState.fromPersisted(saved)!), ['[F c]', 'b', '[E]', 'a', '[G]'], String(bad));
  }
});
