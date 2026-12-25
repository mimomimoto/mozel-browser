// Orca's end-to-end encryption as Mozel speaks it (main/orca/e2ee.ts), held to Orca 1.4.271's own test vectors
// (`src/shared/remote-runtime/e2ee/mobile-e2ee-v2-fixtures.ts`, `mobile-e2ee-v2-framing.test.ts`) and to a whole
// handshake between Mozel's client half and the stand-in's host half; and the access link.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authText, b64, canonicalBytes, ClientHandshake, deriveSchedule, encodeTranscript, hostAccept, newKeyPair, openFrame, readAuthReply, sealFrame, validateHandshake, type Context } from '../src/main/orca/e2ee.ts';
import { readAccessPaste } from '../src/shared/orca-wire.ts';

const repeated = (byte: number): Uint8Array => new Uint8Array(32).fill(byte);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

test('the key schedule of Orca\'s normative vector: transcript, its hash, both keys and the session id', () => {
  const context: Context = { protocol: 'orca-mobile-e2ee', initiator: 'mobile', responder: 'desktop', transport: 'relay', relayHostId: 'AbCdEf0123_-xyZ9' };
  const hello = { type: 'e2ee_hello', v: 2, clientPublicKeyB64: b64(repeated(1)), clientNonceB64: b64(repeated(2)), capabilities: { framing: [2], payloadKinds: ['text', 'binary'] }, context };
  const ready = { type: 'e2ee_ready', v: 2, desktopPublicKeyB64: b64(repeated(3)), clientNonceB64: b64(repeated(2)), desktopNonceB64: b64(repeated(4)), selection: { framing: 2, payloadKinds: ['text', 'binary'] }, context };
  const handshake = validateHandshake(hello, ready);
  assert.ok(handshake);
  const transcript = encodeTranscript(handshake);
  assert.equal(transcript.length, 1347);
  const schedule = deriveSchedule({ sharedSecret: repeated(5), transcript, clientNonce: handshake.clientNonce, desktopNonce: handshake.desktopNonce });
  assert.equal(hex(schedule.transcriptHash), 'ca6385f8bbf64a223fdd59587bfb67e2373891ce9e6d85ab41df8b7a20a168e3');
  assert.equal(hex(schedule.mobileToDesktopKey), 'df17ff534df77fd3a30999f4e6200c8fcedefbb15d369301ca62c3cdfea9559a');
  assert.equal(hex(schedule.desktopToMobileKey), '71365fcf8212a6d63caf909ee28de3c8f689682ef298a374136055e0ab1cde4a');
  assert.equal(hex(schedule.sessionId), '339ae1f2bdff63481857d2813c2f19dd1f5aa4824705d5e5daeb25dae7b9196e');
  // What Orca refuses: another key set, a nonce not echoed, a context that differs, a key of the wrong length.
  assert.equal(validateHandshake({ ...hello, extra: 1 }, ready), null);
  assert.equal(validateHandshake(hello, { ...ready, clientNonceB64: b64(repeated(9)) }), null);
  assert.equal(validateHandshake(hello, { ...ready, context: { ...context, transport: 'direct' } }), null);
  assert.equal(validateHandshake({ ...hello, clientPublicKeyB64: 'AQ==' }, ready), null);
  assert.equal(canonicalBytes(b64(repeated(1)).replace(/=$/, ''), 32), null, 'padding is not optional');
});

test('a frame\'s nonce is the session id\'s first 12 bytes, the version, the direction, the kind, a zero and the counter', () => {
  const key = new Uint8Array(32).fill(7);
  const sessionId = new Uint8Array(32).fill(8);
  const payload = new TextEncoder().encode('e2ee-auth');
  const frame = sealFrame({ payload, key, sessionId, direction: 'mobile-to-desktop', kind: 'text', counter: 0n });
  assert.equal(hex(frame.subarray(0, 24)), '080808080808080808080808020000000000000000000000');
  assert.deepEqual(openFrame({ frame, key, sessionId, direction: 'mobile-to-desktop', kind: 'text', expectedCounter: 0n }), payload);
  assert.equal(openFrame({ frame, key, sessionId, direction: 'mobile-to-desktop', kind: 'text', expectedCounter: 1n }), null, 'another counter');
  assert.equal(openFrame({ frame, key, sessionId, direction: 'desktop-to-mobile', kind: 'text', expectedCounter: 0n }), null, 'the other direction');
  assert.equal(openFrame({ frame, key, sessionId, direction: 'mobile-to-desktop', kind: 'binary', expectedCounter: 0n }), null, 'the other kind');
  assert.equal(openFrame({ frame, key, sessionId: new Uint8Array(32).fill(9), direction: 'mobile-to-desktop', kind: 'text', expectedCounter: 0n }), null, 'another session');
  const third = sealFrame({ payload, key, sessionId, direction: 'mobile-to-desktop', kind: 'text', counter: 3n });
  assert.equal(hex(third.subarray(16, 24)), '0000000000000003');
});

