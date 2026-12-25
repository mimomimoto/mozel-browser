// renderer/lib/picture-copy.ts: the size a conversation's picture is drawn at, the copy made for it, and the pictures that
// are held as they are. (Drawing the copy is the engine's work, and is tried in the app.)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesOf, copySize, drawnSize, moves } from '../src/renderer/lib/picture-copy.ts';

const BOX = { width: 420, height: 320 };

test('a picture is drawn whole in its box, or fills it, and never larger than it is', () => {
  assert.deepEqual(drawnSize({ width: 1600, height: 1000 }, BOX), { width: 420, height: 263 });
  assert.deepEqual(drawnSize({ width: 1000, height: 1600 }, BOX), { width: 200, height: 320 });
  assert.deepEqual(drawnSize({ width: 200, height: 100 }, BOX), { width: 200, height: 100 });
  // A strip keeps at least a pixel of its short side.
  assert.deepEqual(drawnSize({ width: 9000, height: 4 }, BOX), { width: 420, height: 1 });
  // Cut to a square: its short side is the square's.
  assert.deepEqual(drawnSize({ width: 1600, height: 1000 }, { width: 72, height: 72 }, 'cover'), { width: 115, height: 72 });
});

test('a copy is made for two and a half pixels a point, and only where the picture is well larger than that', () => {
  assert.deepEqual(copySize({ width: 1600, height: 1000 }, { width: 420, height: 263 }), { width: 1050, height: 658 });
  // A window's picture: 22 MB of pixels as it is, under 3 as a copy.
  const window = { width: 2984, height: 1844 };
  const copy = copySize(window, drawnSize(window, BOX))!;
  assert.ok(copy.width * copy.height * 8 < window.width * window.height);
  // Hardly larger than its copy would be, or smaller: held as it is.
  assert.equal(copySize({ width: 1100, height: 690 }, { width: 420, height: 263 }), null);
  assert.equal(copySize({ width: 420, height: 263 }, { width: 420, height: 263 }), null);
});

test('a picture that moves is held as it is: a GIF, an animated WebP, an animated PNG', () => {
  const text = (words: string): number[] => [...words].map((one) => one.charCodeAt(0));
  const png = [0x89, ...text('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...text('IHDR'), ...Array<number>(17).fill(0)];
  assert.equal(moves(Uint8Array.from(text('GIF89a')), 'image/gif'), true);
  assert.equal(moves(Uint8Array.from([...png, 0, 0, 0, 8, ...text('acTL')]), 'image/png'), true);
  assert.equal(moves(Uint8Array.from([...png, 0, 0, 0, 8, ...text('IDAT')]), 'image/png'), false);
  const webp = (flags: number): Uint8Array => Uint8Array.from([...text('RIFF'), 0, 0, 0, 0, ...text('WEBPVP8X'), 10, 0, 0, 0, flags, 0, 0, 0]);
  assert.equal(moves(webp(0x02), 'image/webp'), true);
  assert.equal(moves(webp(0x10), 'image/webp'), false, 'clear, and still');
  assert.equal(moves(Uint8Array.from([...text('RIFF'), 0, 0, 0, 0, ...text('WEBPVP8 '), 2, 2, 2, 2]), 'image/webp'), false);
  assert.equal(moves(Uint8Array.from([0xff, 0xd8, 0xff]), 'image/jpeg'), false);
});

test('a base64 text is its bytes again', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual(bytesOf(Buffer.from(bytes).toString('base64')), bytes);
});
