// The folders the once-only tidy archives (shared/old-folders.ts): only what Mozel's retired engine
// left, never a folder with anything else in it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEngineLeftover, oldEngineFolders, type OldFolderItem, type OldFolderSpace } from '../src/shared/old-folders.ts';

const space = (groups: Array<[string, string | null]>, groupOf: Record<string, string>, extra: Partial<OldFolderSpace> = {}): OldFolderSpace => ({
  groups: groups.map(([id, root]) => ({ id, name: id, root })),
  groupOf,
  splits: [],
  itemIds: Object.keys(groupOf),
  ...extra,
});
const items: Record<string, OldFolderItem> = {
  e1: { kind: 'agent', threadId: 'th-0f3c9e2a' },
  e2: { kind: 'agent', threadId: 'th-77ab01c4' },
  h1: { kind: 'agent', threadId: 't3-6f1c2d3e-0000-4000-8000-000000000001' },
  q1: { kind: 'agent', threadId: 'th-quick-1', quick: true },
  w1: { kind: 'web' },
  t1: { kind: 'terminal' },
};
const itemOf = (id: string) => items[id];

test('an engine conversation is an agent tab whose thread is no host’s; a host’s and a quick chat are not', () => {
  assert.equal(isEngineLeftover(items['e1']!), true);
  assert.equal(isEngineLeftover(items['h1']!), false);
  assert.equal(isEngineLeftover(items['q1']!), false);
  assert.equal(isEngineLeftover(items['w1']!), false);
});

test('a folder of engine conversations alone is found; one with a page, a terminal, a host’s or a quick chat beside them is not', () => {
  const spaces = [space([['g-old', '/r/old'], ['g-web', '/r/web'], ['g-term', '/r/term'], ['g-host', '/r/host'], ['g-quick', '/r/quick'], ['g-plain', null]], { e1: 'g-old', e2: 'g-web', w1: 'g-web', t1: 'g-term', h1: 'g-host', q1: 'g-quick' })];
  assert.deepEqual(oldEngineFolders(spaces, itemOf), [{ root: '/r/old', name: 'g-old' }]);
});

test('an empty folder is found only with the engine’s task records for it and no other task of Mozel’s', () => {
  const spaces = [space([['g-a', '/r/a'], ['g-b', '/r/b'], ['g-c', '/r/c']], {})];
  const tasks = [
    { root: '/r/a', threadId: 'th-0f3c9e2a' },
    { root: '/r/b', threadId: 'th-77ab01c4' },
    { root: '/r/b', threadId: null },
  ];
  assert.deepEqual(oldEngineFolders(spaces, itemOf, tasks), [{ root: '/r/a', name: 'g-a' }]);
});

test('a folder in two spaces is found only when it holds nothing else in either; a tray never', () => {
  const one = space([['g-old', '/r/old']], { e1: 'g-old' });
  const other = space([['g-old2', '/r/old']], { w1: 'g-old2' });
  assert.deepEqual(oldEngineFolders([one, other], itemOf), []);
  const tray: OldFolderSpace = { groups: [{ id: 'g-tray', name: 'tray', root: '/r/t', tray: '/r/t' }], groupOf: { e1: 'g-tray' }, splits: [], itemIds: ['e1'] };
  assert.deepEqual(oldEngineFolders([tray], itemOf), []);
});
