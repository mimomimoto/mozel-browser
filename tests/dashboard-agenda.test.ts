// The to-do and calendar widgets in main (main/dashboard.ts, main/agenda.ts): a read macOS refuses shows where it
// stands and is not read again by the timer; macOS is asked only by a press, and every widget of that service is read
// again; a change is made only for a row the widget shows, logged in the Activity, and a failure is said in one line;
// through the helper, each answer is checked and a refusal becomes where macOS stands; the helper is started by its
// path, answers one line, and one that says nothing or too much is let go.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Agenda, runHelper } from '../src/main/agenda.ts';
import { Dashboard, type ReadOutcome } from '../src/main/dashboard.ts';
import type { AgendaAction } from '../src/shared/agenda.ts';
import { AccessRefused, type HelperRequest } from '../src/shared/eventkit.ts';
import { BUILT_IN, type DashboardView, type WidgetSpec } from '../src/shared/widgets.ts';

const NOW = new Date(2026, 10, 22, 9, 5).getTime();
/** The timers the dashboard set, fired by hand (its clock stands still). */
const pending: Array<() => void> = [];
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    for (const fn of pending.splice(0)) fn();
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const pick = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((one) => one.id === id)!);

function board(access: { reminders: string | null }, failWith: string | null = null) {
  const files = new Map<string, string>();
  files.set('/p/dashboard.json', JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['w-todos', 'w-calendar', 'launcher'], widgets: [pick('w-todos'), pick('w-calendar')], blocks: [] } }));
  const reads: string[] = [];
  const asked: string[] = [];
  const acted: AgendaAction[] = [];
  const views: DashboardView[] = [];
  let ids = 0;
  const dashboard = new Dashboard({
    file: '/p/dashboard.json',
    cacheFile: '/p/dashboard-cache.json',
    read: (source): Promise<ReadOutcome> => {
      reads.push(source.kind);
      if (source.kind === 'todos' && access.reminders) return Promise.reject(new AccessRefused('reminders', access.reminders as 'denied'));
      const items = source.kind === 'todos' ? [{ key: 'r:R1', title: 'Call the bank', time: '2026-11-22', allDay: true, done: false }] : [{ key: 'e:E1|2026-11-22T00:30:00.000Z', title: 'Standup', time: '2026-11-22T00:30:00.000Z', end: '2026-11-22T01:00:00.000Z', allDay: false, sign: 'event' }];
      return Promise.resolve({ read: { rows: items } });
    },
    projects: () => [],
    allProjects: () => [],
    changed: (view) => views.push(view),
    now: () => NOW,
    timers: { set: (fn) => (pending.push(fn), ++ids), clear: () => undefined },
    io: { read: (file) => Promise.resolve(files.get(file) ?? null), write: (file, text) => (files.set(file, text), Promise.resolve()), writeSync: (file, text) => void files.set(file, text), moveAside: () => Promise.resolve() },
    agenda: {
      act: (_spec, action) => {
        acted.push(action);
        return failWith ? Promise.reject(new Error(failWith)) : Promise.resolve({ what: `Reminders · ${action.kind}` });
      },
      request: (service) => {
        asked.push(service);
        access.reminders = null;
        return Promise.resolve('full');
      },
      openEvent: () => Promise.resolve(),
      openPrivacy: () => Promise.resolve(),
      choices: () => ({ backend: 'eventkit', lists: [{ id: 'L1', title: 'Personal' }], calendars: [] }),
    },
  });
  return { dashboard, reads, asked, acted, views, files };
}

test('a read macOS refuses: its face says where macOS stands, the timer does not read it again, a press asks and every widget of it reads', async () => {
  const h = board({ reminders: 'not-determined' });
  await h.dashboard.load();
  h.dashboard.start();
  // Nothing is read until a window shows the board (in sight only): no question at start-up, no helper started.
  await settle();
  assert.deepEqual(h.reads, []);
  h.dashboard.setVisible('w1', true);
  await settle();
  assert.deepEqual(h.reads.sort(), ['calendar', 'todos']);
  const view = h.dashboard.view();
  assert.deepEqual(view.states['w-todos']!.access, { service: 'reminders', status: 'not-determined' });
  assert.equal(view.states['w-todos']!.data, null);
  assert.equal(view.states['w-calendar']!.access, null);
  assert.deepEqual(view.agenda, { backend: 'eventkit', lists: [{ id: 'L1', title: 'Personal' }], calendars: [] });
  assert.deepEqual(h.asked, []);
  // Not read again by the timer while macOS has not allowed it (the board's opening, or a press, reads it).
  await settle();
  assert.equal(h.reads.filter((one) => one === 'todos').length, 1);
  // A change cannot be pressed for a row the widget does not show; macOS is asked only through requestAccess.
  await assert.rejects(h.dashboard.act('w-todos', { kind: 'done', key: 'r:R1', done: true }), /not on the widget/);
  await assert.rejects(h.dashboard.requestAccess('w-calendar'), /nothing to ask/);
  // Two presses while macOS's question is up ask it once.
  await Promise.all([h.dashboard.requestAccess('w-todos'), h.dashboard.requestAccess('w-todos')]);
  await settle();
  assert.deepEqual(h.asked, ['reminders']);
  const after = h.dashboard.view();
  assert.equal(after.states['w-todos']!.access, null);
  assert.equal(after.states['w-todos']!.data?.shape, 'items');
});

