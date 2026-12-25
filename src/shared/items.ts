// Display helpers for items, shared by main (palette) and the renderer.

import type { Item } from './ipc.ts';
import { displayHost } from './url.ts';

/** The title a web tab shows: the user's own name for it first, then the page title, then the host. */
export function itemTitle(item: Item): string {
  if (item.kind === 'web') return item.customTitle || item.title || (item.url ? displayHost(item.url) : 'New Tab');
  if (item.kind === 'board') return boardTitle(item.title);
  return item.title;
}

/**
 * A board named by its creation time: the file is "2026-11-27 1912" (no colon in a file name), the title
 * "2026-11-27 19:12". A name the user gave is left as it is.
 */
function boardTitle(title: string): string {
  return title.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2})( \(\d+\))?$/, '$1 $2:$3$4');
}

/** The folder of a board's file (either path separator); null for other tabs. */
export function boardFolder(item: Item): string | null {
  if (item.kind !== 'board') return null;
  const folder = item.path.replace(/[\\/]+[^\\/]*$/, '');
  return folder === '' ? null : folder;
}

/** `[title](url)` for pasting into a note; brackets in the title are escaped so they cannot break the link. */
export function markdownLink(title: string, url: string): string {
  const safe = (title || displayHost(url)).replace(/[[\]]/g, '\\$&').trim();
  return `[${safe}](${url})`;
}
