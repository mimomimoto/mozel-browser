// What T3 Code's own chat shows of a request and Mozel did not, fed into the thread recorded from the
// real T3 Code 0.1.11 (run3) with the fields of T3's contracts (packages/contracts/src/orchestrationV2.ts at 9d35540a): an
// option's warning, why it asks under full access, a request its provider can no longer take, a question's preview,
// proposed answer and optional answer, a file search's results, and a run that did not stop when asked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, type AgentEvent, type AgentRequest, type AgentThread } from '../src/shared/agent.ts';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { streamOf } from './t3-fixtures.ts';

function translate(change: (value: unknown) => unknown = (value) => value): { thread: AgentThread; events: AgentEvent[]; t3: T3Thread } {
  const t3 = new T3Thread();
  let thread = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/tmp/t3-fixture/proj', title: '', access: 'full' }, 0);
  const events: AgentEvent[] = [];
  for (const raw of streamOf('run3', 'orchestration.subscribeThread')) {
    const value = change(raw) as Record<string, unknown>;
    const out = value['kind'] === 'snapshot' ? t3.snapshot(value['projection'], Number(value['snapshotSequence'])) : t3.take(value);
    for (const event of out) {
      events.push(event);
      thread = reduceThread(thread, event, 1);
    }
  }
  return { thread, events, t3 };
}
const asked = (events: AgentEvent[]): AgentRequest | null => {
  const event = events.find((one) => one.type === 'request');
  return event?.type === 'request' ? event.request : null;
};
const replace = (from: string, to: string) => (value: unknown): unknown => JSON.parse(JSON.stringify(value).replaceAll(from, to));

test('an approval says T3’s warning of an answer and why it asks under full access', () => {
  const options = [{ decision: 'accept', label: 'Approve' }, { decision: 'acceptAlways', label: 'Always', warning: 'Every later edit in this project goes through unasked.' }, { decision: 'decline', label: 'Decline' }];
  const request = asked(translate(replace('"type":"approval_request"', `"type":"approval_request","fullAccessOverride":"ask_rule","options":${JSON.stringify(options)}`)).events);
  assert.ok(request?.kind === 'permission');
  assert.deepEqual(request.choices.filter((choice) => choice.warning).map((choice) => [choice.label, choice.warning]), [['Always', 'Every later edit in this project goes through unasked.']]);
  assert.match(request.why ?? '', /^Full access skips approvals, but an ask rule in the agent's own settings matches this action/);
  assert.equal(request.stale, undefined);
});

test('a request its provider can no longer take an answer to says so in T3’s words', () => {
  const request = asked(translate(replace('"responseCapability":{"type":"live"', '"responseCapability":{"type":"not_resumable","reason":"gone"')).events);
  assert.ok(request?.kind === 'permission');
  assert.equal(request.stale, 'Provider process is gone. Interrupt or restart the run to respond.');
});

test('a question carries an option’s preview, the agent’s proposed answer and whether it may be left unanswered', () => {
  // The recorded approval is turned into a question of T3's shape (its `user_input` request and `user_input_request` item).
  const question = { id: 'q1', header: 'Name', question: 'What should the file be called?', options: [{ label: 'notes.md', description: 'Markdown', preview: '# Notes\n' }], multiSelect: false, initialAnswer: 'notes.md', required: false };
  const change = (value: unknown): unknown => {
    const text = JSON.stringify(value).replaceAll('"kind":"file-change"', '"kind":"user_input"').replaceAll('"requestKind":"file-change"', '"requestKind":"user_input"').replaceAll('"type":"approval_request"', `"type":"user_input_request","questions":${JSON.stringify([question])}`);
    return JSON.parse(text);
  };
  const request = asked(translate(change).events);
  assert.ok(request?.kind === 'question');
  assert.deepEqual(request.questions[0], { id: 'q1', header: 'Name', question: 'What should the file be called?', options: [{ label: 'notes.md', description: 'Markdown', preview: '# Notes\n' }], multi: false, initial: 'notes.md', optional: true });
});

test('a file search lists the files T3 names (`fileName`, its line and preview)', () => {
  const { t3 } = translate();
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  const last = values.filter((one) => one['kind'] === 'event').at(-1) as { sequence: number; event: Record<string, unknown> };
  const event = { kind: 'event', sequence: last.sequence + 1, event: { ...last.event, type: 'turn-item.updated', payload: { threadId: last.event['threadId'], runId: last.event['runId'], parentItemId: null, id: 'turn-item:f1', type: 'file_search', status: 'completed', query: 'parse', results: [{ fileName: 'src/parse.ts', line: 12, column: 3, preview: 'export function parse(' }, { fileName: 'README.md' }] } } };
  const out = t3.take(event);
  const done = out.find((one) => one.type === 'tool-done');
  assert.equal(done?.type === 'tool-done' ? done.output : null, 'src/parse.ts:12  export function parse(\nREADME.md');
});

test('a run that did not stop when asked is named for a second Stop (T3’s Force stop), and the notice says so', () => {
  const { t3, events } = translate();
  assert.equal(t3.unresponsiveRun(), null);
  void events;
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  const last = values.filter((one) => one['kind'] === 'event').at(-1) as { sequence: number; event: Record<string, unknown> };
  // A run at work, then a stop T3 could not confirm in time.
  const runId = 'run:stuck';
  const run = { kind: 'event', sequence: last.sequence + 1, event: { ...last.event, type: 'run.updated', payload: { id: runId, threadId: last.event['threadId'], status: 'running', ordinal: 99 } } };
  const stop = { kind: 'event', sequence: last.sequence + 2, event: { ...last.event, type: 'turn-item.updated', payload: { threadId: last.event['threadId'], runId, parentItemId: null, id: 'turn-item:i1', type: 'run_interrupt_request', status: 'completed', unresponsiveAt: '2026-12-03T00:00:00.000Z' } } };
  t3.take(run);
  const out = t3.take(stop);
  assert.equal(t3.activeRun(), runId);
  assert.equal(t3.unresponsiveRun(), runId);
  const notice = out.find((one) => one.type === 'notice');
  assert.equal(notice?.type === 'notice' ? notice.text : null, 'It has not stopped yet: press Stop again to force it to stop');
});
