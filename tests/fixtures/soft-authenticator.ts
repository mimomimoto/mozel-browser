// A software security key for the unit tests of Mozel's own WebAuthn path (src/main/fido/). It speaks CTAPHID and
// CTAP2 over the same HidTransport interface the chrome page's WebHID relay implements, so the client can be tested end
// to end without hardware.
//
// It is a stand-in, not a recording of a real key: its behaviour is written from the text of the CTAP 2.1 Proposed
// Standard with its errata ("authenticatorMakeCredential Algorithm", "authenticatorGetAssertion Algorithm",
// "authenticatorGetNextAssertion", "authenticatorGetInfo", "authenticatorClientPIN", "PIN/UV Auth Protocol One/Two",
// "USB Human Interface Device"), step by step where the spec gives steps. Where the spec leaves room it takes the plain
// reading and says so. A real key may differ in exactly those places; this one only proves the client keeps the spec.
//
// To keep the two sides honest, nothing of the client's CTAPHID framing or PIN protocols is reused here: framing,
// ECDH (node's ECDH class, not KeyObjects), HKDF (RFC 5869 from HMAC), AES-CBC and HMAC are written again. Only the
// CBOR codec is shared (it has tests of its own against RFC 8949's examples).
//
// What it covers: INIT on the broadcast channel and on a channel, PING, WINK, CANCEL, KEEPALIVE (processing, then
// up-needed until it is touched), CTAPHID errors (busy, wrong sequence, wrong channel, wrong length, unknown command);
// getInfo; clientPIN getPINRetries, getKeyAgreement, getPinToken, getPinUvAuthTokenUsingPinWithPermissions and
// getUVRetries, with protocols one and two, a settable PIN, a retry counter, three-in-a-row blocking until a power
// cycle and forcePINChange; makeCredential with ES256 only and "packed" self attestation, discoverable or not, the
// exclude list, makeCredUvNotRqd; getAssertion with an allow list or discoverable credentials, silent requests
// ("up" false) and getNextAssertion; alwaysUv; credProtect. CTAP2.0 behaviour (no pinUvAuthToken, getPinToken only) by
// `versions`; with `U2F_V2` among them U2F_AUTHENTICATE over CTAPHID_MSG ("U2F Raw Message Formats" 1.2: check-only, and
// a signature that is refused with 0x6985 until the key is touched) for accounts made by `registerOlder`.
// What it does not: setPIN and changePIN, built-in user verification, other extensions, enterprise attestation,
// credential management, large blobs, the pinUvAuthToken timers, U2F_REGISTER and CTAPHID_LOCK.
// (Since 2026-12-23 it was held against the firmware of two real keys, CanoKey and Solo 1: there an INIT that comes while
// another channel's request is worked on is answered ERR_CHANNEL_BUSY, as here now.)

import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, generateKeyPairSync, randomBytes, sign, timingSafeEqual, type ECDH, type KeyObject } from 'node:crypto';
import { decode, encode, type CborKey, type CborMap, type CborValue } from '../../src/main/fido/cbor.ts';
import type { HidTransport } from '../../src/main/fido/ctaphid.ts';

// ----- the spec's numbers, written out again here ----------------------------------------------------------

const REPORT = 64;
const BROADCAST = 0xffffffff;
const HID = { PING: 0x01, MSG: 0x03, LOCK: 0x04, INIT: 0x06, WINK: 0x08, CBOR: 0x10, CANCEL: 0x11, KEEPALIVE: 0x3b, ERROR: 0x3f } as const;
const HID_ERR = { INVALID_CMD: 0x01, INVALID_LEN: 0x03, INVALID_SEQ: 0x04, CHANNEL_BUSY: 0x06, INVALID_CHANNEL: 0x0b } as const;
const STATUS_PROCESSING = 1;
const STATUS_UPNEEDED = 2;
const CAPABILITY_CBOR = 0x04;
const CAPABILITY_NMSG = 0x08;

const ST = {
  OK: 0x00,
  INVALID_COMMAND: 0x01,
  INVALID_PARAMETER: 0x02,
  CBOR_UNEXPECTED_TYPE: 0x11,
  INVALID_CBOR: 0x12,
  MISSING_PARAMETER: 0x14,
  CREDENTIAL_EXCLUDED: 0x19,
  UNSUPPORTED_ALGORITHM: 0x26,
  OPERATION_DENIED: 0x27,
  UNSUPPORTED_OPTION: 0x2b,
  INVALID_OPTION: 0x2c,
  KEEPALIVE_CANCEL: 0x2d,
  NO_CREDENTIALS: 0x2e,
  NOT_ALLOWED: 0x30,
  PIN_INVALID: 0x31,
  PIN_BLOCKED: 0x32,
  PIN_AUTH_INVALID: 0x33,
  PIN_AUTH_BLOCKED: 0x34,
  PIN_NOT_SET: 0x35,
  PUAT_REQUIRED: 0x36,
  PIN_POLICY_VIOLATION: 0x37,
  REQUEST_TOO_LARGE: 0x39,
  INVALID_SUBCOMMAND: 0x3e,
  UNAUTHORIZED_PERMISSION: 0x40,
} as const;

const MC = 0x01;
const GA = 0x02;
const DEFINED_PERMISSIONS = 0x3f;

// ----- options and state ----------------------------------------------------------------------------------

export type TouchMode = 'auto' | 'manual' | 'never';

