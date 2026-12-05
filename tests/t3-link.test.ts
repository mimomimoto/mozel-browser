// The link to T3 Code (docs/decisions/0014-t3-code.md): the wire, a thread's translation into Mozel's conversation
// model, the shell's rows, and the link itself against the stand-in server built from recorded traffic
// (e2e/fixtures/t3-fake.mjs, tests/fixtures/t3/).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { newThread, reduceThread, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';
import { ID_PATTERN } from '../src/shared/ipc.ts';
import { readFrames, readPairingLink, readRuntime, shortId, isT3Thread, mozelThreadId, t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { lineOf, markOfT3, projectOf, readSnoozeUntil, summaryOfLine, t3Monogram, t3SnoozeTimes } from '../src/shared/t3-shell.ts';
import { T3Link, type T3StateView } from '../src/main/t3/link.ts';
import { quickChatLaunch } from '../src/shared/agent-hosts.ts';
import { QUICK_CHAT_TAG } from '../src/shared/quick-chat.ts';
import { CredentialStore, dpopProof, newKey } from '../src/main/t3/auth.ts';
import { startFakeT3, type FakeT3 } from '../e2e/fixtures/t3-fake.mjs';
import { streamOf } from './t3-fixtures.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';

// ----- the wire --------------------------------------------------------------------------------------

test('frames: a chunk, an exit, a failure, a ping; a message that is not whole JSON waits for the next', () => {
  const read = readFrames('', '[{"_tag":"Chunk","requestId":1,"values":[{"kind":"synchronized"}]},{"_tag":"Ping"}]');
  assert.deepEqual(read.frames, [{ kind: 'chunk', requestId: 1, values: [{ kind: 'synchronized' }] }, { kind: 'ping' }]);
  const exit = readFrames('', '{"_tag":"Exit","requestId":4,"exit":{"_tag":"Success","value":{"sequence":112}}}');
  assert.deepEqual(exit.frames, [{ kind: 'exit', requestId: 4, exit: { ok: true, value: { sequence: 112 } } }]);
  const failed = readFrames('', '{"_tag":"Exit","requestId":5,"exit":{"_tag":"Failure","cause":{"_tag":"Fail","error":{"_tag":"X","message":"Thread not found"}}}}');
  assert.equal(failed.frames[0]?.kind === 'exit' && !failed.frames[0].exit.ok ? failed.frames[0].exit.error : '', 'Thread not found');
  const half = readFrames('', '{"_tag":"Chunk","requestId":1,');
  assert.deepEqual(half.frames, []);
  assert.equal(readFrames(half.rest, '"values":[]}').frames[0]?.kind, 'chunk');
});

test('a pairing link is taken only for this machine; the app link holds one', () => {
  // A made-up one-time value of the pairing link's length (not a credential).
  const oneTime = ['abcdefghij', 'klmnopqrst', 'uvwxyz0123', '45'].join('');
  assert.deepEqual(readPairingLink(`http://127.0.0.1:3773/pair#token=${oneTime}`), { origin: 'http://127.0.0.1:3773', token: oneTime });
  assert.deepEqual(readPairingLink(`t3code://pair?pairingUrl=${encodeURIComponent(`http://localhost:3774/pair#token=${oneTime}`)}`), { origin: 'http://localhost:3774', token: oneTime });
  assert.equal(readPairingLink(`http://192.168.1.4:3773/pair#token=${oneTime}`), null);
  assert.equal(readPairingLink(`https://machine.tailnet.ts.net/pair#token=${oneTime}`), null);
  assert.equal(readPairingLink('http://127.0.0.1:3773/pair#token=short'), null);
  assert.equal(readPairingLink('hello'), null);
});

test('the server record: only a server on this machine', () => {
  assert.deepEqual(readRuntime({ version: 1, pid: 12, port: 3773, origin: 'http://127.0.0.1:3773' }), { origin: 'http://127.0.0.1:3773', port: 3773, pid: 12 });
  assert.deepEqual(readRuntime({ port: 3774, origin: 'http://evil.example:3774' }), { origin: 'http://127.0.0.1:3774', port: 3774, pid: null });
  assert.equal(readRuntime({ port: 'x' }), null);
});

test('names: a T3 thread is t3- and its UUID; a long id gets a fixed short name', () => {
  assert.equal(isT3Thread('t3-ba62a9a6-612d-4d49-98dd-5bc99873457a'), true);
  assert.equal(isT3Thread('ba62a9a6-612d-4d49-98dd-5bc99873457a'), false);
  // A thread T3's command line or an agent made has `mcp:` before its UUID: still T3's, written
  // so that the window may name it (`_3a` for the colon; the test of `mcp:<uuid>` below has the rule).
  assert.equal(isT3Thread('t3-mcp_3a89d6d602-7b21-4296-b4f0-efbba8ca1037'), true);
  assert.equal(t3ThreadIdOf('t3-mcp_3a89d6d602-7b21-4296-b4f0-efbba8ca1037'), 'mcp:89d6d602-7b21-4296-b4f0-efbba8ca1037');
  assert.match('t3-mcp_3a89d6d602-7b21-4296-b4f0-efbba8ca1037', ID_PATTERN);
  assert.equal(t3ThreadIdOf('t3-abc'), 'abc');
  const long = 'runtime-request:provider:claudeAgent:provider-turn:provider-turn%3Aprovider%3AclaudeAgent';
  assert.equal(shortId('q', long), shortId('q', long));
  assert.match(shortId('q', long), /^q[0-9a-f]{16}$/);
  assert.notEqual(shortId('q', long), shortId('q', `${long}x`));
});

test('a DPoP proof names the method, the address without its query, and the token by its hash', () => {
  const key = newKey();
  const proof = dpopProof(key, 'GET', 'http://127.0.0.1:3773/ws?wsTicket=abc', 'abc', 1_800_000_000_000);
  const [head, body] = proof.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>);
  assert.equal(head?.['typ'], 'dpop+jwt');
  assert.equal(head?.['alg'], 'ES256');
  assert.equal((head?.['jwk'] as Record<string, unknown>)['d'], undefined);
  assert.equal(body?.['htu'], 'http://127.0.0.1:3773/ws');
  assert.equal(body?.['htm'], 'GET');
  assert.equal(body?.['iat'], 1_800_000_000);
  assert.equal(typeof body?.['ath'], 'string');
  assert.equal(Buffer.from(proof.split('.')[2]!, 'base64url').length, 64);
});

test('the link’s channels: a pairing link is a string of at most 4096 characters, the others take nothing', () => {
  const link = 'http://127.0.0.1:3773/pair#token=abcdef123456';
  assert.deepEqual(invokeSchemas['t3:pair'].parse({ link }), { link });
  assert.throws(() => invokeSchemas['t3:pair'].parse({ link: 'x'.repeat(4097) }));
  assert.throws(() => invokeSchemas['t3:pair'].parse({}));
  assert.throws(() => invokeSchemas['t3:pair'].parse({ link: 7 }));
  for (const channel of ['t3:state', 't3:forget', 't3:retry', 't3:open'] as const) assert.equal(invokeSchemas[channel].parse(undefined), undefined);
});

// ----- a thread, from recordings ----------------------------------------------------------------------

function translate(name: string, change: (value: unknown) => unknown = (value) => value): { thread: AgentThread; events: AgentEvent[]; t3: T3Thread } {
  const t3 = new T3Thread();
  let thread = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/tmp/t3-fixture/proj', title: '', access: 'full' }, 0);
  const events: AgentEvent[] = [];
  let clock = 0;
  for (const raw of streamOf(name, 'orchestration.subscribeThread')) {
    const value = change(raw);
    const item = value as Record<string, unknown>;
    const out = item['kind'] === 'snapshot' ? t3.snapshot(item['projection'], Number(item['snapshotSequence'])) : t3.take(value);
    for (const event of out) {
      events.push(event);
      thread = reduceThread(thread, event, (clock += 1));
    }
  }
  return { thread, events, t3 };
}

test('a run that asks before it writes a file (run3): the request stands under the call, then goes; the turn ends with its usage', () => {
  const { thread, events } = translate('run3');
  // T3 readying the folder is not said (it is only when it fails).
  assert.deepEqual(thread.entries.map((entry) => entry.kind), ['user', 'thinking', 'tool', 'text']);
  const edit = thread.entries[2];
  assert.equal(edit?.kind === 'tool' ? `${edit.tool} ${edit.title} ${edit.status}` : '', 'edit spike.txt done');
  const asked = events.find((event) => event.type === 'request');
  assert.ok(asked && asked.type === 'request' && asked.request.kind === 'permission');
  assert.equal(asked.request.kind === 'permission' ? asked.request.entry : null, edit?.id);
  // T3's four answers (its Approve, Decline, and under More: Always allow this session, Cancel), as Mozel's choices.
  assert.deepEqual(asked.request.kind === 'permission' ? asked.request.choices.map((choice) => choice.option) : [], ['accept', 'acceptForSession', 'decline', 'cancel']);
  assert.ok(events.some((event) => event.type === 'request-gone' && event.id === asked.request.id));
  assert.equal(thread.status, 'idle');
  assert.equal(thread.requests.length, 0);
  assert.deepEqual(thread.turns.map((turn) => [turn.status, turn.usage, turn.files]), [['completed', { input: 89197, output: 455, cached: 72855 }, 1]]);
  assert.equal(thread.access, 'supervised');
  assert.equal(thread.model, 'claude-haiku-5-5');
  const last = thread.entries.at(-1);
  assert.equal(last?.kind === 'text' ? last.text : '', 'written.');
});

test('two runs (run-two): what the first said is in the snapshot, the second comes as events, its command once', () => {
  const { thread, t3 } = translate('run-two');
  assert.equal(thread.turns.length, 2);
  assert.deepEqual(thread.turns.map((turn) => turn.usage), [{ input: 41813, output: 83, cached: 0 }, { input: 93043, output: 152, cached: 77837 }]);
  const commands = thread.entries.filter((entry) => entry.kind === 'tool' && entry.tool === 'command');
  assert.deepEqual(commands.map((entry) => (entry.kind === 'tool' ? entry.title : '')), ['echo spike-ok']);
  // T3 left the command's output out of the stream: it is asked for (getTurnItem).
  assert.equal(t3.omittedOutputs().length, 1);
  assert.deepEqual(thread.entries.filter((entry) => entry.kind === 'user').map((entry) => (entry.kind === 'user' ? entry.text.slice(0, 20) : '')), ['Count from 1 to 40, ', 'Run this shell comma']);
});

test('a long answer comes in parts while it streams (real T3): each part is the whole text so far, the last one done', () => {
  const { thread, events } = translate('long');
  const parts = events.filter((event) => event.type === 'text');
  assert.equal(parts.length, 5);
  assert.deepEqual(parts.map((event) => (event.type === 'text' ? [event.text.length, event.append, event.done] : [])), [[351, false, false], [501, false, false], [609, false, false], [743, false, false], [850, false, true]]);
  const said = thread.entries.filter((entry) => entry.kind === 'text');
  assert.equal(said.length, 1);
  assert.equal(said[0]?.kind === 'text' ? said[0].streaming : true, false);
  // Its reasoning streamed the same way, ahead of it.
  assert.ok(events.filter((event) => event.type === 'thinking').length >= 5);
});

test('a question of the agent’s (real T3): its options as Mozel’s question card, gone once answered, and the answer said', () => {
  const { thread, events } = translate('question');
  const asked = events.find((event) => event.type === 'request');
  assert.ok(asked?.type === 'request' && asked.request.kind === 'question');
  assert.deepEqual(asked.request.kind === 'question' ? asked.request.questions.map((q) => [q.question, q.options.map((o) => o.label), q.multi]) : [], [['Which colour do you prefer?', ['Red', 'Blue'], false]]);
  assert.ok(events.some((event) => event.type === 'request-gone' && event.id === asked.request.id));
  const last = thread.entries.at(-1);
  assert.equal(last?.kind === 'text' ? last.text : '', 'Blue');
});

test('a question answered (real T3): its call is one row that says what was asked and what the user chose', () => {
  const { thread } = translate('question');
  const rows = thread.entries.filter((entry) => entry.kind === 'tool');
  assert.deepEqual(rows.map((entry) => (entry.kind === 'tool' ? [entry.name, entry.tool, entry.title, entry.output, entry.status] : [])), [['AskUserQuestion', 'question', 'Which colour do you prefer?', 'Blue', 'done']]);
});

test('a plan (real T3, plan mode): Mozel’s plan card while it waits; built from Mozel, the card goes and does not come back', () => {
  const { thread, events } = translate('plan');
  const shown = events.filter((event) => event.type === 'request');
  assert.deepEqual(shown.map((event) => (event.type === 'request' ? event.request.kind : '')), ['plan']);
  assert.ok(events.some((event) => event.type === 'request-gone'));
  assert.deepEqual(thread.turns.map((turn) => turn.status), ['completed', 'completed']);
  assert.equal(thread.requests.length, 0);
  assert.equal(thread.status, 'idle');
  assert.equal(thread.plan, false);
  assert.ok(thread.entries.some((entry) => entry.kind === 'tool' && entry.title === 'CONTRIBUTING.md'));
});

test('a web search asked about (T3 calls it a command): its call is a web search, so the request is the web', () => {
  // run3 with its call made a web search, as T3's Claude adapter sends WebSearch and WebFetch (requestKind "command").
  const asWeb = (value: unknown): unknown => JSON.parse(JSON.stringify(value).replaceAll('"type":"file_change"', '"type":"web_search"').replaceAll('"requestKind":"file-change"', '"requestKind":"command"').replaceAll('"kind":"file-change"', '"kind":"command"'));
  const { events } = translate('run3', asWeb);
  const asked = events.find((event) => event.type === 'request');
  assert.deepEqual(asked?.type === 'request' && asked.request.kind === 'permission' ? [asked.request.tool, asked.request.name] : null, ['web', 'Web']);
  // And a command is still a command.
  const { events: plain } = translate('run3', (value) => JSON.parse(JSON.stringify(value).replaceAll('"requestKind":"file-change"', '"requestKind":"command"').replaceAll('"kind":"file-change"', '"kind":"command"')));
  const command = plain.find((event) => event.type === 'request');
  assert.equal(command?.type === 'request' && command.request.kind === 'permission' ? command.request.tool : null, 'command');
});

test('an approval without options (real T3, Claude) offers what T3’s own card offers: Once and This session, never Always', () => {
  // T3's Claude adapter takes only accept and acceptForSession as an allow: answered acceptAlways, it told Claude
  // "User declined tool execution." T3's own card offers no Always then.
  const stopsOf = (events: AgentEvent[]): Array<[string, boolean]> => {
    const asked = events.find((event) => event.type === 'request');
    return asked?.type === 'request' && asked.request.kind === 'permission' ? (asked.request.reach?.stops ?? []).map((stop) => [stop.id, stop.off !== true]) : [];
  };
  assert.deepEqual(stopsOf(translate('run3').events), [['once', true], ['conversation', true], ['everywhere', false]]);
  // Where a request names its options and Always is among them, the stop is there.
  const offered = [{ decision: 'accept', label: 'Approve' }, { decision: 'acceptForSession', label: 'This session' }, { decision: 'acceptAlways', label: 'Always' }, { decision: 'decline', label: 'Decline' }];
  const withOptions = (value: unknown): unknown => JSON.parse(JSON.stringify(value).replaceAll('"type":"approval_request"', `"type":"approval_request","options":${JSON.stringify(offered)}`));
  assert.deepEqual(stopsOf(translate('run3', withOptions).events), [['once', true], ['conversation', true], ['everywhere', true]]);
});

test('a message sent while a run waits for an approval (real T3): it waits as a queued message, then is the next turn', () => {
  const { thread, events } = translate('real1');
  const queues = events.filter((event) => event.type === 'queue').map((event) => (event.type === 'queue' ? event.queue.map((one) => one.text.slice(0, 20)) : []));
  assert.deepEqual(queues, [[], [''], ['Run this shell comma'], []]);
  assert.deepEqual(thread.turns.map((turn) => turn.status), ['completed', 'completed']);
  assert.equal(thread.queue.length, 0);
});

test('a run stopped from Mozel (real T3): the turn is interrupted and the stop is said once', () => {
  const { thread } = translate('stop');
  assert.deepEqual(thread.turns.map((turn) => turn.status), ['interrupted']);
  // T3's own divider for a stopped run: one thin line with its words.
  assert.deepEqual(thread.entries.filter((entry) => entry.kind === 'notice').map((entry) => (entry.kind === 'notice' ? [entry.text, entry.divider === true] : '')), [['Run interrupted · Stopped by user', true]]);
});

test('an event had already (a resubscription from an earlier point) changes nothing; a new snapshot tells the whole thread again', () => {
  const values = streamOf('run-two', 'orchestration.subscribeThread');
  const t3 = new T3Thread();
  const snap = values[0] as Record<string, unknown>;
  t3.snapshot(snap['projection'], Number(snap['snapshotSequence']));
  for (const value of values.slice(1)) t3.take(value);
  for (const value of values.slice(1)) assert.deepEqual(t3.take(value), []);
  const again = t3.snapshot(snap['projection'], Number(snap['snapshotSequence']));
  assert.ok(again.some((event) => event.type === 'turn-started'));
});

test('the shell: a request that blocks waits for the user; a run at work works; a run that ended after the last visit is unread', () => {
  const base = { id: 'aaaaaaaa-0000-0000-0000-000000000001', projectId: 'p', title: 'T', providerInstanceId: 'claudeAgent', modelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' }, status: 'idle', createdAt: '2026-11-23T00:00:00.000Z', updatedAt: '2026-11-23T00:00:00.000Z' };
  const waiting = summaryOfLine(lineOf({ ...base, pendingRuntimeRequest: { id: 'r1', kind: 'file-change', createdAt: '2026-11-23T00:00:01.000Z' }, activityRunStatus: 'running' }, 'active')!, '/p');
  assert.deepEqual([waiting.status, waiting.waiting, waiting.ask?.kind], ['waiting', 1, 'permission']);
  const working = summaryOfLine(lineOf({ ...base, activityRunStatus: 'running' }, 'active')!, '/p');
  assert.equal(working.status, 'working');
  const unread = summaryOfLine(lineOf({ ...base, latestRunCompletedAt: '2026-11-23T00:00:05.000Z', lastVisitedAt: '2026-11-23T00:00:01.000Z', latestVisibleMessage: { id: 'm', role: 'assistant', text: 'Done.', updatedAt: '2026-11-23T00:00:05.000Z' } }, 'active')!, '/p');
  assert.deepEqual([unread.status, unread.unseen, unread.lastSaid], ['idle', true, 'Done.']);
  const failed = summaryOfLine(lineOf({ ...base, status: 'failed', lastError: 'The provider failed' }, 'active')!, '/p');
  assert.deepEqual([failed.status, failed.failed], ['failed', 'The provider failed']);
  assert.equal(lineOf({ ...base, settledOverride: 'settled', settledAt: '2026-11-23T00:00:09.000Z' }, 'active')!.settled, Date.parse('2026-11-23T00:00:09.000Z'));
  // T3's row states: pinned with its order, auto-settle off ("Never"), tags, the linked pull request.
  const line = lineOf({ ...base, pinnedAt: '2026-11-23T00:00:02.000Z', pinOrderKey: 'a0', autoSettleDisabledAt: '2026-11-23T00:00:03.000Z', tags: ['review', 7], pullRequests: [{ number: 12, url: 'https://example.invalid/pr/12', state: 'open' }] }, 'active')!;
  assert.deepEqual([line.pinned, line.pinOrder, line.autoSettle, line.tags, line.pullRequest], [true, 'a0', false, ['review'], { number: 12, url: 'https://example.invalid/pr/12', state: 'open' }]);
  const plain = lineOf(base, 'active')!;
  assert.deepEqual([plain.pinned, plain.pinOrder, plain.autoSettle, plain.tags, plain.pullRequest], [false, null, true, [], null]);
});

test('T3’s snooze presets as its own menu shows them, and a time of the user’s for its Custom…', () => {
  // A Sunday at 10:00 (local): In 1 hour, In 3 hours, This evening, Tomorrow 9:00; the Monday preset wakes in the same minute and is shown once.
  const sunday = new Date(2026, 10, 22, 10, 0, 0, 0).getTime();
  const times = t3SnoozeTimes(undefined, sunday);
  assert.deepEqual(times.map((time) => [time.id, time.label]), [
    ['after:60', 'In 1 hour'],
    ['after:180', 'In 3 hours'],
    ['at:today:18:00', 'This evening'],
    ['at:tomorrow:09:00', 'Tomorrow'],
  ]);
  assert.equal(times[2]!.until, new Date(2026, 10, 22, 18, 0, 0, 0).getTime());
  assert.equal(times[3]!.until, new Date(2026, 10, 23, 9, 0, 0, 0).getTime());
  // A Monday at 19:00: the evening has passed and is left out; Monday 9:00 is "Next week", a week on.
  const monday = new Date(2026, 10, 23, 19, 0, 0, 0).getTime();
  const later = t3SnoozeTimes(undefined, monday);
  assert.deepEqual(later.map((time) => time.label), ['In 1 hour', 'In 3 hours', 'Tomorrow', 'Next week']);
  assert.equal(later[3]!.until, new Date(2026, 10, 30, 9, 0, 0, 0).getTime());
  // T3's settings name the presets: "In 2 days" (minutes that are whole days), a weekday by name, "Next Friday" a week on.
  const friday = new Date(2026, 10, 27, 10, 0, 0, 0).getTime();
  assert.deepEqual(t3SnoozeTimes([{ kind: 'after', minutes: 2880 }, { kind: 'at', day: 'wednesday', time: '14:30' }, { kind: 'at', day: 'friday', time: '09:00' }], friday).map((time) => [time.label, time.when]), [
    ['In 2 days', `${new Date(friday + 2 * 86_400_000).toLocaleDateString([], { weekday: 'short' })} ${new Date(friday + 2 * 86_400_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`],
    ['Wednesday', new Date(2026, 11, 2, 14, 30).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })],
    ['Next Friday', new Date(2026, 11, 4, 9, 0).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })],
  ]);
  // Custom times, as a person writes them.
  assert.equal(readSnoozeUntil('in 2 hours', sunday), sunday + 2 * 3_600_000);
  assert.equal(readSnoozeUntil('in 45 min', sunday), sunday + 45 * 60_000);
  assert.equal(readSnoozeUntil('tomorrow 14:00', sunday), new Date(2026, 10, 23, 14, 0).getTime());
  assert.equal(readSnoozeUntil('tomorrow', sunday), new Date(2026, 10, 23, 9, 0).getTime());
  assert.equal(readSnoozeUntil('friday 9:30', sunday), new Date(2026, 10, 27, 9, 30).getTime());
  assert.equal(readSnoozeUntil('18:30', sunday), new Date(2026, 10, 22, 18, 30).getTime());
  assert.equal(readSnoozeUntil('9:00', sunday), new Date(2026, 10, 23, 9, 0).getTime());
  assert.equal(readSnoozeUntil('2026-11-25 09:00', sunday), new Date(2026, 10, 25, 9, 0).getTime());
  assert.equal(readSnoozeUntil('2026-11-25', sunday), new Date(2026, 10, 25, 9, 0).getTime());
  assert.equal(readSnoozeUntil('yesterday', sunday), null);
  assert.equal(readSnoozeUntil('2026-11-21 09:00', sunday), null);
  assert.equal(readSnoozeUntil('', sunday), null);
});

