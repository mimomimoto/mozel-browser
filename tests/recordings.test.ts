// What an agent did in its lent tabs, recorded a step at a time (src/main/recordings.ts) and saved as an animated PNG
// (src/shared/apng.ts).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { Recordings, RECORDING_STEPS_MAX } from '../src/main/recordings.ts';
import { apng, crc32, pngChunks } from '../src/shared/apng.ts';

/** A PNG of one colour, made here. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows.set(rgb, y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('CRC-32 as PNG has it, and an animation of pictures of one size: its control, a frame each, in sequence', () => {
  assert.equal(crc32(Buffer.from('IEND')), 0xae426082);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const made = apng([png(4, 2, [10, 87, 107]), png(4, 2, [240, 236, 226]), png(4, 2, [0, 0, 0])], 1200);
  const chunks = pngChunks(made)!;
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'IEND']);
  const u32 = (data: Uint8Array, at: number) => new DataView(data.buffer, data.byteOffset).getUint32(at);
  assert.deepEqual([u32(chunks[1]!.data, 0), u32(chunks[1]!.data, 4)], [3, 0]);
  // Sequence numbers run over fcTL and fdAT alike: 0, 1, 2, 3, 4.
  assert.deepEqual([u32(chunks[2]!.data, 0), u32(chunks[4]!.data, 0), u32(chunks[5]!.data, 0), u32(chunks[6]!.data, 0), u32(chunks[7]!.data, 0)], [0, 1, 2, 3, 4]);
  // Each frame stands 1200/1000 s.
  const fc = chunks[2]!.data;
  assert.deepEqual([new DataView(fc.buffer, fc.byteOffset).getUint16(20), new DataView(fc.buffer, fc.byteOffset).getUint16(22)], [1200, 1000]);
  // Every chunk's CRC holds.
  let at = 8;
  const view = new DataView(made.buffer, made.byteOffset);
  while (at < made.length) {
    const length = view.getUint32(at);
    assert.equal(view.getUint32(at + 8 + length), crc32(made.subarray(at + 4, at + 8 + length)));
    at += 12 + length;
  }
  assert.throws(() => apng([png(4, 2, [0, 0, 0]), png(5, 2, [0, 0, 0])], 100), /not of one size/);
  assert.throws(() => apng([Buffer.from('no png')], 100), /no PNG/);
  assert.throws(() => apng([], 100), /No picture/);
});

test('steps are kept a turn at a time, counted, read one by one, saved as one animation, and gone with the conversation', async () => {
  const dir = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-recordings-'))), 'recordings');
  // A "JPEG" here is a PNG already; the animation is at the first step's size.
  const sizes: Array<{ width: number; height: number } | null> = [];
  const recordings = new Recordings({
    dir,
    toPng: (jpeg, size) => {
      sizes.push(size);
      return { png: size ? png(size.width, size.height, [1, 2, 3]) : jpeg, width: 4, height: 2 };
    },
  });
  const [a, b, c] = await Promise.all([recordings.add('thread-1', 'turn-1', png(4, 2, [10, 87, 107]), 'Pressed e3', 1), recordings.add('thread-1', 'turn-1', png(8, 4, [0, 0, 0]), '  Went to\nhttp://127.0.0.1/x ', 2), recordings.add('thread-1', 'turn-2', png(4, 2, [0, 0, 0]), 'Back', 3)]);
  assert.deepEqual([a, b, c], [1, 2, 1]);
  assert.deepEqual(await recordings.counts('thread-1'), { 'turn-1': 2, 'turn-2': 1 });
  assert.deepEqual(await recordings.steps('thread-1', 'turn-1'), [
    { n: 1, words: 'Pressed e3', at: 1 },
    { n: 2, words: 'Went to http://127.0.0.1/x', at: 2 },
  ]);
  const second = await recordings.step('thread-1', 'turn-1', 2);
  assert.equal(second!.words, 'Went to http://127.0.0.1/x');
  assert.equal(Buffer.from(second!.data, 'base64').length, png(8, 4, [0, 0, 0]).length);
  assert.equal(await recordings.step('thread-1', 'turn-1', 3), null);
  const animation = await recordings.animation('thread-1', 'turn-1');
  assert.deepEqual(pngChunks(animation)!.map((one) => one.type), ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND']);
  assert.deepEqual(sizes, [null, { width: 4, height: 2 }]);
  await assert.rejects(recordings.animation('thread-1', 'none'), /Nothing was recorded/);
  // A name that is no id is not a folder.
  await assert.rejects(recordings.add('../x', 'turn-1', png(1, 1, [0, 0, 0]), 'x', 1), /Not a recording/);
  await assert.rejects(recordings.steps('thread-1', '../../x'), /Not a recording/);
  // Gone with its conversation.
  await recordings.forget('thread-1');
  assert.equal(existsSync(path.join(dir, 'thread-1')), false);
  assert.deepEqual(await recordings.counts('thread-1'), {});
  assert.ok(RECORDING_STEPS_MAX >= 60);
});
