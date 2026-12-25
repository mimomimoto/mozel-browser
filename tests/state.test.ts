import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shapeOf } from './helpers/layout-shape.ts';
import { AppState, CLOSED_SPLIT_PREFIX, QUICK_CHATS } from '../src/main/state.ts';
import { withoutPane, withShell } from '../src/shared/term-panes.ts';
import type { TerminalItem, WebItem } from '../src/shared/ipc.ts';

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));

test('default state has one space; items insert after the active item and activate', () => {
  const state = AppState.createDefault();
  assert.equal(state.listSpaces().length, 1);
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example', { background: true });
  const space = state.getActiveSpace();
  assert.deepEqual(space.itemIds, [a.id, b.id, c.id]);
  assert.equal(space.activeItemId, b.id);
  state.activateItem(a.id);
  const d = state.createWebItem('https://d.example');
  assert.deepEqual(state.getActiveSpace().itemIds, [a.id, d.id, b.id, c.id]);
});

test('closing the active item activates the next item, else the previous one', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  state.activateItem(b.id);
  state.closeItem(b.id);
  assert.equal(state.getActiveSpace().activeItemId, c.id);
  state.closeItem(c.id);
  assert.equal(state.getActiveSpace().activeItemId, a.id);
  state.closeItem(a.id);
  assert.equal(state.getActiveSpace().activeItemId, null);
  assert.equal(state.getItem(a.id), undefined);
});

test('a tab that a page opened hands the view back to that page when it is closed, not to its neighbour', () => {
  const state = AppState.createDefault();
  const shop = state.createWebItem('https://shop.example');
  const other = state.createWebItem('https://other.example', { background: true });
  // The sign-in window of the shop: it stands after the shop, in front.
  const signIn = state.createWebItem('https://provider.example/signin');
  state.setOpener(signIn.id, shop.id);
  assert.deepEqual(state.getActiveSpace().itemIds, [shop.id, signIn.id, other.id]);
  state.closeItem(signIn.id);
  assert.equal(state.getActiveSpace().activeItemId, shop.id);
  // Closed while another tab is in front: nothing moves.
  const second = state.createWebItem('https://provider.example/again', { background: true });
  state.setOpener(second.id, shop.id);
  state.activateItem(other.id);
  state.closeItem(second.id);
  assert.equal(state.getActiveSpace().activeItemId, other.id);
  // The page that asked is gone first: the neighbour, as for any tab.
  state.activateItem(shop.id);
  const third = state.createWebItem('https://provider.example/third');
  state.setOpener(third.id, shop.id);
  state.closeItem(shop.id);
  state.activateItem(third.id);
  state.closeItem(third.id);
  assert.equal(state.getActiveSpace().activeItemId, other.id);
  // A tab is not its own opener, and a tab that is not there opens nothing.
  state.setOpener(other.id, other.id);
  state.setOpener(other.id, 'gone');
  state.closeItem(other.id);
  assert.equal(state.getActiveSpace().activeItemId, null);
});

test('pinned items stay at the top and new items never land inside the pinned group', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  state.pinItem(c.id, true);
  assert.deepEqual(state.getActiveSpace().itemIds, [c.id, a.id, b.id]);
  state.activateItem(c.id);
  const d = state.createWebItem('https://d.example');
  assert.deepEqual(state.getActiveSpace().itemIds, [c.id, d.id, a.id, b.id]);
  state.pinItem(c.id, false);
  assert.deepEqual(state.getActiveSpace().itemIds, [c.id, d.id, a.id, b.id]);
});

test('a space\'s colour is its own, kept and restored; a new space starts with that of the space it is made from', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  assert.equal(home.colour, null);
  state.setColour(home.id, '#5b55a6');
  assert.equal(home.colour, '#5b55a6');
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.equal(restored.getActiveSpace().colour, '#5b55a6');
  const next = state.createSpace('Work');
  assert.equal(next.colour, '#5b55a6');
  // Its own from then on: a change to one space leaves the other as it was.
  state.setColour(next.id, null);
  assert.deepEqual([home.colour, next.colour], ['#5b55a6', null]);
});

test('one colour for every space (Settings), told once; what is no colour is none', async () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const next = state.createSpace('Work');
  state.setColour(next.id, '#a2487c');
  await Promise.resolve();
  let told = 0;
  state.on('change', () => (told += 1));
  state.setColour(null, '#2f8262');
  await Promise.resolve();
  assert.deepEqual([home.colour, next.colour, told], ['#2f8262', '#2f8262', 1]);
  state.setColour(null, '#2f8262');
  await Promise.resolve();
  assert.equal(told, 1);
  state.setColour(null, 'teal');
  assert.deepEqual([home.colour, next.colour], [null, null]);
});

test('a state file from before the palette of themes: a colour of the old palette becomes the theme in its place, and an accent is not read', () => {
  const state = AppState.createDefault();
  const file = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  file.spaces[0]!['colour'] = '#7450a8';
  file.spaces[0]!['accent'] = 'rose';
  const back = AppState.fromPersisted(file)!.getActiveSpace();
  assert.equal(back.colour, '#8a5cc4');
  assert.ok(!('accent' in back));
});

test('what a state file says of a space beyond what a space has is not read, nor written back', () => {
  const state = AppState.createDefault();
  const persisted = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  persisted.spaces[0]!['another'] = 'red';
  const restored = AppState.fromPersisted(persisted)!;
  assert.equal('another' in restored.getActiveSpace(), false);
  const written = JSON.parse(JSON.stringify(restored.serialize())) as { spaces: Array<Record<string, unknown>> };
  assert.equal('another' in written.spaces[0]!, false);
});

test('spaces: create, switch, remove (never the last), items follow their space', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const a = state.createWebItem('https://a.example');
  const work = state.createSpace('Work');
  assert.equal(state.getActiveSpace().id, work.id);
  const t = state.createTerminalItem({ sessionId: 'sess-1', title: 'zsh', presetId: 'shell', cwd: '/tmp' });
  assert.equal(state.spaceOfItem(t.id)?.id, work.id);
  state.activateItem(a.id); // switches space implicitly
  assert.equal(state.getActiveSpace().id, home.id);
  assert.deepEqual(state.removeSpace(work.id), [t.id]);
  assert.equal(state.getItem(t.id), undefined);
  assert.deepEqual(state.removeSpace(home.id), []);
  assert.equal(state.listSpaces().length, 1);
});

test('serialize clears transient flags and session ids; fromPersisted rebuilds safely', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  state.updateItem<WebItem>(a.id, { title: 'A', loading: true, canGoBack: true });
  const t = state.createTerminalItem({ sessionId: 'sess-1', title: 'zsh', presetId: 'shell', cwd: '/tmp' });
  const e = state.createBoardItem({ path: '/tmp/project/plan.board' });
  const persisted = state.serialize();
  assert.deepEqual(Object.keys(persisted.items).sort(), [a.id, t.id, e.id].sort());
  const web = persisted.items[a.id];
  assert.equal(web?.kind === 'web' && web.loading, false);
  const term = persisted.items[t.id];
  assert.equal(term?.kind === 'terminal' && term.sessionId, '');
  assert.equal(persisted.spaces[0]?.itemIds.length, 3);

  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(persisted)));
  assert.ok(restored);
  assert.equal(restored.getItem(a.id)?.title, 'A');
  const restoredTerm = restored.getItem(t.id);
  assert.ok(restoredTerm?.kind === 'terminal' && restoredTerm.cwd === '/tmp' && restoredTerm.sessionId === '');
  assert.equal(restored.getActiveSpace().activeItemId, e.id);
  assert.equal(AppState.fromPersisted({ version: 2 }), null);
  assert.equal(AppState.fromPersisted('nope'), null);
});

test('a terminal is kept with the folder its shell was in last, beside the one its tab was opened in, and with the user’s name for it', () => {
  const state = AppState.createDefault();
  const tab = state.createTerminalItem({ sessionId: 'own', title: 'zsh', presetId: 'shell', cwd: '/home' });
  state.updateItem<TerminalItem>(tab.id, { panes: withShell(state.getItem(tab.id) as TerminalItem, { id: 'more', sessionId: 'second', cwd: '/home', tmuxName: null })! });
  state.setShellFolder('own', '/home/project');
  state.setShellFolder('second', '/home/other');
  state.setShellFolder('nobody', '/elsewhere');
  state.updateItem<TerminalItem>(tab.id, { title: 'My server', named: true });
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!.getItem(tab.id) as TerminalItem;
  assert.deepEqual([restored.cwd, restored.folder, restored.panes?.list.map((pane) => pane.cwd)], ['/home', '/home/project', ['/home/other']]);
  assert.deepEqual([restored.title, restored.named], ['My server', true]);
  // Its own shell closes: the one that takes its place brings its own folder.
  assert.deepEqual({ ...withoutPane(restored, tab.id), sessionId: '' }, { sessionId: '', cwd: '/home/other', folder: null, tmuxName: null, panes: null });
});

test('fromPersisted drops items whose id does not match or that no space references', () => {
  const restored = AppState.fromPersisted({
    version: 1,
    activeSpaceId: 's1',
    spaces: [{ id: 's1', name: 'S', itemIds: ['x', 'ghost'], activeItemId: 'ghost' }],
    items: {
      x: { kind: 'web', id: 'x', url: 'https://x.example' },
      orphan: { kind: 'web', id: 'orphan', url: 'https://o.example' },
      bad: { kind: 'web', id: 'other', url: 'https://b.example' },
    },
  });
  assert.ok(restored);
  assert.deepEqual(restored.getActiveSpace().itemIds, ['x']);
  assert.equal(restored.getActiveSpace().activeItemId, 'x');
  assert.equal(restored.listItems().length, 1);
});

test('moveItemToSpace appends to the target space and activates it', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const work = state.createSpace('Work');
  assert.equal(state.moveItemToSpace(a.id, work.id), true);
  assert.deepEqual(state.getSpace(home.id)?.itemIds, [b.id]);
  assert.deepEqual(work.itemIds, [a.id]);
  assert.equal(state.getActiveSpace().id, work.id);
  assert.equal(work.activeItemId, a.id);
  assert.equal(state.moveItemToSpace(a.id, work.id), false);
});

test('favorites: add (deduplicated), update, move, remove', () => {
  const state = AppState.createDefault();
  const a = state.addFavorite('https://a.example', 'A');
  const again = state.addFavorite('https://a.example', 'A2');
  assert.equal(again.id, a.id);
  const b = state.addFavorite('https://b.example', 'B');
  state.updateFavorite(a.id, { title: 'A!' });
  assert.equal(state.listFavorites()[0]?.title, 'A!');
  state.moveFavorite(b.id, 0);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [b.id, a.id]);
  assert.equal(state.removeFavorite(a.id), true);
  assert.equal(state.removeFavorite(a.id), false);
  assert.equal(state.serialize().favorites.length, 1);
  assert.equal(state.snapshot().favorites[0]?.url, 'https://b.example');
});

test('splits are first-class: several per space, shown by the active item, renamed, collapsed, reordered', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  assert.equal(state.setLayout('columns', [a.id, b.id]), true);
  const first = state.getActiveSpace().splits[0]!;
  assert.deepEqual(first.itemIds, [a.id, b.id]);
  assert.equal(state.getActiveSpace().layout?.splitId, first.id);
  // A second split from two other tabs; the first survives and is simply not shown.
  state.activateItem(c.id);
  assert.equal(state.getActiveSpace().layout, null, 'a plain tab shows alone');
  assert.equal(state.setLayout('columns', [c.id, d.id]), true);
  const space = state.getActiveSpace();
  assert.equal(space.splits.length, 2);
  assert.equal(space.layout?.splitId, space.splits[1]!.id);
  state.renameSplit(first.id, 'Research');
  state.toggleSplit(first.id);
  assert.equal(state.getSplit(first.id)?.name, 'Research');
  assert.equal(state.getSplit(first.id)?.collapsed, true);
  assert.equal(state.activateSplit(first.id), true);
  assert.equal(state.getActiveSpace().layout?.splitId, first.id);
  // Reorder the whole block to the end.
  state.moveSplit(first.id, 10);
  assert.deepEqual(state.getActiveSpace().itemIds, [c.id, d.id, a.id, b.id]);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.deepEqual(restored.getActiveSpace().splits.map((sp) => [sp.name, sp.collapsed]), [['Research', true], ['Split', false]]);
});

test('splits: add a pane, take a pane out (one left dissolves), join a folder, save as favorite and bookmark', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  state.setLayout('columns', [a.id, b.id]);
  const split = state.getActiveSpace().splits[0]!;
  assert.equal(state.addToSplit(split.id, c.id), true);
  assert.deepEqual(state.getSplit(split.id)?.itemIds, [a.id, b.id, c.id]);
  assert.equal(state.addToSplit(split.id, c.id), false, 'already a pane');
  // The whole split goes into a folder; its panes count as the folder's tabs.
  const folder = state.createEmptyGroup('Work');
  assert.equal(state.addToGroup(split.id, folder.id), true);
  assert.deepEqual(state.groupMembers(folder.id), [split.id]);
  assert.deepEqual(state.groupItemIds(folder.id), [a.id, b.id, c.id]);
  const fav = state.favoriteSplit(split.id)!.favorite;
  assert.equal(fav.split?.name, 'Split');
  assert.equal(fav.url, '');
  const bm = state.addSplitBookmark(split.id, 'Later')!;
  assert.equal(bm.folder, 'Later');
  assert.equal(bm.split?.root.kind, 'split');
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.equal(restored.listFavorites()[0]?.split?.name, 'Split');
  assert.equal(restored.listBookmarks()[0]?.split !== null, true);
  // Panes leave one by one; the split dissolves when one pane is left, the folder keeps nothing of it.
  assert.equal(state.removeFromSplit(c.id), true);
  assert.deepEqual(state.getSplit(split.id)?.itemIds, [a.id, b.id]);
  state.removeFromSplit(a.id);
  assert.equal(state.getSplit(split.id), undefined);
  assert.equal(state.getActiveSpace().groupOf[split.id], undefined);
  // createSplitFromTree reuses an identical set, otherwise makes a new split and keeps panes together.
  const made = state.createSplitFromTree({ kind: 'split', id: 'x', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: c.id }, b: { kind: 'leaf', value: a.id } }, 'Pair')!;
  assert.equal(made.name, 'Pair');
  assert.deepEqual(state.getActiveSpace().itemIds.slice(0, 2).sort(), [a.id, c.id].sort());
  assert.equal(state.getActiveSpace().layout?.splitId, made.id);
});

