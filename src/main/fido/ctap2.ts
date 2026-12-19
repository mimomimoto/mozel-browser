// CTAP2 commands Mozel sends a security key itself (CTAP 2.1, "Authenticator API"), over any CtapDevice (fido/ctaphid.ts
// for USB): authenticatorGetInfo, the authenticatorClientPIN subcommands that get a pinUvAuthToken with the PIN
// (getPinToken for CTAP2.0 keys, getPinUvAuthTokenUsingPinWithPermissions for CTAP2.1 keys) and the retry counters,
// authenticatorMakeCredential, authenticatorGetAssertion and authenticatorGetNextAssertion, and the authenticator data
// the last three return.
//
// Each command is a command byte and a CBOR map; each answer a status byte and a CBOR map. A status other than OK is a
// CtapError carrying the code and its name in the spec. An answer is read field by field with its type checked, since
// the device is not trusted: a field of the wrong type is a MalformedAnswer, never a guess.
//
// What the platform must leave out is left out: "up" in authenticatorMakeCredential (a CTAP2.0 key refuses it, and it
// is true anyway), "uv" unless the key has built-in verification, an empty allow list, and the transports of a
// credential descriptor (only its type and id are needed). The PIN's hash and the shared secret are filled with zeros
// once the token is out. Pure but for `node:crypto`.

import { createHash } from 'node:crypto';
import { decode, decodeFirst, encode, isBytes, isMap, type CborKey, type CborMap, type CborValue } from './cbor.ts';
import type { CtapDevice, TransactionOptions } from './ctaphid.ts';
import { pinHash, type PinUvAuthProtocol } from './pin-protocol.ts';

export const Command = { makeCredential: 0x01, getAssertion: 0x02, getInfo: 0x04, clientPIN: 0x06, reset: 0x07, getNextAssertion: 0x08, selection: 0x0b } as const;

/** CTAP status codes (CTAP 2.1, "Status codes"), by the spec's names without their CTAP1_ERR_ / CTAP2_ERR_ prefix. */
export const Status = {
  OK: 0x00,
  INVALID_COMMAND: 0x01,
  INVALID_PARAMETER: 0x02,
  INVALID_LENGTH: 0x03,
  INVALID_SEQ: 0x04,
  TIMEOUT: 0x05,
  CHANNEL_BUSY: 0x06,
  LOCK_REQUIRED: 0x0a,
  INVALID_CHANNEL: 0x0b,
  CBOR_UNEXPECTED_TYPE: 0x11,
  INVALID_CBOR: 0x12,
  MISSING_PARAMETER: 0x14,
  LIMIT_EXCEEDED: 0x15,
  FP_DATABASE_FULL: 0x17,
  LARGE_BLOB_STORAGE_FULL: 0x18,
  CREDENTIAL_EXCLUDED: 0x19,
  PROCESSING: 0x21,
  INVALID_CREDENTIAL: 0x22,
  USER_ACTION_PENDING: 0x23,
  OPERATION_PENDING: 0x24,
  NO_OPERATIONS: 0x25,
  UNSUPPORTED_ALGORITHM: 0x26,
  OPERATION_DENIED: 0x27,
  KEY_STORE_FULL: 0x28,
  UNSUPPORTED_OPTION: 0x2b,
  INVALID_OPTION: 0x2c,
  KEEPALIVE_CANCEL: 0x2d,
  NO_CREDENTIALS: 0x2e,
  USER_ACTION_TIMEOUT: 0x2f,
  NOT_ALLOWED: 0x30,
  PIN_INVALID: 0x31,
  PIN_BLOCKED: 0x32,
  PIN_AUTH_INVALID: 0x33,
  PIN_AUTH_BLOCKED: 0x34,
  PIN_NOT_SET: 0x35,
  /** CTAP2_ERR_PIN_REQUIRED in CTAP2.0. */
  PUAT_REQUIRED: 0x36,
  PIN_POLICY_VIOLATION: 0x37,
  REQUEST_TOO_LARGE: 0x39,
  ACTION_TIMEOUT: 0x3a,
  UP_REQUIRED: 0x3b,
  UV_BLOCKED: 0x3c,
  INTEGRITY_FAILURE: 0x3d,
  INVALID_SUBCOMMAND: 0x3e,
  UV_INVALID: 0x3f,
  UNAUTHORIZED_PERMISSION: 0x40,
  OTHER: 0x7f,
} as const;

