// Mozel's own to-do list and calendar for platforms other than the Mac (shared/own-agenda.ts, main/agenda.ts): the file
// read back field by field, a newer version kept aside, every change checked, completed to-dos and past events let go
// after 30 days, events as the agenda reads them; the store in main written whole, one change after another, and there
// for the next Mozel that opens the profile.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Agenda, keyOf } from '../src/main/agenda.ts';
import { addOwnEvent, addOwnTodo, deleteOwnEvent, deleteOwnTodo, emptyOwn, ownEvents, ownFromRecord, ownTitle, ownTodos, ownToRecord, renameOwnTodo, setOwnDone, setOwnDue } from '../src/shared/own-agenda.ts';
import { BUILT_IN, type WidgetSpec } from '../src/shared/widgets.ts';

const NOW = new Date(2026, 10, 22, 9, 5).getTime();
const spec = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((one) => one.id === id)!);

test('a title is one line of words, at most 300 characters; nothing is no title', () => {
  assert.equal(ownTitle('  Pay\nthe\t rent '), 'Pay the rent');
  assert.equal(ownTitle(' \n '), null);
  assert.equal(ownTitle('x'.repeat(400))!.length, 300);
});

test('changes: add, tick, untick and delete a to-do; add and delete an event; what does not fit is refused', () => {
  let state = addOwnTodo(emptyOwn(), { title: 'Pay the rent', due: '2026-11-22' }, 't1', NOW);
  state = addOwnTodo(state, { title: 'Someday', due: null }, 't2', NOW);
  assert.throws(() => addOwnTodo(state, { title: '  ', due: null }, 't3', NOW), /needs words/);
  assert.throws(() => addOwnTodo(state, { title: 'x', due: '22/11/2026' }, 't3', NOW), /due on a day/);
  const ticked = setOwnDone(state, 't1', true, NOW);
  assert.equal(ticked.title, 'Pay the rent');
  assert.deepEqual(ticked.state.todos[0], { id: 't1', title: 'Pay the rent', due: '2026-11-22', done: true, doneAt: new Date(NOW).toISOString(), createdAt: new Date(NOW).toISOString() });
  assert.equal(setOwnDone(ticked.state, 't1', false, NOW).state.todos[0]!.doneAt, null);
  assert.throws(() => setOwnDone(state, 'gone', true, NOW), /gone/);
  assert.deepEqual(deleteOwnTodo(ticked.state, 't2').state.todos.map((one) => one.id), ['t1']);
  // Renamed in place, or given another day (or none) from its menu.
  const renamed = renameOwnTodo(state, 't2', '  Someday,\n soon ');
  assert.equal(renamed.title, 'Someday, soon');
  assert.equal(renamed.state.todos[1]!.title, 'Someday, soon');
  assert.throws(() => renameOwnTodo(state, 't2', ' '), /needs words/);
  assert.equal(setOwnDue(state, 't2', '2026-11-29').state.todos[1]!.due, '2026-11-29');
  assert.equal(setOwnDue(state, 't1', null).state.todos[0]!.due, null);
  assert.throws(() => setOwnDue(state, 't1', '2026-02-30'), /due on a day/);
  assert.throws(() => setOwnDue(state, 'gone', null), /gone/);
  let events = addOwnEvent(emptyOwn(), { title: 'Dentist', day: '2026-11-23', time: '10:30' }, 'e1', NOW);
  events = addOwnEvent(events, { title: 'Holiday', day: '2026-11-22', time: null }, 'e2', NOW);
  assert.throws(() => addOwnEvent(events, { title: 'x', day: '2026-11-31', time: null }, 'e3', NOW), /on a day/);
  assert.throws(() => addOwnEvent(events, { title: 'x', day: '2026-11-22', time: '25:00' }, 'e3', NOW), /time of day/);
  assert.deepEqual(deleteOwnEvent(events, 'e2').state.events.map((one) => one.id), ['e1']);
});

test('events as the agenda reads them: a time of day for an hour, the whole day midnight to midnight', () => {
  let state = addOwnEvent(emptyOwn(), { title: 'Dentist', day: '2026-11-23', time: '10:30' }, 'e1', NOW);
  state = addOwnEvent(state, { title: 'Holiday', day: '2026-11-22', time: null }, 'e2', NOW);
  assert.deepEqual(ownEvents(state), [
    { id: 'e1', title: 'Dentist', calendar: 'mozel', start: new Date(2026, 10, 23, 10, 30).toISOString(), end: new Date(2026, 10, 23, 11, 30).toISOString(), allDay: false },
    { id: 'e2', title: 'Holiday', calendar: 'mozel', start: new Date(2026, 10, 22).toISOString(), end: new Date(2026, 10, 23).toISOString(), allDay: true },
  ]);
  assert.deepEqual(ownTodos(addOwnTodo(emptyOwn(), { title: 'a', due: null }, 't', NOW)), [{ id: 't', title: 'a', list: 'mozel', due: null, done: false, doneAt: null }]);
});

test('read back field by field: a row that does not fit is left out; another version, or another file, is not read', () => {
  const good = { id: 't1', title: 'Pay', due: '2026-11-22', done: false, doneAt: null, createdAt: '2026-11-22T00:00:00.000Z' };
  const read = ownFromRecord({
    version: 1,
    todos: [good, { ...good }, { ...good, id: 'T 2' }, { ...good, id: 't3', due: 'today' }, { ...good, id: 't4', done: 'no' }, { ...good, id: 't5', title: '\n' }, { ...good, id: 't6', done: true, doneAt: 'never' }],
    events: [{ id: 'e1', title: 'Dentist', day: '2026-11-23', time: '10:30', createdAt: '2026-11-22T00:00:00.000Z' }, { id: 'e2', title: 'Bad', day: '2026-11-23', time: '7pm', createdAt: '2026-11-22T00:00:00.000Z' }],
  });
  assert.deepEqual(read?.todos.map((one) => one.id), ['t1']);
  assert.deepEqual(read?.events.map((one) => one.id), ['e1']);
  assert.equal(ownFromRecord({ version: 2, todos: [], events: [] }), null);
  assert.equal(ownFromRecord({ todos: [], events: [] }), null);
  assert.equal(ownFromRecord([]), null);
});