test('a project’s icon of T3’s as Mozel’s: an emoji or letters as its glyph, a named icon as Mozel’s own of that name', () => {
  const ids = new Set(['book', 'code', 'terminal', 'star']);
  const project = (projectIcon: unknown) => projectOf({ id: 'p', title: 'lighthouse', workspaceRoot: '/w', projectIcon })!;
  assert.deepEqual(markOfT3(project({ kind: 'emoji', emoji: '🚀' }), ids), { glyph: '🚀' });
  assert.deepEqual(markOfT3(project({ kind: 'monogram', text: 'LH', color: 'teal' }), ids), { glyph: 'LH' });
  assert.deepEqual(markOfT3(project({ kind: 'lucide', name: 'book-open', color: 'blue' }), ids), { icon: 'book' });
  assert.deepEqual(markOfT3(project({ kind: 'lucide', name: 'star', color: 'blue' }), ids), { icon: 'star' });
  assert.deepEqual(markOfT3(project({ kind: 'lucide', name: 'rocket', color: 'blue' }), ids), { glyph: 'L' });
  // An older lucide icon that carries letters is the letters (T3's own reading).
  assert.deepEqual(markOfT3(project({ kind: 'lucide', name: 'folder', color: 'red', monogramText: 'MZ' }), ids), { glyph: 'MZ' });
  assert.equal(markOfT3(project(null), ids), null);
});

