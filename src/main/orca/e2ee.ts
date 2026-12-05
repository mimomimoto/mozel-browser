// Orca's end-to-end encryption of a paired socket (its "mobile E2EE v2", docs/SECURITY.md "The link to Orca"), as its
// own clients speak it in its source (`src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts`,
// `mobile-e2ee-v2-framing.ts`, `node/mobile-e2ee-v2-node-key-schedule.ts`, `paired-e2ee-v2-client-session.ts` of Orca
// 1.4.271), checked against its test vectors (tests/orca-e2ee.test.ts). NaCl from `tweetnacl` (the package Orca itself
// uses), the hashes and HKDF from Node.
//
// The dance: the client says hello in the clear (its X25519 public key and a nonce); the host answers ready in the clear
// (its public key, which the client checks against the one pinned at pairing, the nonce echoed and a nonce of its own).
// Both hash the transcript of those two frames, derive the shared secret (X25519) and expand it with HKDF-SHA256 into
// two keys (one per direction) and a session id. From then on every frame is `nonce || secretbox(header || payload)`,
// the nonce and header made of the session id, the direction, the kind and a counter that each side keeps per direction:
// nothing is replayed, reordered or dropped unseen. The device token goes inside the first sealed frame.

import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';

export type Direction = 'mobile-to-desktop' | 'desktop-to-mobile';
export type PayloadKind = 'text' | 'binary';
export type Transport = 'direct' | 'relay';

export const E2EE_PROTOCOL = 'orca-mobile-e2ee';
const TRANSCRIPT_DOMAIN = 'orca-mobile-e2ee/v2/transcript';
const SALT_LABEL = utf8('orca-mobile-e2ee/v2/salt\0');
const INFO_LABEL = utf8('orca-mobile-e2ee/v2/session\0');
const NONCE_LENGTH = 24;
const SESSION_ID_LENGTH = 32;
const HEADER_LENGTH = SESSION_ID_LENGTH + 1 + 1 + 8;
const FRAME_VERSION = 2;
const MAX_COUNTER = (1n << 64n) - 1n;
/** How long the host waits for the handshake (its `PAIRED_E2EE_HANDSHAKE_DEADLINE_MS`); Mozel waits as long. */
export const HANDSHAKE_DEADLINE_MS = 10_000;

export interface Context {
  protocol: typeof E2EE_PROTOCOL;
  initiator: 'mobile';
  responder: 'desktop';
  transport: Transport;
  relayHostId?: string;
}

export interface Hello {
  type: 'e2ee_hello';
  v: 2;
  clientPublicKeyB64: string;
  clientNonceB64: string;
  capabilities: { framing: [2]; payloadKinds: ['text', 'binary'] };
  context: Context;
}

export interface Ready {
  type: 'e2ee_ready';
  v: 2;
  desktopPublicKeyB64: string;
  clientNonceB64: string;
  desktopNonceB64: string;
  selection: { framing: 2; payloadKinds: ['text', 'binary'] };
  context: Context;
}

export interface Handshake {
  hello: Hello;
  ready: Ready;
  clientPublicKey: Uint8Array;
  desktopPublicKey: Uint8Array;
  clientNonce: Uint8Array;
  desktopNonce: Uint8Array;
}

export interface KeySchedule {
  mobileToDesktopKey: Uint8Array;
  desktopToMobileKey: Uint8Array;
  sessionId: Uint8Array;
  transcriptHash: Uint8Array;
}

export interface KeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export const newKeyPair = (): KeyPair => nacl.box.keyPair();

/** Standard base64 with padding, as Orca writes every key and nonce (it refuses any other spelling). */
export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/** Bytes of a canonical base64 string of `length` bytes; null for any other string. */
export function canonicalBytes(value: unknown, length: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length !== Math.ceil(length / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  return bytes.length === length && b64(bytes) === value ? bytes : null;
}

/** Any-length canonical base64 (a sealed frame), or null. */
export function canonicalFrame(value: string): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  return b64(bytes) === value ? bytes : null;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function uint32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const sha256 = (bytes: Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(bytes).digest());

function isExactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const own = Object.keys(value).sort();
  return own.length === keys.length && [...keys].sort().every((key, index) => key === own[index]);
}