test('what is written: completed to-dos and events past 30 days are let go', () => {
  const old = NOW - 31 * 86_400_000;
  const state = { version: 1 as const, todos: [{ id: 'a', title: 'a', due: null, done: true, doneAt: new Date(old).toISOString(), createdAt: '' }, { id: 'b', title: 'b', due: null, done: true, doneAt: new Date(NOW).toISOString(), createdAt: '' }, { id: 'c', title: 'c', due: '2026-01-01', done: false, doneAt: null, createdAt: '' }], events: [{ id: 'e', title: 'e', day: '2026-10-01', time: null, createdAt: '' }, { id: 'f', title: 'f', day: '2026-11-01', time: null, createdAt: '' }] };
  const kept = ownToRecord(state, NOW);
  assert.deepEqual(kept.todos.map((one) => one.id), ['b', 'c']);
  assert.deepEqual(kept.events.map((one) => one.id), ['f']);
});

test('a row’s key read back: what it names, and nothing that is not a key', () => {
  assert.deepEqual(keyOf('r:ABC-1'), { kind: 'r', id: 'ABC-1' });
  assert.deepEqual(keyOf('oe:e1|2026-11-23T01:30:00.000Z'), { kind: 'oe', id: 'e1' });
  assert.equal(keyOf('x:1'), null);
  assert.equal(keyOf('r:'), null);
});

test('the store in main: written whole with its version, one change after another, read by the next Mozel; a file of a newer one kept aside', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-own-agenda-'));
  const file = path.join(dir, 'agenda.json');
  const make = () => new Agenda({ backend: 'own', helper: null, ownFile: file, automations: () => [{ id: 'a1', title: 'Triage', next: NOW + 30 * 60_000 }], openUrl: () => Promise.reject(new Error('nothing is opened')), now: () => NOW });
  const first = make();
  const todos = spec('w-todos');
  const calendar = spec('w-calendar');
  // Three at once: each lands, none is lost.
  const said = await Promise.all([first.act(todos, { kind: 'add-todo', title: 'One', due: '2026-11-22' }), first.act(todos, { kind: 'add-todo', title: 'Two', due: null }), first.act(calendar, { kind: 'add-event', title: 'Dentist', day: '2026-11-23', time: '10:30' })]);
  assert.deepEqual(said.map((one) => one.what), ['Mozel’s list · added “One”, due today', 'Mozel’s list · added “Two”, no date', 'Mozel’s calendar · added “Dentist”, 2026-11-23 at 10:30']);
  const rows = await first.todos({ id: 'todos', kind: 'todos', lists: [] });
  assert.deepEqual(rows.map((row) => row['title']), ['One', 'Two']);
  assert.equal((await first.act(todos, { kind: 'done', key: String(rows[0]!['key']), done: true })).what, 'Mozel’s list · completed “One”');
  assert.equal((await first.act(todos, { kind: 'rename', key: String(rows[1]!['key']), title: 'Two, renamed' })).what, 'Mozel’s list · renamed “Two, renamed”');
  assert.equal((await first.act(todos, { kind: 'due', key: String(rows[1]!['key']), due: '2026-11-23' })).what, 'Mozel’s list · “Two, renamed” due tomorrow');
  assert.equal((await first.act(todos, { kind: 'due', key: String(rows[1]!['key']), due: null })).what, 'Mozel’s list · “Two, renamed” no date');
  await assert.rejects(first.openTodo(String(rows[1]!['key'])), /opens nowhere/);
  await assert.rejects(first.act(todos, { kind: 'done', key: 'r:something', done: true }), /not a to-do of this widget/);
  await assert.rejects(first.act(calendar, { kind: 'add-todo', title: 'x', due: null }), /no to-dos/);
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { version: number; todos: Array<{ title: string; done: boolean }>; events: unknown[] };
  assert.equal(kept.version, 1);
  assert.deepEqual(kept.todos.map((one) => [one.title, one.done]), [['One', true], ['Two, renamed', false]]);
  assert.equal(kept.events.length, 1);
  // The next Mozel (a restart) reads the same, with the automation's run in the agenda.
  const second = make();
  assert.deepEqual((await second.todos({ id: 'todos', kind: 'todos', lists: [] })).map((row) => [row['title'], row['done']]), [['Two, renamed', false], ['One', true]]);
  assert.deepEqual((await second.agenda({ id: 'cal', kind: 'calendar', calendars: [], days: 2, automations: true })).map((row) => row['title']), ['Triage', 'Dentist']);
  assert.deepEqual(second.choices(), { backend: 'own', lists: [{ id: 'mozel', title: 'Mozel' }], calendars: [{ id: 'mozel', title: 'Mozel' }] });
  await assert.rejects(second.openEvent(`oe:x|${new Date(NOW).toISOString()}`), /opens nowhere/);
  // A file of a newer Mozel is not read nor written over: kept aside, and the store begins empty.
  writeFileSync(file, JSON.stringify({ version: 2, todos: [{ id: 'x' }], events: [] }));
  const third = make();
  assert.deepEqual(await third.todos({ id: 'todos', kind: 'todos', lists: [] }), []);
  assert.ok(readdirSync(dir).some((name) => name.startsWith('agenda.json.unread-')));
});
