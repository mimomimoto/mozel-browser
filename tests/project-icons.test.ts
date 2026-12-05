// A project's icon: what a file is, read from its first bytes; a picture made into a centred
// square of 128 pixels, a PNG, turned as its EXIF says; what is refused and why; and the store that keeps each
// project's icon by its folder (kept, replaced, reset, tidied, a newer change winning over an upload under way).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { centreSquare, normalisePicture, orient, refusalWords, renderSize, sniffPicture, type Picture, type PictureCodec, type PictureKind } from '../src/main/icon-image.ts';
import { ProjectIconStore } from '../src/main/project-icons.ts';
import { invokeSchemas, PRELOAD_ONLY_CHANNELS } from '../src/shared/ipc.ts';
import { PICTURE_MAX_BYTES, PICTURE_SIDE, projectMarkKey } from '../src/shared/project-icons.ts';

// ----- bytes of each kind -------------------------------------------------------------

const concat = (...parts: Array<Uint8Array | number[]>): Uint8Array => {
  const all = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const ascii = (text: string): Uint8Array => Uint8Array.from([...text].map((c) => c.charCodeAt(0)));
const u16be = (n: number): number[] => [(n >> 8) & 255, n & 255];
const u16le = (n: number): number[] => [n & 255, (n >> 8) & 255];
const u24le = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const u32be = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** A PNG's signature and header; `tail` is what the stand-in decoder reads (1: thirds across, 2: halves down, 0: unreadable). */
const png = (width: number, height: number, tail = 1): Uint8Array => concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32be(13), ascii('IHDR'), u32be(width), u32be(height), [8, 6, 0, 0, 0], u32be(0), [tail]);
/** An EXIF block (a TIFF file) naming one orientation, big- or little-endian. */
const exif = (orientation: number, le = false): Uint8Array =>
  le
    ? concat(ascii('II'), u16le(42), [8, 0, 0, 0], u16le(1), u16le(0x0112), u16le(3), [1, 0, 0, 0], u16le(orientation), [0, 0], [0, 0, 0, 0])
    : concat(ascii('MM'), u16be(42), u32be(8), u16be(1), u16be(0x0112), u16be(3), u32be(1), u16be(orientation), [0, 0], u32be(0));
