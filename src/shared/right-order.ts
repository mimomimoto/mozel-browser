// The order the user gave the right sidebar's rows by hand: each host's projects, each project's
// conversations, and Orca's bots and bot teams. One list of ids per place, kept by main in the
// profile (main/right-order.ts) and the same in every window and space: the right sidebar belongs to
// the window, and moving a conversation's tab between spaces must not move its row.
//
// Items a list does not name yet (made since) come after the named ones, in their default order. A
// drag or Move Up / Move Down sends the place's whole list at once (`moved`, `stepped`), so nothing
// is left half-moved.

import { HOST_IDS, type AgentHostId } from './agent-hosts.ts';

/** Maximum ids per place, and maximum places. */
export const ORDER_IDS_MAX = 2000;
export const ORDER_PLACES_MAX = 2000;
/** Maximum id length (a project's folder is a path) and place-key length. */
export const ORDER_ID_MAX = 4096;
export const ORDER_KEY_MAX = 4200;

/** Move Up and Move Down for a row's menu: which its place allows, the token the choice returns with, and whether a key opened the menu (then the row moves without animation). */
export interface OrderMenu {
  token: string;
  up: boolean;
  down: boolean;
  keys?: boolean | undefined;
}

/** Every place's order, by its key. */
export type RightOrder = Record<string, string[]>;

/** A host's projects (by folder). */
export const projectsKey = (hostId: AgentHostId): string => `${hostId}:projects`;
/** A host's conversations in one of its projects (by thread id). */
export const agentsKey = (hostId: AgentHostId, root: string): string => `${hostId}:agents:${root}`;
/** Orca's bots and bot teams (by id). */
export const BOTS_KEY = 'orca:bots';
export const TEAMS_KEY = 'orca:teams';

/** Whether a key names a right sidebar place (what main keeps, nothing else). */
export function isOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > ORDER_KEY_MAX) return false;
  if (key === BOTS_KEY || key === TEAMS_KEY) return true;
  const [host, kind, ...rest] = key.split(':');
  if (!(HOST_IDS as readonly string[]).includes(host ?? '')) return false;
  if (kind === 'projects') return rest.length === 0;
  return kind === 'agents' && rest.join(':').startsWith('/');
}

/** Sanitizes a stored list: strings of sane length, each once, at most `ORDER_IDS_MAX`. */
export function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0 || id.length > ORDER_ID_MAX || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= ORDER_IDS_MAX) break;
  }
  return out;
}

/** `items` in the stored order: named ones first as listed, then the rest in their incoming order. Without a list, unchanged. */
export function ordered<T>(items: readonly T[], kept: readonly string[] | undefined, idOf: (item: T) => string): T[] {
  if (!kept || kept.length === 0) return [...items];
  const at = new Map(kept.map((id, index) => [id, index]));
  const named = items.filter((item) => at.has(idOf(item))).sort((a, b) => at.get(idOf(a))! - at.get(idOf(b))!);
  return [...named, ...items.filter((item) => !at.has(idOf(item)))];
}

/**
 * The list to keep once the rows in sight stand as `shown`: what the list held and is not in sight now (a conversation that
 * is pinned, a project its host does not list while it is away) stays behind the row it followed, or it would come back
 * at the end. `known`: whether an id not in sight is still worth its place.
 */
export function withAbsent(kept: readonly string[] | undefined, shown: readonly string[], known: (id: string) => boolean): string[] {
  const here = new Set(shown);
  const behind = new Map<string | null, string[]>();
  let row: string | null = null;
  for (const id of kept ?? []) {
    if (here.has(id)) row = id;
    else if (known(id)) behind.set(row, [...(behind.get(row) ?? []), id]);
  }
  return [...(behind.get(null) ?? []), ...shown.flatMap((id) => [id, ...(behind.get(id) ?? [])])];
}

/** The list with `id` moved right before (or after) `anchor`; null when either is missing or nothing moves. */
export function moved(ids: readonly string[], id: string, anchor: string, after: boolean): string[] | null {
  if (id === anchor || !ids.includes(id) || !ids.includes(anchor)) return null;
  const rest = ids.filter((one) => one !== id);
  const at = rest.indexOf(anchor) + (after ? 1 : 0);
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  return next.every((one, index) => one === ids[index]) ? null : next;
}

/** The list with `id` one place up (`by` -1) or down (1); null at an end. */
export function stepped(ids: readonly string[], id: string, by: -1 | 1): string[] | null {
  const at = ids.indexOf(id);
  const to = at + by;
  if (at === -1 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  next[at] = ids[to]!;
  next[to] = id;
  return next;
}
