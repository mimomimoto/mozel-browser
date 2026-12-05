// A command asked for in words in a terminal (shared/term-command.ts): what the agent is asked, and
// what an answer may hold: one line, no fence, no prompt sign, no control character, not too long.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMAND_MAX, commandFrom, commandPrompt } from '../src/shared/term-command.ts';

test('the ask names the shell, the folder, the words and the terminal’s last lines, the newest kept', () => {
  const asked = commandPrompt('  count the files in src  ', 'zsh', '/w/atlas', `${'old line\n'.repeat(2000)}npm test\n1 failing\n\n`);
  assert.ok(asked.startsWith('Write one shell command line'));
  assert.ok(asked.includes('The shell is zsh on macOS; the command runs in /w/atlas.'));
  assert.ok(asked.includes('What the user asks:\n<<<\ncount the files in src\n>>>'));
  assert.ok(asked.includes('npm test\n1 failing\n>>>'));
  assert.ok(asked.length < 9000, 'the last lines are cut from the start');
});

test('an answer gives one line: a fence and a prompt sign taken off; two lines, a control character or too long refused', () => {
  assert.deepEqual(commandFrom({ command: '```sh\n$ ls src | wc -l\n```', says: ' Counts  the files. ' }), { command: 'ls src | wc -l', says: 'Counts the files.' });
  assert.deepEqual(commandFrom({ command: 'git status', says: 7 }), { command: 'git status', says: '' });
  assert.equal(commandFrom({ command: 'ls\npwd', says: '' }), null);
  assert.equal(commandFrom({ command: 'ls\rpwd', says: '' }), null);
  assert.deepEqual(commandFrom({ command: 'ls\r\n', says: '' }), { command: 'ls', says: '' }, 'a line break at the end is only space');
  assert.equal(commandFrom({ command: `echo ${String.fromCharCode(3)}`, says: '' }), null);
  assert.equal(commandFrom({ command: 'x'.repeat(COMMAND_MAX + 1), says: '' }), null);
  assert.equal(commandFrom({ command: '   ', says: '' }), null);
  assert.equal(commandFrom(null), null);
  assert.equal(commandFrom({ says: 'no command' }), null);
});
