import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCRIPT_KEYS_MAX, scriptKeysFrom } from '../src/shared/tasks.ts';

test('script keys are kept as plain names with a key each, a name once, a few at most', () => {
  assert.deepEqual(scriptKeysFrom(undefined), []);
  assert.deepEqual(scriptKeysFrom([{ name: 'test', key: ' Control+Alt+T ' }, { name: 'test', key: 'Control+Alt+U' }, { name: 'rm -rf', key: 'Control+Alt+V' }, { name: 'lint', key: '' }, { name: 'build:web', key: 'Control+Alt+W' }, 'dev', null]), [
    { name: 'test', key: 'Control+Alt+T' },
    { name: 'build:web', key: 'Control+Alt+W' },
  ]);
  const many = Array.from({ length: 20 }, (_, n) => ({ name: `s${n}`, key: `Control+Alt+F${(n % 12) + 1}` }));
  assert.equal(scriptKeysFrom(many).length, SCRIPT_KEYS_MAX);
});