test('a pane that leaves its split, or is left of it, stands where the split stood; a project’s tab stays the project’s, a page beside one goes back', () => {
  const pair = (a: string, b: string): Parameters<AppState['createSplitFromTree']>[0] => ({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: a }, b: { kind: 'leaf', value: b } });
  /** Two loose tabs side by side, and the split carried into `into`'s folder. */
  const start = (into: (state: AppState) => string) => {
    const state = AppState.createDefault();
    const [a, b] = ['a', 'b'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string];
    const split = state.createSplitFromTree(pair(a, b))!;
    const folder = into(state);
    state.addToGroup(split.id, folder);
    return { state, a, b, folder, split };
  };
  const folder = (state: AppState): string => state.createEmptyGroup('Reading').id;
  const tray = (state: AppState): string => state.trayFor('/work/atlas', 'atlas').id;
  for (const into of [folder, tray]) {
    const ends: Array<[string, (made: ReturnType<typeof start>) => void, 'a' | 'both']> = [
      ['a pane closed', ({ state, b }) => void state.closeItem(b), 'a'],
      ['unsplit', ({ state, split }) => state.dissolveSplit(split.id), 'both'],
      ['a pane taken out', ({ state, b }) => void state.removeFromSplit(b), 'both'],
      ['only this pane', ({ state, a }) => (state.activateItem(a), void state.setLayout('single')), 'both'],
      ['a pane dragged past the edge', ({ state, a }) => (state.activateItem(a), void state.removePane(1)), 'both'],
    ];
    for (const [words, end, stay] of ends) {
      const made = start(into);
      end(made);
      assert.deepEqual(made.state.groupItemIds(made.folder), stay === 'a' ? [made.a] : [made.a, made.b], `${into.name}: ${words}`);
      assert.ok(Object.keys(made.state.getActiveSpace().groupOf).every((id) => made.state.getItem(id)), 'nothing is kept of what is gone');
    }
  }
  // In a tray they stand under the day the split landed.
  const landed = start(tray);
  const group = landed.state.getActiveSpace().groups[0]!;
  group.landed = { [landed.split.id]: 5 };
  landed.state.dissolveSplit(landed.split.id);
  assert.deepEqual(group.landed, { [landed.split.id]: 5, [landed.a]: 5, [landed.b]: 5 });
  // Carried out of its folder with the split, a tab does not fall back into it.
  const out = start(folder);
  out.state.dissolveSplit(out.split.id);
  const again = out.state.createSplitFromTree(pair(out.a, out.b))!;
  out.state.dropMember('split', again.id, null, false, null, false);
  out.state.dissolveSplit(again.id);
  assert.deepEqual(out.state.groupItemIds(out.folder), []);
  // A conversation in its project's folder with a loose page beside it: each goes back to its own place.
  const state = AppState.createDefault();
  const page = state.createWebItem('https://page.example').id;
  const talk = state.createAgentItem({ threadId: 't1', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' }).id;
  const project = state.projectGroup('/work/atlas', 'atlas').id;
  state.addToGroup(talk, project);
  state.setLayout('columns', [talk, page]);
  const beside = state.getActiveSpace().layout!.splitId;
  assert.equal(state.getActiveSpace().groupOf[beside], project);
  state.dissolveSplit(beside);
  assert.deepEqual([state.folderOf(talk), state.folderOf(page)], [project, null]);
});

test('a host’s conversation stands in its project’s folder: from none, from another’s, and beside another project’s tab only once it is on its own', () => {
  const s = AppState.createDefault();
  const space = () => s.getActiveSpace();
  const [atlas, beta] = [s.projectGroup('/work/atlas', 'Atlas'), s.projectGroup('/work/beta', 'Beta')];
  const talk = s.createAgentItem({ threadId: 't3-1', title: 'talk', presetId: 't3', cwd: '/work/atlas' });
  const other = s.createAgentItem({ threadId: 't3-2', title: 'other', presetId: 't3', cwd: '/work/beta' });
  s.homeConversation(talk.id, '/work/atlas', 'Atlas');
  s.homeConversation(other.id, '/work/beta', 'Beta');
  assert.deepEqual([s.folderOf(talk.id), s.folderOf(other.id)], [atlas.id, beta.id]);
  s.addToGroup(talk.id, beta.id);
  s.homeConversation(talk.id, '/work/atlas', 'Atlas');
  assert.equal(s.folderOf(talk.id), atlas.id, 'back from another project’s folder');
  // Side by side, a conversation of one project beside one of another: neither is taken out of the split.
  s.activateItem(talk.id);
  s.setLayout('columns', [talk.id, other.id]);
  assert.equal(space().splits.length, 1);
  for (const [item, root, name] of [[talk, '/work/atlas', 'Atlas'], [other, '/work/beta', 'Beta']] as const) s.homeConversation(item.id, root, name);
  assert.deepEqual(space().splits.map((split) => split.itemIds), [[talk.id, other.id]]);
  // One whose project changed meanwhile goes to the new one's folder when it leaves.
  s.homeConversation(other.id, '/work/gamma', 'Gamma');
  assert.equal(space().splits.length, 1);
  s.removeFromSplit(other.id);
  assert.equal(space().groups.find((group) => group.id === s.folderOf(other.id))?.root, '/work/gamma');
  assert.equal(s.folderOf(talk.id), atlas.id);
  // Beside a page that is no project's, and its folder dissolved: it stays there, and has its folder again.
  const page = s.createWebItem('https://a.example/');
  s.setLayout('columns', [page.id, talk.id]);
  s.ungroup(atlas.id);
  s.homeConversation(talk.id, '/work/atlas', 'Atlas');
  assert.equal(space().splits.length, 1);
  s.removeFromSplit(talk.id);
  assert.equal(space().groups.find((group) => group.id === s.folderOf(talk.id))?.root, '/work/atlas');
});

test('nested bookmark folders: paths, rename a segment, move a folder into another, ancestors listed', () => {
  const state = AppState.createDefault();
  const a = state.addBookmark('https://a.example', 'A', null, 'Work');
  const b = state.addBookmark('https://b.example', 'B', null, 'Work/Docs');
  state.addBookmark('https://c.example', 'C', null, 'Play');
  assert.deepEqual(state.bookmarkFolders(), ['Work', 'Work/Docs', 'Play']);
  state.toggleFolder('Work/Docs');
  state.renameFolder('Work', 'Office');
  assert.equal(state.getBookmark(a.id)?.folder, 'Office');
  assert.equal(state.getBookmark(b.id)?.folder, 'Office/Docs');
  assert.deepEqual(state.snapshot().collapsedFolders, ['Office/Docs'], 'collapsed state follows the rename');
  state.renameFolder('Office/Docs', 'Man/uals');
  assert.equal(state.getBookmark(b.id)?.folder, 'Office/Man∕uals', 'slashes in a name are not separators');
  state.moveFolder('Play', 'Office');
  assert.deepEqual(state.bookmarkFolders(), ['Office', 'Office/Man∕uals', 'Office/Play']);
  state.moveFolder('Office', 'Office/Play');
  assert.deepEqual(state.bookmarkFolders(), ['Office', 'Office/Man∕uals', 'Office/Play'], 'a folder cannot move into its own child');
  state.moveFolder('Office/Play', null);
  assert.deepEqual(state.bookmarkFolders(), ['Office', 'Office/Man∕uals', 'Play']);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0]);
  assert.deepEqual(restored?.bookmarkFolders(), ['Office', 'Office/Man∕uals', 'Play']);
});

test('a drop places a bookmark or a folder in one step: the folder named, before the bookmark named, else at that folder’s end', () => {
  const state = AppState.createDefault();
  const order = () => state.listBookmarks().map((x) => `${x.title}${x.folder ? `@${x.folder}` : ''}`);
  const a = state.addBookmark('https://a.example', 'A');
  const b = state.addBookmark('https://b.example', 'B');
  const w = state.addBookmark('https://w.example', 'W', null, 'Work');
  const x = state.addBookmark('https://x.example', 'X', null, 'Work');
  // Under the last top-level row, before the folder's first: it stays at the top level.
  state.placeBookmarkAt(a.id, null, w.id);
  assert.deepEqual(order(), ['B', 'A', 'W@Work', 'X@Work']);
  // Into a folder at its end, and out of it before a top-level one.
  state.placeBookmarkAt(b.id, 'Work', null);
  assert.deepEqual(order(), ['A', 'W@Work', 'X@Work', 'B@Work']);
  state.placeBookmarkAt(x.id, null, a.id);
  assert.deepEqual(order(), ['X', 'A', 'W@Work', 'B@Work']);
  // Before itself: where it stands. At the end of the top level: the very end.
  state.placeBookmarkAt(a.id, null, a.id);
  assert.deepEqual(order(), ['X', 'A', 'W@Work', 'B@Work']);
  state.placeBookmarkAt(x.id, null, null);
  assert.deepEqual(order(), ['A', 'W@Work', 'B@Work', 'X']);
  // A folder goes with its bookmarks, kept together: before a bookmark, nested at the end of another folder, out to the top.
  const r = state.addBookmark('https://r.example', 'R', null, 'Reading');
  state.placeFolder('Reading', null, a.id);
  assert.deepEqual(order(), ['R@Reading', 'A', 'W@Work', 'B@Work', 'X']);
  state.placeFolder('Reading', 'Work', null);
  assert.deepEqual(order(), ['A', 'W@Work', 'B@Work', 'R@Work/Reading', 'X']);
  state.toggleFolder('Work/Reading');
  state.placeFolder('Work/Reading', null, a.id);
  assert.deepEqual(order(), ['R@Reading', 'A', 'W@Work', 'B@Work', 'X']);
  assert.deepEqual(state.snapshot().collapsedFolders, ['Reading'], 'its fold goes with it');
  // Never into itself, nor before one of its own.
  state.placeFolder('Work', 'Work', null);
  state.placeFolder('Work', null, w.id);
  assert.deepEqual(order(), ['R@Reading', 'A', 'W@Work', 'B@Work', 'X']);
  assert.equal(state.getBookmark(r.id)?.folder, 'Reading');
});

test('splits: pin to the Pinned area, cycle with ⌃⌘] / ⌃⌘[, and come back from recently closed', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  const e = state.createWebItem('https://e.example');
  state.setLayout('columns', [a.id, b.id]);
  const first = state.getActiveSpace().splits[0]!;
  state.activateItem(c.id);
  state.setLayout('columns', [d.id, e.id]);
  const second = state.getActiveSpace().splits[1]!;
  // Cycle: from the second split forward wraps to the first; from a plain tab, forward goes to the first.
  assert.equal(state.cycleSplit(1), true);
  assert.equal(state.getActiveSpace().layout?.splitId, first.id);
  state.activateItem(c.id);
  assert.equal(state.cycleSplit(-1), true);
  assert.equal(state.getActiveSpace().layout?.splitId, second.id);
  // Pin: the block moves to the front of the list and is flagged.
  state.pinSplit(second.id, true);
  assert.equal(state.getSplit(second.id)?.pinned, true);
  assert.deepEqual(state.getActiveSpace().itemIds.slice(0, 2), [d.id, e.id]);
  state.pinSplit(second.id, false);
  assert.equal(state.getSplit(second.id)?.pinned, false);
  // Closing a split records it; the record reopens as the same arrangement.
  const gone = state.closingSplit(first.id)!;
  for (const id of [a.id, b.id]) state.closeItem(id);
  gone();
  const closed = state.listClosed();
  assert.ok(closed[0]?.itemId.startsWith('split-'));
  assert.equal(closed[0]?.title, 'Split · 2 panes');
  const saved = state.takeClosedSplit(closed[0].itemId.slice('split-'.length));
  assert.equal(saved?.name, 'Split');
  assert.deepEqual(saved && 'kind' in saved.root ? saved.root.kind : null, 'split');
  assert.equal(state.takeClosedSplit('nope'), null);
});

