// CBOR as Mozel's security-key path writes and reads it (src/main/fido/cbor.ts): RFC 8949's own examples, CTAP2's
// canonical key order, and every kind of input a strict reader must refuse from a device it does not trust.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CborError, decode, decodeFirst, encode, MAX_DEPTH, type CborValue } from '../src/main/fido/cbor.ts';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));

/** RFC 8949, Appendix A: value and its encoding (those CTAP2 carries: no floats, tags or indefinite lengths). */
const EXAMPLES: Array<[CborValue, string]> = [
  [0, '00'],
  [1, '01'],
  [10, '0a'],
  [23, '17'],
  [24, '1818'],
  [25, '1819'],
  [100, '1864'],
  [1000, '1903e8'],
  [1000000, '1a000f4240'],
  [1000000000000, '1b000000e8d4a51000'],
  [18446744073709551615n, '1bffffffffffffffff'],
  [-18446744073709551616n, '3bffffffffffffffff'],
  [-1, '20'],
  [-10, '29'],
  [-100, '3863'],
  [-1000, '3903e7'],
  [false, 'f4'],
  [true, 'f5'],
  [null, 'f6'],
  [new Uint8Array(0), '40'],
  [bytes('01020304'), '4401020304'],
  ['', '60'],
  ['a', '6161'],
  ['IETF', '6449455446'],
  ['"\\', '62225c'],
  [String.fromCodePoint(0xfc), '62c3bc'],
  [String.fromCodePoint(0x6c34), '63e6b0b4'],
  [String.fromCodePoint(0x10151), '64f0908591'],
  [[], '80'],
  [[1, 2, 3], '83010203'],
  [[1, [2, 3], [4, 5]], '8301820203820405'],
  [Array.from({ length: 25 }, (_, i) => i + 1), '98190102030405060708090a0b0c0d0e0f101112131415161718181819'],
  [new Map(), 'a0'],
  [
    new Map([
      [1, 2],
      [3, 4],
    ]),
    'a201020304',
  ],
  [
    new Map<string, CborValue>([
      ['a', 1],
      ['b', [2, 3]],
    ]),
    'a26161016162820203',
  ],
  [['a', new Map([['b', 'c']])], '826161a161626163'],
  [
    new Map([
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
      ['d', 'D'],
      ['e', 'E'],
    ]),
    'a56161614161626142616361436164614461656145',
  ],
];

test('RFC 8949’s examples encode to their bytes and decode back to their values', () => {
  for (const [value, encoded] of EXAMPLES) {
    assert.equal(hex(encode(value)), encoded, `encode ${encoded}`);
    assert.deepEqual(decode(bytes(encoded)), value, `decode ${encoded}`);
  }
});

test('integers past 2^53 are bigints both ways; safe ones are numbers', () => {
  assert.equal(decode(bytes('1b001fffffffffffff')), Number.MAX_SAFE_INTEGER);
  assert.equal(decode(bytes('1b0020000000000000')), 2n ** 53n);
  assert.equal(decode(bytes('3b001ffffffffffffe')), Number.MIN_SAFE_INTEGER);
  assert.equal(decode(bytes('3b001fffffffffffff')), -(2n ** 53n));
  assert.equal(hex(encode(2n ** 53n)), '1b0020000000000000');
  assert.equal(hex(encode(5n)), '05', 'a small bigint is written as short as a number');
  assert.throws(() => encode(2n ** 64n), CborError);
  assert.throws(() => encode(-(2n ** 64n) - 1n), CborError);
  assert.throws(() => encode(2 ** 53), CborError, 'an unsafe number is refused rather than rounded');
  assert.throws(() => encode(1.5), CborError, 'CTAP2 carries no floats');
});