// ----- the link, against the stand-in ---------------------------------------------------------------------

const until = async (what: () => boolean, ms = 6000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

async function linked(options: Parameters<typeof startFakeT3>[0] = {}): Promise<{ fake: FakeT3; link: T3Link; states: T3StateView[]; events: Array<{ threadId: string; seq: number; event: AgentEvent }>; dir: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-t3-'));
  const fake = await startFakeT3({ home: path.join(dir, 'home'), delayMs: 2, ...options });
  const states: T3StateView[] = [];
  const events: Array<{ threadId: string; seq: number; event: AgentEvent }> = [];
  const link = new T3Link({
    home: () => path.join(dir, 'home'),
    credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => Buffer.from(plain).toString('base64'), open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8') }),
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel test',
    version: '0.0.0',
    stateChanged: (state) => states.push(state),
    listChanged: () => undefined,
    event: (threadId, seq, event) => events.push({ threadId, seq, event }),
    retryMs: 50,
  });
  link.setEnabled(true);
  await until(() => link.state().kind === 'needs-pairing');
  await link.pairWith(fake.pairingLink());
  await until(() => link.state().kind === 'connected');
  return {
    fake,
    link,
    states,
    events,
    dir,
    close: async () => {
      link.shutdown();
      await fake.stop();
    },
  };
}

const textsOf = (thread: AgentThread | undefined): string[] => (thread?.entries ?? []).filter((entry) => entry.kind === 'user').map((entry) => (entry.kind === 'user' ? entry.text : ''));

test('the link pairs with a DPoP-bound token, lists T3’s threads in their project, and opens one with its history', async () => {
  const { fake, link, close } = await linked();
  try {
    assert.deepEqual(fake.tokenKinds(), ['dpop']);
    // The four scopes of decision 0015 asked and granted; nothing of settings, providers or the files.
    assert.equal(fake.commands.find((one) => one['type'] === 'paired')?.['scope'], 'orchestration:read orchestration:operate source-control:write diagnostics:read');
    assert.deepEqual(link.state().scopes, ['orchestration:read', 'orchestration:operate', 'source-control:write', 'diagnostics:read']);
    assert.deepEqual(link.lacking(), []);
    assert.deepEqual(link.threads().map((line) => [line.title, line.root]), [['spike one', '/tmp/t3-fixture/proj'], ['spike approval claudeAgent', '/tmp/t3-fixture/proj']]);
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    assert.deepEqual(textsOf(link.thread(a)).map((words) => words.slice(0, 12)), ['Count from 1', 'Run this she']);
  } finally {
    await close();
  }
});

test('a message from another client of T3 appears live, in order, once; one sent from Mozel reaches T3', async () => {
  const { fake, link, events, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await fake.otherClientSends(fake.threadIds.a, 'From another client');
    await until(() => link.thread(a)?.status === 'idle' && (link.thread(a)?.turns.length ?? 0) === 3);
    await link.send(a, { text: 'From Mozel', steer: false });
    await until(() => (link.thread(a)?.turns.length ?? 0) === 4 && link.thread(a)?.status === 'idle');
    assert.deepEqual(textsOf(link.thread(a)).slice(2), ['From another client', 'From Mozel']);
    const sent = fake.commands.find((one) => one['type'] === 'message.dispatch');
    assert.equal(sent?.['text'], 'From Mozel');
    assert.deepEqual(sent?.['dispatchMode'], { type: 'start_immediately' });
    // The page's numbers follow one another (a gap means "read it again", and is made only when the thread is made anew).
    const seqs = events.filter((one) => one.threadId === a).map((one) => one.seq);
    for (let i = 1; i < seqs.length; i += 1) assert.ok(seqs[i]! > seqs[i - 1]!);
    const ids = link.thread(a)!.entries.map((entry) => entry.id);
    assert.equal(ids.length, new Set(ids).size);
  } finally {
    await close();
  }
});

test('an approval asked in T3 stands in Mozel; answered here it reaches T3 with the decision, and the run goes on', async () => {
  const { fake, link, close } = await linked();
  try {
    const b = `t3-${fake.threadIds.b}`;
    link.view(b);
    await until(() => (link.thread(b)?.turns.length ?? 0) === 1);
    void fake.approvalWaits(fake.threadIds.b, 'Write the file');
    await until(() => (link.thread(b)?.requests.length ?? 0) === 1);
    assert.equal(link.thread(b)?.status, 'waiting');
    assert.equal(link.summaries().find((one) => one.id === b)?.waiting, 1);
    const request = link.thread(b)!.requests[0]!;
    await link.answer(b, { requestId: request.id, choice: 'allow-session', option: 'acceptForSession' });
    await until(() => link.thread(b)?.requests.length === 0 && link.thread(b)?.status === 'idle');
    const respond = fake.commands.find((one) => one['type'] === 'runtime-request.respond');
    assert.equal(respond?.['decision'], 'acceptForSession');
    assert.deepEqual(link.thread(b)!.turns.map((turn) => turn.status), ['completed', 'completed']);
  } finally {
    await close();
  }
});

test('a refusal with words goes to T3 as its feedback; an approval answered in T3 leaves Mozel at once', async () => {
  const { fake, link, close } = await linked();
  try {
    const b = `t3-${fake.threadIds.b}`;
    link.view(b);
    await until(() => (link.thread(b)?.turns.length ?? 0) === 1);
    void fake.approvalWaits(fake.threadIds.b, 'Write the file');
    await until(() => (link.thread(b)?.requests.length ?? 0) === 1);
    await link.answer(b, { requestId: link.thread(b)!.requests[0]!.id, choice: 'deny', text: 'Not that file' });
    const respond = fake.commands.find((one) => one['type'] === 'runtime-request.respond');
    assert.deepEqual([respond?.['decision'], respond?.['feedback']], ['decline', 'Not that file']);
    await until(() => link.thread(b)?.requests.length === 0);
    void fake.approvalWaits(fake.threadIds.b, 'Write it again');
    await until(() => (link.thread(b)?.requests.length ?? 0) === 1);
    await fake.answeredElsewhere(fake.threadIds.b);
    await until(() => link.thread(b)?.requests.length === 0 && link.thread(b)?.status === 'idle');
  } finally {
    await close();
  }
});

test('the socket drops (a Mac that slept): Mozel connects again and catches up from its last event, nothing lost or doubled', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    fake.drop();
    await fake.otherClientSends(fake.threadIds.a, 'Said while the socket was down');
    await until(() => link.state().kind === 'connected' && (link.thread(a)?.turns.length ?? 0) === 3 && link.thread(a)?.status === 'idle');
    assert.deepEqual(textsOf(link.thread(a)).slice(2), ['Said while the socket was down']);
    const ids = link.thread(a)!.entries.map((entry) => entry.id);
    assert.equal(ids.length, new Set(ids).size);
  } finally {
    await close();
  }
});

