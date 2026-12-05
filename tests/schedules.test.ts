// A conversation's heartbeats, and the rules they share with the recurring tasks of older files: when a rule is next
// due, what is made up for after the app was closed, how a rule is said and read back (shared/schedules.ts), and the
// list that sends the beats (main/schedules.ts), which leaves an old file's tasks alone. Times are built from the parts
// of a date on this machine's clock, so that the tests say the same in every time zone.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Schedules } from '../src/main/schedules.ts';
import { cronNext, cronProblem, dueAt, everyWords, nextRun, parseCron, parseEvery, scheduleFromRecord, scheduleWords, type Schedule } from '../src/shared/schedules.ts';

/** 2026-11-16 is a Monday. */
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 10, day, hour, minute, 0, 0).getTime();
const rule = (over: Partial<Schedule> = {}): Schedule => ({ id: 's1', title: 'Run the tests', prompt: 'Run the tests', presetId: 'claude', folder: '/work/atlas', isolation: 'worktree', access: 'supervised', plan: false, model: null, repeat: 'daily', hour: 7, minute: 30, weekday: 1, cron: null, every: null, threadId: null, createdAt: at(16, 6), lastRun: null, ...over });

test('when a rule is next due: every day, on weekdays, once a week, at its time of the clock', () => {
  const daily = rule();
  assert.equal(nextRun(daily, at(16, 6)), at(16, 7, 30));
  // At its very time it is not due again: the next is tomorrow's.
  assert.equal(nextRun(daily, at(16, 7, 30)), at(17, 7, 30));
  assert.equal(nextRun(daily, at(16, 23, 59)), at(17, 7, 30));
  // Weekdays: Friday's next is Monday's (the 20th is a Friday, the 23rd a Monday).
  const weekdays = rule({ repeat: 'weekdays' });
  assert.equal(nextRun(weekdays, at(20, 7, 30)), at(23, 7, 30));
  assert.equal(nextRun(weekdays, at(21, 9)), at(23, 7, 30));
  assert.equal(nextRun(weekdays, at(19, 9)), at(20, 7, 30));
  // Once a week, on Wednesdays (the 18th): from Monday it is this week's, from Wednesday noon next week's.
  const weekly = rule({ repeat: 'weekly', weekday: 3 });
  assert.equal(nextRun(weekly, at(16, 6)), at(18, 7, 30));
  assert.equal(nextRun(weekly, at(18, 12)), at(25, 7, 30));
});

test('what is due: a time that has come since the rule last ran, made up for once while it is fresh, let go when it is old', () => {
  const made = rule();
  assert.equal(dueAt(made, at(16, 7, 29)), null);
  assert.equal(dueAt(made, at(16, 7, 30)), at(16, 7, 30));
  assert.equal(dueAt(made, at(16, 9)), at(16, 7, 30));
  // It ran at its time: nothing is due until tomorrow's.
  const ran = rule({ lastRun: at(16, 7, 30) });
  assert.equal(dueAt(ran, at(16, 23)), null);
  assert.equal(dueAt(ran, at(17, 7, 31)), at(17, 7, 30));
  // The app was closed for three days: only the last missed start counts, and only for twelve hours.
  assert.equal(dueAt(ran, at(19, 10)), at(19, 7, 30));
  assert.equal(dueAt(ran, at(19, 19, 30)), at(19, 7, 30));
  assert.equal(dueAt(ran, at(19, 19, 31)), null);
});

test('a rule is said in words and read back as data', () => {
  assert.equal(scheduleWords(rule()), 'Every day at 7:30');
  assert.equal(scheduleWords(rule({ repeat: 'weekdays', hour: 9, minute: 0 })), 'On weekdays at 9:00');
  assert.equal(scheduleWords(rule({ repeat: 'weekly', weekday: 5, hour: 18, minute: 5 }), (hour, minute) => `${hour - 12}:${String(minute).padStart(2, '0')} PM`), 'Every Friday at 6:05 PM');
  assert.deepEqual(scheduleFromRecord(JSON.parse(JSON.stringify(rule()))), rule());
  // What is no rule is none; what is odd in one is put right.
  assert.equal(scheduleFromRecord({ ...rule(), hour: 24 }), null);
  assert.equal(scheduleFromRecord({ ...rule(), repeat: 'hourly' }), null);
  assert.equal(scheduleFromRecord({ ...rule(), folder: 'relative/path' }), null);
  assert.equal(scheduleFromRecord({ ...rule(), prompt: '' }), null);
  assert.deepEqual(scheduleFromRecord({ ...rule(), isolation: 'odd', access: 'root', weekday: 9, plan: 'yes', lastRun: 'never' }), rule({ isolation: 'local', access: null, weekday: 1, plan: false, lastRun: null }));
});

