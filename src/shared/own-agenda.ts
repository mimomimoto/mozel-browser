// Mozel's own to-do list and calendar: on Windows and Linux, where there is no EventKit, the same two widgets keep
// their to-dos and events in the profile (`agenda.json`, written whole by main/agenda.ts). The file has a version; a
// newer one is kept aside, never written over. To-dos: a title and a day (or none), done or not; events: a title, a
// day, and a time or the whole day. What is read back is checked field by field, as every kept file is. Pure.

import type { AgendaEvent, AgendaList, Todo } from './eventkit.ts';
import { dayOf, dayStart } from './agenda.ts';

export const OWN_VERSION = 1;
/** The one list and the one calendar of Mozel's own. */
export const OWN_LIST: AgendaList = { id: 'mozel', title: 'Mozel' };
export const OWN_LIMITS = { todos: 1000, events: 2000, title: 300 } as const;
/** How long a completed to-do is kept in the file (the widget shows the last day's). */
export const OWN_DONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** How long an event of a time of day lasts (the widget asks only for its start). */
export const OWN_EVENT_MINUTES = 60;

export interface OwnTodo {
  id: string;
  title: string;
  /** A day ("2026-11-22"), or null. */
  due: string | null;
  done: boolean;
  doneAt: string | null;
  createdAt: string;
}
export interface OwnEvent {
  id: string;
  title: string;
  day: string;
  /** "09:30", or null for the whole day. */
  time: string | null;
  createdAt: string;
}
export interface OwnAgenda {
  version: typeof OWN_VERSION;
  todos: OwnTodo[];
  events: OwnEvent[];
}

const ID = /^[a-z0-9-]{1,64}$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function emptyOwn(): OwnAgenda {
  return { version: OWN_VERSION, todos: [], events: [] };
}

/** A title as it is kept: one line, its spaces made one, at most 300 characters; null when nothing is left. */
export function ownTitle(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text === '' ? null : text.slice(0, OWN_LIMITS.title);
}
/** A day that is on the calendar ("2026-11-22"; not the 31st of November, which a Date would roll into December). */
export const isOwnDay = (value: unknown): value is string => typeof value === 'string' && DAY.test(value) && dayOf(dayStart(value)) === value;
export const isOwnTime = (value: unknown): value is string => typeof value === 'string' && TIME.test(value);
const isIso = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

/**
 * The file read back: its version, then each to-do and event field by field (one that does not fit is left out). Null
 * for a file of a newer version or one that is not this file at all: it is kept aside, not written over.
 */
export function ownFromRecord(raw: unknown): OwnAgenda | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r['version'] !== OWN_VERSION || !Array.isArray(r['todos']) || !Array.isArray(r['events'])) return null;
  const todos: OwnTodo[] = [];
  for (const one of r['todos'].slice(0, OWN_LIMITS.todos)) {
    const t = one && typeof one === 'object' ? (one as Record<string, unknown>) : null;
    const title = typeof t?.['title'] === 'string' ? ownTitle(t['title']) : null;
    if (!t || typeof t['id'] !== 'string' || !ID.test(t['id']) || title === null || typeof t['done'] !== 'boolean' || !isIso(t['createdAt'])) continue;
    const due = t['due'] === null ? null : isOwnDay(t['due']) ? t['due'] : undefined;
    const doneAt = t['doneAt'] === null ? null : isIso(t['doneAt']) ? t['doneAt'] : undefined;
    if (due === undefined || doneAt === undefined || todos.some((other) => other.id === t['id'])) continue;
    todos.push({ id: t['id'], title, due, done: t['done'], doneAt: t['done'] ? doneAt : null, createdAt: t['createdAt'] });
  }
  const events: OwnEvent[] = [];
  for (const one of r['events'].slice(0, OWN_LIMITS.events)) {
    const e = one && typeof one === 'object' ? (one as Record<string, unknown>) : null;
    const title = typeof e?.['title'] === 'string' ? ownTitle(e['title']) : null;
    if (!e || typeof e['id'] !== 'string' || !ID.test(e['id']) || title === null || !isOwnDay(e['day']) || !(e['time'] === null || isOwnTime(e['time'])) || !isIso(e['createdAt'])) continue;
    if (events.some((other) => other.id === e['id'])) continue;
    events.push({ id: e['id'], title, day: e['day'], time: e['time'], createdAt: e['createdAt'] });
  }
  return { version: OWN_VERSION, todos, events };
}

/** The file as it is written: completed to-dos older than 30 days and events that ended more than 30 days ago go. */
export function ownToRecord(state: OwnAgenda, now: number): OwnAgenda {
  const since = now - OWN_DONE_KEPT_MS;
  return {
    version: OWN_VERSION,
    todos: state.todos.filter((one) => !one.done || one.doneAt === null || Date.parse(one.doneAt) >= since),
    events: state.events.filter((one) => dayStart(one.day) + 86_400_000 >= since),
  };
}

