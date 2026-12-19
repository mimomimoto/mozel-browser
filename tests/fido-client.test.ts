// Mozel's own WebAuthn client for a security key that wants its PIN (src/main/fido/client.ts), end to end against the
// soft authenticator over CTAPHID: the RP ID and the origin, the client data's exact bytes, registration and sign-in
// with and without the PIN, the attestation a page gets, signatures that verify with the credential's public key, and
// the errors a page and Mozel's card are given.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { test } from 'node:test';
import { fromBase64url, type CreateOptions, type CreateResult, type GetOptions, type KeyCredentialRef } from '../src/shared/webauthn-request.ts';
import { decode, type CborMap, type CborValue } from '../src/main/fido/cbor.ts';
import { clientDataJSON, coseToSpki, KeyRequestError, originHost, requestDeadlineMs, runCreate, runGet, validRpId, type KeyErrorKind, type PinAsk, type RequestContext } from '../src/main/fido/client.ts';
import { AAGUID_OFFSET, getAssertion, getNextAssertion, parseAuthData } from '../src/main/fido/ctap2.ts';
import { Cmd, CtapHid } from '../src/main/fido/ctaphid.ts';
import { SoftAuthenticator, type SoftAuthenticatorOptions } from './fixtures/soft-authenticator.ts';

const ORIGIN = 'https://login.example.com';
const RP = 'example.com';

/** A stand-in of the Public Suffix List with the entries these tests need (private ones included). */
const SUFFIXES = new Set(['com', 'uk', 'co.uk', 'io', 'github.io', 's3.amazonaws.com', 'jp', 'test']);
const isPublicSuffix = (host: string): boolean => SUFFIXES.has(host);

const b64 = (text: string): Uint8Array => fromBase64url(text)!;
const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();

interface Harness {
  soft: SoftAuthenticator;
  hid: CtapHid;
  asked: PinAsk[];
  touches: () => number;
  context: RequestContext;
  controller: AbortController;
}

/** A key, its channel, and a page context whose PIN sheet answers with `pins` in turn (null: Cancel). */
async function harness(options: SoftAuthenticatorOptions = {}, pins: Array<string | null> = ['1234'], origin = ORIGIN): Promise<Harness> {
  const soft = new SoftAuthenticator({ pin: '1234', ...options });
  const hid = await CtapHid.open(soft);
  const asked: PinAsk[] = [];
  let touches = 0;
  const controller = new AbortController();
  const queue = [...pins];
  const context: RequestContext = {
    origin,
    isPublicSuffix,
    askPin: (state) => {
      asked.push(state);
      return Promise.resolve(queue.length > 0 ? queue.shift()! : null);
    },
    onTouch: () => {
      touches += 1;
    },
    signal: controller.signal,
  };
  return { soft, hid, asked, touches: () => touches, context, controller };
}

const createOptions = (over: Partial<CreateOptions> = {}): CreateOptions => ({
  kind: 'create',
  challenge: new Uint8Array(randomBytes(32)),
  rp: { id: RP, name: 'Example' },
  user: { id: new Uint8Array(randomBytes(16)), name: 'alice@example.com', displayName: 'Alice' },
  algs: [-7, -257],
  exclude: [],
  residentKey: 'discouraged',
  uv: 'preferred',
  attestation: 'none',
  credProps: true,
  timeout: 60_000,
  ...over,
});

const getOptions = (allow: KeyCredentialRef[], over: Partial<GetOptions> = {}): GetOptions => ({
  kind: 'get',
  challenge: new Uint8Array(randomBytes(32)),
  rpId: RP,
  allow,
  uv: 'preferred',
  timeout: 60_000,
  ...over,
});

const ref = (id: string | Uint8Array): KeyCredentialRef => ({ id: typeof id === 'string' ? b64(id) : id, transports: ['usb'] });

async function rejectsWith(promise: Promise<unknown>, domName: string, kind: KeyErrorKind): Promise<KeyRequestError> {
  let caught: unknown = null;
  await promise.catch((err: unknown) => {
    caught = err;
  });
  assert.ok(caught instanceof KeyRequestError, `expected a KeyRequestError, got ${String(caught)}`);
  assert.equal(caught.domName, domName);
  assert.equal(caught.kind, kind);
  return caught;
}

