// Project trays: each project has one tray per space, holding the pages its agents made and the pages the user keeps
// for it, under one folder per day. Shared by main and the renderer. Pure.

/**
 * The project a conversation's page goes to: the host's project, else the project folder its row stands in, else the
 * project of its working folder; null keeps the page a loose tab.
 */
export function trayRootOf(sources: { hostProject: string | null; rowFolder: string | null; cwdProject: string | null }): string | null {
  return sources.hostProject ?? sources.rowFolder ?? sources.cwdProject ?? null;
}

interface TrayRow {
  root: string;
  name: string;
  held: number;
}

/**
 * The trays a space's list shows, in project order. Empty trays show only when `all` is set and no filter is on. A tray
 * that holds something stays even after its project left the list. `empty` counts the empty trays left out.
 */
export function traysShown(projects: ReadonlyArray<{ root: string; name: string }>, held: ReadonlyMap<string, { name: string; count: number }>, options: { all: boolean; filtering: boolean }): { rows: TrayRow[]; empty: number } {
  const order = new Map<string, string>();
  for (const project of projects) if (!order.has(project.root)) order.set(project.root, project.name);
  for (const [root, one] of held) if (one.count > 0 && !order.has(root)) order.set(root, one.name);
  const rows: TrayRow[] = [];
  let empty = 0;
  for (const [root, name] of order) {
    const count = held.get(root)?.count ?? 0;
    if (count > 0) {
      rows.push({ root, name, held: count });
      continue;
    }
    if (options.filtering) continue;
    empty += 1;
    if (options.all) rows.push({ root, name, held: 0 });
  }
  return { rows, empty };
}

/**
 * Whether a page or board sent to a project's conversation moves into that project's tray. It stays put in a private
 * space, after the user took it out of a tray by hand, when the user placed it (pinned, at a favorite or bookmark, in a
 * split, in a folder), and when it is in that tray already.
 */
export function movesIntoTray(tab: { private: boolean; stayPut: boolean; pinned: boolean; atHome: boolean; inSplit: boolean; folder: { tray: string | null } | null }, root: string): boolean {
  if (tab.private || tab.stayPut || tab.pinned || tab.atHome || tab.inSplit) return false;
  if (tab.folder === null) return true;
  return tab.folder.tray !== null && tab.folder.tray !== root;
}

