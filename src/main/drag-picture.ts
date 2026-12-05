// A picture dropped into a conversation that gave the page no file: macOS hands some drags to an app as a promise of a
// file to be written later (a screenshot's floating thumbnail among them), which Chromium may give the page as nothing
// at all. After such a drop, main reads the system's drag pasteboard once: a picture's own data on it (PNG, or TIFF made
// PNG), or a picture file it names. Only on the user's drop, only pictures, each at most PICTURE_MAX and the picture its
// first bytes say; nothing is kept or sent.

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { PICTURE_MAX, pictureType } from '../shared/agent.ts';

export interface DraggedPicture {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
  name: string;
}

/** JXA: the drag pasteboard's file URLs and its picture data (PNG, or TIFF turned into PNG), as one line of JSON. */
const READ = `ObjC.import('AppKit');
function run() {
  const pb = $.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag);
  const files = [];
  const items = pb.pasteboardItems;
  for (let i = 0; i < (items.isNil() ? 0 : items.count); i++) {
    const url = items.objectAtIndex(i).stringForType('public.file-url');
    if (!url.isNil()) files.push(ObjC.unwrap($.NSURL.URLWithString(url).path));
  }
  let data = pb.dataForType('public.png');
  if (data.isNil()) {
    const tiff = pb.dataForType('public.tiff');
    if (!tiff.isNil()) {
      const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
      if (!rep.isNil()) data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    }
  }
  const png = data.isNil() || Number(data.length) > ${PICTURE_MAX} ? null : ObjC.unwrap(data.base64EncodedStringWithOptions(0));
  return JSON.stringify({ files: files.slice(0, 10), png });
}`;

/** What the drag pasteboard holds, read by the system's own scripting (no package, no native module). */
function readPasteboard(): Promise<{ files: string[]; png: string | null }> {
  if (process.platform !== 'darwin') return Promise.resolve({ files: [], png: null });
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', READ], { timeout: 5_000, maxBuffer: Math.ceil(PICTURE_MAX * 1.4) + 65_536 }, (error, stdout) => {
      if (error) return resolve({ files: [], png: null });
      try {
        const parsed = JSON.parse(String(stdout).trim()) as { files?: unknown; png?: unknown };
        const files = Array.isArray(parsed.files) ? parsed.files.filter((one): one is string => typeof one === 'string' && one.startsWith('/')) : [];
        resolve({ files, png: typeof parsed.png === 'string' && parsed.png !== '' ? parsed.png : null });
      } catch {
        resolve({ files: [], png: null });
      }
    });
  });
}

/** The pictures of the last drag: the files it names that are pictures, else its picture data. */
export async function draggedPictures(read: () => Promise<{ files: string[]; png: string | null }> = readPasteboard): Promise<DraggedPicture[]> {
  const { files, png } = await read();
  const out: DraggedPicture[] = [];
  for (const file of files) {
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > PICTURE_MAX) continue;
      const bytes = await readFile(file);
      const type = pictureType(file, bytes.subarray(0, 16));
      if (type) out.push({ mediaType: type, data: bytes.toString('base64'), name: file.split('/').pop() ?? 'picture' });
    } catch {
      /* a file that cannot be read is no picture */
    }
  }
  if (out.length === 0 && png) {
    const head = Buffer.from(png.slice(0, 32), 'base64');
    if (pictureType('dropped.png', head) === 'image/png') out.push({ mediaType: 'image/png', data: png, name: 'dropped.png' });
  }
  return out;
}
