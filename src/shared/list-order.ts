// The orders of a space's list: as arranged (the default, the drag order), newest or oldest first by when each tab was
// last brought to the front, and by kind. A sort is a view only: it never changes the arranged order. It orders the
// top level: a tab, a whole split, a whole folder (splits and folders keep their inner order). One rule for the
// whole list. Pure.

import type { Space, TabGroup } from './ipc.ts';
import type { TabKind } from './tab-filter.ts';

export const LIST_ORDERS = ['arranged', 'newest', 'oldest', 'kind'] as const;
export type ListOrder = (typeof LIST_ORDERS)[number];

/** Each order's name for screen readers and tooltips (the menu shows only shapes). */
export const ORDER_SAYS: Record<ListOrder, string> = { arranged: 'As arranged', newest: 'Newest first', oldest: 'Oldest first', kind: 'By kind' };

/** The kind of a top-level member: a tab's own (a terminal a task's agent works in counts as an agent), split or folder. */
export type MemberKind = TabKind | 'split' | 'folder';
/** By kind: pages, agents, terminals, boards, then splits and folders. */
export const KIND_ORDER: readonly MemberKind[] = ['web', 'agent', 'terminal', 'board', 'split', 'folder'];
export const MEMBER_SAYS: Record<MemberKind, string> = { web: 'Pages', agent: 'Agents', terminal: 'Terminals', board: 'Boards', split: 'Splits', folder: 'Folders' };

/** One top-level entry, with the tabs it stands for (a split's panes, a folder's tabs). */
export interface ListMember {
  key: string;
  ids: readonly string[];
  kind: MemberKind;
}

/** When a member was last used: the newest time among its tabs, 0 when none has one. */
export function lastUsed(member: Pick<ListMember, 'ids'>, times: Readonly<Record<string, number>>): number {
  let latest = 0;
  for (const id of member.ids) {
    const at = times[id];
    if (typeof at === 'number' && Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/** The members in an order. The sorts are stable, so members that tie keep their arranged order. */
export function orderMembers<T extends ListMember>(members: readonly T[], order: ListOrder, times: Readonly<Record<string, number>>): T[] {
  const out = [...members];
  if (order === 'newest') out.sort((a, b) => lastUsed(b, times) - lastUsed(a, times));
  else if (order === 'oldest') out.sort((a, b) => lastUsed(a, times) - lastUsed(b, times));
  else if (order === 'kind') out.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  return out;
}

/**
 * The folders of the user's own that stand before a tab while they hold none (`TabGroup.at`), in the order they are drawn,
 * each with that tab's index in the space's list. The others with no tab stand at the end.
 */
export function placedFolders(space: Pick<Space, 'groups' | 'itemIds'>): Array<{ group: TabGroup; place: number }> {
  if (space.groups.every((group) => group.at === undefined)) return [];
  const placeOf = new Map(space.itemIds.map((itemId, index) => [itemId, index]));
  return space.groups
    .flatMap((group) => (group.at !== undefined && group.root === null && group.tray === undefined && placeOf.has(group.at) ? [{ group, place: placeOf.get(group.at)! }] : []))
    .sort((a, b) => a.place - b.place);
}

/** An order read from a file or a message; unknown values fall back to as arranged. */
export function listOrderFrom(raw: unknown): ListOrder {
  return typeof raw === 'string' && (LIST_ORDERS as readonly string[]).includes(raw) ? (raw as ListOrder) : 'arranged';
}
