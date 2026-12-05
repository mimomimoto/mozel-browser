// The host kit's sealed store (docs/decisions/0016-host-kit.md, step P1) with a plain text codec: a file in the shape
// every host wrote before the kit (`{ version: 1, sealed }`) is read as it was, reading never rewrites it, and a read
// that began before a pairing was written never takes the older value back into the cache. (Paseo's own cases are in
// archive/tests/.)
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SealedStore, type SealedCodec, type Sealer } from '../src/main/host-kit/sealed-store.ts';

const sealer: Sealer = { available: () => true, seal: (plain: string) => Buffer.from(plain).toString('base64'), open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8') };
const codec: SealedCodec<string> = { encode: (value) => value, decode: (plain) => plain || null, cannotSeal: 'This Mac cannot seal the secret (no Keychain)' };
const KEPT = { version: 1, sealed: Buffer.from('secret-pw').toString('base64') };
const FORGOTTEN = { version: 1 };

async function written(value: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-sealed-'));
  const file = path.join(dir, 'host-link.json');
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

test('a sealed file is read as it was; reading never rewrites it; has() opens nothing', async () => {
  const file = await written(KEPT);
  const before = readFileSync(file, 'utf8');
  const store = new SealedStore(file, sealer, codec);
  assert.equal(await store.has(), true);
  assert.equal(await store.read(), 'secret-pw');
  assert.equal(readFileSync(file, 'utf8'), before);
  let opened = 0;
  const counting = new SealedStore(file, { ...sealer, open: (sealed) => ((opened += 1), sealer.open(sealed)) }, codec);
  assert.equal(await counting.has(), true);
  assert.equal(opened, 0);
});

test('a forgotten file keeps none; a write seals it; without a Keychain nothing is kept unsealed', async () => {
  const file = await written(FORGOTTEN);
  const store = new SealedStore(file, sealer, codec);
  assert.equal(await store.has(), false);
  assert.equal(await store.read(), null);
  await store.write('secret-pw');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), KEPT);
  const none = new SealedStore(file, { ...sealer, available: () => false }, codec);
  await assert.rejects(none.write('other'), /cannot seal the secret/);
  assert.equal(readFileSync(file, 'utf8').includes(Buffer.from('other').toString('base64')), false);
});

test('a read that began before a pairing was written keeps the pairing, not the older value it read', async () => {
  for (let round = 0; round < 20; round += 1) {
    const store = new SealedStore(await written(KEPT), sealer, codec);
    const reading = store.read();
    const pairing = store.write('new-pw');
    assert.equal(await reading, 'new-pw', `round ${round}: the read gave the older value`);
    await pairing;
    assert.equal(await store.read(), 'new-pw', `round ${round}: the cache took the older value back`);
    const forgetting = new SealedStore(await written(KEPT), sealer, codec);
    const again = forgetting.read();
    const forgot = forgetting.write(null);
    assert.equal(await again, null, `round ${round}: a forget was undone by the read`);
    await forgot;
    assert.equal(await forgetting.read(), null);
  }
});
