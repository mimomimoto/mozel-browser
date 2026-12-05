// The views of a space's list: everything, Browsing, or one project. One project is a focus entered from its folder's
// menu, which a lock ends. The row under the favorites holds two modes: Browsing shows the bookmarks and everything
// that belongs to no project, Projects shows every project's folder and nothing else; the lit one pressed again shows
// everything. What a view shows is decided by where a tab belongs, not by its kind: a page, a terminal or a board
// opened while browsing belongs to no project and shows in Browsing; one opened in a project stands in that project's
// folder and shows in Projects and in that project's focus. Each tab shows in one place. One rule for the sidebar and
// the folded rail. Pure.

import type { Item, Space, SpaceLens } from './ipc.ts';

/** The project folder a tab stands in (its split's folder, when it is in a split), or null when it belongs to no project. */
export function projectOf(item: Pick<Item, 'id'>, space: Pick<Space, 'splits' | 'groupOf' | 'groups'> | null | undefined): string | null {
  if (!space) return null;
  const split = space.splits.find((one) => one.itemIds.includes(item.id));
  const groupId = space.groupOf[split ? split.id : item.id];
  return groupId !== undefined && space.groups.some((group) => group.id === groupId && group.root !== null) ? groupId : null;
}

/** The space's view, while its project's folder is there; else everything (null). */
export function liveLens(space: Pick<Space, 'lens' | 'groups'> | null | undefined): SpaceLens | null {
  const lens = space?.lens ?? null;
  if (lens?.kind === 'project' && !space?.groups.some((group) => group.id === lens.groupId && group.root !== null)) return null;
  return lens;
}

/** Whether a tab shows in a view, by where it belongs: a focus shows its project and what is pinned (as it always has). */
export function inLens(item: Pick<Item, 'id' | 'pinned'>, lens: SpaceLens | null, space: Pick<Space, 'splits' | 'groupOf' | 'groups'> | null | undefined): boolean {
  if (!lens) return true;
  if (item.pinned) return true;
  return projectOf(item, space) === lens.groupId;
}

/** Whether a view shows the bookmarks: everything does; a focus on one project does not. */
export function showsBookmarks(lens: SpaceLens | null): boolean {
  return lens === null;
}

/** The project the space is focused on (its folder's id), or null. */
export function focusOf(space: Pick<Space, 'lens' | 'groups'> | null | undefined): string | null {
  const lens = liveLens(space);
  return lens?.kind === 'project' ? lens.groupId : null;
}