test('a cron line: read as cron reads one, due at its next minute, said as it is, and refused when it is no line or begins too often', () => {
  const line = (text: string) => parseCron(text)!;
  // At 9:30 on weekdays: Monday the 16th at 8 is that day's, Friday's next is Monday's.
  assert.equal(cronNext(line('30 9 * * 1-5'), at(16, 8)), at(16, 9, 30));
  assert.equal(cronNext(line('30 9 * * 1-5'), at(20, 9, 30)), at(23, 9, 30));
  // Names, lists and steps: every quarter of an hour from 9 to 17 on Monday and Wednesday; 7 is Sunday as 0 is.
  assert.equal(cronNext(line('*/15 9-17 * * mon,wed'), at(16, 17, 45)), at(18, 9, 0));
  assert.equal(cronNext(line('0 12 * * 7'), at(16, 0)), at(22, 12));
  assert.equal(cronNext(line('5/20 * * * *'), at(16, 10, 6)), at(16, 10, 25));
  // The day of the month and the weekday both named: either one will do, as cron has it (the 1st, or a Friday).
  assert.equal(cronNext(line('0 8 1 * 5'), at(16, 9)), at(20, 8));
  assert.equal(cronNext(line('0 8 1 * 5'), at(28, 9)), new Date(2026, 11, 1, 8, 0, 0, 0).getTime());
  // A day that does not come: never.
  assert.equal(cronNext(line('0 0 30 2 *'), at(16, 0)), null);
  // What is not a line.
  for (const odd of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '5-1 * * * *', '*/0 * * * *', 'a b c d e', '* * * * * *']) assert.equal(parseCron(odd), null, odd);
  // As a rule for tasks: due at its next minute, said as it is written, kept and read back.
  const cron = rule({ repeat: 'cron', cron: ' 30   9 * * 1-5 ' });
  assert.equal(nextRun(cron, at(16, 8)), at(16, 9, 30));
  assert.equal(scheduleWords(cron), 'By the cron line 30 9 * * 1-5');
  assert.deepEqual(scheduleFromRecord(JSON.parse(JSON.stringify(cron))), { ...cron, cron: '30 9 * * 1-5' });
  assert.equal(scheduleFromRecord({ ...cron, cron: 'every morning' }), null);
  assert.equal(scheduleFromRecord({ ...cron, cron: undefined }), null);
  // What would make a task more often than every ten minutes, or never, is said and not taken.
  assert.equal(cronProblem('30 9 * * 1-5', at(16, 8)), null);
  assert.equal(cronProblem('*/10 * * * *', at(16, 8)), null);
  assert.equal(cronProblem('*/5 * * * *', at(16, 8)), 'That line would begin a task more often than every ten minutes');
  assert.equal(cronProblem('0,5 9 * * *', at(16, 8)), 'That line would begin a task more often than every ten minutes');
  assert.equal(cronProblem('0 0 30 2 *', at(16, 8)), 'That line is never due');
  assert.match(cronProblem('every morning', at(16, 8)) ?? '', /^Not a cron line/);
});

test('the list sends a heartbeat when its time has come, once; keeps it in a file; and an old file’s tasks that came again stay there, never run, never shown', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-schedules-')));
  const file = path.join(dir, 'schedules.json');
  let now = at(16, 6);
  const started: string[] = [];
  const told: number[] = [];
  const make = (): Schedules => new Schedules({ file, now: () => now, start: (schedule) => Promise.resolve(void started.push(`${schedule.threadId}:${schedule.title}@${new Date(now).getHours()}:${new Date(now).getMinutes()}`)), changed: (list) => void told.push(list.length) });
  // An older file: a task that came again every morning, a heartbeat, and what is no rule at all.
  const daily = rule({ id: 'old-daily' });
  const beat = rule({ id: 'beat', title: 'Check the build', prompt: 'Check the build', repeat: 'every', every: 60, threadId: 't-1', createdAt: at(16, 6), isolation: 'local', access: null });
  writeFileSync(file, JSON.stringify({ version: 1, schedules: [daily, beat, { id: 'x' }, 'nonsense'] }));
  const list = make();
  await list.load();
  // Only the heartbeat is shown and runs; the morning's task is not made, at its time or ever.
  assert.deepEqual(list.views().map((view) => [view.id, view.next]), [['beat', at(16, 7)]]);
  now = at(16, 7, 30);
  await list.tick();
  await list.tick();
  assert.deepEqual(started, ['t-1:Check the build@7:30']);
  // One sent now, whatever the clock says, leaves its next time as it was.
  now = at(16, 7, 45);
  await list.runNow('beat');
  await list.runNow('old-daily');
  assert.deepEqual(started, ['t-1:Check the build@7:30', 't-1:Check the build@7:45']);
  assert.equal(list.views()[0]!.next, at(16, 8));
  // A rule that is no heartbeat is refused: the card makes none any more.
  assert.throws(() => list.add({ prompt: 'Run the tests', presetId: 'claude', folder: '/work/atlas', isolation: 'worktree', access: null, plan: false, model: null, repeat: 'daily', hour: 7, minute: 30, weekday: 1, threadId: null as unknown as string }), /goes into a conversation/);
  // Taken out: the heartbeat goes from the file; what was there from before stays, byte for byte.
  list.remove('beat');
  assert.deepEqual(list.views(), []);
  await list.shutdown();
  assert.deepEqual((JSON.parse(readFileSync(file, 'utf8')) as { schedules: unknown[] }).schedules, [daily, { id: 'x' }, 'nonsense']);
  // Read again the next day: still nothing of it runs.
  now = at(17, 9);
  const again = make();
  await again.load();
  await again.tick();
  assert.equal(started.length, 2);
  assert.deepEqual(again.views(), []);
  await again.shutdown();
  assert.ok(told.length > 0);
});

