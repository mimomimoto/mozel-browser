// The to-do and calendar widgets' rows: to-dos as the Mac's
// Reminders or Mozel's own list keep them, today's and overdue ones first, then the rest by their dates, then those
// without one, then the ones completed in the last day; the calendar as an agenda of today and tomorrow, time first,
// with the next runs of Mozel's own automations in the same list; what is on now and how long until the next. Rows are
// records for a widget's steps (shared/widget-pipe.ts); a row's key says where it came from (`r:` a reminder, `o:` a
// to-do of Mozel's own, `e:` an event and its start, `oe:` an event of Mozel's own, `a:` an automation). Pure.

import type { AgendaEvent, AgendaList, Todo } from './eventkit.ts';
import type { Item } from './widgets.ts';

export type Row = Record<string, unknown>;

/**
 * What the user changes through the two widgets, each on a press of their own (never by Mozel on its own): a to-do ticked
 * or unticked, one added (due today, tomorrow, or on no day), one of Mozel's own deleted, an event of Mozel's own added
 * (a day, and a time or the whole day) or deleted. A row is named by its key, as the widget shows it.
 */
export type AgendaAction =
  | { kind: 'done'; key: string; done: boolean }
  | { kind: 'add-todo'; title: string; due: string | null; list?: string | null }
  | { kind: 'delete'; key: string }
  | { kind: 'add-event'; title: string; day: string; time: string | null }
  // (Also a to-do renamed in place, or given another day from its menu.)
  | { kind: 'rename'; key: string; title: string }
  | { kind: 'due'; key: string; due: string | null };