export function addOwnTodo(state: OwnAgenda, input: { title: string; due: string | null }, id: string, now: number): OwnAgenda {
  const title = ownTitle(input.title);
  if (title === null) throw new Error('A to-do needs words');
  if (input.due !== null && !isOwnDay(input.due)) throw new Error('A to-do is due on a day');
  if (state.todos.length >= OWN_LIMITS.todos) throw new Error(`Mozel keeps ${OWN_LIMITS.todos} to-dos at most`);
  return { ...state, todos: [...state.todos, { id, title, due: input.due, done: false, doneAt: null, createdAt: new Date(now).toISOString() }] };
}

export function setOwnDone(state: OwnAgenda, id: string, done: boolean, now: number): { state: OwnAgenda; title: string } {
  const at = state.todos.findIndex((one) => one.id === id);
  const todo = state.todos[at];
  if (!todo) throw new Error('That to-do is gone');
  const todos = [...state.todos];
  todos[at] = { ...todo, done, doneAt: done ? new Date(now).toISOString() : null };
  return { state: { ...state, todos }, title: todo.title };
}

/** A to-do renamed (its menu, or a double-click on its title). */
export function renameOwnTodo(state: OwnAgenda, id: string, raw: string): { state: OwnAgenda; title: string } {
  const at = state.todos.findIndex((one) => one.id === id);
  const todo = state.todos[at];
  if (!todo) throw new Error('That to-do is gone');
  const title = ownTitle(raw);
  if (title === null) throw new Error('A to-do needs words');
  const todos = [...state.todos];
  todos[at] = { ...todo, title };
  return { state: { ...state, todos }, title };
}

/** A to-do given another day, or none (its menu: Today, Tomorrow, Next Week, No Date). */
export function setOwnDue(state: OwnAgenda, id: string, due: string | null): { state: OwnAgenda; title: string } {
  const at = state.todos.findIndex((one) => one.id === id);
  const todo = state.todos[at];
  if (!todo) throw new Error('That to-do is gone');
  if (due !== null && !isOwnDay(due)) throw new Error('A to-do is due on a day');
  const todos = [...state.todos];
  todos[at] = { ...todo, due };
  return { state: { ...state, todos }, title: todo.title };
}

export function deleteOwnTodo(state: OwnAgenda, id: string): { state: OwnAgenda; title: string } {
  const todo = state.todos.find((one) => one.id === id);
  if (!todo) throw new Error('That to-do is gone');
  return { state: { ...state, todos: state.todos.filter((one) => one.id !== id) }, title: todo.title };
}

export function addOwnEvent(state: OwnAgenda, input: { title: string; day: string; time: string | null }, id: string, now: number): OwnAgenda {
  const title = ownTitle(input.title);
  if (title === null) throw new Error('An event needs a title');
  if (!isOwnDay(input.day)) throw new Error('An event is on a day');
  if (input.time !== null && !isOwnTime(input.time)) throw new Error('A time of day, as 09:30');
  if (state.events.length >= OWN_LIMITS.events) throw new Error(`Mozel keeps ${OWN_LIMITS.events} events at most`);
  return { ...state, events: [...state.events, { id, title, day: input.day, time: input.time, createdAt: new Date(now).toISOString() }] };
}

export function deleteOwnEvent(state: OwnAgenda, id: string): { state: OwnAgenda; title: string } {
  const event = state.events.find((one) => one.id === id);
  if (!event) throw new Error('That event is gone');
  return { state: { ...state, events: state.events.filter((one) => one.id !== id) }, title: event.title };
}

/** The own to-dos as the widget's rows read them (the same shape as the Mac's reminders). */
export function ownTodos(state: OwnAgenda): Todo[] {
  return state.todos.map((one) => ({ id: one.id, title: one.title, list: OWN_LIST.id, due: one.due, done: one.done, doneAt: one.doneAt }));
}

/** The own events as the agenda reads them: a time of day lasts an hour, the whole day from midnight to midnight. */
export function ownEvents(state: OwnAgenda): AgendaEvent[] {
  return state.events.map((one) => {
    const day = dayStart(one.day);
    const [h, m] = (one.time ?? '00:00').split(':').map(Number) as [number, number];
    const d = new Date(day);
    const start = one.time === null ? day : new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
    const end = one.time === null ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() : start + OWN_EVENT_MINUTES * 60_000;
    return { id: one.id, title: one.title, calendar: OWN_LIST.id, start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: one.time === null };
  });
}