test('T3 quits and starts again: not running is said, and Mozel comes back by itself', async () => {
  const { fake, link, dir, close } = await linked();
  try {
    await fake.stop();
    await until(() => link.state().kind === 'not-running' || link.state().kind === 'connecting');
    await until(() => link.state().kind === 'not-running');
    const again = await startFakeT3({ home: path.join(dir, 'home'), delayMs: 2 });
    try {
      // A new server is another environment's database here (the stand-in keeps no pairing): it asks for a new link.
      await until(() => link.state().kind === 'connected' || link.state().kind === 'needs-pairing', 8000);
    } finally {
      await again.stop();
    }
  } finally {
    await close().catch(() => undefined);
  }
});

test('a server of another protocol is refused in words, not in silence', async () => {
  const { fake, link, close } = await linked();
  try {
    fake.setProtocol(3);
    fake.drop();
    await until(() => link.state().kind === 'protocol');
    assert.match(link.state().said, /protocol 3/);
  } finally {
    await close();
  }
});

test('T3’s own changes: a rename shows, an archived or deleted thread leaves Mozel’s list', async () => {
  const { fake, link, close } = await linked();
  try {
    fake.renameElsewhere(fake.threadIds.a, 'Renamed in T3');
    await until(() => link.threads().some((line) => line.title === 'Renamed in T3'));
    fake.archiveElsewhere(fake.threadIds.b);
    await until(() => !link.threads().some((line) => line.id === fake.threadIds.b));
    fake.deleteElsewhere(fake.threadIds.a);
    await until(() => link.threads().length === 0);
  } finally {
    await close();
  }
});

test('a branch T3 made (its fork, recorded on the user’s T3): an empty projection that names its parent and the run', () => {
  const frames = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 't3', 'fork-snapshot.json'), 'utf8')) as Array<Record<string, unknown>>;
  const snap = frames.find((one) => one['kind'] === 'snapshot')!;
  const t3 = new T3Thread();
  const events = t3.snapshot(snap['projection'], Number(snap['snapshotSequence']));
  assert.equal(events.filter((event) => event.type === 'turn-started').length, 0);
  assert.deepEqual(t3.thread?.forkedFrom, { threadId: 'mcp:44761c03-bb94-4c87-9c4c-501a641c676e', runId: 'run:thread:mcp%3A44761c03-bb94-4c87-9c4c-501a641c676e:ordinal:1' });
  assert.equal(t3.thread?.title, 'Mozel test main A (branch)');
});

