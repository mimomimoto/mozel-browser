import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { OTHER_WINDOW_REFUSAL, refusal, spacesNamed, windowTitle, type SpaceLookup } from '../src/shared/window-spaces.ts';

// A window shows one space, a space is shown in one window at most.

/** A state with one window open on its first space, like the app at start. */
function opened(): AppState {
  const state = AppState.createDefault();
  state.openWindow('w1', { spaceId: state.getActiveSpace().id });
  return state;
}

test('a second window opens on a new space of its own and is the one in use; the first keeps its space', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const made = state.openWindow('w2', { made: true });
  assert.notEqual(made.id, home);
  assert.equal(state.spaceShownIn('w1'), home);
  assert.equal(state.spaceShownIn('w2'), made.id);
  assert.equal(state.windowHere(), 'w2');
  assert.equal(state.getActiveSpace().id, made.id);
  // Each window's page sees its own space as the active one, and the other's as shown elsewhere.
  assert.equal(state.snapshotFor('w1').activeSpaceId, home);
  assert.equal(state.snapshotFor('w2').activeSpaceId, made.id);
  assert.deepEqual(state.snapshotFor('w1').elsewhere, [made.id]);
});

test('no space is shown in two windows: choosing the other window’s space raises that window instead', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const made = state.openWindow('w2', { made: true });
  const raised: string[] = [];
  state.on('raise', (key: string) => raised.push(key));
  state.useWindow('w2');
  assert.equal(state.activateSpace(home), true);
  assert.deepEqual(raised, ['w1']);
  assert.equal(state.spaceShownIn('w2'), made.id, 'window 2 keeps its space');
  assert.equal(state.spaceShownIn('w1'), home);
  assert.equal(state.windowHere(), 'w1', 'the raised window is the one in use');
  // A tab of the other window's space: the same.
  state.useWindow('w1');
  const tab = state.createWebItem('https://a.example');
  state.useWindow('w2');
  state.activateItem(tab.id);
  assert.deepEqual(raised, ['w1', 'w1']);
  assert.equal(state.spaceShownIn('w2'), made.id);
  // A space no window shows is shown where it is chosen.
  state.useWindow('w2');
  const free = state.createSpace('Free');
  assert.equal(state.spaceShownIn('w2'), free.id);
  for (const space of state.listSpaces()) assert.ok(['w1', 'w2'].filter((key) => state.spaceShownIn(key) === space.id).length <= 1);
});

test('Next Space passes over the spaces other windows show', () => {
  const state = opened();
  const a = state.spaceShownIn('w1')!;
  const b = state.createSpace('B').id;
  const c = state.createSpace('C').id;
  state.activateSpace(a);
  state.openWindow('w2', { spaceId: b });
  state.useWindow('w1');
  state.activateSpaceByOffset(1);
  assert.equal(state.spaceShownIn('w1'), c, 'B is window 2’s, so the next is C');
  state.activateSpaceByOffset(1);
  assert.equal(state.spaceShownIn('w1'), a);
  assert.equal(state.spaceShownIn('w2'), b);
});

test('a window that made its space takes it along when it holds no tab, and leaves it when it does', () => {
  const state = opened();
  const empty = state.openWindow('w2', { made: true });
  assert.deepEqual(state.closeWindow('w2'), { spaceId: empty.id, remove: true });
  const used = state.openWindow('w3', { made: true });
  state.createWebItem('https://kept.example');
  assert.deepEqual(state.closeWindow('w3'), { spaceId: used.id, remove: false });
  // A space the user made and showed in a window is never taken by that window's close.
  const home = state.spaceShownIn('w1')!;
  const own = state.createSpace('Mine');
  state.activateSpace(home);
  state.openWindow('w4', { spaceId: own.id });
  assert.deepEqual(state.closeWindow('w4'), { spaceId: own.id, remove: false });
  // The space that stayed can be shown from any window.
  state.useWindow('w1');
  state.activateSpace(used.id);
  assert.equal(state.spaceShownIn('w1'), used.id);
});

