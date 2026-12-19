// The PIN/UV auth protocols one and two (src/main/fido/pin-protocol.ts) and the clientPIN commands (src/main/fido/
// ctap2.ts) against the soft authenticator: a right PIN gives a token the key accepts, a wrong one counts the retries
// down, three in a row block until the key is plugged in again, none left block for good. The key derivation is
// checked against HKDF written out from RFC 5869 here, not by node's hkdf.
import assert from 'node:assert/strict';
import { createECDH, createHash, createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import type { CborMap, CborValue } from '../src/main/fido/cbor.ts';
import {
  CtapError,
  getAssertion,
  getInfo,
  getKeyAgreement,
  getPinRetries,
  getPinToken,
  getPinUvAuthTokenUsingPinWithPermissions,
  getUvRetries,
  makeCredential,
  option,
  parseAuthData,
  Permission,
  Status,
  statusName,
  type PinUvAuth,
} from '../src/main/fido/ctap2.ts';
import { CtapHid } from '../src/main/fido/ctaphid.ts';
import { onP256, peerKey, PIN_MAX_BYTES, pinBytes, pinHash, pinProblem, protocolOne, protocolTwo, PinProtocolError, type PinUvAuthProtocol } from '../src/main/fido/pin-protocol.ts';
import { SoftAuthenticator, type SoftAuthenticatorOptions } from './fixtures/soft-authenticator.ts';

const PROTOCOLS: PinUvAuthProtocol[] = [protocolOne, protocolTwo];
const RP = 'example.com';

async function open(options: SoftAuthenticatorOptions = {}): Promise<{ soft: SoftAuthenticator; hid: CtapHid }> {
  const soft = new SoftAuthenticator({ pin: '1234', ...options });
  return { soft, hid: await CtapHid.open(soft) };
}

const pin = (text: string): Uint8Array => pinBytes(text)!;

const status = (code: number) => (err: unknown) => err instanceof CtapError && err.status === code;

/** A non-discoverable credential made with the token, to prove the key takes it (and the UV flag it sets). */
async function makeWith(hid: CtapHid, auth: PinUvAuth | null, clientDataHash = new Uint8Array(randomBytes(32))) {
  return makeCredential(hid, { clientDataHash, rp: { id: RP, name: null }, user: { id: Uint8Array.of(1), name: null, displayName: null }, algs: [-7], excludeList: [], rk: false, uv: false, pinUvAuth: auth });
}

test('getInfo reads what the key reports, with the spec’s defaults for options it leaves out', async () => {
  const { hid } = await open();
  const info = await getInfo(hid);
  assert.deepEqual(info.versions, ['FIDO_2_0', 'FIDO_2_1']);
  assert.equal(info.aaguid.length, 16);
  assert.deepEqual(info.pinUvAuthProtocols, [2, 1]);
  assert.deepEqual(info.algorithms, [-7]);
  assert.equal(info.maxCredentialCountInList, 8);
  assert.equal(option(info, 'clientPin'), true);
  assert.equal(option(info, 'pinUvAuthToken'), true);
  assert.equal(option(info, 'up'), true);
  assert.equal(option(info, 'plat'), false, 'absent: the default');
  assert.equal(option(info, 'uv'), undefined, 'absent: no built-in verification');
  const { hid: none } = await open({ pin: null });
  assert.equal(option(await getInfo(none), 'clientPin'), false, 'a PIN can be set but is not');
});

for (const protocol of PROTOCOLS) {
  test(`protocol ${protocol.version}: the right PIN gives a pinUvAuthToken the key accepts, for that RP only`, async () => {
    const { soft, hid } = await open();
    const token = await getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('1234'), Permission.mc, RP);
    assert.equal(token.length, 32);
    const clientDataHash = new Uint8Array(randomBytes(32));
    const made = await makeWith(hid, { param: protocol.authenticate(token, clientDataHash), protocol: protocol.version }, clientDataHash);
    assert.ok(parseAuthData(made.authData).flags & 0x04, 'the user was verified');
    assert.equal(soft.pinRetries, 8);

    // A token for another RP, or one that authenticates the wrong hash, is refused.
    const other = await getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('1234'), Permission.mc, 'other.example');
    const hash = new Uint8Array(randomBytes(32));
    await assert.rejects(makeWith(hid, { param: protocol.authenticate(other, hash), protocol: protocol.version }, hash), status(Status.PIN_AUTH_INVALID));
    const fresh = await getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('1234'), Permission.mc, RP);
    await assert.rejects(makeWith(hid, { param: protocol.authenticate(fresh, new Uint8Array(32)), protocol: protocol.version }, hash), status(Status.PIN_AUTH_INVALID));
  });

  test(`protocol ${protocol.version}: a wrong PIN counts the retries down; the right one sets them back`, async () => {
    const { soft, hid } = await open();
    assert.deepEqual(await getPinRetries(hid, protocol.version), { retries: 8, powerCycleState: false });
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_INVALID));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('9999'), Permission.ga, RP), status(Status.PIN_INVALID));
    assert.equal((await getPinRetries(hid, protocol.version)).retries, 6);
    await getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('1234'), Permission.ga, RP);
    assert.equal(soft.pinRetries, 8);
  });

  test(`protocol ${protocol.version}: three wrong PINs in a row block until a power cycle; no retries left block for good`, async () => {
    const { soft, hid } = await open();
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_INVALID));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_INVALID));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_AUTH_BLOCKED));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocol, pin('1234'), Permission.ga, RP), status(Status.PIN_AUTH_BLOCKED), 'even the right PIN');
    assert.deepEqual(await getPinRetries(hid, protocol.version), { retries: 5, powerCycleState: true });
    soft.powerCycle();
    const again = await CtapHid.open(soft);
    await getPinUvAuthTokenUsingPinWithPermissions(again, protocol, pin('1234'), Permission.ga, RP);
    assert.equal(soft.pinRetries, 8);

    const { hid: short } = await open({ maxPinRetries: 2 });
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(short, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_INVALID));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(short, protocol, pin('0000'), Permission.ga, RP), status(Status.PIN_BLOCKED));
    await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(short, protocol, pin('1234'), Permission.ga, RP), status(Status.PIN_BLOCKED));
    assert.equal((await getPinRetries(short, protocol.version)).retries, 0);
  });
}

