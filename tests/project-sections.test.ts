import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choosableByItself, foldedUnder, markedIn, parseSectionKey, projectsByHost, sectionFor, sectionKey, shownSections } from '../src/shared/project-sections.ts';
import { HOST_IDS } from '../src/shared/agent-hosts.ts';
import { isHelperThread } from '../src/main/mozel-ai.ts';
import { AppState } from '../src/main/state.ts';

test('a section key names the host and the folder, and reads back', () => {
  assert.equal(sectionKey('/work/atlas', 't3'), 't3|/work/atlas');
  assert.equal(sectionKey('/work/atlas', null), '-|/work/atlas');
  assert.deepEqual(parseSectionKey('orca|/work/atlas', HOST_IDS), { root: '/work/atlas', section: 'orca' });
  assert.deepEqual(parseSectionKey('-|/work/atlas', HOST_IDS), { root: '/work/atlas', section: null });
  assert.equal(parseSectionKey('/work/atlas', HOST_IDS), null);
  assert.equal(parseSectionKey('zed|/work/atlas', HOST_IDS), null);
  assert.equal(parseSectionKey('t3|', HOST_IDS), null);
});

test('a project archived under one host stays under the other', () => {
  const marks = [{ root: '/work/atlas', hostId: 'orca' }];
  assert.equal(markedIn(marks, '/work/atlas', 'orca'), true);
  assert.equal(markedIn(marks, '/work/atlas', 't3'), false);
  assert.deepEqual(shownSections('/work/atlas', ['t3', 'orca'], marks), ['t3']);
  // Archived in both: it stands nowhere, and never falls back into Mozel's own section.
  assert.deepEqual(shownSections('/work/atlas', ['t3', 'orca'], [...marks, { root: '/work/atlas', hostId: 't3' }]), []);
  // No host knows it: Mozel's own section, out of it only by a mark there.
  assert.deepEqual(shownSections('/work/solo', [], marks), [null]);
  assert.deepEqual(shownSections('/work/solo', [], [{ root: '/work/solo', hostId: null }]), []);
  // A host's mark is not Mozel's own section's.
  assert.deepEqual(shownSections('/work/solo', [], [{ root: '/work/solo', hostId: 't3' }]), [null]);
});

test('a mark from before the sections holds in every section', () => {
  const marks = [{ root: '/work/atlas' }];
  assert.deepEqual(shownSections('/work/atlas', ['t3', 'orca'], marks), []);
  assert.deepEqual(shownSections('/work/atlas', [], marks), []);
});

test('a project folds in one host section, the others follow the folder', () => {
  const group = { collapsed: false, hostFolds: { orca: true } };
  assert.equal(foldedUnder(group, 'orca'), true);
  assert.equal(foldedUnder(group, 't3'), false);
  assert.equal(foldedUnder(group, null), false);
  assert.equal(foldedUnder({ collapsed: true }, 't3'), true);
});

test('the desk offers a folder of two hosts twice, each under its host’s name, and keeps the host chosen', () => {
  const hosts = [
    { hostId: 't3' as const, enabled: true, roots: ['/work/atlas'], titles: { '/work/atlas': 'Atlas (T3)' } },
    { hostId: 'orca' as const, enabled: true, roots: ['/work/atlas', '/work/aws'], titles: { '/work/aws': 'AWS_WORK' } },
  ];
  const choices = projectsByHost([{ root: '/work/atlas', name: 'atlas' }, { root: '/work/aws', name: 'aws' }, { root: '/work/solo', name: 'solo' }], hosts);
  assert.deepEqual(
    choices.map((one) => [one.root, one.hostId, one.name]),
    [
      ['/work/atlas', 't3', 'Atlas (T3)'],
      ['/work/atlas', 'orca', 'atlas'],
      ['/work/aws', 'orca', 'AWS_WORK'],
      ['/work/solo', null, 'solo'],
    ],
  );
  assert.equal(sectionFor(choices, '/work/aws', undefined), 'orca');
  assert.equal(sectionFor(choices, '/work/atlas', 'orca'), 'orca');
  assert.equal(sectionFor(choices, '/work/atlas', undefined), 't3');
  // A host that does not know the folder is not kept for it.
  assert.equal(sectionFor(choices, '/work/aws', 't3'), 'orca');
  assert.equal(sectionFor(choices, '/work/solo', 't3'), null);
  // A host that is off offers nothing.
  assert.deepEqual(projectsByHost([{ root: '/work/aws', name: 'aws' }], [{ ...hosts[1]!, enabled: false }]).map((one) => one.hostId), [null]);
});

