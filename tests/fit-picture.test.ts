// A picture past the providers' limits (5 MB of base64, 8000 px a side) is drawn again smaller before it is attached
// (src/renderer/lib/fit-picture.ts), here with a stand-in decoder whose output grows with the area drawn.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitPicture, PICTURE_BYTES_MAX, PICTURE_SIDE_MAX, type DecodedPicture } from '../src/renderer/lib/fit-picture.ts';

/** A picture of `width` × `height` whose files take `perPixel` bytes a pixel for each type. */
const stand = (width: number, height: number, perPixel: Record<string, number>, drawn: string[] = []): (() => Promise<DecodedPicture>) => () =>
  Promise.resolve({
    width,
    height,
    encode(w: number, h: number, type: string) {
      drawn.push(`${type} ${w}x${h}`);
      return Promise.resolve(new Blob([new Uint8Array(Math.round(w * h * (perPixel[type] ?? 1)))]));
    },
  });

test('a picture that fits is sent as it is', async () => {
  const blob = new Blob([new Uint8Array(1000)]);
  const got = await fitPicture(blob, 'image/png', stand(800, 600, {}));
  assert.equal(got?.blob, blob);
  assert.equal(got?.changed, false);
});

test('a large PNG is written as WebP at its own size when that fits, else drawn smaller', async () => {
  const drawn: string[] = [];
  const big = new Blob([new Uint8Array(PICTURE_BYTES_MAX + 1)]);
  const asWebp = await fitPicture(big, 'image/png', stand(2000, 1500, { 'image/png': 3, 'image/webp': 0.5 }, drawn));
  assert.equal(asWebp?.mediaType, 'image/webp');
  assert.deepEqual(drawn, ['image/png 2000x1500', 'image/webp 2000x1500']);
  const smaller = await fitPicture(big, 'image/png', stand(4000, 3000, { 'image/png': 3, 'image/webp': 0.5 }));
  assert.ok(smaller && smaller.blob.size <= PICTURE_BYTES_MAX && smaller.changed);
});

test('a JPEG stays a JPEG; a side past 8000 px is drawn smaller even when the bytes fit', async () => {
  const drawn: string[] = [];
  const got = await fitPicture(new Blob([new Uint8Array(PICTURE_BYTES_MAX * 2)]), 'image/jpeg', stand(6000, 4000, { 'image/jpeg': 0.4 }, drawn));
  assert.equal(got?.mediaType, 'image/jpeg');
  assert.ok(drawn.every((one) => one.startsWith('image/jpeg')));
  const tall: string[] = [];
  const narrow = await fitPicture(new Blob([new Uint8Array(1000)]), 'image/png', stand(1000, 12000, { 'image/png': 0.01 }, tall));
  assert.equal(narrow?.changed, true);
  assert.equal(tall[0], `image/png ${Math.round((1000 * PICTURE_SIDE_MAX) / 12000)}x${PICTURE_SIDE_MAX}`);
});

test('a picture the decoder cannot read, or that cannot be made small enough, is refused', async () => {
  const big = new Blob([new Uint8Array(PICTURE_BYTES_MAX + 1)]);
  assert.equal(await fitPicture(big, 'image/png', () => Promise.resolve(null)), null);
  assert.equal(await fitPicture(big, 'image/webp', stand(300, 300, { 'image/webp': 1000 })), null);
});
