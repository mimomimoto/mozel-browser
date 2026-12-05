// An animated PNG made of PNG pictures of one size (a recording of an agent's steps, saved: shared/recording.ts): the
// first picture's header, an animation control, and each picture's image data as a frame (APNG, as Chromium and every
// browser of today shows it; https://wiki.mozilla.org/APNG_Specification). Pure, no package.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

let table: Uint32Array | null = null;
/** CRC-32 of PNG's chunks (ISO 3309). */
export function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const byte of bytes) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The chunks of a PNG file, each its type and its data; null when the bytes are no PNG. */
export function pngChunks(png: Uint8Array): Array<{ type: string; data: Uint8Array }> | null {
  if (png.length < 8 || SIGNATURE.some((byte, at) => png[at] !== byte)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) return null;
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    chunks.push({ type, data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
    if (type === 'IEND') break;
  }
  return chunks.length > 0 && chunks[0]!.type === 'IHDR' ? chunks : null;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const u32 = (values: number[]): Uint8Array => {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return out;
};

/**
 * The animation: every picture shown for `delayMs` (at most 65 s), played for ever. All pictures must have the first's
 * width and height; one that does not is refused, as is anything that is no PNG.
 */
export function apng(pngs: readonly Uint8Array[], delayMs: number): Uint8Array {
  if (pngs.length === 0) throw new Error('No picture to make an animation of');
  const parsed = pngs.map((png) => pngChunks(png));
  if (parsed.some((chunks) => chunks === null)) throw new Error('A picture is no PNG');
  const header = parsed[0]![0]!.data;
  const size = (data: Uint8Array): string => Array.from(data.subarray(0, 8)).join(',');
  if (parsed.some((chunks) => size(chunks![0]!.data) !== size(header))) throw new Error('The pictures are not of one size');
  const width = new DataView(header.buffer, header.byteOffset).getUint32(0);
  const height = new DataView(header.buffer, header.byteOffset).getUint32(4);
  const delay = Math.max(1, Math.min(65_535, Math.round(delayMs)));
  const parts: Uint8Array[] = [new Uint8Array(SIGNATURE), chunk('IHDR', header), chunk('acTL', u32([pngs.length, 0]))];
  let sequence = 0;
  parsed.forEach((chunks, index) => {
    // fcTL: sequence, width, height, x, y, then delay (numerator, denominator: ms of 1000), dispose 0, blend 0.
    const control = new Uint8Array(26);
    const view = new DataView(control.buffer);
    view.setUint32(0, sequence++);
    view.setUint32(4, width);
    view.setUint32(8, height);
    view.setUint32(12, 0);
    view.setUint32(16, 0);
    view.setUint16(20, delay);
    view.setUint16(22, 1000);
    parts.push(chunk('fcTL', control));
    for (const { type, data } of chunks!) {
      if (type !== 'IDAT') continue;
      if (index === 0) parts.push(chunk('IDAT', data));
      else {
        const frame = new Uint8Array(4 + data.length);
        new DataView(frame.buffer).setUint32(0, sequence++);
        frame.set(data, 4);
        parts.push(chunk('fdAT', frame));
      }
    }
  });
  parts.push(chunk('IEND', new Uint8Array(0)));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
