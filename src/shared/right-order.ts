// The order the user gave the right sidebar's rows by hand: under each host its projects, in each of its projects its
// conversations, and Orca's bots and bot teams. One list of ids a place, kept by main in the profile
// (main/right-order.ts) and the same in every window and every space: the right sidebar is the window's, not a space's,
// and a conversation's tab moving between spaces must not move its row.
//
// What a list does not name yet (a project or a conversation made since) stands after the ones it names, in the order it
// would have had without one. A drag or a Move Up / Move Down sends the whole list of its place at once (`moved`, `stepped`):
// one change, nothing half-moved.

import { HOST_IDS, type AgentHostId } from './agent-hosts.ts';

/** The most ids one place keeps, and the most places. */
export const ORDER_IDS_MAX = 2000;
export const ORDER_PLACES_MAX = 2000;
/** The longest id (a project's folder is a path) and the longest name of a place. */
export const ORDER_ID_MAX = 4096;
export const ORDER_KEY_MAX = 4200;

/** Move Up and Move Down as a row's menu asks for them: which its place allows, the token the choice comes back with, and whether the menu was opened by a key (then the row moves without a glide). */
export interface OrderMenu {
  token: string;
  up: boolean;
  down: boolean;
  keys?: boolean | undefined;
}

/** Every place's order, by its key. */
export type RightOrder = Record<string, string[]>;

/** A host's projects (each by its folder). */
export const projectsKey = (hostId: AgentHostId): string => `${hostId}:projects`;
/** A host's conversations in one of its projects (each by its thread id). */
export const agentsKey = (hostId: AgentHostId, root: string): string => `${hostId}:agents:${root}`;
/** Orca's bots (by id) and its bot teams (by id). */
export const BOTS_KEY = 'orca:bots';
export const TEAMS_KEY = 'orca:teams';

/** Whether a key names a place of the right sidebar's (what main keeps, nothing else). */
export function isOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > ORDER_KEY_MAX) return false;
  if (key === BOTS_KEY || key === TEAMS_KEY) return true;
  const [host, kind, ...rest] = key.split(':');
  if (!(HOST_IDS as readonly string[]).includes(host ?? '')) return false;
  if (kind === 'projects') return rest.length === 0;
  return kind === 'agents' && rest.join(':').startsWith('/');
}

/** A kept list as it may be kept: strings of a sane length, each once, at most `ORDER_IDS_MAX`. */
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

/**
 * `items` in the kept order: those the list names first, as it names them, then the others in the order they came in.
 * Without a list, `items` as they are.
 */
export function ordered<T>(items: readonly T[], kept: readonly string[] | undefined, idOf: (item: T) => string): T[] {
  if (!kept || kept.length === 0) return [...items];
  const at = new Map(kept.map((id, index) => [id, index]));
  const named = items.filter((item) => at.has(idOf(item))).sort((a, b) => at.get(idOf(a))! - at.get(idOf(b))!);
  return [...named, ...items.filter((item) => !at.has(idOf(item)))];
}

/** The list with `id` taken out and put right before (or after) `anchor`; null when either is not in it or nothing moves. */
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
