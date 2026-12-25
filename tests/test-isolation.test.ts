// What lets a test keep Mozel away from the user's own programs: a T3 home of the test's own (MOZEL_T3_HOME) and a tmux
// socket of its own (MOZEL_TMUX_SOCKET, main/tmux-server.ts). Without them a suite read the user's ~/.t3 (and paired
// with their T3 server) and listed and configured sessions on their own Mozel's tmux server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const source = (file: string): string => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

test('Mozel’s own tmux server by name, unless a test names a socket of its own', async () => {
  const { tmuxServer } = await import('../src/main/tmux-server.ts');
  assert.deepEqual(tmuxServer({}), ['-L', 'mozel']);
  assert.deepEqual(tmuxServer({ MOZEL_TMUX_SOCKET: '' }), ['-L', 'mozel']);
  assert.deepEqual(tmuxServer({ MOZEL_TMUX_SOCKET: '/tmp/mz01/t.sock' }), ['-S', '/tmp/mz01/t.sock']);
});

test('every tmux command of the main process names the server through tmuxServer()', () => {
  // A literal `-L mozel` anywhere else would reach the user's own server under a test that named a socket.
  for (const file of ['src/main/pty.ts', 'src/main/foreground.ts']) {
    const text = source(file);
    assert.equal(/['"]-L['"]\s*,\s*['"]mozel['"]/.test(text), false, `${file} names the tmux server itself`);
    assert.ok(text.includes('...tmuxServer()'), `${file} asks tmuxServer()`);
  }
});

test('the T3 link’s home is MOZEL_T3_HOME where a test sets it, else the user’s ~/.t3', () => {
  const text = source('src/main/app/host-links.ts');
  assert.match(text, /home: \(\) => process\.env\['MOZEL_T3_HOME'\] \|\| path\.join\(os\.homedir\(\), '\.t3'\)/, 'host-links reads T3’s home from os.homedir() alone');
});
