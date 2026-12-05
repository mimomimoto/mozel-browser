// The icons a Chrome-family browser already keeps for its pages (its "Favicons" SQLite file: `icon_mapping` names an
// icon for each page, `favicon_bitmaps` holds that icon as PNG at 16 and 32 px), read through a copy as the History
// importer does (the live file is in use). Bookmarks brought from that browser wear them at once, without a request to
// any site.

import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** An icon larger than this is not taken (a 32 px PNG is 0.5 to 3 KB). */
export const ICON_MAX_BYTES = 12 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** "https://host/" and the first address past every page of that host, for a range read of the sorted index. */
function hostRange(url: string): [string, string] | null {
  try {
    const { protocol, host } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    return [`${protocol}//${host}/`, `${protocol}//${host}0`];
  } catch {
    return null;
  }
}

/** The PNG of a row, as a data address, when it is one and small enough. */
function dataUrl(bytes: unknown): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return null;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!buffer.subarray(0, 4).equals(PNG)) return null;
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

// 32 px first (crisp at the sidebar's 16 pt on a Retina screen), then 16 px, then a size the file does not know (0).
const ORDER = 'CASE b.width WHEN 32 THEN 0 WHEN 16 THEN 1 WHEN 0 THEN 3 ELSE 2 END, abs(b.width - 32)';

/**
 * Icons for these pages from one or more Favicons files (the first file that has one wins): the page's own icon, else
 * the icon of the shortest page of the same host the browser kept one for (most often its home page). A file that
 * cannot be read gives none; nothing here throws.
 */
export async function readFavicons(files: readonly string[], urls: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const wanted = [...new Set(urls)];
  if (wanted.length === 0 || files.length === 0) return found;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-favicons-'));
  try {
    for (const [n, file] of files.entries()) {
      const left = wanted.filter((url) => !found.has(url));
      if (left.length === 0) break;
      const copy = path.join(dir, `Favicons-${n}`);
      let db: DatabaseSync;
      try {
        await copyFile(file, copy);
        db = new DatabaseSync(copy, { readOnly: true });
      } catch {
        continue;
      }
      try {
        const page = db.prepare(`SELECT b.image_data AS data FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id WHERE m.page_url = ? ORDER BY ${ORDER} LIMIT 4`);
        const site = db.prepare(`SELECT b.image_data AS data FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id WHERE m.page_url >= ? AND m.page_url < ? ORDER BY length(m.page_url), ${ORDER} LIMIT 4`);
        const bySite = new Map<string, string | null>();
        for (const url of left) {
          let icon: string | null = null;
          for (const row of page.all(url) as Array<{ data: unknown }>) if ((icon = dataUrl(row.data))) break;
          if (!icon) {
            const range = hostRange(url);
            if (range) {
              const key = range[0];
              if (!bySite.has(key)) {
                let one: string | null = null;
                for (const row of site.all(range[0], range[1]) as Array<{ data: unknown }>) if ((one = dataUrl(row.data))) break;
                bySite.set(key, one);
              }
              icon = bySite.get(key) ?? null;
            }
          }
          if (icon) found.set(url, icon);
        }
      } catch {
        // Not a Favicons file of the shape this reads: its icons are not taken.
      } finally {
        db.close();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return found;
}
