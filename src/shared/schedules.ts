// Tasks that come again: every day, on weekdays, or once a week, at a time of the clock, or by a
// cron line (five fields: minute, hour, day of the month, month, weekday). This file is the rules
// without I/O: when the next one is due, how a rule is said, and how a kept one is read back. Main keeps the list and starts the tasks (main/schedules.ts); the card that
// starts a task makes one, and Settings lists them (renderer/components/tasks.ts, settings.ts).
//
// A rule runs only while Mozel is open. One that fell due while it was closed is made up for
// once, when the app is opened within twelve hours of it; older ones are let go.

import type { TaskIsolation } from './tasks.ts';

/** 'every': a number of minutes, from the moment it was made (a heartbeat's; not offered by the task card). */
export type Repeat = 'daily' | 'weekdays' | 'weekly' | 'cron' | 'every';

export interface Schedule {
  id: string;
  /** The first line of the prompt, as a task made from it would be called. */
  title: string;
  prompt: string;
  presetId: string;
  /** The project's folder each task is made for. */
  folder: string;
  isolation: TaskIsolation;
  access: 'supervised' | 'accept-edits' | 'auto' | 'full' | null;
  plan: boolean;
  model: string | null;
  repeat: Repeat;
  /** The time of the clock, on this machine. */
  hour: number;
  minute: number;
  /** For a rule of once a week: the day, 0 for Sunday. */
  weekday: number;
  /** For a rule by a cron line: the line (the time and day above are not used then). */
  cron: string | null;
  /** For a rule of every so often: how many minutes apart (the time and day above are not used then). */
  every: number | null;
  /**
   * A heartbeat (Paseo's word): the conversation its words are sent into, each time, instead of a new task being made.
   * Null for a rule that makes a task.
   */
  threadId: string | null;
  createdAt: number;
  /** When a task was last made from it; null before the first. */
  lastRun: number | null;
  /** Paused by the user: nothing is made from it until it is resumed (its times go by). */
  paused?: boolean;
  /** Its last runs, the newest first: when, and why not where it could not start. */
  history?: ScheduleRun[];
}

/** One time a rule came: when, and what kept it from starting, where something did. */
export interface ScheduleRun {
  at: number;
  error: string | null;
}
export const SCHEDULE_HISTORY_MAX = 10;

/** A heartbeat comes at most this often, and at least this seldom (in minutes): a week. */
export const EVERY_MIN = 5;
export const EVERY_MAX = 7 * 24 * 60;

/** "30m", "30 min", "2h", "2 hours", "1d", or a bare number of minutes: how many minutes apart. Null outside the bounds. */
export function parseEvery(text: string): number | null {
  const m = /^(\d{1,5})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)?$/i.exec(text.trim());
  if (!m) return null;
  const unit = (m[2] ?? 'm').toLowerCase().charAt(0);
  const minutes = Number(m[1]) * (unit === 'h' ? 60 : unit === 'd' ? 1440 : 1);
  return minutes >= EVERY_MIN && minutes <= EVERY_MAX ? minutes : null;
}

