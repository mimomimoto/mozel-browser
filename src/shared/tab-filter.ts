// The sidebar's filter (decision 0010): the tabs of a space shown by what they are (pages,
// conversations with agents, terminals, boards), by what they need or do (call for the user, work, wait to be
// reviewed, play sound, sleep, repeat another tab) and by words. Modelled on Claude Code's agent view filters that
// combine (agent, state, name, #PR), T3 Code's search in titles, branches, pull requests and messages, Paseo's filters
// by project and label.
// Pure: the sidebar gives each tab's facts; nothing here reads the page.

/** What a tab is. A terminal that a task's agent works in is an agent. */
export type TabKind = 'web' | 'agent' | 'terminal' | 'board';
/** What a tab needs or does now. */
export type TabTrait = 'calls' | 'works' | 'review' | 'playing' | 'asleep' | 'duplicate';

export const TAB_KINDS: readonly TabKind[] = ['web', 'agent', 'terminal', 'board'];
export const TAB_TRAITS: readonly TabTrait[] = ['calls', 'works', 'review', 'playing', 'asleep', 'duplicate'];

/** What each chip says to a screen reader and in its tooltip. */
export const KIND_SAYS: Record<TabKind, string> = { web: 'Pages', agent: 'Agents', terminal: 'Terminals', board: 'Boards' };
export const TRAIT_SAYS: Record<TabTrait, string> = {
  calls: 'Need you',
  works: 'At work',
  review: 'To review',
  playing: 'Playing sound',
  asleep: 'Asleep',
  duplicate: 'Open twice or more',
};

export interface TabFilter {
  /** Words, each of which must be found (in any order); `#31` finds pull request 31. */
  text: string;
  /** Any of these kinds; none = every kind. */
  kinds: readonly TabKind[];
  /** Any of these traits; none = no condition. */
  traits: readonly TabTrait[];
  /** Any of these labels (a task's own); none = no condition. */
  labels: readonly string[];
}

export const NO_FILTER: TabFilter = { text: '', kinds: [], traits: [], labels: [] };

export interface TabFacts {
  id: string;
  kind: TabKind;
  traits: ReadonlySet<TabTrait>;
  /** Everything its words may be found in: its title, its address, a conversation's branch, pull request and last words. */
  words: readonly string[];
  /** Its task's labels, as written. */
  labels?: readonly string[];
}

export function filterOn(filter: TabFilter): boolean {
  return filter.text.trim() !== '' || filter.kinds.length > 0 || filter.traits.length > 0 || filter.labels.length > 0;
}

export function matchesFilter(facts: TabFacts, filter: TabFilter): boolean {
  if (filter.kinds.length > 0 && !filter.kinds.includes(facts.kind)) return false;
  if (filter.traits.length > 0 && !filter.traits.some((trait) => facts.traits.has(trait))) return false;
  if (filter.labels.length > 0 && !filter.labels.some((label) => facts.labels?.includes(label))) return false;
  const tokens = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const words = facts.words.map((word) => word.toLowerCase());
  return tokens.every((token) => words.some((word) => word.includes(token)));
}

/** How many tabs of each kind and trait there are (a chip shows only where there is something). */
export function filterCounts(all: readonly TabFacts[]): { kinds: Record<TabKind, number>; traits: Record<TabTrait, number>; labels: Map<string, number> } {
  const kinds = Object.fromEntries(TAB_KINDS.map((kind) => [kind, 0])) as Record<TabKind, number>;
  const traits = Object.fromEntries(TAB_TRAITS.map((trait) => [trait, 0])) as Record<TabTrait, number>;
  const labels = new Map<string, number>();
  for (const facts of all) {
    kinds[facts.kind] += 1;
    for (const trait of facts.traits) traits[trait] += 1;
    for (const label of facts.labels ?? []) labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  return { kinds, traits, labels };
}

/** An address as two tabs are the same page: without its fragment, and without a lone trailing slash. */
export function sameAddress(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    const text = parsed.toString();
    return parsed.pathname === '/' && parsed.search === '' ? text.replace(/\/$/, '') : text;
  } catch {
    return url;
  }
}

/**
 * The pages open more than once: every tab of each such address (to see them together), and the extra copies, which
 * can be closed with nothing lost: all but the one in front, else all but the first in the list.
 */
export function duplicates(pages: ReadonlyArray<{ id: string; url: string }>, frontId: string | null): { all: Set<string>; extra: string[] } {
  const byAddress = new Map<string, string[]>();
  for (const page of pages) {
    if (!/^https?:/i.test(page.url)) continue;
    const key = sameAddress(page.url);
    byAddress.set(key, [...(byAddress.get(key) ?? []), page.id]);
  }
  const all = new Set<string>();
  const extra: string[] = [];
  for (const ids of byAddress.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) all.add(id);
    const keep = frontId !== null && ids.includes(frontId) ? frontId : ids[0]!;
    extra.push(...ids.filter((id) => id !== keep));
  }
  return { all, extra };
}

/** Turns one kind or trait on or off in a filter. */
export function toggled<T extends string>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((one) => one !== value) : [...list, value];
}