const STATUS_NAMES = new Map<number, string>(Object.entries(Status).map(([name, code]) => [code, name]));

/** The spec's name of a status code, or `UNKNOWN_0x..` (vendor and extension codes have none). */
export function statusName(code: number): string {
  return STATUS_NAMES.get(code) ?? `UNKNOWN_0x${code.toString(16).padStart(2, '0')}`;
}

export class CtapError extends Error {
  readonly status: number;
  readonly statusName: string;

  constructor(status: number) {
    super(`the security key answered ${statusName(status)}`);
    this.name = 'CtapError';
    this.status = status;
    this.statusName = statusName(status);
  }
}

/** An answer that is not what the spec says it is (a missing field, a field of the wrong type, bad CBOR). */
export class MalformedAnswer extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedAnswer';
  }
}

/** Sends one command; the answer's map, or null when the key answered OK with nothing. */
export async function ctapCommand(device: CtapDevice, command: number, params: CborMap | null, options: TransactionOptions = {}): Promise<CborMap | null> {
  const body = params ? encode(params) : new Uint8Array(0);
  const request = new Uint8Array(1 + body.length);
  request[0] = command;
  request.set(body, 1);
  const answer = await device.cbor(request, options);
  if (answer.length === 0) throw new MalformedAnswer('the security key answered with nothing');
  if (answer[0] !== Status.OK) throw new CtapError(answer[0]!);
  if (answer.length === 1) return null;
  let value: CborValue;
  try {
    value = decode(answer.subarray(1));
  } catch (err) {
    throw new MalformedAnswer(`the security key's answer is not CBOR as CTAP2 writes it: ${(err as Error).message}`);
  }
  if (!isMap(value)) throw new MalformedAnswer('the security key answered with something other than a map');
  return value;
}

// ----- reading answers -----------------------------------------------------------------------------------

const need = (map: CborMap | null, key: CborKey, what: string): CborValue => {
  const value = map?.get(key);
  if (value === undefined) throw new MalformedAnswer(`the security key's answer has no ${what}`);
  return value;
};
const wrong = (what: string): MalformedAnswer => new MalformedAnswer(`the security key's ${what} is of the wrong type`);

const bytesField = (map: CborMap | null, key: CborKey, what: string): Uint8Array => {
  const value = need(map, key, what);
  if (!isBytes(value)) throw wrong(what);
  return value;
};
const optional = <T extends CborValue>(map: CborMap | null, key: CborKey, what: string, check: (value: CborValue) => value is T): T | null => {
  const value = map?.get(key);
  if (value === undefined) return null;
  if (!check(value)) throw wrong(what);
  return value;
};
const isUint = (value: CborValue): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isInt = (value: CborValue): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const isText = (value: CborValue): value is string => typeof value === 'string';
const isBool = (value: CborValue): value is boolean => typeof value === 'boolean';
const isArray = (value: CborValue): value is CborValue[] => Array.isArray(value);
const textList = (map: CborMap | null, key: CborKey, what: string): string[] => {
  const list = optional(map, key, what, isArray) ?? [];
  if (!list.every(isText)) throw wrong(what);
  return list;
};

// ----- authenticatorGetInfo --------------------------------------------------------------------------------

export interface AuthenticatorInfo {
  versions: string[];
  extensions: string[];
  aaguid: Uint8Array;
  /** Option IDs as the key reports them; an absent one takes the spec's default (see `option`). */
  options: Map<string, boolean>;
  maxMsgSize: number | null;
  /** In the key's order of preference. Called pinProtocols in CTAP2.0, at the same key. */
  pinUvAuthProtocols: number[];
  maxCredentialCountInList: number | null;
  maxCredentialIdLength: number | null;
  transports: string[];
  /** The `public-key` algorithms the key makes credentials for; null when it does not say (CTAP2.0 keys). */
  algorithms: number[] | null;
  forcePINChange: boolean;
  minPINLength: number | null;
  firmwareVersion: number | null;
  remainingDiscoverableCredentials: number | null;
}