test('dropMember: one drop sets position, folder and pinned state for tabs, splits and folders', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  const e = state.createWebItem('https://e.example');
  const folder = state.createEmptyGroup('Work');
  state.addToGroup(a.id, folder.id);
  state.addToGroup(b.id, folder.id);
  const space = () => state.getActiveSpace();
  // A tab dragged out of the folder onto a plain row leaves the folder and lands there.
  assert.equal(state.dropMember('item', a.id, d.id, true, null, false), true);
  assert.equal(space().groupOf[a.id], undefined);
  assert.deepEqual(space().itemIds, [b.id, c.id, d.id, a.id, e.id]);
  // Dropped onto a row inside the folder, it joins the folder again.
  state.dropMember('item', a.id, b.id, false, folder.id, false);
  assert.equal(space().groupOf[a.id], folder.id);
  assert.deepEqual(space().itemIds, [a.id, b.id, c.id, d.id, e.id]);
  // Dropped among pinned tabs it pins; dropped back among open tabs it unpins.
  state.pinItem(e.id, true);
  state.dropMember('item', c.id, e.id, true, null, true);
  assert.equal(state.getItem(c.id)?.pinned, true);
  assert.deepEqual(space().itemIds, [e.id, c.id, a.id, b.id, d.id]);
  state.dropMember('item', c.id, d.id, true, null, false);
  assert.equal(state.getItem(c.id)?.pinned, false);
  // A pane dropped on a plain row leaves its split (which dissolves at one pane).
  state.setLayout('columns', [a.id, d.id]);
  assert.equal(space().splits.length, 1);
  state.dropMember('item', d.id, c.id, false, null, false);
  assert.equal(space().splits.length, 0);
  // A whole folder moves as a block; an anchor inside another folder means "beside that folder".
  const other = state.createEmptyGroup('Play');
  state.addToGroup(c.id, other.id);
  state.addToGroup(d.id, other.id);
  assert.equal(state.dropMember('group', folder.id, d.id, true, null, false), true);
  const ids = space().itemIds;
  assert.ok(ids.indexOf(a.id) > ids.indexOf(d.id) && ids.indexOf(b.id) > ids.indexOf(d.id), 'Work sits after Play as one block');
  assert.equal(state.dropMember('group', folder.id, a.id, true, folder.id, false), false, 'a folder never nests in itself');
  // A split dropped onto a folder row joins that folder; dropped on a top-level row it leaves.
  state.setLayout('columns', [a.id, b.id]);
  const split = space().splits[0]!;
  state.dropMember('split', split.id, c.id, true, other.id, false);
  assert.equal(space().groupOf[split.id], other.id);
  state.dropMember('split', split.id, e.id, true, null, false);
  assert.equal(space().groupOf[split.id], undefined);
});

test('splits and folders move to another space with everything in them', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const home = state.getActiveSpace();
  state.setLayout('columns', [a.id, b.id]);
  const split = home.splits[0]!;
  const folder = state.createEmptyGroup('Work');
  state.addToGroup(split.id, folder.id);
  state.addToGroup(c.id, folder.id);
  const away = state.createSpace('Away');
  state.activateSpace(home.id);
  assert.equal(state.moveGroupToSpace(folder.id, away.id), true);
  assert.deepEqual(home.itemIds, []);
  assert.deepEqual(home.groups, []);
  assert.equal(home.splits.length, 0);
  assert.deepEqual(away.itemIds, [a.id, b.id, c.id]);
  assert.equal(away.groups[0]?.id, folder.id);
  assert.equal(away.groupOf[split.id], folder.id);
  assert.equal(away.groupOf[c.id], folder.id);
  assert.equal(away.splits[0]?.id, split.id);
  assert.equal(state.getActiveSpace().id, away.id);
  assert.equal(state.moveSplitToSpace(split.id, home.id), true);
  assert.deepEqual(home.itemIds, [a.id, b.id]);
  assert.equal(home.splits[0]?.id, split.id);
  assert.equal(away.groupOf[split.id], undefined);
});

test('custom titles, pinned addresses and collapse-all', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example/page');
  state.updateItem<WebItem>(a.id, { title: 'A page' });
  state.setCustomTitle(a.id, '  My A  ');
  assert.equal((state.getItem(a.id) as WebItem).customTitle, 'My A');
  state.setCustomTitle(a.id, '');
  assert.equal((state.getItem(a.id) as WebItem).customTitle, null);
  state.pinItem(a.id, true);
  assert.equal((state.getItem(a.id) as WebItem).pinnedUrl, 'https://a.example/page');
  state.pinItem(a.id, false);
  assert.equal((state.getItem(a.id) as WebItem).pinnedUrl, null);
  const b = state.createWebItem('https://b.example');
  const folder = state.createEmptyGroup('F');
  state.addToGroup(b.id, folder.id);
  state.activateItem(b.id);
  state.collapseAll(true);
  assert.equal(state.getActiveSpace().groups[0]?.collapsed, true);
  assert.equal(state.getActiveSpace().activeItemId, a.id, 'the active tab moves out of a collapsed folder');
  state.collapseAll(false);
  assert.equal(state.getActiveSpace().groups[0]?.collapsed, false);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify((state.setCustomTitle(a.id, 'Kept'), state.serialize()))) as Parameters<typeof AppState.fromPersisted>[0]);
  assert.equal((restored?.getItem(a.id) as WebItem | undefined)?.customTitle, 'Kept');
});

test('folders: an empty folder persists, leaving keeps it, dissolving removes it', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const folder = state.createEmptyGroup('Research');
  assert.equal(state.getActiveSpace().groups.length, 1);
  assert.equal(state.addToGroup(a.id, folder.id), true);
  assert.deepEqual(state.groupMembers(folder.id), [a.id]);
  state.removeFromGroup(a.id);
  assert.deepEqual(state.groupMembers(folder.id), []);
  assert.equal(state.getActiveSpace().groups.length, 1, 'an emptied folder stays');
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0]);
  assert.equal(restored!.getActiveSpace().groups[0]?.name, 'Research');
  state.ungroup(folder.id);
  assert.equal(state.getActiveSpace().groups.length, 0);
});

test('bookmarks: add keeps folders contiguous, update moves between folders, rename folder, persist', () => {
  const state = AppState.createDefault();
  const a = state.addBookmark('https://a.example', 'A');
  const b = state.addBookmark('https://b.example', 'B', null, 'Work');
  const c = state.addBookmark('https://c.example', 'C');
  const d = state.addBookmark('https://d.example', 'D', null, 'Work');
  assert.equal(state.addBookmark('https://a.example', 'again').id, a.id, 'same url + folder is deduplicated');
  assert.deepEqual(state.listBookmarks().map((x) => x.id), [a.id, b.id, d.id, c.id], 'new folder members go after their siblings');
  state.updateBookmark(c.id, { folder: 'Work', title: 'C!' });
  assert.deepEqual(state.listBookmarks().map((x) => [x.id, x.folder]), [[a.id, null], [b.id, 'Work'], [d.id, 'Work'], [c.id, 'Work']]);
  assert.equal(state.getBookmark(c.id)?.title, 'C!');
  state.renameFolder('Work', 'Office');
  assert.deepEqual(state.bookmarkFolders(), ['Office']);
  state.toggleFolder('Office');
  state.moveBookmark(a.id, 2);
  assert.equal(state.getBookmark(a.id)?.folder, 'Office', 'a drop among folder members joins the folder');
  assert.equal(state.removeBookmark(b.id), true);
  assert.equal(state.removeBookmark(b.id), false);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0]);
  assert.deepEqual(restored!.listBookmarks().map((x) => x.id), state.listBookmarks().map((x) => x.id));
  assert.deepEqual(restored!.snapshot().collapsedFolders, ['Office']);
});

test('closed web and board items can be reopened in place; empty tabs and terminals cannot', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  state.closeItem(b.id);
  const reopened = state.reopenClosed();
  assert.ok(reopened && reopened.kind === 'web' && reopened.url === 'https://b.example');
  assert.deepEqual(state.getActiveSpace().itemIds, [a.id, reopened.id, c.id]);
  const empty = state.createWebItem('');
  state.closeItem(empty.id);
  const t = state.createTerminalItem({ sessionId: 's', title: 'zsh', presetId: 'shell', cwd: '/' });
  state.closeItem(t.id);
  assert.equal(state.reopenClosed(), null);
});

test('a closed tab comes back as it was: with the name the user gave it, the address it was pinned at, its folder and its mark', () => {
  const state = AppState.createDefault();
  const closeAndReopen = (itemId: string): WebItem => {
    state.closeItem(itemId);
    const back = state.reopenClosed();
    assert.ok(back?.kind === 'web');
    return state.snapshot().items[back.id] as WebItem;
  };
  const named = state.createWebItem('https://a.example');
  state.setCustomTitle(named.id, 'Mine');
  const namedAgain = closeAndReopen(named.id);
  assert.equal(namedAgain.customTitle, 'Mine');
  assert.ok(state.lastActiveAt(namedAgain.id), 'it is in front now, which an order by time reads');
  // A pinned page that went on elsewhere still knows where it was pinned.
  const pinned = state.createWebItem('https://pinned.example/');
  state.pinItem(pinned.id, true);
  state.updateItem<WebItem>(pinned.id, { url: 'https://pinned.example/deep' });
  const pinnedAgain = closeAndReopen(pinned.id);
  assert.deepEqual([pinnedAgain.pinned, pinnedAgain.url, pinnedAgain.pinnedUrl], [true, 'https://pinned.example/deep', 'https://pinned.example/']);
  // In its folder, between the tabs it stood between.
  const [x, y, z] = ['x', 'y', 'z'].map((name) => state.createWebItem(`https://${name}.example`));
  const folder = state.createGroup(x!.id, 'Reading')!;
  state.addToGroup(y!.id, folder.id);
  state.addToGroup(z!.id, folder.id);
  const yAgain = closeAndReopen(y!.id);
  assert.deepEqual(state.groupItemIds(folder.id), [x!.id, yAgain.id, z!.id]);
  // From a project's tray, with the conversation it was sent to.
  const sent = state.createWebItem('https://sent.example');
  assert.equal(state.sendIntoTray(sent.id, { threadId: 't', title: 'Look at this', at: 5 }, { root: '/work/atlas', name: 'atlas' }), true);
  const sentAgain = closeAndReopen(sent.id);
  assert.deepEqual(sentAgain.sent, { threadId: 't', title: 'Look at this', at: 5 });
  assert.equal(state.folderOf(sentAgain.id), state.trayFor('/work/atlas', 'atlas').id);
  // The folder is gone meanwhile: a tab of the list.
  state.closeItem(yAgain.id);
  state.ungroup(folder.id);
  assert.equal(state.folderOf(state.reopenClosed()!.id), null);
  // An agent's tab comes back as the user's, never into the agent's profile.
  const agents = state.createWebItem('https://agent.example');
  state.setAgentOf(agents.id, { threadId: 't', lent: true });
  assert.equal(closeAndReopen(agents.id).agent, null);
});

test('layouts fill panes from the active item outwards; closing a pane item drops only that pane', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const t = state.createTerminalItem({ sessionId: 's', title: 'zsh', presetId: 'shell', cwd: '/' });
  const c = state.createWebItem('https://c.example');
  state.activateItem(t.id);
  assert.equal(state.setLayout('grid'), false); // only three items
  assert.equal(state.setLayout('triple', [], 0.9), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [t.id, c.id, a.id]);
  assert.equal(shapeOf(state.getActiveSpace().layout!.root), 'triple');
  assert.equal(state.setLayout('columns', [a.id, t.id]), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [a.id, t.id]);
  state.assignPane(1, c.id);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [a.id, c.id]);
  assert.equal(state.getActiveSpace().activeItemId, c.id);
  const root = state.getActiveSpace().layout!.root;
  assert.equal(root.kind, 'split');
  if (root.kind === 'split') {
    state.setSplitRatio(root.id, 0.05);
    const after = state.getActiveSpace().layout!.root;
    assert.equal(after.kind === 'split' && after.ratio, 0.12); // clamped
  }
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.equal(shapeOf(restored!.getActiveSpace().layout!.root), 'columns');
  state.closeItem(c.id);
  assert.equal(state.getActiveSpace().layout, null); // one pane left = no layout
  assert.equal(state.setLayout('single'), false);
});

test('panes can be swapped and removed; the sibling takes the space', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  assert.equal(state.setLayout('grid', [a.id, b.id, c.id, d.id]), true);
  assert.equal(shapeOf(state.getActiveSpace().layout!.root), 'grid');
  assert.equal(state.swapPanes(0, 3), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [d.id, b.id, c.id, a.id]);
  assert.equal(state.swapPanes(0, 0), false);
  assert.equal(state.removePane(1), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [d.id, c.id, a.id]);
  state.removePane(0);
  assert.equal(shapeOf(state.getActiveSpace().layout!.root), 'columns');
  state.removePane(0);
  assert.equal(state.getActiveSpace().layout, null);
  assert.equal(state.getActiveSpace().activeItemId, a.id);
  assert.equal(state.removePane(0), false);
});

test('project root is per space and persisted', () => {
  const state = AppState.createDefault();
  const space = state.getActiveSpace();
  space.projectRoot = '/work/atlas';
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.equal(restored?.getActiveSpace().projectRoot, '/work/atlas');
});

test('change events are coalesced per microtask', async () => {
  const state = AppState.createDefault();
  let count = 0;
  state.on('change', () => count++);
  state.createWebItem('https://a.example');
  state.createWebItem('https://b.example');
  state.createSpace('X');
  await tick();
  assert.equal(count, 1);
});

test('insertPane splits a pane beside an existing one; any arrangement works', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  const e = state.createWebItem('https://e.example');
  assert.equal(state.setLayout('columns', [a.id, b.id]), true);
  assert.equal(state.insertPane(0, c.id, 'left'), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [c.id, a.id, b.id]);
  assert.equal(state.getActiveSpace().activeItemId, c.id);
  assert.equal(state.insertPane(2, c.id, 'right'), false); // already shown
  assert.equal(state.insertPane(1, d.id, 'bottom'), true);
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [c.id, a.id, d.id, b.id]);
  assert.equal(state.insertPane(0, e.id, 'top'), true); // five panes are fine now
  assert.deepEqual(state.getActiveSpace().layout?.itemIds, [e.id, c.id, a.id, d.id, b.id]);
  assert.equal(state.insertPane(9, e.id, 'top'), false); // no such pane
});

