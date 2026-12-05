// The projects' trays on the left sidebar: one tray a project in each space,
// holding what the project's agents made (Open in Mozel, a page of its folder) and what the user keeps for it, under a
// folder per day. Which project a page made by a conversation belongs to, and which trays the list shows, are decided
// here for main and the renderer. Pure.

/**
 * The project a conversation's page goes to (its root folder): the project its host lists the conversation under, else
 * the project's folder its row stands in, else the project of the folder it works in; null when it has none (the page
 * then stays a loose tab).
 */
export function trayRootOf(sources: { hostProject: string | null; rowFolder: string | null; cwdProject: string | null }): string | null {
  return sources.hostProject ?? sources.rowFolder ?? sources.cwdProject ?? null;
}

export interface TrayRow {
  root: string;
  name: string;
  /** How many tabs and splits the space's tray holds that the list shows. */
  held: number;
}

/**
 * The trays a space's list shows, in the projects' order: every tray that holds something; the empty ones only while the
 * user asked for them (`all`) and no filter is on. A tray that holds something stays although its project left the list
 * (archived, or gone from the host): nothing kept goes out of sight. `empty` counts the trays left out for being empty.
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
 * Whether a page or a board sent to a project's conversation moves into that project's tray (every send
 * moves it; one taken out by hand is not moved again). It stays where it is in a private space (no project
 * keeps anything there), when the user took it out of a tray by hand after a send, when it has a place the user gave it
 * (pinned, open at a favorite or a bookmark, a pane of a split, in a folder of the user's own or a project's folder), and
 * when it is in that tray already. A tab that is loose, or in another project's tray, moves.
 */
export function movesIntoTray(tab: { private: boolean; stayPut: boolean; pinned: boolean; atHome: boolean; inSplit: boolean; folder: { tray: string | null } | null }, root: string): boolean {
  if (tab.private || tab.stayPut || tab.pinned || tab.atHome || tab.inSplit) return false;
  if (tab.folder === null) return true;
  return tab.folder.tray !== null && tab.folder.tray !== root;
}

// ----- a tray's days and what it keeps -------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** The day of the calendar where the Mac is (`YYYY-MM-DD`): a tray's date folder. */
export function dayKey(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** How many days of the calendar lie between `at` and `now` where the Mac is: 0 today, 1 yesterday (a change of clock counted as a day). */
export function daysAgo(at: number, now: number): number {
  const start = (when: number): number => {
    const day = new Date(when);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  };
  return Math.round((start(now) - start(at)) / DAY_MS);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** How a tray names a day: Today, Yesterday, a day of the last week by its weekday and date, then the date (with its year when it is not this one). */
export function dayName(at: number, now: number): string {
  const ago = daysAgo(at, now);
  if (ago <= 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  const day = new Date(at);
  const date = `${MONTHS[day.getMonth()]} ${day.getDate()}`;
  if (ago < 7) return `${WEEKDAYS[day.getDay()]}, ${date}`;
  return day.getFullYear() === new Date(now).getFullYear() ? date : `${date}, ${day.getFullYear()}`;
}

/** Whether a tray's date folder is folded: as the user left it, else every day before yesterday (Today and Yesterday stand open). */
export function dayFolded(at: number, now: number, kept: Readonly<Record<string, boolean>> | undefined, key: string): boolean {
  return kept?.[key] ?? daysAgo(at, now) > 1;
}

/** A tray's day folder's key: its day (`YYYY-MM-DD`). */
export const TRAY_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** A day folder's key from when a tray drew a folder per kind (pages, boards), each with days of its own. */
const KIND_DAY_KEY = /^(browser|board):(\d{4}-\d{2}-\d{2})$/;

/**
 * A tray's folded and opened days as read from a file: one entry a day. A file written while a tray drew its pages and
 * its boards in folders of their own keys a day by its kind too (`browser:` or `board:` before the day); the kinds of one
 * day become that day, open when either was. A kind the user opened there keeps the day open; a kind that had tabs that
 * day and was left as it came leaves the day to its age, as that kind's folder followed it, and so does a tab that stood
 * in no kind's folder (a terminal, a split: `rest`). `kindsOn` names what the tray held on a day. Only a day all of whose
 * kinds were folded by hand stays folded. A day kept by its day alone wins, so reading a file twice gives what reading it
 * once gave.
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
 * A tray's tabs and splits under their days, the newest day first; each day's in the list's order, whatever their kind. A
 * tab's day is when it landed in the tray (`landed`); one that has none counts from when it was last in front, else from
 * now.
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

/** What a project's trays keep: the pages of its last `days` days, its newest `items` pages; null: no limit. */
export interface TrayKeep {
  root: string;
  days: number | null;
  items: number | null;
}

export const TRAY_KEEP_DAYS_MAX = 365;
export const TRAY_KEEP_ITEMS_MAX = 500;

/** A count the user typed, kept when it is a whole number in range; null otherwise (no limit). */
function count(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

/** The keeps read from a file or a request: absolute roots, one entry a root (the last wins), none that limits nothing. */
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

/** A project's keep, or null: everything stays. */
export function trayKeepOf(kept: readonly TrayKeep[], root: string): TrayKeep | null {
  return kept.find((one) => one.root === root) ?? null;
}

/**
 * The pages of a tray that its project's keep lets go, by id: those not of the last `days` days of the calendar
 * (today counts as one) and those past the newest `items`, both counted by when each landed. A page that must stay
 * (`held`: in front, shown in a split, at a favorite or a bookmark) is never let go, and still counts among the newest.
 * Boards, terminals and splits are not pages: the caller gives pages only.
 */
export function trayOverflow(pages: ReadonlyArray<{ id: string; at: number; held: boolean }>, keep: Pick<TrayKeep, 'days' | 'items'>, now: number): string[] {
  const newest = [...pages].sort((a, b) => b.at - a.at);
  return newest.filter((page, rank) => !page.held && ((keep.days !== null && daysAgo(page.at, now) >= keep.days) || (keep.items !== null && rank >= keep.items))).map((page) => page.id);
}