export async function getInfo(device: CtapDevice, options: TransactionOptions = {}): Promise<AuthenticatorInfo> {
  const map = await ctapCommand(device, Command.getInfo, null, options);
  const versions = textList(map, 0x01, 'versions');
  if (versions.length === 0) throw new MalformedAnswer('the security key names no version');
  const aaguid = bytesField(map, 0x03, 'AAGUID');
  if (aaguid.length !== 16) throw wrong('AAGUID');
  const optionMap = optional(map, 0x04, 'options', isMap);
  const opts = new Map<string, boolean>();
  for (const [key, value] of optionMap ?? []) {
    if (typeof key !== 'string' || typeof value !== 'boolean') throw wrong('options');
    opts.set(key, value);
  }
  const protocols = optional(map, 0x06, 'PIN/UV auth protocols', isArray) ?? [];
  if (!protocols.every(isUint)) throw wrong('PIN/UV auth protocols');
  const algorithmList = optional(map, 0x0a, 'algorithms', isArray);
  let algorithms: number[] | null = null;
  if (algorithmList) {
    algorithms = [];
    for (const item of algorithmList) {
      if (!isMap(item)) throw wrong('algorithms');
      const type = item.get('type');
      const alg = item.get('alg');
      if (!isText(type ?? null) || !isInt(alg ?? null)) throw wrong('algorithms');
      // Platforms must tolerate types they do not know: only public-key credentials are made here.
      if (type === 'public-key') algorithms.push(alg as number);
    }
  }
  const positive = (key: number, what: string): number | null => {
    const value = optional(map, key, what, isUint);
    return value === 0 ? null : value;
  };
  return {
    versions,
    extensions: textList(map, 0x02, 'extensions'),
    aaguid,
    options: opts,
    maxMsgSize: positive(0x05, 'maximum message size'),
    pinUvAuthProtocols: protocols,
    maxCredentialCountInList: positive(0x07, 'maximum credential count'),
    maxCredentialIdLength: positive(0x08, 'maximum credential id length'),
    transports: textList(map, 0x09, 'transports'),
    algorithms,
    forcePINChange: optional(map, 0x0c, 'forcePINChange', isBool) ?? false,
    minPINLength: optional(map, 0x0d, 'minimum PIN length', isUint),
    firmwareVersion: optional(map, 0x0e, 'firmware version', isUint),
    remainingDiscoverableCredentials: optional(map, 0x14, 'remaining discoverable credentials', isUint),
  };
}

/**
 * An option ID as the key reports it, or the spec's default when it leaves it out: "up" true; "plat", "rk",
 * "makeCredUvNotRqd" and "noMcGaPermissionsWithClientPin" false; undefined for the rest, whose absence means the
 * feature is not there at all (an absent "clientPin" is a key without a PIN; false, a PIN not set yet).
 */
export function option(info: AuthenticatorInfo, id: string): boolean | undefined {
  const value = info.options.get(id);
  if (value !== undefined) return value;
  if (id === 'up') return true;
  if (id === 'plat' || id === 'rk' || id === 'makeCredUvNotRqd' || id === 'noMcGaPermissionsWithClientPin') return false;
  return undefined;
}

// ----- authenticatorClientPIN ------------------------------------------------------------------------------

export const PinSubcommand = {
  getPINRetries: 0x01,
  getKeyAgreement: 0x02,
  setPIN: 0x03,
  changePIN: 0x04,
  getPinToken: 0x05,
  getPinUvAuthTokenUsingUvWithPermissions: 0x06,
  getUVRetries: 0x07,
  getPinUvAuthTokenUsingPinWithPermissions: 0x09,
} as const;

/** pinUvAuthToken permissions. mc and ga are tied to an RP ID. */
export const Permission = { mc: 0x01, ga: 0x02, cm: 0x04, be: 0x08, lbw: 0x10, acfg: 0x20 } as const;

const pinParams = (protocol: number, subcommand: number): CborMap =>
  new Map<CborKey, CborValue>([
    // CTAP2.0 made pinProtocol required for every subcommand, so it is always sent.
    [0x01, protocol],
    [0x02, subcommand],
  ]);

