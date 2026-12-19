// Electron's codec for a project's picture (main/icon-image.ts): nativeImage decodes PNG and JPEG in main, and on macOS
// its thumbnail (Quick Look, in a separate process) draws the other kinds. The system reader is given a copy of the
// bytes main read and sniffed, in Mozel's own folder, never the user's file, so what is drawn is what was checked. The
// copy and the decoy beside it are removed as soon as they are drawn.

import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nativeImage, type NativeImage } from 'electron';
import type { Picture, PictureCodec, PictureKind } from './icon-image.ts';

interface Pic extends Picture {
  image: NativeImage;
}

const wrap = (image: NativeImage): Pic => {
  const { width, height } = image.getSize();
  return { image, width, height };
};

/** File extensions for the system reader, which picks its decoder by file name. */
const EXTENSION: Record<PictureKind, string> = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp', heif: 'heic', avif: 'avif' };
/** A decoy given to the reader beside a picture: not a picture at all, so it draws the file type's icon. */
const DECOY = Buffer.from('not a picture\n');

/** `dir`: Mozel's own folder, where the reader's copies exist while they are drawn. */
export function electronCodec(dir: string): PictureCodec<Pic> {
  return {
    decode: (bytes) => {
      const image = nativeImage.createFromBuffer(Buffer.from(bytes), { scaleFactor: 1 });
      return image.isEmpty() ? null : wrap(image);
    },
    render:
      process.platform === 'darwin'
        ? async (bytes, kind, size) => {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const id = randomUUID();
            const copy = path.join(dir, `incoming-${id}.${EXTENSION[kind]}`);
            const decoy = path.join(dir, `decoy-${id}.${EXTENSION[kind]}`);
            try {
              await writeFile(copy, bytes, { mode: 0o600 });
              await writeFile(decoy, DECOY, { mode: 0o600 });
              const [picture, other] = await Promise.all([nativeImage.createThumbnailFromPath(copy, size), nativeImage.createThumbnailFromPath(decoy, size)]);
              if (picture.isEmpty() || other.isEmpty()) return null;
              // A thumbnail comes at two scales: take the one at the requested size.
              const once = (image: NativeImage): Pic => wrap(nativeImage.createFromBitmap(image.toBitmap({ scaleFactor: 1 }), { ...image.getSize(), scaleFactor: 1 }));
              return { picture: once(picture), decoy: once(other) };
            } catch {
              return null;
            } finally {
              await rm(copy, { force: true }).catch(() => undefined);
              await rm(decoy, { force: true }).catch(() => undefined);
            }
          }
        : undefined,
    crop: (picture, rect) => wrap(picture.image.crop(rect)),
    resize: (picture, side) => wrap(picture.image.resize({ width: side, height: side, quality: 'best' })),
    bitmap: (picture) => picture.image.toBitmap({ scaleFactor: 1 }),
    fromBitmap: (bitmap, side) => wrap(nativeImage.createFromBitmap(Buffer.from(bitmap), { width: side, height: side, scaleFactor: 1 })),
    png: (picture) => picture.image.toPNG({ scaleFactor: 1 }),
  };
}