test('stale web tabs move to the archive and can be restored', () => {
  const state = AppState.createDefault();
  const now = Date.now();
  const old = state.createWebItem('https://old.example');
  const pinned = state.createWebItem('https://pinned.example');
  state.pinItem(pinned.id, true);
  const fresh = state.createWebItem('https://fresh.example');
  state.activateItem(fresh.id); // active: never archived
  assert.deepEqual(state.archiveStale(60 * 60_000, now), []); // nothing is an hour old yet
  const moved = state.archiveStale(60 * 60_000, now + 2 * 60 * 60_000);
  assert.deepEqual(moved.map((t) => t.url), ['https://old.example']);
  assert.equal(state.getItem(old.id), undefined);
  assert.ok(state.getItem(pinned.id));
  assert.equal(state.listArchived().length, 1);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.ok(restored);
  assert.equal(restored.listArchived()[0]?.url, 'https://old.example');
  const back = restored.restoreArchived(restored.listArchived()[0]?.id ?? '');
  assert.equal(back?.url, 'https://old.example');
  assert.equal(restored.listArchived().length, 0);
  restored.removeArchived(null);
});

test('spaces can be reordered and closed items reopened by id', () => {
  const state = AppState.createDefault();
  const second = state.createSpace('Work');
  assert.deepEqual(state.listSpaces().map((s) => s.name), ['Home', 'Work']);
  state.moveSpace(second.id, 0);
  assert.deepEqual(state.listSpaces().map((s) => s.name), ['Work', 'Home']);
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  state.closeItem(a.id);
  state.closeItem(b.id);
  assert.deepEqual(state.listClosed().map((c) => c.url), ['https://b.example', 'https://a.example']);
  const reopened = state.reopenClosedById(a.id);
  assert.equal(reopened?.kind === 'web' ? reopened.url : '', 'https://a.example');
  assert.deepEqual(state.listClosed().map((c) => c.url), ['https://b.example']);
});

test('spaces carry a glyph and "start fresh" archives every unpinned web tab', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  state.renameSpace(home.id, 'Work', '🔥');
  assert.equal(state.getActiveSpace().glyph, '🔥');
  state.renameSpace(home.id, 'Work', null);
  assert.equal(state.getActiveSpace().glyph, null);
  state.renameSpace(home.id, 'Work', 'abc'); // capped at two characters
  assert.equal(state.getActiveSpace().glyph, 'ab');
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  state.pinItem(b.id, true);
  state.createTerminalItem({ sessionId: 's', title: 'zsh', presetId: 'shell', cwd: '/' });
  // A split pinned as a whole: its panes carry no pin of their own.
  const [c, d] = ['c', 'd'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string];
  const pair = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: c }, b: { kind: 'leaf', value: d } })!;
  state.pinSplit(pair.id, true);
  assert.equal(state.archiveAll(), 1);
  assert.equal(state.getItem(a.id), undefined);
  assert.ok(state.getItem(b.id));
  assert.deepEqual(state.getSplit(pair.id)?.itemIds, [c, d]);
  assert.equal(state.listArchived()[0]?.url, 'https://a.example');
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.equal(restored?.getActiveSpace().glyph, 'ab');
});

test('an archived tab keeps the name the user gave it, over a restart too, and comes back with it', () => {
  const state = AppState.createDefault();
  const [named, plain] = ['named', 'plain'].map((one) => state.createWebItem(`https://${one}.example/`).id) as [string, string];
  state.updateItem<WebItem>(named, { title: 'Quarterly report · Docs' });
  state.setCustomTitle(named, 'The report');
  state.createWebItem('https://front.example/');
  state.archivePages([named, plain]);
  const read = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  assert.deepEqual(read.listArchived().map((tab) => [tab.title, tab.customTitle]), [['', undefined], ['Quarterly report · Docs', 'The report']]);
  const back = read.restoreArchived(read.listArchived()[1]!.id)!;
  assert.deepEqual([read.webItem(back.id)?.customTitle, read.webItem(back.id)?.title], ['The report', 'Quarterly report · Docs']);
});

test('private spaces keep their web tabs out of the saved state and the archive', () => {
  const state = AppState.createDefault();
  const priv = state.createSpace(undefined, true);
  assert.equal(priv.private, true);
  assert.equal(priv.name, 'Private');
  const secret = state.createWebItem('https://secret.example', { spaceId: priv.id });
  state.createTerminalItem({ sessionId: 's', title: 'zsh', presetId: 'shell', cwd: '/' });
  assert.equal(state.isPrivateItem(secret.id), true);
  const saved = state.serialize();
  assert.equal(secret.id in saved.items, false);
  assert.ok(saved.spaces.find((s) => s.id === priv.id)?.private);
  assert.equal(saved.spaces.find((s) => s.id === priv.id)?.itemIds.includes(secret.id), false);
  assert.equal(state.archiveAll(), 0);
  assert.deepEqual(state.archiveStale(0, Date.now() + 10_000), []);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored?.getSpace(priv.id)?.private, true);
});

test('tab groups: create, add, rename, collapse, ungroup, and membership follows closes and moves', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const group = state.createGroup(a.id, 'Research');
  assert.ok(group);
  assert.equal(state.getActiveSpace().groupOf[a.id], group.id);
  assert.equal(state.addToGroup(c.id, group.id), true);
  assert.deepEqual(state.groupMembers(group.id), [a.id, c.id]);
  assert.deepEqual(state.getActiveSpace().itemIds, [a.id, c.id, b.id]); // c moved next to a
  state.renameGroup(group.id, 'Reading');
  assert.equal(state.getActiveSpace().groups[0]?.name, 'Reading');
  state.activateItem(a.id);
  state.toggleGroup(group.id);
  assert.equal(state.getActiveSpace().groups[0]?.collapsed, true);
  assert.equal(state.getActiveSpace().activeItemId, b.id); // collapsed: active moves outside
  const saved = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.deepEqual(saved?.groupMembers(group.id), [a.id, c.id]);
  state.closeItem(c.id);
  assert.deepEqual(state.groupMembers(group.id), [a.id]);
  state.closeItem(a.id);
  assert.equal(state.getActiveSpace().groups.length, 1); // an emptied folder stays until dissolved
  state.ungroup(group.id);
  const d = state.createWebItem('https://d.example');
  const g2 = state.createGroup(d.id)!;
  state.ungroup(g2.id);
  assert.equal(state.getActiveSpace().groups.length, 0);
  assert.ok(state.getItem(d.id));
});

test('a folder folded over the tab in front hands the front to its neighbour in the list, not to a conversation or a tab out of sight', () => {
  const state = AppState.createDefault();
  const front = (): string | null => state.getActiveSpace().activeItemId;
  const talk = state.createAgentItem({ threadId: 't1', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' });
  state.addToGroup(talk.id, state.projectGroup('/work/atlas', 'atlas').id);
  const [before, inside, pane, other, hidden, after] = ['before', 'inside', 'pane', 'other', 'hidden', 'after'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string, string, string, string, string];
  const folder = state.createGroup(inside, 'Reading')!;
  const split = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: pane }, b: { kind: 'leaf', value: other } }, 'Pair')!;
  state.addToGroup(split.id, folder.id);
  const shut = state.createGroup(hidden, 'Shut')!;
  state.activateItem(before);
  state.toggleGroup(shut.id);
  assert.equal(front(), before, 'a folder that holds something else folds, and nothing moves');
  // Next in the list: past the folder's own split and the tab of a folded folder.
  state.activateItem(inside);
  state.toggleGroup(folder.id);
  assert.equal(front(), after);
  state.toggleGroup(folder.id);
  // A pane of the folder's split in front, and nothing after it: the one before.
  state.closeItem(after);
  state.activateItem(pane);
  state.toggleGroup(folder.id);
  assert.equal(front(), before);
  state.toggleGroup(folder.id);
  // Nothing else is in sight on this side: the page stays, and the folder's head stands for it.
  state.closeItem(before);
  state.activateItem(inside);
  state.toggleGroup(folder.id);
  assert.equal(front(), inside);
  state.toggleGroup(folder.id);
  const loose = state.createWebItem('https://loose.example').id;
  state.activateItem(inside);
  state.collapseAll(true);
  assert.equal(front(), loose);
});

test('Close Others: the other tabs of the place a tab stands in, without what stands apart: pinned tabs, a pinned split, a tab at a favorite', () => {
  const state = AppState.createDefault();
  const page = (name: string): string => state.createWebItem(`https://${name}.example`).id;
  const pinned = page('pinned');
  state.pinItem(pinned, true);
  const pair = (left: string, right: string): string => state.createSplitFromTree({ kind: 'split', id: `${left}-n`, direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: left }, b: { kind: 'leaf', value: right } }, 'Pair')!.id;
  const [a, b, c, d, own, other, atTile, f, g] = ['a', 'b', 'c', 'd', 'own', 'other', 'at-tile', 'f', 'g'].map(page) as [string, string, string, string, string, string, string, string, string];
  state.pinSplit(pair(a, b), true);
  pair(c, d);
  state.keepItem(atTile, { favoriteId: state.addFavorite('https://at-tile.example', 'Tile').id });
  const folder = state.createGroup(f, 'Reading')!;
  state.addToGroup(g, folder.id);
  assert.deepEqual(new Set(state.othersBeside(own)), new Set([c, d, other]));
  assert.deepEqual(state.othersBeside(f), [g]);
  assert.deepEqual(state.othersBeside('nothing'), []);
});

test('a favorite takes the live name and icon of a page at its address, not those of a page that failed, an agent’s, or a private one', () => {
  const state = AppState.createDefault();
  const icon = 'data:image/png;base64,AA';
  const mail = state.addFavorite('https://mail.example/', 'Mail');
  const named = (): string => state.getFavorite(mail.id)!.title;
  const page = (more: Partial<WebItem>): string => {
    const { id } = state.createWebItem('https://mail.example/');
    state.updateItem<WebItem>(id, more);
    return id;
  };
  const home = state.getActiveSpace().id;
  state.createSpace('Secret', true);
  page({ title: 'Someone else’s inbox' });
  state.activateSpace(home);
  const agents = page({ title: 'Sign in' });
  state.setAgentOf(agents, { threadId: 't', lent: true });
  const crashed = page({ title: 'Page crashed', crashed: true });
  page({ title: 'mail.example', error: { code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'https://mail.example/' } });
  state.nameFavorites();
  assert.equal(named(), 'Mail');
  // It loaded again: its name, and its icon.
  state.updateItem<WebItem>(crashed, { title: 'Inbox (2)', crashed: false, favicon: icon });
  state.nameFavorites();
  assert.deepEqual([named(), state.getFavorite(mail.id)!.favicon], ['Inbox (2)', icon]);
  // One with no title or icon yet takes nothing away.
  state.updateItem<WebItem>(crashed, { title: '', favicon: null });
  state.nameFavorites();
  assert.deepEqual([named(), state.getFavorite(mail.id)!.favicon], ['Inbox (2)', icon]);
});

test('a page is kept with the title of the tab that is kept, or of the one in front, before any other at its address', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const page = (title: string): string => {
    const { id } = state.createWebItem('https://mail.example/');
    state.updateItem<WebItem>(id, { title });
    return id;
  };
  const titleAt = (itemId?: string): string | undefined => state.pageAt('https://mail.example/', itemId)?.title;
  state.createSpace('Secret', true);
  const hidden = page('Someone else’s inbox');
  state.activateSpace(home);
  assert.equal(titleAt(), undefined, 'a private tab is not asked for a page the user keeps elsewhere');
  const first = page('Inbox (12)');
  const second = page('Inbox');
  assert.deepEqual([titleAt(first), titleAt()], ['Inbox (12)', 'Inbox']);
  // Another page in front: any tab at the address, but not one that says something else than its page.
  state.createWebItem('https://news.example/');
  state.updateItem<WebItem>(first, { title: 'Page crashed', crashed: true });
  assert.equal(titleAt(), 'Inbox');
  state.closeItem(second);
  assert.equal(titleAt(), undefined);
  // The private tab itself, kept by the user: it speaks for its page.
  assert.equal(titleAt(hidden), 'Someone else’s inbox');
});

test('a space whose tab in front was moved away shows the tab beside it, not its first one', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const talk = state.createAgentItem({ threadId: 't1', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' }).id;
  state.addToGroup(talk, state.projectGroup('/work/atlas', 'atlas').id);
  const [a, b, c, d, e, f, g] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string, string, string, string, string, string];
  const work = state.createSpace('Work');
  const left = (move: () => boolean, front: string): string | null => {
    state.activateItem(front);
    assert.equal(move(), true);
    return home.activeItemId;
  };
  assert.equal(left(() => state.moveItemToSpace(b, work.id), b), c);
  // A split, and a folder: past all of it.
  const pair = state.createSplitFromTree.bind(state);
  state.activateSpace(home.id);
  const split = pair({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: c }, b: { kind: 'leaf', value: d } }, 'Pair')!;
  assert.equal(left(() => state.moveSplitToSpace(split.id, work.id), c), e);
  const folder = state.createGroup(e, 'Reading')!;
  state.addToGroup(f, folder.id);
  assert.equal(left(() => state.moveGroupToSpace(folder.id, work.id), f), g);
  // Nothing after it: the one before.
  assert.equal(left(() => state.moveItemToSpace(g, work.id), g), a);
});

// ----- what a space keeps ------------------------------------------------

const reload = (state: AppState): AppState => AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;

