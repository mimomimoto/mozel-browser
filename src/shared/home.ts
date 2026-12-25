// A tab that belongs to a favorite or a bookmark. It was opened from
// there, or put there while open, and it is shown there: the favorite's tile or the bookmark's
// row says that it is open and whether it is in front, and the list of tabs does not show it a
// second time.
//
// The tab stays the favorite's or the bookmark's while it stands alone: pinned, in a folder or
// in a split it is a tab of the list again. Main keeps that true (`AppState.settleHomes`); here
// is only what both sides ask. Pure.

import type { AgentItem, Item, WebItem } from './ipc.ts';

/** A tab that can belong somewhere: a page (at a favorite or a bookmark), a quick chat (at a favorite). */
export type HomedItem = WebItem | AgentItem;

/** Where a tab belongs. */
export type Home = { favoriteId: string } | { bookmarkId: string };

/** Whether a tab is shown at its favorite or bookmark, and so not in the list. */
export function atHome(item: Item | null | undefined): item is HomedItem {
  if (item === undefined || item === null) return false;
  if (item.kind === 'agent') return (item.favoriteId ?? null) !== null;
  return item.kind === 'web' && (item.favoriteId !== null || item.bookmarkId !== null);
}

/** Whether a tab belongs to this favorite or bookmark. */
export function belongsTo(item: Item | null | undefined, home: Home): item is HomedItem {
  if (item === undefined || item === null) return false;
  if (item.kind === 'agent') return 'favoriteId' in home && (item.favoriteId ?? null) === home.favoriteId;
  if (item.kind !== 'web') return false;
  return 'favoriteId' in home ? item.favoriteId === home.favoriteId : item.bookmarkId === home.bookmarkId;
}

/** Where a tab belongs, or null for a tab of the list. */
export function homeOf(item: HomedItem): Home | null {
  if (item.kind === 'agent') return item.favoriteId ? { favoriteId: item.favoriteId } : null;
  return item.favoriteId !== null ? { favoriteId: item.favoriteId } : item.bookmarkId !== null ? { bookmarkId: item.bookmarkId } : null;
}

export function sameHome(a: Home | null, b: Home | null): boolean {
  if (a === null || b === null) return a === b;
  return 'favoriteId' in a ? 'favoriteId' in b && a.favoriteId === b.favoriteId : 'bookmarkId' in b && a.bookmarkId === b.bookmarkId;
}