test('map keys are written in CTAP2’s canonical order: major type, then length, then bytes', () => {
  const map = new Map<number | string, CborValue>([
    ['aa', 1],
    ['b', 2],
    [-1, 3],
    [100, 4],
    ['a', 5],
    [10, 6],
  ]);
  // 10 (0a), 100 (1864), -1 (20), "a" (6161), "b" (6162), "aa" (626161).
  assert.equal(hex(encode(map)), 'a6' + '0a06' + '186404' + '2003' + '616105' + '616202' + '62616101');
  // A COSE key: 1, 3, -1, -2, -3, as every authenticator writes it.
  const cose = new Map<number, CborValue>([
    [-3, new Uint8Array([3])],
    [-1, 1],
    [3, -7],
    [-2, new Uint8Array([2])],
    [1, 2],
  ]);
  assert.deepEqual([...(decode(encode(cose)) as Map<number, CborValue>).keys()], [1, 3, -1, -2, -3]);
  // Nested maps are sorted too, and a round trip gives the same bytes.
  const nested = new Map<number, CborValue>([[2, new Map<string, CborValue>([['up', false], ['rk', true]])]]);
  assert.equal(hex(encode(nested)), 'a102a262726bf5627570f4');
  assert.equal(hex(encode(decode(encode(nested)))), hex(encode(nested)));
});

test('what CTAP2 does not carry is not written: other key types, undefined, objects', () => {
  assert.throws(() => encode(new Map([[true as unknown as string, 1]])), CborError);
  assert.throws(() => encode(undefined as unknown as CborValue), CborError);
  assert.throws(() => encode({ a: 1 } as unknown as CborValue), CborError);
});

test('a head longer than it needs to be is refused', () => {
  for (const encoded of ['1817', '190017', '1a00000017', '1b0000000000000017', '1900ff', '1a0000ffff', '1b00000000ffffffff', '3817', '5801ff', '780161', '9800', 'b800']) {
    assert.throws(() => decode(bytes(encoded)), CborError, encoded);
  }
});

test('indefinite lengths, tags, floats and simple values other than true, false and null are refused', () => {
  for (const encoded of ['5f4101ff', '7f6161ff', '9f01ff', 'bf0101ff', 'c074', 'd8184100', 'f93c00', 'fa3f800000', 'fb3ff0000000000000', 'f7', 'f0', 'f818', '1c', '1f']) {
    assert.throws(() => decode(bytes(encoded)), CborError, encoded);
  }
});

test('map keys out of order, repeated, or of a type other than integer or text are refused', () => {
  for (const encoded of [
    'a202000100', // {2: 0, 1: 0}
    'a201000100', // {1: 0, 1: 0}
    'a2616100' + '0100', // {"a": 0, 1: 0}: text before an integer
    'a2200001' + '00', // {-1: 0, 1: 0}: a negative before an unsigned
    'a2626161' + '00616100', // {"aa": 0, "a": 0}: the longer first
    'a14000', // a byte-string key
    'a18000', // an array key
    'a1f500', // a boolean key
    'a11bffffffffffffffff00', // an integer key beyond a safe number
  ]) {
    assert.throws(() => decode(bytes(encoded)), CborError, encoded);
  }
});

test('lengths beyond the data are refused before anything is allocated; truncated items too', () => {
  for (const encoded of ['5affffffff00', '7bffffffffffffffff', '9bffffffffffffffff', 'bbffffffffffffffff', '9a00010000', 'b8ff00', '440102', '1901', '62c3', '']) {
    assert.throws(() => decode(bytes(encoded)), CborError, encoded || 'empty');
  }
});

test('text must be UTF-8', () => {
  assert.throws(() => decode(bytes('62c328')), CborError);
  assert.throws(() => decode(bytes('63eda080')), CborError, 'a lone surrogate written as UTF-8');
});

test('nesting is bounded', () => {
  const nest = (levels: number): Uint8Array => new Uint8Array([...Array<number>(levels).fill(0x81), 0x00]);
  assert.doesNotThrow(() => decode(nest(MAX_DEPTH)));
  assert.throws(() => decode(nest(MAX_DEPTH + 1)), CborError);
  assert.throws(() => decode(nest(5), { maxDepth: 4 }), CborError);
});

test('decode takes exactly one item; decodeFirst says where the item ends', () => {
  assert.throws(() => decode(bytes('0000')), CborError);
  assert.deepEqual(decodeFirst(bytes('ff8201020a'), 1), { value: [1, 2], end: 4 });
  assert.throws(() => decodeFirst(bytes('00'), 2), CborError);
});

test('byte strings are copies, so wiping one leaves the input as it was', () => {
  const input = bytes('4401020304');
  const out = decode(input) as Uint8Array;
  out.fill(0);
  assert.equal(hex(input), '4401020304');
});
