// A page's WebAuthn request as Mozel's own path carries it (src/shared/webauthn-request.ts): main takes only its shape,
// since the page's world writes it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromBase64url, LIMITS, readKeyOptions, toBase64url } from '../src/shared/webauthn-request.ts';

const b = (n: number, fill = 1): string => toBase64url(new Uint8Array(n).fill(fill));
const get = { kind: 'get', challenge: b(32), rpId: 'Bank.Example', allow: [{ id: b(16), transports: ['usb', 'telepathy'] }], uv: 'required', timeout: 60000 };
const create = {
  kind: 'create',
  challenge: b(32),
  rp: { id: null, name: 'Bank' },
  user: { id: b(8), name: 'ana@bank.example', displayName: 'Ana' },
  algs: [-7, -257],
  exclude: [],
  residentKey: 'preferred',
  uv: 'preferred',
  attestation: 'none',
  credProps: true,
  timeout: null,
};

test('base64url both ways, with and without padding, and nothing that is not base64url', () => {
  for (const length of [0, 1, 2, 3, 31, 32, 33]) {
    const bytes = new Uint8Array(length).map((_, i) => (i * 37 + 250) % 256);
    assert.deepEqual(fromBase64url(toBase64url(bytes)), bytes);
  }
  assert.equal(toBase64url(new Uint8Array([0xfb, 0xff])), '-_8');
  assert.deepEqual(fromBase64url('-_8='), new Uint8Array([0xfb, 0xff]));
  assert.equal(fromBase64url('a+b/'), null);
  assert.equal(fromBase64url('abcde'), null, 'a length no base64 has');
});

test('a sign-in and a registration are read in their shape: the relying party in lower case, unknown transports dropped', () => {
  const signIn = readKeyOptions(get);
  assert.ok(signIn && signIn.kind === 'get');
  assert.equal(signIn.rpId, 'bank.example');
  assert.deepEqual(signIn.allow[0]!.transports, ['usb']);
  assert.equal(signIn.challenge.length, 32);
  const made = readKeyOptions(create);
  assert.ok(made && made.kind === 'create');
  assert.equal(made.rp.id, null);
  assert.equal(made.user.displayName, 'Ana');
  assert.equal(made.credProps, true);
});

test('anything of another shape, or out of bounds, is refused whole', () => {
  const refused = [
    null,
    'get',
    { ...get, kind: 'delete' },
    { ...get, challenge: b(LIMITS.challenge.min - 1) },
    { ...get, challenge: 'not base64url!' },
    { ...get, rpId: 'bank.example:443' },
    { ...get, rpId: '' },
    { ...get, uv: 'always' },
    { ...get, timeout: -5 },
    { ...get, allow: Array.from({ length: LIMITS.credentials + 1 }, () => ({ id: b(4), transports: [] })) },
    { ...get, allow: [{ id: b(LIMITS.credentialId.max + 1), transports: [] }] },
    { ...create, user: { ...create.user, id: b(LIMITS.userId.max + 1) } },
    { ...create, algs: [] },
    { ...create, algs: [1.5] },
    { ...create, attestation: 'self' },
    { ...create, credProps: 'yes' },
    { ...create, rp: { name: 'x'.repeat(LIMITS.name + 1), id: null } },
  ];
  for (const raw of refused) assert.equal(readKeyOptions(raw), null, JSON.stringify(raw)?.slice(0, 80));
});
