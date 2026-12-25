// Turns a picture the user gave a project into what is kept: a centred 128-pixel square PNG. The type is read from the
// first bytes, never the name: PNG, JPEG, GIF, WebP and HEIF (HEIC, AVIF) pass; SVG is refused by name (it can carry
// scripts and remote references), anything else as no picture. The dimensions a file declares are read before decoding,
// so a small file that claims a huge picture is refused before memory is allocated.
//
// PNG and JPEG are decoded by nativeImage in main (Chromium's decoders). Other types, and PNG or JPEG above 16 million
// pixels, are drawn by the system reader (on macOS nativeImage's thumbnail: Quick Look, in a separate process). It draws
// an unreadable file as its type's icon, so the picture is drawn beside a decoy of the same type, and a result equal to
// the decoy's is refused as unreadable.
//
// Decoding is the codec's (main/icon-codec.ts for Electron; a stand-in in tests).

import { PICTURE_MAX_BYTES, PICTURE_SIDE } from '../shared/project-icons.ts';

export type PictureKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'heif' | 'avif';

/**
 * What a file's first bytes say: its type, its stored dimensions, and its EXIF orientation (1 to 8; 1 is as stored; a
 * HEIF rotation is given as 3, 6 or 8).
 */
interface PictureInfo {
  kind: PictureKind;
  width: number;
  height: number;
  orientation: number;
}

export type Refusal = 'empty' | 'big' | 'svg' | 'unknown' | 'broken' | 'huge' | 'unread';

type Sniffed = { ok: true; info: PictureInfo } | { ok: false; why: Refusal };

/** The longest side a picture may have. */
const PICTURE_MAX_SIDE = 16_384;
/** The most pixels a picture decoded in main may have (64 MB of bitmap); larger ones go to the system reader. */
const MAIN_MAX_PIXELS = 16_000_000;

const u16be = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number): number => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number): number => ((b[at] ?? 0) * 0x1000000) + (((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0));
const ascii = (b: Uint8Array, at: number, length: number): string => String.fromCharCode(...b.subarray(at, at + length));

/** A file's type, from its first bytes. */
export function sniffPicture(bytes: Uint8Array): Sniffed {
  if (bytes.length === 0) return { ok: false, why: 'empty' };
  if (bytes.length >= 8 && u32be(bytes, 0) === 0x89504e47 && u32be(bytes, 4) === 0x0d0a1a0a) {
    if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return { ok: false, why: 'broken' };
    return { ok: true, info: { kind: 'png', width: u32be(bytes, 16), height: u32be(bytes, 20), orientation: 1 } };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegInfo(bytes);
  if (bytes.length >= 10 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) {
    return { ok: true, info: { kind: 'gif', width: u16le(bytes, 6), height: u16le(bytes, 8), orientation: 1 } };
  }
  if (bytes.length >= 16 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webpInfo(bytes);
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') return heifInfo(bytes);
  return { ok: false, why: isSvg(bytes) ? 'svg' : 'unknown' };
}

/** An SVG (or another XML document containing one), after a byte-order mark and whitespace. */
function isSvg(bytes: Uint8Array): boolean {
  // The decoder drops a byte-order mark; `trimStart` removes whitespace (U+FEFF counts as whitespace there too).
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 4096)).trimStart().toLowerCase();
  if (!head.startsWith('<')) return false;
  return head.startsWith('<svg') || head.includes('<svg') || head.includes('image/svg+xml') || head.includes('<!doctype svg');
}

/** A JPEG's dimensions from its frame header (the first SOF before the scan), and its EXIF orientation. */
function jpegInfo(bytes: Uint8Array): Sniffed {
  let orientation = 1;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return { ok: false, why: 'broken' };
    const marker = bytes[at + 1]!;
    // Fill bytes, and standalone markers.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = u16be(bytes, at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return { ok: false, why: 'broken' };
    const data = at + 4;
    if (marker === 0xe1 && length >= 8 && ascii(bytes, data, 6) === 'Exif\0\0') orientation = exifOrientation(bytes.subarray(data + 6, at + 2 + length)) ?? orientation;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (length < 7) return { ok: false, why: 'broken' };
      return { ok: true, info: { kind: 'jpeg', width: u16be(bytes, data + 3), height: u16be(bytes, data + 1), orientation } };
    }
    at += 2 + length;
  }
  return { ok: false, why: 'broken' };
}