test('a whole handshake: Mozel\'s hello, the host\'s ready, the sealed auth read by the host, frames both ways in order', () => {
  const host = newKeyPair();
  const client = new ClientHandshake(b64(host.publicKey));
  const accepted = hostAccept(client.helloText(), host);
  assert.ok(accepted);
  const channel = client.acceptReady(accepted.readyText);
  assert.ok(channel, 'the ready is accepted');
  assert.equal(channel.transcriptHashB64, accepted.channel.transcriptHashB64);
  // The auth frame: the token sealed, bound to the transcript, with the capabilities.
  const auth = JSON.parse(accepted.channel.openText(authText(channel, 'ab'.repeat(24), ['agent-session.structured.v1']))!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(auth).sort(), ['clientCapabilities', 'deviceToken', 'transcriptHashB64', 'type', 'v']);
  assert.equal(auth['transcriptHashB64'], channel.transcriptHashB64);
  assert.deepEqual(readAuthReply(channel.openText(accepted.channel.sealText(JSON.stringify({ type: 'e2ee_authenticated', v: 2, transcriptHashB64: channel.transcriptHashB64 }))), channel), { ok: true });
  assert.deepEqual(readAuthReply(channel.openText(accepted.channel.sealText(JSON.stringify({ type: 'e2ee_error', error: { code: 'unauthorized' } }))), channel), { ok: false, code: 'unauthorized' });
  // Frames count on each side: one taken out of order is refused and not counted.
  const a = channel.sealText('{"id":"1"}');
  const b = channel.sealText('{"id":"2"}');
  assert.equal(accepted.channel.openText(b), null);
  assert.equal(accepted.channel.openText(a), '{"id":"1"}');
  assert.equal(accepted.channel.openText(b), '{"id":"2"}');
  assert.equal(channel.openText('not base64!'), null);
  // A ready from another host (another key) is not accepted; a pinned key must be canonical.
  const other = new ClientHandshake(b64(newKeyPair().publicKey));
  assert.equal(other.acceptReady(hostAccept(other.helloText(), host)!.readyText), null);
  assert.throws(() => new ClientHandshake('short'));
});

test('an access link is taken for this machine only, with a runtime scope and no relay', () => {
  const offer = { v: 2, endpoint: 'ws://127.0.0.1:6768', deviceToken: 'ab'.repeat(24), publicKeyB64: b64(repeated(3)), pairedDeviceId: 'a0b1c2d3-0000-4000-8000-000000000000', scope: 'runtime' };
  const endpoint = (paste: ReturnType<typeof readAccessPaste>): string | null => (paste.ok ? paste.link.endpoint : null);
  const code = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.deepEqual(readAccessPaste(`orca://pair?code=${code(offer)}`), { ok: true, link: { endpoint: 'ws://127.0.0.1:6768', deviceToken: offer.deviceToken, publicKeyB64: offer.publicKeyB64, pairedDeviceId: offer.pairedDeviceId, scope: 'runtime' } });
  assert.equal(endpoint(readAccessPaste(`orca://pair#${code(offer)}`)), 'ws://127.0.0.1:6768');
  assert.equal(endpoint(readAccessPaste(code(offer))), 'ws://127.0.0.1:6768');
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, endpoint: 'ws://192.168.1.4:6768' })}`).ok, false, 'a link for another device');
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, endpoint: 'wss://host.ts.net:6768' })}`).ok, false);
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, scope: 'mobile' })}`).ok, false);
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, relay: { v: 1 } })}`).ok, false);
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, deviceToken: 'short' })}`).ok, false);
  assert.equal(readAccessPaste(`orca://pair?code=${code({ ...offer, v: 1 })}`).ok, false);
  assert.equal(readAccessPaste('hello').ok, false);
});