const jpeg = (width: number, height: number, orientation: number | null = null, tail = 1, le = false): Uint8Array => {
  const app1 = orientation === null ? new Uint8Array() : (() => {
    const body = concat(ascii('Exif\0\0'), exif(orientation, le));
    return concat([0xff, 0xe1], u16be(body.length + 2), body);
  })();
  const app0 = concat([0xff, 0xe0], u16be(16), ascii('JFIF\0'), [1, 1, 0], u16be(1), u16be(1), [0, 0]);
  const sof = concat([0xff, 0xc0], u16be(17), [8], u16be(height), u16be(width), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return concat([0xff, 0xd8], app0, app1, sof, [0xff, 0xda, 0, 2], [tail]);
};
const gif = (width: number, height: number): Uint8Array => concat(ascii('GIF89a'), u16le(width), u16le(height), [0xf0, 0, 0], [0, 0, 0, 255, 255, 255], [0x3b]);
const riff = (chunk: string, data: Uint8Array): Uint8Array => concat(ascii('RIFF'), [0, 0, 0, 0], ascii('WEBP'), ascii(chunk), [data.length & 255, 0, 0, 0], data);
const webpLossy = (width: number, height: number): Uint8Array => riff('VP8 ', concat([0, 0, 0], [0x9d, 0x01, 0x2a], u16le(width), u16le(height), new Uint8Array(8)));
const webpLossless = (width: number, height: number): Uint8Array => {
  const bits = (width - 1) | ((height - 1) << 14);
  return riff('VP8L', concat([0x2f], [bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255], new Uint8Array(4)));
};
const webpExtended = (width: number, height: number): Uint8Array => riff('VP8X', concat([0, 0, 0, 0], u24le(width - 1), u24le(height - 1)));
const box = (type: string, ...parts: Array<Uint8Array | number[]>): Uint8Array => {
  const body = concat(...parts);
  return concat(u32be(body.length + 8), ascii(type), body);
};
const fullBox = (type: string, version: number, flags: number, ...parts: Array<Uint8Array | number[]>): Uint8Array => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const ispe = (width: number, height: number): Uint8Array => fullBox('ispe', 0, 0, u32be(width), u32be(height));
/** A HEIF whose primary item (1) has an extent and a rotation; item 2 (its thumbnail) a smaller extent. */
const heif = (brand: string, map = true, angle = 3): Uint8Array => {
  const ipco = box('ipco', ispe(4032, 3024), box('irot', [angle]), ispe(320, 240));
  const ipma = fullBox('ipma', 0, 0, u32be(2), u16be(2), [1, 3], u16be(1), [2, 0x81, 2]);
  const meta = fullBox('meta', 0, 0, fullBox('hdlr', 0, 0, u32be(0), ascii('pict'), new Uint8Array(13)), fullBox('pitm', 0, 0, u16be(1)), box('iprp', ipco, ...(map ? [ipma] : [])));
  return concat(box('ftyp', ascii(brand), u32be(0), ascii('mif1'), ascii(brand)), meta, box('mdat', [1, 2, 3]));
};

test('what a file is, from its first bytes: its kind and its sides, never its name', () => {
  assert.deepEqual(sniffPicture(png(300, 100)), { ok: true, info: { kind: 'png', width: 300, height: 100, orientation: 1 } });
  assert.deepEqual(sniffPicture(jpeg(640, 480)), { ok: true, info: { kind: 'jpeg', width: 640, height: 480, orientation: 1 } });
  // EXIF's orientation, written either way round.
  assert.equal((sniffPicture(jpeg(640, 480, 6)) as { info: { orientation: number } }).info.orientation, 6);
  assert.equal((sniffPicture(jpeg(640, 480, 8, 1, true)) as { info: { orientation: number } }).info.orientation, 8);
  assert.deepEqual(sniffPicture(gif(30, 20)), { ok: true, info: { kind: 'gif', width: 30, height: 20, orientation: 1 } });
  for (const make of [webpLossy, webpLossless, webpExtended]) assert.deepEqual(sniffPicture(make(300, 100)), { ok: true, info: { kind: 'webp', width: 300, height: 100, orientation: 1 } }, make.name);
  // A HEIF: the primary item's extent and rotation (a quarter turn clockwise: EXIF's 6), not its thumbnail's.
  assert.deepEqual(sniffPicture(heif('heic')), { ok: true, info: { kind: 'heif', width: 4032, height: 3024, orientation: 6 } });
  assert.deepEqual(sniffPicture(heif('heic', true, 1)), { ok: true, info: { kind: 'heif', width: 4032, height: 3024, orientation: 8 } });
  // Without a map of what belongs to which item, the largest extent the file names.
  assert.deepEqual(sniffPicture(heif('heic', false, 0)), { ok: true, info: { kind: 'heif', width: 4032, height: 3024, orientation: 1 } });
  assert.equal((sniffPicture(heif('avif')) as { info: { kind: PictureKind } }).info.kind, 'avif');
});

test('an SVG is refused by name, wherever its tag stands; anything else that is no picture as unknown; a cut file as broken', () => {
  for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', `${String.fromCharCode(0xfeff)}  <svg/>`, '<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg/>', '<?xml version="1.0"?><svg/>']) {
    assert.deepEqual(sniffPicture(new TextEncoder().encode(text)), { ok: false, why: 'svg' }, text);
  }
  for (const text of ['hello', '<html><body>no picture</body></html>', '{"a":1}', 'GIF8']) assert.deepEqual(sniffPicture(new TextEncoder().encode(text)), { ok: false, why: 'unknown' }, text);
  assert.deepEqual(sniffPicture(new Uint8Array()), { ok: false, why: 'empty' });
  assert.deepEqual(sniffPicture(png(10, 10).subarray(0, 12)), { ok: false, why: 'broken' });
  assert.deepEqual(sniffPicture(concat([0xff, 0xd8, 0xff, 0xe0], u16be(400), new Uint8Array(10))), { ok: false, why: 'broken' });
  assert.deepEqual(sniffPicture(riff('VP8 ', new Uint8Array(12))), { ok: false, why: 'broken' });
  assert.deepEqual(sniffPicture(concat(box('ftyp', ascii('mp42'), u32be(0), ascii('isom')))), { ok: false, why: 'unknown' }, 'a film is no picture');
});