test('a private window has a private space of its own that always goes with it, and is never written to disk', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const secret = state.openWindow('w2', { private: true });
  assert.equal(secret.private, true);
  state.createWebItem('https://private.example');
  state.createTerminalItem({ sessionId: 's1', title: 'zsh', presetId: 'shell', cwd: '/' });
  const disk = state.serialize();
  assert.ok(!disk.spaces.some((space) => space.id === secret.id), 'no private window’s space on disk');
  assert.ok(!Object.values(disk.items).some((item) => item.kind === 'terminal' && item.title === 'zsh'), 'nor anything in it');
  assert.ok(!(disk.windows ?? []).some((window) => window.spaceId === secret.id), 'nor the window');
  assert.notEqual(disk.activeSpaceId, secret.id);
  assert.deepEqual(state.closeWindow('w2'), { spaceId: secret.id, remove: true });
  state.removeSpace(secret.id, true);
  assert.equal(state.getSpace(secret.id), undefined);
  assert.equal(state.spaceShownIn('w1'), home);
});

test('what a private window kept is on disk where closing it would put it: with the space beside, not in every space', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const work = state.createSpace('Work').id;
  state.addBookmark('https://own.example', 'Own');
  state.activateSpace(home);
  state.openWindow('w2', { private: true });
  const favorite = state.addFavorite('https://f.example', 'F');
  state.addBookmark('https://b.example', 'B', null, 'Papers');
  const back = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  const kept = (one: AppState): unknown => [one.allFavorites().map((f) => [f.title, f.spaceId]), one.listBookmarks(work).map((b) => [b.title, b.folder]), one.listBookmarks(home).length];
  assert.deepEqual(kept(back), [[['F', work]], [['Own', null], ['B', 'Private/Papers']], 0]);
  // Writing it down moved nothing here: the window goes on with its own.
  assert.deepEqual(state.listFavorites().map((f) => f.id), [favorite.id]);
  assert.deepEqual(state.listBookmarks().map((b) => b.folder), ['Papers']);
  assert.deepEqual(state.listBookmarks(work).map((b) => b.title), ['Own']);
  const { spaceId } = state.closeWindow('w2');
  state.removeSpace(spaceId!, true);
  assert.deepEqual(kept(state), kept(back));
});

test('a removed space’s favorites and bookmarks never go to a private window’s space, and the last other space stays', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const work = state.createSpace('Work').id;
  state.addFavorite('https://f.example', 'F');
  state.addBookmark('https://b.example', 'B', null, 'Papers');
  // (The private window's space stands after it in the strip.)
  const secret = state.openWindow('w2', { private: true }).id;
  state.useWindow('w1');
  assert.equal(state.heirOf(work)?.id, home);
  state.removeSpace(work);
  assert.deepEqual([state.allFavorites().map((f) => f.spaceId), state.listBookmarks(home).map((b) => b.folder), state.spaceShownIn('w1')], [[home], ['Work/Papers'], home]);
  // The only space there is beside a private window's is the last one: it is not removed.
  assert.equal(state.heirOf(home), undefined);
  assert.deepEqual(state.removeSpace(home), []);
  assert.ok(state.getSpace(home));
  assert.equal(state.heirOf(secret)?.id, home);
});

test('a private window that went to another space takes its own along when it closes, and is never written to disk', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const other = state.addSpace('Other').id;
  const secret = state.openWindow('w2', { private: true });
  state.createWebItem('https://private.example');
  state.activateSpace(other);
  assert.equal(state.spaceShownIn('w2'), other);
  assert.equal(state.privateSpaceOf('w2'), secret.id);
  assert.equal(state.privateSpaceOf('w1'), null);
  assert.deepEqual((state.serialize().windows ?? []).map((window) => window.spaceId), [home], 'the private window is not in the file, whatever it shows');
  // Its own space is free now, but not for an ordinary window to open on.
  const plain = state.openWindow('w3');
  assert.notEqual(plain.id, secret.id);
  assert.deepEqual(state.closeWindow('w3'), { spaceId: plain.id, remove: false });
  assert.deepEqual(state.closeWindow('w2'), { spaceId: secret.id, remove: true });
  state.removeSpace(secret.id, true);
  assert.ok(!state.listSpaces().some((space) => space.private));
  assert.equal(state.openWindow('w4').id, other, 'the space it showed last is an ordinary one, and stays');
});

