// Display helpers for items, shared by main (palette) and the renderer (sidebar, stage).

import type { Item } from './ipc.ts';
import { displayHost } from './url.ts';

/** The title a web tab shows: the user's own name for it first, then the page title, then the host. */
export function itemTitle(item: Item): string {
  if (item.kind === 'web') return item.customTitle || item.title || (item.url ? displayHost(item.url) : 'New Tab');
  if (item.kind === 'board') return boardTitle(item.title);
  return item.title;
}

/**
 * A board named by when it was made reads as year, month, day and time: its file is
 * "2026-11-27 1912" (no colon in a file's name), its title "2026-11-27 19:12". A name the user gave is left as it is.
 */
export function boardTitle(title: string): string {
  return title.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2})( \(\d+\))?$/, '$1 $2:$3$4');
}

/** The folder a board's file is in, as the system writes it (either separator); nothing for other tabs. */
export function boardFolder(item: Item): string | null {
  if (item.kind !== 'board') return null;
  const folder = item.path.replace(/[\\/]+[^\\/]*$/, '');
  return folder === '' ? null : folder;
}

/**
 * A path made short enough for a narrow place by leaving folders out of its middle. The first
 * name (the folder that is open) and the file stay for as long as that fits, and of the folders
 * between them those nearest the file stay longest; then the file alone. `fits` is asked with
 * each candidate, the longest first; when not even the file's name fits it is given as it is.
 */
export function elidePath(path: string, fits: (candidate: string) => boolean): string {
  const parts = path.split('/');
  if (parts.length < 2 || fits(path)) return path;
  const first = parts[0]!;
  const file = parts.at(-1)!;
  const between = parts.slice(1, -1);
  for (let kept = between.length - 1; kept >= 0; kept--) {
    const candidate = [first, '…', ...between.slice(between.length - kept), file].join('/');
    if (fits(candidate)) return candidate;
  }
  const alone = `…/${file}`;
  return fits(alone) ? alone : file;
}

/** `[title](url)`, to paste into a note of one's own; the title is escaped so brackets cannot break the link. */
export function markdownLink(title: string, url: string): string {
  const safe = (title || displayHost(url)).replace(/[[\]]/g, '\\$&').trim();
  return `[${safe}](${url})`;
}