// ----- a stand-in codec ---------------------------------------------------------------

interface Fake extends Picture {
  px: Uint8Array;
}
const RED = [0, 0, 255, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [255, 0, 0, 255];
const name = (p: Fake, x: number, y: number): string => {
  const i = (y * p.width + x) * 4;
  const one = [...p.px.subarray(i, i + 4)].join(',');
  return one === RED.join(',') ? 'red' : one === GREEN.join(',') ? 'green' : one === BLUE.join(',') ? 'blue' : one;
};
/** Pixels: thirds across (red, green, blue), or halves down (red over blue). */
const painted = (width: number, height: number, pattern: number): Fake => {
  const px = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) px.set(pattern === 2 ? (y < height / 2 ? RED : BLUE) : [RED, GREEN, BLUE][Math.min(2, Math.floor((x * 3) / width))]!, (y * width + x) * 4);
  return { width, height, px };
};
const calls: string[] = [];
const fakeCodec = (render?: PictureCodec<Fake>['render']): PictureCodec<Fake> => ({
  decode: (bytes) => {
    const sniffed = sniffPicture(bytes);
    const tail = bytes[bytes.length - 1] ?? 0;
    if (!sniffed.ok || tail === 0) return null;
    calls.push(`decode ${sniffed.info.width}x${sniffed.info.height}`);
    return painted(sniffed.info.width, sniffed.info.height, tail);
  },
  render,
  crop: (p, r) => {
    calls.push(`crop ${r.x},${r.y} ${r.width}x${r.height}`);
    const px = new Uint8Array(r.width * r.height * 4);
    for (let y = 0; y < r.height; y += 1) px.set(p.px.subarray(((r.y + y) * p.width + r.x) * 4, ((r.y + y) * p.width + r.x + r.width) * 4), y * r.width * 4);
    return { width: r.width, height: r.height, px };
  },
  resize: (p, side) => {
    calls.push(`resize ${side}`);
    const px = new Uint8Array(side * side * 4);
    for (let y = 0; y < side; y += 1)
      for (let x = 0; x < side; x += 1) {
        const sx = Math.min(p.width - 1, Math.floor((x * p.width) / side));
        const sy = Math.min(p.height - 1, Math.floor((y * p.height) / side));
        px.set(p.px.subarray((sy * p.width + sx) * 4, (sy * p.width + sx) * 4 + 4), (y * side + x) * 4);
      }
    return { width: side, height: side, px };
  },
  bitmap: (p) => p.px,
  fromBitmap: (bitmap, side) => ({ width: side, height: side, px: Uint8Array.from(bitmap) }),
  // What the stand-in "encodes": the square's sides and the colours at its corners and middle.
  png: (p) => {
    const n = p.width - 1;
    return new TextEncoder().encode(JSON.stringify({ format: 'png', width: p.width, height: p.height, tl: name(p, 0, 0), tr: name(p, n, 0), bl: name(p, 0, p.height - 1), br: name(p, n, p.height - 1), mid: name(p, p.width >> 1, p.height >> 1) }));
  },
});
const made = (result: Awaited<ReturnType<typeof normalisePicture>>): Record<string, unknown> => {
  assert.ok(result.ok, JSON.stringify(result));
  return JSON.parse(new TextDecoder().decode(result.png)) as Record<string, unknown>;
};

