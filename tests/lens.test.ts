// The view of a space's list (shared/lens.ts, main/state.ts): everything open, or a focus on one project. A file that
// kept an older mode (Browsing, Projects) opens on everything. A tab shows by where it belongs, not by its kind.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState } from '../src/main/state.ts';
import { inLens, liveLens, projectOf, rowProjectOf, showsBookmarks } from '../src/shared/lens.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { ValidationError } from '../src/shared/validate.ts';
import type { Item } from '../src/shared/ipc.ts';

const as = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, kind, pinned: false, ...extra }) as unknown as Item;
const space = {
  lens: null,
  groups: [
    { id: 'g', name: 'atlas', collapsed: false, favoriteId: null, root: '/w/atlas' },
    { id: 'h', name: 'notes', collapsed: false, favoriteId: null, root: '/w/notes' },
    { id: 'u', name: 'Reading', collapsed: false, favoriteId: null, root: null },
  ],
  splits: [{ id: 's', name: 'Split', itemIds: ['beside', 'chat'], root: null, collapsed: false, pinned: false, favoriteId: null }],
  groupOf: { page: 'g', term: 'g', s: 'g', read: 'u', other: 'h' } as Record<string, string>,
} as never;

test('a conversation in a split has its row in its own project, whatever it is shown beside', () => {
  const beside = (groupOf: Record<string, string>) => ({ ...(space as object), groupOf }) as never;
  assert.equal(rowProjectOf(as('chat', 'agent'), beside({ chat: 'g' })), 'g', 'the split is in no folder');
  assert.equal(rowProjectOf(as('chat', 'agent'), beside({ chat: 'g', s: 'h' })), 'g', 'the split is in another project’s');
  assert.equal(rowProjectOf(as('chat', 'agent'), beside({ s: 'h' })), 'h', 'it has none of its own');
  assert.equal(rowProjectOf(as('chat', 'agent'), beside({ s: 'u' })), null);
  assert.equal(rowProjectOf(as('other', 'agent'), space), 'h');
  assert.equal(rowProjectOf(as('other', 'agent'), null), null);
});

test('a tab shows by where it belongs: a focus holds its project’s folder and what is pinned; everything shows all', () => {
  const atlas = { kind: 'project', groupId: 'g' } as const;
  assert.equal(inLens(as('term', 'terminal'), atlas, space), true);
  assert.equal(inLens(as('chat', 'agent'), atlas, space), true);
  // A focus holds its own project only: another project's tab, a loose page and a user's own folder are not in it.
  assert.equal(inLens(as('other', 'web'), atlas, space), false);
  assert.equal(inLens(as('loose', 'web'), atlas, space), false);
  assert.equal(inLens(as('read', 'web'), atlas, space), false);
  // Pinned stays in a focus; everything open shows all.
  assert.equal(inLens(as('loose', 'web', { pinned: true }), atlas, space), true);
  assert.equal(inLens(as('term', 'terminal'), null, space), true);
  assert.equal(inLens(as('loose', 'web'), null, space), true);
  assert.equal(projectOf(as('beside', 'terminal'), space), 'g');
  assert.equal(projectOf(as('read', 'web'), space), null);
  // A focus on a folder that is not a project's, or that is gone, is everything.
  assert.deepEqual(liveLens({ ...(space as object), lens: { kind: 'project', groupId: 'u' } } as never), null);
  assert.deepEqual(liveLens({ ...(space as object), lens: { kind: 'project', groupId: 'gone' } } as never), null);
  // The bookmarks show with everything, not in a focus.
  assert.equal(showsBookmarks(null), true);
  assert.equal(showsBookmarks(atlas), false);
});

