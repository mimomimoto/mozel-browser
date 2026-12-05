// The pictures of a drop that gave the page no file (src/main/drag-picture.ts), from what the drag pasteboard holds:
// picture files it names (checked by their first bytes), else its picture data.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { draggedPictures } from '../src/main/drag-picture.ts';

const ICON = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'hello-ext', 'icon.png');

test('a picture file the drag names is read; a file named like a picture that is none is not', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-drag-'));
  copyFileSync(ICON, path.join(dir, 'Screenshot.png'));
  writeFileSync(path.join(dir, 'fake.png'), 'not a picture');
  const got = await draggedPictures(() => Promise.resolve({ files: [path.join(dir, 'fake.png'), path.join(dir, 'Screenshot.png')], png: null }));
  assert.deepEqual(got.map((one) => [one.name, one.mediaType]), [['Screenshot.png', 'image/png']]);
});

test('without a file, the picture data on the pasteboard is taken when it is a PNG; anything else gives nothing', async () => {
  const png = (await import('node:fs')).readFileSync(ICON).toString('base64');
  assert.deepEqual((await draggedPictures(() => Promise.resolve({ files: [], png }))).map((one) => one.mediaType), ['image/png']);
  assert.deepEqual(await draggedPictures(() => Promise.resolve({ files: [], png: Buffer.from('hello').toString('base64') })), []);
  assert.deepEqual(await draggedPictures(() => Promise.resolve({ files: [], png: null })), []);
});