test('a wide or a tall picture is cut to its centred square, made 128 pixels a side, and encoded as a PNG', async () => {
  assert.equal(PICTURE_SIDE, 128);
  assert.deepEqual(centreSquare(300, 100), { x: 100, y: 0, width: 100, height: 100 });
  assert.deepEqual(centreSquare(100, 301), { x: 0, y: 100, width: 100, height: 100 });
  calls.length = 0;
  // Thirds across: the middle third is what is kept, all green.
  assert.deepEqual(made(await normalisePicture(png(300, 100), fakeCodec())), { format: 'png', width: 128, height: 128, tl: 'green', tr: 'green', bl: 'green', br: 'green', mid: 'green' });
  assert.deepEqual(calls, ['decode 300x100', 'crop 100,0 100x100', 'resize 128']);
  // Halves down, tall: the middle of its height, where red meets blue (cut at the top it would be all red, at the foot all blue).
  assert.deepEqual(made(await normalisePicture(png(50, 150, 2), fakeCodec())), { format: 'png', width: 128, height: 128, tl: 'red', tr: 'red', bl: 'blue', br: 'blue', mid: 'blue' });
  assert.deepEqual(made(await normalisePicture(png(60, 60, 2), fakeCodec())), { format: 'png', width: 128, height: 128, tl: 'red', tr: 'red', bl: 'blue', br: 'blue', mid: 'blue' });
  // A JPEG too; a small one is made larger.
  assert.equal(made(await normalisePicture(jpeg(16, 16), fakeCodec())).width, 128);
});

test('a JPEG is turned as its EXIF says, after it is cut (the centred square is the same pixels either way)', async () => {
  // Red over blue, a quarter turn clockwise: red on the right.
  assert.deepEqual(made(await normalisePicture(jpeg(40, 40, 6, 2), fakeCodec())), { format: 'png', width: 128, height: 128, tl: 'blue', tr: 'red', bl: 'blue', br: 'red', mid: 'red' });
  // Anticlockwise: red on the left; half a turn: blue above.
  assert.equal(made(await normalisePicture(jpeg(40, 40, 8, 2), fakeCodec())).tl, 'red');
  assert.equal(made(await normalisePicture(jpeg(40, 40, 8, 2), fakeCodec())).tr, 'blue');
  assert.equal(made(await normalisePicture(jpeg(40, 40, 3, 2), fakeCodec())).tl, 'blue');
  // Every orientation on a 2-pixel square whose pixels are told apart (a b / c d).
  const square = Uint8Array.from([1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0]);
  const seen = (n: number): number[] => [...orient(square, 2, n)].filter((_, i) => i % 4 === 0);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(seen), [[1, 2, 3, 4], [2, 1, 4, 3], [4, 3, 2, 1], [3, 4, 1, 2], [1, 3, 2, 4], [3, 1, 4, 2], [4, 2, 3, 1], [2, 4, 1, 3]]);
});

test('refused: nothing, over 10 MB, an SVG, no picture, no size, too many pixels a side, what cannot be decoded', async () => {
  const codec = fakeCodec();
  const why = async (bytes: Uint8Array): Promise<string> => {
    const result = await normalisePicture(bytes, codec);
    return result.ok ? 'ok' : result.why;
  };
  assert.equal(await why(new Uint8Array()), 'empty');
  const big = new Uint8Array(PICTURE_MAX_BYTES + 1);
  big.set(png(10, 10));
  assert.equal(await why(big), 'big');
  assert.equal(await why(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), 'svg');
  assert.equal(await why(new TextEncoder().encode('plain words, named .png')), 'unknown');
  assert.equal(await why(png(0, 10)), 'empty');
  assert.equal(await why(gif(10, 0)), 'empty');
  assert.equal(await why(png(20_000, 10)), 'huge');
  assert.equal(await why(png(10, 10, 0)), 'broken');
  // Kinds only the system's reader draws, where there is none.
  assert.equal(await why(gif(10, 10)), 'unread');
  assert.equal(await why(webpLossy(10, 10)), 'unread');
  assert.equal(await why(heif('heic')), 'unread');
  // Each refusal says what to do.
  assert.match(refusalWords('svg'), /^SVG pictures can carry scripts\. Choose a PNG, JPEG, GIF, WebP or HEIC picture\.$/);
  assert.match(refusalWords('big'), /10 MB/);
  assert.match(refusalWords('unknown'), /not a picture/);
});