export interface SoftAuthenticatorOptions {
  /** ['FIDO_2_0'] makes a CTAP2.0 key: no pinUvAuthToken, getPinToken only, no makeCredUvNotRqd. */
  versions?: string[];
  /** Whether the key takes a PIN at all ("clientPin" present in getInfo). */
  clientPin?: boolean;
  /** The PIN, or null for none set yet. */
  pin?: string | null;
  pinUvAuthProtocols?: number[];
  maxPinRetries?: number;
  /** Protocol one's pinUvAuthToken: 16 or 32 bytes. */
  tokenLengthOne?: 16 | 32;
  forcePINChange?: boolean;
  rk?: boolean;
  makeCredUvNotRqd?: boolean;
  /** The key verifies its user for everything ("alwaysUv"). */
  alwaysUv?: boolean;
  /** The key knows the credProtect extension. */
  credProtect?: boolean;
  aaguid?: Uint8Array;
  maxMsgSize?: number;
  maxCredentialCountInList?: number | null;
  maxCredentialIdLength?: number | null;
  /** Answers getUVRetries with this (a key with built-in verification would); null: an invalid subcommand. */
  uvRetries?: number | null;
  /** 'auto': touched after `autoTouchAfter` up-needed keepalives; 'manual': only by touch(); 'never': it times out. */
  touch?: TouchMode;
  autoTouchAfter?: number;
  keepaliveMs?: number;
  /** How long the key waits for a touch before it gives up (the spec: at least 10 s; tests use less). */
  touchTimeoutMs?: number;
}

export interface SoftCredential {
  id: Uint8Array;
  rpId: string;
  userId: Uint8Array | null;
  userName: string | null;
  displayName: string | null;
  discoverable: boolean;
  /** The credProtect level: 2 is not listed without verification, 3 is not known without it. */
  protection: number;
  privateKey: KeyObject;
  /** Creation order: getAssertion lists discoverable credentials newest first. */
  serial: number;
}

interface TokenState {
  token: Buffer;
  permissions: number;
  rpId: string | null;
  inUse: boolean;
  userVerified: boolean;
  userPresent: boolean;
}

interface AssertionState {
  rpId: string;
  clientDataHash: Uint8Array;
  credentials: SoftCredential[];
  counter: number;
  uv: boolean;
  up: boolean;
  at: number;
}

class Status extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`status 0x${code.toString(16)}`);
    this.code = code;
  }
}

function fail(code: number): never {
  throw new Status(code);
}

// ----- the PIN/UV auth protocols, authenticator side ---------------------------------------------------------

const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();
const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac('sha256', key).update(data).digest();

/** RFC 5869 with SHA-256 and L = 32: one round of expand. */
function hkdf32(ikm: Uint8Array, salt: Uint8Array, info: string): Buffer {
  const prk = hmac(salt, ikm);
  return hmac(prk, Buffer.concat([Buffer.from(info, 'utf8'), Buffer.from([1])]));
}

