// The platform's half of the PIN/UV auth protocols one and two (CTAP 2.1, "PIN/UV Auth Protocol One" and "Two"), and
// the rules a platform holds a PIN to before it is sent ("PIN Composition Requirements"). Mozel asks a security key for
// a pinUvAuthToken with these (fido/ctap2.ts) when the key wants its PIN, which Electron cannot ask for.
//
// Both protocols agree a key by ECDH on P-256 (the key's public key arrives as a COSE_Key; Mozel answers with a fresh
// one of its own for every exchange) and use the x-coordinate of the shared point, Z:
// - one: shared secret SHA-256(Z); AES-256-CBC with an all-zero IV and no padding; HMAC-SHA-256 cut to 16 bytes.
// - two: shared secret HKDF-SHA-256(Z, 32 zero bytes of salt, "CTAP2 HMAC key") || the same with "CTAP2 AES key", 64
//   bytes in all; AES-256-CBC under the second half with a random IV sent in front; the whole HMAC-SHA-256 under the
//   first half (a 32-byte pinUvAuthToken is used as it is).
//
// Secrets this file makes (Z, a PIN's hash) are filled with zeros once used; nothing here is ever logged. Pure but for
// `node:crypto`.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
import { isBytes, type CborMap } from './cbor.ts';

export class PinProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PinProtocolError';
  }
}

/** COSE_Key labels (RFC 9052) for the key-agreement keys. */
export const CoseKey = { kty: 1, alg: 3, crv: -1, x: -2, y: -3 } as const;
/** kty EC2, crv P-256, and the algorithm both protocols name although neither uses it: ECDH-ES+HKDF-256. */
const EC2 = 2;
const P256 = 1;
const ECDH_ES_HKDF_256 = -25;

export interface PinUvAuthProtocol {
  readonly version: 1 | 2;
  /** A fresh key of Mozel's for the key's `peer` key: the COSE_Key to send and the shared secret. */
  encapsulate(peer: CborMap): { keyAgreement: CborMap; sharedSecret: Uint8Array };
  encrypt(key: Uint8Array, plaintext: Uint8Array): Uint8Array;
  decrypt(key: Uint8Array, ciphertext: Uint8Array): Uint8Array;
  authenticate(key: Uint8Array, message: Uint8Array): Uint8Array;
}

// ----- P-256 ----------------------------------------------------------------------------------------

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

const toBigInt = (bytes: Uint8Array): bigint => bytes.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
const mod = (n: bigint): bigint => ((n % P) + P) % P;

/** Whether (x, y) is a point of P-256: y² = x³ - 3x + b (mod p), each coordinate below p. */
export function onP256(x: Uint8Array, y: Uint8Array): boolean {
  const X = toBigInt(x);
  const Y = toBigInt(y);
  if (X >= P || Y >= P) return false;
  return mod(Y * Y) === mod(X * X * X - 3n * X + B);
}

/** The key's key-agreement key as a KeyObject; refused unless it is an EC2 P-256 point on the curve. */
export function peerKey(cose: CborMap): KeyObject {
  const x = cose.get(CoseKey.x);
  const y = cose.get(CoseKey.y);
  if (cose.get(CoseKey.kty) !== EC2 || cose.get(CoseKey.crv) !== P256 || !isBytes(x) || !isBytes(y) || x.length !== 32 || y.length !== 32) {
    throw new PinProtocolError('the key-agreement key of the security key is not a P-256 COSE key');
  }
  if (!onP256(x, y)) throw new PinProtocolError('the key-agreement key of the security key is not on P-256');
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(x).toString('base64url'), y: Buffer.from(y).toString('base64url') }, format: 'jwk' });
}

/** A fresh P-256 key of Mozel's and its COSE_Key (with `alg`, as the spec asks, and nothing else optional). */
function freshKey(): { privateKey: KeyObject; cose: CborMap } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x ?? '', 'base64url');
  const y = Buffer.from(jwk.y ?? '', 'base64url');
  const cose: CborMap = new Map<number, number | Uint8Array>([
    [CoseKey.kty, EC2],
    [CoseKey.alg, ECDH_ES_HKDF_256],
    [CoseKey.crv, P256],
    [CoseKey.x, new Uint8Array(x)],
    [CoseKey.y, new Uint8Array(y)],
  ]);
  return { privateKey, cose };
}

/** Z: the 32-byte x-coordinate of the shared point. */
function sharedX(privateKey: KeyObject, peer: CborMap): Buffer {
  const z = diffieHellman({ privateKey, publicKey: peerKey(peer) });
  if (z.length !== 32) throw new PinProtocolError('the shared point has an unexpected size');
  return z;
}

// ----- AES-256-CBC without padding, HMAC-SHA-256 ------------------------------------------------------------

const BLOCK = 16;

function aes(decrypting: boolean, key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length !== 32) throw new PinProtocolError('an AES-256 key is 32 bytes');
  if (data.length % BLOCK !== 0) throw new PinProtocolError('the data is not a whole number of AES blocks');
  const cipher = decrypting ? createDecipheriv('aes-256-cbc', key, iv) : createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  // The parts are copied out and wiped: a decrypted pinUvAuthToken passes through them.
  const parts = [cipher.update(data), cipher.final()];
  const out = new Uint8Array(data.length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
    part.fill(0);
  }
  return out;
}