/** A time of the clock as it is written in a day's string ("2026-11-22"): the local midnight of that day. */
export function dayStart(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getTime();
}
/** The local midnight of the day a moment falls on. */
export function midnight(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
/** The local day a moment falls on, as "2026-11-22". */
export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** The day `n` days after the one `at` falls on (as the calendar counts, whatever the clock does that night). */
export function dayAfter(at: number, n: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}
/** When a due date or a start is, in milliseconds: a day's string at its local midnight, a moment as it is. */
export function whenOf(value: string): number {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? dayStart(value) : Date.parse(value);
}
const isDayOnly = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

// ----- to-dos ------------------------------------------------------------------------------------------------------------

export type DueWhen = 'overdue' | 'today' | 'later' | 'none';

/** Where a to-do stands against now: overdue (a day before today, or a moment past), due today, later, or no date. */
export function dueWhen(due: string | null | undefined, now: number): DueWhen {
  if (!due) return 'none';
  const at = whenOf(due);
  if (!Number.isFinite(at)) return 'none';
  const today = midnight(now);
  if (isDayOnly(due)) return at < today ? 'overdue' : at === today ? 'today' : 'later';
  if (at < now) return 'overdue';
  return at < dayAfter(now, 1) ? 'today' : 'later';
}

/** How long a completed to-do stays in the list, struck through (so that a press can be taken back). */
export const DONE_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * The to-dos as rows, in the order the widget shows them: overdue (the oldest first), today's, later ones by date, those
 * without a date, then the ones completed in the last day (the newest first). `key` names it (`r:` Reminders, `o:` Mozel's
 * own), `title`, `subtitle` its list's name and `color` its list's colour when more than one list is shown (the face
 * shows the colour as a dot and the name in the row's tooltip), `time` its due date or moment, `allDay` when it has a day
 * and no time, `done`, `own` for one of Mozel's own list.
 */
export function todoRows(todos: readonly Todo[], lists: readonly AgendaList[], now: number, own: boolean, shownLists: number): Row[] {
  const names = new Map(lists.map((list) => [list.id, list.title]));
  const colors = new Map(lists.map((list) => [list.id, list.color]));
  const rank: Record<DueWhen, number> = { overdue: 0, today: 1, later: 2, none: 3 };
  const open = todos.filter((one) => !one.done);
  const done = todos.filter((one) => one.done && one.doneAt !== null && now - Date.parse(one.doneAt) <= DONE_KEPT_MS);
  open.sort((a, b) => {
    const ra = rank[dueWhen(a.due, now)];
    const rb = rank[dueWhen(b.due, now)];
    if (ra !== rb) return ra - rb;
    if (a.due && b.due) return whenOf(a.due) - whenOf(b.due) || (isDayOnly(a.due) ? -1 : 0) - (isDayOnly(b.due) ? -1 : 0);
    return 0;
  });
  done.sort((a, b) => Date.parse(b.doneAt!) - Date.parse(a.doneAt!));
  return [...open, ...done].map((one) => ({
    key: `${own ? 'o' : 'r'}:${one.id}`,
    title: one.title,
    ...(shownLists > 1 && names.has(one.list) ? { subtitle: names.get(one.list) } : {}),
    ...(shownLists > 1 && colors.get(one.list) ? { color: colors.get(one.list) } : {}),
    ...(one.due ? { time: one.due, allDay: isDayOnly(one.due) } : {}),
    done: one.done,
    ...(own ? { own: true } : {}),
  }));
}

/** How many to-dos are overdue, due today, later, without a date, and done (the sentence of Morning Paper). */
export function todoCounts(items: ReadonlyArray<Pick<Item, 'time' | 'done'>>, now: number): Record<DueWhen | 'done', number> {
  const out = { overdue: 0, today: 0, later: 0, none: 0, done: 0 };
  for (const item of items) {
    if (item.done) out.done += 1;
    else out[dueWhen(item.time, now)] += 1;
  }
  return out;
}

// ----- the agenda --------------------------------------------------------------------------------------------------------

/** A next run of one of Mozel's automations (there are none now: kept for the widget's shape). */
export interface AutomationRun {
  id: string;
  title: string;
  next: number;
}

/** How many days a calendar widget reads from the start of today: its week shows them all, its other views fewer. */
export const AGENDA_DAYS = 7;

/**
 * The agenda as rows, time first: from the start of today for `days` days, every event of the window (today's that have
 * ended too: the face dims them, so that the day reads whole) and the next run of each automation that falls in it; by
 * day, a day's all-day events first, then by their starts. The same event in two calendars (one title, start, end and
 * kind: a holiday two subscribed calendars repeat) is one row that names both. `key` (`e:` an event of the Mac's and
 * its start, `oe:` one of Mozel's own, `a:` an automation), `title`, `subtitle` its calendars' names (never printed in
 * a row: the colour mark, the tooltip and the details card carry them; an automation's: none), `color` its calendar's
 * colour, `time` its start, `end`, `allDay`, `place`, `link` (https), `sign` (event or automation), `own`.
 */
export function agendaRows(events: readonly AgendaEvent[], calendars: readonly AgendaList[], automations: readonly AutomationRun[], now: number, days: number, own: boolean): Row[] {
  const from = midnight(now);
  const to = dayAfter(now, days);
  const named = new Map(calendars.map((one) => [one.id, one]));
  const rows: Array<{ row: Row; at: number; day: number; allDay: boolean }> = [];
  const seen = new Map<string, { row: Row; names: string[] }>();
  for (const event of events) {
    const start = Date.parse(event.start);
    const end = Date.parse(event.end);
    if (!(start < to && end > from)) continue;
    const calendar = named.get(event.calendar);
    const twin = JSON.stringify([event.title, start, end, event.allDay]);
    const was = seen.get(twin);
    if (was) {
      if (calendar && !was.names.includes(calendar.title)) {
        was.names.push(calendar.title);
        was.row['subtitle'] = was.names.join(', ');
      }
      if (!was.row['place'] && event.location) was.row['place'] = event.location;
      if (!was.row['link'] && event.url) was.row['link'] = event.url;
      continue;
    }
    const day = Math.max(midnight(start), from);
    const row: Row = { key: `${own ? 'oe' : 'e'}:${event.id}|${event.start}`, title: event.title, ...(calendar ? { subtitle: calendar.title } : {}), ...(calendar?.color ? { color: calendar.color } : {}), time: event.start, end: event.end, allDay: event.allDay, ...(event.location ? { place: event.location } : {}), ...(event.url ? { link: event.url } : {}), sign: 'event', ...(own ? { own: true } : {}) };
    seen.set(twin, { row, names: calendar ? [calendar.title] : [] });
    rows.push({ row, at: start, day, allDay: event.allDay });
  }
  for (const run of automations) {
    if (!(run.next >= now && run.next < to)) continue;
    rows.push({ row: { key: `a:${run.id}`, title: run.title, time: new Date(run.next).toISOString(), allDay: false, sign: 'automation' }, at: run.next, day: midnight(run.next), allDay: false });
  }
  rows.sort((a, b) => a.day - b.day || Number(b.allDay) - Number(a.allDay) || a.at - b.at || String(a.row['title']).localeCompare(String(b.row['title'])));
  return rows.map((one) => one.row);
}

/** What is on now (events that have begun and not ended, not all-day ones) and what comes next, with how many minutes until it. */
export function agendaNow(items: ReadonlyArray<Pick<Item, 'key' | 'title' | 'time' | 'end' | 'allDay' | 'sign'>>, now: number): { current: Array<(typeof items)[number]>; next: (typeof items)[number] | null; minutes: number | null } {
  const current = items.filter((item) => item.sign === 'event' && !item.allDay && item.time && item.end && Date.parse(item.time) <= now && Date.parse(item.end) > now);
  let next: (typeof items)[number] | null = null;
  for (const item of items) {
    if (item.allDay || !item.time) continue;
    const at = Date.parse(item.time);
    if (at <= now) continue;
    if (!next || at < Date.parse(next.time!)) next = item;
  }
  return { current, next, minutes: next ? Math.max(1, Math.ceil((Date.parse(next.time!) - now) / 60_000)) : null };
}

/** "in 25 min", "in 1 h 10 min", "in 3 h": how long until a time, short, for a row and a sentence. */
export function untilWords(minutes: number): string {
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours >= 3 || rest === 0 ? `in ${hours} h` : `in ${hours} h ${rest} min`;
}