test('T3’s row commands from Mozel (pin, snooze, wake, mark unread, auto-settle, archive, unarchive, fork, delete) change T3’s list, and the list comes back changed', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    const sent = (type: string) => fake.commands.filter((one) => one['type'] === type);
    await link.pin(a, true);
    assert.equal(sent('thread.pin').length, 1);
    await until(() => link.line(a)?.pinned === true);
    await link.pin(a, false);
    await until(() => link.line(a)?.pinned === false);
    const wake = Date.now() + 3_600_000;
    await link.snooze(a, wake);
    assert.equal(sent('thread.snooze')[0]!['snoozedUntil'], new Date(wake).toISOString());
    await until(() => link.line(a)?.snoozedUntil === wake);
    assert.equal(link.summaries().find((one) => one.id === a)?.snooze, wake);
    await link.snooze(a, null);
    assert.deepEqual(sent('thread.unsnooze')[0]!['reason'], 'user');
    await until(() => link.line(a)?.snoozedUntil === null);
    await assert.rejects(link.snooze(a, Date.now() - 1), /after now/);
    // Mark unread: T3 moves the visit to a millisecond before the last run's end; the summary says unread.
    await link.seen(a);
    await until(() => link.summaries().find((one) => one.id === a)?.unseen === false);
    await link.markUnread(a);
    await until(() => link.summaries().find((one) => one.id === a)?.unseen === true);
    await link.autoSettle(a, false);
    await until(() => link.line(a)?.autoSettle === false);
    await link.autoSettle(a, true);
    await until(() => link.line(a)?.autoSettle === true);
    // A branch (T3's fork): a new thread of the project, with the source's words.
    const made = await link.fork(a, null);
    assert.equal(sent('thread.fork')[0]!['sourceThreadId'], fake.threadIds.a);
    assert.deepEqual(sent('thread.fork')[0]!['sourcePoint'], { type: 'latest_stable' });
    await until(() => link.line(made) !== null);
    assert.equal(link.line(made)?.title, 'spike one (branch)');
    link.view(made);
    await until(() => (link.thread(made)?.turns.length ?? 0) === 2);
    // Archived: out of the list, in `archivedOf`; back with unarchive; gone with delete.
    await link.archive(made);
    await until(() => link.threads().every((line) => line.threadId !== made) && link.archivedOf(fake.projectRoot).some((one) => one.threadId === made));
    await link.unarchive(made);
    await until(() => link.threads().some((line) => line.threadId === made) && link.archivedOf(fake.projectRoot).length === 0);
    await link.remove(made);
    await until(() => link.line(made) === null);
    assert.equal(fake.shellOf(made.slice(3)), null);
  } finally {
    await close();
  }
});

test('a project archived from Mozel is T3’s own Archive (projects.mutate, project.update with archived), and comes back with Unarchive', async () => {
  const { fake, link, close } = await linked();
  try {
    const sent = () => fake.commands.filter((one) => one['type'] === 'project.update');
    const project = link.projectOfRoot(fake.projectRoot)!;
    assert.ok(project);
    await link.archiveProject(project.id, true);
    // T3's contract (packages/contracts/src/project.ts, ProjectMutation): the command's id, the project's, and only `archived`.
    assert.equal(sent().length, 1);
    assert.deepEqual(Object.keys(sent()[0]!).sort(), ['archived', 'commandId', 'projectId', 'type']);
    assert.equal(sent()[0]!['projectId'], project.id);
    assert.equal(sent()[0]!['archived'], true);
    assert.match(String(sent()[0]!['commandId']), /^[0-9a-f-]{36}$/);
    await until(() => link.archivedProjects().some((one) => one.id === project.id));
    assert.equal(link.projectOfRoot(fake.projectRoot), null);
    assert.ok(link.projectList().every((one) => one.id !== project.id));
    // Threads and files are kept: its threads are still T3's active ones.
    assert.equal(link.threads().filter((line) => line.root === fake.projectRoot).length, 2);
    await link.archiveProject(project.id, false);
    assert.equal(sent()[1]!['archived'], false);
    await until(() => link.archivedProjects().length === 0 && link.projectOfRoot(fake.projectRoot)?.id === project.id);
    await assert.rejects(link.archiveProject('no-such-project', true), /does not list/);
  } finally {
    await close();
  }
});

test('a thread started in Mozel lands in its T3 project with T3’s own defaults', async () => {
  const { fake, link, close } = await linked();
  try {
    const id = await link.launch({ root: fake.projectRoot, text: 'A new thread from Mozel' });
    const launched = fake.commands.find((one) => one['type'] === 'launchThread');
    assert.equal(launched?.['projectId'], fake.projectId);
    assert.equal(launched?.['runtimeMode'], 'full-access');
    // No default in T3's settings (the recording's): the first ready provider's own default model.
    assert.deepEqual(launched?.['modelSelection'], { instanceId: 'codex', model: 'gpt-6-astra', options: [] });
    await until(() => link.threads().some((line) => line.threadId === id));
  } finally {
    await close();
  }
});

test('a long thread opens on its last turns and reads the older ones behind them', async () => {
  const { fake, link, events, close } = await linked({ historyPage: 4 });
  try {
    await fake.grow(fake.threadIds.a, 9);
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) >= 4);
    await until(() => link.thread(a)?.turns.length === 11);
    assert.equal(textsOf(link.thread(a))[0]?.slice(0, 12), 'Count from 1');
    // Each page made the thread anew: the page was told to read it again (a skipped number), more than once.
    assert.ok(events.filter((one) => one.threadId === a && one.event.type === 'background').length >= 2);
  } finally {
    await close();
  }
});

test('a project with neither an icon nor a favicon wears the two letters T3’s own clients draw for it', () => {
  // As T3's projectIdentity.ts makes them (read from its source; T3's own client shows "Mozel test" as MT).
  assert.equal(t3Monogram('Mozel test'), 'MT');
  assert.equal(t3Monogram('notebook'), 'NK');
  assert.equal(t3Monogram('Side_Project'), 'SP');
  assert.equal(t3Monogram('app2 web'), 'A2');
  assert.equal(t3Monogram('  '), 'PR');
  assert.equal(t3Monogram('日本語 プロジェクト'), '日プ');
});

test('a thread T3 made through its command line or its MCP server (`mcp:<uuid>`) has an id Mozel takes, and back', () => {
  // T3's `t3 thread start` names its thread `mcp:<uuid>`; the colon is no character of Mozel's ids, so it is written
  // `_3a` on Mozel's side and read back.
  const made = 'mcp:9b63c38e-6524-4608-921d-07bee4c00af4';
  const ours = mozelThreadId(made);
  assert.equal(ours, 't3-mcp_3a9b63c38e-6524-4608-921d-07bee4c00af4');
  assert.match(ours, ID_PATTERN);
  assert.ok(ours.length <= 64);
  assert.equal(isT3Thread(ours), true);
  assert.equal(t3ThreadIdOf(ours), made);
  // A UUID, what T3's own clients make, stays as it is (rows kept before keep their ids).
  assert.equal(mozelThreadId('ba62a9a6-612d-4d49-98dd-5bc99873457a'), 't3-ba62a9a6-612d-4d49-98dd-5bc99873457a');
  // `_` and other characters go and come back; a written form that is not the canonical one is no T3 thread.
  for (const id of ['a_b', 'x:y/z', 'é']) assert.equal(t3ThreadIdOf(mozelThreadId(id)), id);
  assert.equal(t3ThreadIdOf('t3-mcp_3A9b63'), null);
  assert.equal(t3ThreadIdOf('t3-a_zz'), null);
  assert.equal(isT3Thread('t3-mcp:9b63'), false);
});

// ----- writing and answering as in T3 Code ---------------------------------------------

test('the composer’s catalog: the folder’s commands and skills over the machine’s, as T3’s composer lists them', async () => {
  const { fake, link, close } = await linked({ catalog: { commands: ['compact', 'machine-only'], folderCommands: ['compact', { name: 'summarize', description: 'One line (project)', input: { hint: '<topic>' } }], skills: ['lolo'], folderSkills: ['hello', 'lolo', { name: 'agent-only', path: '/x', enabled: true, userInvocable: false }, { name: 'off', path: '/y', enabled: false }] } });
  try {
    const a = `t3-${fake.threadIds.a}`;
    const view = link.view(a)!;
    assert.deepEqual(view.catalog.commands.map((one) => [one.name, one.hint]), [['compact', ''], ['summarize', '<topic>']]);
    assert.deepEqual(view.catalog.skills?.map((one) => [one.name, one.scope]), [['hello', 'project'], ['lolo', 'project']]);
    assert.deepEqual([view.capabilities.followUp, view.capabilities.limit, view.capabilities.fresh], ['steer', 120_000, 'next']);
  } finally {
    await close();
  }
});

