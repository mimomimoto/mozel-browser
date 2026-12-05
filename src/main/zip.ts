// Reads a ZIP archive that came from somewhere else (the inside of a .crx) and writes its files
// into a folder. Nothing in the archive is trusted: a name that would leave the folder, a link,
// an encrypted or oversized entry, a wrong checksum, or more than the limits below ends the
// whole thing. No dependency: the format's central directory and Node's own inflate.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

export interface ZipLimits {
  entries: number;
  /** Bytes one file may be when unpacked. */
  file: number;
  /** Bytes all files together may be when unpacked. */
  total: number;
}

export const ZIP_LIMITS: ZipLimits = { entries: 20_000, file: 64 * 1024 * 1024, total: 256 * 1024 * 1024 };

export interface ZipEntry {
  /** As written in the archive: "/" between its parts, a "/" at the end for a folder. */
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
  offset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Why a name may not be written under the folder, or null when it may. */
export function entryNameProblem(name: string): string | null {
  if (name === '' || name.length > 1024) return 'a name that is empty or too long';
  if (name.includes('\0') || name.includes('\\')) return 'a name with a character that does not belong in one';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'a name that starts at the top of the disk';
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'a name that steps out of its folder';
  return null;
}

/** The entries of the archive, as its central directory lists them. Throws on what is not a plain ZIP. */
export function zipEntries(zip: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipEntry[] {
  // The end record is the last thing in the file, save for a comment of at most 65535 bytes.
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 65535); at--) {
    if (zip.readUInt32LE(at) === EOCD) {
      end = at;
      break;
    }
  }
  if (end === -1) throw new Error('not a ZIP archive');
  const count = zip.readUInt16LE(end + 10);
  const directorySize = zip.readUInt32LE(end + 12);
  const directoryAt = zip.readUInt32LE(end + 16);
  if (count === 0xffff || directoryAt === 0xffffffff) throw new Error('a ZIP64 archive is not read');
  if (count > limits.entries) throw new Error(`more than ${limits.entries} files`);
  if (directoryAt + directorySize > end) throw new Error('a ZIP archive whose directory lies outside it');
  const entries: ZipEntry[] = [];
  let at = directoryAt;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== CENTRAL) throw new Error('a ZIP archive with a broken directory');
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const attributes = zip.readUInt32LE(at + 38);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error(`"${name}" is encrypted`);
    if (method !== 0 && method !== 8) throw new Error(`"${name}" is packed in a way that is not read`);
    // The file type a Unix archiver wrote: a link is not written, whatever it points at.
    if (((attributes >>> 16) & 0xf000) === 0xa000) throw new Error(`"${name}" is a link`);
    const problem = entryNameProblem(name);
    if (problem) throw new Error(`the archive holds ${problem}`);
    if (size > limits.file) throw new Error(`"${name}" is larger than ${Math.round(limits.file / 1024 / 1024)} MiB`);
    total += size;
    if (total > limits.total) throw new Error(`the archive unpacks to more than ${Math.round(limits.total / 1024 / 1024)} MiB`);
    entries.push({ name, method, compressedSize, size, crc, offset });
  }
  return entries;
}

/** The bytes of one entry, unpacked and checked against its length and checksum. */
export function zipRead(zip: Buffer, entry: ZipEntry): Buffer {
  const at = entry.offset;
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== LOCAL) throw new Error(`"${entry.name}" is not where the archive says`);
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  const packed = zip.subarray(start, start + entry.compressedSize);
  if (packed.length !== entry.compressedSize) throw new Error(`"${entry.name}" is cut short`);
  // Never more than the entry says it is, whatever the packed bytes would unfold to.
  const data = entry.method === 0 ? Buffer.from(packed) : zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
  if (data.length !== entry.size) throw new Error(`"${entry.name}" is not as long as the archive says`);
  if ((zlib.crc32(data) >>> 0) !== entry.crc) throw new Error(`"${entry.name}" does not match its checksum`);
  return data;
}

/**
 * Writes the archive's files under `folder` (made new by the caller). `skip`: entries that are
 * left out. Returns how many files were written.
 */
export async function unzipInto(zip: Buffer, folder: string, skip: (name: string) => boolean = () => false, limits: ZipLimits = ZIP_LIMITS): Promise<number> {
  const root = path.resolve(folder);
  let written = 0;
  for (const entry of zipEntries(zip, limits)) {
    if (skip(entry.name)) continue;
    const target = path.resolve(root, ...entry.name.replace(/\/$/, '').split('/'));
    // The names were checked one by one; this is the same promise kept a second way.
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`"${entry.name}" would be written outside the folder`);
    if (entry.name.endsWith('/')) {
      await mkdir(target, { recursive: true });
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    // "wx": a second entry with the same name does not replace the first.
    await writeFile(target, zipRead(zip, entry), { flag: 'wx', mode: 0o644 });
    written += 1;
  }
  return written;
}
