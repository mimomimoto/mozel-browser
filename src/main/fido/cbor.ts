// CBOR as CTAP2 speaks it (RFC 8949 as restricted by CTAP 2.1, "Message Encoding"), for Mozel's own path to a security
// key (main/fido/): unsigned and negative integers up to 64 bits, byte and text strings, arrays, maps keyed by integers
// or text, booleans and null. Nothing else is needed to talk to a key, so nothing else is read or written.
//
// Encoding is CTAP2-canonical: every head as short as it can be, definite lengths only, and each map's keys sorted by
// their own encoding (major type, then length, then the bytes), as the spec requires of every encoder.
//
// Decoding is strict, as Chromium's reader is for an authenticator's answers: a head longer than needed, a key out of
// order or repeated, an indefinite length, a tag, a float or any other simple value is refused rather than guessed at,
// and nesting is bounded. The bytes come from a device Mozel does not trust, so a length is never believed beyond the
// bytes that are actually there (no allocation is sized by a number the device wrote). Pure.

export type CborKey = number | string;
/** A decoded item. Integers are numbers while they are safe integers, bigints beyond (CTAP2 allows 64 bits). */
export type CborValue = number | bigint | string | Uint8Array | boolean | null | CborValue[] | CborMap;
export type CborMap = Map<CborKey, CborValue>;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CborError';
  }
}

/** Chromium's reader allows 16 levels; CTAP2 itself uses at most 4, so 16 refuses nothing a key sends. */
export const MAX_DEPTH = 16;

const MAX_U64 = (1n << 64n) - 1n;
const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// ----- encoding ---------------------------------------------------------------------------------------

function writeHead(out: number[], major: number, value: number | bigint): void {
  const n = BigInt(value);
  if (n < 0n || n > MAX_U64) throw new CborError('integer out of range');
  const top = major << 5;
  if (n < 24n) out.push(top | Number(n));
  else if (n <= 0xffn) out.push(top | 24, Number(n));
  else if (n <= 0xffffn) out.push(top | 25, Number(n >> 8n), Number(n & 0xffn));
  else if (n <= 0xffffffffn) {
    out.push(top | 26);
    for (let shift = 24n; shift >= 0n; shift -= 8n) out.push(Number((n >> shift) & 0xffn));
  } else {
    out.push(top | 27);
    for (let shift = 56n; shift >= 0n; shift -= 8n) out.push(Number((n >> shift) & 0xffn));
  }
}

function writeInteger(out: number[], value: number | bigint): void {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new CborError('only safe integers are written as numbers');
  const n = BigInt(value);
  if (n >= 0n) writeHead(out, 0, n);
  else writeHead(out, 1, -1n - n);
}