test('a space keeps its own bookmarks: lists, folders, folds and positions do not cross', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const a = state.addBookmark('https://a.example', 'A', null, 'Reading');
  const b = state.addBookmark('https://b.example', 'B');
  const work = state.createSpace('Work').id; // a new space is the open one
  assert.deepEqual(state.listBookmarks(), [], 'a new space starts with none');
  assert.deepEqual(state.snapshot().bookmarks, []);
  const c = state.addBookmark('https://c.example', 'C', null, 'Reading');
  const d = state.addBookmark('https://a.example', 'A again', null, 'Reading');
  assert.notEqual(d.id, a.id, 'the same page can be kept in two spaces');
  assert.deepEqual(state.listBookmarks().map((x) => x.id), [c.id, d.id]);
  assert.deepEqual(state.listBookmarks(home).map((x) => x.id), [a.id, b.id]);
  assert.deepEqual(state.snapshot().bookmarks.map((x) => [x.id, x.spaceId]), [[c.id, work], [d.id, work]]);

  // A fold, a rename and a move reach one space's folder of that name, not the other's.
  state.toggleFolder('Reading');
  assert.deepEqual(state.snapshot().collapsedFolders, ['Reading']);
  state.renameFolder('Reading', 'Papers');
  assert.deepEqual(state.bookmarkFolders(), ['Papers']);
  assert.deepEqual(state.bookmarkFolders(home), ['Reading']);
  assert.deepEqual(state.snapshot().collapsedFolders, ['Papers']);
  state.activateSpace(home);
  assert.deepEqual(state.snapshot().collapsedFolders, [], 'the other space\'s folder is not folded');
  assert.deepEqual(state.snapshot().bookmarks.map((x) => x.id), [a.id, b.id]);

  // An index counts within the space: the last place of Home is 1, whatever the other spaces hold.
  state.moveBookmark(a.id, 1);
  assert.deepEqual(state.listBookmarks(home).map((x) => x.id), [b.id, a.id]);
  assert.deepEqual(state.listBookmarks(work).map((x) => x.id), [c.id, d.id], 'the other space kept its order');
  state.moveBookmark(a.id, 99);
  assert.deepEqual(state.listBookmarks(home).map((x) => x.id), [b.id, a.id], 'clamped to the space');

  const restored = reload(state);
  assert.deepEqual(restored.listBookmarks(home).map((x) => x.id), [b.id, a.id]);
  assert.deepEqual(restored.listBookmarks(work).map((x) => x.id), [c.id, d.id]);
  restored.activateSpace(work);
  assert.deepEqual(restored.snapshot().collapsedFolders, ['Papers'], 'folds are saved per space');
});

test('favorites: a space shows the ones kept in every space first, then its own', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const mail = state.addFavorite('https://mail.example', 'Mail', null, null);
  const a = state.addFavorite('https://a.example', 'A');
  assert.equal(a.spaceId, home, 'a new favorite is its space\'s own');
  const cal = state.addFavorite('https://cal.example', 'Calendar', null, null);
  const work = state.createSpace('Work').id;
  const w = state.addFavorite('https://w.example', 'W');
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, cal.id, w.id]);
  assert.deepEqual(state.listFavorites(home).map((f) => f.id), [mail.id, cal.id, a.id]);
  assert.deepEqual(state.snapshot().favorites.map((f) => [f.id, f.spaceId]), [[mail.id, null], [cal.id, null], [w.id, work]]);

  // What a space shows is what it is asked about: the star of a page, a second tile for it.
  assert.equal(state.findFavoriteByUrl('https://a.example'), undefined, 'Home\'s own does not show in Work');
  assert.equal(state.findFavoriteByUrl('https://mail.example')?.id, mail.id);
  assert.equal(state.addFavorite('https://mail.example').id, mail.id, 'a page kept everywhere is not added again');
  const a2 = state.addFavorite('https://a.example', 'A in Work');
  assert.notEqual(a2.id, a.id);

  // A move stays in its part of the row: the first places belong to the ones kept everywhere.
  state.moveFavorite(a2.id, 0);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, cal.id, a2.id, w.id]);
  state.moveFavorite(cal.id, 0);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [cal.id, mail.id, a2.id, w.id]);
  state.moveFavorite(cal.id, 3);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, cal.id, a2.id, w.id], 'clamped to its part');
  assert.deepEqual(state.listFavorites(home).map((f) => f.id), [mail.id, cal.id, a.id], 'and in the same places in every space');

  // Kept in every space, a tile stands for the same page's tiles in single spaces.
  assert.equal(state.setFavoriteSpace(a2.id, null), true);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, cal.id, a2.id, w.id]);
  assert.deepEqual(state.listFavorites(home).map((f) => f.id), [mail.id, cal.id, a2.id], 'Home\'s own tile for the page went');
  assert.equal(state.getFavorite(a.id), undefined);
  // Given to one space, the others lose it; a space that shows the page already keeps one tile.
  assert.equal(state.setFavoriteSpace(cal.id, home), true);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, a2.id, w.id]);
  assert.deepEqual(state.listFavorites(home).map((f) => f.id), [mail.id, a2.id, cal.id]);
  const w2 = state.addFavorite('https://w.example', 'W in Home', null, home);
  assert.equal(state.setFavoriteSpace(w2.id, work), true);
  assert.equal(state.getFavorite(w2.id), undefined, 'Work shows the page already');
  assert.equal(state.setFavoriteSpace(w.id, work), false, 'it is there');
  assert.equal(state.setFavoriteSpace(w.id, 'no-such-space'), false);

  const restored = reload(state);
  assert.deepEqual(restored.listFavorites(work).map((f) => f.id), [mail.id, a2.id, w.id]);
  assert.deepEqual(restored.listFavorites(home).map((f) => f.id), [mail.id, a2.id, cal.id]);
});

test('bookmarks and folders go to another space; the view stays where it is', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const work = state.createSpace('Work').id;
  state.activateSpace(home);
  const a = state.addBookmark('https://a.example', 'A', null, 'Reading');
  const b = state.addBookmark('https://b.example', 'B', null, 'Reading/Later');
  const c = state.addBookmark('https://c.example', 'C');
  const there = state.addBookmark('https://a.example', 'A there', null, 'Reading', undefined, work);
  const top = state.addBookmark('https://top.example', 'Top', null, null, undefined, work);
  state.toggleFolder('Reading/Later');

  assert.equal(state.moveBookmarkToSpace(c.id, work), true);
  assert.equal(state.getActiveSpace().id, home, 'filing something away does not change the space');
  assert.deepEqual(state.listBookmarks(work).map((x) => x.id), [there.id, top.id, c.id]);
  assert.equal(state.moveBookmarkToSpace(c.id, work), false, 'it is there');
  assert.equal(state.moveBookmarkToSpace(c.id, 'no-such-space'), false);

  // A folder goes with its subfolders and its folds; it joins the folder of the same name, and
  // a page that is in that folder already is not kept twice.
  assert.equal(state.moveFolderToSpace('Reading', work), 2);
  assert.deepEqual(state.listBookmarks(home), []);
  assert.deepEqual(state.listBookmarks(work).map((x) => [x.id, x.folder]), [[there.id, 'Reading'], [top.id, null], [c.id, null], [b.id, 'Reading/Later']]);
  assert.equal(state.getBookmark(a.id), undefined);
  assert.deepEqual(state.snapshot().collapsedFolders, []);
  state.activateSpace(work);
  assert.deepEqual(state.snapshot().collapsedFolders, ['Reading/Later']);
  assert.equal(state.moveFolderToSpace('Reading', work), 0, 'not onto itself');
  assert.equal(state.moveFolderToSpace('Nothing', home), 0);
});

test('a removed space leaves what it kept to the space beside it', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const mail = state.addFavorite('https://mail.example', 'Mail', null, null);
  const h = state.addFavorite('https://h.example', 'H');
  const work = state.createSpace('Work/Lab').id;
  const w = state.addFavorite('https://w.example', 'W');
  const twin = state.addFavorite('https://h.example', 'H in Work');
  const loose = state.addBookmark('https://loose.example', 'Loose');
  const filed = state.addBookmark('https://filed.example', 'Filed', null, 'Papers');
  state.toggleFolder('Papers');
  const play = state.createSpace('Play').id;
  state.addBookmark('https://p.example', 'P');
  assert.equal(state.heirOf(work)?.id, play);
  state.removeSpace(work);
  // Work stood before Play: Play takes its things.
  assert.deepEqual(state.listFavorites(play).map((f) => f.id), [mail.id, w.id, twin.id]);
  assert.deepEqual(state.listBookmarks(play).map((x) => [x.title, x.folder]), [['P', null], ['Loose', 'Work∕Lab'], ['Filed', 'Work∕Lab/Papers']]);
  assert.equal(state.getBookmark(loose.id)?.spaceId, play);
  assert.equal(state.getBookmark(filed.id)?.spaceId, play);
  assert.deepEqual(state.snapshot().collapsedFolders, ['Work∕Lab/Papers']);
  // The last space in the row hands on to the one before it; a page that one shows already stays one tile.
  assert.equal(state.heirOf(play)?.id, home);
  state.removeSpace(play);
  assert.equal(state.getActiveSpace().id, home);
  assert.deepEqual(state.listFavorites().map((f) => f.id), [mail.id, h.id, w.id]);
  assert.deepEqual(state.listBookmarks().map((x) => x.title), ['P', 'Loose', 'Filed']);
  assert.deepEqual(state.bookmarkFolders(), ['Play', 'Play/Work∕Lab', 'Play/Work∕Lab/Papers']);
  assert.equal(state.serialize().bookmarks?.length, 3);
});

test('what a file keeps for a space that is gone is not lost: a favorite is every space’s, a bookmark the first’s; a fold goes', () => {
  const state = AppState.fromPersisted({
    version: 1,
    spaces: [
      { id: 's1', name: 'Home', itemIds: [], activeItemId: null },
      { id: 's2', name: 'Work', itemIds: [], activeItemId: null },
    ],
    activeSpaceId: 's2',
    items: {},
    favorites: [
      { id: 'f1', url: 'https://mail.example', title: 'Mail', favicon: null, split: null, spaceId: null },
      { id: 'f2', url: 'https://gone.example', title: 'Gone', favicon: null, split: null, spaceId: 'removed-space' },
    ],
    bookmarks: [
      { id: 'b1', url: 'https://a.example', title: 'A', favicon: null, folder: 'Reading', split: null, spaceId: 's1' },
      { id: 'b2', url: 'https://b.example', title: 'B', favicon: null, folder: null, split: null, spaceId: 'removed-space' },
      { id: 'b3', url: 'https://c.example', title: 'C', favicon: null, folder: null, split: null, spaceId: 's2' },
    ],
    foldedFolders: { s1: ['Reading'], 'removed-space': ['X'] },
  })!;
  assert.deepEqual(state.listFavorites('s1').map((f) => [f.id, f.spaceId]), [['f1', null], ['f2', null]]);
  assert.deepEqual(state.listFavorites('s2').map((f) => f.id), ['f1', 'f2']);
  assert.deepEqual(state.listBookmarks('s1').map((b) => b.id), ['b1', 'b2']);
  assert.deepEqual(state.listBookmarks('s2').map((b) => b.id), ['b3']);
  assert.deepEqual(state.snapshot().collapsedFolders, [], 'Work is open: the fold is Home\'s');
  state.activateSpace('s1');
  assert.deepEqual(state.snapshot().collapsedFolders, ['Reading']);
  const saved = state.serialize();
  assert.deepEqual(saved.bookmarks?.map((b) => b.spaceId), ['s1', 's1', 's2']);
  assert.deepEqual(saved.foldedFolders, { s1: ['Reading'] });
});

test('what was closed in a private space comes back there or not at all, and is not named elsewhere', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const ordinary = state.createWebItem('https://news.example/');
  state.closeItem(ordinary.id);
  const secret = state.createSpace('Secret', true);
  const a = state.createWebItem('https://private.example/a');
  const b = state.createWebItem('https://private.example/b');
  const c = state.createWebItem('https://private.example/c');
  state.setLayout('columns', [b.id, c.id]);
  const splitId = state.getActiveSpace().layout!.splitId;
  state.closeItem(a.id);
  const gone = state.closingSplit(splitId)!;
  state.closeItem(b.id);
  state.closeItem(c.id);
  gone();
  // In the private space itself they are there to reopen (beside what was closed elsewhere).
  assert.deepEqual(state.listClosed().map((entry) => entry.url).filter(Boolean).sort(), ['https://news.example/', 'https://private.example/a', 'https://private.example/b', 'https://private.example/c']);
  const closedSplit = state.listClosed().find((entry) => entry.title.includes('panes'))!;
  assert.ok(closedSplit);
  // From another space they are not named (the palette's "recently closed"), cannot be asked
  // for by id, and "reopen the last closed tab" passes over them: it finds the ordinary one.
  state.activateSpace(home);
  assert.deepEqual(state.listClosed().map((entry) => entry.url), ['https://news.example/']);
  assert.equal(state.reopenClosedById(c.id), null);
  assert.equal(state.takeClosedSplit(closedSplit.itemId.slice(CLOSED_SPLIT_PREFIX.length)), null);
  const back = state.reopenClosed();
  assert.equal((back as WebItem).url, 'https://news.example/');
  assert.equal(state.spaceOfItem(back!.id)?.id, home);
  assert.equal(state.reopenClosed(), null);
  assert.equal(state.getActiveSpace().id, home);
  // Back in the private space they are still there, and come back there.
  state.activateSpace(secret.id);
  const reopened = state.reopenClosedById(c.id);
  assert.equal(state.spaceOfItem(reopened!.id)?.id, secret.id);
  assert.equal((state.reopenClosed() as WebItem).url, 'https://private.example/b');
  // The space goes: what was closed in it goes too. Nothing of it can be brought into Home.
  state.removeSpace(secret.id);
  assert.equal(state.getActiveSpace().id, home);
  assert.deepEqual(state.listClosed(), []);
  assert.equal(state.reopenClosedById(a.id), null);
  assert.equal(state.takeClosedSplit(closedSplit.itemId.slice(CLOSED_SPLIT_PREFIX.length)), null);
  assert.equal(state.reopenClosed(), null);
  assert.deepEqual(state.listItems().map((item) => (item.kind === 'web' ? item.url : '')), ['https://news.example/']);
});