const attestationObject = (result: CreateResult): Map<string, CborValue> => decode(b64(result.attestationObject)) as Map<string, CborValue>;

/** Whether `signature` is the credential's (its SPKI from the registration) over authData || SHA-256(clientDataJSON). */
function signedBy(spki: string, authData: string, clientData: string, signature: string): boolean {
  const key = createPublicKey({ key: Buffer.from(b64(spki)), format: 'der', type: 'spki' });
  return verify('sha256', Buffer.concat([b64(authData), sha256(b64(clientData))]), key, b64(signature));
}

// ----- the origin and the relying party -----

test('the origin: https, or http on this machine; written as a browser serialises an origin', () => {
  assert.equal(originHost('https://login.example.com'), 'login.example.com');
  assert.equal(originHost('https://login.example.com:8443'), 'login.example.com');
  assert.equal(originHost('http://localhost:3000'), 'localhost');
  assert.equal(originHost('http://127.0.0.1:8080'), '127.0.0.1');
  assert.equal(originHost('http://[::1]:8080'), '[::1]');
  assert.equal(originHost('http://example.com'), null, 'plain http elsewhere');
  assert.equal(originHost('https://example.com/'), null, 'a URL, not an origin');
  assert.equal(originHost('https://example.com:443'), null, 'the default port is not written in an origin');
  assert.equal(originHost('https://Example.com'), null);
  assert.equal(originHost('null'), null);
  assert.equal(originHost('file:///etc/hosts'), null);
});

test('an RP ID is the host or a parent of it at a label boundary, never a public suffix, never an IP address', () => {
  const ok = (rpId: string, host: string): boolean => validRpId(rpId, host, isPublicSuffix);
  assert.equal(ok('login.example.com', 'login.example.com'), true, 'the host itself');
  assert.equal(ok('example.com', 'login.example.com'), true, 'a parent domain');
  assert.equal(ok('example.com', 'a.b.login.example.com'), true);
  assert.equal(ok('login.example.com', 'example.com'), false, 'a child of the host');
  assert.equal(ok('other.com', 'login.example.com'), false, 'a sibling');
  assert.equal(ok('ample.com', 'example.com'), false, 'not at a label boundary');
  assert.equal(ok('com', 'example.com'), false, 'a public suffix');
  assert.equal(ok('co.uk', 'shop.example.co.uk'), false);
  assert.equal(ok('example.co.uk', 'shop.example.co.uk'), true);
  assert.equal(ok('github.io', 'alice.github.io'), false, 'a public suffix of the private registries');
  assert.equal(ok('amazonaws.com', 'bucket.s3.amazonaws.com'), false, 'inside the host’s public suffix, although itself not one');
  assert.equal(ok('github.io', 'github.io'), true, 'a host that is a public suffix is still its own RP ID (HTML, Chromium)');
  assert.equal(ok('192.0.2.1', '192.0.2.1'), false, 'an IP address over https');
  assert.equal(ok('2.1', 'a.192.0.2.1'), false);
  assert.equal(ok('[2001:db8::1]', '[2001:db8::1]'), false);
  assert.equal(ok('localhost', 'localhost'), true, 'http on this machine: the host itself');
  assert.equal(ok('127.0.0.1', '127.0.0.1'), true);
  assert.equal(ok('[::1]', '[::1]'), true);
  assert.equal(ok('localhost', '127.0.0.1'), false);
  assert.equal(ok('Example.com', 'example.com'), false, 'lower case');
  assert.equal(ok('example.com.', 'example.com'), false, 'no trailing dot');
  assert.equal(ok('example.com', 'login.example.com.'), false);
  assert.equal(ok('', 'example.com'), false);
  assert.equal(ok('exa mple.com', 'exa mple.com'), false);
});

test('a refused RP ID or origin is a SecurityError, and the key hears nothing', async () => {
  const h = await harness({}, ['1234'], 'https://evil.example.net');
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'SecurityError', 'invalid-rp');
  await rejectsWith(runGet(h.hid, getOptions([ref('AAAA')]), h.context), 'SecurityError', 'invalid-rp');
  const plain = await harness({}, ['1234'], 'http://example.com');
  await rejectsWith(runGet(plain.hid, getOptions([ref('AAAA')], { rpId: null }), plain.context), 'SecurityError', 'invalid-rp');
  assert.deepEqual(h.soft.commands, []);
  assert.deepEqual(plain.soft.commands, []);
});

