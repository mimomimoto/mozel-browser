// The to-do and calendar widgets' rows (shared/agenda.ts): overdue and today's to-dos first, then the rest by date,
// then those with no date, then the ones completed in the last day; the agenda from the start of today, time first,
// all-day events first in a day, today's that have ended kept (the face dims them), one row for the same event in two
// calendars, the automations' next runs in the window; what is on now and what comes next; days counted by the
// calendar, not by 24 hours.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agendaNow, agendaRows, dayAfter, dayOf, dueWhen, todoCounts, todoRows, untilWords, whenOf } from '../src/shared/agenda.ts';
import type { AgendaEvent, Todo } from '../src/shared/eventkit.ts';

const NOW = new Date(2026, 10, 22, 9, 5).getTime();
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 10, day, hour, minute).toISOString();
const todo = (id: string, due: string | null, extra: Partial<Todo> = {}): Todo => ({ id, title: id, list: 'L1', due, done: false, doneAt: null, ...extra });

test('a due date stands against now: a day before today or a moment past is overdue; today; later; none', () => {
  assert.equal(dueWhen('2026-11-21', NOW), 'overdue');
  assert.equal(dueWhen('2026-11-22', NOW), 'today');
  assert.equal(dueWhen(at(22, 8), NOW), 'overdue');
  assert.equal(dueWhen(at(22, 17), NOW), 'today');
  assert.equal(dueWhen(at(23, 0, 30), NOW), 'later');
  assert.equal(dueWhen('2026-11-23', NOW), 'later');
  assert.equal(dueWhen(null, NOW), 'none');
  assert.equal(dueWhen('nonsense', NOW), 'none');
  // A day's string is its local midnight, not UTC's.
  assert.equal(whenOf('2026-11-22'), new Date(2026, 10, 22).getTime());
});

test('to-dos in the order the widget shows them; a row names its list only when more than one is shown', () => {
  const rows = todoRows(
    [
      todo('later', '2026-11-25'),
      todo('none', null),
      todo('today-timed', at(22, 17)),
      todo('done-old', '2026-11-20', { done: true, doneAt: at(20, 9) }),
      todo('overdue-old', '2026-11-19'),
      todo('done-new', null, { done: true, doneAt: at(22, 8) }),
      todo('today', '2026-11-22', { list: 'L2' }),
      todo('overdue', at(22, 7)),
      todo('done-older', null, { done: true, doneAt: at(21, 20) }),
    ],
    [{ id: 'L1', title: 'Personal' }, { id: 'L2', title: 'Work', color: '#ff9500' }],
    NOW,
    false,
    2,
  );
  assert.deepEqual(rows.map((row) => row['title']), ['overdue-old', 'overdue', 'today', 'today-timed', 'later', 'none', 'done-new', 'done-older']);
  // Its list's colour (a dot beside it) when the list has one.
  assert.deepEqual(rows[2], { key: 'r:today', title: 'today', subtitle: 'Work', color: '#ff9500', time: '2026-11-22', allDay: true, done: false });
  assert.deepEqual(rows[3], { key: 'r:today-timed', title: 'today-timed', subtitle: 'Personal', time: at(22, 17), allDay: false, done: false });
  assert.deepEqual(rows[5], { key: 'r:none', title: 'none', subtitle: 'Personal', done: false });
  // One list shown: no list names; Mozel's own: its keys and `own`.
  const own = todoRows([todo('a', null)], [{ id: 'L1', title: 'Mozel' }], NOW, true, 1);
  assert.deepEqual(own, [{ key: 'o:a', title: 'a', done: false, own: true }]);
});

test('the counts a sentence is made of', () => {
  const items = [{ time: '2026-11-21' }, { time: '2026-11-22' }, { time: at(22, 18) }, { time: '2026-11-24' }, {}, { time: '2026-11-22', done: true }];
  assert.deepEqual(todoCounts(items, NOW), { overdue: 1, today: 2, later: 1, none: 1, done: 1 });
});

test('the agenda: from the start of today for its days, time first, all-day first, today’s that have ended kept, automations in the window', () => {
  const events: AgendaEvent[] = [
    { id: 'yesterday', title: 'Dinner', calendar: 'C1', start: at(21, 19), end: at(21, 21), allDay: false },
    { id: 'ended', title: 'Breakfast', calendar: 'C1', start: at(22, 7), end: at(22, 8), allDay: false },
    { id: 'now', title: 'Standup', calendar: 'C2', start: at(22, 9), end: at(22, 9, 30), allDay: false },
    { id: 'next', title: 'Review', calendar: 'C2', start: at(22, 9, 30), end: at(22, 10), allDay: false },
    { id: 'holiday', title: 'Holiday', calendar: 'C1', start: new Date(2026, 10, 22).toISOString(), end: new Date(2026, 10, 23).toISOString(), allDay: true },
    { id: 'tomorrow', title: 'Dentist', calendar: 'C1', start: at(23, 10, 30), end: at(23, 11), allDay: false },
    { id: 'tomorrow-all', title: 'Trip', calendar: 'C1', start: new Date(2026, 10, 23).toISOString(), end: new Date(2026, 10, 24).toISOString(), allDay: true },
    { id: 'beyond', title: 'Later', calendar: 'C1', start: at(24, 9), end: at(24, 10), allDay: false },
    { id: 'over-night', title: 'Night shift', calendar: 'C1', start: at(21, 22), end: at(22, 9, 30), allDay: false },
  ];
  const rows = agendaRows(events, [{ id: 'C1', title: 'Home' }, { id: 'C2', title: 'Work', color: '#ffcc00' }], [{ id: 'a1', title: 'Triage', next: new Date(2026, 10, 22, 12).getTime() }, { id: 'a2', title: 'Weekly', next: new Date(2026, 10, 28).getTime() }, { id: 'a3', title: 'Gone', next: NOW - 60_000 }], NOW, 2, false);
  assert.deepEqual(rows.map((row) => row['title']), ['Holiday', 'Night shift', 'Breakfast', 'Standup', 'Review', 'Triage', 'Trip', 'Dentist']);
  // Its calendar's name (never printed in a row) and colour.
  assert.deepEqual(rows[3], { key: `e:now|${at(22, 9)}`, title: 'Standup', subtitle: 'Work', color: '#ffcc00', time: at(22, 9), end: at(22, 9, 30), allDay: false, sign: 'event' });
  assert.deepEqual(rows[5], { key: 'a:a1', title: 'Triage', time: new Date(2026, 10, 22, 12).toISOString(), allDay: false, sign: 'automation' });
  // One day only: tomorrow is out.
  assert.deepEqual(agendaRows(events, [], [], NOW, 1, true).map((row) => row['key']), [`oe:holiday|${new Date(2026, 10, 22).toISOString()}`, `oe:over-night|${at(21, 22)}`, `oe:ended|${at(22, 7)}`, `oe:now|${at(22, 9)}`, `oe:next|${at(22, 9, 30)}`]);
});

