// Secrets are sealed for real or not saved (docs/SECURITY.md): never with Linux's fixed key.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sealsForReal } from '../src/main/seal-rule.ts';

test('macOS and Windows seal when safeStorage can; Linux only with a keyring behind it', () => {
  assert.equal(sealsForReal('darwin', true, null), true);
  assert.equal(sealsForReal('win32', true, null), true);
  assert.equal(sealsForReal('darwin', false, null), false);
  assert.equal(sealsForReal('linux', true, 'gnome_libsecret'), true);
  assert.equal(sealsForReal('linux', true, 'kwallet5'), true);
  assert.equal(sealsForReal('linux', true, 'basic_text'), false);
  assert.equal(sealsForReal('linux', true, 'unknown'), false);
  assert.equal(sealsForReal('linux', true, null), false);
  assert.equal(sealsForReal('linux', false, 'gnome_libsecret'), false);
});

test('no store asks safeStorage alone: every one goes through the rule', () => {
  for (const file of ['src/main/app/sealing.ts', 'src/main/passwords.ts']) {
    const source = readFileSync(file, 'utf8');
    const bare = source.split('\n').filter((line) => line.includes('safeStorage.isEncryptionAvailable()') && !line.includes('sealsForReal('));
    assert.deepEqual(bare, [], file);
  }
});