test('a change: only for a row the widget shows, logged in the Activity, the row changed at once, read again; a failure in one line', async () => {
  const h = board({ reminders: null });
  await h.dashboard.load();
  h.dashboard.start();
  h.dashboard.setVisible('w1', true);
  await settle();
  const before = h.reads.length;
  await h.dashboard.act('w-todos', { kind: 'done', key: 'r:R1', done: true });
  await settle();
  assert.deepEqual(h.acted, [{ kind: 'done', key: 'r:R1', done: true }]);
  // The row was drawn ticked before it was read again.
  assert.ok(h.views.some((one) => one.states['w-todos']!.data?.shape === 'items' && one.states['w-todos']!.data.items[0]!.done === true));
  assert.ok(h.reads.length > before);
  const entry = h.dashboard.activityLog()[0]!;
  assert.deepEqual([entry.kind, entry.what, entry.ok, entry.widgetId], ['write', 'Reminders · done', true, 'w-todos']);
  await h.dashboard.act('w-todos', { kind: 'add-todo', title: 'Buy stamps', due: '2026-11-22' });
  assert.equal(h.dashboard.activityLog()[0]!.what, 'Reminders · add-todo');
  await assert.rejects(h.dashboard.act('w-todos', { kind: 'delete', key: 'r:R9' }), /not on the widget/);
  // Renamed and given another day: drawn so at once, before the read that follows.
  const seen = h.views.length;
  await h.dashboard.act('w-todos', { kind: 'rename', key: 'r:R1', title: '  Call the bank\n today ' });
  await h.dashboard.act('w-todos', { kind: 'due', key: 'r:R1', due: '2026-11-29' });
  const drawn = h.views.slice(seen).map((one) => (one.states['w-todos']!.data?.shape === 'items' ? one.states['w-todos']!.data.items[0] : null));
  assert.ok(drawn.some((item) => item?.title === 'Call the bank today'));
  assert.ok(drawn.some((item) => item?.time === '2026-11-29' && item.allDay === true));
  await assert.rejects(h.dashboard.act('w-todos', { kind: 'rename', key: 'r:R9', title: 'x' }), /not on the widget/);
  // What it shows is its spec's (its back's Show row); a calendar's view likewise; another widget has none.
  h.dashboard.setShow('w-todos', 'today');
  h.dashboard.setShow('w-calendar', 'week');
  assert.equal(h.dashboard.view().board.widgets.find((one) => one.id === 'w-todos')!.view.show, 'today');
  assert.equal(h.dashboard.view().board.widgets.find((one) => one.id === 'w-calendar')!.view.show, 'week');
  assert.throws(() => h.dashboard.setShow('w-calendar', 'today'), /one of auto, agenda, day, week/);

  const failing = board({ reminders: null }, 'iCloud is not reachable');
  await failing.dashboard.load();
  failing.dashboard.start();
  failing.dashboard.setVisible('w1', true);
  await settle();
  await failing.dashboard.act('w-todos', { kind: 'done', key: 'r:R1', done: true });
  const state = failing.dashboard.view().states['w-todos']!;
  assert.deepEqual(state.wrote, { says: 'Could not complete it: iCloud is not reachable', at: NOW });
  const failed = failing.dashboard.activityLog()[0]!;
  assert.deepEqual([failed.what, failed.ok, failed.note], ['Not completed “Call the bank”', false, 'iCloud is not reachable']);
  // A to-do widget's lists are chosen on its back: kept in its spec.
  failing.dashboard.setLists('w-todos', ['L1']);
  assert.deepEqual(failing.dashboard.view().board.widgets.find((one) => one.id === 'w-todos')!.sources[0], { id: 'todos', kind: 'todos', lists: ['L1'] });
  assert.throws(() => failing.dashboard.setLists('w-todos', ['no spaces']), /list’s id/);
});

