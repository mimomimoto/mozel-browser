// Whether a change of the store is one a sidebar's list shows (components/sidebar.ts `follow`). Rebuilding both lists
// costs some 10 to 30 ms with a hundred tabs, and most changes are nothing they draw: an agent at work changes its
// conversation's summary with every few words it writes, a terminal its last lines with every line it prints. What is
// not named here counts as drawn, so a new key of the store is never missed.

import type { AppStateSnapshot, Item } from '../../shared/ipc.ts';
import { sameData } from '../../shared/same-data.ts';
import { sameThreadRows } from '../../shared/thread-rows.ts';
import type { UiState } from '../store.ts';

/** Kept by the window for its other parts, or its shape: no list reads them. (The snapshot is compared by itself.) */
const ELSEWHERE: ReadonlySet<keyof UiState> = new Set<keyof UiState>([
  'snapshot',
  'hoverUrl',
  'toast',
  'toastUndo',
  'downloads',
  'downloadsOpen',
  'downloadsAuto',
  'reader',
  'marks',
  'pickerFor',
  'passwordHosts',
  'extensions',
  'keptSignIns',
  'sidebarVisible',
  'sidebarPeek',
  'projectsVisible',
  'projectsPeek',
  'terminalsOut',
  'terminalFront',
]);

/** Of the panel that is open, what a list shows: the bot whose page covers the stage. */
const botShown = (state: UiState): unknown => (state.panel === 'bot' ? state.botPage : null);

/** Of a terminal, what changes with its output and its size: its row shows whether it runs, not what it prints. */
const OUTPUT: ReadonlySet<string> = new Set(['lastLine', 'tail', 'lastOutputAt', 'runningSince', 'lastSubmitAt', 'cols', 'rows', 'pane', 'pid']);

/** Of a page, what its own row says of it: a change of these alone is drawn in that row. */
const PAGE_SAYS: ReadonlySet<string> = new Set(['title', 'customTitle', 'url', 'pinnedUrl', 'favicon', 'loading', 'asleep', 'muted', 'sent']);

/** Of a page, what no list draws (the filter reads `audible`). */
const PAGE_KEEPS: ReadonlySet<string> = new Set(['canGoBack', 'canGoForward', 'crashed', 'error', 'audible', 'video', 'zoom', 'pageChat']);

/** What a change of the store alters in a list, where that is little: the tab in front, and pages' own rows (by id). */
export interface ListChange {
  front: boolean;
  pages: string[];
}

/** The pages that say something else of themselves, where the tabs differ in nothing more; null where they do. */
export function pagesChanged(was: Readonly<Record<string, Item>>, now: Readonly<Record<string, Item>>): string[] | null {
  const ids = Object.keys(now);
  if (ids.length !== Object.keys(was).length) return null;
  const out: string[] = [];
  for (const id of ids) {
    const [before, item] = [was[id], now[id]!];
    if (before === item) continue;
    if (before === undefined) return null;
    if (sameData(before, item)) continue;
    if (before.kind !== 'web' || item.kind !== 'web' || !sameData(before, item, (key) => PAGE_SAYS.has(key) || PAGE_KEEPS.has(key))) return null;
    if (!sameData(before, item, (key) => PAGE_KEEPS.has(key))) out.push(id);
  }
  return out;
}

const day = (at: number | undefined): string => (at === undefined ? '' : new Date(at).toDateString());

/** Whether a tray puts this tab under the day it was last in front: a member it knows no landing of. */
function datedByUse(snap: AppStateSnapshot, id: string): boolean {
  return snap.spaces.some((space) => {
    const entry = space.splits.find((split) => split.itemIds.includes(id))?.id ?? id;
    const tray = space.groups.find((group) => group.id === space.groupOf[entry] && group.tray !== undefined);
    return tray !== undefined && tray.landed?.[entry] === undefined;
  });
}

/**
 * What of a change a list draws, or null where that is more than the front and some pages' own rows.
 *
 * `reading`: as in `sameList`; such a list reads every page too. `byTime`: the list stands in the order the tabs were
 * last in front. Every switch stamps the tab's time (`lastActive`); in another order the list reads the times only to
 * put a tray's tabs under their day, and a stamp on the same day is no change of it.
 */
export function listChange(before: UiState, now: UiState, reading: boolean, byTime: boolean): ListChange | null {
  if (!sameList(before, now, reading)) return null;
  const [was, snap] = [before.snapshot, now.snapshot];
  if (was === snap) return { front: false, pages: [] };
  if (!was || !snap) return null;
  for (const key of new Set([...Object.keys(was), ...Object.keys(snap)]) as Set<keyof AppStateSnapshot>) {
    if (key === 'items' || was[key] === snap[key]) continue;
    // Which tab is in front of a space that is not open is no part of the list.
    if (!sameData(was[key], snap[key], key === 'spaces' ? (name) => name === 'activeItemId' : undefined) && (key !== 'lastActive' || byTime)) return null;
  }
  if (Object.entries(snap.lastActive).some(([id, at]) => was.lastActive[id] !== at && day(was.lastActive[id]) !== day(at) && datedByUse(snap, id))) return null;
  if (reading && !sameData(was.items, snap.items)) return null;
  const pages = pagesChanged(was.items, snap.items);
  if (!pages) return null;
  const frontOf = (one: AppStateSnapshot): string | null => one.spaces.find((space) => space.id === one.activeSpaceId)?.activeItemId ?? null;
  return { front: frontOf(was) !== frontOf(snap), pages };
}

/**
 * Whether both states draw the same list, the snapshot aside. `reading`: the list is narrowed by words or by who needs
 * the user, which reads everything a conversation and a terminal hold.
 */
export function sameList(before: UiState, now: UiState, reading: boolean): boolean {
  if (!sameData(botShown(before), botShown(now))) return false;
  for (const key of Object.keys(now) as Array<keyof UiState>) {
    if (ELSEWHERE.has(key) || key === 'panel' || key === 'botPage' || before[key] === now[key]) continue;
    if (!reading && key === 'threads' && sameThreadRows(before.threads, now.threads)) continue;
    if (!reading && key === 'sessions' && sameData(before.sessions, now.sessions, (name) => OUTPUT.has(name))) continue;
    return false;
  }
  return true;
}
