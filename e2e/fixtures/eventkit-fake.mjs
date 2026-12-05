// A stand-in for Mozel's EventKit helper (packaging/eventkit/main.swift) in the end-to-end tests: it speaks the same
// JSON (one request line in, one answer line out) over a state file the test writes (MOZEL_FAKE_EVENTKIT), so that no
// test reaches the Mac's own Reminders or Calendar or brings up macOS's question. Every request it is given is appended
// to `<state>.log` (one JSON line each), so that a test can see what was asked, and when; a change it is asked for is
// written back into the state. `request` answers with the state's `onRequest` status for the service.
//
// State: { status: { reminders, calendars }, onRequest: { reminders, calendars }, lists: [{id,title,account,color,default}],
//          calendars: [...], reminders: [{id,title,list,due,done,doneAt}],
//          events: [{id,title,calendar,start,end,allDay,location,url}], fail?: { complete?, add?, update?: string } }
// (`update` renames a reminder or gives it another day, as the helper does: a time of day it had stays.)
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const file = process.env.MOZEL_FAKE_EVENTKIT;
const say = (answer) => {
  process.stdout.write(`${JSON.stringify({ v: 1, ...answer })}\n`);
};
const fail = (code, message) => say({ ok: false, error: { code, message } });

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  if (!file) return fail('failed', 'MOZEL_FAKE_EVENTKIT names no state');
  let request;
  try {
    request = JSON.parse(input.split('\n')[0]);
  } catch {
    return fail('bad-request', 'Not a JSON object');
  }
  appendFileSync(`${file}.log`, `${JSON.stringify({ at: Date.now(), ...request })}\n`);
  const state = JSON.parse(readFileSync(file, 'utf8'));
  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1));
    renameSync(`${file}.tmp`, file);
  };
  const full = (service) => state.status[service] === 'full';
  const refuse = (service) => fail(state.status[service], `${service} not allowed`);
  switch (request.op) {
    case 'status':
      return say({ ok: true, reminders: state.status.reminders, calendars: state.status.calendars });
    case 'request': {
      const service = request.service;
      if (state.status[service] === 'not-determined') state.status[service] = state.onRequest?.[service] ?? 'denied';
      save();
      return say({ ok: true, service, status: state.status[service] });
    }
    case 'lists':
      return say({ ok: true, lists: full('reminders') ? state.lists : [], calendars: full('calendars') ? state.calendars : [] });
    case 'reminders': {
      if (!full('reminders')) return refuse('reminders');
      const since = request.completedSince ? Date.parse(request.completedSince) : Infinity;
      const reminders = state.reminders.filter((one) => (request.lists ? request.lists.includes(one.list) : true) && (!one.done || (one.doneAt && Date.parse(one.doneAt) >= since)));
      return say({ ok: true, lists: state.lists, reminders });
    }
    case 'events': {
      if (!full('calendars')) return refuse('calendars');
      const from = Date.parse(request.from);
      const to = Date.parse(request.to);
      const events = state.events.filter((one) => (request.calendars ? request.calendars.includes(one.calendar) : true) && Date.parse(one.start) < to && Date.parse(one.end) > from);
      return say({ ok: true, calendars: state.calendars, events });
    }
    case 'complete': {
      if (!full('reminders')) return refuse('reminders');
      if (state.fail?.complete) return fail('failed', state.fail.complete);
      const one = state.reminders.find((reminder) => reminder.id === request.id);
      if (!one) return fail('not-found', 'That reminder is not there any more');
      one.done = request.done;
      one.doneAt = request.done ? new Date().toISOString() : null;
      save();
      return say({ ok: true, id: one.id, done: one.done, title: one.title });
    }
    case 'add': {
      if (!full('reminders')) return refuse('reminders');
      if (state.fail?.add) return fail('failed', state.fail.add);
      const list = request.list ?? state.lists[0]?.id;
      const id = `NEW-${state.reminders.length + 1}`;
      state.reminders.push({ id, title: request.title, list, due: request.due, done: false, doneAt: null });
      save();
      return say({ ok: true, id, list });
    }
    case 'update': {
      if (!full('reminders')) return refuse('reminders');
      if (state.fail?.update) return fail('failed', state.fail.update);
      const one = state.reminders.find((reminder) => reminder.id === request.id);
      if (!one) return fail('not-found', 'That reminder is not there any more');
      if ('title' in request) {
        if (typeof request.title !== 'string' || request.title.trim() === '') return fail('bad-request', 'A reminder needs words');
        one.title = request.title.trim();
      }
      if ('due' in request) {
        if (request.due === null) one.due = null;
        else if (typeof one.due === 'string' && one.due.length > 10) {
          // A time of day it had stays on the new day.
          const was = new Date(one.due);
          const [y, m, d] = request.due.split('-').map(Number);
          one.due = new Date(y, m - 1, d, was.getHours(), was.getMinutes()).toISOString();
        } else one.due = request.due;
      }
      save();
      return say({ ok: true, id: one.id, title: one.title, due: one.due });
    }
    default:
      return fail('bad-request', 'Not an operation of this helper');
  }
});