test('a closed split opens again in the space it was closed in', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace().id;
  const a = state.createWebItem('https://a.example/');
  const b = state.createWebItem('https://b.example/');
  state.setLayout('columns', [a.id, b.id]);
  const gone = state.closingSplit(state.getActiveSpace().layout!.splitId)!;
  state.closeItem(a.id);
  state.closeItem(b.id);
  gone();
  const other = state.createSpace('Other');
  assert.equal(state.getActiveSpace().id, other.id);
  const closed = state.listClosed().find((entry) => entry.title.includes('panes'))!;
  const saved = state.takeClosedSplit(closed.itemId.slice(CLOSED_SPLIT_PREFIX.length));
  assert.ok(saved, 'the split is handed back');
  assert.equal(state.getActiveSpace().id, home, 'and its space is the open one again');
});

test('what was closed last is listed first, tab or split; a split that comes back takes its tabs off the list', () => {
  const state = AppState.createDefault();
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n) => state.createWebItem(`https://${n}.example/`)) as [WebItem, WebItem, WebItem, WebItem];
  state.closeItem(c.id);
  state.setLayout('columns', [a.id, b.id]);
  const gone = state.closingSplit(state.getActiveSpace().layout!.splitId)!;
  // One of its tabs stays (its page asked to be kept): no split was closed.
  state.closeItem(a.id);
  gone();
  assert.deepEqual(state.listClosed().map((entry) => entry.url), ['https://a.example/', 'https://c.example/']);
  // Both gone: the split first, then its tabs, then what was closed before.
  state.closeItem(b.id);
  gone();
  assert.deepEqual(state.listClosed().map((entry) => entry.url || 'split'), ['split', 'https://b.example/', 'https://a.example/', 'https://c.example/']);
  // A tab closed since comes before it.
  state.closeItem(d.id);
  assert.equal(state.listClosed()[0]?.url, 'https://d.example/');
  state.takeClosedSplit(state.listClosed()[1]!.itemId.slice(CLOSED_SPLIT_PREFIX.length));
  assert.deepEqual(state.listClosed().map((entry) => entry.url || 'split'), ['https://d.example/', 'https://c.example/']);
});

test('ids and icons from a file: only what Mozel itself writes is taken', () => {
  const icon = 'data:image/png;base64,iVBORw0KGgo=';
  const raw = {
    version: 1,
    activeSpaceId: 'space-1',
    spaces: [
      { id: 'space-1', name: 'Home', itemIds: ['item-1', 'item-2', '__proto__', 'bad id', 'x'.repeat(65)], activeItemId: 'item-1' },
      { id: '../../etc', name: 'Odd', itemIds: [] },
    ],
    items: JSON.parse(
      `{"item-1": {"id": "item-1", "kind": "web", "url": "https://a.example/", "title": "A", "favicon": "${icon}"},
        "item-2": {"id": "item-2", "kind": "web", "url": "https://b.example/", "title": "B", "favicon": "https://tracker.example/pixel.png?who=you"},
        "__proto__": {"id": "__proto__", "kind": "web", "url": "https://c.example/"},
        "bad id": {"id": "bad id", "kind": "web", "url": "https://d.example/"},
        "${'x'.repeat(65)}": {"id": "${'x'.repeat(65)}", "kind": "web", "url": "https://e.example/"}}`,
    ) as unknown,
    favorites: [
      { id: 'fav-1', url: 'https://a.example/', title: 'A', favicon: icon },
      { id: 'fav-2', url: 'https://b.example/', title: 'B', favicon: 'javascript:alert(1)' },
      { id: 'fav 3', url: 'https://c.example/', title: 'C' },
    ],
    bookmarks: [
      { id: 'bm-1', url: 'https://a.example/', title: 'A', favicon: 'file:///Users/x/secret.png', spaceId: 'space-1' },
      { id: '<img>', url: 'https://b.example/', title: 'B', spaceId: 'space-1' },
    ],
  };
  const state = AppState.fromPersisted(raw)!;
  assert.ok(state);
  assert.deepEqual(state.listSpaces().map((space) => space.id), ['space-1']);
  assert.deepEqual(state.getActiveSpace().itemIds, ['item-1', 'item-2']);
  const snapshot = state.snapshot();
  assert.deepEqual(Object.keys(snapshot.items).sort(), ['item-1', 'item-2']);
  assert.equal(Object.getPrototypeOf(snapshot.items), Object.prototype, 'no id reaches the prototype of the items');
  assert.equal((snapshot.items['item-1'] as WebItem).favicon, icon);
  // An address in an icon's place would be fetched by the chrome page each time the row is drawn.
  assert.equal((snapshot.items['item-2'] as WebItem).favicon, null);
  assert.deepEqual(state.allFavorites().map((favorite) => [favorite.id, favorite.favicon]), [['fav-1', icon], ['fav-2', null]]);
  assert.deepEqual(state.listBookmarks().map((bookmark) => [bookmark.id, bookmark.favicon]), [['bm-1', null]]);
});

// ----- favorites that stay bound to what they were made from --------------

const roundTrip = (state: AppState): AppState => AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;

test('a split made a favorite stays open and is bound to its tile; the tile keeps the arrangement as slots', async () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  state.setLayout('columns', [a.id, b.id]);
  const split = state.getActiveSpace().splits[0]!;
  assert.equal(split.favoriteId, null);

  const first = state.favoriteSplit(split.id)!;
  assert.equal(first.updated, false);
  assert.equal(first.favorite.split!.name, split.name);
  assert.equal(first.favorite.folder, null);
  // The split is still there, with its panes, and says whose it is.
  assert.deepEqual(state.getSplit(split.id)!.itemIds, [a.id, b.id]);
  assert.equal(state.getSplit(split.id)!.favoriteId, first.favorite.id);
  assert.equal(state.liveSplitOf(first.favorite.id)!.id, split.id);

  // Made a favorite again, it does not get a second tile: the one it has is brought up to date.
  const c = state.createWebItem('https://c.example', { background: true });
  assert.equal(state.addToSplit(split.id, c.id), true);
  const again = state.favoriteSplit(split.id)!;
  assert.equal(again.updated, true);
  assert.equal(again.favorite.id, first.favorite.id);
  assert.equal(state.listFavorites().length, 1);
  assert.equal(JSON.stringify(again.favorite.split!.root).includes('https://c.example'), true);

  // A new name reaches the tile; what was saved keeps the rest.
  state.renameSplit(split.id, 'Reading');
  assert.equal(state.getFavorite(first.favorite.id)!.title, 'Reading');
  assert.equal(state.getFavorite(first.favorite.id)!.split!.name, 'Reading');

  // Saved and read again, the split is still its tile's.
  const restored = roundTrip(state);
  assert.equal(restored.getActiveSpace().splits[0]!.favoriteId, first.favorite.id);
  assert.equal(restored.liveSplitOf(first.favorite.id)!.id, split.id);

  // The tile removed, the split is an ordinary split again.
  state.removeFavorite(first.favorite.id);
  assert.equal(state.getSplit(split.id)!.favoriteId, null);
  await tick();
});

test('a saved split goes from Bookmarks to Favorites and back as the split it is, once', () => {
  const state = AppState.createDefault();
  // A folder's tile has no address either: the split is not taken for it.
  const inFolder = state.createWebItem('https://f.example');
  const folder = state.favoriteGroup(state.createGroup(inFolder.id, 'Reading')!.id)!.favorite;
  const [a, b] = ['a', 'b'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string];
  state.setLayout('columns', [a, b]);
  const saved = state.addSplitBookmark(state.getActiveSpace().layout!.splitId)!;
  const tile = state.favoriteBookmark(saved.id)!;
  assert.notEqual(tile.id, folder.id);
  assert.deepEqual([tile.url, tile.split, tile.title, tile.spaceId], ['', saved.split, saved.title, state.getActiveSpace().id]);
  assert.equal(state.favoriteBookmark(saved.id)?.id, tile.id, 'asked again, it is there already');
  assert.equal(state.listFavorites().length, 2);
  assert.equal(AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))?.getFavorite(tile.id)?.split?.name, 'Split');
  // And the other way; a page goes by its address as before, a folder's tile has no bookmark.
  state.removeBookmark(saved.id);
  const back = state.bookmarkFavorite(tile.id)!;
  assert.deepEqual([back.split, back.url], [saved.split, '']);
  assert.equal(state.bookmarkFavorite(tile.id)?.id, back.id);
  const page = state.addFavorite('https://p.example', 'P');
  assert.equal(state.bookmarkFavorite(page.id)?.url, 'https://p.example');
  assert.equal(state.favoriteBookmark(state.bookmarkFavorite(page.id)!.id)?.id, page.id);
  assert.equal(state.bookmarkFavorite(folder.id), null);
  assert.equal(state.listBookmarks().length, 2);
});

test('a tile keeps what was saved until it is asked to take today’s: closing a pane does not shrink it', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  state.setLayout('triple', [a.id, b.id, c.id]);
  const split = state.getActiveSpace().splits[0]!;
  const { favorite } = state.favoriteSplit(split.id)!;
  const saved = JSON.stringify(favorite.split);
  // A pane is closed: the split goes on with two, the tile still knows three.
  state.closeItem(c.id);
  assert.equal(state.getSplit(split.id)!.itemIds.length, 2);
  assert.equal(JSON.stringify(state.getFavorite(favorite.id)!.split), saved);
  // Asked for (the split is about to be closed as a whole, or it was asked for): today's arrangement.
  assert.equal(state.refreshFavorite(favorite.id), true);
  assert.equal(JSON.stringify(state.getFavorite(favorite.id)!.split).includes('https://c.example'), false);
  // Nothing open is bound to it any more: there is nothing to take.
  state.dissolveSplit(split.id);
  assert.equal(state.liveSplitOf(favorite.id), undefined);
  assert.equal(state.refreshFavorite(favorite.id), false);
});

test('a folder can be a favorite: its tabs as slots, its splits as saved splits, in their order', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const blank = state.createWebItem('');
  const outside = state.createWebItem('https://outside.example');
  const group = state.createGroup(a.id, 'Research')!;
  for (const item of [b, c, blank]) state.addToGroup(item.id, group.id);
  state.setLayout('columns', [b.id, c.id]);
  const split = state.getActiveSpace().splits[0]!;
  state.addToGroup(split.id, group.id);

  const done = state.favoriteGroup(group.id)!;
  assert.equal(done.updated, false);
  assert.equal(done.favorite.split, null);
  assert.equal(done.favorite.title, 'Research');
  // A page, then the split; the tab with no address yet has nothing to be made from again and is left out.
  assert.deepEqual(done.favorite.folder!.members.map((m) => (m.kind === 'tab' ? (m.slot.kind === 'web' ? m.slot.url : m.slot.kind) : `split of ${JSON.stringify(m.split.root).split('"kind":"web"').length - 1}`)), ['https://a.example', 'split of 2']);
  assert.equal(state.getActiveSpace().groups[0]!.favoriteId, done.favorite.id);
  assert.equal(state.liveGroupOf(done.favorite.id)!.id, group.id);
  assert.equal(state.getItem(outside.id)!.kind, 'web');

  // A second time: the same tile, brought up to date. Renamed: the tile follows.
  assert.equal(state.favoriteGroup(group.id)!.updated, true);
  assert.equal(state.listFavorites().length, 1);
  state.renameGroup(group.id, 'Papers');
  assert.equal(state.getFavorite(done.favorite.id)!.title, 'Papers');
  assert.equal(state.getFavorite(done.favorite.id)!.folder!.name, 'Papers');

  // Saved and read again: the folder favorite is whole, and the folder is still its tile's.
  const restored = roundTrip(state);
  assert.equal(restored.listFavorites()[0]!.folder!.members.length, 2);
  assert.equal(restored.getActiveSpace().groups[0]!.favoriteId, done.favorite.id);

  // An empty folder, or one with only a tab that has no address, is nothing to save.
  const empty = state.createEmptyGroup('Empty');
  assert.equal(state.favoriteGroup(empty.id), null);

  // The tile removed: an ordinary folder again.
  state.removeFavorite(done.favorite.id);
  assert.equal(state.getActiveSpace().groups[0]!.favoriteId, null);
});

test('a file that binds a split or a folder to a favorite that is not there, or not of its kind, reads as unbound', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  state.setLayout('columns', [a.id, b.id]);
  const split = state.getActiveSpace().splits[0]!;
  const group = state.createEmptyGroup('Folder');
  const page = state.addFavorite('https://page.example', 'Page');
  const raw = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ splits: Array<{ favoriteId: unknown }>; groups: Array<{ favoriteId: unknown }> }>; favorites: Array<Record<string, unknown>> };
  // Bound to a page's tile, and to nothing that exists.
  raw.spaces[0]!.splits[0]!.favoriteId = page.id;
  raw.spaces[0]!.groups[0]!.favoriteId = '00000000-0000-4000-8000-000000000000';
  // A favorite with neither an address nor anything saved is not kept; a folder whose members cannot be read neither.
  raw.favorites.push({ id: '11111111-1111-4111-8111-111111111111', url: '', title: 'Nothing', favicon: null, split: null, folder: null, spaceId: null });
  raw.favorites.push({ id: '22222222-2222-4222-8222-222222222222', url: '', title: 'Broken', favicon: null, split: null, folder: { name: 'Broken', members: [{ kind: 'tab', slot: { kind: 'web' } }, 'x'] }, spaceId: null });
  const restored = AppState.fromPersisted(raw)!;
  assert.equal(restored.getSplit(split.id)!.favoriteId, null);
  assert.equal(restored.getActiveSpace().groups.find((g) => g.id === group.id)!.favoriteId, null);
  assert.deepEqual(restored.listFavorites().map((f) => f.title), ['Page']);
});

