// What Mozel and its EventKit helper say to each other (shared/eventkit.ts, docs/decisions/0013-eventkit-helper.md):
// each answer is checked before it is used; what does not fit is left out or refused whole; the helper's refusals
// become where macOS stands; System Settings' pane and Calendar's address are made by Mozel, never taken from data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccessRefused, calendarEventUrl, HelperError, parseReply, privacyPane, reminderUrl, REPLY_MAX_BYTES, requestLine, statusOfError } from '../src/shared/eventkit.ts';

const line = (fields: Record<string, unknown>): string => JSON.stringify({ v: 1, ok: true, ...fields });

test('a request is one line of JSON', () => {
  assert.equal(requestLine({ v: 1, op: 'status' }), '{"v":1,"op":"status"}\n');
  assert.equal(requestLine({ v: 1, op: 'complete', id: 'A-1', done: true }), '{"v":1,"op":"complete","id":"A-1","done":true}\n');
});

test('status and request: the statuses macOS has, nothing else', () => {
  assert.deepEqual(parseReply('status', line({ reminders: 'not-determined', calendars: 'write-only' })), { reminders: 'not-determined', calendars: 'write-only' });
  assert.deepEqual(parseReply('request', line({ service: 'reminders', status: 'full' })), { service: 'reminders', status: 'full' });
  assert.throws(() => parseReply('status', line({ reminders: 'authorized', calendars: 'full' })), HelperError);
  assert.throws(() => parseReply('request', line({ service: 'photos', status: 'full' })), HelperError);
});

test('reminders: rows that do not fit are left out; titles are one line; a due date is a day or a moment', () => {
  const reply = parseReply(
    'reminders',
    line({
      lists: [{ id: 'L1', title: 'Personal', account: 'iCloud' }, { id: 'L1', title: 'Twice' }, { id: 'bad id', title: 'Spaces' }, { id: 'L2', title: '' }],
      reminders: [
        { id: 'R1', title: 'Call\nthe\tbank  now', list: 'L1', due: '2026-11-22', done: false, doneAt: null },
        { id: 'R2', title: 'At nine', list: 'L1', due: '2026-11-22T09:00:00Z', done: true, doneAt: '2026-11-22T08:00:00Z' },
        { id: 'R3', title: 'No date', list: 'L1', due: null, done: false, doneAt: null },
        { id: 'R4', title: 'Bad day', list: 'L1', due: '2026-13-40', done: false, doneAt: null },
        { id: 'R5', title: 'Bad done', list: 'L1', due: null, done: 'yes', doneAt: null },
        { id: 'R6', title: '', list: 'L1', due: null, done: false, doneAt: null },
        { id: 'R 7', title: 'Bad id', list: 'L1', due: null, done: false, doneAt: null },
        { id: 'R8', title: 'Done at, not done', list: 'L1', due: null, done: false, doneAt: '2026-11-22T08:00:00Z' },
      ],
    }),
  );
  assert.deepEqual(reply.lists, [{ id: 'L1', title: 'Personal', account: 'iCloud' }]);
  assert.deepEqual(
    reply.reminders.map((one) => [one.id, one.title, one.due, one.done, one.doneAt]),
    [
      ['R1', 'Call the bank now', '2026-11-22', false, null],
      ['R2', 'At nine', '2026-11-22T09:00:00Z', true, '2026-11-22T08:00:00Z'],
      ['R3', 'No date', null, false, null],
      ['R8', 'Done at, not done', null, false, null],
    ],
  );
  // A title is cut to 300 characters.
  const long = parseReply('reminders', line({ lists: [], reminders: [{ id: 'R', title: 'x'.repeat(900), list: 'L', due: null, done: false, doneAt: null }] }));
  assert.equal(long.reminders[0]!.title.length, 300);
});

test('events: an end before its start, or a time that is not a moment, is left out; an untitled one is said so', () => {
  const reply = parseReply(
    'events',
    line({
      calendars: [{ id: 'C1', title: 'Work' }],
      events: [
        { id: 'E1', title: 'Standup', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false },
        { id: 'E2', title: '', calendar: 'C1', start: '2026-11-22T00:00:00+09:00', end: '2026-11-23T00:00:00+09:00', allDay: true },
        { id: 'E3', title: 'Backwards', calendar: 'C1', start: '2026-11-22T10:00:00Z', end: '2026-11-22T09:00:00Z', allDay: false },
        { id: 'E4', title: 'A day only', calendar: 'C1', start: '2026-11-22', end: '2026-11-23', allDay: true },
      ],
    }),
  );
  assert.deepEqual(reply.events.map((one) => [one.id, one.title, one.allDay]), [['E1', 'Standup', false], ['E2', 'Untitled', true]]);
});

