// Makes ZIP archives and .crx files for tests (unit and end-to-end): the counterpart of
// src/main/zip.ts and src/main/crx.ts, written from the formats, with ways to make them wrong.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export interface PackEntry {
  name: string;
  data: Buffer | string;
  /** Stored as it is instead of deflated. */
  stored?: boolean;
  /** The file type bits of a Unix archiver (0xa000: a link). */
  mode?: number;
  /** Lies for the directory: another length or checksum than the data has. */
  size?: number;
  crc?: number;
  encrypted?: boolean;
}

/** A ZIP archive of the entries, in order. */
export function packZip(entries: PackEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.stored || data.length === 0 ? 0 : 8;
    const packed = method === 0 ? data : zlib.deflateRawSync(data);
    const crc = entry.crc ?? zlib.crc32(data) >>> 0;
    const size = entry.size ?? data.length;
    const flags = entry.encrypted ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0x81a4) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}

/** A length-delimited field of a protocol buffer message. */
function field(number: number, bytes: Buffer): Buffer {
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
}

export interface Signer {
  /** The public key as the header carries it. */
  key: Buffer;
  privateKey: crypto.KeyObject;
  /** The id an extension signed by this key has. */
  id: string;
}

/** A new key pair, and the id that comes of it. */
export function newSigner(): Signer {
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = pair.publicKey.export({ format: 'der', type: 'spki' });
  const hash = crypto.createHash('sha256').update(key).digest();
  const id = [...hash.subarray(0, 16)].map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15))).join('');
  return { key, privateKey: pair.privateKey, id };
}

/**
 * A .crx (format 3) of the archive, signed by `signer` (its id is the file's) and by any `others`.
 * `claim`: the id the file says it is, when that is to differ from the signer's.
 */
export function packCrx(zip: Buffer, signer: Signer, options: { others?: Signer[]; claim?: Signer } = {}): Buffer {
  const idHash = crypto.createHash('sha256').update((options.claim ?? signer).key).digest().subarray(0, 16);
  const signedData = field(1, idHash);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedData.length);
  const proofs = [signer, ...(options.others ?? [])].map((who) => {
    const sign = crypto.createSign('sha256');
    for (const part of [Buffer.from('CRX3 SignedData\x00', 'latin1'), length, signedData, zip]) sign.update(part);
    return field(2, Buffer.concat([field(1, who.key), field(2, sign.sign(who.privateKey))]));
  });
  const header = Buffer.concat([...proofs, field(10000, signedData)]);
  const head = Buffer.alloc(12);
  head.write('Cr24', 0, 'latin1');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(header.length, 8);
  return Buffer.concat([head, header, zip]);
}
