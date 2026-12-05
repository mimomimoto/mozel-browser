import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OnePassword, opSaid } from '../src/main/one-password.ts';

const FAKE = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-op.mjs');
const env = () => Promise.resolve(process.env as Record<string, string>);

/** 1Password's program as a caller finds it: a file named like the real one that starts the stand-in. */
function vault(): OnePassword {
  const program = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-op-'))), 'op');
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(program, 0o755);
  return new OnePassword({ program: () => Promise.resolve(program), environment: env });
}

test('a secret reference is read once with the user’s own op, and what op says when it cannot read is what is told', async () => {
  const op = vault();
  assert.equal(await op.available(), true);
  assert.deepEqual(await op.read('op://Work/Deploy/token'), { ok: true, value: 'value-from-the-vault-42' });
  assert.deepEqual(await op.read('op://Locked/Deploy/token'), { ok: false, message: 'You are not currently signed in. Run the sign-in of 1Password first.' });
  assert.deepEqual(await op.read('op://Work/Nothing/here'), { ok: false, message: "could not read secret 'op://Work/Nothing/here': isn't an item in any vault" });
  // Only a reference's shape is handed to the program.
  for (const wrong of ['https://example.com/a/b', 'op://only/two', 'op://Work/Deploy/token --account=x', '-op://a/b/c']) assert.match(((await op.read(wrong)) as { message: string }).message, /reads op:\/\/vault\/item\/field/);
  const none = new OnePassword({ program: () => Promise.resolve(null), environment: env });
  assert.equal(await none.available(), false);
  assert.deepEqual(await none.read('op://Work/Deploy/token'), { ok: false, message: '1Password’s program (op) is not on this Mac.' });
  assert.equal(opSaid('[ERROR] 2026/11/16 12:00:00 account is not signed in\n'), 'account is not signed in');
});
