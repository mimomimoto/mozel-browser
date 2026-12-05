// An agent's team (shared/tasks.ts teamFor, figureOf; renderer/lib/team-hue.ts asks for it first): a lead keeps the colour it was given,
// a child wears its lead's, and a new lead takes the colour no other lead of its project wears.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskFromRecord } from '../src/main/tasks.ts';
import { figureOf, TEAM_COUNT, teamFor, type Task } from '../src/shared/tasks.ts';

type Fig = Pick<Task, 'id' | 'threadId' | 'root' | 'archivedAt' | 'team' | 'parent' | 'askedBy' | 'createdAt'>;
let made = 0;
const lead = (id: string, team: number | undefined, root = '/work', archivedAt: number | null = null): Fig => ({ id, threadId: `t-${id}`, root, archivedAt, askedBy: null, createdAt: (made += 1), ...(team === undefined ? {} : { team }) });
const child = (id: string, parent: string, how: 'parent' | 'askedBy' = 'parent'): Fig => ({ id, threadId: `t-${id}`, root: '/work', archivedAt: null, askedBy: how === 'askedBy' ? parent : null, createdAt: (made += 1), ...(how === 'parent' ? { parent } : {}) });

test('a new lead takes the first colour no other lead of its project wears, else the one the fewest wear', () => {
  assert.equal(teamFor([], '/work'), 0);
  assert.equal(teamFor([lead('a', 0), lead('b', 1)], '/work'), 2);
  // A gap is filled first: the lead that wore 1 was put away.
  assert.equal(teamFor([lead('a', 0), lead('b', 1, '/work', 5), lead('c', 2)], '/work'), 1);
  // Another project's leads and children do not count.
  assert.equal(teamFor([lead('a', 0, '/other'), { ...child('k', 't-a'), team: 0 }], '/work'), 0);
  // All six worn: the one the fewest wear, the first of those.
  const six = Array.from({ length: TEAM_COUNT }, (_, index) => lead(`l${index}`, index));
  assert.equal(teamFor(six, '/work'), 0);
  assert.equal(teamFor([...six, lead('x', 0), lead('y', 1)], '/work'), 2);
});

test('a child wears its lead’s colour, through its parent or, for an older task, the conversation that asked for it', () => {
  const tasks = [lead('a', 3), child('k', 't-a'), child('m', 't-a', 'askedBy'), lead('b', 1)];
  // Each child has a face of its own, by its place among its lead's children; a lead has the first.
  assert.deepEqual(figureOf(tasks[0]!, tasks), { level: 'lead', team: 3, face: 0 });
  assert.deepEqual(figureOf(tasks[1]!, tasks), { level: 'child', team: 3, face: 0 });
  assert.deepEqual(figureOf(tasks[2]!, tasks), { level: 'child', team: 3, face: 1 });
  assert.deepEqual(figureOf(tasks[3]!, tasks), { level: 'lead', team: 1, face: 0 });
  // In the order they were made, whatever the order of the list.
  const later = child('n', 't-a');
  assert.equal(figureOf(later, [later, ...tasks]).face, 2);
  // Another lead's children count from the first again.
  const other = child('p', 't-b');
  assert.equal(figureOf(other, [...tasks, other]).face, 0);
  // A child whose lead is put away stays a child, in a colour from the lead's id that does not change.
  const orphan = child('o', 't-gone');
  assert.equal(figureOf(orphan, [orphan]).level, 'child');
  assert.equal(figureOf(orphan, [orphan]).team, figureOf(orphan, [orphan]).team);
  // A lead from before colours were kept: one from its id, the same each time.
  const old = lead('z', undefined);
  assert.equal(figureOf(old, [old]).team, figureOf(old, [old]).team);
  assert.ok(figureOf(old, [old]).team >= 0 && figureOf(old, [old]).team < TEAM_COUNT);
});

test('a lead’s colour is read back from its record, and nothing else is taken for one', () => {
  const base = { id: 'abcdef012345', title: 'T', prompt: 'p', presetId: 'claude', root: '/work', repository: false, isolation: 'local', branch: null, folder: '/work', createdAt: 1 };
  assert.equal(taskFromRecord({ ...base, team: 4 })?.team, 4);
  for (const team of [6, -1, 1.5, '2', null]) assert.equal(taskFromRecord({ ...base, team })?.team, undefined);
});