test('a question of two (T3’s AskUserQuestion): one card of two questions, choice-only and dismissible as T3 says; dismissed, T3’s own command goes', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    void fake.questionWaits(fake.threadIds.a, 'Ask me two things', { two: true, choiceOnly: true, dismissible: true });
    await until(() => (link.thread(a)?.requests.length ?? 0) === 1);
    const request = link.thread(a)!.requests[0]!;
    assert.ok(request.kind === 'question');
    if (request.kind !== 'question') return;
    assert.deepEqual(request.questions.map((q) => [q.header, q.options.map((o) => o.label), q.multi, q.custom]), [['Colour', ['Red', 'Blue'], false, false], ['Fruit', ['Apple', 'Pear', 'Plum'], true, false]]);
    assert.equal(request.dismissible, true);
    await link.answer(a, { requestId: request.id, choice: 'deny' });
    const dismissed = fake.commands.find((one) => one['type'] === 'thread.user-input.dismiss');
    assert.equal(dismissed?.['threadId'], fake.threadIds.a);
    await until(() => link.thread(a)?.requests.length === 0);
  } finally {
    await close();
  }
});

test('answers of two questions go to T3 at once: the words typed for one, the options of the other (a list for several)', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    void fake.questionWaits(fake.threadIds.a, 'Ask me two things', { two: true });
    await until(() => (link.thread(a)?.requests.length ?? 0) === 1);
    const request = link.thread(a)!.requests[0]!;
    assert.ok(request.kind === 'question' && request.dismissible === undefined && request.questions.every((q) => q.custom === undefined));
    const [colour, fruit] = request.kind === 'question' ? request.questions : [];
    await link.answer(a, { requestId: request.id, answers: { [colour!.id]: ['Green, actually'], [fruit!.id]: ['Apple', 'Plum'] } });
    const respond = fake.commands.find((one) => one['type'] === 'runtime-request.respond');
    assert.deepEqual(respond?.['answers'], { 'Which colour?': 'Green, actually', 'Which fruits?': ['Apple', 'Plum'] });
    await until(() => link.thread(a)?.requests.length === 0 && link.thread(a)?.status === 'idle');
  } finally {
    await close();
  }
});

test('/clear armed: the next message carries T3’s freshContext and waits for the run rather than steering into it; one over 120,000 characters is refused', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await link.send(a, { text: 'Begin anew', steer: true, fresh: true });
    const sent = fake.commands.find((one) => one['type'] === 'message.dispatch');
    assert.equal(sent?.['freshContext'], true);
    assert.deepEqual(sent?.['dispatchMode'], { type: 'start_immediately' });
    await assert.rejects(link.send(a, { text: 'x'.repeat(120_001), steer: false }), /Prompt is 1 character over the 120,000-character limit/);
  } finally {
    await close();
  }
});

// ----- phase 1 of decision 0015: the link widened once ---------------------------------------------------

test('the link asks the four scopes; a grant that lacks one is said, and what needs it is refused in words', async () => {
  const { link, close } = await linked({ grant: 'orchestration:read orchestration:operate' });
  try {
    assert.deepEqual(link.lacking(), ['source-control:write', 'diagnostics:read']);
    assert.deepEqual(link.state().scopes, ['orchestration:read', 'orchestration:operate']);
    await assert.rejects(() => link.usage({ sinceDay: '2026-11-01', untilDay: '2026-11-23', timeZone: 'Asia/Tokyo' }), /has not granted Mozel diagnostics:read: pair again/);
    await assert.rejects(() => link.removeWorktree('/tmp/x', '/tmp/x/wt'), /source-control:write/);
    // Reads need neither.
    assert.deepEqual(await link.listRefs('/tmp/x'), [{ name: 'main', kind: 'local' }]);
  } finally {
    await close();
  }
});

test('whyNot says in words why nothing can begin: off, not paired, not running; nothing while connected', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-t3-'));
  const link = new T3Link({ home: () => path.join(dir, 'home'), credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => plain, open: (sealed) => sealed }), fetch: (url, init) => fetch(url, init), socket: (url) => new WebSocket(url), label: 'Mozel test', version: '0.0.0', stateChanged: () => undefined, listChanged: () => undefined, event: () => undefined, retryMs: 50 });
  assert.equal(link.whyNot(), 'Conversations need T3 Code: turn it on in Settings › Agents');
  await assert.rejects(() => link.launch({ text: 'x' }), /Conversations need T3 Code/);
  link.setEnabled(true);
  await until(() => link.state().kind === 'not-running');
  assert.equal(link.whyNot(), 'T3 Code is not running: open it, and Mozel connects by itself');
  link.shutdown();
  const { link: paired, close } = await linked();
  try {
    assert.equal(paired.whyNot(), null);
  } finally {
    await close();
  }
});

test('launch in its new shape: a project by id, a worktree from a ref, a title that T3 does not regenerate, tags set after', async () => {
  const { fake, link, close } = await linked();
  try {
    const id = await link.launch({ projectId: fake.projectId, text: 'Make a page', title: 'Mozel test page', instanceId: 'claudeAgent', model: 'claude-haiku-5-5', access: 'supervised', plan: true, workspace: { type: 'worktree', baseRef: 'main', branch: 'mozel/page' }, tags: ['eval:1'] });
    const launched = fake.commands.find((one) => one['type'] === 'launchThread')!;
    assert.equal(launched['title'], 'Mozel test page');
    assert.equal(launched['generateTitle'], false);
    assert.equal(launched['runtimeMode'], 'approval-required');
    assert.equal(launched['interactionMode'], 'plan');
    assert.deepEqual(launched['workspaceStrategy'], { type: 'worktree', baseRef: 'main', branch: 'mozel/page' });
    assert.deepEqual(launched['modelSelection'], { instanceId: 'claudeAgent', model: 'claude-haiku-5-5', options: [] });
    await until(() => link.line(id)?.tags.includes('eval:1') === true);
    assert.equal(link.line(id)?.branch, 'mozel/page');
    // T3 knows no project for an unknown folder.
    await assert.rejects(() => link.launch({ root: '/nowhere', text: 'x' }), /does not know this project/);
  } finally {
    await close();
  }
});

test('a thread without a project: T3’s "No project" made once, the thread in its own folder, re-homed by Make it a project', async () => {
  const { fake, link, close } = await linked();
  try {
    assert.equal(fake.scratch(), null);
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const source = { kind: 'snap-shot', capturedAt: new Date().toISOString(), appName: 'Mozel', windowTitle: 'A page', accessibleText: 'The page says hello', appIdentifier: 'com.mozel.app' };
    const id = await link.launch({ text: 'About: A page — https://example.test/\n\nWhat does it say?', title: 'A page', images: [{ mediaType: 'image/png', data: png, name: 'page.png', source }], tags: ['mozel:page'] });
    const scratch = fake.scratch()!;
    assert.equal(fake.commands.filter((one) => one['type'] === 'ensureScratch').length, 1);
    const launched = fake.commands.find((one) => one['type'] === 'launchThread')!;
    assert.equal(launched['projectId'], scratch.projectId);
    assert.deepEqual(launched['workspaceStrategy'], { type: 'root' });
    // The picture went first as T3's SnapShot (its source kept by T3), and the message names it.
    const kept = fake.commands.find((one) => one['type'] === 'persistChatAttachments')!;
    assert.equal((kept['attachments'] as Array<Record<string, unknown>>)[0]?.['name'], 'page.png');
    assert.equal(((launched['initialMessage'] as Record<string, unknown[]>)['attachments'] ?? []).length, 1);
    await until(() => link.line(id) !== null);
    assert.equal(link.isScratch(id), true);
    assert.ok((link.line(id)?.worktreePath ?? '').startsWith(scratch.root));
    // A second thread asks T3 for its "No project" no second time.
    await link.launch({ text: 'Quick chat', title: 'Quick chat' });
    assert.equal(fake.commands.filter((one) => one['type'] === 'ensureScratch').length, 1);
    // Made a project: T3's own project under its folder, the thread in it.
    const projectId = await link.createFromThread(id);
    await until(() => link.line(id)?.projectId === projectId);
    assert.equal(link.isScratch(id), false);
    assert.equal(link.projectList().find((project) => project.id === projectId)?.title, 'A page');
  } finally {
    await close();
  }
});