test('a CTAP2.0 key: getPinToken with protocol one gives a token (mc and ga), and pinAuth is 16 bytes', async () => {
  const { hid } = await open({ versions: ['FIDO_2_0'], pinUvAuthProtocols: [1], tokenLengthOne: 16 });
  const info = await getInfo(hid);
  assert.equal(option(info, 'pinUvAuthToken'), undefined);
  await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocolOne, pin('1234'), Permission.mc, RP), status(Status.INVALID_SUBCOMMAND));
  const token = await getPinToken(hid, protocolOne, pin('1234'));
  assert.equal(token.length, 16);
  const clientDataHash = new Uint8Array(randomBytes(32));
  const param = protocolOne.authenticate(token, clientDataHash);
  assert.equal(param.length, 16);
  const made = await makeWith(hid, { param, protocol: 1 }, clientDataHash);
  // The same token signs in too (default permissions mc and ga on a key without the 2.1 rules on spending them).
  const id = parseAuthData(made.authData).attested!.credentialId;
  const hash = new Uint8Array(randomBytes(32));
  const assertion = await getAssertion(hid, { rpId: RP, clientDataHash: hash, allowList: [id], up: true, uv: false, pinUvAuth: { param: protocolOne.authenticate(token, hash), protocol: 1 } });
  assert.ok(parseAuthData(assertion.authData).flags & 0x04);
});

