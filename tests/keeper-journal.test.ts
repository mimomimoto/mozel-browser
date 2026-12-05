// The journal of a run in the keeper (src/keeper/journal.ts; docs/decisions/0012-agent-keeper.md, section 3), the
// rules of the keeper's lifetime (src/keeper/lifetime.ts), its notifications' words and limits (src/keeper/notify.ts),
// and a run's folder going a day after its end was acknowledged (src/keeper/runs.ts).
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '../src/shared/agent.ts';
import { SECRET_OUTPUT_WITHHELD } from '../src/shared/secret-commands.ts';
import { Journal, MERGE_MS, readJournal, Withholder } from '../src/keeper/journal.ts';
import { ALONE_MAX_MS, IDLE_EXIT_MS, lifetime } from '../src/keeper/lifetime.ts';
import { NoticeGate, noticeWords } from '../src/keeper/notify.ts';
import { RUN_KEPT_MS, sweepRun, type RunRecord } from '../src/keeper/runs.ts';

const folder = (): string => mkdtempSync(path.join(os.tmpdir(), 'mozel-journal-'));
const text = (id: string, words: string): AgentEvent => ({ type: 'text', id, text: words, append: true, done: false, parent: null });
/** Timers a test runs by hand. */
function clock(): { now: () => number; advance: (ms: number) => void; setTimer: (fn: () => void, ms: number) => { cancel: () => void } } {
  let at = 1_000_000;
  let timers: Array<{ due: number; fn: () => void; live: boolean }> = [];
  return {
    now: () => at,
    advance(ms) {
      at += ms;
      for (const timer of timers.filter((one) => one.live && one.due <= at)) {
        timer.live = false;
        timer.fn();
      }
      timers = timers.filter((one) => one.live);
    },
    setTimer(fn, ms) {
      const timer = { due: at + ms, fn, live: true };
      timers.push(timer);
      return { cancel: () => (timer.live = false) };
    },
  };
}

test('lines are appended and read back after a number; streamed words within 50 ms are one line', () => {
  const file = path.join(folder(), 'events.jsonl');
  const time = clock();
  const journal = new Journal(file, { now: time.now, setTimer: time.setTimer });
  const told: number[] = [];
  journal.onLine = (line) => told.push(line.n);
  journal.append({ type: 'status', status: 'working' });
  journal.append(text('a', 'one '));
  time.advance(10);
  journal.append(text('a', 'two '));
  time.advance(10);
  journal.append(text('a', 'three'));
  // Another event writes what was held first.
  journal.append({ type: 'tool', id: 't', name: 'Bash', tool: 'command', title: 'ls', detail: 'ls', path: null, parent: null, at: 1 });
  journal.append(text('a', 'four'));
  time.advance(MERGE_MS + 1);
  journal.append(text('a', 'five'));
  time.advance(MERGE_MS + 1);
  const n = journal.exit(null);
  assert.equal(n, 6);
  assert.deepEqual(told, [1, 2, 3, 4, 5, 6]);
  const all = readJournal(file);
  assert.equal(all.damaged, 0);
  assert.deepEqual(
    all.lines.map((line) => (line.e?.type === 'text' ? line.e.text : (line.e?.type ?? 'exit'))),
    ['status', 'one two three', 'tool', 'four', 'five', 'exit'],
  );
  assert.deepEqual(
    readJournal(file, 4).lines.map((line) => line.n),
    [5, 6],
  );
  // A journal that is there already is numbered on from its last line (a keeper after the one that wrote it).
  assert.equal(new Journal(file).last, 6);
});

test('a last line without its line break is dropped; a damaged line is skipped and counted', () => {
  const file = path.join(folder(), 'events.jsonl');
  const journal = new Journal(file);
  journal.append({ type: 'status', status: 'working' });
  journal.append({ type: 'notice', id: 'n', level: 'info', text: 'hi' });
  journal.close();
  appendFileSync(file, 'not json\n');
  appendFileSync(file, `${JSON.stringify({ v: 1, n: 3, at: 1, e: { type: 'queue', queue: [] } })}\n`);
  appendFileSync(file, `${JSON.stringify({ v: 1, n: 4, at: 1, e: { type: 'status', status: 'idle' } })}\n`);
  // A write cut off in its middle (a kill while appending).
  appendFileSync(file, '{"v":1,"n":5,"at":1,"e":{"type":"sta');
  const read = readJournal(file);
  assert.deepEqual(
    read.lines.map((line) => line.n),
    [1, 2, 4],
  );
  assert.equal(read.damaged, 2);
  assert.equal(read.last, 4);
});

