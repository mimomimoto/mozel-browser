// What Mozel and its EventKit helper say to each other (docs/decisions/0013-eventkit-helper.md): the to-do and
// calendar widgets on macOS read the Mac's Reminders and Calendar through a small Swift program in the bundle
// (`Contents/Helpers/mozel-eventkit`, packaging/eventkit/main.swift). One request a run: Mozel writes one JSON line to
// its input, it answers one JSON line and ends. Everything it says is checked here before Mozel uses it, as every other
// reader's output is (shared/widget-reads.ts): fields, lengths, counts, times; what does not fit is refused whole. Pure.

/** The two services macOS guards (System Settings › Privacy & Security › Reminders, Calendars). */
export type Service = 'reminders' | 'calendars';

/**
 * Where macOS stands on a service for Mozel: not asked yet, restricted (a profile or Screen Time decides), denied by the
 * user, full access, or (calendars only, macOS 14 and later) allowed to add events but not to read them.
 */
export type AccessStatus = 'not-determined' | 'restricted' | 'denied' | 'full' | 'write-only';
export const ACCESS_STATUSES: readonly AccessStatus[] = ['not-determined', 'restricted', 'denied', 'full', 'write-only'];

export interface AgendaList {
  id: string;
  title: string;
  /** The account it belongs to ("iCloud", "Work"), as macOS names it. */
  account?: string;
  /** Its own colour in Calendar or Reminders, as "#rrggbb" (a small mark beside its rows). */
  color?: string;
  /** The list Reminders adds a new reminder to when none is named (only on the reminder lists of a `reminders` reply). */
  default?: boolean;
}

export interface Todo {
  id: string;
  title: string;
  /** The id of its list. */
  list: string;
  /** When it is due: a day ("2026-11-22") or a moment ("2026-11-22T09:30:00Z"); null when it has no date. */
  due: string | null;
  done: boolean;
  /** When it was completed, for one that is done. */
  doneAt: string | null;
}

export interface AgendaEvent {
  /** The event's own id; one that repeats has the same id at each time, and its start tells them apart. */
  id: string;
  title: string;
  /** The id of its calendar. */
  calendar: string;
  start: string;
  end: string;
  allDay: boolean;
  /** Where it is, as its calendar says (one line); its details card shows it. */
  location?: string;
  /** The address it carries (a meeting's link), https only; opened as a tab of Mozel's from its details card. */
  url?: string;
}

/** A request, as Mozel writes it (one line). */
export type HelperRequest =
  | { v: 1; op: 'status' }
  | { v: 1; op: 'request'; service: Service }
  | { v: 1; op: 'lists' }
  | { v: 1; op: 'events'; from: string; to: string; calendars: string[] | null }
  | { v: 1; op: 'reminders'; lists: string[] | null; completedSince: string | null }
  | { v: 1; op: 'complete'; id: string; done: boolean }
  | { v: 1; op: 'add'; title: string; due: string | null; list: string | null }
  /**
   * A reminder renamed, or given another day (null: no date), on the user's press. A field left out is
   * left as it is; a time of day the reminder had stays, and an alarm at its old due moment moves with it.
   */
  | { v: 1; op: 'update'; id: string; title?: string; due?: string | null };
export type HelperOp = HelperRequest['op'];

/** What the helper says when it cannot: why, in a code Mozel knows, and its own words (never shown as they are). */
export type HelperErrorCode = 'not-determined' | 'restricted' | 'denied' | 'write-only' | 'not-found' | 'bad-request' | 'failed';
export class HelperError extends Error {
  readonly code: HelperErrorCode;
  constructor(code: HelperErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The replies, as Mozel takes them (after `parseReply`). */
export interface StatusReply {
  reminders: AccessStatus;
  calendars: AccessStatus;
}
export interface RequestReply {
  service: Service;
  status: AccessStatus;
}
export interface ListsReply {
  lists: AgendaList[];
  calendars: AgendaList[];
}
export interface EventsReply {
  calendars: AgendaList[];
  events: AgendaEvent[];
}
export interface RemindersReply {
  lists: AgendaList[];
  reminders: Todo[];
}
export interface CompleteReply {
  id: string;
  done: boolean;
  title: string;
}
export interface AddReply {
  id: string;
  list: string;
}
export interface UpdateReply {
  id: string;
  title: string;
  due: string | null;
}
export interface Replies {
  status: StatusReply;
  request: RequestReply;
  lists: ListsReply;
  events: EventsReply;
  reminders: RemindersReply;
  complete: CompleteReply;
  add: AddReply;
  update: UpdateReply;
}

/** The most a reply may carry (a reply that says more is refused whole). */
export const REPLY_MAX_BYTES = 4 * 1024 * 1024;
export const LIMITS = { lists: 100, events: 500, reminders: 500, title: 300, account: 80, location: 200, url: 2048 } as const;

/** An id as EventKit makes them (a UUID, or a calendar's id and a UUID with a colon; Exchange's may hold more). */
const ID = /^[A-Za-z0-9][A-Za-z0-9:._@+/=-]{0,254}$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}
export function isDay(value: unknown): value is string {
  return typeof value === 'string' && DAY.test(value);
}
export function isMoment(value: unknown): value is string {
  return typeof value === 'string' && MOMENT.test(value) && Number.isFinite(Date.parse(value));
}

/** A title as it may be shown: plain words on one line, cut to its length. Empty becomes null. */
// (\s also takes the two line separators of JavaScript.)
// eslint-disable-next-line no-control-regex
const clean = (value: unknown, max: number): string | null => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null : null);