// ----- client data -----

test('client data JSON is WebAuthn’s exact serialisation: key order, base64url challenge, crossOrigin false', () => {
  const bytes = clientDataJSON('webauthn.get', Uint8Array.of(0, 1, 2, 3, 0xfb, 0xff), 'https://example.com');
  assert.equal(Buffer.from(bytes).toString('utf8'), '{"type":"webauthn.get","challenge":"AAECA_v_","origin":"https://example.com","crossOrigin":false}');
  const create = clientDataJSON('webauthn.create', new Uint8Array(32), 'http://localhost:3000');
  assert.equal(Buffer.from(create).toString('utf8'), '{"type":"webauthn.create","challenge":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","origin":"http://localhost:3000","crossOrigin":false}');
});

test('CCDToString escapes only the quote, the backslash and what is below U+0020, as lower-case \\u escapes', () => {
  const backslash = String.fromCharCode(0x5c);
  const origin = `https://a"b${backslash}c${String.fromCharCode(1)}${String.fromCharCode(0x1f)}d${String.fromCodePoint(0xe9)}/`;
  const text = Buffer.from(clientDataJSON('webauthn.get', Uint8Array.of(1), origin)).toString('utf8');
  const expected = `{"type":"webauthn.get","challenge":"AQ","origin":"https://a${backslash}"b${backslash}${backslash}c${backslash}u0001${backslash}u001fd${String.fromCodePoint(0xe9)}/","crossOrigin":false}`;
  assert.equal(text, expected);
  assert.equal((JSON.parse(text) as { origin: string }).origin, origin, 'and it is JSON that gives the origin back');
});

// ----- registration -----

test('registration with attestation "none": fmt none, an empty statement, the AAGUID zeroed in the authenticator data', async () => {
  const h = await harness();
  const options = createOptions();
  const result = await runCreate(h.hid, options, h.context);
  const object = attestationObject(result);
  assert.deepEqual([...object.keys()], ['fmt', 'attStmt', 'authData'], 'canonical order');
  assert.equal(object.get('fmt'), 'none');
  assert.deepEqual(object.get('attStmt'), new Map());
  assert.deepEqual(object.get('authData'), b64(result.authenticatorData), 'the same authenticator data as the result');
  const data = parseAuthData(b64(result.authenticatorData));
  assert.ok(data.attested);
  assert.ok(data.attested.aaguid.every((byte) => byte === 0), 'zero AAGUID');
  assert.ok(b64(result.authenticatorData).subarray(AAGUID_OFFSET, AAGUID_OFFSET + 16).every((byte) => byte === 0));
  assert.deepEqual(data.attested.credentialId, b64(result.id));
  assert.deepEqual(data.rpIdHash, new Uint8Array(sha256(Buffer.from(RP))));
  assert.ok(data.flags & 0x01, 'user present');
  assert.ok(data.flags & 0x04, 'verified: the page preferred it and the key has a PIN');
  assert.equal(result.publicKeyAlgorithm, -7);
  assert.deepEqual(result.transports, ['usb']);
  assert.deepEqual(result.credProps, { rk: false });
  const clientData = JSON.parse(Buffer.from(b64(result.clientDataJSON)).toString('utf8')) as Record<string, unknown>;
  assert.deepEqual(clientData, { type: 'webauthn.create', challenge: Buffer.from(options.challenge).toString('base64url'), origin: ORIGIN, crossOrigin: false });
  assert.deepEqual(h.asked, [{ retries: 8, wrong: false }]);
  assert.ok(h.touches() > 0, 'the page was told to touch the key');
});