test('a split is arranged by a pattern; a main pattern gives the pane in front the larger share', () => {
  const state = AppState.createDefault();
  const items = ['a', 'b', 'c', 'd'].map((name) => state.createWebItem(`https://${name}.example`));
  const ids = items.map((item) => item.id);
  state.setLayout('grid', ids);
  const split = state.getActiveSpace().splits[0]!;
  assert.equal(state.arrangeSplit(split.id, 'columns'), true);
  assert.deepEqual(state.getSplit(split.id)!.itemIds, ids);
  // The third pane is in front: it becomes the main pane, the others keep their order beside it.
  state.activateItem(ids[2]!);
  assert.equal(state.arrangeSplit(split.id, 'main-left'), true);
  assert.deepEqual(state.getSplit(split.id)!.itemIds, [ids[2], ids[0], ids[1], ids[3]]);
  const root = state.getSplit(split.id)!.root;
  assert.equal(root.kind === 'split' && root.direction === 'row' && root.ratio === 0.6 && root.a.kind === 'leaf' && root.a.value === ids[2], true);
  assert.equal(state.arrangeSplit(split.id, 'rows'), true);
  assert.deepEqual(state.getSplit(split.id)!.itemIds, [ids[2], ids[0], ids[1], ids[3]]);
  assert.equal(state.arrangeSplit('no-such-split', 'grid'), false);
});

test('a bookmark folder removed with its bookmarks kept: they go up one level where they stand, its subfolders as folders', () => {
  const state = AppState.createDefault();
  const add = (title: string, folder: string | null): void => void state.addBookmark(`https://${title}.example`, title, null, folder);
  add('top', null);
  add('a', 'Work');
  add('b', 'Work/Docs');
  add('c', 'Work/Docs/Old');
  add('other', 'Workshop');
  state.toggleFolder('Work');
  state.toggleFolder('Work/Docs/Old');
  const listed = (): unknown => state.listBookmarks().map((b) => [b.title, b.folder]);
  state.dissolveFolder('Work');
  assert.deepEqual(listed(), [['top', null], ['a', null], ['b', 'Docs'], ['c', 'Docs/Old'], ['other', 'Workshop']]);
  assert.deepEqual(state.snapshot().collapsedFolders, ['Docs/Old'], 'what was folded in it stays folded, and nothing remembers the folder itself');
  state.dissolveFolder('Docs/Old');
  assert.deepEqual(listed(), [['top', null], ['a', null], ['b', 'Docs'], ['c', 'Docs'], ['other', 'Workshop']]);
});

test('a new bookmark folder made from a menu is a new one, whatever is there', () => {
  const state = AppState.createDefault();
  assert.equal(state.newFolderPath(null), 'New folder');
  state.addBookmark('https://a.example', 'A', null, 'New folder/Inner');
  assert.equal(state.newFolderPath(null), 'New folder 2');
  assert.equal(state.newFolderPath('New folder'), 'New folder/New folder');
  state.addBookmark('https://b.example', 'B', null, 'New folder 2');
  assert.equal(state.newFolderPath(null), 'New folder 3');
});

test('a bookmark folder goes with everything in it, also the folders inside it, and nothing beside it', () => {
  const state = AppState.createDefault();
  state.addBookmark('https://a.example', 'A', null, 'Work');
  state.addBookmark('https://b.example', 'B', null, 'Work/Docs');
  state.addBookmark('https://c.example', 'C', null, 'Work/Docs/Deep');
  state.addBookmark('https://d.example', 'D', null, 'Workshop');
  state.addBookmark('https://e.example', 'E');
  state.toggleFolder('Work/Docs');
  assert.deepEqual(state.bookmarksUnder('Work').map((b) => b.title), ['A', 'B', 'C']);
  assert.deepEqual(state.bookmarksUnder('Work/Docs').map((b) => b.title), ['B', 'C']);
  assert.equal(state.removeFolder('Work'), 3);
  // "Workshop" only begins with the same letters: it is another folder.
  assert.deepEqual(state.listBookmarks().map((b) => b.title), ['D', 'E']);
  assert.deepEqual(state.snapshot().collapsedFolders, []);
  assert.equal(state.removeFolder('Work'), 0);
});

test('two folders kept as favorites are two tiles: keeping one in every space, or removing a space, does not take the other', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const folders = ['Research', 'Errands'].map((name, index) => {
    const tab = state.createWebItem(`https://${index}.example`);
    const group = state.createGroup(tab.id, name)!;
    return state.favoriteGroup(group.id)!.favorite;
  });
  const split = (() => {
    const [a, b] = [state.createWebItem('https://a.example'), state.createWebItem('https://b.example')];
    state.setLayout('columns', [a.id, b.id]);
    return state.favoriteSplit(home.splits[0]!.id)!.favorite;
  })();
  const names = (): string[] => state.allFavorites().map((favorite) => favorite.title);
  assert.deepEqual(names().sort(), ['Errands', 'Research', split.title].sort());
  // Kept in every space: the other folder and the split stay (none of them has an address, and none is another's twin).
  assert.equal(state.setFavoriteSpace(folders[0]!.id, null), true);
  assert.deepEqual(names().sort(), ['Errands', 'Research', split.title].sort());
  // A space with a folder favorite of its own goes: the tile moves to the space beside it, which has folder tiles already.
  const work = state.createSpace('Work');
  const tab = state.createWebItem('https://work.example');
  const group = state.createGroup(tab.id, 'Plans')!;
  const plans = state.favoriteGroup(group.id)!.favorite;
  assert.equal(plans.spaceId, work.id);
  state.removeSpace(work.id);
  assert.deepEqual(names().sort(), ['Errands', 'Plans', 'Research', split.title].sort());
  assert.equal(state.allFavorites().find((favorite) => favorite.id === plans.id)!.spaceId, home.id);
});

test('a favorite stays bound to a split or a folder that moves only where its tile is shown', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const away = state.createSpace('Away');
  state.activateSpace(home.id);
  const [a, b] = [state.createWebItem('https://a.example'), state.createWebItem('https://b.example')];
  state.setLayout('columns', [a.id, b.id]);
  const split = home.splits[0]!;
  const { favorite } = state.favoriteSplit(split.id)!;
  assert.equal(favorite.spaceId, home.id);
  // Its tile is Home's: in Away the split is no longer what the tile shows, and wears no star.
  assert.equal(state.moveSplitToSpace(split.id, away.id), true);
  assert.equal(away.splits[0]!.favoriteId, null);
  assert.equal(state.liveSplitOf(favorite.id, home.id), undefined);
  // A tile of every space goes on showing it wherever it is taken.
  state.setFavoriteSpace(favorite.id, null);
  state.bindSplit(away.splits[0]!.id, favorite.id);
  assert.equal(state.moveSplitToSpace(away.splits[0]!.id, home.id), true);
  assert.equal(home.splits[0]!.favoriteId, favorite.id);
  // Given to one space again, it lets go of what is bound to it elsewhere.
  assert.equal(state.moveSplitToSpace(home.splits[0]!.id, away.id), true);
  assert.equal(away.splits[0]!.favoriteId, favorite.id);
  state.setFavoriteSpace(favorite.id, home.id);
  assert.equal(away.splits[0]!.favoriteId, null);
  // The same for a folder.
  state.activateSpace(home.id);
  const tab = state.createWebItem('https://c.example');
  const group = state.createGroup(tab.id, 'Research')!;
  const kept = state.favoriteGroup(group.id)!.favorite;
  assert.equal(state.moveGroupToSpace(group.id, away.id), true);
  assert.equal(away.groups[0]!.favoriteId, null);
  assert.equal(state.liveGroupOf(kept.id, away.id), undefined);
});

test('Pin on a pane is the pin of its split; a quick chat dropped on the pin is pinned as by its menu, and a project moved keeps its pins', () => {
  const state = AppState.createDefault();
  const [a, b] = ['a', 'b'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string];
  const split = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: a }, b: { kind: 'leaf', value: b } })!;
  state.pinItem(b, true);
  assert.deepEqual([state.getSplit(split.id)?.pinned, state.getItem(b)?.pinned, state.isPinned(a), state.isPinned(b)], [true, false, true, true]);
  state.pinItem(a, false);
  assert.deepEqual([state.getSplit(split.id)?.pinned, state.isPinned(b)], [false, false]);
  // A quick chat stands on the left among the tabs; its pin is the right sidebar's row as well, whoever set it.
  const chat = state.createAgentItem({ threadId: 'chat', title: 'Chat', presetId: 'claude', cwd: '/q', quick: true }).id;
  const pinnedThere = (one: AppState, threadId: string): boolean => one.listPinboard().some((entry) => entry.ref.kind === 'conversation' && entry.ref.threadId === threadId);
  state.dropMember('item', chat, null, false, null, true);
  assert.deepEqual([state.isPinned(chat), pinnedThere(state, 'chat')], [true, true]);
  const back = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  assert.equal(back.isPinned(chat), true, 'after a restart too');
  state.dropMember('item', chat, a, true, null, false);
  assert.deepEqual([state.isPinned(chat), pinnedThere(state, 'chat')], [false, false]);
  // A project's conversation is pinned on the right alone: a drop between rows does not change that, nor its project moving.
  const talk = state.createAgentItem({ threadId: 'talk', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' }).id;
  const other = state.createAgentItem({ threadId: 'other', title: 'Other', presetId: 'claude', cwd: '/work/atlas' }).id;
  const project = state.projectGroup('/work/atlas', 'atlas').id;
  for (const id of [talk, other]) state.addToGroup(id, project);
  state.pinItem(talk, true);
  state.dropMember('item', talk, other, true, project, false);
  assert.deepEqual([state.isPinned(talk), pinnedThere(state, 'talk')], [true, true]);
  state.moveGroupToSpace(project, state.createSpace('Work').id);
  assert.deepEqual([state.isPinned(talk), pinnedThere(state, 'talk')], [true, true]);
  // A private space keeps no row for a pin of its own: out of it, the conversation follows the rows again.
  const home = state.getActiveSpace().id;
  state.createSpace('Secret', true);
  const hidden = state.createAgentItem({ threadId: 'hidden', title: 'Hidden', presetId: 'claude', cwd: '/q', quick: true }).id;
  state.pinItem(hidden, true);
  assert.deepEqual([state.isPinned(hidden), pinnedThere(state, 'hidden')], [true, false]);
  state.moveItemToSpace(hidden, home);
  assert.deepEqual([state.isPinned(hidden), pinnedThere(state, 'hidden')], [false, false]);
});

test('two shelves: the tabs of projects’ folders stand first, project by project, and everything else after them', () => {
  const state = AppState.createDefault();
  const page = state.createWebItem('https://a.example');
  const other = state.createWebItem('https://b.example', { background: true });
  const agent = (title: string) => state.createAgentItem({ threadId: `thread-${title}`, title, presetId: 'claude', cwd: '/work/atlas' }, { background: true });
  const listed = (): string[] => state.orderSeen().list;
  // Without a project nothing moves: the list is as it was made.
  assert.deepEqual(listed(), [page.id, other.id]);
  // A task's tab is made right after the tab in front (a page) and goes into its project's folder: it stands first.
  const one = agent('one');
  state.addToGroup(one.id, state.projectGroup('/work/atlas', 'atlas').id);
  assert.deepEqual(listed(), [one.id, page.id, other.id]);
  // A second project, started while a tab of the first is in front: its tab is made in the middle of the first
  // project's tabs, and still each project's tabs stand together, the first project first.
  const two = agent('two');
  state.addToGroup(two.id, state.projectGroup('/work/atlas', 'atlas').id);
  state.activateItem(one.id);
  const elsewhere = state.createAgentItem({ threadId: 'thread-harbor', title: 'harbor', presetId: 'claude', cwd: '/work/harbor' }, { background: true });
  assert.deepEqual(state.getActiveSpace().itemIds.slice(0, 3), [one.id, elsewhere.id, two.id]);
  state.addToGroup(elsewhere.id, state.projectGroup('/work/harbor', 'harbor').id);
  assert.deepEqual(listed(), [one.id, two.id, elsewhere.id, page.id, other.id]);
  // The same order is what a snapshot and the saved state hold, and what "the next tab" walks.
  assert.deepEqual(state.snapshot().spaces[0]!.itemIds, [one.id, two.id, elsewhere.id, page.id, other.id]);
  state.activateItem(elsewhere.id);
  state.activateItemByOffset(1);
  assert.equal(state.getActiveSpace().activeItemId, page.id);
  // A page that is put between two projects does not stay there; one that is put into a project's folder does.
  state.moveItem(other.id, 1);
  assert.deepEqual(listed(), [one.id, two.id, elsewhere.id, other.id, page.id]);
  state.addToGroup(page.id, state.projectGroup('/work/atlas', 'atlas').id);
  assert.deepEqual(listed(), [one.id, two.id, page.id, elsewhere.id, other.id]);
  // A plain folder is no project: its tabs stay below with the pages.
  assert.ok(state.createGroup(other.id, 'Research'));
  assert.deepEqual(listed(), [one.id, two.id, page.id, elsewhere.id, other.id]);
  // Taken out of the project's folder, a tab is among the others again.
  state.removeFromGroup(page.id);
  assert.deepEqual(listed().slice(0, 3), [one.id, two.id, elsewhere.id]);
  assert.ok(listed().indexOf(page.id) > 2);
});

