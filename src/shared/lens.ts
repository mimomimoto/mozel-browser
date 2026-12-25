// The views of a space's list: everything, or the focus on one project (entered from its folder's menu, ended by its
// lock). A view filters by where a tab belongs, not by its kind: a tab opened in a project stands in that project's
// folder, others belong to no project. Pure.

import type { Item, Space, SpaceLens } from './ipc.ts';

/** The project folder a tab stands in (its split's folder when it is in a split), or null. */
export function projectOf(item: Pick<Item, 'id'>, space: Pick<Space, 'splits' | 'groupOf' | 'groups'> | null | undefined): string | null {
  if (!space) return null;
  const split = space.splits.find((one) => one.itemIds.includes(item.id));
  const groupId = space.groupOf[split ? split.id : item.id];
  return groupId !== undefined && space.groups.some((group) => group.id === groupId && group.root !== null) ? groupId : null;
}

/**
 * The project folder a conversation has its row in: its own, in a split too (beside a page that is no project's, beside
 * another project's conversation), and only without one the folder of the split it is in.
 */
export function rowProjectOf(item: Pick<Item, 'id'>, space: Pick<Space, 'splits' | 'groupOf' | 'groups'> | null | undefined): string | null {
  return projectOf(item, space ? { ...space, splits: [] } : null) ?? projectOf(item, space);
}

/** The space's view while its project's folder exists; otherwise null (everything). */
export function liveLens(space: Pick<Space, 'lens' | 'groups'> | null | undefined): SpaceLens | null {
  const lens = space?.lens ?? null;
  if (lens?.kind === 'project' && !space?.groups.some((group) => group.id === lens.groupId && group.root !== null)) return null;
  return lens;
}

/** Whether a tab shows in a view, by where it belongs. A focus shows its project and the pinned tabs. */
export function inLens(item: Pick<Item, 'id' | 'pinned'>, lens: SpaceLens | null, space: Pick<Space, 'splits' | 'groupOf' | 'groups'> | null | undefined): boolean {
  if (!lens) return true;
  if (item.pinned) return true;
  return projectOf(item, space) === lens.groupId;
}

/** Whether a view shows the bookmarks: everything does; a focus on one project does not. */
export function showsBookmarks(lens: SpaceLens | null): boolean {
  return lens === null;
}