test('registration with attestation "direct": the key’s packed self attestation, signed over authData || clientDataHash', async () => {
  const h = await harness();
  const result = await runCreate(h.hid, createOptions({ attestation: 'direct' }), h.context);
  const object = attestationObject(result);
  assert.equal(object.get('fmt'), 'packed');
  const statement = object.get('attStmt') as CborMap;
  assert.equal(statement.get('alg'), -7);
  assert.equal(statement.has('x5c'), false, 'self attestation');
  assert.deepEqual(parseAuthData(b64(result.authenticatorData)).attested!.aaguid, h.soft.options.aaguid, 'the key’s AAGUID');
  assert.ok(result.publicKey);
  assert.ok(signedBy(result.publicKey, result.authenticatorData, result.clientDataJSON, Buffer.from(statement.get('sig') as Uint8Array).toString('base64url')));
});

test('self attestation with a zero AAGUID identifies nothing and is passed on even for "none", as Chromium does', async () => {
  const h = await harness({ aaguid: new Uint8Array(16) });
  const result = await runCreate(h.hid, createOptions({ attestation: 'none' }), h.context);
  assert.equal(attestationObject(result).get('fmt'), 'packed');
});

test('the public key is SubjectPublicKeyInfo of the COSE key in the authenticator data', async () => {
  const h = await harness();
  const result = await runCreate(h.hid, createOptions(), h.context);
  const cose = parseAuthData(b64(result.authenticatorData)).attested!.publicKey;
  const jwk = createPublicKey({ key: Buffer.from(b64(result.publicKey!)), format: 'der', type: 'spki' }).export({ format: 'jwk' });
  assert.equal(jwk.crv, 'P-256');
  assert.equal(jwk.x, Buffer.from(cose.get(-2) as Uint8Array).toString('base64url'));
  assert.equal(jwk.y, Buffer.from(cose.get(-3) as Uint8Array).toString('base64url'));
});

test('COSE keys of EdDSA and RS256 become SubjectPublicKeyInfo too; other algorithms give null', () => {
  const ed = generateKeyPairSync('ed25519').publicKey;
  const edJwk = ed.export({ format: 'jwk' });
  const edCose = new Map<number, CborValue>([
    [1, 1],
    [3, -8],
    [-1, 6],
    [-2, new Uint8Array(Buffer.from(edJwk.x!, 'base64url'))],
  ]);
  assert.deepEqual(coseToSpki(edCose).spki, new Uint8Array(ed.export({ type: 'spki', format: 'der' })));
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
  const rsaJwk = rsa.export({ format: 'jwk' });
  const rsaCose = new Map<number, CborValue>([
    [1, 3],
    [3, -257],
    [-1, new Uint8Array(Buffer.from(rsaJwk.n!, 'base64url'))],
    [-2, new Uint8Array(Buffer.from(rsaJwk.e!, 'base64url'))],
  ]);
  assert.deepEqual(coseToSpki(rsaCose), { alg: -257, spki: new Uint8Array(rsa.export({ type: 'spki', format: 'der' })) });
  assert.deepEqual(
    coseToSpki(
      new Map<number, CborValue>([
        [1, 2],
        [3, -35],
      ]),
    ),
    { alg: -35, spki: null },
  );
  assert.throws(() => coseToSpki(new Map<number, CborValue>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(31)], [-3, new Uint8Array(32)]])));
});

test('credProps and resident keys: required and preferred make a passkey on a key that keeps them; discouraged does not', async () => {
  const h = await harness({}, ['1234', '1234']);
  const required = await runCreate(h.hid, createOptions({ residentKey: 'required', uv: 'discouraged' }), h.context);
  assert.deepEqual(required.credProps, { rk: true });
  const preferred = await runCreate(h.hid, createOptions({ residentKey: 'preferred', credProps: false }), h.context);
  assert.equal(preferred.credProps, null, 'not asked for');
  assert.deepEqual(
    h.soft.credentials.map((c) => c.discoverable),
    [true, true],
  );
  assert.equal(h.asked.length, 2, 'a passkey is stored only with the PIN, even when the page discourages verification');
  const plain = await harness({ rk: false });
  await rejectsWith(runCreate(plain.hid, createOptions({ residentKey: 'required' }), plain.context), 'NotAllowedError', 'unsupported');
  assert.deepEqual((await runCreate(plain.hid, createOptions({ residentKey: 'preferred' }), plain.context)).credProps, { rk: false });
});