export async function getPinRetries(device: CtapDevice, protocol: number, options: TransactionOptions = {}): Promise<{ retries: number; powerCycleState: boolean | null }> {
  const map = await ctapCommand(device, Command.clientPIN, pinParams(protocol, PinSubcommand.getPINRetries), options);
  const retries = need(map, 0x03, 'PIN retries');
  if (!isUint(retries)) throw wrong('PIN retries');
  return { retries, powerCycleState: optional(map, 0x04, 'power cycle state', isBool) };
}

export async function getUvRetries(device: CtapDevice, protocol: number, options: TransactionOptions = {}): Promise<number> {
  const map = await ctapCommand(device, Command.clientPIN, pinParams(protocol, PinSubcommand.getUVRetries), options);
  const retries = need(map, 0x05, 'UV retries');
  if (!isUint(retries)) throw wrong('UV retries');
  return retries;
}

/** The key's current key-agreement key (a COSE_Key). */
export async function getKeyAgreement(device: CtapDevice, protocol: PinUvAuthProtocol, options: TransactionOptions = {}): Promise<CborMap> {
  const map = await ctapCommand(device, Command.clientPIN, pinParams(protocol.version, PinSubcommand.getKeyAgreement), options);
  const key = need(map, 0x01, 'key-agreement key');
  if (!isMap(key)) throw wrong('key-agreement key');
  return key;
}

/**
 * A pinUvAuthToken for `pin` (its UTF-8 bytes; pin-protocol.ts `pinBytes`). With `permissions` it is CTAP2.1's
 * getPinUvAuthTokenUsingPinWithPermissions (tied to `rpId` for mc and ga); without, CTAP2.0's getPinToken (mc and ga
 * by default). The caller fills the token with zeros once it is used.
 */
async function pinToken(device: CtapDevice, protocol: PinUvAuthProtocol, pin: Uint8Array, scope: { permissions: number; rpId: string | null } | null, options: TransactionOptions): Promise<Uint8Array> {
  // The PIN was taken before the shared secret, as the spec asks: a fresh key agreement for every attempt.
  const peer = await getKeyAgreement(device, protocol, options);
  const { keyAgreement, sharedSecret } = protocol.encapsulate(peer);
  const hash = pinHash(pin);
  try {
    const params = pinParams(protocol.version, scope ? PinSubcommand.getPinUvAuthTokenUsingPinWithPermissions : PinSubcommand.getPinToken);
    params.set(0x03, keyAgreement);
    params.set(0x06, protocol.encrypt(sharedSecret, hash));
    if (scope) {
      params.set(0x09, scope.permissions);
      if (scope.rpId !== null) params.set(0x0a, scope.rpId);
    }
    const map = await ctapCommand(device, Command.clientPIN, params, options);
    const sealed = bytesField(map, 0x02, 'pinUvAuthToken');
    let token: Uint8Array;
    try {
      token = protocol.decrypt(sharedSecret, sealed);
    } catch {
      throw new MalformedAnswer('the security key sent a pinUvAuthToken that does not decrypt');
    }
    // Protocol two's token is 32 bytes; protocol one's 16 or 32 (CTAP2.0 set no length, so up to 64 is taken).
    const fits = protocol.version === 2 ? token.length === 32 : token.length >= 16 && token.length <= 64;
    if (!fits) {
      token.fill(0);
      throw new MalformedAnswer('the security key sent a pinUvAuthToken of an unexpected length');
    }
    return token;
  } finally {
    hash.fill(0);
    sharedSecret.fill(0);
  }
}

/** CTAP2.0's getPinToken (superseded in CTAP2.1, where it still works, with mc and ga). */
export function getPinToken(device: CtapDevice, protocol: PinUvAuthProtocol, pin: Uint8Array, options: TransactionOptions = {}): Promise<Uint8Array> {
  return pinToken(device, protocol, pin, null, options);
}

/** CTAP2.1's getPinUvAuthTokenUsingPinWithPermissions. */
export function getPinUvAuthTokenUsingPinWithPermissions(device: CtapDevice, protocol: PinUvAuthProtocol, pin: Uint8Array, permissions: number, rpId: string | null, options: TransactionOptions = {}): Promise<Uint8Array> {
  if (permissions === 0) throw new RangeError('a pinUvAuthToken needs at least one permission');
  return pinToken(device, protocol, pin, { permissions, rpId }, options);
}