/** The Orientation tag (0x0112) of IFD0 in an EXIF block (a TIFF file), or null. */
function exifOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const order = ascii(tiff, 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const le = order === 'II';
  const u16 = (at: number): number => (le ? u16le(tiff, at) : u16be(tiff, at));
  const u32 = (at: number): number => (le ? u16le(tiff, at) + u16le(tiff, at + 2) * 0x10000 : u32be(tiff, at));
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return u16(entry + 2) === 3 && value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** A WebP's canvas: of a simple lossy (VP8), lossless (VP8L) or extended (VP8X) file. */
function webpInfo(bytes: Uint8Array): Sniffed {
  const chunk = ascii(bytes, 12, 4);
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return { ok: false, why: 'broken' };
    return { ok: true, info: { kind: 'webp', width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff, orientation: 1 } };
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    if (bytes[20] !== 0x2f) return { ok: false, why: 'broken' };
    const bits = u16le(bytes, 21) + u16le(bytes, 23) * 0x10000;
    return { ok: true, info: { kind: 'webp', width: (bits & 0x3fff) + 1, height: (Math.floor(bits / 0x4000) & 0x3fff) + 1, orientation: 1 } };
  }
  if (chunk === 'VP8X' && bytes.length >= 30) return { ok: true, info: { kind: 'webp', width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1, orientation: 1 } };
  return { ok: false, why: 'broken' };
}

/** The ISO brands of still pictures Mozel may give the system reader: HEIC and HEIF, AVIF. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

interface Box {
  type: string;
  /** Where its content begins and ends. */
  start: number;
  end: number;
}

function boxesIn(bytes: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = u32be(bytes, at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = u32be(bytes, at + 8) * 0x100000000 + u32be(bytes, at + 12);
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) break;
    out.push({ type: ascii(bytes, at + 4, 4), start: at + header, end: at + size });
    at += size;
  }
  return out;
}

/**
 * A HEIF's dimensions: those of its primary item (`pitm`), from the properties mapped to it (`ipma` into `ipco`): its
 * spatial extent (`ispe`) and rotation (`irot`). Without that map, the largest extent in the file.
 */
