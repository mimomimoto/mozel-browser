// The archive Electron loads a sealed app from (scripts/asar.mjs): its layout, what stays outside, and the integrity
// record every file is checked against.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileIntegrity, headerBytes, packAsar, readAsarHeader, type AsarFile, type AsarFolder } from '../scripts/asar.mjs';

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const at = (header: AsarFolder, rel: string): AsarFile => rel.split('/').reduce<AsarFile | AsarFolder>((node, name) => (node as AsarFolder).files[name]!, header) as AsarFile;

test('a folder is packed into one file: a header that names every file, then the files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-asar-'));
  const source = path.join(dir, 'app');
  await mkdir(path.join(source, 'dist/main'), { recursive: true });
  await mkdir(path.join(source, 'node_modules/node-pty/prebuilds/darwin-arm64'), { recursive: true });
  await writeFile(path.join(source, 'package.json'), '{"name":"mozel","main":"dist/main/index.js"}');
  await writeFile(path.join(source, 'dist/main/index.js'), 'console.log("日本語 too");\n');
  await writeFile(path.join(source, 'dist/empty.txt'), '');
  await writeFile(path.join(source, 'node_modules/node-pty/prebuilds/darwin-arm64/pty.node'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2, 3]));
  await writeFile(path.join(source, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'), '#!/bin/sh\n');
  await chmod(path.join(source, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'), 0o755);

  const archive = path.join(dir, 'out/app.asar');
  const result = await packAsar(source, archive, { unpack: (rel) => /\.node$|\/spawn-helper$/.test(rel) });
  assert.deepEqual(result.files, ['dist/empty.txt', 'dist/main/index.js', 'package.json']);
  assert.deepEqual(result.unpacked, ['node_modules/node-pty/prebuilds/darwin-arm64/pty.node', 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper']);

  // Read back from the layout alone: two size-prefixed records, the JSON header, then the bytes.
  const bytes = await readFile(archive);
  assert.equal(bytes.readUInt32LE(0), 4);
  const headerSize = bytes.readUInt32LE(4);
  assert.equal(bytes.readUInt32LE(8), headerSize - 4, 'the second record says how long its payload is');
  const { header, headerString, filesStart } = await readAsarHeader(archive);
  assert.equal(filesStart, 8 + headerSize);
  assert.equal(headerSize % 4, 0, 'the header is padded to four bytes');
  assert.equal(result.headerHash, sha256(headerString), 'the hash kept outside the archive is the hash of the header as written');

  for (const rel of result.files) {
    const entry = at(header, rel);
    const original = await readFile(path.join(source, rel));
    const packed = bytes.subarray(filesStart + Number(entry.offset), filesStart + Number(entry.offset) + entry.size);
    assert.deepEqual(packed, original, rel);
    assert.equal(entry.integrity.hash, sha256(original), rel);
    assert.deepEqual(entry.integrity.blocks, [sha256(original)], `${rel}: one block for a small file (also an empty one)`);
    assert.equal(entry.unpacked, undefined);
  }
  assert.equal(bytes.length, filesStart + result.files.reduce((sum, rel) => sum + at(header, rel).size, 0), 'nothing else is in the archive');

  // Native code stays outside as real files with their modes, and is still listed (and hashed) in the header.
  for (const rel of result.unpacked) {
    const entry = at(header, rel);
    assert.equal(entry.unpacked, true);
    assert.equal(entry.offset, undefined);
    const outside = path.join(`${archive}.unpacked`, rel);
    assert.deepEqual(await readFile(outside), await readFile(path.join(source, rel)));
    assert.equal(entry.integrity.hash, sha256(await readFile(outside)));
  }
  if (process.platform !== 'win32') {
    assert.equal((await stat(path.join(`${archive}.unpacked`, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'))).mode & 0o777, 0o755);
    assert.equal(at(header, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper').executable, true);
    assert.equal(at(header, 'package.json').executable, undefined);
  }
});

test('blocks of four mebibytes, the last one whatever is left; a link is refused', async () => {
  const block = 4 * 1024 * 1024;
  const big = Buffer.alloc(block * 2 + 5, 7);
  const integrity = fileIntegrity(big);
  assert.equal(integrity.blockSize, block);
  assert.deepEqual(integrity.blocks, [sha256(big.subarray(0, block)), sha256(big.subarray(block, block * 2)), sha256(big.subarray(block * 2))]);
  assert.equal(integrity.hash, sha256(big));
  // A file that ends exactly on a block boundary is followed by the hash of nothing, as Electron's own packer writes it.
  assert.deepEqual(fileIntegrity(Buffer.alloc(block, 1)).blocks, [sha256(Buffer.alloc(block, 1)), sha256('')]);
  assert.deepEqual(fileIntegrity(Buffer.alloc(0)).blocks, [sha256('')]);
  // The header's two records for a string whose length is not a multiple of four.
  const head = headerBytes('{"a":1}');
  assert.deepEqual([head.readUInt32LE(0), head.readUInt32LE(4), head.readUInt32LE(8), head.readInt32LE(12), head.length], [4, 16, 12, 7, 24]);
  assert.equal(head.subarray(16, 23).toString(), '{"a":1}');
  assert.equal(head[23], 0);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-asar-'));
  await mkdir(path.join(dir, 'app'));
  await writeFile(path.join(dir, 'app/real.txt'), 'x');
  await symlink('/etc/hosts', path.join(dir, 'app/link.txt'));
  await assert.rejects(packAsar(path.join(dir, 'app'), path.join(dir, 'app.asar')), /a link is not packed: link\.txt/);
});
