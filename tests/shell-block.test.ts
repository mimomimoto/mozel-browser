// A shell command of an answer, put into a terminal of the user's (shared/shell-block.ts): which blocks, and what of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandOf, SHELL_LANGS } from '../src/shared/shell-block.ts';

test('blocks fenced as a shell are commands; others are not', () => {
  for (const lang of ['sh', 'bash', 'zsh', 'console', 'shell']) assert.ok(SHELL_LANGS.has(lang), lang);
  for (const lang of ['', 'ts', 'json', 'python', 'diff']) assert.ok(!SHELL_LANGS.has(lang), lang);
});

test('a script goes in as it is; a session gives its command lines without prompt or output', () => {
  assert.equal(commandOf('npm install\nnpm test\n\n', 'bash'), 'npm install\nnpm test');
  assert.equal(commandOf('$ npm test\n> mozel@1 test\nok 12\n$ git status\n', 'console'), 'npm test\ngit status');
  assert.equal(commandOf('% ls -la\ntotal 8\n', 'console'), 'ls -la');
  // A comment is not a prompt.
  assert.equal(commandOf('# install first\n$ make\n', 'console'), 'make');
  // No prompt at all: what was shown.
  assert.equal(commandOf('make all\n', 'console'), 'make all');
});