test('a key that says makeCredUvNotRqd makes a plain credential without the PIN when the page discourages it', async () => {
  const h = await harness();
  const result = await runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context);
  assert.deepEqual(h.asked, []);
  assert.equal(parseAuthData(b64(result.authenticatorData)).flags & 0x04, 0);
  // Without makeCredUvNotRqd a key with a PIN insists, whatever the page says.
  const strict = await harness({ makeCredUvNotRqd: false });
  await runCreate(strict.hid, createOptions({ uv: 'discouraged' }), strict.context);
  assert.equal(strict.asked.length, 1);
});

test('an excluded credential the key holds: InvalidStateError, after a touch', async () => {
  const h = await harness();
  const first = await runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context);
  const before = h.touches();
  await rejectsWith(runCreate(h.hid, createOptions({ uv: 'discouraged', exclude: [ref(first.id)] }), h.context), 'InvalidStateError', 'excluded');
  assert.ok(h.touches() > before, 'the key waited for a touch before it said so');
  // An exclude list the key does not know changes nothing.
  await runCreate(h.hid, createOptions({ uv: 'discouraged', exclude: [ref(new Uint8Array(randomBytes(32)))] }), h.context);
});

test('a long exclude list is cut to what the key takes and probed silently to find the excluded credential', async () => {
  const h = await harness({ maxCredentialCountInList: 2 });
  const made = await runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context);
  const others = Array.from({ length: 5 }, () => ref(new Uint8Array(randomBytes(32))));
  h.soft.commands.length = 0;
  await rejectsWith(runCreate(h.hid, createOptions({ exclude: [...others, ref(made.id)] }), h.context), 'InvalidStateError', 'excluded');
  // getInfo, the PIN (retries, key agreement, token), three silent probes for three batches of two, the registration.
  assert.deepEqual(h.soft.commands.slice(-4), [0x02, 0x02, 0x02, 0x01]);
});

test('no algorithm in common: NotSupportedError, from getInfo’s list or from the key itself', async () => {
  const h = await harness();
  await rejectsWith(runCreate(h.hid, createOptions({ algs: [-257, -8] }), h.context), 'NotSupportedError', 'unsupported');
  assert.equal(h.soft.commands.includes(0x01), false, 'refused before the key is asked');
  const old = await harness({ versions: ['FIDO_2_0'], pinUvAuthProtocols: [1] });
  await rejectsWith(runCreate(old.hid, createOptions({ algs: [-257] }), old.context), 'NotSupportedError', 'unsupported');
});

test('a CTAP2.0 key: the PIN through getPinToken and protocol one, for a registration and a sign-in', async () => {
  const h = await harness({ versions: ['FIDO_2_0'], pinUvAuthProtocols: [1] }, ['1234', '1234']);
  const made = await runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context);
  assert.equal(h.asked.length, 1, 'a CTAP2.0 key with a PIN makes no credential without it');
  const got = await runGet(h.hid, getOptions([ref(made.id)]), h.context);
  assert.ok(signedBy(made.publicKey!, got.authenticatorData, got.clientDataJSON, got.signature));
});

// ----- sign-in -----

test('a sign-in with an allow list: the signature verifies with the credential’s public key', async () => {
  const h = await harness({}, ['1234', '1234']);
  const made = await runCreate(h.hid, createOptions(), h.context);
  const options = getOptions([ref(new Uint8Array(randomBytes(16))), ref(made.id)]);
  const got = await runGet(h.hid, options, h.context);
  assert.equal(got.id, made.id);
  assert.equal(got.userHandle, null, 'a credential that is not a passkey names no user');
  assert.ok(signedBy(made.publicKey!, got.authenticatorData, got.clientDataJSON, got.signature));
  const clientData = JSON.parse(Buffer.from(b64(got.clientDataJSON)).toString('utf8')) as Record<string, unknown>;
  assert.equal(clientData['type'], 'webauthn.get');
  assert.equal(clientData['challenge'], Buffer.from(options.challenge).toString('base64url'));
  const data = parseAuthData(b64(got.authenticatorData));
  assert.ok(data.flags & 0x01 && data.flags & 0x04);
  assert.equal(data.attested, null);
});

