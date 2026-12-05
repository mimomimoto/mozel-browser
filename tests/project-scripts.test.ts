// A project's scripts: which are offered from its package.json, by which program, and what is typed to run one
// (shared/tasks.ts). The names are a repository's own text: only what is a plain name is ever typed into a shell.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownScriptsFrom, scriptCommand, scriptsFrom } from '../src/shared/tasks.ts';

test('scripts of one’s own are read back from the settings file as they must be: an id, a project’s folder, a name, a command', () => {
  const good = { id: 'own-1', root: '/work/atlas', name: '  Clean   build ', command: 'npm run clean\nnpm run tidy', also: 'settle' };
  // Its command is one line for a shell: a line break in it is a blank.
  assert.deepEqual(ownScriptsFrom([good]), [{ id: 'own-1', root: '/work/atlas', name: 'Clean build', command: 'npm run clean npm run tidy', also: 'settle' }]);
  // What is not one is left out: no id, a folder that is no path, no name, no command, the same id twice. It runs by itself
  // only at a moment it names: a worktree made, a task settled.
  assert.deepEqual(
    ownScriptsFrom([{ ...good, id: '' }, { ...good, root: 'atlas' }, { ...good, name: ' ' }, { ...good, command: '   ' }, { ...good, also: 'always' }, good, 'a script', null]).map((script) => [script.id, script.also]),
    [['own-1', null]],
  );
  assert.equal(ownScriptsFrom([{ ...good, also: 'worktree' }])[0]!.also, 'worktree');
  assert.deepEqual(ownScriptsFrom({ id: 'own-1' }), []);
  assert.equal(ownScriptsFrom(Array.from({ length: 60 }, (_, n) => ({ ...good, id: `own-${n}` }))).length, 40);
  assert.equal(ownScriptsFrom([{ ...good, root: 'C:\\work\\atlas' }])[0]!.root, 'C:\\work\\atlas');
});

test('a project’s scripts are read from its package.json, and the lock file beside it says which program runs them', () => {
  const text = JSON.stringify({ name: 'atlas', scripts: { dev: 'vite --port 5173', 'test:unit': 'node  --test\n tests/', build: 'tsc -p .' } });
  assert.deepEqual(scriptsFrom(text, ['package.json', 'package-lock.json']), {
    runner: 'npm',
    scripts: [
      { name: 'dev', says: 'vite --port 5173' },
      { name: 'test:unit', says: 'node --test tests/' },
      { name: 'build', says: 'tsc -p .' },
    ],
  });
  assert.equal(scriptsFrom(text, ['pnpm-lock.yaml', 'package-lock.json']).runner, 'pnpm');
  assert.equal(scriptsFrom(text, ['yarn.lock']).runner, 'yarn');
  assert.equal(scriptsFrom(text, ['bun.lock']).runner, 'bun');
  assert.equal(scriptsFrom(text, ['bun.lockb']).runner, 'bun');
  // No scripts, something that is not JSON, scripts that are not a list of names: nothing is offered.
  assert.deepEqual(scriptsFrom('{"name":"x"}', []).scripts, []);
  assert.deepEqual(scriptsFrom('not json', []).scripts, []);
  assert.deepEqual(scriptsFrom('{"scripts":["dev"]}', []).scripts, []);
  assert.deepEqual(scriptsFrom('{"scripts":{"dev":7}}', []).scripts, []);
});

test('only a plain name is typed into a shell: a name that could be more than a name is not offered and not run', () => {
  const scripts = scriptsFrom(JSON.stringify({ scripts: { dev: 'vite', 'x; touch owned': 'true', '$(touch owned)': 'true', '-flag': 'true', 'a b': 'true', 'ok_1.2': 'true', '`id`': 'true', 'a|b': 'true' } }), []);
  assert.deepEqual(scripts.scripts.map((script) => script.name), ['dev', 'ok_1.2']);
  assert.equal(scriptCommand(scripts, 'dev'), 'npm run dev');
  assert.equal(scriptCommand(scripts, 'ok_1.2'), 'npm run ok_1.2');
  // Not one of the project's, or not a name at all.
  assert.equal(scriptCommand(scripts, 'build'), null);
  assert.equal(scriptCommand(scripts, 'dev; echo x'), null);
  assert.equal(scriptCommand(scripts, 'x; touch owned'), null);
});

test('a script of one’s own may be its project’s dev server (Preview), and nothing else is read as one', () => {
  const kept = ownScriptsFrom([
    { id: 'a', root: '/p', name: 'dev', command: 'npm run dev', also: 'preview' },
    { id: 'b', root: '/p', name: 'odd', command: 'x', also: 'serve' },
  ]);
  assert.deepEqual(kept.map((script) => [script.id, script.also]), [['a', 'preview'], ['b', null]]);
});