test('the same event in two calendars is one row naming both; its place and its https address are kept', () => {
  const day = (d: number): string => new Date(2026, 10, d).toISOString();
  const events: AgendaEvent[] = [
    { id: 'h1', title: 'Labor Thanksgiving Day', calendar: 'C-HOL1', start: day(23), end: day(24), allDay: true },
    { id: 'h2', title: 'Labor Thanksgiving Day', calendar: 'C-HOL2', start: day(23), end: day(24), allDay: true },
    { id: 'm1', title: 'Review', calendar: 'C-MAIL', start: at(22, 21), end: at(22, 22), allDay: false, location: 'Room 4F-2' },
    { id: 'm2', title: 'Review', calendar: 'C-WORK', start: at(22, 21), end: at(22, 22), allDay: false, url: 'https://meet.example.com/abc' },
    // The same title at another time is another event.
    { id: 'm3', title: 'Review', calendar: 'C-WORK', start: at(22, 23), end: at(22, 23, 30), allDay: false },
  ];
  const calendars = [{ id: 'C-HOL1', title: 'Holidays in Japan', color: '#cc73e1' }, { id: 'C-HOL2', title: 'Japan Holidays' }, { id: 'C-MAIL', title: 'someone@example.com' }, { id: 'C-WORK', title: 'Work' }];
  const rows = agendaRows(events, calendars, [], NOW, 7, false);
  assert.deepEqual(rows.map((row) => [row['title'], row['subtitle']]), [['Review', 'someone@example.com, Work'], ['Review', 'Work'], ['Labor Thanksgiving Day', 'Holidays in Japan, Japan Holidays']]);
  assert.equal(rows[0]!['key'], `e:m1|${at(22, 21)}`);
  assert.equal(rows[0]!['place'], 'Room 4F-2');
  assert.equal(rows[0]!['link'], 'https://meet.example.com/abc');
  assert.equal(rows[2]!['color'], '#cc73e1');
});

test('now and next: events that have begun and not ended (not all-day ones); the next start, an automation’s too, and the minutes until it', () => {
  const items = [
    { key: 'h', title: 'Holiday', time: new Date(2026, 10, 22).toISOString(), end: new Date(2026, 10, 23).toISOString(), allDay: true, sign: 'event' as const },
    { key: 's', title: 'Standup', time: at(22, 9), end: at(22, 9, 30), allDay: false, sign: 'event' as const },
    { key: 'a', title: 'Triage', time: at(22, 9, 30), allDay: false, sign: 'automation' as const },
    { key: 'r', title: 'Review', time: at(22, 9, 45), end: at(22, 10), allDay: false, sign: 'event' as const },
  ];
  const { current, next, minutes } = agendaNow(items, NOW);
  assert.deepEqual(current.map((one) => one.key), ['s']);
  assert.equal(next?.key, 'a');
  assert.equal(minutes, 25);
  assert.deepEqual(agendaNow([], NOW), { current: [], next: null, minutes: null });
  // Seconds before a start still say a minute.
  assert.equal(agendaNow([{ key: 'x', title: 'x', time: new Date(NOW + 10_000).toISOString(), sign: 'event' }], NOW).minutes, 1);
});

test('how long until: minutes, then hours and minutes, then hours', () => {
  assert.deepEqual([1, 25, 59, 60, 70, 125, 180, 200].map(untilWords), ['in 1 min', 'in 25 min', 'in 59 min', 'in 1 h', 'in 1 h 10 min', 'in 2 h 5 min', 'in 3 h', 'in 3 h']);
});

test('days are the calendar’s: a day after is midnight to midnight across a change of the clock', () => {
  assert.equal(dayOf(NOW), '2026-11-22');
  assert.equal(dayOf(dayAfter(NOW, 1)), '2026-11-23');
  // (Europe and the US change their clocks in March and November; whatever zone this runs in, the day is whole.)
  const march = new Date(2026, 2, 28, 12).getTime();
  assert.equal(dayOf(dayAfter(march, 1)), '2026-03-29');
  assert.equal(new Date(dayAfter(march, 1)).getHours(), 0);
});