test('a private window alone with its space: the space still goes, and a new one takes its place', () => {
  const state = new AppState();
  state.openWindow('w1', { private: true });
  assert.equal(state.listSpaces().length, 1);
  const secret = state.spaceShownIn('w1')!;
  state.closeWindow('w1');
  state.removeSpace(secret, true);
  assert.equal(state.listSpaces().length, 1);
  assert.notEqual(state.listSpaces()[0]!.id, secret);
});

test('a page from outside goes to an ordinary space, also with a private one in front', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  assert.equal(state.spaceForOutside().id, home);
  state.addSpace('Not shown');
  const secret = state.openWindow('w2', { private: true });
  assert.equal(state.getActiveSpace().id, secret.id);
  assert.equal(state.spaceForOutside().id, home, 'the one an ordinary window shows');
  // Only private windows open, and no ordinary space at all: one is made, and nothing of the private window changes.
  const alone = new AppState();
  const own = alone.openWindow('w1', { private: true });
  assert.equal(alone.spaceForOutside().private, false);
  assert.equal(alone.spaceShownIn('w1'), own.id);
});

test('a project’s tab pressed in a private window is shown in its own space: it does not become private, nor go with the window', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const work = state.createSpace('Work').id;
  const project = state.projectGroup('/tmp/project', 'project');
  const tab = state.createWebItem('https://project.example');
  assert.equal(state.addToGroup(tab.id, project.id), true);
  state.activateSpace(home);
  const secret = state.openWindow('w2', { private: true });
  state.showHere(tab.id);
  assert.equal(state.spaceOfItem(tab.id)?.id, work);
  assert.equal(state.spaceShownIn('w2'), work, 'the window went there');
  state.activateSpace(secret.id);
  state.openProjectPage(project.id, 'home', null, secret.id);
  assert.equal(state.getSpace(secret.id)?.itemIds.length, 0);
  assert.deepEqual(state.closeWindow('w2'), { spaceId: secret.id, remove: true });
  state.removeSpace(secret.id, true);
  assert.ok(state.getItem(tab.id));
  // From one ordinary space to another it comes along, as before.
  state.useWindow('w1');
  state.activateSpace(home);
  state.showHere(tab.id);
  assert.equal(state.spaceOfItem(tab.id)?.id, home);
});

test('a tab whose space is gone comes back in an ordinary space, not in the private window in front', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  // New Window's own space goes with the window once it holds no tab.
  const made = state.openWindow('w2', { made: true });
  const closed = state.createWebItem('https://closed.example');
  const old = state.createWebItem('https://archived.example');
  state.createWebItem('https://front.example');
  const [archived] = state.archivePages([old.id]);
  for (const itemId of [...state.getSpace(made.id)!.itemIds]) if (itemId !== closed.id) state.closeItem(itemId);
  state.closeItem(closed.id);
  assert.deepEqual(state.closeWindow('w2'), { spaceId: made.id, remove: true });
  state.removeSpace(made.id, true);
  const secret = state.openWindow('w3', { private: true });
  const back = state.restoreArchived(archived!.id)!;
  assert.equal(state.spaceOfItem(back.id)?.id, home);
  state.useWindow('w3');
  assert.equal(state.getActiveSpace().id, secret.id);
  const again = state.reopenClosed()!;
  assert.equal(again.kind === 'web' && again.url, 'https://closed.example');
  assert.equal(state.spaceOfItem(again.id)?.id, home);
  assert.equal(state.windowHere(), 'w1', 'its window comes forward');
});