function readContext(value: unknown): Context | null {
  if (!value || typeof value !== 'object') return null;
  const c = value as Record<string, unknown>;
  const relay = c['transport'] === 'relay';
  if (!isExactRecord(value, relay ? ['protocol', 'initiator', 'responder', 'transport', 'relayHostId'] : ['protocol', 'initiator', 'responder', 'transport'])) return null;
  if (c['protocol'] !== E2EE_PROTOCOL || c['initiator'] !== 'mobile' || c['responder'] !== 'desktop' || (c['transport'] !== 'direct' && c['transport'] !== 'relay')) return null;
  if (relay && (typeof c['relayHostId'] !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(c['relayHostId']))) return null;
  return value as unknown as Context;
}

const sameContext = (a: Context, b: Context): boolean => a.protocol === b.protocol && a.initiator === b.initiator && a.responder === b.responder && a.transport === b.transport && a.relayHostId === b.relayHostId;

/** Both frames of the handshake checked as Orca checks them (its `validateMobileE2EEV2Handshake`): exact keys, values, nonces. */
export function validateHandshake(helloValue: unknown, readyValue: unknown): Handshake | null {
  if (!isExactRecord(helloValue, ['type', 'v', 'clientPublicKeyB64', 'clientNonceB64', 'capabilities', 'context'])) return null;
  if (!isExactRecord(readyValue, ['type', 'v', 'desktopPublicKeyB64', 'clientNonceB64', 'desktopNonceB64', 'selection', 'context'])) return null;
  if (helloValue['type'] !== 'e2ee_hello' || helloValue['v'] !== 2 || readyValue['type'] !== 'e2ee_ready' || readyValue['v'] !== 2) return null;
  const caps = helloValue['capabilities'];
  if (!isExactRecord(caps, ['framing', 'payloadKinds']) || !Array.isArray(caps['framing']) || caps['framing'].length !== 1 || caps['framing'][0] !== 2 || !Array.isArray(caps['payloadKinds']) || caps['payloadKinds'].length !== 2 || caps['payloadKinds'][0] !== 'text' || caps['payloadKinds'][1] !== 'binary') return null;
  const sel = readyValue['selection'];
  if (!isExactRecord(sel, ['framing', 'payloadKinds']) || sel['framing'] !== 2 || !Array.isArray(sel['payloadKinds']) || sel['payloadKinds'].length !== 2 || sel['payloadKinds'][0] !== 'text' || sel['payloadKinds'][1] !== 'binary') return null;
  const helloContext = readContext(helloValue['context']);
  const readyContext = readContext(readyValue['context']);
  if (!helloContext || !readyContext || !sameContext(helloContext, readyContext)) return null;
  if (readyValue['clientNonceB64'] !== helloValue['clientNonceB64']) return null;
  const clientPublicKey = canonicalBytes(helloValue['clientPublicKeyB64'], 32);
  const desktopPublicKey = canonicalBytes(readyValue['desktopPublicKeyB64'], 32);
  const clientNonce = canonicalBytes(helloValue['clientNonceB64'], 32);
  const desktopNonce = canonicalBytes(readyValue['desktopNonceB64'], 32);
  if (!clientPublicKey || !desktopPublicKey || !clientNonce || !desktopNonce) return null;
  return { hello: helloValue as unknown as Hello, ready: readyValue as unknown as Ready, clientPublicKey, desktopPublicKey, clientNonce, desktopNonce };
}