test('a CTAP2.0 key with a PIN set makes no credential without it', async () => {
  const { hid } = await open({ versions: ['FIDO_2_0'], pinUvAuthProtocols: [1] });
  await assert.rejects(makeWith(hid, null), status(Status.PUAT_REQUIRED));
});

test('forcePINChange: the right PIN is refused with PIN_POLICY_VIOLATION (getPinToken: PIN_INVALID)', async () => {
  const { hid } = await open({ forcePINChange: true });
  assert.equal((await getInfo(hid)).forcePINChange, true);
  await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocolTwo, pin('1234'), Permission.ga, RP), status(Status.PIN_POLICY_VIOLATION));
  await assert.rejects(getPinToken(hid, protocolTwo, pin('1234')), status(Status.PIN_INVALID));
});

test('a key without a PIN set answers PIN_NOT_SET; getUVRetries is read where the key has built-in verification', async () => {
  const { hid } = await open({ pin: null });
  await assert.rejects(getPinUvAuthTokenUsingPinWithPermissions(hid, protocolTwo, pin('1234'), Permission.ga, RP), status(Status.PIN_NOT_SET));
  await assert.rejects(getUvRetries(hid, 2), status(Status.INVALID_SUBCOMMAND));
  const { hid: bio } = await open({ uvRetries: 3 });
  assert.equal(await getUvRetries(bio, 2), 3);
  assert.equal(statusName(Status.PIN_AUTH_BLOCKED), 'PIN_AUTH_BLOCKED');
  assert.equal(statusName(0xf3), 'UNKNOWN_0xf3');
});

// ----- the protocols themselves -----

/** HKDF-SHA-256 with L = 32, from RFC 5869's extract and expand. */
const hkdf = (ikm: Uint8Array, info: string): Buffer => {
  const prk = createHmac('sha256', Buffer.alloc(32)).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([Buffer.from(info), Buffer.of(1)])).digest();
};

test('the shared secret: SHA-256(Z) for protocol one; the two HKDF halves for protocol two', async () => {
  const { hid } = await open();
  for (const protocol of PROTOCOLS) {
    // Mozel's side against a key pair of the test's own, so Z can be computed independently.
    const theirs = createECDH('prime256v1');
    theirs.generateKeys();
    const point = theirs.getPublicKey();
    const peer: CborMap = new Map<number, CborValue>([
      [1, 2],
      [3, -25],
      [-1, 1],
      [-2, new Uint8Array(point.subarray(1, 33))],
      [-3, new Uint8Array(point.subarray(33))],
    ]);
    const { keyAgreement, sharedSecret } = protocol.encapsulate(peer);
    assert.deepEqual([...keyAgreement.keys()], [1, 3, -1, -2, -3], 'kty, alg, crv, x, y and nothing else');
    assert.equal(keyAgreement.get(3), -25);
    const z = theirs.computeSecret(Buffer.concat([Buffer.of(4), keyAgreement.get(-2) as Uint8Array, keyAgreement.get(-3) as Uint8Array]));
    const expected = protocol.version === 1 ? createHash('sha256').update(z).digest() : Buffer.concat([hkdf(z, 'CTAP2 HMAC key'), hkdf(z, 'CTAP2 AES key')]);
    assert.equal(Buffer.from(sharedSecret).toString('hex'), expected.toString('hex'));
  }
  // And the key's own key-agreement key is taken as it is.
  assert.equal((await getKeyAgreement(hid, protocolTwo)).get(1), 2);
});