test('other kinds are drawn by the system’s reader at their own shape; what it draws like its decoy is refused as unreadable', async () => {
  const asked: Array<{ kind: PictureKind; width: number; height: number }> = [];
  const decoy = painted(4, 4, 1);
  let same = false;
  const codec = fakeCodec((_bytes, kind, size) => {
    asked.push({ kind, ...size });
    return Promise.resolve({ picture: same ? { ...decoy, width: size.width, height: size.height, px: decoy.px } : painted(size.width, size.height, 1), decoy: same ? decoy : { ...decoy, px: new Uint8Array(decoy.px.length) } });
  });
  assert.equal(made(await normalisePicture(gif(1000, 500), codec)).mid, 'green');
  assert.equal(made(await normalisePicture(webpExtended(300, 900), codec)).width, 128);
  // A HEIF a quarter turn round is asked for with its sides swapped (the reader turns it, and stretches to what is asked).
  assert.equal(made(await normalisePicture(heif('heic'), codec)).width, 128);
  // A large PNG goes to the reader too, rather than into main's memory.
  assert.equal(made(await normalisePicture(png(8000, 4000), codec)).width, 128);
  assert.deepEqual(asked, [
    { kind: 'gif', width: 512, height: 256 },
    { kind: 'webp', width: 256, height: 768 },
    { kind: 'heif', ...renderSize(3024, 4032) },
    { kind: 'png', width: 512, height: 256 },
  ]);
  assert.deepEqual(renderSize(3024, 4032), { width: 256, height: 341 });
  assert.deepEqual(renderSize(20, 10), { width: 20, height: 10 }, 'a small picture is not made larger by the reader');
  assert.deepEqual(renderSize(16_000, 100), { width: 4096, height: 26 }, 'the longer side at most 4096');
  same = true;
  const refused = await normalisePicture(gif(100, 100), codec);
  assert.deepEqual(refused, { ok: false, why: 'broken' });
});

// ----- the store ----------------------------------------------------------------------

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const setup = () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-project-icons-')));
  const dir = path.join(base, 'profile', 'project-icons');
  const said: number[] = [];
  let gate: Promise<void> | null = null;
  let answer: Awaited<ReturnType<typeof normalisePicture>> = { ok: true, png: PNG_BYTES };
  const store = (): ProjectIconStore =>
    new ProjectIconStore({
      dir,
      normalise: async () => {
        if (gate) await gate;
        return answer;
      },
      changed: () => said.push(said.length),
    });
  const picture = (fileName: string, bytes: Uint8Array = PNG_BYTES): string => {
    const file = path.join(base, fileName);
    writeFileSync(file, bytes);
    return file;
  };
  return { base, dir, said, store, picture, hold: (p: Promise<void> | null) => (gate = p), answer: (next: typeof answer) => (answer = next) };
};
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

test('a ready-made icon or a glyph is kept by the project’s folder and read back; Reset forgets it', async () => {
  const { dir, said, store } = setup();
  const one = store();
  await one.load();
  await one.set('/work/atlas', { icon: 'flask' });
  await one.set('/work/borealis', { glyph: '  🦊 ' });
  assert.deepEqual(one.view(), { '/work/atlas': { icon: 'flask' }, '/work/borealis': { glyph: '🦊' } });
  assert.equal(said.length, 2);
  // The same again says nothing.
  await one.set('/work/atlas', { icon: 'flask' });
  assert.equal(said.length, 2);
  const again = store();
  await again.load();
  assert.deepEqual(again.view(), one.view());
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'icons.json'), 'utf8')), { version: 1, projects: [{ root: '/work/atlas', icon: 'flask' }, { root: '/work/borealis', glyph: '🦊' }] });
  await again.set('/work/atlas', null);
  assert.deepEqual(again.view(), { '/work/borealis': { glyph: '🦊' } });
  assert.equal(again.markOf('/work/atlas'), null);
  assert.equal(projectMarkKey(again.markOf('/work/borealis')), 'g:🦊');
  assert.equal(statSync(path.join(dir, 'icons.json')).mode & 0o777, 0o600);
});

