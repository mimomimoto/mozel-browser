// The orders of a space's list:
// as arranged by hand (the default, the drag order itself), newest first and oldest first by when each tab was last
// opened or brought to the front, and by kind. A view only: the arranged order underneath never changes by a sort.
// What is ordered is the list's top level: a tab, a split as a whole, a folder as a whole (folders and splits keep
// their own inner order). One rule for the sidebar and the folded rail. Pure.

import type { Item } from './ipc.ts';
import type { TabKind } from './tab-filter.ts';

export const LIST_ORDERS = ['arranged', 'newest', 'oldest', 'kind'] as const;
export type ListOrder = (typeof LIST_ORDERS)[number];

/** What each order is called, to a screen reader and in its tooltip (the menu shows only shapes). */
export const ORDER_SAYS: Record<ListOrder, string> = { arranged: 'As arranged', newest: 'Newest first', oldest: 'Oldest first', kind: 'By kind' };

/** The kind of a member of the top level: a tab's own (a terminal a task's agent works in is an agent), a split, a folder. */
export type MemberKind = TabKind | 'split' | 'folder';
/** By kind: pages, agents, terminals, boards, then splits and folders. */
export const KIND_ORDER: readonly MemberKind[] = ['web', 'agent', 'terminal', 'board', 'split', 'folder'];
export const MEMBER_SAYS: Record<MemberKind, string> = { web: 'Pages', agent: 'Agents', terminal: 'Terminals', board: 'Boards', split: 'Splits', folder: 'Folders' };

/** One entry of the list's top level, with the tabs it stands for (a split's panes, a folder's tabs). */
export interface ListMember {
  key: string;
  ids: readonly string[];
  kind: MemberKind;
}

/** What a tab is, for the order by kind (the filter's kinds, shared/tab-filter.ts). */
export function kindOfTab(item: Pick<Item, 'kind'>, ofTask: boolean): TabKind {
  if (item.kind === 'web') return 'web';
  if (item.kind === 'agent' || (item.kind === 'terminal' && ofTask)) return 'agent';
  if (item.kind === 'terminal') return 'terminal';
  return 'board';
}

/** When a member was last used: the newest of its tabs (0 when none of them has a time). */
export function lastUsed(member: Pick<ListMember, 'ids'>, times: Readonly<Record<string, number>>): number {
  let latest = 0;
  for (const id of member.ids) {
    const at = times[id];
    if (typeof at === 'number' && Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/**
 * The members in an order. As arranged keeps them as given; the others are stable sorts, so that members that tie
 * (two that were never used, two of a kind) keep the arranged order between them.
 */
export function orderMembers<T extends ListMember>(members: readonly T[], order: ListOrder, times: Readonly<Record<string, number>>): T[] {
  const out = [...members];
  if (order === 'newest') out.sort((a, b) => lastUsed(b, times) - lastUsed(a, times));
  else if (order === 'oldest') out.sort((a, b) => lastUsed(a, times) - lastUsed(b, times));
  else if (order === 'kind') out.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  return out;
}

/** An order read back from a file or a message: one of the four, else as arranged. */
export function listOrderFrom(raw: unknown): ListOrder {
  return typeof raw === 'string' && (LIST_ORDERS as readonly string[]).includes(raw) ? (raw as ListOrder) : 'arranged';
}