function heifInfo(bytes: Uint8Array): Sniffed {
  const top = boxesIn(bytes, 0, bytes.length);
  const ftyp = top[0]?.type === 'ftyp' ? top[0] : undefined;
  if (!ftyp) return { ok: false, why: 'unknown' };
  const brands = [ascii(bytes, ftyp.start, 4)];
  for (let at = ftyp.start + 8; at + 4 <= ftyp.end; at += 4) brands.push(ascii(bytes, at, 4));
  // AVIF first: its files also list mif1, and the reader is chosen by the type's extension.
  const kind: PictureKind | null = brands.some((brand) => AVIF_BRANDS.has(brand)) ? 'avif' : brands.some((brand) => HEIF_BRANDS.has(brand)) ? 'heif' : null;
  if (!kind) return { ok: false, why: 'unknown' };
  const meta = top.find((box) => box.type === 'meta');
  if (!meta) return { ok: false, why: 'broken' };
  const inMeta = boxesIn(bytes, meta.start + 4, meta.end);
  const pitm = inMeta.find((box) => box.type === 'pitm');
  const primary = pitm ? (bytes[pitm.start] === 0 ? u16be(bytes, pitm.start + 4) : u32be(bytes, pitm.start + 4)) : null;
  const iprp = inMeta.find((box) => box.type === 'iprp');
  if (!iprp) return { ok: false, why: 'broken' };
  const inIprp = boxesIn(bytes, iprp.start, iprp.end);
  const ipco = inIprp.find((box) => box.type === 'ipco');
  if (!ipco) return { ok: false, why: 'broken' };
  const properties = boxesIn(bytes, ipco.start, ipco.end);
  // The primary item's properties (1-based indices into `ipco`).
  let mine: Box[] | null = null;
  const ipma = inIprp.find((box) => box.type === 'ipma');
  if (ipma && primary !== null) {
    const version = bytes[ipma.start]!;
    const wide = ((bytes[ipma.start + 3] ?? 0) & 1) === 1;
    let at = ipma.start + 8;
    const entries = u32be(bytes, ipma.start + 4);
    for (let e = 0; e < entries && at < ipma.end; e += 1) {
      const item = version < 1 ? u16be(bytes, at) : u32be(bytes, at);
      at += version < 1 ? 2 : 4;
      const count = bytes[at] ?? 0;
      at += 1;
      const indices: number[] = [];
      for (let a = 0; a < count; a += 1) {
        indices.push(wide ? u16be(bytes, at) & 0x7fff : (bytes[at] ?? 0) & 0x7f);
        at += wide ? 2 : 1;
      }
      if (item === primary) {
        mine = indices.flatMap((index) => (index >= 1 && properties[index - 1] ? [properties[index - 1]!] : []));
        break;
      }
    }
  }
  const extent = (box: Box): { width: number; height: number } => ({ width: u32be(bytes, box.start + 4), height: u32be(bytes, box.start + 8) });
  const extents = (mine ?? properties).filter((box) => box.type === 'ispe' && box.end - box.start >= 12).map(extent);
  const sides = mine ? extents[0] : [...extents].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!sides) return { ok: false, why: 'broken' };
  const irot = (mine ?? properties).find((box) => box.type === 'irot' && box.end > box.start);
  const angle = irot ? (bytes[irot.start] ?? 0) & 3 : 0;
  return { ok: true, info: { kind, width: sides.width, height: sides.height, orientation: angle === 1 ? 8 : angle === 2 ? 3 : angle === 3 ? 6 : 1 } };
}

/** The centred square of a picture of these dimensions (the longer side is cut evenly at both ends). */
export function centreSquare(width: number, height: number): { x: number; y: number; width: number; height: number } {
  const side = Math.min(width, height);
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side };
}

/**
 * The size the system reader is asked to draw a picture at (as displayed): its own aspect, the shorter side 256 pixels
 * (or less when smaller), the longer at most 4096. The reader stretches a picture to the size asked for.
 */
export function renderSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, 256 / Math.min(width, height), 4096 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * A square BGRA bitmap of `side` pixels transformed as an EXIF orientation says (1: as is; 2: mirrored; 3: half turn;
 * 4: flipped vertically; 5: transposed; 6: quarter turn clockwise; 7: transversed; 8: quarter turn anticlockwise). The
 * centred square of a picture has the same pixels before and after the transform.
 */
export function orient(bitmap: Uint8Array, side: number, orientation: number): Uint8Array {
  if (orientation === 1) return bitmap;
  const out = new Uint8Array(bitmap.length);
  const n = side - 1;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const [sx, sy] =
        orientation === 2 ? [n - x, y]
        : orientation === 3 ? [n - x, n - y]
        : orientation === 4 ? [x, n - y]
        : orientation === 5 ? [y, x]
        : orientation === 6 ? [y, n - x]
        : orientation === 7 ? [n - y, n - x]
        : orientation === 8 ? [n - y, x]
        : [x, y];
      const from = (sy * side + sx) * 4;
      out.set(bitmap.subarray(from, from + 4), (y * side + x) * 4);
    }
  }
  return out;
}

/** A decoded picture as a codec holds it: at least its dimensions in pixels. */
export interface Picture {
  readonly width: number;
  readonly height: number;
}