test('a picture: read from the file, kept under an id of its own (never the file’s name or path), replaced, reset', async () => {
  const { base, dir, store, picture } = setup();
  const one = store();
  await one.load();
  const from = picture('holiday photo.jpg');
  assert.deepEqual(await one.give('/work/atlas', from), { outcome: 'set', says: '', svg: false });
  const first = one.keptMarks()['/work/atlas'] as { image: string };
  assert.match(first.image, /^[0-9a-f-]{36}$/);
  assert.deepEqual(files(dir), [`${first.image}.png`, 'icons.json']);
  assert.deepEqual([...readFileSync(path.join(dir, `${first.image}.png`))], [...PNG_BYTES]);
  assert.equal(statSync(path.join(dir, `${first.image}.png`)).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const shown = one.markOf('/work/atlas') as { image: string; id: string };
  assert.equal(shown.id, first.image);
  assert.equal(shown.image, `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`);
  // Where it came from is kept nowhere.
  const list = readFileSync(path.join(dir, 'icons.json'), 'utf8');
  assert.ok(!list.includes('holiday') && !list.includes(base), list);
  // Another picture takes its place: the first file goes.
  await one.give('/work/atlas', picture('second.png'));
  const second = (one.keptMarks()['/work/atlas'] as { image: string }).image;
  assert.notEqual(second, first.image);
  assert.deepEqual(files(dir), [`${second}.png`, 'icons.json']);
  // Kept over a restart.
  const again = store();
  await again.load();
  assert.deepEqual(again.view(), one.view());
  // An icon in its place, or Reset: the picture goes.
  await again.set('/work/atlas', { icon: 'leaf' });
  assert.deepEqual(files(dir), ['icons.json']);
  await again.give('/work/atlas', picture('third.png'));
  await again.set('/work/atlas', null);
  assert.deepEqual(files(dir), ['icons.json']);
  assert.deepEqual(again.view(), {});
});

test('what is not read: a folder, a missing file, a relative path, a file over 10 MB; what the decoder refuses says why', async () => {
  const { base, dir, store, picture, answer } = setup();
  const one = store();
  await one.load();
  mkdirSync(path.join(base, 'a folder.png'));
  assert.deepEqual(await one.give('/work/atlas', path.join(base, 'a folder.png')), { outcome: 'refused', says: refusalWords('folder'), svg: false });
  assert.deepEqual(await one.give('/work/atlas', path.join(base, 'gone.png')), { outcome: 'refused', says: refusalWords('gone'), svg: false });
  assert.equal((await one.give('/work/atlas', 'relative.png')).outcome, 'refused');
  const big = picture('big.png');
  truncateSync(big, PICTURE_MAX_BYTES + 1);
  assert.deepEqual(await one.give('/work/atlas', big), { outcome: 'refused', says: refusalWords('big'), svg: false });
  answer({ ok: false, why: 'svg' });
  assert.deepEqual(await one.give('/work/atlas', picture('x.svg')), { outcome: 'refused', says: refusalWords('svg'), svg: true });
  answer({ ok: false, why: 'unknown' });
  assert.deepEqual(await one.give('/work/atlas', picture('notes.png')), { outcome: 'refused', says: refusalWords('unknown'), svg: false });
  // Nothing was kept for any of them.
  assert.deepEqual(one.view(), {});
  assert.deepEqual(files(dir), []);
});

test('a change made while a picture is being read wins: the picture is then not kept', async () => {
  const { dir, store, picture, hold } = setup();
  const one = store();
  await one.load();
  let open: () => void = () => undefined;
  hold(new Promise<void>((resolve) => (open = resolve)));
  const giving = one.give('/work/atlas', picture('slow.png'));
  await one.set('/work/atlas', { icon: 'moon' });
  open();
  assert.deepEqual(await giving, { outcome: 'canceled', says: '', svg: false });
  assert.deepEqual(one.view(), { '/work/atlas': { icon: 'moon' } });
  assert.deepEqual(files(dir), ['icons.json']);
});

test('tidied at start: a folder no project stands for any more is forgotten with its picture; stray files of Mozel’s go, others stay', async () => {
  const { dir, store, picture } = setup();
  const one = store();
  await one.load();
  await one.give('/work/gone', picture('gone.png'));
  await one.give('/work/kept', picture('kept.png'));
  await one.set('/work/icon-gone', { icon: 'star' });
  const kept = (one.keptMarks()['/work/kept'] as { image: string }).image;
  writeFileSync(path.join(dir, '0b5f1e2a-0000-4000-8000-000000000000.png'), PNG_BYTES);
  writeFileSync(path.join(dir, `incoming-0b5f1e2a-0000-4000-8000-000000000001.heic`), 'x');
  writeFileSync(path.join(dir, `${kept}.png.tmp`), 'x');
  writeFileSync(path.join(dir, 'a note of the user.txt'), 'kept');
  const later = store();
  await later.load();
  await later.tidy(new Set(['/work/kept', '/work/no-icon']));
  assert.deepEqual(Object.keys(later.view()), ['/work/kept']);
  assert.deepEqual(files(dir), [`${kept}.png`, 'a note of the user.txt', 'icons.json'].sort());
  const after = store();
  await after.load();
  assert.deepEqual(Object.keys(after.view()), ['/work/kept']);
});

test('a list read from disk keeps only what it can: absolute folders, known icons, pictures that are there', async () => {
  const { dir, store } = setup();
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, '11111111-2222-4333-8444-555555555555.png'), PNG_BYTES);
  writeFileSync(
    path.join(dir, 'icons.json'),
    JSON.stringify({
      version: 1,
      projects: [
        { root: '/a', icon: 'flask' },
        { root: 'relative', icon: 'flask' },
        { root: '/b', icon: 'rocket' },
        { root: '/c', glyph: 'abc' },
        { root: '/d', image: '11111111-2222-4333-8444-555555555555' },
        { root: '/e', image: '99999999-2222-4333-8444-555555555555' },
        { root: '/f', image: '../../etc/passwd' },
        'nonsense',
      ],
    }),
  );
  const one = store();
  await one.load();
  assert.deepEqual(one.keptMarks(), { '/a': { icon: 'flask' }, '/c': { glyph: 'ab' }, '/d': { image: '11111111-2222-4333-8444-555555555555' } });
  // The entry whose picture is gone is dropped from the file too.
  assert.ok(!readFileSync(path.join(dir, 'icons.json'), 'utf8').includes('99999999'));
});

test('over IPC the page names a project by its folder of tabs and never a path: a path is refused, the drop is the preload’s own', () => {
  const groupId = 'g-1';
  assert.deepEqual(invokeSchemas['project-icon:set'].parse({ groupId, icon: 'flask', glyph: null }), { groupId, icon: 'flask', glyph: null });
  for (const bad of [{ groupId, icon: 'rocket', glyph: null }, { groupId, icon: null, glyph: 'x'.repeat(40) }, { groupId, icon: null, glyph: null, path: '/etc/hosts' }, { root: '/work', icon: null, glyph: null }]) {
    assert.throws(() => invokeSchemas['project-icon:set'].parse(bad), JSON.stringify(bad));
  }
  assert.deepEqual(invokeSchemas['project-icon:upload'].parse({ groupId }), { groupId });
  assert.throws(() => invokeSchemas['project-icon:upload'].parse({ groupId, path: '/Users/me/picture.png' }));
  assert.throws(() => invokeSchemas['project-icon:upload'].parse({ groupId, bytes: [1, 2, 3] }));
  assert.ok(PRELOAD_ONLY_CHANNELS.has('project-icon:drop'));
  assert.equal(PRELOAD_ONLY_CHANNELS.size, 1);
});
