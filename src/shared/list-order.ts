// The orders of a space's list: as arranged (the default, the drag order), newest or oldest first by when each tab was
// last brought to the front, and by kind. A sort is a view only: it never changes the arranged order. It orders the
// top level: a tab, a whole split, a whole folder (splits and folders keep their inner order). The same rule serves the
// sidebar and the folded rail. Pure.

import type { Item } from './ipc.ts';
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

/** A tab's kind for the order by kind (the filter's kinds, shared/tab-filter.ts). */
export function kindOfTab(item: Pick<Item, 'kind'>, ofTask: boolean): TabKind {
  if (item.kind === 'web') return 'web';
  if (item.kind === 'agent' || (item.kind === 'terminal' && ofTask)) return 'agent';
  if (item.kind === 'terminal') return 'terminal';
  return 'board';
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

/** An order read from a file or a message; unknown values fall back to as arranged. */
export function listOrderFrom(raw: unknown): ListOrder {
  return typeof raw === 'string' && (LIST_ORDERS as readonly string[]).includes(raw) ? (raw as ListOrder) : 'arranged';
}