test('a space keeps its focus across a restart and ends it with the project’s folder; a focus of no known kind is everything', () => {
  const state = AppState.createDefault();
  const page = state.createWebItem('https://a.example');
  const group = state.projectGroup('/w/atlas', 'atlas');
  state.addToGroup(page.id, group.id);
  // An ordinary folder is no project: refused as a focus.
  const own = state.createGroup(state.createWebItem('https://b.example').id, 'Reading')!;
  const spaceId = state.getActiveSpace().id;
  state.setLens(spaceId, { kind: 'project', groupId: own.id });
  assert.equal(state.getActiveSpace().lens, null);
  // A project that is not one of the space's folders is refused.
  state.setLens(spaceId, { kind: 'project', groupId: group.id });
  state.setLens(spaceId, { kind: 'project', groupId: 'not-a-folder' });
  assert.deepEqual(state.getActiveSpace().lens, { kind: 'project', groupId: group.id });
  // In a focus, what is made lands in that project.
  assert.equal(state.landingProject()?.id, group.id);
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  const restored = AppState.fromPersisted(saved)!;
  assert.deepEqual(restored.getActiveSpace().lens, { kind: 'project', groupId: group.id });
  // Of no known kind: everything, landing nowhere.
  for (const kept of [{ kind: 'terminal' }, { kind: 'project' }, 'project']) {
    saved.spaces[0]!['lens'] = kept;
    const old = AppState.fromPersisted(saved)!;
    assert.equal(old.getActiveSpace().lens, null, JSON.stringify(kept));
    assert.equal(old.landingProject(), null);
  }
  // The project's folder goes: its focus ends.
  restored.ungroup(group.id);
  assert.equal(restored.getActiveSpace().lens, null);
  // A new space starts with everything open.
  assert.equal(restored.createSpace('Two').lens, null);
});

test('over IPC a view is a project or everything; nothing else', () => {
  const schema = invokeSchemas['space:lens'];
  const spaceId = AppState.createDefault().getActiveSpace().id;
  assert.deepEqual(schema.parse({ spaceId, lens: { kind: 'project', groupId: spaceId } }), { spaceId, lens: { kind: 'project', groupId: spaceId } });
  assert.deepEqual(schema.parse({ spaceId, lens: null }), { spaceId, lens: null });
  for (const lens of [{ kind: 'browsing' }, { kind: 'projects' }, { kind: 'project' }, { kind: 'web' }]) assert.throws(() => schema.parse({ spaceId, lens }), ValidationError, JSON.stringify(lens));
});

test('a space keeps which sections of its list are folded, across a restart; the file and IPC take only the four names', () => {
  const state = AppState.createDefault();
  const spaceId = state.getActiveSpace().id;
  assert.deepEqual(state.getActiveSpace().folds, []);
  state.setFold(spaceId, 'browsing', true);
  state.setFold(spaceId, 'bookmarks', true);
  // Kept in the list's order, once each.
  state.setFold(spaceId, 'bookmarks', true);
  assert.deepEqual(state.getActiveSpace().folds, ['bookmarks', 'browsing']);
  assert.deepEqual(state.snapshot().spaces[0]!.folds, ['bookmarks', 'browsing']);
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  assert.deepEqual(saved.spaces[0]!['folds'], ['bookmarks', 'browsing']);
  assert.deepEqual(AppState.fromPersisted(saved)!.getActiveSpace().folds, ['bookmarks', 'browsing']);
  // What a file may hold that is not a section is dropped; a file without folds folds nothing.
  saved.spaces[0]!['folds'] = ['browsing', 'nonsense', 3, 'projects', 'projects'];
  assert.deepEqual(AppState.fromPersisted(saved)!.getActiveSpace().folds, ['projects', 'browsing']);
  delete saved.spaces[0]!['folds'];
  assert.deepEqual(AppState.fromPersisted(saved)!.getActiveSpace().folds, []);
  state.setFold(spaceId, 'browsing', false);
  assert.deepEqual(state.getActiveSpace().folds, ['bookmarks']);
  // A new space folds nothing.
  assert.deepEqual(state.createSpace('Two').folds, []);
  const schema = invokeSchemas['space:fold'];
  assert.deepEqual(schema.parse({ spaceId, section: 'pinned', folded: true }), { spaceId, section: 'pinned', folded: true });
  assert.throws(() => schema.parse({ spaceId, section: 'favorites', folded: true }), ValidationError);
});