/** CTAP2's key order: major type first, then the shorter encoding, then the bytes. */
function compareKeys(a: Uint8Array, b: Uint8Array): number {
  const majorA = a[0]! >> 5;
  const majorB = b[0]! >> 5;
  if (majorA !== majorB) return majorA - majorB;
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function writeItem(out: number[], value: CborValue, depth: number): void {
  if (depth > MAX_DEPTH) throw new CborError('nested too deeply');
  if (typeof value === 'number' || typeof value === 'bigint') writeInteger(out, value);
  else if (typeof value === 'string') {
    const bytes = utf8.encode(value);
    writeHead(out, 3, bytes.length);
    for (const byte of bytes) out.push(byte);
  } else if (value instanceof Uint8Array) {
    writeHead(out, 2, value.length);
    for (const byte of value) out.push(byte);
  } else if (typeof value === 'boolean') out.push(value ? 0xf5 : 0xf4);
  else if (value === null) out.push(0xf6);
  else if (Array.isArray(value)) {
    writeHead(out, 4, value.length);
    for (const item of value) writeItem(out, item, depth + 1);
  } else if (value instanceof Map) {
    const entries: Array<{ key: Uint8Array; value: CborValue }> = [];
    for (const [key, item] of value) {
      if (typeof key !== 'number' && typeof key !== 'string') throw new CborError('map keys are integers or text');
      const encoded: number[] = [];
      writeItem(encoded, key, depth + 1);
      entries.push({ key: Uint8Array.from(encoded), value: item });
    }
    entries.sort((a, b) => compareKeys(a.key, b.key));
    for (let i = 1; i < entries.length; i += 1) if (compareKeys(entries[i - 1]!.key, entries[i]!.key) === 0) throw new CborError('duplicate map key');
    writeHead(out, 5, entries.length);
    for (const entry of entries) {
      for (const byte of entry.key) out.push(byte);
      writeItem(out, entry.value, depth + 1);
    }
  } else throw new CborError('a value CTAP2 does not carry');
}

/** The CTAP2-canonical encoding of `value`. */
export function encode(value: CborValue): Uint8Array {
  const out: number[] = [];
  writeItem(out, value, 0);
  return Uint8Array.from(out);
}

// ----- decoding ---------------------------------------------------------------------------------------

export interface DecodeLimits {
  /** Levels of arrays and maps inside one another (the outermost is level 1). */
  maxDepth?: number;
}

class Reader {
  readonly bytes: Uint8Array;
  readonly maxDepth: number;
  offset: number;

  constructor(bytes: Uint8Array, offset: number, maxDepth: number) {
    this.bytes = bytes;
    this.offset = offset;
    this.maxDepth = maxDepth;
  }

  private remaining(): number {
    return this.bytes.length - this.offset;
  }

  private byte(): number {
    if (this.offset >= this.bytes.length) throw new CborError('truncated');
    return this.bytes[this.offset++]!;
  }

  /** A head's major type and argument; the argument must be written as short as it can be. */
  private head(): { major: number; info: number; value: bigint } {
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (info < 24) return { major, info, value: BigInt(info) };
    if (info > 27) throw new CborError(info === 31 ? 'indefinite length' : 'reserved additional information');
    const size = 1 << (info - 24);
    if (this.remaining() < size) throw new CborError('truncated');
    let value = 0n;
    for (let i = 0; i < size; i += 1) value = (value << 8n) | BigInt(this.byte());
    const least = info === 24 ? 24n : 1n << BigInt(8 * (size / 2));
    if (major !== 7 && value < least) throw new CborError('non-canonical head');
    return { major, info, value };
  }

  /** A length that must fit in what is left, at `each` bytes per element at least. */
  private length(value: bigint, each: number): number {
    if (value > BigInt(this.remaining()) / BigInt(each)) throw new CborError('length beyond the data');
    return Number(value);
  }

  item(depth: number): CborValue {
    const { major, info, value } = this.head();
    switch (major) {
      case 0:
        return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
      case 1: {
        const n = -1n - value;
        return n >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(n) : n;
      }
      case 2: {
        const length = this.length(value, 1);
        // A copy, not a view: whoever holds it may wipe it without touching the device's buffer.
        const out = this.bytes.slice(this.offset, this.offset + length);
        this.offset += length;
        return out;
      }
      case 3: {
        const length = this.length(value, 1);
        const view = this.bytes.subarray(this.offset, this.offset + length);
        this.offset += length;
        try {
          return strictUtf8.decode(view);
        } catch {
          throw new CborError('text is not UTF-8');
        }
      }
      case 4: {
        if (depth + 1 > this.maxDepth) throw new CborError('nested too deeply');
        const count = this.length(value, 1);
        const out: CborValue[] = [];
        for (let i = 0; i < count; i += 1) out.push(this.item(depth + 1));
        return out;
      }
      case 5: {
        if (depth + 1 > this.maxDepth) throw new CborError('nested too deeply');
        const count = this.length(value, 2);
        const out: CborMap = new Map();
        let previous: Uint8Array | null = null;
        for (let i = 0; i < count; i += 1) {
          const start = this.offset;
          const key = this.item(depth + 1);
          // The key's bytes as read are its canonical encoding (every head was checked to be shortest).
          const raw = this.bytes.subarray(start, this.offset);
          if (typeof key === 'bigint') throw new CborError('map key out of range');
          if (typeof key !== 'number' && typeof key !== 'string') throw new CborError('map keys are integers or text');
          if (previous && compareKeys(previous, raw) >= 0) throw new CborError('map keys out of order or repeated');
          previous = raw;
          out.set(key, this.item(depth + 1));
        }
        return out;
      }
      case 6:
        throw new CborError('tags are not used by CTAP2');
      default:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new CborError(info >= 25 && info <= 27 ? 'floating-point values are not used by CTAP2' : 'unsupported simple value');
    }
  }
}

/** The item that starts at `offset`, and where it ends (authenticator data carries CBOR inside other bytes). */
export function decodeFirst(bytes: Uint8Array, offset = 0, limits: DecodeLimits = {}): { value: CborValue; end: number } {
  if (offset < 0 || offset > bytes.length) throw new CborError('offset outside the data');
  const reader = new Reader(bytes, offset, Math.min(limits.maxDepth ?? MAX_DEPTH, MAX_DEPTH));
  const value = reader.item(0);
  return { value, end: reader.offset };
}

/** Exactly one item filling `bytes`. */
export function decode(bytes: Uint8Array, limits: DecodeLimits = {}): CborValue {
  const { value, end } = decodeFirst(bytes, 0, limits);
  if (end !== bytes.length) throw new CborError('bytes after the item');
  return value;
}

export const isMap = (value: CborValue | undefined): value is CborMap => value instanceof Map;
export const isBytes = (value: CborValue | undefined): value is Uint8Array => value instanceof Uint8Array;