test('through the helper: what it is asked, its answers as rows, a refusal as where macOS stands, a change, Calendar and System Settings', async () => {
  const asked: HelperRequest[] = [];
  const opened: string[] = [];
  let reminders = 'full';
  const answers: Record<string, () => unknown> = {
    reminders: () => (reminders === 'full' ? { v: 1, ok: true, lists: [{ id: 'L1', title: 'Personal' }, { id: 'L2', title: 'Work' }], reminders: [{ id: 'R1', title: 'Call', list: 'L1', due: '2026-11-22', done: false, doneAt: null }, { id: 'R2', title: 'Other', list: 'L2', due: null, done: false, doneAt: null }] } : { v: 1, ok: false, error: { code: reminders, message: 'no' } }),
    events: () => ({ v: 1, ok: true, calendars: [{ id: 'C1', title: 'Work' }], events: [{ id: 'E1', title: 'Standup', calendar: 'C1', start: new Date(NOW + 600_000).toISOString(), end: new Date(NOW + 1_200_000).toISOString(), allDay: false }] }),
    complete: () => ({ v: 1, ok: true, id: 'R1', done: true, title: 'Call' }),
    add: () => ({ v: 1, ok: true, id: 'N1', list: 'L2' }),
    update: () => ({ v: 1, ok: true, id: 'R1', title: 'Call the bank', due: '2026-11-29' }),
    request: () => ({ v: 1, ok: true, service: 'reminders', status: 'full' }),
  };
  const agenda = new Agenda({
    backend: 'eventkit',
    helper: { file: '/nowhere/mozel-eventkit', args: [], env: {} },
    ownFile: '/nowhere/agenda.json',
    automations: () => [],
    openUrl: (url) => (opened.push(url), Promise.resolve()),
    now: () => NOW,
    run: (request) => {
      asked.push(request);
      return Promise.resolve(JSON.stringify(answers[request.op]!()));
    },
  });
  const rows = await agenda.todos({ id: 'todos', kind: 'todos', lists: ['L1'] });
  assert.deepEqual(asked[0], { v: 1, op: 'reminders', lists: ['L1'], completedSince: new Date(NOW - 86_400_000).toISOString() });
  // What the helper gave beyond the lists asked for is held to them.
  assert.deepEqual(rows.map((row) => row['key']), ['r:R1']);
  assert.deepEqual(agenda.choices().lists.map((one) => one.title), ['Personal', 'Work']);
  const events = await agenda.agenda({ id: 'cal', kind: 'calendar', calendars: [], days: 2, automations: false });
  assert.deepEqual(events.map((row) => row['key']), [`e:E1|${new Date(NOW + 600_000).toISOString()}`]);
  // A week from the start of today, whatever a board saved before says of its days.
  assert.deepEqual(asked[1], { v: 1, op: 'events', from: new Date(2026, 10, 22).toISOString(), to: new Date(2026, 10, 29).toISOString(), calendars: null });
  for (const status of ['not-determined', 'denied', 'restricted']) {
    reminders = status;
    await assert.rejects(agenda.todos({ id: 'todos', kind: 'todos', lists: [] }), (error: unknown) => error instanceof AccessRefused && error.status === status);
  }
  reminders = 'full';
  const todos = pick('w-todos');
  assert.deepEqual(await agenda.act(todos, { kind: 'done', key: 'r:R1', done: true }), { what: 'Reminders · completed “Call”' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'complete', id: 'R1', done: true });
  // Added to the first list the widget shows (none chosen: Reminders' default list).
  await agenda.act({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: ['L2'] }] }, { kind: 'add-todo', title: 'Buy', due: '2026-11-23' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'add', title: 'Buy', due: '2026-11-23', list: 'L2' });
  await assert.rejects(agenda.act(todos, { kind: 'add-todo', title: 'x', due: '2026-02-30' }), /due on a day/);
  // The list chosen beside the field, when the widget shows it; one it does not show goes to the first it shows.
  await agenda.act({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: [] }] }, { kind: 'add-todo', title: 'Milk', due: null, list: 'L2' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'add', title: 'Milk', due: null, list: 'L2' });
  await agenda.act({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: ['L1'] }] }, { kind: 'add-todo', title: 'Eggs', due: null, list: 'L2' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'add', title: 'Eggs', due: null, list: 'L1' });
  // Renamed, or given another day: one `update` each, naming only what changes.
  assert.deepEqual(await agenda.act(todos, { kind: 'rename', key: 'r:R1', title: 'Call the bank' }), { what: 'Reminders · renamed “Call the bank”' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'update', id: 'R1', title: 'Call the bank' });
  assert.deepEqual(await agenda.act(todos, { kind: 'due', key: 'r:R1', due: '2026-11-29' }), { what: 'Reminders · “Call the bank” due 2026-11-29' });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'update', id: 'R1', due: '2026-11-29' });
  await agenda.act(todos, { kind: 'due', key: 'r:R1', due: null });
  assert.deepEqual(asked.at(-1), { v: 1, op: 'update', id: 'R1', due: null });
  await assert.rejects(agenda.act(todos, { kind: 'due', key: 'r:R1', due: 'Friday' }), /due on a day/);
  await assert.rejects(agenda.act(todos, { kind: 'rename', key: 'e:E1|x', title: 'x' }), /not a to-do of this widget/);
  await assert.rejects(agenda.act(todos, { kind: 'done', key: 'o:R1', done: true }), /not a to-do of this widget/);
  await assert.rejects(agenda.act(todos, { kind: 'delete', key: 'r:R1' }), /Only Mozel’s own/);
  await assert.rejects(agenda.act(pick('w-calendar'), { kind: 'add-event', title: 'x', day: '2026-11-23', time: null }), /added in Calendar/);
  assert.equal(await agenda.request('reminders'), 'full');
  await agenda.openEvent('e:E1|2026-11-22T00:00:00.000Z');
  await agenda.openPrivacy('calendars');
  await assert.rejects(agenda.openEvent('a:auto|x'), /opens nowhere/);
  await agenda.openTodo('r:R1');
  await assert.rejects(agenda.openTodo('o:R1'), /opens nowhere/);
  assert.deepEqual(opened, ['ical://ekevent/E1?method=show&options=more', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars', 'x-apple-reminderkit://REMCDReminder/R1']);
  // A helper that is not signed as Mozel is never started.
  const unsigned = new Agenda({ backend: 'eventkit', helper: { file: '/x', args: [], env: {} }, verify: () => Promise.resolve(false), ownFile: '/x', automations: () => [], openUrl: () => Promise.resolve(), run: () => Promise.reject(new Error('started')) });
  await assert.rejects(unsigned.todos({ id: 'todos', kind: 'todos', lists: [] }), /not signed as Mozel/);
  // A build with no helper says so.
  const none = new Agenda({ backend: 'none', noneSays: 'No helper here', helper: null, ownFile: '/x', automations: () => [], openUrl: () => Promise.resolve() });
  await assert.rejects(none.todos({ id: 'todos', kind: 'todos', lists: [] }), /No helper here/);
});