const hmac = (key: Uint8Array, message: Uint8Array): Uint8Array => new Uint8Array(createHmac('sha256', key).update(message).digest());

/** SHA-256 into an array of its own; the digest buffer is wiped (it may hold a shared secret). */
function sha256(data: Uint8Array): Uint8Array {
  const digest = createHash('sha256').update(data).digest();
  const out = new Uint8Array(digest);
  digest.fill(0);
  return out;
}

// ----- protocol one -------------------------------------------------------------------------------------

const ZERO_IV = new Uint8Array(BLOCK);

export const protocolOne: PinUvAuthProtocol = {
  version: 1,
  encapsulate(peer) {
    const { privateKey, cose } = freshKey();
    const z = sharedX(privateKey, peer);
    try {
      return { keyAgreement: cose, sharedSecret: sha256(z) };
    } finally {
      z.fill(0);
    }
  },
  encrypt: (key, plaintext) => aes(false, key, ZERO_IV, plaintext),
  decrypt: (key, ciphertext) => aes(true, key, ZERO_IV, ciphertext),
  authenticate: (key, message) => hmac(key, message).subarray(0, 16),
};

// ----- protocol two -------------------------------------------------------------------------------------

const ZERO_SALT = new Uint8Array(32);

/** Two separate HKDF calls, as the spec says (one call for 64 bytes would give other bytes). */
function kdfTwo(z: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  for (const [info, at] of [
    ['CTAP2 HMAC key', 0],
    ['CTAP2 AES key', 32],
  ] as const) {
    const half = new Uint8Array(hkdfSync('sha256', z, ZERO_SALT, info, 32));
    out.set(half, at);
    half.fill(0);
  }
  return out;
}

/** The AES half of a protocol-two shared secret. */
const aesKeyTwo = (key: Uint8Array): Uint8Array => {
  if (key.length !== 64) throw new PinProtocolError('a protocol-two shared secret is 64 bytes');
  return key.subarray(32);
};

export const protocolTwo: PinUvAuthProtocol = {
  version: 2,
  encapsulate(peer) {
    const { privateKey, cose } = freshKey();
    const z = sharedX(privateKey, peer);
    try {
      return { keyAgreement: cose, sharedSecret: kdfTwo(z) };
    } finally {
      z.fill(0);
    }
  },
  encrypt(key, plaintext) {
    const iv = new Uint8Array(randomBytes(BLOCK));
    const out = new Uint8Array(BLOCK + plaintext.length);
    out.set(iv, 0);
    out.set(aes(false, aesKeyTwo(key), iv, plaintext), BLOCK);
    return out;
  },
  decrypt(key, ciphertext) {
    if (ciphertext.length < BLOCK) throw new PinProtocolError('a protocol-two ciphertext starts with its IV');
    return aes(true, aesKeyTwo(key), ciphertext.subarray(0, BLOCK), ciphertext.subarray(BLOCK));
  },
  // A shared secret (64 bytes) gives its HMAC half; a pinUvAuthToken (32 bytes) is used whole.
  authenticate: (key, message) => hmac(key.length > 32 ? key.subarray(0, 32) : key, message),
};

/** The protocol of that number, if Mozel speaks it. */
export function pinUvAuthProtocol(version: number): PinUvAuthProtocol | null {
  return version === 1 ? protocolOne : version === 2 ? protocolTwo : null;
}

// ----- the PIN -------------------------------------------------------------------------------------------

export type PinProblem = 'short' | 'long' | 'invalid';

/** At least 4 code points; at most 63 bytes of UTF-8; never ending in a 0x00 byte (the key strips trailing zeros). */
export const PIN_MIN_CODE_POINTS = 4;
export const PIN_MAX_BYTES = 63;

/** Why a PIN would be refused before it is sent, or null. The PIN is taken in Unicode normalisation form C. */
export function pinProblem(pin: string): PinProblem | null {
  const normal = pin.normalize('NFC');
  if ([...normal].length < PIN_MIN_CODE_POINTS) return 'short';
  if (Buffer.byteLength(normal, 'utf8') > PIN_MAX_BYTES) return 'long';
  if (normal.charCodeAt(normal.length - 1) === 0) return 'invalid';
  return null;
}

/** The PIN as the key hashes it (NFC, UTF-8); null when pinProblem refuses it. The caller fills it with zeros after use. */
export function pinBytes(pin: string): Uint8Array | null {
  if (pinProblem(pin) !== null) return null;
  // TextEncoder gives an array of its own; Buffer.from would put a short PIN in node's shared pool.
  return new TextEncoder().encode(pin.normalize('NFC'));
}

/** LEFT(SHA-256(PIN), 16): what the key compares. The caller fills it with zeros after use. */
export function pinHash(pin: Uint8Array): Uint8Array {
  const full = createHash('sha256').update(pin).digest();
  const out = new Uint8Array(full.subarray(0, 16));
  full.fill(0);
  return out;
}