test('a removed space leaves its bookmarks and favorites to an ordinary space, not to a private window’s beside it', () => {
  const state = opened();
  const home = state.spaceShownIn('w1')!;
  const work = state.createSpace('Work').id;
  state.addBookmark('https://work.example', 'Work page');
  state.addFavorite('https://work.example', 'Work page');
  state.activateSpace(home);
  const secret = state.openWindow('w2', { private: true });
  assert.equal(state.heirOf(work)?.id, home, 'the one the question names');
  state.removeSpace(work);
  assert.deepEqual(state.listBookmarks(secret.id), []);
  assert.deepEqual(state.listBookmarks(home).map((bookmark) => [bookmark.title, bookmark.folder]), [['Work page', 'Work']]);
  assert.deepEqual(state.allFavorites().map((favorite) => favorite.spaceId), [home]);
});

test('a removed space gives each window that showed it a space no other window shows', () => {
  const state = opened();
  const a = state.spaceShownIn('w1')!;
  const b = state.createSpace('B').id;
  state.activateSpace(a);
  state.openWindow('w2', { spaceId: b });
  state.removeSpace(a);
  const shown = state.spaceShownIn('w1')!;
  assert.notEqual(shown, a);
  assert.notEqual(shown, b, 'not the space window 2 shows');
  assert.equal(state.spaceShownIn('w2'), b);
});

test('restore: the windows come back in order with their spaces and bounds; a private one never does', () => {
  const state = opened();
  state.setWindowBounds('w1', { x: 10, y: 20, width: 900, height: 700 });
  const made = state.openWindow('w2', { made: true });
  state.createWebItem('https://two.example');
  state.setWindowBounds('w2', { x: 300, y: 200, width: 1000, height: 800 });
  state.openWindow('w3', { private: true });
  state.setWindowBounds('w3', { x: 1, y: 1, width: 800, height: 600 });
  const disk = JSON.parse(JSON.stringify(state.serialize())) as unknown;
  const back = AppState.fromPersisted(disk)!;
  const windows = back.takeWindowsToRestore();
  assert.deepEqual(windows, [
    { spaceId: state.spaceShownIn('w1')!, bounds: { x: 10, y: 20, width: 900, height: 700 }, made: false },
    { spaceId: made.id, bounds: { x: 300, y: 200, width: 1000, height: 800 }, made: true },
  ]);
  assert.deepEqual(back.takeWindowsToRestore(), [], 'taken once');
  // Opened again, the window that had made its space still takes it along once it is empty.
  back.openWindow('w1', { spaceId: windows[0]!.spaceId, madeHere: windows[0]!.made });
  back.openWindow('w2', { spaceId: windows[1]!.spaceId, madeHere: windows[1]!.made });
  assert.equal(back.spaceShownIn('w2'), made.id);
  for (const itemId of [...back.getSpace(made.id)!.itemIds]) back.closeItem(itemId);
  assert.deepEqual(back.closeWindow('w2'), { spaceId: made.id, remove: true });
  assert.deepEqual(back.closeWindow('w1'), { spaceId: windows[0]!.spaceId, remove: false });
});

test('restore reads windows as data: unknown spaces, doubles and silly bounds are left out', () => {
  const state = opened();
  const disk = state.serialize() as unknown as Record<string, unknown>;
  const spaceId = state.spaceShownIn('w1')!;
  disk['windows'] = [
    { spaceId, bounds: { x: 0, y: 0, width: 50, height: 9e9 }, made: 'yes' },
    { spaceId, bounds: null, made: false },
    { spaceId: 'gone', bounds: null, made: false },
    'nonsense',
  ];
  const back = AppState.fromPersisted(disk)!;
  assert.deepEqual(back.takeWindowsToRestore(), [{ spaceId, bounds: null, made: false }]);
});