test('the helper as a program: one line in, one line out; one that ends without an answer, or says nothing in time, is let go', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-helper-'));
  const script = (name: string, body: string): string => {
    const file = path.join(dir, name);
    writeFileSync(file, `#!${process.execPath}\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const echo = script('echo.mjs', "let s='';process.stdin.on('data',(c)=>s+=c);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({v:1,ok:true,got:JSON.parse(s),env:Object.keys(process.env).sort()})+'\\nnot read\\n'));");
  const answer = JSON.parse(await runHelper({ file: echo, args: [], env: { MOZEL_FAKE_X: '1' } }, { v: 1, op: 'status' }, 5_000)) as { got: unknown; env: string[] };
  assert.deepEqual(answer.got, { v: 1, op: 'status' });
  // A small fixed environment: none of the user's variables.
  assert.deepEqual(answer.env.filter((name) => !name.startsWith('__CF') && name !== 'MallocNanoZone'), ['MOZEL_FAKE_X', 'PATH']);
  const silent = script('silent.mjs', 'process.exit(3);');
  await assert.rejects(runHelper({ file: silent, args: [], env: {} }, { v: 1, op: 'status' }, 5_000), /ended without an answer \(3\)/);
  const slow = script('slow.mjs', 'setTimeout(() => {}, 60_000);');
  await assert.rejects(runHelper({ file: slow, args: [], env: {} }, { v: 1, op: 'status' }, 300), /did not answer in time/);
  await assert.rejects(runHelper({ file: path.join(dir, 'missing'), args: [], env: {} }, { v: 1, op: 'status' }, 5_000), /could not be started/);
});