/** The request as the line written to the helper. */
export function requestLine(request: HelperRequest): string {
  return `${JSON.stringify(request)}\n`;
}

const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const statusOf = (value: unknown): AccessStatus | null => (typeof value === 'string' && (ACCESS_STATUSES as readonly string[]).includes(value) ? (value as AccessStatus) : null);

/** A colour as the helper writes one ("#1badf8"), or nothing. */
export const colorOf = (value: unknown): string | null => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null);

/** An address an event carries, as it may be opened: https, no user name or password in it, 2048 characters at most. */
export function eventLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > LIMITS.url) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function lists(value: unknown, path: string): AgendaList[] {
  if (!Array.isArray(value) || value.length > LIMITS.lists) throw new HelperError('failed', `${path}: a list of at most ${LIMITS.lists}`);
  const out: AgendaList[] = [];
  for (const raw of value) {
    const r = object(raw);
    const title = clean(r?.['title'], LIMITS.title);
    if (!r || !isId(r['id']) || title === null) continue;
    const account = clean(r['account'], LIMITS.account);
    const color = colorOf(r['color']);
    if (!out.some((one) => one.id === r['id'])) out.push({ id: r['id'], title, ...(account ? { account } : {}), ...(color ? { color } : {}), ...(r['default'] === true ? { default: true } : {}) });
  }
  return out;
}

function todo(raw: unknown): Todo | null {
  const r = object(raw);
  if (!r || !isId(r['id']) || !isId(r['list'])) return null;
  const title = clean(r['title'], LIMITS.title);
  if (title === null) return null;
  const due = r['due'] === null || r['due'] === undefined ? null : isDay(r['due']) || isMoment(r['due']) ? r['due'] : undefined;
  if (due === undefined) return null;
  if (typeof r['done'] !== 'boolean') return null;
  const doneAt = r['doneAt'] === null || r['doneAt'] === undefined ? null : isMoment(r['doneAt']) ? r['doneAt'] : undefined;
  if (doneAt === undefined) return null;
  return { id: r['id'], title, list: r['list'], due, done: r['done'], doneAt: r['done'] ? doneAt : null };
}

function event(raw: unknown): AgendaEvent | null {
  const r = object(raw);
  if (!r || !isId(r['id']) || !isId(r['calendar']) || !isMoment(r['start']) || !isMoment(r['end']) || typeof r['allDay'] !== 'boolean') return null;
  const title = clean(r['title'], LIMITS.title) ?? 'Untitled';
  if (Date.parse(r['end']) < Date.parse(r['start'])) return null;
  const location = clean(r['location'], LIMITS.location);
  const url = eventLink(r['url']);
  return { id: r['id'], title, calendar: r['calendar'], start: r['start'], end: r['end'], allDay: r['allDay'], ...(location ? { location } : {}), ...(url ? { url } : {}) };
}

/**
 * The helper's one line, read: what the request asked for, or a HelperError (its own error, or one of Mozel's when the
 * line is not a reply). Rows that do not fit are left out; a reply whose frame does not fit is refused whole.
 */
