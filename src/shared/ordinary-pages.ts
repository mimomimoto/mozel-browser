// The lens row's clear button closes the ordinary pages the list shows, with an Undo that restores them in place.
// This module decides what is an ordinary page, for the renderer (which rows it counts and sends) and for main (which
// tabs it closes: nothing the renderer names is trusted). Pure.

import type { Item, Space, WebItem } from './ipc.ts';

/**
 * Whether a tab is an ordinary page: a web page in the list that is not pinned, not open at a favorite or a bookmark,
 * not in a split, not an agent's own page, not in its own window or picture in picture. A page in a user-made folder is
 * kept like a pinned one; a page in a project's folder is ordinary (it landed there because the project was in view).
 * Conversations, terminals, boards and notes are never ordinary pages.
 */
export function isOrdinaryPage(item: Item | null | undefined, space: Pick<Space, 'splits' | 'groupOf' | 'groups'>): boolean {
  if (!item || item.kind !== 'web') return false;
  if (item.pinned || (item.favoriteId ?? null) !== null || (item.bookmarkId ?? null) !== null || (item.agent ?? null) !== null || item.poppedOut === true || item.pip === true) return false;
  if (space.splits.some((split) => split.itemIds.includes(item.id))) return false;
  const groupId = space.groupOf[item.id];
  if (groupId === undefined) return true;
  return space.groups.some((group) => group.id === groupId && group.root !== null);
}

/**
 * Whether something goes on in a page although nobody brought it to the front: it plays, it stands in a window of its
 * own or in picture in picture, an agent works in it. Mozel archives no such page by itself.
 */
export function pageInUse(item: WebItem): boolean {
  return item.audible || item.poppedOut || item.pip || item.agent?.lent === true;
}