test('a sign-in that discourages verification on a key with an allow list asks for no PIN', async () => {
  const h = await harness({}, []);
  const made = await runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context);
  const got = await runGet(h.hid, getOptions([ref(made.id)], { uv: 'discouraged' }), h.context);
  assert.deepEqual(h.asked, []);
  assert.equal(parseAuthData(b64(got.authenticatorData)).flags & 0x04, 0);
});

test('a passkey sign-in (no allow list) verifies the user and takes the newest of several passkeys', async () => {
  const h = await harness({}, ['1234', '1234', '1234']);
  const alice = createOptions({ residentKey: 'required', user: { id: Uint8Array.of(1), name: 'alice', displayName: 'Alice' } });
  const bob = createOptions({ residentKey: 'required', user: { id: Uint8Array.of(2), name: 'bob', displayName: 'Bob' } });
  const madeAlice = await runCreate(h.hid, alice, h.context);
  const madeBob = await runCreate(h.hid, bob, h.context);
  const got = await runGet(h.hid, getOptions([], { uv: 'discouraged' }), h.context);
  assert.equal(h.asked.length, 3, 'verified although the page discouraged it: Chromium does so for a passkey');
  assert.equal(got.id, madeBob.id, 'the newest first');
  assert.equal(got.userHandle, Buffer.from([2]).toString('base64url'));
  assert.ok(signedBy(madeBob.publicKey!, got.authenticatorData, got.clientDataJSON, got.signature));
  assert.notEqual(got.id, madeAlice.id);
});

test('getNextAssertion hands over the other passkeys of the same request, newest first', async () => {
  const h = await harness({ pin: null });
  for (const id of [1, 2, 3]) await runCreate(h.hid, createOptions({ residentKey: 'required', uv: 'discouraged', user: { id: Uint8Array.of(id), name: `u${id}`, displayName: `U${id}` } }), h.context);
  const first = await getAssertion(h.hid, { rpId: RP, clientDataHash: new Uint8Array(32), allowList: [], up: true, uv: false, pinUvAuth: null });
  assert.equal(first.numberOfCredentials, 3);
  const second = await getNextAssertion(h.hid);
  const third = await getNextAssertion(h.hid);
  assert.deepEqual(
    [first, second, third].map((a) => a.user!.id[0]),
    [3, 2, 1],
  );
  assert.equal(second.numberOfCredentials, null);
  assert.equal(first.user!.name, null, 'no names without verification');
  await assert.rejects(getNextAssertion(h.hid));
});

test('a long allow list is cut to what the key takes and probed silently; ids too long for the key are left out', async () => {
  const h = await harness({ maxCredentialCountInList: 2, maxCredentialIdLength: 64 }, ['1234', '1234']);
  const made = await runCreate(h.hid, createOptions(), h.context);
  const others = Array.from({ length: 5 }, () => ref(new Uint8Array(randomBytes(32))));
  h.soft.commands.length = 0;
  const got = await runGet(h.hid, getOptions([...others, ref(new Uint8Array(100)), ref(made.id)]), h.context);
  assert.equal(got.id, made.id);
  assert.deepEqual(
    h.soft.commands.filter((c) => c === 0x02),
    [0x02, 0x02, 0x02, 0x02],
    'three probes and the sign-in',
  );
  // Nothing the key could have made: refused at once.
  await rejectsWith(runGet(h.hid, getOptions([ref(new Uint8Array(100))]), h.context), 'NotAllowedError', 'no-credentials');
});

test('a credential the key does not hold: NotAllowedError, no-credentials', async () => {
  const h = await harness();
  await rejectsWith(runGet(h.hid, getOptions([ref(new Uint8Array(randomBytes(32)))]), h.context), 'NotAllowedError', 'no-credentials');
  const empty = await harness({ pin: null });
  await rejectsWith(runGet(empty.hid, getOptions([]), empty.context), 'NotAllowedError', 'no-credentials');
});

// ----- the PIN -----

test('a wrong PIN is asked again with the retries left; the right one goes through and sets them back', async () => {
  const h = await harness({}, ['0000', '1111', '1234']);
  await runCreate(h.hid, createOptions(), h.context);
  assert.deepEqual(h.asked, [
    { retries: 8, wrong: false },
    { retries: 7, wrong: true },
    { retries: 6, wrong: true },
  ]);
  assert.equal(h.soft.pinRetries, 8);
});

