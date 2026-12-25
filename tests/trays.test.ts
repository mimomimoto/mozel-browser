// The projects' trays on the left: one a project in each space, known by the project's root and
// kept across a restart; which project a conversation's page goes to; which trays the list shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { traysShown, trayRootOf } from '../src/shared/trays.ts';

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));

test('a project has one tray a space: found again by its root, its name following the project, kept by a restart', async () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const work = state.createSpace('Work');
  const atlas = state.trayFor('/work/atlas', 'atlas', home.id);
  assert.equal(atlas.root, null, 'a tray is not a project folder: it stands on the left');
  assert.equal(atlas.tray, '/work/atlas');
  assert.equal(state.trayFor('/work/atlas', 'atlas', home.id).id, atlas.id, 'the same tray again, not a second');
  // Renamed with its project.
  assert.equal(state.trayFor('/work/atlas', 'Atlas 2', home.id).name, 'Atlas 2');
  // Another space has its own.
  const there = state.trayFor('/work/atlas', 'Atlas 2', work.id);
  assert.notEqual(there.id, atlas.id);
  assert.deepEqual(state.getSpace(work.id)!.groups.map((group) => group.tray), ['/work/atlas']);
  // Another project: another tray.
  assert.notEqual(state.trayFor('/work/beacon', 'beacon', home.id).id, atlas.id);
  // A plain folder with the project's name is not its tray (a tray is known by its project's root, not by its name).
  const page = state.createWebItem('https://made.example', { spaceId: home.id });
  const plain = state.createGroup(page.id, 'atlas')!;
  assert.notEqual(state.trayFor('/work/atlas', 'atlas', home.id).id, plain.id);
  const kept = state.createWebItem('https://kept.example', { spaceId: home.id });
  state.addToGroup(kept.id, atlas.id);
  await tick();
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.ok(restored);
  const back = restored.getSpace(home.id)!.groups.find((group) => group.id === atlas.id);
  assert.equal(back?.tray, '/work/atlas');
  assert.equal(back?.root, null);
  assert.equal(restored.folderOf(kept.id), atlas.id);
  assert.equal(restored.trayFor('/work/atlas', 'atlas', home.id).id, atlas.id);
});

test('a file that names a tray on a project folder, or a relative path, keeps no tray', () => {
  const state = AppState.createDefault();
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ groups: unknown[] }> };
  saved.spaces[0]!.groups = [
    { id: 'g-proj', name: 'atlas', collapsed: false, favoriteId: null, root: '/work/atlas', tray: '/work/atlas' },
    { id: 'g-rel', name: 'x', collapsed: false, favoriteId: null, root: null, tray: 'work/x' },
    { id: 'g-ok', name: 'beacon', collapsed: false, favoriteId: null, root: null, tray: '/work/beacon' },
  ];
  const restored = AppState.fromPersisted(saved);
  assert.deepEqual(restored?.getActiveSpace().groups.map((group) => [group.id, group.tray ?? null]), [['g-proj', null], ['g-rel', null], ['g-ok', '/work/beacon']]);
});

test('a page of a conversation goes to the project its host names, else its row’s project, else its folder’s; none: no tray', () => {
  assert.equal(trayRootOf({ hostProject: '/a', rowFolder: '/b', cwdProject: '/c' }), '/a');
  assert.equal(trayRootOf({ hostProject: null, rowFolder: '/b', cwdProject: '/c' }), '/b');
  assert.equal(trayRootOf({ hostProject: null, rowFolder: null, cwdProject: '/c' }), '/c');
  assert.equal(trayRootOf({ hostProject: null, rowFolder: null, cwdProject: null }), null);
});

test('the list shows the trays that hold something in the projects’ order; the empty ones on a press; a filter hides them', () => {
  const projects = [
    { root: '/a', name: 'alpha' },
    { root: '/b', name: 'beta' },
    { root: '/c', name: 'gamma' },
  ];
  const held = new Map([
    ['/c', { name: 'gamma', count: 2 }],
    ['/a', { name: 'alpha', count: 1 }],
    // A tray whose project left the list still holds a page: it stays in sight, after the projects.
    ['/gone', { name: 'old project', count: 1 }],
    ['/b', { name: 'beta', count: 0 }],
  ]);
  const calm = traysShown(projects, held, { all: false, filtering: false });
  assert.deepEqual(calm.rows.map((row) => [row.root, row.name, row.held]), [['/a', 'alpha', 1], ['/c', 'gamma', 2], ['/gone', 'old project', 1]]);
  assert.equal(calm.empty, 1);
  const all = traysShown(projects, held, { all: true, filtering: false });
  assert.deepEqual(all.rows.map((row) => row.root), ['/a', '/b', '/c', '/gone']);
  const found = traysShown(projects, held, { all: true, filtering: true });
  assert.deepEqual(found.rows.map((row) => row.root), ['/a', '/c', '/gone']);
  assert.equal(found.empty, 0);
  assert.deepEqual(traysShown([], new Map(), { all: false, filtering: false }), { rows: [], empty: 0 });
});

test('a tray moved to a space that has one for its project joins it: every page stands in one tray, each under its day', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const DAY = 86_400_000;
  const into = (name: string, spaceId: string): string => {
    const page = state.createWebItem(`https://${name}.example/`, { spaceId });
    state.addToGroup(page.id, state.trayFor('/work/atlas', 'atlas', spaceId).id);
    return page.id;
  };
  const one = into('one', home.id);
  const moving = state.trayFor('/work/atlas', 'atlas', home.id);
  moving.landed = { [one]: Date.now() - 3 * DAY };
  const work = state.createSpace('Work');
  const two = into('two', work.id);
  const own = state.trayFor('/work/atlas', 'atlas', work.id);
  assert.equal(state.moveGroupToSpace(moving.id, work.id), true);
  const seen = state.snapshot().spaces.find((space) => space.id === work.id)!;
  assert.deepEqual(seen.groups.filter((group) => group.tray === '/work/atlas').map((group) => group.id), [own.id]);
  assert.deepEqual([seen.groupOf[one], seen.groupOf[two]], [own.id, own.id]);
  assert.equal(seen.groups.find((group) => group.id === own.id)!.landed![one], moving.landed[one], 'it landed when it landed');
  // A file that holds two of them: they are one again when it is read.
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ id: string; groups: Array<Record<string, unknown>>; groupOf: Record<string, string> }> };
  const file = saved.spaces.find((space) => space.id === work.id)!;
  file.groups.push({ id: 'second', name: 'atlas', collapsed: false, favoriteId: null, root: null, tray: '/work/atlas', landed: {} });
  file.groupOf[one] = 'second';
  const read = AppState.fromPersisted(saved)!.snapshot().spaces.find((space) => space.id === work.id)!;
  assert.equal(read.groups.filter((group) => group.tray === '/work/atlas').length, 1);
  assert.deepEqual([read.groupOf[one], read.groupOf[two]], [own.id, own.id]);
});
