// A picture in a conversation, held as a copy made for the box it is shown in. The file may be a window's screenshot of
// some megabytes: held whole, a page keeps its bytes as an address for as long as the conversation is loaded, and 22 MB of
// pixels for each that has been drawn. The picture itself is read again when it is opened (`agent:picture`, `agent:image`).

/** A size in pixels. */
export interface PictureSize {
  width: number;
  height: number;
}

/** A file up to this size is held as it is: a copy would save nothing. */
const SMALL_BYTES = 64 * 1024;
/** What a copy is made for beyond the box itself: a display of two pixels a point, and the page enlarged by a quarter. */
const SHARP = 2.5;

/** The size `picture` is drawn at in a box of these points: whole in it (`contain`), or filling it (`cover`). Never enlarged. */
export function drawnSize(picture: PictureSize, box: PictureSize, fit: 'contain' | 'cover' = 'contain'): PictureSize {
  const by = [box.width / picture.width, box.height / picture.height] as const;
  const scale = Math.min(1, fit === 'contain' ? Math.min(...by) : Math.max(...by));
  return { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) };
}

/** The size of the copy for a picture drawn at `drawn` points; null when the picture is hardly larger than that. */
export function copySize(picture: PictureSize, drawn: PictureSize): PictureSize | null {
  const width = Math.round(drawn.width * SHARP);
  const height = Math.round(drawn.height * SHARP);
  return width * height * 1.2 > picture.width * picture.height ? null : { width: Math.max(1, width), height: Math.max(1, height) };
}

/** Whether a picture moves: a GIF (each is taken for one), an animated WebP or PNG. Its copy would stand still. */
export function moves(bytes: Uint8Array, type: string): boolean {
  if (type === 'image/gif') return true;
  const has = (word: string, from: number, to: number): boolean => {
    const codes = [...word].map((one) => one.charCodeAt(0));
    for (let at = from; at + codes.length <= Math.min(to, bytes.length); at += 1) if (codes.every((code, i) => bytes[at + i] === code)) return true;
    return false;
  };
  if (type === 'image/webp') return has('VP8X', 12, 16) && ((bytes[20] ?? 0) & 0x02) !== 0;
  // (An animated PNG says so before its picture: its control chunk stands before the first `IDAT`.)
  return type === 'image/png' && has('acTL', 8, 4096);
}

/** The bytes of a base64 text. */
export function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
}

/** A picture as a `data:` address (the page's policy draws no `blob:`). */
export function pictureAddress(bytes: Uint8Array | Blob, type: string): Promise<string> {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('The picture could not be read'));
    reader.readAsDataURL(blob);
  });
}

/**
 * The picture's copy for a box, as a `data:` address: read and drawn smaller off the page's own thread, and written as
 * WebP, which keeps what is clear in it. The picture as it is where a copy would save nothing or stand still. Null when
 * the bytes are no picture that can be drawn.
 */
export async function pictureCopy(bytes: Uint8Array, type: string, box: PictureSize, fit: 'contain' | 'cover' = 'contain'): Promise<string | null> {
  if (bytes.length <= SMALL_BYTES || moves(bytes, type)) return pictureAddress(bytes, type);
  let whole: ImageBitmap | null = null;
  try {
    whole = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    const size = copySize(whole, drawnSize(whole, box, fit));
    if (size === null) return await pictureAddress(bytes, type);
    const small = await createImageBitmap(whole, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    const canvas = new OffscreenCanvas(size.width, size.height);
    canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(small);
    return await pictureAddress(await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 }), 'image/webp');
  } catch {
    return null;
  } finally {
    whole?.close();
  }
}