test('what a command that prints secrets printed is never in the file', () => {
  const file = path.join(folder(), 'events.jsonl');
  const journal = new Journal(file);
  const withholder = new Withholder();
  const events: AgentEvent[] = [
    { type: 'tool', id: 'env', name: 'Bash', tool: 'command', title: 'printenv', detail: 'printenv', path: null, parent: null, at: 1 },
    { type: 'tool-output', id: 'env', text: 'GITHUB_TOKEN=ghp_secretvalue123\n' },
    { type: 'tool-done', id: 'env', status: 'done', output: 'GITHUB_TOKEN=ghp_secretvalue123', diff: null, exitCode: 0, at: 2 },
    { type: 'tool', id: 'ls', name: 'Bash', tool: 'command', title: 'ls', detail: 'ls', path: null, parent: null, at: 3 },
    { type: 'tool-done', id: 'ls', status: 'done', output: 'README.md', diff: null, exitCode: 0, at: 4 },
  ];
  for (const event of events) journal.append(withholder.filter(event));
  journal.exit(null);
  const written = readFileSync(file, 'utf8');
  assert.ok(!written.includes('ghp_secretvalue123'), written);
  assert.ok(written.includes(JSON.stringify(SECRET_OUTPUT_WITHHELD)));
  assert.ok(written.includes('README.md'), 'what other commands print is kept');
});

test('a full disk: lines are held in memory, in order, and written when there is room again', () => {
  const file = path.join(folder(), 'events.jsonl');
  const time = clock();
  let full = true;
  const journal = new Journal(file, {
    now: time.now,
    setTimer: time.setTimer,
    write: (fd, line) => {
      if (full) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      appendFileSync(fd, line);
    },
  });
  journal.append({ type: 'status', status: 'working' });
  journal.append({ type: 'notice', id: 'n', level: 'info', text: 'one' });
  assert.equal(journal.waiting, 2);
  assert.equal(readJournal(file).lines.length, 0);
  full = false;
  time.advance(10_000);
  assert.equal(journal.waiting, 0);
  assert.deepEqual(
    readJournal(file).lines.map((line) => line.n),
    [1, 2],
  );
});

test('syncs: a request, a command’s start and a turn’s end at once; streamed words at most once a second', () => {
  const file = path.join(folder(), 'events.jsonl');
  const time = clock();
  let syncs = 0;
  const journal = new Journal(file, { now: time.now, setTimer: time.setTimer, sync: () => (syncs += 1) });
  journal.append({ type: 'status', status: 'working' });
  for (let i = 0; i < 20; i += 1) {
    journal.append(text(`t${i}`, 'w'));
    time.advance(MERGE_MS + 1);
  }
  assert.ok(syncs <= 2, `streamed words synced ${syncs} times in ${20 * (MERGE_MS + 1)} ms`);
  const before = syncs;
  journal.append({ type: 'request', request: { id: 'q', kind: 'plan', entry: null, plan: 'p', at: 1 } });
  assert.equal(syncs, before + 1);
  journal.append({ type: 'tool', id: 'c', name: 'Bash', tool: 'command', title: 'ls', detail: 'ls', path: null, parent: null, at: 1 });
  assert.equal(syncs, before + 2);
  journal.append({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 1 });
  assert.equal(syncs, before + 3);
});