test('a PIN too short or too long to send is asked again without spending a try', async () => {
  const h = await harness({}, ['12', '1'.repeat(64), '1234']);
  await runCreate(h.hid, createOptions(), h.context);
  assert.deepEqual(h.asked, [
    { retries: 8, wrong: false },
    { retries: 8, wrong: true },
    { retries: 8, wrong: true },
  ]);
  assert.equal(h.soft.pinRetries, 8);
});

test('Cancel on the PIN sheet ends the request: NotAllowedError, cancelled', async () => {
  const h = await harness({}, [null]);
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'cancelled');
  assert.equal(h.soft.commands.includes(0x01), false);
});

test('no tries left: pin-blocked, at once on the next request without asking', async () => {
  const h = await harness({ maxPinRetries: 2 }, ['0000', '0000']);
  const err = await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'pin-blocked');
  assert.equal(err.status, 0x32);
  assert.equal(h.asked.length, 2);
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'pin-blocked');
  assert.equal(h.asked.length, 2, 'not asked again');
});

test('three wrong PINs in a row: pin-auth-blocked, and the next request says so without asking until the key is replugged', async () => {
  const h = await harness({}, ['0000', '0000', '0000']);
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'pin-auth-blocked');
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'pin-auth-blocked');
  assert.equal(h.asked.length, 3);
  h.soft.powerCycle();
  const again = await CtapHid.open(h.soft);
  const fresh = { ...h.context, askPin: () => Promise.resolve('1234') };
  await runCreate(again, createOptions(), fresh);
});

test('verification required and no PIN set: pin-not-set; a key that wants its PIN changed: pin-change', async () => {
  const none = await harness({ pin: null });
  await rejectsWith(runCreate(none.hid, createOptions({ uv: 'required' }), none.context), 'NotAllowedError', 'pin-not-set');
  const forced = await harness({ forcePINChange: true });
  await rejectsWith(runGet(forced.hid, getOptions([], { uv: 'required' }), forced.context), 'NotAllowedError', 'pin-change');
  assert.deepEqual(forced.asked, [], 'not asked: the key would refuse it');
});

test('the PIN token is used for its own request only: a second request asks again', async () => {
  const h = await harness({}, ['1234', '1234']);
  const made = await runCreate(h.hid, createOptions(), h.context);
  await runGet(h.hid, getOptions([ref(made.id)]), h.context);
  assert.equal(h.asked.length, 2);
});

// ----- the end of a request -----

test('Cancel while the key waits for a touch sends CTAPHID_CANCEL and ends the request: cancelled', async () => {
  const h = await harness({ touch: 'manual' });
  h.context.onTouch = () => h.controller.abort();
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'cancelled');
  assert.ok(h.soft.received.some((r) => r.command === Cmd.CANCEL && r.channel === h.hid.channel));
  assert.equal(h.soft.waitingForTouch, false);
});

test('a signal already aborted ends the request before the key hears anything', async () => {
  const h = await harness();
  h.controller.abort();
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'cancelled');
  assert.deepEqual(h.soft.commands, []);
});

test('Cancel while the PIN sheet is up ends the wait for it', async () => {
  const h = await harness();
  h.context.askPin = () => {
    queueMicrotask(() => h.controller.abort());
    return new Promise<string | null>(() => undefined);
  };
  await rejectsWith(runCreate(h.hid, createOptions(), h.context), 'NotAllowedError', 'cancelled');
});

test('a key that gives up waiting for a touch: denied', async () => {
  const h = await harness({ touch: 'never', touchTimeoutMs: 60 });
  await rejectsWith(runCreate(h.hid, createOptions({ uv: 'discouraged' }), h.context), 'NotAllowedError', 'denied');
});

test('the request’s time is the page’s timeout within Chromium’s bounds', () => {
  assert.equal(requestDeadlineMs(60_000), 180_000, 'at least three minutes');
  assert.equal(requestDeadlineMs(300_000), 300_000);
  assert.equal(requestDeadlineMs(1e10), 72_000_000, 'at most twenty hours');
  assert.equal(requestDeadlineMs(null), 72_000_000);
});
