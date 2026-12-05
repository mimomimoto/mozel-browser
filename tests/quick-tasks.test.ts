// Quick tasks (shared/quick-tasks.ts): which agent a line goes to and why, what the row of what waits counts, and a kept
// task's second line.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choiceWords, chooseAgent, draftLine, waitsCounts, type TaskHistoryLine } from '../src/shared/quick-tasks.ts';

const presets: Array<{ id: string; name: string; kind: 'shell' | 'agent'; command: string; use?: string }> = [
  { id: 'shell', name: 'Shell', kind: 'shell', command: 'zsh' },
  { id: 'fixer', name: 'Fixer', kind: 'agent', command: 'claude', use: 'failing tests, CI' },
  { id: 'writer', name: 'Writer', kind: 'agent', command: 'claude', use: 'docs, release notes' },
  { id: 'plain', name: 'Claude Code', kind: 'agent', command: 'claude' },
  { id: 'empty', name: 'Nothing', kind: 'agent', command: '   ' },
];
const line = (presetId: string, finished: boolean, createdAt: number, root = '/w/atlas'): TaskHistoryLine => ({ presetId, root, finished, createdAt });

test('the words of a line: two letters or more (CI counts), no small words, each once', () => {
  assert.deepEqual(choiceWords('Make CI green on main: the tests, the CI and a test'), ['ci', 'green', 'main', 'tests', 'test']);
  assert.deepEqual(choiceWords('failing tests, CI'), ['failing', 'tests', 'ci']);
});

test('① a preset named in the words is the one, in any case, as a word of its own', () => {
  assert.deepEqual(chooseAgent('ask the writer to redo the README', presets, [], '/w/atlas', null), { presetId: 'writer', why: 'named', rule: 'named' });
  assert.deepEqual(chooseAgent('let claude code look at CI', presets, [line('plain', true, 1), line('plain', true, 2)], '/w/atlas', null), { presetId: 'plain', why: 'named · 2× here', rule: 'named' });
  // "rewriter" does not name Writer.
  assert.notEqual(chooseAgent('run the rewriter', presets, [], '/w/atlas', null)?.rule, 'named');
});

test('② the words of "when to use" and how many tasks of it finished here decide; the why says both', () => {
  // "CI" matches as the preset spells it; "tests" would match "test" too.
  assert.deepEqual(chooseAgent('Make CI green on main', presets, [], '/w/atlas', null), { presetId: 'fixer', why: 'CI', rule: 'use' });
  assert.deepEqual(chooseAgent('Make CI green on main, the tests fail', presets, [], '/w/atlas', null), { presetId: 'fixer', why: 'tests, CI', rule: 'use' });
  assert.deepEqual(chooseAgent('fix the failing test', presets, [], '/w/atlas', null), { presetId: 'fixer', why: 'failing, tests', rule: 'use' });
  const history = [line('fixer', true, 1), line('fixer', true, 2), line('fixer', true, 3), line('fixer', false, 4), line('writer', true, 5)];
  assert.deepEqual(chooseAgent('fix the failing test', presets, history, '/w/atlas', null), { presetId: 'fixer', why: 'failing, tests · 3× here', rule: 'use' });
  // Finished tasks here are added to the score: one matched word plus four finished beats two matched words.
  const manyWriter = [1, 2, 3, 4].map((n) => line('writer', true, n));
  assert.deepEqual(chooseAgent('write release notes for the failing tests', presets, manyWriter, '/w/atlas', null), { presetId: 'writer', why: 'release, notes · 4× here', rule: 'use' });
  // Another project's history does not count.
  assert.deepEqual(chooseAgent('fix the failing test', presets, manyWriter.map((one) => ({ ...one, root: '/w/lolo' })), '/w/atlas', null), { presetId: 'fixer', why: 'failing, tests', rule: 'use' });
  // A tie goes to the one last used here.
  assert.equal(chooseAgent('the tests and the docs', presets, [line('writer', false, 9)], '/w/atlas', null)?.presetId, 'writer');
  assert.equal(chooseAgent('the tests and the docs', presets, [line('fixer', false, 9)], '/w/atlas', null)?.presetId, 'fixer');
});

test('③ nothing matched: the one last used in this project; ④ else the default, else the first able', () => {
  assert.deepEqual(chooseAgent('tidy the kitchen', presets, [line('writer', true, 1), line('fixer', false, 2)], '/w/atlas', 'plain'), { presetId: 'fixer', why: 'last used here', rule: 'last' });
  assert.deepEqual(chooseAgent('tidy the kitchen', presets, [], '/w/atlas', 'plain'), { presetId: 'plain', why: 'the default', rule: 'default' });
  assert.deepEqual(chooseAgent('tidy the kitchen', presets, [], null, 'gone'), { presetId: 'fixer', why: 'the default', rule: 'default' });
  // No project: the history is nobody's.
  assert.deepEqual(chooseAgent('tidy the kitchen', presets, [line('writer', true, 1)], null, null), { presetId: 'fixer', why: 'the default', rule: 'default' });
  // Only presets that can run a task: a terminal preset and one without a command never.
  assert.equal(chooseAgent('shell nothing', presets, [], null, null)?.presetId, 'fixer');
  assert.equal(chooseAgent('anything', [presets[0]!, presets[4]!], [], null, null), null);
});

test('what waits, counted in its order, kinds with nothing left out; every kept task waits for a press', () => {
  const drafts = [{ folder: '/w/atlas' }, { folder: '/w/atlas', error: 'no git' }, { folder: '/w/lolo' }, { folder: '/w/lolo', error: null }];
  assert.deepEqual(waitsCounts({ drafts, beads: ['waits', 'works', 'review', 'waits', 'failed', 'quiet'], unread: 2 }), [
    { kind: 'asks', count: 2 },
    { kind: 'press', count: 4 },
    { kind: 'failed', count: 1 },
    { kind: 'review', count: 1 },
    { kind: 'told', count: 2 },
  ]);
  assert.deepEqual(waitsCounts({ drafts: [{ folder: '/w/atlas' }], beads: ['works'], unread: 0 }), [{ kind: 'press', count: 1 }]);
  assert.deepEqual(waitsCounts({ drafts: [], beads: ['works'], unread: 0 }), []);
  assert.deepEqual(waitsCounts({ drafts: [], beads: [], unread: 1 }), [{ kind: 'told', count: 1 }]);
});

test('a kept task’s second line: waiting for a press, starting, or why it could not start', () => {
  assert.equal(draftLine({}, 'Fixer'), 'Waiting for you · Fixer');
  assert.equal(draftLine({ starting: true }, 'Fixer'), 'Starting · Fixer · own worktree');
  assert.equal(draftLine({ error: 'That folder is not there' }, 'Fixer'), 'Could not start · That folder is not there');
});