test('encrypt and decrypt: one with a zero IV and nothing more; two with a random IV in front; whole blocks only', () => {
  const one = new Uint8Array(randomBytes(32));
  const two = new Uint8Array(randomBytes(64));
  const plain = new Uint8Array(randomBytes(32));
  const c1 = protocolOne.encrypt(one, plain);
  assert.equal(c1.length, 32);
  assert.deepEqual(protocolOne.encrypt(one, plain), c1, 'deterministic: the IV is zero');
  assert.deepEqual(protocolOne.decrypt(one, c1), plain);
  const c2 = protocolTwo.encrypt(two, plain);
  assert.equal(c2.length, 48);
  assert.notDeepEqual(protocolTwo.encrypt(two, plain), c2, 'a fresh IV each time');
  assert.deepEqual(protocolTwo.decrypt(two, c2), plain);
  assert.throws(() => protocolOne.encrypt(one, new Uint8Array(15)), PinProtocolError);
  assert.throws(() => protocolTwo.decrypt(two, new Uint8Array(15)), PinProtocolError);
  assert.throws(() => protocolTwo.decrypt(one, c2), PinProtocolError, 'a protocol-two secret is 64 bytes');
});

test('authenticate: 16 bytes of HMAC for one; the whole HMAC for two, under the first half of a shared secret', () => {
  const message = new Uint8Array(randomBytes(32));
  const secret = new Uint8Array(randomBytes(64));
  assert.equal(protocolOne.authenticate(secret.subarray(0, 32), message).length, 16);
  assert.equal(protocolTwo.authenticate(secret, message).length, 32);
  assert.deepEqual(protocolTwo.authenticate(secret, message), protocolTwo.authenticate(secret.subarray(0, 32), message));
  assert.deepEqual(protocolTwo.authenticate(secret, message), new Uint8Array(createHmac('sha256', secret.subarray(0, 32)).update(message).digest()));
});

test('a key-agreement key that is not a P-256 point is refused', () => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const point = ecdh.getPublicKey();
  const x = new Uint8Array(point.subarray(1, 33));
  const y = new Uint8Array(point.subarray(33));
  assert.equal(onP256(x, y), true);
  const bent = Uint8Array.from(y);
  bent[31] = bent[31]! ^ 1;
  assert.equal(onP256(x, bent), false);
  const cose = (yy: Uint8Array, crv = 1): CborMap =>
    new Map<number, CborValue>([
      [1, 2],
      [-1, crv],
      [-2, x],
      [-3, yy],
    ]);
  assert.doesNotThrow(() => peerKey(cose(y)));
  assert.throws(() => peerKey(cose(bent)), PinProtocolError);
  assert.throws(() => peerKey(cose(y, 2)), PinProtocolError, 'another curve');
  assert.throws(() => protocolTwo.encapsulate(cose(bent)), PinProtocolError);
});

test('a PIN is NFC, at least 4 code points, at most 63 bytes of UTF-8, never ending in NUL; its hash is 16 bytes', () => {
  const water = String.fromCodePoint(0x6c34); // three bytes of UTF-8
  const accent = String.fromCodePoint(0x301); // combining acute accent
  assert.equal(pinProblem('123'), 'short');
  assert.equal(pinProblem('1234'), null);
  assert.equal(pinProblem(water.repeat(4)), null, 'four code points, twelve bytes');
  assert.equal(pinProblem(`e${accent}e${accent}`), 'short', 'four code points before NFC, two after');
  assert.equal(pinProblem('1'.repeat(PIN_MAX_BYTES)), null);
  assert.equal(pinProblem('1'.repeat(PIN_MAX_BYTES + 1)), 'long');
  assert.equal(pinProblem(water.repeat(21)), null, '63 bytes');
  assert.equal(pinProblem(water.repeat(22)), 'long', '66 bytes');
  assert.equal(pinProblem('1234' + String.fromCharCode(0)), 'invalid');
  assert.equal(pinBytes('12'), null);
  // NFC: the composed and the decomposed é hash alike.
  assert.deepEqual(pinBytes(`caf${String.fromCodePoint(0xe9)}1`), pinBytes(`cafe${accent}1`));
  const hash = pinHash(pin('1234'));
  assert.equal(Buffer.from(hash).toString('hex'), createHash('sha256').update('1234').digest().subarray(0, 16).toString('hex'));
});