/** "Every 30 minutes", "Every hour", "Every 2 hours", "Every day". */
export function everyWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`;
  return `Every ${minutes} minutes`;
}

/** How long after its time a missed start is still made up for. */
export const CATCH_UP_MS = 12 * 60 * 60 * 1000;
export const SCHEDULES_MAX = 50;

const fits = (schedule: Pick<Schedule, 'repeat' | 'weekday'>, day: number): boolean => (schedule.repeat === 'daily' ? true : schedule.repeat === 'weekdays' ? day >= 1 && day <= 5 : day === schedule.weekday);

/** A cron line, read: the minutes, hours, days of the month, months and weekdays (0 for Sunday) at which it is due. */
export interface CronLine {
  minutes: number[];
  hours: number[];
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
  /** The day of the month and the weekday fields begin with `*`: as cron does, a day then has to fit the other one only. */
  anyDay: boolean;
  anyWeekday: boolean;
}

const CRON_BOUNDS: ReadonlyArray<readonly [number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const CRON_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CRON_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** One field of a cron line: `*`, a number or a name, a range, a step (`*` `/15`, `1-5`, `9-17/2`, `5/15`), and lists of them. */
function cronField(field: string, index: number): Set<number> | null {
  const [low, high] = CRON_BOUNDS[index]!;
  const names = index === 3 ? CRON_MONTHS : index === 4 ? CRON_DAYS : null;
  const value = (word: string): number | null => {
    if (/^\d{1,2}$/.test(word)) return Number(word);
    const at = names ? names.indexOf(word.toLowerCase()) : -1;
    return at === -1 ? null : at + (index === 3 ? 1 : 0);
  };
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(?:\*|([A-Za-z0-9]+)(?:-([A-Za-z0-9]+))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    let from = low;
    let to = high;
    if (match[1] !== undefined) {
      const first = value(match[1]);
      const last = match[2] !== undefined ? value(match[2]) : match[3] !== undefined ? high : first;
      if (first === null || last === null) return null;
      from = first;
      to = last;
    }
    const step = match[3] !== undefined ? Number(match[3]) : 1;
    if (step < 1 || from < low || to > high || from > to) return null;
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return out;
}

/** A cron line as cron reads one (five fields, numbers or names, ranges, lists, steps), or null for anything else. */
export function parseCron(line: string): CronLine | null {
  const fields = line.trim().split(/\s+/);
  if (line.length > 120 || fields.length !== 5) return null;
  const sets = fields.map((field, index) => cronField(field, index));
  if (sets.some((set) => set === null || set.size === 0)) return null;
  const [minutes, hours, days, months, weekdays] = sets as Set<number>[];
  const sorted = (set: Set<number>): number[] => [...set].sort((a, b) => a - b);
  return {
    minutes: sorted(minutes!),
    hours: sorted(hours!),
    days: days!,
    months: months!,
    // 7 is Sunday too.
    weekdays: new Set([...weekdays!].map((day) => day % 7)),
    anyDay: fields[2]!.startsWith('*'),
    anyWeekday: fields[4]!.startsWith('*'),
  };
}

/** The first time after `after` at which a cron line is due (this machine's clock and calendar); null if it never is (the 30th of February). */
export function cronNext(cron: CronLine, after: number): number | null {
  const from = new Date(after);
  // Five years: a line for the 29th of February is due once in four.
  for (let ahead = 0; ahead <= 366 * 5; ahead += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead);
    if (!cron.months.has(day.getMonth() + 1)) continue;
    const ofMonth = cron.days.has(day.getDate());
    const ofWeek = cron.weekdays.has(day.getDay());
    if (!(cron.anyDay && cron.anyWeekday ? true : cron.anyDay ? ofWeek : cron.anyWeekday ? ofMonth : ofMonth || ofWeek)) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
        // (A time the clock skips when it is put forward is not there that day.)
        if (at.getTime() > after && at.getHours() === hour && at.getMinutes() === minute) return at.getTime();
      }
    }
  }
  return null;
}

/** The least time between two starts of a rule by a cron line: one that would start a task more often is not taken. */
export const CRON_GAP_MS = 10 * 60 * 1000;

/** What is wrong with a cron line as a rule for tasks, in words; null when nothing is. */
export function cronProblem(line: string, now: number): string | null {
  const cron = parseCron(line);
  if (!cron) return 'Not a cron line: five fields, the minute, the hour, the day of the month, the month and the weekday (30 9 * * 1-5)';
  let last = cronNext(cron, now);
  if (last === null) return 'That line is never due';
  for (let n = 0; n < 48; n += 1) {
    const next = cronNext(cron, last);
    if (next === null) break;
    if (next - last < CRON_GAP_MS) return 'That line would begin a task more often than every ten minutes';
    last = next;
  }
  return null;
}

/** The first time after `after` at which the rule is due (this machine's clock and calendar). */
export function nextRun(schedule: Pick<Schedule, 'repeat' | 'hour' | 'minute' | 'weekday'> & { cron?: string | null; every?: number | null; createdAt?: number }, after: number): number {
  if (schedule.repeat === 'every') {
    // Counted from the moment it was made, so that a late or a let-go beat does not move the ones after it.
    const step = Math.max(EVERY_MIN, schedule.every ?? 60) * 60_000;
    const from = schedule.createdAt ?? 0;
    return from + (Math.floor((after - from) / step) + 1) * step;
  }
  if (schedule.repeat === 'cron') {
    const cron = schedule.cron ? parseCron(schedule.cron) : null;
    return (cron ? cronNext(cron, after) : null) ?? after + 366 * 24 * 60 * 60 * 1000;
  }
  const from = new Date(after);
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    // Built from the parts of the date, so that a day with an hour more or less is still one day.
    const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead, schedule.hour, schedule.minute, 0, 0);
    if (at.getTime() > after && fits(schedule, at.getDay())) return at.getTime();
  }
  return after + 7 * 24 * 60 * 60 * 1000;
}

/**
 * What is due at `now`: the rule's time has come since it last ran (or since it was made) and is
 * not older than the time a missed start is made up for. Null otherwise.
 */
export function dueAt(schedule: Schedule, now: number): number | null {
  const next = nextRun(schedule, schedule.lastRun ?? schedule.createdAt);
  if (next > now) return null;
  // Several were missed: only the last of them counts, and only while it is fresh.
  let last = next;
  for (let more = nextRun(schedule, last); more <= now; more = nextRun(schedule, last)) last = more;
  return now - last <= CATCH_UP_MS ? last : null;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The rule in words: "Every day at 7:30", "On weekdays at 9:00", "Every Monday at 18:05", "By the cron line 30 9 * * 1-5". The clock is said by `clock`. */
export function scheduleWords(schedule: Pick<Schedule, 'repeat' | 'hour' | 'minute' | 'weekday'> & { cron?: string | null; every?: number | null }, clock: (hour: number, minute: number) => string = (hour, minute) => `${hour}:${String(minute).padStart(2, '0')}`): string {
  if (schedule.repeat === 'cron') return `By the cron line ${(schedule.cron ?? '').trim().replace(/\s+/g, ' ')}`;
  if (schedule.repeat === 'every') return everyWords(schedule.every ?? 60);
  const when = schedule.repeat === 'daily' ? 'Every day' : schedule.repeat === 'weekdays' ? 'On weekdays' : `Every ${DAYS[schedule.weekday] ?? 'week'}`;
  return `${when} at ${clock(schedule.hour, schedule.minute)}`;
}

/** A kept rule, read back as data: each part of the kind it should be, or no rule at all. */
export function scheduleFromRecord(raw: unknown): Schedule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value !== '' && value.length <= max ? value : null);
  const whole = (value: unknown, least: number, most: number): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most ? value : null);
  const id = text(r['id'], 64);
  const prompt = text(r['prompt'], 20_000);
  const presetId = text(r['presetId'], 64);
  const folder = text(r['folder'], 4096);
  const hour = whole(r['hour'], 0, 23);
  const minute = whole(r['minute'], 0, 59);
  const repeat = r['repeat'] === 'daily' || r['repeat'] === 'weekdays' || r['repeat'] === 'weekly' || r['repeat'] === 'cron' || r['repeat'] === 'every' ? r['repeat'] : null;
  const every = repeat === 'every' ? whole(r['every'], EVERY_MIN, EVERY_MAX) : null;
  // A rule by a cron line keeps a line that reads as one.
  const cron = repeat === 'cron' && typeof r['cron'] === 'string' && parseCron(r['cron']) ? r['cron'].trim().replace(/\s+/g, ' ') : null;
  // (A folder is named whole: from the root, or from a drive.)
  if (!id || !prompt || !presetId || !folder || !/^(\/|[A-Za-z]:[\\/])/.test(folder) || hour === null || minute === null || repeat === null || (repeat === 'cron' && cron === null) || (repeat === 'every' && every === null)) return null;
  const access = r['access'];
  return {
    id,
    title: text(r['title'], 200) ?? prompt.split('\n')[0]!.slice(0, 72),
    prompt,
    presetId,
    folder,
    isolation: r['isolation'] === 'worktree' ? 'worktree' : 'local',
    access: access === 'supervised' || access === 'accept-edits' || access === 'auto' || access === 'full' ? access : null,
    plan: r['plan'] === true,
    model: text(r['model'], 200),
    repeat,
    hour,
    minute,
    weekday: whole(r['weekday'], 0, 6) ?? 1,
    cron,
    every,
    threadId: text(r['threadId'], 64),
    createdAt: typeof r['createdAt'] === 'number' && Number.isFinite(r['createdAt']) ? r['createdAt'] : 0,
    lastRun: typeof r['lastRun'] === 'number' && Number.isFinite(r['lastRun']) ? r['lastRun'] : null,
    ...(r['paused'] === true ? { paused: true } : {}),
    ...(Array.isArray(r['history'])
      ? {
          history: (r['history'] as unknown[])
            .flatMap((run) => {
              const at = run && typeof run === 'object' ? (run as Record<string, unknown>)['at'] : null;
              const error = run && typeof run === 'object' ? (run as Record<string, unknown>)['error'] : null;
              return typeof at === 'number' && Number.isFinite(at) ? [{ at, error: typeof error === 'string' ? error.slice(0, 300) : null }] : [];
            })
            .slice(0, SCHEDULE_HISTORY_MAX),
        }
      : {}),
  };
}