// ----- a tray's days and what it keeps -------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** The local calendar day (`YYYY-MM-DD`): a tray's date folder. */
export function dayKey(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** Local calendar days between `at` and `now`: 0 today, 1 yesterday. A clock change counts as a day. */
export function daysAgo(at: number, now: number): number {
  const start = (when: number): number => {
    const day = new Date(when);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  };
  return Math.round((start(now) - start(at)) / DAY_MS);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A day's label: Today, Yesterday, weekday and date within the last week, else the date (with the year if not this one). */
export function dayName(at: number, now: number): string {
  const ago = daysAgo(at, now);
  if (ago <= 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  const day = new Date(at);
  const date = `${MONTHS[day.getMonth()]} ${day.getDate()}`;
  if (ago < 7) return `${WEEKDAYS[day.getDay()]}, ${date}`;
  return day.getFullYear() === new Date(now).getFullYear() ? date : `${date}, ${day.getFullYear()}`;
}

/** Whether a date folder is folded: the user's choice, else every day before yesterday. */
export function dayFolded(at: number, now: number, kept: Readonly<Record<string, boolean>> | undefined, key: string): boolean {
  return kept?.[key] ?? daysAgo(at, now) > 1;
}

export const TRAY_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** A day key from older files that kept one folder per kind (pages, boards). */
const KIND_DAY_KEY = /^(browser|board):(\d{4}-\d{2}-\d{2})$/;

/**
 * A tray's folded days as read from a file. Older files keyed a day per kind (`browser:` or `board:` before the day);
 * those merge into one day. The day stays folded only if every kind the tray held that day (`kindsOn`) was folded by
 * hand; otherwise it follows its age. A plain day key wins, so reading a file twice gives the same result.
 */
export function trayDayFoldsFrom(raw: Readonly<Record<string, unknown>>, kindsOn: (day: string) => ReadonlySet<string> = () => new Set()): Record<string, boolean> {
  const own: Record<string, boolean> = {};
  const byKind = new Map<string, Map<string, boolean>>();
  for (const [key, folded] of Object.entries(raw).slice(0, 800)) {
    if (typeof folded !== 'boolean') continue;
    if (TRAY_DAY_KEY.test(key)) own[key] = folded;
    const found = KIND_DAY_KEY.exec(key);
    if (found) byKind.set(found[2]!, (byKind.get(found[2]!) ?? new Map<string, boolean>()).set(found[1]!, folded));
  }
  const merged: Record<string, boolean> = {};
  for (const [day, kinds] of byKind) {
    if ([...kinds.values()].includes(false)) merged[day] = false;
    else if (![...kindsOn(day)].some((kind) => !kinds.has(kind))) merged[day] = true;
  }
  return Object.fromEntries(Object.entries({ ...merged, ...own }).slice(0, 400));
}

/**
 * A tray's tabs and splits grouped by day, newest day first, each day in list order. A tab's day is `landed`, else when it
 * was last in front, else now.
 */
export function trayDays<T extends { id: string }>(items: readonly T[], landed: Readonly<Record<string, number>> | undefined, lastActive: Readonly<Record<string, number>>, now: number): Array<{ key: string; at: number; items: T[] }> {
  const days = new Map<string, { key: string; at: number; items: T[] }>();
  for (const item of items) {
    const at = landed?.[item.id] ?? lastActive[item.id] ?? now;
    const key = dayKey(at);
    const day = days.get(key) ?? { key, at, items: [] };
    day.at = Math.max(day.at, at);
    day.items.push(item);
    days.set(key, day);
  }
  return [...days.values()].sort((a, b) => b.at - a.at);
}

/** A project's tray limits: the pages of the last `days` days and the newest `items` pages; null means no limit. */
export interface TrayKeep {
  root: string;
  days: number | null;
  items: number | null;
}

export const TRAY_KEEP_DAYS_MAX = 365;
export const TRAY_KEEP_ITEMS_MAX = 500;

/** A whole number from 1 to `max`; null otherwise (no limit). */
function count(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

/** Keeps read from a file or a request: absolute roots, one per root (the last wins), dropping those that limit nothing. */
export function trayKeepFrom(raw: unknown): TrayKeep[] {
  if (!Array.isArray(raw)) return [];
  const byRoot = new Map<string, TrayKeep>();
  for (const one of raw.slice(0, 400)) {
    if (typeof one !== 'object' || one === null) continue;
    const root = (one as { root?: unknown }).root;
    if (typeof root !== 'string' || !root.startsWith('/') || root.length > 4096) continue;
    const days = count((one as { days?: unknown }).days, TRAY_KEEP_DAYS_MAX);
    const items = count((one as { items?: unknown }).items, TRAY_KEEP_ITEMS_MAX);
    byRoot.delete(root);
    if (days !== null || items !== null) byRoot.set(root, { root, days, items });
  }
  return [...byRoot.values()].slice(-200);
}

export function trayKeepOf(kept: readonly TrayKeep[], root: string): TrayKeep | null {
  return kept.find((one) => one.root === root) ?? null;
}

/**
 * The ids of the pages a tray's keep lets go: older than the last `days` days (today counts) or past the newest `items`,
 * by landing time. A `held` page (in front, in a split, at a favorite or bookmark) is never let go but still counts among
 * the newest. The caller passes pages only, not boards, terminals or splits.
 */
export function trayOverflow(pages: ReadonlyArray<{ id: string; at: number; held: boolean }>, keep: Pick<TrayKeep, 'days' | 'items'>, now: number): string[] {
  const newest = [...pages].sort((a, b) => b.at - a.at);
  return newest.filter((page, rank) => !page.held && ((keep.days !== null && daysAgo(page.at, now) >= keep.days) || (keep.items !== null && rank >= keep.items))).map((page) => page.id);
}