test('the stage of each window keeps its own size', () => {
  const state = opened();
  state.setStageBox(800, 600);
  state.openWindow('w2', { made: true });
  state.setStageBox(400, 300);
  state.useWindow('w1');
  // (The stage's size is private; a split made in each window is laid out in its own box: two columns of equal width.)
  const a = state.createWebItem('https://a.example');
  const b = state.createWebItem('https://b.example');
  assert.ok(state.setLayout('columns', [a.id, b.id]));
  assert.equal(state.getActiveSpace().layout?.itemIds.length, 2);
});

// ----- what a window's page may ask for (the IPC router's rule) -----

function lookup(own: string | null, shownElsewhere: string[]): SpaceLookup {
  const spaces: Record<string, string> = { tabA: 'A', tabB: 'B', tabC: 'C' };
  return {
    own,
    spaceOfItem: (itemId) => spaces[itemId] ?? null,
    spaceOfSplit: (splitId) => (splitId === 'splitB' ? 'B' : null),
    spaceOfGroup: (groupId) => (groupId === 'folderB' ? 'B' : null),
    shownElsewhere: (spaceId) => shownElsewhere.includes(spaceId),
  };
}

test('a window’s page may not act on what another window shows', () => {
  const look = lookup('A', ['B']);
  assert.equal(refusal('item:close', { itemId: 'tabA' }, look), null);
  assert.equal(refusal('item:close', { itemId: 'tabB' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('nav:reload', { itemId: 'tabB' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('layout:set', { kind: 'columns', itemIds: ['tabA', 'tabB'] }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('split:close', { splitId: 'splitB' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('group:close', { groupId: 'folderB' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('space:remove', { spaceId: 'B' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('space:rename', { spaceId: 'B', name: 'x' }, look), OTHER_WINDOW_REFUSAL);
  assert.equal(refusal('pages:close-ordinary', { spaceId: 'B', itemIds: ['tabB'] }, look), OTHER_WINDOW_REFUSAL);
  // What no window shows is the asking window's to take (it is shown there).
  assert.equal(refusal('item:close', { itemId: 'tabC' }, look), null);
  assert.equal(refusal('space:remove', { spaceId: 'C' }, look), null);
});

test('going there is not acting there: activating brings the other window forward; a space as a destination is fine', () => {
  const look = lookup('A', ['B']);
  assert.equal(refusal('item:activate', { itemId: 'tabB' }, look), null);
  assert.equal(refusal('space:activate', { spaceId: 'B' }, look), null);
  assert.equal(refusal('split:activate', { splitId: 'splitB' }, look), null);
  assert.equal(refusal('item:move-to-space', { itemId: 'tabA', spaceId: 'B' }, look), null);
  assert.equal(refusal('space:move', { spaceId: 'B', toIndex: 0 }, look), null);
  // But moving the other window's tab away is acting on it.
  assert.equal(refusal('item:move-to-space', { itemId: 'tabB', spaceId: 'A' }, look), OTHER_WINDOW_REFUSAL);
  assert.deepEqual(spacesNamed('item:move-to-space', { itemId: 'tabB', spaceId: 'C' }, look), ['B']);
});

test('a page that is no window’s (a side window, a stranger) is not judged here', () => {
  assert.equal(refusal('item:close', { itemId: 'tabB' }, lookup(null, ['B'])), null);
  assert.equal(refusal('item:close', 'not an object', lookup('A', ['B'])), null);
});

test('a window is named after its space, and a private one says so', () => {
  assert.equal(windowTitle({ name: 'Work', private: false }), 'Work');
  assert.equal(windowTitle({ name: 'Space 3', private: true }), 'Space 3 (Private)');
  assert.equal(windowTitle({ name: 'Private', private: true }), 'Private');
  assert.equal(windowTitle({ name: '  ', private: false }), 'Space');
  assert.equal(windowTitle(undefined), 'Mozel');
});