/** The transcript both sides hash: 24 named fields, each `u32(len(name)) name u32(len(value)) value`, in Orca's order. */
export function encodeTranscript(handshake: Handshake): Uint8Array {
  const { hello, ready } = handshake;
  const numbers = (values: readonly number[]): Uint8Array => concat([uint32(values.length), ...values.map(uint32)]);
  const strings = (values: readonly string[]): Uint8Array => concat([uint32(values.length), ...values.flatMap((value) => [uint32(utf8(value).length), utf8(value)])]);
  const fields: Array<[string, Uint8Array]> = [
    ['domain', utf8(TRANSCRIPT_DOMAIN)],
    ['mobile-to-desktop.type', utf8(hello.type)],
    ['mobile-to-desktop.version', uint32(hello.v)],
    ['mobile-to-desktop.client-public-key', handshake.clientPublicKey],
    ['mobile-to-desktop.client-nonce', handshake.clientNonce],
    ['mobile-to-desktop.capabilities.framing', numbers(hello.capabilities.framing)],
    ['mobile-to-desktop.capabilities.payload-kinds', strings(hello.capabilities.payloadKinds)],
    ['mobile-to-desktop.context.protocol', utf8(hello.context.protocol)],
    ['mobile-to-desktop.context.initiator', utf8(hello.context.initiator)],
    ['mobile-to-desktop.context.responder', utf8(hello.context.responder)],
    ['mobile-to-desktop.context.transport', utf8(hello.context.transport)],
    ['mobile-to-desktop.context.relay-host-id', utf8(hello.context.relayHostId ?? '')],
    ['desktop-to-mobile.type', utf8(ready.type)],
    ['desktop-to-mobile.version', uint32(ready.v)],
    ['desktop-to-mobile.desktop-public-key', handshake.desktopPublicKey],
    ['desktop-to-mobile.client-nonce-echo', handshake.clientNonce],
    ['desktop-to-mobile.desktop-nonce', handshake.desktopNonce],
    ['desktop-to-mobile.selection.framing', uint32(ready.selection.framing)],
    ['desktop-to-mobile.selection.payload-kinds', strings(ready.selection.payloadKinds)],
    ['desktop-to-mobile.context.protocol', utf8(ready.context.protocol)],
    ['desktop-to-mobile.context.initiator', utf8(ready.context.initiator)],
    ['desktop-to-mobile.context.responder', utf8(ready.context.responder)],
    ['desktop-to-mobile.context.transport', utf8(ready.context.transport)],
    ['desktop-to-mobile.context.relay-host-id', utf8(ready.context.relayHostId ?? '')],
  ];
  return concat(fields.map(([name, value]) => concat([uint32(utf8(name).length), utf8(name), uint32(value.length), value])));
}

