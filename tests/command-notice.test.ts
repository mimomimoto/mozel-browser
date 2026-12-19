// "Command finished" (shared/command-notice.ts): shown only for a command of at least twenty seconds that ended while
// its terminal was out of sight; never for typing at the prompt, a program still running, or a visible terminal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandEnded, COMMAND_NOTICE_MS, tellsCommandEnd } from '../src/shared/command-notice.ts';

const running = { status: 'running' as const };
const idle = (patch: { atPrompt?: boolean | null; lastSubmitAt?: number; lastOutputAt?: number } = {}) => ({ status: 'idle' as const, atPrompt: true, lastSubmitAt: 1_000, lastOutputAt: 26_000, ...patch });

test('a command ends when its terminal goes quiet with the shell at its prompt, after a line was sent to it', () => {
  assert.deepEqual(commandEnded(running, idle(), 0), { ms: 25_000, submitted: 1_000 });
  // Still running (a dev server, `sleep`, an AI program): nothing ended.
  assert.equal(commandEnded(running, idle({ atPrompt: false }), 0), null);
  // Unknown (Windows, or ps failed): nothing is shown.
  assert.equal(commandEnded(running, idle({ atPrompt: null }), 0), null);
  assert.equal(commandEnded(running, { status: 'idle', lastSubmitAt: 1_000, lastOutputAt: 26_000 }, 0), null);
  // Only returning to the prompt is an end.
  assert.equal(commandEnded({ status: 'idle' }, idle(), 0), null);
  assert.equal(commandEnded(undefined, idle(), 0), null);
  assert.equal(commandEnded(running, { ...idle(), status: 'running' }, 0), null);
  assert.equal(commandEnded(running, { ...idle(), status: 'exited' }, 0), null);
});

test('typing at the prompt is no command: nothing was sent since the last end', () => {
  // A shell never given a line.
  assert.equal(commandEnded(running, idle({ lastSubmitAt: 0 }), 0), null);
  // The same submission as the last end checked: the user typed (echoes) without Return.
  assert.equal(commandEnded(running, idle(), 1_000), null);
  assert.deepEqual(commandEnded(running, idle({ lastSubmitAt: 2_000 }), 1_000), { ms: 24_000, submitted: 2_000 });
});

test('told only when it ran twenty seconds or more and its terminal is out of sight', () => {
  assert.equal(COMMAND_NOTICE_MS, 20_000);
  assert.equal(tellsCommandEnd({ ms: 25_000 }, false), true);
  assert.equal(tellsCommandEnd({ ms: 20_000 }, false), true);
  assert.equal(tellsCommandEnd({ ms: 19_999 }, false), false, 'a short command is seen ending by whoever ran it');
  assert.equal(tellsCommandEnd({ ms: 25_000 }, true), false, 'never while the terminal is in view');
  assert.equal(tellsCommandEnd({ ms: 1_000 }, true), false);
  assert.equal(tellsCommandEnd(null, false), false);
  assert.equal(tellsCommandEnd({ ms: 4_000 }, false, 3_000), true, 'a test may shorten the length');
});