test('Mozel’s helper asks are told apart by their tag or their title', () => {
  assert.equal(isHelperThread({ tags: ['mozel:helper'] }, 'Anything'), true);
  assert.equal(isHelperThread({ tags: [] }, 'Mozel asks: a title (login fix)'), true);
  assert.equal(isHelperThread(null, 'Mozel asks'), true);
  assert.equal(isHelperThread({ tags: [] }, 'Fix the login page'), false);
  assert.equal(isHelperThread(null, 'Mozel askslater'), false);
});

test('Mozel’s own archive mark is per section, and read back so', () => {
  const state = AppState.createDefault();
  assert.equal(state.archiveProject('/work/atlas', 'Atlas', 1_000, 'orca'), true);
  assert.equal(state.archiveProject('/work/atlas', 'Atlas', 2_000, 'orca'), false);
  assert.equal(state.isProjectArchived('/work/atlas', 'orca'), true);
  assert.equal(state.isProjectArchived('/work/atlas', 't3'), false);
  assert.equal(state.archiveProject('/work/atlas', 'Atlas', 3_000, null), true);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.deepEqual(
    restored.listArchivedProjects().map((one) => [one.root, one.hostId]),
    [
      ['/work/atlas', null],
      ['/work/atlas', 'orca'],
    ],
  );
  assert.equal(restored.unarchiveProject('/work/atlas', 't3'), false);
  assert.equal(restored.unarchiveProject('/work/atlas', 'orca'), true);
  assert.equal(restored.isProjectArchived('/work/atlas', 'orca'), false);
  assert.equal(restored.isProjectArchived('/work/atlas', null), true);
  // A mark of an unknown host is dropped; a mark with no host (before the sections) holds everywhere.
  const old = AppState.fromPersisted({ ...JSON.parse(JSON.stringify(state.serialize())), archivedProjects: [{ root: '/work/old', name: 'old', archivedAt: 1 }, { root: '/work/zed', name: 'zed', archivedAt: 1, hostId: 'zed' }] } as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.deepEqual(old.listArchivedProjects().map((one) => one.root), ['/work/old']);
  assert.equal(old.isProjectArchived('/work/old', 't3'), true);
  assert.equal(old.isProjectArchived('/work/old', 'orca'), true);
});

test('a project folded in one host’s section only', () => {
  const state = AppState.createDefault();
  const made = state.sharedProjectGroup('/work/atlas', 'Atlas');
  assert.ok(made);
  const id = made.group.id;
  state.toggleGroup(id, 'orca');
  const group = () => state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === id)!;
  assert.equal(foldedUnder(group(), 'orca'), true);
  assert.equal(foldedUnder(group(), 't3'), false);
  assert.equal(group().collapsed, false);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())) as Parameters<typeof AppState.fromPersisted>[0])!;
  assert.equal(foldedUnder(restored.listSpaces().flatMap((space) => space.groups).find((one) => one.id === id)!, 'orca'), true);
  state.collapseAll(true);
  assert.equal(foldedUnder(group(), 'orca'), true);
  assert.equal(foldedUnder(group(), 't3'), true);
});

test('choosableByItself: the desk never chooses by itself a scratch folder, one under /tmp or one in T3’s home', () => {
  assert.equal(choosableByItself('/tmp/t3-fixture/proj', null), false);
  assert.equal(choosableByItself('/private/tmp/t3-fixture/proj', null), false);
  assert.equal(choosableByItself('/tmp', null), false);
  assert.equal(choosableByItself('/Users/me/.t3/worktrees/app/t3-1234', null), false);
  assert.equal(choosableByItself('/Users/me/Library/Mozel/scratch/2026-11-29-x', '/Users/me/Library/Mozel/scratch'), false);
  assert.equal(choosableByItself('/Users/me/Library/Mozel/scratch', '/Users/me/Library/Mozel/scratch/'), false);
  assert.equal(choosableByItself('/Users/me/code/atlas', '/Users/me/Library/Mozel/scratch'), true);
  assert.equal(choosableByItself('/Users/me/tmpwork/atlas', null), true);
  assert.equal(choosableByItself('/var/folders/x/T/mozel-test/atlas', null), true);
});