function aesCbc(decrypting: boolean, key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer | null {
  if (data.length % 16 !== 0) return null;
  const cipher = decrypting ? createDecipheriv('aes-256-cbc', key, iv) : createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

class DeviceProtocol {
  readonly version: 1 | 2;
  private ecdh: ECDH;
  state: TokenState;
  private readonly tokenLength: number;

  constructor(version: 1 | 2, tokenLength: number) {
    this.version = version;
    this.tokenLength = tokenLength;
    this.ecdh = createECDH('prime256v1');
    this.ecdh.generateKeys();
    this.state = this.freshState();
  }

  private freshState(): TokenState {
    return { token: randomBytes(this.tokenLength), permissions: 0, rpId: null, inUse: false, userVerified: false, userPresent: false };
  }

  regenerate(): void {
    this.ecdh = createECDH('prime256v1');
    this.ecdh.generateKeys();
  }

  resetPinUvAuthToken(): void {
    this.state = this.freshState();
  }

  getPublicKey(): CborMap {
    const point = this.ecdh.getPublicKey();
    return new Map<CborKey, CborValue>([
      [1, 2],
      [3, -25],
      [-1, 1],
      [-2, new Uint8Array(point.subarray(1, 33))],
      [-3, new Uint8Array(point.subarray(33, 65))],
    ]);
  }

  /** ecdh(peerCoseKey) then kdf(Z); null on a key that does not parse or is not on the curve. */
  decapsulate(peer: CborValue | undefined): Buffer | null {
    if (!(peer instanceof Map)) return null;
    const x = peer.get(-2);
    const y = peer.get(-3);
    if (peer.get(1) !== 2 || peer.get(-1) !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) return null;
    let z: Buffer;
    try {
      z = this.ecdh.computeSecret(Buffer.concat([Buffer.from([4]), x, y]));
    } catch {
      return null;
    }
    if (this.version === 1) return sha256(z);
    const salt = Buffer.alloc(32);
    return Buffer.concat([hkdf32(z, salt, 'CTAP2 HMAC key'), hkdf32(z, salt, 'CTAP2 AES key')]);
  }

  encrypt(shared: Buffer, plaintext: Uint8Array): Buffer {
    if (this.version === 1) return aesCbc(false, shared, Buffer.alloc(16), plaintext)!;
    const iv = randomBytes(16);
    return Buffer.concat([iv, aesCbc(false, shared.subarray(32), iv, plaintext)!]);
  }

  decrypt(shared: Buffer, ciphertext: Uint8Array): Buffer | null {
    if (this.version === 1) return aesCbc(true, shared, Buffer.alloc(16), ciphertext);
    if (ciphertext.length < 16) return null;
    return aesCbc(true, shared.subarray(32), ciphertext.subarray(0, 16), ciphertext.subarray(16));
  }

  /** verify(key, message, signature) with the current pinUvAuthToken as the key. */
  verifyToken(message: Uint8Array, signature: Uint8Array): boolean {
    if (!this.state.inUse) return false;
    const mac = hmac(this.state.token, message);
    const expected = this.version === 1 ? mac.subarray(0, 16) : mac;
    return signature.length === expected.length && timingSafeEqual(signature, expected);
  }

  beginUsingPinUvAuthToken(userIsPresent: boolean): void {
    this.state.userPresent = userIsPresent;
    this.state.userVerified = true;
    this.state.inUse = true;
  }

  /** clearUserPresentFlag, clearUserVerifiedFlag and clearPinUvAuthTokenPermissionsExceptLbw. */
  consume(): void {
    if (!this.state.inUse) return;
    this.state.userPresent = false;
    this.state.userVerified = false;
    this.state.permissions &= 0x10;
  }
}

// ----- the key ---------------------------------------------------------------------------------------------

const readU32 = (bytes: Uint8Array, at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
};

interface Processing {
  channel: number;
  cancel: () => void;
}

export class SoftAuthenticator implements HidTransport {
  readonly options: Required<SoftAuthenticatorOptions>;
  /** Every initialisation packet the host sent: channel and command. */
  readonly received: Array<{ channel: number; command: number }> = [];
  /** Every CTAP command byte the key processed, in order. */
  readonly commands: number[] = [];
  readonly credentials: SoftCredential[] = [];
  /** Accounts made the older way (U2F): each belongs to the SHA-256 of an AppID. */
  private readonly older: Array<{ id: Buffer; application: Buffer; privateKey: KeyObject }> = [];
  /** When a signature of the older way was last asked for without a touch; a touch is good for the next one. */
  private olderAskedAt = 0;
  private olderAsked = 0;
  private olderTouched = false;

  private readonly listeners = new Set<(report: Uint8Array) => void>();
  private readonly channels = new Set<number>();
  private assembly: { channel: number; command: number; data: Buffer; filled: number; seq: number } | null = null;
  private processing: Processing | null = null;
  private readonly protocols = new Map<number, DeviceProtocol>();
  private pinHash: Buffer | null = null;
  pinRetries: number;
  private consecutiveMismatches = 0;
  /** Three wrong PINs in a row: PIN operations answer PIN_AUTH_BLOCKED until a power cycle. */
  pinAuthBlocked = false;
  private assertionState: AssertionState | null = null;
  private signCount = 0;
  private serial = 0;
  private touchWaiters: Array<() => void> = [];

  constructor(options: SoftAuthenticatorOptions = {}) {
    this.options = {
      versions: ['FIDO_2_0', 'FIDO_2_1'],
      clientPin: true,
      pin: null,
      pinUvAuthProtocols: [2, 1],
      maxPinRetries: 8,
      tokenLengthOne: 32,
      forcePINChange: false,
      rk: true,
      makeCredUvNotRqd: true,
      alwaysUv: false,
      credProtect: false,
      aaguid: Uint8Array.from([0x5a, 0x0f, 0x75, 0x31, 0x88, 0x13, 0x4c, 0x2b, 0x9f, 0x01, 0x6e, 0xd1, 0x2a, 0x7c, 0x44, 0x90]),
      maxMsgSize: 1200,
      maxCredentialCountInList: 8,
      maxCredentialIdLength: 128,
      uvRetries: null,
      touch: 'auto',
      autoTouchAfter: 2,
      keepaliveMs: 5,
      touchTimeoutMs: 2_000,
      ...options,
    };
    this.pinRetries = this.options.maxPinRetries;
    for (const version of this.options.pinUvAuthProtocols) {
      if (version === 1) this.protocols.set(1, new DeviceProtocol(1, this.options.tokenLengthOne));
      if (version === 2) this.protocols.set(2, new DeviceProtocol(2, 32));
    }
    if (this.options.pin !== null) this.setPin(this.options.pin);
  }

  private get ctap21(): boolean {
    return this.options.versions.includes('FIDO_2_1');
  }

  /** "Protected by some form of user verification": a PIN is set (CTAP2.1 also needs the pinUvAuthToken feature). */
  private get protectedByUv(): boolean {
    return this.options.clientPin && this.pinHash !== null;
  }

  // ----- test controls -----

  /** Sets the PIN as setPIN would leave it (LEFT(SHA-256(PIN), 16), retries at their maximum); null clears it. */
  setPin(pin: string | null): void {
    this.pinHash = pin === null ? null : sha256(Buffer.from(pin.normalize('NFC'), 'utf8')).subarray(0, 16);
    this.pinRetries = this.options.maxPinRetries;
    this.consecutiveMismatches = 0;
  }

  /** An account registered with this key the older way, for the site's AppID: its id and its public key (SPKI, DER). */
  registerOlder(appid: string): { id: Uint8Array; publicKey: Uint8Array } {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const id = randomBytes(64);
    this.older.push({ id, application: sha256(Buffer.from(appid, 'utf8')), privateKey });
    return { id: new Uint8Array(id), publicKey: new Uint8Array(publicKey.export({ format: 'der', type: 'spki' })) };
  }

  /** The user touches the key. */
  touch(): void {
    if (Date.now() - this.olderAskedAt < 1_000) this.olderTouched = true;
    const waiters = this.touchWaiters;
    this.touchWaiters = [];
    for (const resume of waiters) resume();
  }

  /** Unplugged and plugged in again: PIN blocking that needs a power cycle ends, keys and tokens are new. */
  powerCycle(): void {
    this.pinAuthBlocked = false;
    this.consecutiveMismatches = 0;
    for (const protocol of this.protocols.values()) {
      protocol.regenerate();
      protocol.resetPinUvAuthToken();
    }
    this.assertionState = null;
    this.channels.clear();
    this.assembly = null;
    this.processing?.cancel();
    this.processing = null;
  }

  /** A report from the key as it is, for tests of what the host ignores. */
  emitRaw(report: Uint8Array): void {
    this.emit(report);
  }

  get waitingForTouch(): boolean {
    return this.touchWaiters.length > 0 || (!this.olderTouched && Date.now() - this.olderAskedAt < 1_000);
  }

  // ----- HidTransport -----

  send(report: Uint8Array): Promise<void> {
    const copy = Uint8Array.from(report);
    setImmediate(() => this.receive(copy));
    return Promise.resolve();
  }

  onReport(listener: (report: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(report: Uint8Array): void {
    for (const listener of [...this.listeners]) listener(report);
  }

  /** Frames a response as the spec lays packets out (unused bytes zero). */
  private respond(channel: number, command: number, payload: Uint8Array): void {
    const first = Buffer.alloc(REPORT);
    u32(channel).copy(first, 0);
    first[4] = 0x80 | command;
    first.writeUInt16BE(payload.length, 5);
    Buffer.from(payload.subarray(0, REPORT - 7)).copy(first, 7);
    this.emit(new Uint8Array(first));
    for (let at = REPORT - 7, seq = 0; at < payload.length; at += REPORT - 5, seq += 1) {
      const packet = Buffer.alloc(REPORT);
      u32(channel).copy(packet, 0);
      packet[4] = seq;
      Buffer.from(payload.subarray(at, at + REPORT - 5)).copy(packet, 5);
      this.emit(new Uint8Array(packet));
    }
  }

  private hidError(channel: number, code: number): void {
    this.respond(channel, HID.ERROR, Uint8Array.of(code));
  }

  // ----- CTAPHID, device side -----

  private receive(report: Uint8Array): void {
    if (report.length !== REPORT) return;
    const channel = readU32(report, 0);
    const marker = report[4]!;
    if (marker & 0x80) {
      const command = marker & 0x7f;
      const length = (report[5]! << 8) | report[6]!;
      this.received.push({ channel, command });
      if (channel === BROADCAST) {
        if (command !== HID.INIT) return this.hidError(channel, HID_ERR.INVALID_CHANNEL);
        if (length !== 8) return this.hidError(channel, HID_ERR.INVALID_LEN);
        if (this.processing) return this.hidError(channel, HID_ERR.CHANNEL_BUSY);
        let allocated: number;
        do allocated = randomBytes(4).readUInt32BE(0);
        while (allocated === 0 || allocated === BROADCAST || this.channels.has(allocated));
        this.channels.add(allocated);
        return this.respond(BROADCAST, HID.INIT, this.initAnswer(report.subarray(7, 15), allocated));
      }
      if (!this.channels.has(channel)) return this.hidError(channel, HID_ERR.INVALID_CHANNEL);
      if (command === HID.CANCEL) {
        // Never answered itself; the cancelled request answers KEEPALIVE_CANCEL.
        if (this.processing?.channel === channel) this.processing.cancel();
        return;
      }
      if (command === HID.INIT) {
        // Re-synchronisation: whatever this channel had in flight is dropped, unanswered.
        if (this.assembly?.channel === channel) this.assembly = null;
        if (this.processing?.channel === channel) {
          this.processing.cancel();
          this.processing = null;
        }
        if (length !== 8) return this.hidError(channel, HID_ERR.INVALID_LEN);
        return this.respond(channel, HID.INIT, this.initAnswer(report.subarray(7, 15), channel));
      }
      const busyWith = this.assembly?.channel ?? this.processing?.channel;
      if (busyWith !== undefined && busyWith !== channel) return this.hidError(channel, HID_ERR.CHANNEL_BUSY);
      if (this.processing) return this.hidError(channel, HID_ERR.CHANNEL_BUSY);
      if (this.assembly) {
        this.assembly = null;
        return this.hidError(channel, HID_ERR.INVALID_SEQ);
      }
      if (length > REPORT - 7 + 128 * (REPORT - 5)) return this.hidError(channel, HID_ERR.INVALID_LEN);
      this.assembly = { channel, command, data: Buffer.alloc(length), filled: 0, seq: 0 };
      const take = Math.min(REPORT - 7, length);
      Buffer.from(report.subarray(7, 7 + take)).copy(this.assembly.data, 0);
      this.assembly.filled = take;
    } else {
      // A continuation with no message begun is ignored.
      if (!this.assembly || this.assembly.channel !== channel) return;
      if (marker !== this.assembly.seq) {
        this.assembly = null;
        return this.hidError(channel, HID_ERR.INVALID_SEQ);
      }
      this.assembly.seq += 1;
      const take = Math.min(REPORT - 5, this.assembly.data.length - this.assembly.filled);
      Buffer.from(report.subarray(5, 5 + take)).copy(this.assembly.data, this.assembly.filled);
      this.assembly.filled += take;
    }
    if (this.assembly.filled < this.assembly.data.length) return;
    const { channel: from, command, data } = this.assembly;
    this.assembly = null;
    this.dispatch(from, command, data);
  }

  private initAnswer(nonce: Uint8Array, channel: number): Uint8Array {
    return new Uint8Array(Buffer.concat([Buffer.from(nonce), u32(channel), Buffer.from([2, 1, 0, 0, CAPABILITY_CBOR | CAPABILITY_NMSG])]));
  }

  private dispatch(channel: number, command: number, data: Buffer): void {
    if (command === HID.PING) return this.respond(channel, HID.PING, data);
    if (command === HID.WINK) return this.respond(channel, HID.WINK, new Uint8Array(0));
    if (command === HID.MSG && this.options.versions.includes('U2F_V2')) return this.respond(channel, HID.MSG, this.olderAnswer(data));
    if (command !== HID.CBOR) return this.hidError(channel, HID_ERR.INVALID_CMD);
    if (data.length === 0) return this.hidError(channel, HID_ERR.INVALID_LEN);
    let cancelled = false;
    const cancelHooks: Array<() => void> = [];
    const processing: Processing = {
      channel,
      cancel: () => {
        cancelled = true;
        for (const hook of cancelHooks.splice(0)) hook();
      },
    };
    this.processing = processing;
    const context: RequestContext = {
      keepalive: (status) => {
        if (this.processing === processing) this.respond(channel, HID.KEEPALIVE, Uint8Array.of(status));
      },
      cancelled: () => cancelled,
      onCancel: (hook) => cancelHooks.push(hook),
    };
    void this.ctap(data, context).then((answer) => {
      // A request dropped by INIT on its channel, or by a power cycle, is not answered.
      if (this.processing !== processing) return;
      this.processing = null;
      this.respond(channel, HID.CBOR, answer);
    });
  }

  // ----- the older way (U2F) -----

  private olderAnswer(data: Buffer): Uint8Array {
    const status = (code: number): Uint8Array => Uint8Array.of(code >> 8, code & 0xff);
    // Extended length only, as over USB: class, instruction, P1, P2, three bytes of length, the data, two of the answer's.
    if (data.length < 7 || data[0] !== 0 || data[4] !== 0) return status(0x6e00);
    if (data[1] !== 0x02) return status(0x6d00);
    const length = data.readUInt16BE(5);
    const body = data.subarray(7, 7 + length);
    if (body.length !== length || length < 65 || body[64] !== length - 65) return status(0x6700);
    const known = this.older.find((one) => one.application.equals(body.subarray(32, 64)) && one.id.equals(body.subarray(65)));
    if (!known) return status(0x6a80);
    if (data[2] === 0x07) return status(0x6985);
    if (data[2] !== 0x03) return status(0x6a80);
    this.olderAsked += 1;
    if (this.options.touch === 'auto' && this.olderAsked > this.options.autoTouchAfter) this.olderTouched = true;
    if (!this.olderTouched) {
      this.olderAskedAt = Date.now();
      return status(0x6985);
    }
    this.olderTouched = false;
    this.olderAsked = 0;
    this.olderAskedAt = 0;
    this.signCount += 1;
    const head = Buffer.concat([Buffer.of(0x01), u32(this.signCount)]);
    const signature = sign('sha256', Buffer.concat([known.application, head, body.subarray(0, 32)]), known.privateKey);
    return new Uint8Array(Buffer.concat([head, signature, Buffer.from([0x90, 0x00])]));
  }

  // ----- CTAP2 -----

  private async ctap(data: Buffer, context: RequestContext): Promise<Uint8Array> {
    const command = data[0]!;
    this.commands.push(command);
    if (command !== 0x08) this.assertionState = null;
    try {
      if (data.length > this.options.maxMsgSize) fail(ST.REQUEST_TOO_LARGE);
      let params: CborMap = new Map();
      if (data.length > 1) {
        let value: CborValue;
        try {
          value = decode(data.subarray(1));
        } catch {
          return fail(ST.INVALID_CBOR);
        }
        if (!(value instanceof Map)) fail(ST.CBOR_UNEXPECTED_TYPE);
        params = value as CborMap;
      }
      let result: CborMap | null;
      switch (command) {
        case 0x01:
          result = await this.makeCredential(params, context);
          break;
        case 0x02:
          result = await this.getAssertion(params, context);
          break;
        case 0x04:
          result = this.getInfo();
          break;
        case 0x06:
          result = this.clientPin(params);
          break;
        case 0x08:
          result = this.getNextAssertion();
          break;
        default:
          return fail(ST.INVALID_COMMAND);
      }
      return result ? Uint8Array.from([ST.OK, ...encode(result)]) : Uint8Array.of(ST.OK);
    } catch (err) {
      if (err instanceof Status) return Uint8Array.of(err.code);
      throw err;
    }
  }

  /** Waits for a touch, sending KEEPALIVE up-needed meanwhile. Fails with what the spec says a refusal is. */
  private async userPresence(context: RequestContext, onRefusal: number): Promise<void> {
    if (context.cancelled()) fail(ST.KEEPALIVE_CANCEL);
    const outcome = await new Promise<'touched' | 'cancelled' | 'timeout'>((resolve) => {
      let sent = 0;
      let done = false;
      const finish = (how: 'touched' | 'cancelled' | 'timeout'): void => {
        if (done) return;
        done = true;
        clearInterval(ticker);
        clearTimeout(timeout);
        this.touchWaiters = this.touchWaiters.filter((waiter) => waiter !== onTouch);
        resolve(how);
      };
      const onTouch = (): void => finish('touched');
      const tick = (): void => {
        context.keepalive(STATUS_UPNEEDED);
        sent += 1;
        if (this.options.touch === 'auto' && sent >= this.options.autoTouchAfter) finish('touched');
      };
      const ticker = setInterval(tick, this.options.keepaliveMs);
      const timeout = setTimeout(() => finish('timeout'), this.options.touchTimeoutMs);
      this.touchWaiters.push(onTouch);
      context.onCancel(() => finish('cancelled'));
      tick();
    });
    if (outcome === 'cancelled') fail(ST.KEEPALIVE_CANCEL);
    if (outcome === 'timeout') fail(onRefusal);
  }

  private getInfo(): CborMap {
    const options = new Map<CborKey, CborValue>([
      ['rk', this.options.rk],
      ['up', true],
    ]);
    if (this.options.clientPin) options.set('clientPin', this.pinHash !== null);
    if (this.ctap21 && this.options.clientPin) options.set('pinUvAuthToken', true);
    if (this.ctap21) options.set('makeCredUvNotRqd', this.options.makeCredUvNotRqd && !this.options.alwaysUv);
    if (this.options.alwaysUv) options.set('alwaysUv', true);
    const info = new Map<CborKey, CborValue>([
      [0x01, this.options.versions],
      [0x03, this.options.aaguid],
      [0x04, options],
      [0x05, this.options.maxMsgSize],
    ]);
    if (this.options.credProtect) info.set(0x02, ['credProtect']);
    if (this.options.clientPin) info.set(0x06, this.options.pinUvAuthProtocols);
    if (this.options.maxCredentialCountInList !== null) info.set(0x07, this.options.maxCredentialCountInList);
    if (this.options.maxCredentialIdLength !== null) info.set(0x08, this.options.maxCredentialIdLength);
    if (this.ctap21) {
      info.set(0x09, ['usb']);
      info.set(
        0x0a,
        [new Map<CborKey, CborValue>([
          ['alg', -7],
          ['type', 'public-key'],
        ])],
      );
      if (this.options.forcePINChange) info.set(0x0c, true);
      if (this.options.clientPin) info.set(0x0d, 4);
    }
    return info;
  }

  // ----- authenticatorClientPIN -----

  private protocolOf(params: CborMap, required: boolean): DeviceProtocol | null {
    const version = params.get(0x01);
    if (version === undefined) return required ? fail(ST.MISSING_PARAMETER) : null;
    if (typeof version !== 'number') return fail(ST.CBOR_UNEXPECTED_TYPE);
    return this.protocols.get(version) ?? fail(ST.INVALID_PARAMETER);
  }

  private clientPin(params: CborMap): CborMap {
    if (!this.options.clientPin) return fail(ST.INVALID_COMMAND);
    const sub = params.get(0x02);
    if (sub === undefined) return fail(ST.MISSING_PARAMETER);
    switch (sub) {
      case 0x01: {
        // getPINRetries: pinRetries, and whether a power cycle is needed (CTAP2.1).
        const out = new Map<CborKey, CborValue>([[0x03, this.pinRetries]]);
        if (this.ctap21) out.set(0x04, this.pinAuthBlocked);
        return out;
      }
      case 0x02: {
        const protocol = this.protocolOf(params, true)!;
        return new Map<CborKey, CborValue>([[0x01, protocol.getPublicKey()]]);
      }
      case 0x05:
        return this.issueToken(params, false);
      case 0x07:
        if (this.options.uvRetries === null) return fail(ST.INVALID_SUBCOMMAND);
        return new Map<CborKey, CborValue>([[0x05, this.options.uvRetries]]);
      case 0x09:
        if (!this.ctap21) return fail(ST.INVALID_SUBCOMMAND);
        return this.issueToken(params, true);
      default:
        return fail(ST.INVALID_SUBCOMMAND);
    }
  }

  /** getPinToken (withPermissions false) and getPinUvAuthTokenUsingPinWithPermissions, step by step. */
  private issueToken(params: CborMap, withPermissions: boolean): CborMap {
    const keyAgreement = params.get(0x03);
    const pinHashEnc = params.get(0x06);
    const permissions = params.get(0x09);
    const rpId = params.get(0x0a);
    if (params.get(0x01) === undefined || keyAgreement === undefined || pinHashEnc === undefined || (withPermissions && permissions === undefined)) fail(ST.MISSING_PARAMETER);
    const protocol = this.protocolOf(params, true)!;
    if (!(pinHashEnc instanceof Uint8Array)) fail(ST.CBOR_UNEXPECTED_TYPE);
    if (withPermissions) {
      if (typeof permissions !== 'number') return fail(ST.CBOR_UNEXPECTED_TYPE);
      if (permissions === 0) fail(ST.INVALID_PARAMETER);
      // cm, be, lbw and acfg: none of those features is here. mc and ga: noMcGaPermissionsWithClientPin is absent.
      if (permissions & (0x04 | 0x08 | 0x10 | 0x20)) fail(ST.UNAUTHORIZED_PERMISSION);
      if (rpId !== undefined && typeof rpId !== 'string') fail(ST.CBOR_UNEXPECTED_TYPE);
    } else if (permissions !== undefined || rpId !== undefined) fail(ST.INVALID_PARAMETER);
    // The spec gives no step for a key without a PIN; CTAP2.0 answered PIN_NOT_SET, and so does this one.
    if (this.pinHash === null) fail(ST.PIN_NOT_SET);
    if (this.pinRetries === 0) fail(ST.PIN_BLOCKED);
    // "Power cycling is needed for further operations" after three mismatches: read as refusing every attempt, before
    // any retry is spent, until then.
    if (this.pinAuthBlocked) fail(ST.PIN_AUTH_BLOCKED);
    const shared = protocol.decapsulate(keyAgreement);
    if (!shared) return fail(ST.INVALID_PARAMETER);
    this.pinRetries -= 1;
    const pinHash = protocol.decrypt(shared, pinHashEnc as Uint8Array);
    if (!pinHash || pinHash.length !== 16 || !timingSafeEqual(pinHash, this.pinHash!)) {
      protocol.regenerate();
      this.consecutiveMismatches += 1;
      if (this.pinRetries === 0) fail(ST.PIN_BLOCKED);
      if (this.consecutiveMismatches >= 3) {
        this.pinAuthBlocked = true;
        fail(ST.PIN_AUTH_BLOCKED);
      }
      fail(ST.PIN_INVALID);
    }
    this.pinRetries = this.options.maxPinRetries;
    this.consecutiveMismatches = 0;
    if (this.options.forcePINChange) fail(withPermissions ? ST.PIN_POLICY_VIOLATION : ST.PIN_INVALID);
    for (const each of this.protocols.values()) each.resetPinUvAuthToken();
    protocol.beginUsingPinUvAuthToken(false);
    protocol.state.permissions = withPermissions ? (permissions as number) & DEFINED_PERMISSIONS : MC | GA;
    protocol.state.rpId = withPermissions && typeof rpId === 'string' ? rpId : null;
    return new Map<CborKey, CborValue>([[0x02, new Uint8Array(protocol.encrypt(shared, protocol.state.token))]]);
  }

  // ----- authenticatorMakeCredential, authenticatorGetAssertion -----

  private readOptions(params: CborMap, key: number): Map<string, boolean> {
    const raw = params.get(key);
    const out = new Map<string, boolean>();
    if (raw === undefined) return out;
    if (!(raw instanceof Map)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    for (const [name, value] of raw) {
      if (typeof name !== 'string' || typeof value !== 'boolean') fail(ST.CBOR_UNEXPECTED_TYPE);
      out.set(name as string, value as boolean);
    }
    return out;
  }

  private readDescriptors(value: CborValue | undefined): Uint8Array[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    return value.map((item) => {
      if (!(item instanceof Map)) return fail(ST.CBOR_UNEXPECTED_TYPE);
      const id = item.get('id');
      const type = item.get('type');
      if (id === undefined || type === undefined) return fail(ST.MISSING_PARAMETER);
      if (!(id instanceof Uint8Array) || typeof type !== 'string') return fail(ST.CBOR_UNEXPECTED_TYPE);
      return id;
    });
  }

  /** Steps 1 and 2 of both algorithms: the zero-length pinUvAuthParam probe, and the protocol of a real one. */
  private async pinUvAuthParam(params: CborMap, paramKey: number, protocolKey: number, context: RequestContext): Promise<{ param: Uint8Array; protocol: DeviceProtocol } | null> {
    const param = params.get(paramKey);
    if (param === undefined) return null;
    if (!(param instanceof Uint8Array)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    if (param.length === 0 && this.options.clientPin) {
      await this.userPresence(context, ST.OPERATION_DENIED);
      return fail(this.pinHash === null ? ST.PIN_NOT_SET : ST.PIN_INVALID);
    }
    const version = params.get(protocolKey);
    if (version === undefined) return fail(ST.MISSING_PARAMETER);
    if (typeof version !== 'number') return fail(ST.CBOR_UNEXPECTED_TYPE);
    const protocol = this.protocols.get(version);
    if (!protocol) return fail(ST.INVALID_PARAMETER);
    return { param, protocol };
  }

  /**
   * Step "If authenticator is protected...": the token must verify, be in use, carry the permission and the RP ID. A
   * CTAP2.0 key knew no permissions: its pinToken stays good until the key is unplugged.
   */
  private checkToken(auth: { param: Uint8Array; protocol: DeviceProtocol }, clientDataHash: Uint8Array, permission: number, rpId: string): void {
    const { protocol } = auth;
    if (!protocol.verifyToken(clientDataHash, auth.param)) fail(ST.PIN_AUTH_INVALID);
    if (!this.ctap21) return;
    if (!(protocol.state.permissions & permission)) fail(ST.PIN_AUTH_INVALID);
    if (protocol.state.rpId !== null && protocol.state.rpId !== rpId) fail(ST.PIN_AUTH_INVALID);
    if (!protocol.state.userVerified) fail(ST.PIN_AUTH_INVALID);
    if (protocol.state.rpId === null) protocol.state.rpId = rpId;
  }

  private authData(rpId: string, flags: number, attested: Uint8Array | null, extensions: CborMap | null = null): Buffer {
    this.signCount += 1;
    return Buffer.concat([sha256(Buffer.from(rpId, 'utf8')), Buffer.from([flags | (extensions ? 0x80 : 0)]), u32(this.signCount), attested ?? Buffer.alloc(0), extensions ? encode(extensions) : Buffer.alloc(0)]);
  }

  private async makeCredential(params: CborMap, context: RequestContext): Promise<CborMap> {
    context.keepalive(STATUS_PROCESSING);
    const clientDataHash = params.get(0x01);
    const rp = params.get(0x02);
    const user = params.get(0x03);
    const credParams = params.get(0x04);
    if (clientDataHash === undefined || rp === undefined || user === undefined || credParams === undefined) fail(ST.MISSING_PARAMETER);
    if (!(clientDataHash instanceof Uint8Array) || !(rp instanceof Map) || !(user instanceof Map) || !Array.isArray(credParams)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    const rpId = rp.get('id');
    const userId = user.get('id');
    if (typeof rpId !== 'string' || !(userId instanceof Uint8Array)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    // 1-2: pinUvAuthParam.
    const auth = await this.pinUvAuthParam(params, 0x08, 0x09, context);
    // 3: the first algorithm of the list that is supported (ES256 only), every element checked.
    let chosen: number | null = null;
    for (const item of credParams) {
      if (!(item instanceof Map)) return fail(ST.CBOR_UNEXPECTED_TYPE);
      const alg = item.get('alg');
      const type = item.get('type');
      if (alg === undefined || type === undefined) fail(ST.INVALID_CBOR);
      if (typeof alg !== 'number' || typeof type !== 'string') fail(ST.CBOR_UNEXPECTED_TYPE);
      if (chosen === null && type === 'public-key' && alg === -7) chosen = alg as number;
    }
    if (chosen === null) fail(ST.UNSUPPORTED_ALGORITHM);
    const excludeList = this.readDescriptors(params.get(0x05));
    // 4-5: options.
    let uvBit = false;
    let upBit = false;
    const options = this.readOptions(params, 0x07);
    const uv = auth ? false : (options.get('uv') ?? false);
    if (uv) fail(ST.INVALID_OPTION);
    if (options.has('rk') && !this.options.rk) fail(ST.UNSUPPORTED_OPTION);
    const rk = options.get('rk') ?? false;
    // A CTAP2.0 key refuses "up" in makeCredential; a CTAP2.1 key refuses only "up": false.
    if (options.has('up') && (!this.ctap21 || options.get('up') === false)) fail(ST.INVALID_OPTION);
    // 7: makeCredUvNotRqd (a CTAP2.0 key always wants verification once a PIN is set).
    const uvNotRequired = this.ctap21 && this.options.makeCredUvNotRqd && !this.options.alwaysUv;
    const extensions = params.get(0x06);
    if (extensions !== undefined && !(extensions instanceof Map)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    const level = extensions?.get('credProtect');
    const protection = this.options.credProtect && typeof level === 'number' ? level : null;
    if (this.protectedByUv && !uv && !auth && (rk || !uvNotRequired)) fail(ST.PUAT_REQUIRED);
    // 8: no enterprise attestation here.
    if (params.has(0x0a)) fail(ST.INVALID_PARAMETER);
    // 9-10: the token (a pinUvAuthParam sent to a key without a PIN is not looked at, as the steps read).
    if (this.protectedByUv && auth) {
      this.checkToken(auth, clientDataHash, MC, rpId);
      uvBit = true;
    }
    // 11: the exclude list (every credential here is credProtect level one): a touch first, then the refusal.
    if (excludeList.some((id) => this.credentials.some((cred) => cred.rpId === rpId && Buffer.compare(cred.id, id) === 0))) {
      const present = auth ? auth.protocol.state.userPresent : false;
      if (!present) {
        try {
          await this.userPresence(context, ST.CREDENTIAL_EXCLUDED);
        } catch (err) {
          if (err instanceof Status && err.code === ST.KEEPALIVE_CANCEL) throw err;
        }
      }
      fail(ST.CREDENTIAL_EXCLUDED);
    }
    // 13: user presence.
    if (!(auth && auth.protocol.state.userPresent)) await this.userPresence(context, ST.OPERATION_DENIED);
    upBit = true;
    if (this.ctap21) auth?.protocol.consume();
    // 16-18: the key pair, a discoverable credential replacing one for the same account, and self attestation.
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = encode(
      new Map<CborKey, CborValue>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))],
        [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))],
      ]),
    );
    const id = new Uint8Array(randomBytes(32));
    const userName = user.get('name');
    const displayName = user.get('displayName');
    if (rk) {
      const same = this.credentials.findIndex((cred) => cred.discoverable && cred.rpId === rpId && cred.userId !== null && Buffer.compare(cred.userId, userId) === 0);
      if (same >= 0) this.credentials.splice(same, 1);
    }
    this.credentials.push({
      id,
      rpId,
      userId: rk ? userId : null,
      userName: typeof userName === 'string' ? userName : null,
      displayName: typeof displayName === 'string' ? displayName : null,
      discoverable: rk,
      protection: protection ?? 1,
      privateKey,
      serial: (this.serial += 1),
    });
    const length = Buffer.alloc(2);
    length.writeUInt16BE(id.length);
    const attested = Buffer.concat([this.options.aaguid, length, id, cose]);
    const flags = (upBit ? 0x01 : 0) | (uvBit ? 0x04 : 0) | 0x40;
    const authData = this.authData(rpId, flags, attested, protection === null ? null : new Map<CborKey, CborValue>([['credProtect', protection]]));
    const signature = sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);
    return new Map<CborKey, CborValue>([
      [0x01, 'packed'],
      [0x02, new Uint8Array(authData)],
      [
        0x03,
        new Map<CborKey, CborValue>([
          ['alg', -7],
          ['sig', new Uint8Array(signature)],
        ]),
      ],
    ]);
  }

  private assertion(state: AssertionState, credential: SoftCredential): CborMap {
    const flags = (state.up ? 0x01 : 0) | (state.uv ? 0x04 : 0);
    const authData = this.authData(state.rpId, flags, null);
    const signature = sign('sha256', Buffer.concat([authData, state.clientDataHash]), credential.privateKey);
    const out = new Map<CborKey, CborValue>([
      [
        0x01,
        new Map<CborKey, CborValue>([
          ['id', credential.id],
          ['type', 'public-key'],
        ]),
      ],
      [0x02, new Uint8Array(authData)],
      [0x03, new Uint8Array(signature)],
    ]);
    // A discoverable credential always names its user; names only when the user was verified, as the spec requires.
    if (credential.discoverable && credential.userId) {
      const user = new Map<CborKey, CborValue>([['id', credential.userId]]);
      if (state.uv && credential.userName !== null) user.set('name', credential.userName);
      if (state.uv && credential.displayName !== null) user.set('displayName', credential.displayName);
      out.set(0x04, user);
    }
    return out;
  }

  private async getAssertion(params: CborMap, context: RequestContext): Promise<CborMap> {
    context.keepalive(STATUS_PROCESSING);
    const rpId = params.get(0x01);
    const clientDataHash = params.get(0x02);
    if (rpId === undefined || clientDataHash === undefined) fail(ST.MISSING_PARAMETER);
    if (typeof rpId !== 'string' || !(clientDataHash instanceof Uint8Array)) return fail(ST.CBOR_UNEXPECTED_TYPE);
    const allowList = this.readDescriptors(params.get(0x03));
    // 1-2.
    const auth = await this.pinUvAuthParam(params, 0x06, 0x07, context);
    // 3-4.
    let uvBit = false;
    let upBit = false;
    const options = this.readOptions(params, 0x05);
    const uv = auth ? false : (options.get('uv') ?? false);
    if (uv) fail(ST.INVALID_OPTION);
    if (options.has('rk')) fail(ST.UNSUPPORTED_OPTION);
    const up = options.get('up') ?? true;
    // 6: the token.
    if (this.protectedByUv && auth) {
      this.checkToken(auth, clientDataHash, GA, rpId);
      uvBit = true;
    }
    if (this.options.alwaysUv && this.protectedByUv && !auth && up) fail(ST.PUAT_REQUIRED);
    // 7: the applicable credentials, newest first; one protected by verification is not known without it.
    const applicable = (
      allowList.length > 0
        ? this.credentials.filter((cred) => cred.rpId === rpId && allowList.some((id) => Buffer.compare(cred.id, id) === 0) && (uvBit || cred.protection < 3))
        : this.credentials.filter((cred) => cred.rpId === rpId && cred.discoverable && (uvBit || cred.protection < 2))
    ).sort((a, b) => b.serial - a.serial);
    if (applicable.length === 0) fail(ST.NO_CREDENTIALS);
    // 9: user presence, and the token's flags and permissions consumed.
    if (up) {
      if (!(auth && auth.protocol.state.userPresent)) await this.userPresence(context, ST.OPERATION_DENIED);
      upBit = true;
      if (this.ctap21) auth?.protocol.consume();
    }
    // 11-12: one credential; the rest remembered for getNextAssertion when there is no allow list.
    const state: AssertionState = { rpId, clientDataHash, credentials: applicable, counter: 1, uv: uvBit, up: upBit, at: Date.now() };
    const out = this.assertion(state, applicable[0]!);
    if (allowList.length === 0 && applicable.length > 1) {
      out.set(0x05, applicable.length);
      this.assertionState = state;
    }
    return out;
  }

  private getNextAssertion(): CborMap {
    const state = this.assertionState;
    if (!state) return fail(ST.NOT_ALLOWED);
    if (state.counter >= state.credentials.length) return fail(ST.NOT_ALLOWED);
    if (Date.now() - state.at > 30_000) {
      this.assertionState = null;
      return fail(ST.NOT_ALLOWED);
    }
    const credential = state.credentials[state.counter]!;
    state.at = Date.now();
    state.counter += 1;
    return this.assertion(state, credential);
  }
}

interface RequestContext {
  keepalive: (status: number) => void;
  cancelled: () => boolean;
  onCancel: (hook: () => void) => void;
}