export function parseReply<K extends HelperOp>(op: K, line: string): Replies[K] {
  if (line.length > REPLY_MAX_BYTES) throw new HelperError('failed', 'The helper said more than Mozel reads');
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new HelperError('failed', 'The helper’s answer could not be read');
  }
  const r = object(parsed);
  if (!r || r['v'] !== 1 || typeof r['ok'] !== 'boolean') throw new HelperError('failed', 'The helper’s answer is not one Mozel knows');
  if (r['ok'] === false) {
    const error = object(r['error']);
    const code = error?.['code'];
    const known: HelperErrorCode[] = ['not-determined', 'restricted', 'denied', 'write-only', 'not-found', 'bad-request', 'failed'];
    throw new HelperError(typeof code === 'string' && (known as string[]).includes(code) ? (code as HelperErrorCode) : 'failed', clean(error?.['message'], 200) ?? 'The helper could not do it');
  }
  switch (op) {
    case 'status': {
      const reminders = statusOf(r['reminders']);
      const calendars = statusOf(r['calendars']);
      if (!reminders || !calendars) throw new HelperError('failed', 'status: two statuses');
      return { reminders, calendars } as Replies[K];
    }
    case 'request': {
      const service = r['service'] === 'reminders' || r['service'] === 'calendars' ? r['service'] : null;
      const status = statusOf(r['status']);
      if (!service || !status) throw new HelperError('failed', 'request: a service and its status');
      return { service, status } as Replies[K];
    }
    case 'lists':
      return { lists: lists(r['lists'] ?? [], 'lists'), calendars: lists(r['calendars'] ?? [], 'calendars') } as Replies[K];
    case 'events': {
      if (!Array.isArray(r['events']) || r['events'].length > LIMITS.events) throw new HelperError('failed', `events: a list of at most ${LIMITS.events}`);
      return { calendars: lists(r['calendars'] ?? [], 'calendars'), events: r['events'].map(event).filter((one): one is AgendaEvent => one !== null) } as Replies[K];
    }
    case 'reminders': {
      if (!Array.isArray(r['reminders']) || r['reminders'].length > LIMITS.reminders) throw new HelperError('failed', `reminders: a list of at most ${LIMITS.reminders}`);
      return { lists: lists(r['lists'] ?? [], 'lists'), reminders: r['reminders'].map(todo).filter((one): one is Todo => one !== null) } as Replies[K];
    }
    case 'complete': {
      const title = clean(r['title'], LIMITS.title);
      if (!isId(r['id']) || typeof r['done'] !== 'boolean') throw new HelperError('failed', 'complete: an id and whether it is done');
      return { id: r['id'], done: r['done'], title: title ?? 'A reminder' } as Replies[K];
    }
    case 'add': {
      if (!isId(r['id']) || !isId(r['list'])) throw new HelperError('failed', 'add: the new reminder’s id and its list');
      return { id: r['id'], list: r['list'] } as Replies[K];
    }
    case 'update': {
      const due = r['due'] === null || r['due'] === undefined ? null : isDay(r['due']) || isMoment(r['due']) ? r['due'] : undefined;
      if (!isId(r['id']) || due === undefined) throw new HelperError('failed', 'update: the reminder’s id and its due date');
      return { id: r['id'], title: clean(r['title'], LIMITS.title) ?? 'A reminder', due } as Replies[K];
    }
  }
  throw new HelperError('failed', 'An answer to a request Mozel did not make');
}

/** A read macOS does not allow (yet): the widget shows where it stands instead of its data. */
export class AccessRefused extends Error {
  readonly service: Service;
  readonly status: 'not-determined' | 'denied' | 'restricted' | 'write-only';
  constructor(service: Service, status: AccessRefused['status']) {
    super(`macOS does not let Mozel read ${service === 'reminders' ? 'Reminders' : 'Calendars'} (${status})`);
    this.service = service;
    this.status = status;
  }
}

/** The status a helper's refusal stands for (a read that found the service not allowed). */
export function statusOfError(error: unknown): AccessStatus | null {
  if (!(error instanceof HelperError)) return null;
  return error.code === 'not-determined' || error.code === 'restricted' || error.code === 'denied' || error.code === 'write-only' ? error.code : null;
}

/** System Settings' pane for a service (macOS 13 and later read these addresses). */
export function privacyPane(service: Service): string {
  return `x-apple.systempreferences:com.apple.preference.security?${service === 'reminders' ? 'Privacy_Reminders' : 'Privacy_Calendars'}`;
}

/**
 * Calendar.app's address for an event (`ical://ekevent/<id>?method=show&options=more`: the form other apps use; not
 * documented by Apple, and not tried with a real event here, docs/decisions/0013-eventkit-helper.md).
 */
export function calendarEventUrl(id: string): string | null {
  return isId(id) ? `ical://ekevent/${encodeURIComponent(id)}?method=show&options=more` : null;
}

/**
 * Reminders' address for a reminder (`x-apple-reminderkit://REMCDReminder/<id>`, the form Shortcuts and other apps use;
 * not documented by Apple, and not tried with a real reminder here: at worst Reminders opens at its last list).
 */
export function reminderUrl(id: string): string | null {
  return isId(id) ? `x-apple-reminderkit://REMCDReminder/${encodeURIComponent(id)}` : null;
}