/** X25519 (NaCl's `box.before`: the shared secret both sides hold). */
export const sharedSecret = (ownSecretKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array => nacl.box.before(peerPublicKey, ownSecretKey);

/** The two keys and the session id (HKDF-SHA256 of the shared secret, salted with the nonces, bound to the transcript). */
export function deriveSchedule(args: { sharedSecret: Uint8Array; transcript: Uint8Array; clientNonce: Uint8Array; desktopNonce: Uint8Array }): KeySchedule {
  const transcriptHash = sha256(args.transcript);
  const salt = sha256(concat([SALT_LABEL, args.clientNonce, args.desktopNonce]));
  const info = concat([INFO_LABEL, transcriptHash]);
  const expanded = new Uint8Array(hkdfSync('sha256', args.sharedSecret, salt, info, 96));
  return { mobileToDesktopKey: expanded.slice(0, 32), desktopToMobileKey: expanded.slice(32, 64), sessionId: expanded.slice(64, 96), transcriptHash };
}

const directionByte = (direction: Direction): number => (direction === 'mobile-to-desktop' ? 0 : 1);
const kindByte = (kind: PayloadKind): number => (kind === 'text' ? 0 : 1);

function writeUint64(target: Uint8Array, offset: number, value: bigint): void {
  let rest = value;
  for (let index = 7; index >= 0; index -= 1) {
    target[offset + index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
}

function header(args: { sessionId: Uint8Array; direction: Direction; kind: PayloadKind; counter: bigint }): Uint8Array {
  const out = new Uint8Array(HEADER_LENGTH);
  out.set(args.sessionId, 0);
  out[SESSION_ID_LENGTH] = directionByte(args.direction);
  out[SESSION_ID_LENGTH + 1] = kindByte(args.kind);
  writeUint64(out, SESSION_ID_LENGTH + 2, args.counter);
  return out;
}

function nonce(args: { sessionId: Uint8Array; direction: Direction; kind: PayloadKind; counter: bigint }): Uint8Array {
  const out = new Uint8Array(NONCE_LENGTH);
  out.set(args.sessionId.subarray(0, 12), 0);
  out[12] = FRAME_VERSION;
  out[13] = directionByte(args.direction);
  out[14] = kindByte(args.kind);
  out[15] = 0;
  writeUint64(out, 16, args.counter);
  return out;
}

function check(key: Uint8Array, sessionId: Uint8Array, counter: bigint): void {
  if (key.length !== nacl.secretbox.keyLength) throw new Error(`Invalid E2EE key length: ${key.length}`);
  if (sessionId.length !== SESSION_ID_LENGTH) throw new Error(`Invalid E2EE session id length: ${sessionId.length}`);
  if (counter < 0n || counter > MAX_COUNTER) throw new Error(`Invalid E2EE counter: ${counter}`);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function sealFrame(args: { payload: Uint8Array; key: Uint8Array; sessionId: Uint8Array; direction: Direction; kind: PayloadKind; counter: bigint }): Uint8Array {
  check(args.key, args.sessionId, args.counter);
  const n = nonce(args);
  return concat([n, nacl.secretbox(concat([header(args), args.payload]), n, args.key)]);
}

export function openFrame(args: { frame: Uint8Array; key: Uint8Array; sessionId: Uint8Array; direction: Direction; kind: PayloadKind; expectedCounter: bigint }): Uint8Array | null {
  check(args.key, args.sessionId, args.expectedCounter);
  if (args.frame.length < NONCE_LENGTH + nacl.secretbox.overheadLength + HEADER_LENGTH) return null;
  const expected = { sessionId: args.sessionId, direction: args.direction, kind: args.kind, counter: args.expectedCounter };
  const n = nonce(expected);
  if (!equalBytes(args.frame.subarray(0, NONCE_LENGTH), n)) return null;
  const plain = nacl.secretbox.open(args.frame.subarray(NONCE_LENGTH), n, args.key);
  if (!plain) return null;
  if (!equalBytes(plain.subarray(0, HEADER_LENGTH), header(expected))) return null;
  return plain.slice(HEADER_LENGTH);
}

/**
 * One side of a paired socket after the handshake: seals what this side sends, opens what the other sent, each with its
 * own counter. `role` says which side this is (Mozel is the client; the stand-in in the tests plays the host).
 */
export class SealedChannel {
  private inbound = 0n;
  private outbound = 0n;
  private readonly schedule: KeySchedule;
  private readonly role: 'client' | 'host';
  constructor(schedule: KeySchedule, role: 'client' | 'host') {
    this.schedule = schedule;
    this.role = role;
  }

  get transcriptHashB64(): string {
    return b64(this.schedule.transcriptHash);
  }

  private get outDirection(): Direction {
    return this.role === 'client' ? 'mobile-to-desktop' : 'desktop-to-mobile';
  }

  sealText(plaintext: string): string {
    const direction = this.outDirection;
    const key = direction === 'mobile-to-desktop' ? this.schedule.mobileToDesktopKey : this.schedule.desktopToMobileKey;
    const frame = sealFrame({ payload: utf8(plaintext), key, sessionId: this.schedule.sessionId, direction, kind: 'text', counter: this.outbound });
    this.outbound += 1n;
    return b64(frame);
  }

  /** The words of a sealed text frame; null for one that is not the next frame of the other side (it is not counted). */
  openText(frameB64: string): string | null {
    const frame = canonicalFrame(frameB64);
    if (!frame) return null;
    const direction: Direction = this.role === 'client' ? 'desktop-to-mobile' : 'mobile-to-desktop';
    const key = direction === 'mobile-to-desktop' ? this.schedule.mobileToDesktopKey : this.schedule.desktopToMobileKey;
    const plain = openFrame({ frame, key, sessionId: this.schedule.sessionId, direction, kind: 'text', expectedCounter: this.inbound });
    if (!plain) return null;
    this.inbound += 1n;
    return new TextDecoder().decode(plain);
  }
}

/** The client's half of the handshake: a hello to send, the ready to accept against the pinned host key. */
export class ClientHandshake {
  readonly hello: Hello;
  private readonly secretKey: Uint8Array;
  private readonly pinned: Uint8Array;

  constructor(hostPublicKeyB64: string, keyPair: KeyPair = newKeyPair(), clientNonce: Uint8Array = new Uint8Array(randomBytes(32))) {
    const pinned = canonicalBytes(hostPublicKeyB64, 32);
    if (!pinned) throw new Error('The pairing link names no key of Orca’s');
    this.pinned = pinned;
    this.secretKey = keyPair.secretKey;
    this.hello = { type: 'e2ee_hello', v: 2, clientPublicKeyB64: b64(keyPair.publicKey), clientNonceB64: b64(clientNonce), capabilities: { framing: [2], payloadKinds: ['text', 'binary'] }, context: { protocol: E2EE_PROTOCOL, initiator: 'mobile', responder: 'desktop', transport: 'direct' } };
  }

  helloText(): string {
    return JSON.stringify(this.hello);
  }

  /** The channel, once the ready is Orca's answer to this hello and its key is the pinned one; null otherwise. */
  acceptReady(readyText: string): SealedChannel | null {
    let ready: unknown;
    try {
      ready = JSON.parse(readyText);
    } catch {
      return null;
    }
    const handshake = validateHandshake(this.hello, ready);
    if (!handshake || !equalBytes(handshake.desktopPublicKey, this.pinned)) return null;
    const schedule = deriveSchedule({ sharedSecret: sharedSecret(this.secretKey, this.pinned), transcript: encodeTranscript(handshake), clientNonce: handshake.clientNonce, desktopNonce: handshake.desktopNonce });
    return new SealedChannel(schedule, 'client');
  }
}

/** The first sealed frame: the device token, bound to this socket's transcript, with what Mozel can read. */
export function authText(channel: SealedChannel, deviceToken: string, clientCapabilities: readonly string[]): string {
  return channel.sealText(JSON.stringify({ type: 'e2ee_auth', v: 2, transcriptHashB64: channel.transcriptHashB64, deviceToken, clientCapabilities }));
}

/** The host's answer to the auth frame: taken in, or refused with Orca's code. */
export function readAuthReply(plaintext: string | null, channel: SealedChannel): { ok: true } | { ok: false; code: string } {
  if (plaintext === null) return { ok: false, code: 'not_sealed' };
  let reply: Record<string, unknown>;
  try {
    reply = JSON.parse(plaintext) as Record<string, unknown>;
  } catch {
    return { ok: false, code: 'not_json' };
  }
  if (reply['type'] === 'e2ee_authenticated' && reply['v'] === 2 && reply['transcriptHashB64'] === channel.transcriptHashB64) return { ok: true };
  const error = reply['error'] && typeof reply['error'] === 'object' ? (reply['error'] as Record<string, unknown>) : {};
  return { ok: false, code: typeof error['code'] === 'string' ? error['code'] : typeof reply['type'] === 'string' ? reply['type'] : 'unknown' };
}

/**
 * The host's half, for the stand-in in the tests (e2e/fixtures/orca-fake.mjs plays Orca): the hello read, a ready made
 * with the host's key pair, the channel in the host's role.
 */
export function hostAccept(helloText: string, hostKeys: KeyPair, desktopNonce: Uint8Array = new Uint8Array(randomBytes(32))): { readyText: string; channel: SealedChannel } | null {
  let hello: unknown;
  try {
    hello = JSON.parse(helloText);
  } catch {
    return null;
  }
  const h = hello as Record<string, unknown>;
  const ready: Ready = { type: 'e2ee_ready', v: 2, desktopPublicKeyB64: b64(hostKeys.publicKey), clientNonceB64: String(h['clientNonceB64']), desktopNonceB64: b64(desktopNonce), selection: { framing: 2, payloadKinds: ['text', 'binary'] }, context: h['context'] as Context };
  const handshake = validateHandshake(hello, ready);
  if (!handshake) return null;
  const schedule = deriveSchedule({ sharedSecret: sharedSecret(hostKeys.secretKey, handshake.clientPublicKey), transcript: encodeTranscript(handshake), clientNonce: handshake.clientNonce, desktopNonce: handshake.desktopNonce });
  return { readyText: JSON.stringify(ready), channel: new SealedChannel(schedule, 'host') };
}