test('beside a project’s tabs too, what is pinned goes to the end of the pinned tabs, and no new tab comes between them', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const talk = state.createAgentItem({ threadId: 't1', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' }).id;
  state.addToGroup(talk, state.projectGroup('/work/atlas', 'atlas').id);
  const [a, b, c, d, e, f] = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => state.createWebItem(`https://${name}.example`).id) as [string, string, string, string, string, string];
  const order = (): string[] => state.snapshot().spaces.find((space) => space.id === home.id)!.itemIds;
  state.pinItem(a, true);
  state.pinItem(b, true);
  assert.deepEqual(order(), [talk, a, b, c, d, e, f]);
  // Dropped on the pin: the end too. A split pinned from its menu as well.
  state.dropMember('item', c, null, false, null, true);
  assert.deepEqual(order(), [talk, a, b, c, d, e, f]);
  const pair = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: e }, b: { kind: 'leaf', value: f } }, 'Pair')!;
  state.pinSplit(pair.id, true);
  assert.deepEqual(order(), [talk, a, b, c, e, f, d]);
  // A tab opened from a pinned one stands under the pinned ones, first among the others.
  state.activateItem(a);
  const fresh = state.createWebItem('https://fresh.example').id;
  assert.deepEqual(order(), [talk, a, b, c, e, f, fresh, d]);
  // Unpinned, a tab is the first of the others.
  state.pinItem(b, false);
  assert.deepEqual(order(), [talk, a, c, e, f, b, fresh, d]);
  // Moved in from another space it joins the pinned ones, which is where Next Tab and the numbers find it.
  const work = state.createSpace('Work');
  const g = state.createWebItem('https://g.example').id;
  state.pinItem(g, true);
  state.moveItemToSpace(g, home.id);
  assert.deepEqual(order(), [talk, a, c, e, f, g, b, fresh, d]);
  assert.equal(work.itemIds.length, 0);
});

test('what is pinned stands together before the others after every change, as the list draws it and Next Tab walks it', () => {
  const state = AppState.createDefault();
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => state.createWebItem(`https://${name}.example/`).id) as [string, string, string, string];
  const listed = (): string[] => state.orderSeen().list;
  state.pinItem(a, true);
  state.pinItem(b, true);
  // Closed as the second of two pinned, and back when the first is pinned no more: it stands before it.
  state.closeItem(b);
  state.pinItem(a, false);
  const back = state.reopenClosed()!.id;
  assert.deepEqual(listed(), [back, a, c, d]);
  state.activateItem(back);
  state.activateItemByOffset(1);
  assert.equal(state.getActiveSpace().activeItemId, a);
  // Put before the pinned one by its place in the list alone: still after it.
  state.moveItem(d, 0);
  assert.deepEqual(listed(), [back, d, a, c]);
});

test('a tab pinned out of a folder is no longer the folder’s: closing or moving the folder leaves it where it is seen', () => {
  const state = AppState.createDefault();
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((name) => state.createWebItem(`https://${name}.example/`).id) as [string, string, string, string, string];
  const folder = state.createEmptyGroup('Reading');
  const pair = state.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: d }, b: { kind: 'leaf', value: e } }, 'Pair')!;
  for (const id of [a, b, pair.id]) state.addToGroup(id, folder.id);
  const old = JSON.parse(JSON.stringify(state.serialize())) as ReturnType<AppState['serialize']>;
  state.pinItem(a, true);
  state.pinSplit(pair.id, true);
  assert.deepEqual(state.orderSeen().list, [a, d, e, b, c]);
  assert.deepEqual([state.groupItemIds(folder.id), state.folderOf(a), state.folderOf(d)], [[b], null, null]);
  // Into a folder both go unpinned, a quick chat as well; a project's conversation keeps its pin in its project's folder.
  for (const id of [a, pair.id]) state.addToGroup(id, folder.id);
  state.snapshot();
  assert.deepEqual([state.isPinned(a), state.isPinned(d), state.groupItemIds(folder.id)], [false, false, [b, a, d, e]]);
  const chat = state.createAgentItem({ threadId: 'chat', title: 'Chat', presetId: 'claude', cwd: '/q', quick: true }).id;
  state.pinItem(chat, true);
  state.addToGroup(chat, folder.id);
  assert.deepEqual([state.isPinned(chat), state.folderOf(chat), state.listPinboard().length], [false, folder.id, 0]);
  const talk = state.createAgentItem({ threadId: 'talk', title: 'Talk', presetId: 'claude', cwd: '/work/atlas' }).id;
  state.pinItem(talk, true);
  state.addToGroup(talk, state.projectGroup('/work/atlas', 'atlas').id);
  assert.deepEqual([state.orderSeen().list[0], state.isPinned(talk), state.folderOf(talk) !== null], [talk, true, true]);
  // A file of a version that kept both: the pin is what the list showed.
  (old.items[a] as WebItem).pinned = true;
  const read = AppState.fromPersisted(old)!;
  assert.equal(a in read.snapshot().spaces[0]!.groupOf, false);
  assert.deepEqual([read.isPinned(a), read.groupItemIds(folder.id)], [true, [b, d, e]]);
});

test('a split made by a drop or by ⌘\\ stays in the folder of its tabs, leaves the split in front whole, and unpins its tabs', () => {
  const state = AppState.createDefault();
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  const d = state.createWebItem('https://d.example');
  const folder = state.createEmptyGroup('atlas');
  state.addToGroup(c.id, folder.id);
  state.addToGroup(d.id, folder.id);
  assert.equal(state.setLayout('columns', [a.id, b.id]), true);
  const front = state.getActiveSpace().splits[0]!;
  // d dropped onto c while a | b is in front (the sidebar's drop: two columns of the two tabs).
  assert.equal(state.setLayout('columns', [c.id, d.id]), true);
  let space = state.getActiveSpace();
  assert.deepEqual(space.splits.find((s) => s.id === front.id)?.itemIds, [a.id, b.id], 'the split in front is left whole');
  const made = space.splits.find((s) => s.itemIds.includes(c.id))!;
  assert.notEqual(made.id, front.id);
  assert.equal(state.folderOf(c.id), folder.id, 'the new split stands in the folder of its tabs');
  assert.equal(state.folderOf(d.id), folder.id);
  // ⌘\ on a tab of the folder that is in no split: the new split is the folder's too.
  const e = state.createWebItem('https://e.example');
  state.addToGroup(e.id, folder.id);
  const f = state.createWebItem('https://f.example');
  state.addToGroup(f.id, folder.id);
  state.activateItem(e.id);
  assert.equal(state.setLayout('columns', [e.id, f.id]), true);
  assert.equal(state.folderOf(e.id), folder.id);
  // A pinned tab that joins a split is no longer pinned (as when it is added to a split by its header).
  const g = state.createWebItem('https://g.example');
  const h = state.createWebItem('https://h.example');
  state.pinItem(g.id, true);
  assert.equal(state.setLayout('columns', [g.id, h.id]), true);
  space = state.getActiveSpace();
  assert.ok(space.splits.some((s) => s.itemIds.includes(g.id)));
  assert.equal(state.getItem(g.id)?.pinned, false);
});

test('a project tab, split or folder moved to another space joins that space’s folder of the same project; a saved project folder keeps its project', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const atlas = state.projectGroup('/work/atlas', 'atlas');
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  const c = state.createWebItem('https://c.example');
  for (const item of [a, b, c]) state.addToGroup(item.id, atlas.id);
  // Saved as a favorite, the folder keeps its project (and so opens as the project again).
  assert.equal(state.savedFolderOf(atlas.id)?.root, '/work/atlas');
  const other = state.createSpace('Other');
  state.activateSpace(home.id);
  // A tab moved: it lands in the other space's folder of atlas, made for it.
  assert.equal(state.moveItemToSpace(a.id, other.id), true);
  const there = state.getSpace(other.id)!;
  const atlasThere = there.groups.find((g) => g.root === '/work/atlas');
  assert.ok(atlasThere, 'the other space has a folder of atlas');
  assert.equal(state.folderOf(a.id), atlasThere.id);
  // A split of the project moved: it joins the same folder.
  state.activateSpace(home.id);
  assert.equal(state.setLayout('columns', [b.id, c.id]), true);
  const split = state.getSpace(home.id)!.splits.find((s) => s.itemIds.includes(b.id))!;
  assert.equal(state.moveSplitToSpace(split.id, other.id), true);
  assert.equal(state.folderOf(b.id), atlasThere.id);
  // The folder itself moved where the project has a folder already: one folder, holding everything.
  state.activateSpace(home.id);
  const d = state.createWebItem('https://d.example');
  state.addToGroup(d.id, atlas.id);
  assert.equal(state.moveGroupToSpace(atlas.id, other.id), true);
  const folders = state.getSpace(other.id)!.groups.filter((g) => g.root === '/work/atlas');
  assert.equal(folders.length, 1);
  assert.equal(state.folderOf(d.id), folders[0]!.id);
});

test('the folder of quick chats is named as the user calls them; an older one named after its folder on disk takes that name, one the user named keeps its own', () => {
  const state = AppState.createDefault();
  const older = state.projectGroup('/home/me/.mozel/scratch', 'scratch');
  assert.equal(older.name, 'scratch');
  state.setQuickRoot('/home/me/.mozel/scratch');
  assert.equal(state.snapshot().spaces[0]!.groups.find((group) => group.id === older.id)?.name, QUICK_CHATS);
  // Made from now on, it is named so at once; a project's folder keeps its name.
  const other = AppState.createDefault();
  other.setQuickRoot('/home/me/.mozel/scratch');
  assert.equal(other.projectGroup('/home/me/.mozel/scratch', 'scratch').name, 'Quick chats');
  assert.equal(other.projectGroup('/home/me/atlas', 'atlas').name, 'atlas');
  // Named by the user, it stays theirs.
  const named = AppState.createDefault();
  const mine = named.projectGroup('/home/me/.mozel/scratch', 'scratch');
  named.renameGroup(mine.id, 'Sketches');
  named.setQuickRoot('/home/me/.mozel/scratch');
  assert.equal(named.snapshot().spaces[0]!.groups.find((group) => group.id === mine.id)?.name, 'Sketches');
});

test('a project archived in Mozel’s own mark: its folder and tabs stay, the mark is kept across a restart, and Unarchive takes it off', async () => {
  const state = AppState.createDefault();
  const group = state.projectGroup('/work/atlas', 'atlas');
  const page = state.createWebItem('https://a.example');
  state.addToGroup(page.id, group.id);
  await tick();
  let changes = 0;
  state.on('change', () => (changes += 1));
  assert.equal(state.archiveProject('/work/atlas', ' Atlas ', 1_000), true);
  await tick();
  assert.equal(changes, 1);
  // Twice is once: the first time stands.
  assert.equal(state.archiveProject('/work/atlas', 'again', 2_000), false);
  assert.equal(state.isProjectArchived('/work/atlas'), true);
  assert.deepEqual(state.listArchivedProjects(), [{ root: '/work/atlas', name: 'Atlas', archivedAt: 1_000 }]);
  assert.deepEqual(state.snapshot().archivedProjects, [{ root: '/work/atlas', name: 'Atlas', archivedAt: 1_000 }]);
  // Nothing was closed or moved: the folder and its tab are where they were.
  assert.equal(state.hasProjectFolder('/work/atlas'), true);
  assert.equal(state.folderOf(page.id), group.id);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.deepEqual(restored.listArchivedProjects(), [{ root: '/work/atlas', name: 'Atlas', archivedAt: 1_000 }]);
  assert.equal(restored.hasProjectFolder('/work/atlas'), true);
  assert.equal(restored.unarchiveProject('/work/atlas'), true);
  assert.equal(restored.unarchiveProject('/work/atlas'), false);
  assert.equal(restored.isProjectArchived('/work/atlas'), false);
  assert.deepEqual(restored.serialize().archivedProjects, []);
});

test('archived projects read back from a file: what is not a project is dropped, a name missing is the folder’s, the newest first', () => {
  const base = AppState.createDefault().serialize();
  const raw = { ...base, archivedProjects: [{ root: '/a/old', name: 'Old', archivedAt: 5 }, { root: '/b/nameless', archivedAt: 9 }, { root: '' }, { name: 'no root' }, 'junk', { root: 42 }] };
  const restored = AppState.fromPersisted(raw)!;
  assert.deepEqual(restored.listArchivedProjects(), [
    { root: '/b/nameless', name: 'nameless', archivedAt: 9 },
    { root: '/a/old', name: 'Old', archivedAt: 5 },
  ]);
  // A file without them has none.
  const before: Record<string, unknown> = { ...base };
  delete before['archivedProjects'];
  assert.deepEqual(AppState.fromPersisted(before)!.listArchivedProjects(), []);
});

test('a tab that shows what a page made is not written down, nor brought back once it is closed: it cannot be loaded again', () => {
  const state = AppState.createDefault();
  const shop = state.createWebItem('https://shop.example/orders');
  const made = state.createWebItem('');
  state.updateItem<WebItem>(made.id, { url: 'blob:https://shop.example/0b9f0a5e', title: 'Invoice' });
  const kept = state.serialize();
  assert.deepEqual(Object.keys(kept.items), [shop.id]);
  assert.deepEqual(kept.spaces[0]!.itemIds, [shop.id]);
  assert.equal(kept.spaces[0]!.activeItemId, shop.id);
  state.closeItem(made.id);
  assert.equal(state.reopenClosed(), null);
  state.closeItem(shop.id);
  assert.notEqual(state.reopenClosed(), null);
});
