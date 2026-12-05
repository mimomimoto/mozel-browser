// A page stood in for by its picture while the stage glides (src/shared/stage-picture.ts): how the
// picture is held in a pane of another width, read from its pixels, and the cover a page wears while it lays itself out
// at its new place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { coverScript, edgeRows, readEdgeRows, readEdges, UNCOVER_SCRIPT } from '../src/shared/stage-picture.ts';

type RGB = [number, number, number];
/** A picture `width` × `height` pixels (BGRA, as Electron's `toBitmap`), each pixel's colour from `at(x, y)`. */
function picture(width: number, height: number, at: (x: number, y: number) => RGB): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = at(x, y);
      const i = (y * width + x) * 4;
      out[i] = b;
      out[i + 1] = g;
      out[i + 2] = r;
      out[i + 3] = 255;
    }
  }
  return out;
}
const white: RGB = [255, 255, 255];
const ink: RGB = [20, 20, 20];
const grey: RGB = [240, 240, 240];

test('a page whose content stands in the middle with even margins of one colour is held by its middle', () => {
  // 400 × 200 pixels at 2 pixels a point: a column of 120 points in the middle, margins of 40 points either side.
  const bitmap = picture(400, 200, (x) => (x >= 80 && x < 320 ? ink : grey));
  assert.deepEqual(readEdges(bitmap, 400, 200, 2), { anchor: 'center', left: '#f0f0f0', right: '#f0f0f0' });
});

test('a page that fills its width, or whose margins differ, is held by its left edge; the right edge gives the colour beside it', () => {
  const full = picture(400, 200, (x) => (x < 4 ? [255, 0, 255] : x > 395 ? [0, 255, 255] : white));
  assert.deepEqual(readEdges(full, 400, 200, 2), { anchor: 'left', left: '#ff00ff', right: '#00ffff' });
  // A sidebar of the site's own at the left: margins of 10 and 100 points.
  const lopsided = picture(400, 200, (x) => (x >= 20 && x < 200 ? ink : white));
  assert.equal(readEdges(lopsided, 400, 200, 2).anchor, 'left');
  // Margins under 24 points are a page's padding, not a column in the middle.
  const padded = picture(400, 200, (x) => (x >= 30 && x < 370 ? ink : white));
  assert.equal(readEdges(padded, 400, 200, 2).anchor, 'left');
});

test('the fifteen rows alone (as main crops them) read what the whole bitmap reads', () => {
  const cases = [
    picture(400, 200, (x) => (x >= 80 && x < 320 ? ink : grey)),
    picture(400, 200, (x) => (x < 4 ? [255, 0, 255] : x > 395 ? [0, 255, 255] : white)),
    picture(400, 200, (x, y) => (y < 60 && x >= 80 && x < 320 ? ink : grey)),
    picture(400, 200, (x, y) => (x >= 20 + (y % 7) && x < 200 ? ink : white)),
  ];
  for (const bitmap of cases) {
    const rows = edgeRows(200).map((y) => bitmap.slice(y * 400 * 4, (y + 1) * 400 * 4));
    assert.equal(rows.length, 15);
    assert.deepEqual(readEdgeRows(rows, 400, 2), readEdges(bitmap, 400, 200, 2));
  }
});

test('rows of one colour all across say nothing; a blank page is held by its left edge', () => {
  // Content only in the top fifth: the other rows are blank, the content rows still decide.
  const top = picture(400, 200, (x, y) => (y < 60 && x >= 80 && x < 320 ? ink : grey));
  assert.equal(readEdges(top, 400, 200, 2).anchor, 'center');
  assert.equal(readEdges(picture(400, 200, () => white), 400, 200, 2).anchor, 'left');
  // A bitmap shorter than its size says, or none at all: held by its left edge on white.
  assert.deepEqual(readEdges(new Uint8Array(10), 400, 200, 2), { anchor: 'left', left: '#ffffff', right: '#ffffff' });
});

test('the cover is the picture, held as the chrome page held it, on the edge colour, above everything and deaf to the pointer', () => {
  const look = { image: 'data:image/jpeg;base64,AAAA', width: 838, height: 805, anchor: 'center' as const, left: '#f0f0f0', right: '#00ffff' };
  const script = coverScript(look);
  assert.match(script, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.match(script, /pointer-events:none/);
  assert.match(script, /z-index:2147483647/);
  assert.match(script, /background:#f0f0f0/);
  assert.match(script, /left:50%;transform:translateX\(-50%\);width:838px;height:805px/);
  assert.ok(script.includes(JSON.stringify(look.image)));
  // Not shown when the picture cannot be: a page is never covered by a plain colour.
  assert.match(script, /\(\) => false\)/);
  const left = coverScript({ ...look, anchor: 'left' });
  assert.match(left, /background:#00ffff/);
  assert.match(left, /left:0;width:838px/);
  // Both scripts parse (compiled, not run).
  assert.doesNotThrow(() => new vm.Script(script));
  assert.doesNotThrow(() => new vm.Script(UNCOVER_SCRIPT));
});
