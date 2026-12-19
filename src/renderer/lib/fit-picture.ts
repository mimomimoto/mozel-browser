// A picture made small enough to go with a message. Agents' providers take a picture of at most 5 MB once it is
// written as base64 (a third larger than its bytes) and at most 8000 px on a side, so a larger one is drawn again,
// smaller, before it is attached: first in its own format, then (for a PNG) as WebP, which keeps transparency, and
// then at a smaller size, until it fits.

/** The most bytes a picture may have: 5 MB of base64. */
export const PICTURE_BYTES_MAX = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** The longest side a provider takes. */
export const PICTURE_SIDE_MAX = 8000;
/** Below this the picture would say little: give up instead. */
const SIDE_MIN = 256;

type PictureType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** A decoded picture that can be written again at another size. */
export interface DecodedPicture {
  width: number;
  height: number;
  encode(width: number, height: number, type: 'image/png' | 'image/jpeg' | 'image/webp', quality?: number): Promise<Blob>;
}

interface FittedPicture {
  blob: Blob;
  mediaType: PictureType;
  /** True when the picture was drawn again. */
  changed: boolean;
}

/** The picture as it can go: unchanged when it fits, else drawn again smaller; null when it cannot be made to fit. */
export async function fitPicture(blob: Blob, mediaType: PictureType, decode: (blob: Blob) => Promise<DecodedPicture | null>): Promise<FittedPicture | null> {
  if (blob.size <= PICTURE_BYTES_MAX) {
    // Small in bytes, but a side past the limit still needs a new drawing.
    const picture = await decode(blob);
    if (!picture || Math.max(picture.width, picture.height) <= PICTURE_SIDE_MAX) return { blob, mediaType, changed: false };
    return redraw(picture, mediaType);
  }
  const picture = await decode(blob);
  return picture ? redraw(picture, mediaType) : null;
}

async function redraw(picture: DecodedPicture, mediaType: PictureType): Promise<FittedPicture | null> {
  // A GIF is written as a PNG (its first frame); a JPEG stays a JPEG.
  const tries: { type: 'image/png' | 'image/jpeg' | 'image/webp'; quality?: number }[] =
    mediaType === 'image/jpeg' ? [{ type: 'image/jpeg', quality: 0.9 }] : mediaType === 'image/webp' ? [{ type: 'image/webp', quality: 0.9 }] : [{ type: 'image/png' }, { type: 'image/webp', quality: 0.9 }];
  const long = Math.max(picture.width, picture.height);
  let scale = Math.min(1, PICTURE_SIDE_MAX / long);
  while (long * scale >= SIDE_MIN) {
    const width = Math.max(1, Math.round(picture.width * scale));
    const height = Math.max(1, Math.round(picture.height * scale));
    for (const one of tries) {
      const blob = await picture.encode(width, height, one.type, one.quality);
      if (blob.size > 0 && blob.size <= PICTURE_BYTES_MAX) return { blob, mediaType: one.type, changed: true };
    }
    scale *= 0.8;
  }
  return null;
}

/** Decodes with the browser's own decoder and writes with an offscreen canvas. */
export async function decodeInBrowser(blob: Blob): Promise<DecodedPicture | null> {
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return null;
  return {
    width: bitmap.width,
    height: bitmap.height,
    async encode(width, height, type, quality) {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) return new Blob();
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      return canvas.convertToBlob(quality === undefined ? { type } : { type, quality });
    },
  };
}