test('a run’s folder goes a day after it ended and its last event was acknowledged, not before', () => {
  const base = folder();
  const dir = path.join(base, 'run-1');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'events.jsonl'), '');
  const record: RunRecord = { version: 1, run: 'run-1', thread: 't', driver: 'claude', program: '/bin/true', args: [], cwd: base, pid: null, startedAt: 0, state: 'ended', endedAt: 1_000, acked: 5 };
  assert.equal(sweepRun(dir, { ...record, state: 'live' }, 5, 1_000 + RUN_KEPT_MS), false, 'a live run stays');
  assert.equal(sweepRun(dir, record, 6, 1_000 + RUN_KEPT_MS), false, 'its last event is not acknowledged');
  assert.equal(sweepRun(dir, record, 5, 1_000 + RUN_KEPT_MS - 1), false, 'not a day yet');
  assert.ok(existsSync(dir));
  assert.equal(sweepRun(dir, record, 5, 1_000 + RUN_KEPT_MS), true);
  assert.ok(!existsSync(dir));
});

test('the keeper’s lifetime: 60 s with no run and no Mozel; at once on retire; a day alone ends only what rests', () => {
  const base = { now: 100_000_000, live: [], mozel: false, mozelLeft: 100_000_000, emptySince: null, retiring: false } as const;
  assert.deepEqual(lifetime({ ...base, emptySince: base.now - IDLE_EXIT_MS + 1 }), { kind: 'stay' });
  assert.deepEqual(lifetime({ ...base, emptySince: base.now - IDLE_EXIT_MS }), { kind: 'exit', why: 'idle' });
  // A Mozel connected keeps it, however long nothing runs.
  assert.deepEqual(lifetime({ ...base, mozel: true, emptySince: base.now - 10 * IDLE_EXIT_MS }), { kind: 'stay' });
  // Retired: as soon as it holds no run, not before.
  assert.deepEqual(lifetime({ ...base, mozel: true, retiring: true }), { kind: 'exit', why: 'retired' });
  assert.deepEqual(lifetime({ ...base, mozel: true, retiring: true, live: [{ run: 'a', busy: false, asking: false }] }), { kind: 'stay' });
  // A run keeps it, with or without Mozel.
  assert.deepEqual(lifetime({ ...base, emptySince: 0, live: [{ run: 'a', busy: true, asking: false }] }), { kind: 'stay' });
  // A day without Mozel: what rests is ended; a turn at work or a request waiting is never cut.
  const alone = { ...base, mozelLeft: base.now - ALONE_MAX_MS };
  assert.deepEqual(
    lifetime({
      ...alone,
      live: [
        { run: 'rests', busy: false, asking: false },
        { run: 'works', busy: true, asking: false },
        { run: 'asks', busy: false, asking: true },
      ],
    }),
    { kind: 'stop-at-rest', runs: ['rests'] },
  );
  assert.deepEqual(lifetime({ ...alone, live: [{ run: 'works', busy: true, asking: false }] }), { kind: 'stay' });
  assert.deepEqual(lifetime({ ...base, mozelLeft: base.now - ALONE_MAX_MS + 1, live: [{ run: 'rests', busy: false, asking: false }] }), { kind: 'stay' });
});

test('notifications name the conversation and what happened, nothing it said; once a run every 30 s, six a minute', () => {
  const long = 'A conversation whose title runs on far past the sixty characters a notice shows';
  assert.equal(noticeWords('permission', 'Fix the build', 'Claude Code', 't').body, '“Fix the build” asks for your approval. Open Mozel to answer.');
  assert.equal(noticeWords('question', 'Fix', 'Claude Code', 't').body, '“Fix” asks you something. Open Mozel to answer.');
  assert.equal(noticeWords('plan', 'Fix', 'Claude Code', 't').body, '“Fix” has a plan for you. Open Mozel to answer.');
  assert.equal(noticeWords('done', 'Fix', 'Claude Code', 't').body, '“Fix” finished.');
  assert.equal(noticeWords('failed', 'Fix', 'Claude Code', 't').body, '“Fix” stopped: its turn failed.');
  assert.equal([...noticeWords('done', long, 'Claude Code', 't').body.replace(/^“|” finished\.$/g, '')].length, 60);
  const gate = new NoticeGate();
  assert.ok(gate.allows('a', 0));
  assert.ok(!gate.allows('a', 29_999));
  assert.ok(gate.allows('a', 30_000));
  for (const run of ['b', 'c', 'd', 'e']) assert.ok(gate.allows(run, 30_001));
  assert.ok(!gate.allows('f', 30_002), 'six a minute in all');
  assert.ok(gate.allows('f', 60_001));
});
