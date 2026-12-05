// The broom of the lens row: one press closes the ordinary pages the list shows, with an Undo that puts them back where
// they stood. What counts as an ordinary page is decided here, for the renderer (which rows it counts and sends) and
// for main (which it closes: nothing the renderer names is taken on trust). Pure.

import type { Item, Space } from './ipc.ts';

/**
 * Whether a tab is an ordinary page: a web page of the list, not pinned, not open at a favorite or a bookmark, not in a
 * split, not an agent's own page (it is the agent's to drive), not in a window of its own or picture in picture. A page
 * in a folder the user made is kept as a pin is (the folder is the user's own keep); a page in a project's folder is
 * ordinary (it landed there because it was opened while the project was in view). Conversations, terminals, boards,
 * notes and boards are never ordinary pages.
 */
export function isOrdinaryPage(item: Item | null | undefined, space: Pick<Space, 'splits' | 'groupOf' | 'groups'>): boolean {
  if (!item || item.kind !== 'web') return false;
  if (item.pinned || (item.favoriteId ?? null) !== null || (item.bookmarkId ?? null) !== null || (item.agent ?? null) !== null || item.poppedOut === true || item.pip === true) return false;
  if (space.splits.some((split) => split.itemIds.includes(item.id))) return false;
  const groupId = space.groupOf[item.id];
  if (groupId === undefined) return true;
  return space.groups.some((group) => group.id === groupId && group.root !== null);
}