// ----- authenticatorMakeCredential, authenticatorGetAssertion -------------------------------------------------

export interface PinUvAuth {
  /** authenticate(pinUvAuthToken, clientDataHash) */
  param: Uint8Array;
  protocol: number;
}

const descriptors = (ids: Uint8Array[]): CborValue[] =>
  ids.map(
    (id) =>
      new Map<CborKey, CborValue>([
        ['id', id],
        ['type', 'public-key'],
      ]),
  );

export interface MakeCredentialParams {
  clientDataHash: Uint8Array;
  rp: { id: string; name: string | null };
  user: { id: Uint8Array; name: string | null; displayName: string | null };
  /** COSE algorithms, most preferred first. */
  algs: number[];
  excludeList: Uint8Array[];
  rk: boolean;
  /** Built-in user verification (the deprecated "uv" option); never with pinUvAuth. */
  uv: boolean;
  pinUvAuth: PinUvAuth | null;
}

export interface MakeCredentialResult {
  fmt: string;
  authData: Uint8Array;
  attStmt: CborMap;
  epAtt: boolean;
}

export async function makeCredential(device: CtapDevice, params: MakeCredentialParams, options: TransactionOptions = {}): Promise<MakeCredentialResult> {
  const rp = new Map<CborKey, CborValue>([['id', params.rp.id]]);
  if (params.rp.name) rp.set('name', params.rp.name);
  const user = new Map<CborKey, CborValue>([['id', params.user.id]]);
  if (params.user.name) user.set('name', params.user.name);
  if (params.user.displayName) user.set('displayName', params.user.displayName);
  const request = new Map<CborKey, CborValue>([
    [0x01, params.clientDataHash],
    [0x02, rp],
    [0x03, user],
    [
      0x04,
      params.algs.map(
        (alg) =>
          new Map<CborKey, CborValue>([
            ['alg', alg],
            ['type', 'public-key'],
          ]),
      ),
    ],
  ]);
  if (params.excludeList.length > 0) request.set(0x05, descriptors(params.excludeList));
  const opts = new Map<CborKey, CborValue>();
  if (params.rk) opts.set('rk', true);
  if (params.uv && !params.pinUvAuth) opts.set('uv', true);
  if (opts.size > 0) request.set(0x07, opts);
  if (params.pinUvAuth) {
    request.set(0x08, params.pinUvAuth.param);
    request.set(0x09, params.pinUvAuth.protocol);
  }
  const map = await ctapCommand(device, Command.makeCredential, request, options);
  const fmt = need(map, 0x01, 'attestation format');
  if (!isText(fmt)) throw wrong('attestation format');
  const attStmt = need(map, 0x03, 'attestation statement');
  if (!isMap(attStmt)) throw wrong('attestation statement');
  return { fmt, authData: bytesField(map, 0x02, 'authenticator data'), attStmt, epAtt: optional(map, 0x04, 'epAtt', isBool) ?? false };
}

export interface GetAssertionParams {
  rpId: string;
  clientDataHash: Uint8Array;
  /** Empty: the key looks for discoverable credentials of the RP (no allow list is sent: the spec forbids an empty one). */
  allowList: Uint8Array[];
  /** User presence; true unless a silent probe of an allow list. Only false is sent ("up" is true by default). */
  up: boolean;
  uv: boolean;
  pinUvAuth: PinUvAuth | null;
}

export interface AssertionResult {
  /** Null when the key left it out, which CTAP2.0 allowed for an allow list of one. */
  credentialId: Uint8Array | null;
  authData: Uint8Array;
  signature: Uint8Array;
  user: { id: Uint8Array; name: string | null; displayName: string | null } | null;
  /** More than one discoverable credential and no allow list: the rest come from getNextAssertion. */
  numberOfCredentials: number | null;
  userSelected: boolean;
}