test('a heartbeat: how often in words, counted from when it was made, a missed one made up once, read back whole', () => {
  assert.deepEqual(['30m', '30 min', '2h', '2 hours', '1d', '45', '4m', '8d', 'soon'].map(parseEvery), [30, 30, 120, 120, 1440, 45, null, null, null]);
  assert.deepEqual([30, 60, 120, 90, 1440, 2880].map(everyWords), ['Every 30 minutes', 'Every hour', 'Every 2 hours', 'Every 90 minutes', 'Every day', 'Every 2 days']);
  const beat = rule({ repeat: 'every', every: 30, threadId: 't-1', createdAt: at(16, 9, 0) });
  assert.equal(scheduleWords(beat), 'Every 30 minutes');
  // From its making, every 30 minutes, whatever moment it is asked at; a late or a let-go one moves nothing after it.
  assert.equal(nextRun(beat, at(16, 9, 0)), at(16, 9, 30));
  assert.equal(nextRun(beat, at(16, 9, 31)), at(16, 10, 0));
  assert.equal(dueAt(beat, at(16, 9, 29)), null);
  assert.equal(dueAt(beat, at(16, 9, 30)), at(16, 9, 30));
  // Mozel was closed through three of them: the last is made up for, once.
  assert.equal(dueAt({ ...beat, lastRun: at(16, 9, 30) }, at(16, 11, 10)), at(16, 11, 0));
  // Read back: its conversation and how often; out of bounds or without a number, no rule.
  assert.deepEqual(scheduleFromRecord(beat), beat);
  assert.equal(scheduleFromRecord({ ...beat, every: 3 }), null);
  assert.equal(scheduleFromRecord({ ...beat, every: undefined }), null);
  assert.equal(scheduleFromRecord(rule())?.threadId, null);
});

test('a conversation that goes takes its heartbeats with it, and only those', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-beats-')), 'schedules.json');
  const list = new Schedules({ file, now: () => at(16, 9, 0), start: () => Promise.resolve() });
  await list.load();
  const base = { prompt: 'Check the build', presetId: 'claude', folder: '/work/atlas', isolation: 'local' as const, access: null, plan: false, model: null, hour: 0, minute: 0, weekday: 1 };
  list.add({ ...base, repeat: 'every', every: 30, threadId: 't-1' });
  list.add({ ...base, repeat: 'every', every: 60, threadId: 't-2' });
  assert.deepEqual(list.views().map((view) => [view.threadId, view.next]), [['t-1', at(16, 9, 30)], ['t-2', at(16, 10, 0)]]);
  list.removeFor('t-1');
  assert.deepEqual(list.views().map((view) => view.threadId), ['t-2']);
  await list.shutdown();
});

test('a heartbeat’s runs are kept, the newest first, with why one could not be sent', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-schedules-')));
  const file = path.join(dir, 'schedules.json');
  let now = at(16, 9);
  const sent: string[] = [];
  let failNext = false;
  const list = new Schedules({
    file,
    now: () => now,
    start: (schedule) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error('The conversation is busy'));
      }
      sent.push(`${schedule.prompt}@${new Date(now).getHours()}:${new Date(now).getMinutes()}`);
      return Promise.resolve();
    },
  });
  await list.load();
  const made = list.add({ prompt: 'Check the build', presetId: 'claude', folder: '/work/atlas', isolation: 'local', access: null, plan: false, model: null, repeat: 'every', hour: 0, minute: 0, weekday: 1, cron: null, every: 30, threadId: 't-1' });
  now = at(16, 9, 30);
  await list.tick();
  failNext = true;
  now = at(16, 10);
  await list.tick();
  now = at(16, 10, 30);
  await list.tick();
  assert.deepEqual(sent, ['Check the build@9:30', 'Check the build@10:30']);
  assert.deepEqual(list.views()[0]!.history, [{ at: at(16, 10, 30), error: null }, { at: at(16, 10), error: 'The conversation is busy' }, { at: at(16, 9, 30), error: null }]);
  await list.shutdown();
  // Kept in the file as they are.
  const kept = (JSON.parse(readFileSync(file, 'utf8')) as { schedules: Schedule[] }).schedules[0]!;
  assert.deepEqual([kept.id, kept.threadId, kept.history?.length], [made.id, 't-1', 3]);
});