export interface PictureCodec<P extends Picture> {
  /** A PNG or JPEG decoded as stored (not oriented); null when it cannot be. */
  decode(bytes: Uint8Array): P | null;
  /**
   * The system reader (absent where there is none): the picture drawn at `size`, oriented for display, and a decoy of its
   * type (bytes that are not a picture) drawn at the same size. Null when nothing could be drawn.
   */
  render?: ((bytes: Uint8Array, kind: PictureKind, size: { width: number; height: number }) => Promise<{ picture: P; decoy: P } | null>) | undefined;
  crop(picture: P, rect: { x: number; y: number; width: number; height: number }): P;
  /** Scaled to `side` pixels square (the codec's best resampling). */
  resize(picture: P, side: number): P;
  /** Its pixels, BGRA, row by row. */
  bitmap(picture: P): Uint8Array;
  fromBitmap(bitmap: Uint8Array, side: number): P;
  png(picture: P): Uint8Array;
}

export type Normalised = { ok: true; png: Uint8Array } | { ok: false; why: Refusal };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** A file's bytes made into a project's picture: a centred PICTURE_SIDE-pixel square PNG; or why not. */
export async function normalisePicture<P extends Picture>(bytes: Uint8Array, codec: PictureCodec<P>): Promise<Normalised> {
  if (bytes.length === 0) return { ok: false, why: 'empty' };
  if (bytes.length > PICTURE_MAX_BYTES) return { ok: false, why: 'big' };
  const sniffed = sniffPicture(bytes);
  if (!sniffed.ok) return sniffed;
  const { kind, width, height, orientation } = sniffed.info;
  if (width < 1 || height < 1) return { ok: false, why: 'empty' };
  if (width > PICTURE_MAX_SIDE || height > PICTURE_MAX_SIDE) return { ok: false, why: 'huge' };
  let square: P;
  if ((kind === 'png' || kind === 'jpeg') && width * height <= MAIN_MAX_PIXELS) {
    const picture = codec.decode(bytes);
    if (!picture || picture.width < 1 || picture.height < 1) return { ok: false, why: 'broken' };
    square = codec.resize(codec.crop(picture, centreSquare(picture.width, picture.height)), PICTURE_SIDE);
    if (orientation !== 1) square = codec.fromBitmap(orient(codec.bitmap(square), PICTURE_SIDE, orientation), PICTURE_SIDE);
  } else {
    if (!codec.render) return { ok: false, why: kind === 'png' || kind === 'jpeg' ? 'huge' : 'unread' };
    // A quarter turn swaps the displayed dimensions, and the reader stretches to the size asked for.
    const turned = orientation >= 5;
    const size = renderSize(turned ? height : width, turned ? width : height);
    const drawn = await codec.render(bytes, kind, size);
    if (!drawn || drawn.picture.width < 1 || drawn.picture.height < 1) return { ok: false, why: 'broken' };
    // What the reader could not read, it drew as its type's icon, the same as the decoy.
    if (sameBytes(codec.bitmap(drawn.picture), codec.bitmap(drawn.decoy))) return { ok: false, why: 'broken' };
    square = codec.resize(codec.crop(drawn.picture, centreSquare(drawn.picture.width, drawn.picture.height)), PICTURE_SIDE);
  }
  return { ok: true, png: codec.png(square) };
}

/** Why a picture was refused, as a sentence for a toast. */
export function refusalWords(why: Refusal | 'folder' | 'gone'): string {
  switch (why) {
    case 'gone':
      return 'That file could not be opened.';
    case 'empty':
      return 'That picture is empty: it has no pixels.';
    case 'big':
      return 'That picture is larger than 10 MB. Choose a smaller one.';
    case 'svg':
      return 'SVG pictures can carry scripts. Choose a PNG, JPEG, GIF, WebP or HEIC picture.';
    case 'unknown':
      return 'That file is not a picture Mozel reads. Choose a PNG, JPEG, GIF, WebP or HEIC picture.';
    case 'broken':
      return 'That picture could not be read: it may be damaged. Choose another.';
    case 'huge':
      return 'That picture is too large to read. Choose one under 16,384 pixels a side.';
    case 'unread':
      return 'Only PNG and JPEG pictures can be read here. Choose one of those.';
    case 'folder':
      return 'That is a folder, not a picture.';
  }
}
