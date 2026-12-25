// Renders assets/icon.svg into assets/icon-1024.png (the master of the macOS .icns) and assets/icon-512.png (Linux,
// and the window icon on Windows and Linux), and assets/icon-small.svg into assets/icon-32.png and icon-16.png (the
// .icns's smallest entries). Run `npm run icon` after changing the SVGs and commit the pictures.
//
// Rendering happens in an off-screen transparent Electron window so that transparent areas stay transparent (Quick
// Look fills them with white). Each PNG carries the SVG's SHA-256 in a text chunk so that tests/icon.test.ts can
// detect a picture older than its SVG.
import { app, BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.join(import.meta.dirname, '..');
/**
 * The icon, and a small version for the 16 and 32 px .icns entries with a thicker cream ring, which would otherwise
 * blur into the background at that size.
 */
const DRAWINGS = [
  { source: path.join(root, 'assets/icon.svg'), sizes: [1024, 512] },
  { source: path.join(root, 'assets/icon-small.svg'), sizes: [32, 16] },
];
const KEY = 'mozel:svg-sha256';

/** A PNG with one more text chunk (`key`, `value`) right after its header chunk. */
function withText(png, key, value) {
  const data = Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]);
  const type = Buffer.from('tEXt', 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])) >>> 0);
  // Signature (8 bytes), then IHDR: length (4), type (4), 13 bytes, CRC (4).
  const at = 8 + 4 + 4 + 13 + 4;
  return Buffer.concat([png.subarray(0, at), length, type, data, crc, png.subarray(at)]);
}

// A temporary profile, so the script never touches the app's own userData.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mozel-icon-')));
app.dock?.hide();
app.on('window-all-closed', () => {});
setTimeout(() => {
  console.error('[icon] gave up after 60 s');
  app.exit(2);
}, 60_000);

/** Renders one drawing at 1024 px in a clear window and writes it at each of its sizes; false when the corner is not clear. */
async function render(win, { source, sizes }) {
  const svg = fs.readFileSync(source, 'utf8');
  const hash = crypto.createHash('sha256').update(svg).digest('hex');
  const page = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:1024px;height:1024px}</style>${svg}`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const shot = await win.webContents.capturePage();
  const size = shot.getSize();
  const master = size.width === 1024 && size.height === 1024 ? shot : shot.resize({ width: 1024, height: 1024, quality: 'best' });
  const corner = master.toBitmap().subarray(0, 4);
  if (corner[3] !== 0) {
    console.error(`[icon] ${path.relative(root, source)}: the corner is not clear (alpha ${corner[3]}): nothing written`);
    return false;
  }
  for (const px of sizes) {
    const image = px === 1024 ? master : master.resize({ width: px, height: px, quality: 'best' });
    const file = path.join(root, `assets/icon-${px}.png`);
    fs.writeFileSync(file, withText(image.toPNG(), KEY, hash));
    console.log(`[icon] ${path.relative(root, file)} (${px} px, drawing ${path.relative(root, source)} ${hash.slice(0, 12)})`);
  }
  return true;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  for (const drawing of DRAWINGS) {
    if (!(await render(win, drawing))) {
      app.exit(1);
      return;
    }
  }
  app.exit(0);
});