test('history T3 took in from an agent’s own session (run-less messages and items, v1_import) reads as turns: each user message begins one, ended as it was', () => {
  const threadId = 'import:claudeAgent:11111111-2222-4333-8444-555555555555';
  const at = (min: number) => new Date(Date.UTC(2026, 10, 27, 9, min)).toISOString();
  // As T3's AgentSessionImporter writes them (messageEvents: a message and its turn item, runId null, ordinal index + 1).
  const said = [['user', 'First question'], ['assistant', 'First answer'], ['user', 'Second question'], ['assistant', 'Second answer']] as const;
  const messages = said.map(([role, text], index) => ({ id: `${threadId}:${String(index).padStart(6, '0')}`, threadId, runId: null, role, text, attachments: [], streaming: false, createdBy: role === 'user' ? 'user' : 'agent', creationSource: 'server', createdAt: at(index), updatedAt: at(index) }));
  const turnItems = said.map(([role, text], index) => ({ id: `agent-session-import:v2:turn-item:${threadId}:${String(index).padStart(6, '0')}`, threadId, runId: null, ordinal: index + 1, status: 'completed', startedAt: at(index), completedAt: at(index), updatedAt: at(index), messageId: messages[index]!.id, text, ...(role === 'user' ? { type: 'user_message', createdBy: 'user', creationSource: 'server', inputIntent: 'turn_start', attachments: [] } : { type: 'assistant_message', streaming: false }) }));
  const t3 = new T3Thread();
  let thread = newThread({ id: 't3-x', presetId: 't3', driver: 'claude', cwd: '/work', title: '', access: 'full' }, 0);
  let clock = 0;
  for (const event of t3.snapshot({ thread: { id: threadId, title: 'Earlier', historyOrigin: 'v1_import', modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-4-7' } }, runs: [], messages, turnItems }, 4)) thread = reduceThread(thread, event, (clock += 1));
  assert.equal(thread.turns.length, 2);
  assert.deepEqual(thread.turns.map((turn) => turn.status), ['completed', 'completed']);
  assert.equal(thread.status, 'idle');
  assert.deepEqual(thread.entries.map((entry) => [entry.kind, entry.kind === 'user' || entry.kind === 'text' ? entry.text : '', entry.turn === thread.turns[0]!.id ? 0 : entry.turn === thread.turns[1]!.id ? 1 : -1]), [['user', 'First question', 0], ['text', 'First answer', 0], ['user', 'Second question', 1], ['text', 'Second answer', 1]]);
});

test('a past session taken in as T3’s own Import takes it: the scan, a project made where T3 has none, agentSessions.import of it; the thread T3 made is brought back from settled; an old one is said in words', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-t3-import-'));
  const fresh = path.join(dir, 'fresh');
  const known = path.join(dir, 'known');
  const claude = '11111111-2222-4333-8444-555555555555';
  const codex = '019a0000-1111-4222-8333-444455556666';
  const old = '33333333-2222-4333-8444-555555555555';
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const { fake, link, close } = await linked({
    agentSessions: [
      { source: 'claudeAgent', sessionId: claude, cwd: fresh, title: 'The parser, earlier', mtimeMs: Date.now() - 3_600_000, messages: [{ role: 'user', text: 'Earlier question about the parser', createdAt: at }, { role: 'assistant', text: 'An earlier answer.', createdAt: at }] },
      { source: 'codex', sessionId: codex, cwd: known, title: 'Codex in known', mtimeMs: Date.now() - 7_200_000, messages: [{ role: 'user', text: 'Hello Codex', createdAt: at }] },
      { source: 'claudeAgent', sessionId: old, cwd: known, title: 'Long ago', mtimeMs: Date.now() - 40 * 86_400_000, messages: [{ role: 'user', text: 'Long ago', createdAt: at }] },
    ],
  });
  try {
    const knownId = fake.addProjectElsewhere({ title: 'known', root: known });
    await until(() => link.projectOfRoot(known) !== null);
    // A folder T3 has no project for: one is made as T3's own Import makes it, then that project's sessions come in.
    const first = await link.importSession({ program: 'claude', sessionId: claude, cwd: fresh, roots: [fresh], at: Date.now() - 3_600_000 });
    const create = fake.commands.find((one) => one['type'] === 'project.create')!;
    assert.deepEqual([create['title'], create['workspaceRoot'], create['createWorkspaceRootIfMissing'], create['defaultModelSelection']], ['fresh', fresh, false, null]);
    const imported = fake.commands.filter((one) => one['type'] === 'agentSessions.import');
    assert.deepEqual(imported.map((one) => [one['projectId'], one['expectedWorkspaceRoot']]), [[create['projectId'], fresh]]);
    assert.equal(first.threadId, mozelThreadId(`import:claudeAgent:${claude}`));
    assert.equal(first.brought, 1);
    // T3 makes it settled; it is brought back to the list.
    assert.ok(fake.commands.some((one) => one['type'] === 'thread.unsettle' && one['threadId'] === `import:claudeAgent:${claude}` && one['reason'] === 'user'));
    await until(() => link.line(first.threadId)?.settled === null);
    link.view(first.threadId);
    await until(() => (link.thread(first.threadId)?.entries.length ?? 0) >= 2);
    assert.deepEqual(textsOf(link.thread(first.threadId)), ['Earlier question about the parser']);
    // A folder T3 knows: no project made, its own project imported.
    const second = await link.importSession({ program: 'codex', sessionId: codex, cwd: known, roots: [known], at: Date.now() - 7_200_000 });
    assert.equal(fake.commands.filter((one) => one['type'] === 'project.create').length, 1);
    assert.deepEqual(fake.commands.filter((one) => one['type'] === 'agentSessions.import').at(-1)!['projectId'], knownId);
    assert.equal(second.threadId, mozelThreadId(`import:codex:${codex}`));
    // Older than T3's 30 days: no thread, and the words say why.
    await assert.rejects(link.importSession({ program: 'claude', sessionId: old, cwd: known, roots: [known], at: Date.now() - 40 * 86_400_000 }), /takes in only sessions of the last 30 days/);
  } finally {
    await close();
  }
});

test('a quick chat is a clean chat: T3’s "No project" in a new folder of its own, Supervised over T3’s full-access default', async () => {
  const { fake, link, close } = await linked();
  try {
    const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
    // A launch without an access takes T3's default, which is full access.
    await link.launch({ text: 'A thread without an access' });
    assert.equal(launches().at(-1)!['runtimeMode'], 'full-access');
    const id = await link.launch(quickChatLaunch({ text: 'What are Orca bots?', instanceId: 'claudeAgent', model: null, effort: null }));
    const launched = launches().at(-1)!;
    const scratch = fake.scratch()!;
    assert.equal(launched['projectId'], scratch.projectId, 'T3’s "No project", never a project of the user’s');
    assert.deepEqual(launched['workspaceStrategy'], { type: 'root' }, 'T3 gives each such thread a new folder of its own');
    assert.equal(launched['runtimeMode'], 'approval-required');
    assert.equal(launched['interactionMode'], 'default');
    await until(() => link.line(id) !== null);
    const folder = link.line(id)?.worktreePath ?? '';
    assert.ok(folder.startsWith(scratch.root + path.sep), folder);
  } finally {
    await close();
  }
});

test('a quick chat: its first message carries the context after the words and the tag; its web search is allowed by Mozel, once, with no card', async () => {
  const { fake, link, events, close } = await linked();
  try {
    const id = await link.launch(quickChatLaunch({ text: 'What is orcabot? [web]', instanceId: 'claudeAgent', model: null, effort: null }));
    const launched = fake.commands.filter((one) => one['type'] === 'launchThread').at(-1)! as { initialMessage: { text: string; context: { records: Array<{ kind: string }> } } };
    assert.equal(launched.initialMessage.text.split('\n')[0], 'What is orcabot? [web]');
    assert.deepEqual(launched.initialMessage.context.records.map((record) => record.kind), ['mozel-quick']);
    await until(() => link.line(id)?.tags.includes(QUICK_CHAT_TAG) === true);
    link.view(id);
    const responds = () => fake.commands.filter((one) => one['type'] === 'runtime-request.respond' && one['threadId'] === t3ThreadIdOf(id));
    await until(() => responds().length === 1);
    assert.equal(responds()[0]!['decision'], 'accept');
    // The run goes on to its end, and no request ever stood in the conversation.
    await until(() => link.thread(id)?.turns.at(-1)?.status === 'completed');
    assert.equal(events.some((one) => one.threadId === id && one.event.type === 'request'), false);
    assert.deepEqual(link.thread(id)?.requests, []);
    assert.ok(link.thread(id)?.entries.some((entry) => entry.kind === 'tool' && entry.tool === 'web'));
    assert.equal(responds().length, 1, 'answered once');
  } finally {
    await close();
  }
});

test('a quick chat’s command still waits for the user; another thread’s web search too; a thread tagged a quick chat in T3 (a restart) is one', async () => {
  const { fake, link, events, close } = await linked();
  try {
    const responds = (id: string) => fake.commands.filter((one) => one['type'] === 'runtime-request.respond' && one['threadId'] === t3ThreadIdOf(id));
    const asked = (id: string) => events.find((one) => one.threadId === id && one.event.type === 'request')?.event;
    // A command in a quick chat: the card, nothing answered.
    const quick = await link.launch(quickChatLaunch({ text: 'Look around [ask a command]', instanceId: 'claudeAgent' }));
    link.view(quick);
    await until(() => (link.thread(quick)?.requests.length ?? 0) === 1);
    const command = asked(quick);
    assert.equal(command?.type === 'request' && command.request.kind === 'permission' ? command.request.tool : null, 'command');
    // A web search in a thread that is no quick chat (Supervised in the same "No project"): the card, nothing answered.
    const other = await link.launch({ text: 'Look it up [web]', access: 'supervised' });
    link.view(other);
    await until(() => (link.thread(other)?.requests.length ?? 0) === 1);
    const web = asked(other);
    assert.equal(web?.type === 'request' && web.request.kind === 'permission' ? web.request.tool : null, 'web');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(responds(quick).length, 0);
    assert.equal(responds(other).length, 0);
    // A thread T3 keeps tagged a quick chat that this link did not begin (as after a restart): its web search is allowed.
    // (Begun without the tag, so that the link holds no note of it; it asks, followed by nobody; then T3 has the tag.)
    const later = await link.launch({ text: 'And this one [web]', access: 'supervised' });
    await until(() => link.line(later)?.pending?.blocking === true);
    assert.equal(responds(later).length, 0);
    await link.tag(later, QUICK_CHAT_TAG, true);
    await until(() => link.line(later)?.tags.includes(QUICK_CHAT_TAG) === true);
    // The shell's "asks" of a quick chat makes the link follow it, and the request is answered.
    await until(() => responds(later).length === 1);
    assert.equal(responds(later)[0]!['decision'], 'accept');
  } finally {
    await close();
  }
});

test('the other calls of phase 1 reach T3 in its own shapes: family, search, tag, links, merge-back, a message from another thread', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    const b = `t3-${fake.threadIds.b}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    const branch = await link.fork(a, null, 'Mozel test branch');
    await until(() => link.line(branch) !== null);
    const family = await link.family(branch);
    assert.deepEqual(family.map((line) => line.threadId).sort(), [a, branch].sort());
    const hits = await link.search('Count from');
    assert.equal(hits[0]?.threadId, a);
    assert.ok(hits[0]?.snippet.startsWith('Count from'));
    assert.equal(hits[0]?.line?.title, 'spike one');
    assert.deepEqual(await link.search('x'), []);
    await link.tag(a, 'race:abc', true);
    await until(() => link.line(a)?.tags.includes('race:abc') === true);
    await link.tag(a, 'race:abc', false);
    await until(() => link.line(a)?.tags.length === 0);
    await link.linkIssue(a, { tracker: 'github', host: 'github.com', scope: 'o/r', key: '12', url: 'https://github.com/o/r/issues/12', displayKey: '#12', title: 'An issue' });
    const linked1 = fake.commands.find((one) => one['type'] === 'thread.issue.link')!;
    assert.equal(linked1['projectId'], fake.projectId);
    assert.equal(linked1['source'], 'manual');
    await link.linkPullRequest(a, { host: 'github.com', repository: 'o/r', number: 3, url: 'https://github.com/o/r/pull/3' });
    await until(() => link.line(a)?.pullRequest?.number === 3);
    await link.mergeBack(branch, a);
    assert.deepEqual(fake.commands.find((one) => one['type'] === 'thread.merge_back')?.['sourcePoint'], { type: 'latest_stable' });
    await link.dispatchFrom(a, b, 'From the lead');
    const sent = fake.commands.find((one) => one['type'] === 'message.dispatch' && one['senderThreadId'] !== undefined)!;
    assert.equal(sent['senderThreadId'], fake.threadIds.a);
    assert.equal(sent['createdBy'], 'agent');
    const diff = await link.fullDiff(a);
    assert.equal(diff, '');
    const transcript = await link.transcript(a);
    assert.ok(transcript.length > 0);
  } finally {
    await close();
  }
});

test('scheduled tasks, issues, pull requests, usage and git through T3: each in T3’s shape, the list from T3’s stream', async () => {
  const { fake, link, close } = await linked({ issues: [{ projectId: 'p', key: '7', title: 'Bug' }], pulls: [{ projectId: 'p', number: 9, title: 'Fix' }], usage: { sources: [{ id: 'claude', label: 'Claude' }] } });
  try {
    assert.deepEqual(link.scheduledTasks().tasks, []);
    const id = await link.upsertScheduledTask({ title: 'Nightly', prompt: 'Run the tests', enabled: true, schedule: { type: 'fixed_time', timeOfDay: '09:00', weekdays: [1, 2, 3, 4, 5] }, projectId: fake.projectId, workspaceStrategy: { type: 'root' }, modelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5', options: [] }, runtimeMode: 'approval-required', interactionMode: 'default' });
    await until(() => link.scheduledTasks().tasks.length === 1);
    assert.equal((link.scheduledTasks().tasks[0] as Record<string, unknown>)['id'], id);
    assert.equal(link.scheduledTasks().timeZone, 'Asia/Tokyo');
    const sent = fake.commands.find((one) => one['type'] === 'scheduledTasks.upsert')!;
    assert.equal(sent['creationSource'], 'web');
    await link.setScheduledTaskEnabled(id, false);
    await until(() => (link.scheduledTasks().tasks[0] as Record<string, unknown>)['enabled'] === false);
    await link.runScheduledTaskNow(id);
    await link.deleteScheduledTask(id);
    await until(() => link.scheduledTasks().tasks.length === 0);
    assert.equal(((await link.issues())['entries'] as unknown[]).length, 1);
    assert.equal(((await link.issues({ projectId: 'q' }))['entries'] as unknown[]).length, 0);
    assert.equal(((await link.pulls())['entries'] as unknown[]).length, 1);
    await link.setIssueState({ tracker: 'github', host: 'github.com', scope: 'o/r', key: '7', state: 'closed' });
    assert.equal(fake.commands.find((one) => one['type'] === 'issues.setState')?.['state'], 'closed');
    await link.pullAction({ host: 'github.com', repository: 'o/r', number: 9, action: 'ready' });
    const usage = await link.usage({ sinceDay: '2026-11-01', untilDay: '2026-11-23', timeZone: 'Asia/Tokyo' });
    assert.equal((usage['sources'] as unknown[]).length, 1);
    const done = await link.stackedAction({ cwd: fake.projectRoot, action: 'commit_push', commitMessage: 'x', threadId: `t3-${fake.threadIds.a}` });
    assert.equal(done['action'], 'commit_push');
    assert.equal(fake.commands.find((one) => one['type'] === 'git.runStackedAction')?.['projectId'], fake.projectId);
    await link.removeWorktree(fake.projectRoot, '/tmp/wt');
    assert.equal(fake.commands.find((one) => one['type'] === 'vcs.removeWorktree')?.['path'], '/tmp/wt');
  } finally {
    await close();
  }
});

test('T3’s notification says itself in its summary and detail, not as "A notification"; one with no words is no row', () => {
  const t3 = new T3Thread() as unknown as { itemChanged(item: Record<string, unknown>): Array<{ type: string; text?: string; level?: string }>; ready(id: string): boolean };
  t3.ready = () => true;
  const said = t3.itemChanged({ id: 'item-1', runId: 'r', type: 'notification', outcome: 'completed', summary: 'Background command “Publish” finished', source: { kind: 'command' } });
  assert.deepEqual(said.map((event) => [event.type, event.text, event.level]), [['notice', 'Background command “Publish” finished', 'info']]);
  const failed = t3.itemChanged({ id: 'item-2', runId: 'r', type: 'notification', outcome: 'failed', summary: 'Task failed', detail: 'exit 1', source: { kind: 'background_task' } });
  assert.deepEqual(failed.map((event) => [event.text, event.level]), [['Task failed · exit 1', 'warn']]);
  assert.deepEqual(t3.itemChanged({ id: 'item-3', runId: 'r', type: 'notification', outcome: 'updated', summary: '' }), []);
});