test('a reply is refused whole when its frame does not fit: not JSON, another version, too many rows, too long', () => {
  for (const bad of ['', 'not json', '[]', '{"v":2,"ok":true}', '{"v":1}', JSON.stringify({ v: 1, ok: true, events: 'x' })]) assert.throws(() => parseReply('events', bad), HelperError, bad);
  assert.throws(() => parseReply('events', line({ events: Array.from({ length: 501 }, (_, i) => ({ id: `E${i}`, title: 't', calendar: 'C', start: '2026-11-22T09:00:00Z', end: '2026-11-22T10:00:00Z', allDay: false })) })), /at most 500/);
  assert.throws(() => parseReply('status', 'x'.repeat(REPLY_MAX_BYTES + 1)), /more than Mozel reads/);
  assert.throws(() => parseReply('complete', line({ id: 'a b', done: true })), HelperError);
  assert.throws(() => parseReply('add', line({ id: 'N1' })), HelperError);
});

test('the helper’s own refusals keep their code; where macOS stands is read from them', () => {
  const refuse = (code: string) => JSON.stringify({ v: 1, ok: false, error: { code, message: `no\n${code}` } });
  for (const code of ['not-determined', 'denied', 'restricted', 'write-only']) {
    try {
      parseReply('reminders', refuse(code));
      assert.fail('no error');
    } catch (error) {
      assert.ok(error instanceof HelperError);
      assert.equal(error.code, code);
      assert.equal(error.message, `no ${code}`);
      assert.equal(statusOfError(error), code);
    }
  }
  try {
    parseReply('add', refuse('made-up'));
  } catch (error) {
    assert.ok(error instanceof HelperError);
    assert.equal(error.code, 'failed');
    assert.equal(statusOfError(error), null);
  }
  assert.equal(statusOfError(new Error('x')), null);
  const refused = new AccessRefused('calendars', 'denied');
  assert.equal(refused.service, 'calendars');
  assert.equal(refused.status, 'denied');
});

test('System Settings’ pane and Calendar’s address are Mozel’s own, an id made safe in it', () => {
  assert.equal(privacyPane('reminders'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders');
  assert.equal(privacyPane('calendars'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars');
  assert.equal(calendarEventUrl('C1:E/2'), 'ical://ekevent/C1%3AE%2F2?method=show&options=more');
  assert.equal(calendarEventUrl('a b'), null);
  assert.equal(calendarEventUrl('x?y'), null);
});

test('a list’s colour and whether it is the default, an event’s place and https address, a rename or a new day', () => {
  const lists = parseReply('reminders', line({ lists: [{ id: 'L1', title: 'Personal', color: '#1BADF8', default: true }, { id: 'L2', title: 'Work', color: 'orange', default: 'yes' }], reminders: [] }));
  assert.deepEqual(lists.lists, [{ id: 'L1', title: 'Personal', color: '#1badf8', default: true }, { id: 'L2', title: 'Work' }]);
  const events = parseReply(
    'events',
    line({
      calendars: [],
      events: [
        { id: 'E1', title: 'Review', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false, location: ' Room\n4F ', url: 'https://meet.example.com/abc' },
        { id: 'E2', title: 'Plain', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false, location: '', url: 'http://example.com' },
        { id: 'E3', title: 'Secret', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false, url: 'https://user:pw@example.com/' },
        { id: 'E4', title: 'Script', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false, url: 'javascript:alert(1)' },
      ],
    }),
  );
  assert.deepEqual(events.events[0], { id: 'E1', title: 'Review', calendar: 'C1', start: '2026-11-22T09:00:00Z', end: '2026-11-22T09:15:00Z', allDay: false, location: 'Room 4F', url: 'https://meet.example.com/abc' });
  assert.deepEqual(events.events.slice(1).map((one) => [one.location, one.url]), [[undefined, undefined], [undefined, undefined], [undefined, undefined]]);
  assert.deepEqual(parseReply('update', line({ id: 'R-1', title: 'Pay the rent', due: '2026-11-23' })), { id: 'R-1', title: 'Pay the rent', due: '2026-11-23' });
  assert.deepEqual(parseReply('update', line({ id: 'R-1', title: 'x', due: null })), { id: 'R-1', title: 'x', due: null });
  assert.throws(() => parseReply('update', line({ id: 'R-1', title: 'x', due: 'soon' })), HelperError);
  assert.equal(requestLine({ v: 1, op: 'update', id: 'R-1', due: null }), '{"v":1,"op":"update","id":"R-1","due":null}\n');
  assert.equal(reminderUrl('AB-12'), 'x-apple-reminderkit://REMCDReminder/AB-12');
  assert.equal(reminderUrl('a b'), null);
});