function readAssertion(map: CborMap | null): AssertionResult {
  const credential = optional(map, 0x01, 'credential', isMap);
  let credentialId: Uint8Array | null = null;
  if (credential) {
    const id = credential.get('id');
    if (!isBytes(id)) throw wrong('credential id');
    credentialId = id;
  }
  const userMap = optional(map, 0x04, 'user', isMap);
  let user: AssertionResult['user'] = null;
  if (userMap) {
    const id = userMap.get('id');
    if (!isBytes(id)) throw wrong('user id');
    const name = userMap.get('name');
    const displayName = userMap.get('displayName');
    user = { id, name: isText(name ?? null) ? (name as string) : null, displayName: isText(displayName ?? null) ? (displayName as string) : null };
  }
  return {
    credentialId,
    authData: bytesField(map, 0x02, 'authenticator data'),
    signature: bytesField(map, 0x03, 'signature'),
    user,
    numberOfCredentials: optional(map, 0x05, 'number of credentials', isUint),
    userSelected: optional(map, 0x06, 'userSelected', isBool) ?? false,
  };
}

export async function getAssertion(device: CtapDevice, params: GetAssertionParams, options: TransactionOptions = {}): Promise<AssertionResult> {
  const request = new Map<CborKey, CborValue>([
    [0x01, params.rpId],
    [0x02, params.clientDataHash],
  ]);
  if (params.allowList.length > 0) request.set(0x03, descriptors(params.allowList));
  const opts = new Map<CborKey, CborValue>();
  if (!params.up) opts.set('up', false);
  if (params.uv && !params.pinUvAuth) opts.set('uv', true);
  if (opts.size > 0) request.set(0x05, opts);
  if (params.pinUvAuth) {
    request.set(0x06, params.pinUvAuth.param);
    request.set(0x07, params.pinUvAuth.protocol);
  }
  return readAssertion(await ctapCommand(device, Command.getAssertion, request, options));
}

export async function getNextAssertion(device: CtapDevice, options: TransactionOptions = {}): Promise<AssertionResult> {
  return readAssertion(await ctapCommand(device, Command.getNextAssertion, null, options));
}

// ----- authenticator data ------------------------------------------------------------------------------------

export const Flag = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 } as const;

/** Where the AAGUID sits in authenticator data with attested credential data: after rpIdHash, flags and the counter. */
export const AAGUID_OFFSET = 37;

export interface AuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  attested: { aaguid: Uint8Array; credentialId: Uint8Array; publicKey: CborMap; publicKeyBytes: Uint8Array } | null;
  extensions: CborMap | null;
}

/** Authenticator data as WebAuthn lays it out ("Authenticator Data"); everything after the counter is checked to fit. */
export function parseAuthData(bytes: Uint8Array): AuthenticatorData {
  if (bytes.length < AAGUID_OFFSET) throw new MalformedAnswer('the authenticator data is too short');
  const flags = bytes[32]!;
  const signCount = ((bytes[33]! << 24) | (bytes[34]! << 16) | (bytes[35]! << 8) | bytes[36]!) >>> 0;
  let at = AAGUID_OFFSET;
  let attested: AuthenticatorData['attested'] = null;
  try {
    if (flags & Flag.AT) {
      if (bytes.length < at + 18) throw new MalformedAnswer('the attested credential data is too short');
      const aaguid = bytes.slice(at, at + 16);
      const idLength = (bytes[at + 16]! << 8) | bytes[at + 17]!;
      at += 18;
      if (idLength === 0 || bytes.length < at + idLength) throw new MalformedAnswer('the credential id does not fit the authenticator data');
      const credentialId = bytes.slice(at, at + idLength);
      at += idLength;
      const { value, end } = decodeFirst(bytes, at);
      if (!isMap(value)) throw new MalformedAnswer('the credential public key is not a COSE key');
      attested = { aaguid, credentialId, publicKey: value, publicKeyBytes: bytes.slice(at, end) };
      at = end;
    }
    let extensions: CborMap | null = null;
    if (flags & Flag.ED) {
      const { value, end } = decodeFirst(bytes, at);
      if (!isMap(value)) throw new MalformedAnswer('the authenticator extensions are not a map');
      extensions = value;
      at = end;
    }
    if (at !== bytes.length) throw new MalformedAnswer('the authenticator data has bytes its flags do not account for');
    return { rpIdHash: bytes.slice(0, 32), flags, signCount, attested, extensions };
  } catch (err) {
    if (err instanceof MalformedAnswer) throw err;
    throw new MalformedAnswer(`the authenticator data does not parse: ${(err as Error).message}`);
  }
}

export const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(data).digest());
