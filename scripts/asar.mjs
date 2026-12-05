// Packs a folder into an asar archive, the one file Electron loads an app from, with the
// integrity record Electron checks when the app is sealed (the fuses, scripts/package.mjs).
// Written out here because the format is small and the packaging has no dependency:
//
//   [uint32 4][uint32 n]            a "pickle" that holds n, the size of the next one
//   [uint32 payload][int32 len][header JSON, padded to 4 bytes]
//   [the files, one after the other]
//
// The header names every file with its size, its offset behind the header (as a string), and
// the SHA-256 of the file and of each 4 MiB block of it. A file marked `unpacked` is not in
// the archive: it lies beside it in `<archive>.unpacked/` (native modules and programs must be
// real files). Electron checks the header against a hash kept outside the archive (Info.plist
// on macOS) and every file against the header.

import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const BLOCK_SIZE = 4 * 1024 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The record Electron checks a file against: its hash, and the hash of every block (the last one may be empty). */
export function fileIntegrity(bytes) {
  const blocks = [];
  let at = 0;
  for (; bytes.length - at >= BLOCK_SIZE; at += BLOCK_SIZE) blocks.push(sha256(bytes.subarray(at, at + BLOCK_SIZE)));
  blocks.push(sha256(bytes.subarray(at)));
  return { algorithm: 'SHA256', hash: sha256(bytes), blockSize: BLOCK_SIZE, blocks };
}

/** The two pickles in front of the files, for a header already turned into its JSON string. */
export function headerBytes(headerString) {
  const text = Buffer.from(headerString, 'utf8');
  const padded = Math.ceil(text.length / 4) * 4;
  const header = Buffer.alloc(8 + padded);
  header.writeUInt32LE(4 + padded, 0);
  header.writeInt32LE(text.length, 4);
  text.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header]);
}

/**
 * Packs `source` into the archive `target`. `unpack(relativePath)` says which files stay
 * outside (in `target + '.unpacked'`). Returns the header's hash, which goes where Electron
 * looks for it, and what was packed.
 */
export async function packAsar(source, target, options = {}) {
  const unpack = options.unpack ?? (() => false);
  const header = { files: {} };
  const packed = [];
  const unpacked = [];
  let offset = 0;
  const walk = async (dir, node, relative) => {
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      const full = path.join(dir, name);
      const rel = relative ? `${relative}/${name}` : name;
      const info = await lstat(full);
      if (info.isSymbolicLink()) throw new Error(`asar: a link is not packed: ${rel}`);
      if (info.isDirectory()) {
        node.files[name] = { files: {} };
        await walk(full, node.files[name], rel);
        continue;
      }
      const bytes = await readFile(full);
      const entry = { size: bytes.length, integrity: fileIntegrity(bytes) };
      if (unpack(rel)) {
        entry.unpacked = true;
        const outside = path.join(`${target}.unpacked`, ...rel.split('/'));
        await mkdir(path.dirname(outside), { recursive: true });
        await copyFile(full, outside);
        await chmod(outside, info.mode & 0o777);
        unpacked.push(rel);
      } else {
        entry.offset = String(offset);
        offset += bytes.length;
        packed.push({ rel, bytes });
      }
      if (process.platform !== 'win32' && info.mode & 0o100) entry.executable = true;
      node.files[name] = entry;
    }
  };
  await walk(source, header, '');
  const headerString = JSON.stringify(header);
  await mkdir(path.dirname(target), { recursive: true });
  const out = await open(target, 'w');
  try {
    await out.write(headerBytes(headerString));
    for (const file of packed) await out.write(file.bytes);
  } finally {
    await out.close();
  }
  return { headerHash: sha256(Buffer.from(headerString, 'utf8')), files: packed.map((file) => file.rel), unpacked };
}

/** Reads an archive's header back (for checks): the JSON, and where the files begin. */
export async function readAsarHeader(archive) {
  const bytes = await readFile(archive);
  const headerSize = bytes.readUInt32LE(4);
  const length = bytes.readInt32LE(12);
  const headerString = bytes.subarray(16, 16 + length).toString('utf8');
  return { header: JSON.parse(headerString), headerString, filesStart: 8 + headerSize };
}
