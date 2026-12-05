// A .crx file (format 3), as the Chrome Web Store hands out an extension: a header with
// signatures, then a ZIP archive. Read and verified here before anything is unpacked: the file
// must be signed by the key that the extension's id is made of (so it is the extension that was
// asked for), and by the store's own key (so it is the store's copy of it). Chromium does the
// same for what it installs from the store (components/crx_file/crx_verifier.cc).

import crypto from 'node:crypto';

/** The store's key, as the SHA-256 of its public key (Chromium's kPublisherKeyHash). */
export const STORE_KEY_HASH = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';

export interface Crx {
  /** The extension's id: 32 letters a to p. */
  id: string;
  /** The archive inside. */
  zip: Buffer;
  /** The public key the id is made of (what a manifest's "key" holds, before base64). */
  key: Buffer;
  /** The store's key signed it too. */
  fromStore: boolean;
}

interface Proof {
  key: Buffer;
  signature: Buffer;
}

/** One field of a protocol buffer message: its number and, for bytes, where they are. */
function* fields(message: Buffer): Generator<{ number: number; bytes: Buffer | null }> {
  let at = 0;
  const varint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (at >= message.length || shift > 35) throw new Error('a .crx header that cannot be read');
      const byte = message[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
      shift += 7;
    }
  };
  while (at < message.length) {
    const tag = varint();
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 2) {
      const length = varint();
      if (at + length > message.length) throw new Error('a .crx header that cannot be read');
      yield { number, bytes: message.subarray(at, at + length) };
      at += length;
    } else if (wire === 0) {
      varint();
      yield { number, bytes: null };
    } else if (wire === 1) {
      at += 8;
      yield { number, bytes: null };
    } else if (wire === 5) {
      at += 4;
      yield { number, bytes: null };
    } else {
      throw new Error('a .crx header that cannot be read');
    }
  }
}

function proofOf(message: Buffer): Proof | null {
  let key: Buffer | null = null;
  let signature: Buffer | null = null;
  for (const field of fields(message)) {
    if (field.number === 1 && field.bytes) key = field.bytes;
    else if (field.number === 2 && field.bytes) signature = field.bytes;
  }
  return key && signature ? { key, signature } : null;
}

/** An id as the store writes it: each half-byte of the key's hash as a letter from a to p. */
export function idOfHash(hash: Buffer): string {
  return [...hash.subarray(0, 16)].map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15))).join('');
}

export function isExtensionId(text: string): boolean {
  return /^[a-p]{32}$/.test(text);
}

/**
 * Reads and verifies a .crx. Throws with a sentence when it is not one, is signed by no key
 * that makes its id, or (with `expectId`) is another extension than the one asked for.
 * `storeKeyHash`: the key that counts as the store's (a test's own store has its own).
 */
export function readCrx(file: Buffer, expectId?: string, storeKeyHash: string = STORE_KEY_HASH): Crx {
  if (file.length < 16 || file.subarray(0, 4).toString('latin1') !== 'Cr24') throw new Error('This is not a .crx file');
  const version = file.readUInt32LE(4);
  if (version !== 3) throw new Error(`This .crx is of format ${version}; only format 3 is read`);
  const headerLength = file.readUInt32LE(8);
  if (headerLength > 1024 * 1024 || 12 + headerLength > file.length) throw new Error('A .crx header that cannot be read');
  const header = file.subarray(12, 12 + headerLength);
  const zip = file.subarray(12 + headerLength);
  const rsa: Proof[] = [];
  const ecdsa: Proof[] = [];
  let signedData: Buffer | null = null;
  for (const field of fields(header)) {
    if (!field.bytes) continue;
    const proof = field.number === 2 || field.number === 3 ? proofOf(field.bytes) : null;
    if (field.number === 2 && proof) rsa.push(proof);
    else if (field.number === 3 && proof) ecdsa.push(proof);
    else if (field.number === 10000) signedData = field.bytes;
  }
  if (!signedData) throw new Error('A .crx without the data its signatures are made over');
  let crxId: Buffer | null = null;
  for (const field of fields(signedData)) if (field.number === 1 && field.bytes) crxId = field.bytes;
  if (!crxId || crxId.length !== 16) throw new Error('A .crx that does not say which extension it is');
  const id = idOfHash(crxId);
  if (expectId !== undefined && id !== expectId) throw new Error('This is another extension than the one that was asked for');

  // What every signature is made over: a fixed word, the length of the signed data, that data, the archive.
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedData.length);
  const signed = [Buffer.from('CRX3 SignedData\x00', 'latin1'), length, signedData, zip];
  const holds = (proof: Proof, kind: 'rsa' | 'ecdsa'): boolean => {
    try {
      const key = crypto.createPublicKey({ key: proof.key, format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== (kind === 'rsa' ? 'rsa' : 'ec')) return false;
      const verify = crypto.createVerify('sha256');
      for (const part of signed) verify.update(part);
      return verify.verify(key, proof.signature);
    } catch {
      return false;
    }
  };
  let ownKey: Buffer | null = null;
  let fromStore = false;
  for (const [kind, proofs] of [['rsa', rsa], ['ecdsa', ecdsa]] as const) {
    for (const proof of proofs) {
      const hash = crypto.createHash('sha256').update(proof.key).digest();
      const own = hash.subarray(0, 16).equals(crxId);
      const store = hash.toString('hex') === storeKeyHash;
      if ((!own && !store) || !holds(proof, kind)) continue;
      if (own) ownKey = Buffer.from(proof.key);
      if (store) fromStore = true;
    }
  }
  if (!ownKey) throw new Error('This .crx is not signed by the key its id is made of');
  return { id, zip: Buffer.from(zip), key: ownKey, fromStore };
}
