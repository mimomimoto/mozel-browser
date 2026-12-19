// Claude Code's stream-json channel, replayed from sessions recorded with the real program (Claude Code 2.1.319, Haiku;
// tests/fixtures/claude). Each fixture holds, in order, what Claude Code wrote ("out") and what was written to it ("in"),
// with personal data removed (account, plugins and skills, local paths). The translator is fed the "out" lines; where
// the recording answered a request, the translator's answer must equal the line sent then.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { blocksOf, newThread, reduceThread, summaryOf, type AgentAnswer, type AgentCatalog, type AgentRequest, type AgentThread, type ToolEntry } from '../src/shared/agent.ts';
import { ClaudeTranslator, backgroundOutput, claudeArgs, claudeLines, claudeMode, claudePlanUsage, claudeUsage, exitOf, claudeSessionLabel } from '../src/shared/agent-claude.ts';

interface Recorded {
  dir: 'in' | 'out';
  frame: Record<string, unknown>;
}
const fixture = (name: string): Recorded[] =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Recorded);

interface Played {
  thread: AgentThread;
  catalog: AgentCatalog | null;
  /** Every request raised, in order. */
  asked: AgentRequest[];
  /** What the translator wrote on its own. */
  wrote: string[];
  /** The conversation's status and the count of working helpers, at each change ("working 1"). */
  timeline: string[];
}

/**
 * Replays a recording as the engine would: for each user message the turn is opened, the message added and the
 * translator told (`began`, as the driver's send does), then Claude Code's lines are fed in order. A turn the program
 * starts on its own is opened only while none runs (main/agent/engine.ts `fromDriver`). `answers` holds the choice for
 * each request in order; the translator's line for it is compared with the recorded one.
 */
function play(name: string, answers: Array<Omit<AgentAnswer, 'requestId'>> = []): Played {
  const translator = new ClaudeTranslator();
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  let clock = 10;
  const apply = (event: Parameters<typeof reduceThread>[1]): void => {
    clock += 1;
    thread = reduceThread(thread, event, clock);
  };
  const played: Played = { thread, catalog: null, asked: [], wrote: [], timeline: [] };
  const queue = [...answers];
  let sent = 0;
  const note = (): void => {
    const now = `${thread.status} ${summaryOf(thread).helpers}`;
    if (played.timeline.at(-1) !== now) played.timeline.push(now);
  };
  for (const entry of fixture(name)) {
    const frame = entry.frame;
    if (entry.dir === 'in') {
      if (frame['type'] === 'user') {
        sent += 1;
        apply({ type: 'turn-started', turn: `turn-${sent}`, at: clock, before: null });
        apply({ type: 'user', id: `u${sent}`, text: String((frame['message'] as { content: unknown }).content), images: [], at: clock });
        translator.began();
        note();
      } else if (frame['type'] === 'control_request') {
        const request = frame['request'] as { subtype: string };
        translator.expect(String(frame['request_id']), request.subtype === 'initialize' ? 'initialize' : 'interrupt');
      } else if (frame['type'] === 'control_response') {
        // The recording answered a request here: given the user's choice, the translator must write the same line.
        const requestId = String((frame['response'] as { request_id: string }).request_id);
        const choice = queue.shift();
        assert.ok(choice, `no answer given for the request in ${name}`);
        const written = translator.answer({ requestId, ...choice });
        assert.deepEqual(JSON.parse(written ?? 'null'), frame, `the answer written in ${name}`);
        apply({ type: 'request-gone', id: requestId });
      }
      continue;
    }
    const step = translator.feed(frame, clock);
    if (step.catalog) played.catalog = step.catalog;
    played.wrote.push(...step.write);
    for (const event of step.events) {
      if (event.type === 'request') played.asked.push(event.request);
      if (event.type === 'turn-started' && (thread.turns.at(-1)?.status === 'running' || thread.status === 'starting')) continue;
      apply(event);
      note();
    }
  }
  assert.equal(queue.length, 0, `answers left over in ${name}`);
  played.thread = thread;
  return played;
}

const tools = (thread: AgentThread): ToolEntry[] => thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
const said = (thread: AgentThread): string[] => thread.entries.filter((entry) => entry.kind === 'text').map((entry) => entry.text);

test('a plain answer: the words stream into one entry, the turn ends with what it cost, the session can be resumed', () => {
  const { thread, catalog, wrote } = play('text');
  assert.deepEqual(said(thread), ['Hello from the probe.']);
  assert.equal(thread.entries.filter((entry) => entry.kind === 'text')[0]!.kind === 'text' && (thread.entries[1] as { streaming: boolean }).streaming, false);
  assert.deepEqual(thread.entries.map((entry) => entry.kind), ['user', 'text']);
  assert.equal(thread.status, 'idle');
  assert.equal(thread.runningModel, 'claude-haiku-5-5');
  assert.match(thread.sessionRef ?? '', /^[0-9a-f-]{36}$/);
  const turn = thread.turns[0]!;
  assert.equal(turn.status, 'completed');
  assert.equal(turn.error, null);
  assert.equal(turn.usage?.output, 10);
  assert.ok((turn.cost ?? 0) > 0);
  // The message the conversation can be rewound to.
  assert.match(turn.anchor ?? '', /^[0-9a-f-]{36}$/);
  // The context window and how much the request filled.
  assert.equal(thread.context?.window, 1_000_000);
  assert.ok((thread.context?.used ?? 0) > 10_000);
  // The handshake: what Claude Code offers. It holds nothing of the account.
  assert.ok(catalog);
  assert.ok(catalog.models.some((model) => model.id === 'haiku' && model.efforts.includes('high')));
  assert.ok(catalog.commands.some((command) => command.name === 'compact'));
  assert.equal(catalog.version, '2.1.319');
  assert.equal(JSON.stringify(catalog).includes('redacted'), false);
  assert.deepEqual(wrote, []);
});

test('a file is read: one call with the file as its name and what was read as its output', () => {
  const { thread, asked } = play('read');
  assert.deepEqual(asked, []);
  const [read] = tools(thread);
  assert.deepEqual({ name: read!.name, tool: read!.tool, title: read!.title, status: read!.status, path: read!.path }, { name: 'Read', tool: 'read', title: 'notes.txt', status: 'done', path: '/private<cwd>/notes.txt' });
  assert.match(read!.output, /first line/);
  assert.equal(thread.turns[0]!.status, 'completed');
  assert.equal(said(thread).length, 1);
});

test('an edit asks first: what it would change is shown, allowing it writes the line Claude Code waits for, the call ends with its diff', () => {
  const { thread, asked } = play('edit-allow', [{ choice: 'allow' }]);
  assert.equal(asked.length, 1);
  const request = asked[0]!;
  assert.equal(request.kind, 'permission');
  if (request.kind !== 'permission') return;
  assert.deepEqual({ tool: request.tool, name: request.name, title: request.title }, { tool: 'edit', name: 'Write', title: 'notes.txt' });
  assert.deepEqual(request.choices.map((choice) => choice.id), ['allow', 'allow-session', 'deny']);
  assert.match(request.diff, /^\+checked$/m);
  // The request is attached to the call it is about.
  const write = tools(thread).find((entry) => entry.name === 'Write')!;
  assert.equal(request.entry, write.id);
  assert.equal(write.status, 'done');
  assert.equal(write.diff, '@@ -1,1 +1,3 @@\n first line\n+\n+checked');
  assert.deepEqual(tools(thread).map((entry) => [entry.name, entry.status]), [['Read', 'done'], ['Write', 'done']]);
  // A call starts when its block opens in the stream and ends with its result; both are clock times.
  for (const entry of tools(thread)) assert.ok(entry.startedAt > 0 && (entry.endedAt ?? 0) >= entry.startedAt, `${entry.name}: ${entry.startedAt} to ${entry.endedAt}`);
  // It thought before it wrote, and said one sentence after.
  assert.match(thread.entries.find((entry) => entry.kind === 'thinking')!.text, /^I'm checking whether the file ends/);
  assert.deepEqual(said(thread), ['I added `checked` as the last line of notes.txt.']);
  assert.deepEqual(thread.requests, []);
  assert.equal(thread.status, 'idle');
  // Blocks on the page: the user's words, the first call, the thought, the second call, the answer.
  assert.deepEqual(blocksOf(thread.entries).map((block) => block.kind), ['user', 'work', 'thinking', 'work', 'text']);
});

test('a command that is refused: the call says so, and the agent reads the user’s words as its result', () => {
  const { thread, asked } = play('bash-deny', [{ choice: 'deny', text: 'Not now: do not create files. Say that you were not allowed to.' }]);
  const request = asked[0]!;
  assert.equal(request.kind === 'permission' && request.tool, 'command');
  assert.equal(request.kind === 'permission' && request.title, 'touch made-by-probe.txt');
  const [bash] = tools(thread);
  assert.equal(bash!.status, 'denied');
  assert.equal(bash!.output, 'Not now: do not create files. Say that you were not allowed to.');
  assert.match(said(thread).join(' '), /wasn't allowed/);
  assert.equal(thread.turns[0]!.status, 'completed');
});

test('a command that is allowed: its output is the call’s', () => {
  const { thread } = play('bash-allow', [{ choice: 'allow' }]);
  const [bash] = tools(thread);
  assert.equal(bash!.title, 'printf "one\\ntwo\\n" > lines.txt && wc -l lines.txt');
  assert.equal(bash!.status, 'done');
  assert.equal(bash!.output, '       2 lines.txt');
});

test('a question of the agent’s: its options are offered, the answer goes back under the question’s own words', () => {
  const { thread, asked } = play('ask', [{ answers: { 0: ['blue'] } }]);
  const request = asked[0]!;
  assert.equal(request.kind, 'question');
  if (request.kind !== 'question') return;
  assert.deepEqual(request.questions, [{ id: '0', header: 'Color', question: 'Do you prefer red or blue?', options: [{ label: 'Red', description: 'Choose red' }, { label: 'Blue', description: 'Choose blue' }], multi: false }]);
  assert.deepEqual(tools(thread).map((entry) => [entry.tool, entry.status]), [['question', 'done']]);
  assert.deepEqual(said(thread), ['You chose blue.']);
});

test('a plan is presented for approval; asked to change it, the agent keeps planning', () => {
  const { thread, asked } = play('plan', [{ choice: 'deny', text: 'Stop here, the plan is enough for now.' }]);
  const request = asked[0]!;
  assert.equal(request.kind, 'plan');
  assert.match(request.kind === 'plan' ? request.plan : '', /^# Plan: add one line to notes.txt/);
  // The plan file was written (all new), the tool was looked up, and the plan was presented.
  assert.deepEqual(tools(thread).map((entry) => [entry.name, entry.tool, entry.status]), [['Write', 'edit', 'done'], ['ToolSearch', 'search', 'done'], ['ExitPlanMode', 'plan', 'denied']]);
  assert.match(tools(thread)[0]!.diff, /^@@ -1,0 \+1,3 @@\n\+# Plan: add one line to notes.txt/);
  assert.equal(thread.turns[0]!.status, 'completed');
});

test('approving a plan says what the agent may do from there on', () => {
  const translator = new ClaudeTranslator();
  const request = fixture('plan').find((entry) => entry.dir === 'out' && entry.frame['type'] === 'control_request')!;
  translator.feed(request.frame, 1);
  const line = JSON.parse(translator.answer({ requestId: String(request.frame['request_id']), choice: 'allow', access: 'accept-edits' })!) as { response: { response: { behavior: string; updatedPermissions: unknown } } };
  assert.equal(line.response.response.behavior, 'allow');
  assert.deepEqual(line.response.response.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
});

test('"from here on" keeps Claude Code’s own suggestion to this conversation: nothing goes into the user’s settings', () => {
  const translator = new ClaudeTranslator();
  const request = fixture('bash-allow').find((entry) => entry.dir === 'out' && entry.frame['type'] === 'control_request')!;
  // As recorded, the suggestion targets the project's local settings.
  assert.match(JSON.stringify(request.frame), /"destination":"localSettings"/);
  translator.feed(request.frame, 1);
  const line = translator.answer({ requestId: String(request.frame['request_id']), choice: 'allow-session' })!;
  assert.equal(line.includes('localSettings'), false);
  const sent = JSON.parse(line) as { response: { response: { updatedPermissions: Array<{ type: string; destination: string }> } } };
  assert.deepEqual(sent.response.response.updatedPermissions.map((p) => [p.type, p.destination]), [['addRules', 'session'], ['addDirectories', 'session']]);
  // A request is answered once.
  assert.equal(translator.answer({ requestId: String(request.frame['request_id']), choice: 'allow' }), null);
});

test('a turn the user stops ends as interrupted, not as failed, with what was said until then', () => {
  const { thread } = play('interrupt');
  const turn = thread.turns[0]!;
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, null);
  assert.equal(thread.status, 'idle');
  assert.match(said(thread)[0]!, /^1\n2\n3\n/);
  assert.equal(thread.entries.some((entry) => entry.kind === 'notice'), false);
});

test('a resumed session is the same conversation', () => {
  const first = play('text').thread;
  const again = play('resume').thread;
  assert.equal(again.sessionRef, first.sessionRef);
  assert.match(said(again)[0]!, /Hello from the probe/);
});

test('a request of a kind Mozel does not know is refused at once, so that Claude Code does not wait', () => {
  const translator = new ClaudeTranslator();
  const step = translator.feed({ type: 'control_request', request_id: 'r9', request: { subtype: 'mcp_message', server_name: 'x' } }, 1);
  assert.deepEqual(step.events, []);
  assert.deepEqual(JSON.parse(step.write[0]!), { type: 'control_response', response: { subtype: 'error', request_id: 'r9', error: 'Mozel does not answer this kind of request' } });
  // Unknown frame kinds pass silently.
  assert.deepEqual(translator.feed({ type: 'something_new', value: 1 }, 1), { events: [], write: [], catalog: null, rewrites: [] });
  assert.deepEqual(translator.feed('not an object', 1), { events: [], write: [], catalog: null, rewrites: [] });
});

test('what a session is started with', () => {
  const plain = claudeArgs({ model: null, effort: null, access: 'supervised', plan: false, resume: null, resumeAt: null });
  assert.deepEqual(plain.slice(0, 6), ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
  assert.deepEqual(plain.slice(-2), ['--permission-mode', 'default']);
  assert.equal(plain.includes('--permission-prompt-tool'), true);
  assert.equal(plain.some((arg) => arg.includes('skip-permissions')), false);
  // Full access applies from the start; under a plan it is only made available.
  assert.equal(claudeArgs({ model: null, effort: null, access: 'full', plan: false, resume: null, resumeAt: null }).includes('--dangerously-skip-permissions'), true);
  const planned = claudeArgs({ model: 'opus', effort: 'high', access: 'full', plan: true, resume: null, resumeAt: null });
  assert.equal(planned.includes('--allow-dangerously-skip-permissions'), true);
  assert.equal(planned.includes('--dangerously-skip-permissions'), false);
  assert.deepEqual(planned.slice(planned.indexOf('--permission-mode'), planned.indexOf('--permission-mode') + 2), ['--permission-mode', 'plan']);
  assert.deepEqual(planned.slice(-4), ['--model', 'opus', '--effort', 'high']);
  // Resuming a session, and resuming from an earlier message of it (as a new session).
  assert.deepEqual(claudeArgs({ model: null, effort: null, access: 'auto', plan: false, resume: 'abc', resumeAt: null }).slice(-1), ['--resume=abc']);
  assert.deepEqual(claudeArgs({ model: null, effort: null, access: 'auto', plan: false, resume: 'abc', resumeAt: 'm1' }).slice(-4), ['--resume=abc', '--resume-session-at', 'm1', '--fork-session']);
  assert.deepEqual(['supervised', 'accept-edits', 'auto', 'full'].map((access) => claudeMode(access as 'auto', false)), ['default', 'acceptEdits', 'auto', 'bypassPermissions']);
});

test('the lines Mozel writes', () => {
  assert.deepEqual(JSON.parse(claudeLines.user('u1', 'hello')), { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null });
  // Images first, then the text; into a running turn with its priority.
  assert.deepEqual(JSON.parse(claudeLines.user('u2', 'what is this?', [{ mediaType: 'image/png', data: 'QUJD' }], 'next')), {
    type: 'user',
    uuid: 'u2',
    priority: 'next',
    message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }, { type: 'text', text: 'what is this?' }] },
    parent_tool_use_id: null,
  });
  assert.deepEqual(JSON.parse(claudeLines.interrupt('i1')), { type: 'control_request', request_id: 'i1', request: { subtype: 'interrupt', cancel_queued: true } });
  assert.deepEqual(JSON.parse(claudeLines.setMode('m1', 'acceptEdits')), { type: 'control_request', request_id: 'm1', request: { subtype: 'set_permission_mode', mode: 'acceptEdits' } });
  assert.equal(claudeLines.initialize('x').endsWith('\n'), true);
});

test('what one program run names is never taken for what an earlier run named', () => {
  // A conversation spans several runs of the program, each with its own translator.
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  const frames = fixture('text').filter((entry) => entry.dir === 'out').map((entry) => entry.frame);
  for (const turn of ['turn-1', 'turn-2']) {
    const translator = new ClaudeTranslator();
    thread = reduceThread(thread, { type: 'turn-started', turn, at: 1, before: null }, 1);
    for (const frame of frames) for (const event of translator.feed(frame, 1).events) thread = reduceThread(thread, event, 1);
  }
  assert.deepEqual(said(thread), ['Hello from the probe.', 'Hello from the probe.']);
  assert.equal(new Set(thread.entries.map((entry) => entry.id)).size, 2);
});

test('the code a failed command left with is read from its result, and is not part of what it printed', () => {
  assert.deepEqual(exitOf('Exit code 3\nbroken'), { code: 3, rest: 'broken' });
  assert.deepEqual(exitOf('one\ntwo\nExit code 127'), { code: 127, rest: 'one\ntwo' });
  assert.deepEqual(exitOf('Exit code 1'), { code: 1, rest: '' });
  // Only a line of its own, first or last, is an exit code; a command's own text about exit codes stays.
  assert.deepEqual(exitOf('The build said: Exit code 2 from make'), { code: null, rest: 'The build said: Exit code 2 from make' });
  assert.deepEqual(exitOf('first\nExit code 2\nlast'), { code: null, rest: 'first\nExit code 2\nlast' });
  assert.deepEqual(exitOf(''), { code: null, rest: '' });
});

test('the guess at the user’s next message: asked for in the handshake only when wanted, and read from the program’s own frame', () => {
  assert.deepEqual(JSON.parse(claudeLines.initialize('i1')), { type: 'control_request', request_id: 'i1', request: { subtype: 'initialize', perTaskStopAffordance: true } });
  assert.deepEqual(JSON.parse(claudeLines.initialize('i2', true)), { type: 'control_request', request_id: 'i2', request: { subtype: 'initialize', perTaskStopAffordance: true, promptSuggestions: true } });
  // The frame as the program's schema defines it (2.1.319): a type, the suggestion, an id, the session.
  const t = new ClaudeTranslator();
  assert.deepEqual(t.feed({ type: 'prompt_suggestion', suggestion: '  Run the tests  ', uuid: 'u', session_id: 's' }, 1).events, [{ type: 'suggestion', text: 'Run the tests' }]);
  assert.deepEqual(t.feed({ type: 'prompt_suggestion', suggestion: '   ', uuid: 'u', session_id: 's' }, 1).events, []);
  assert.deepEqual(t.feed({ type: 'prompt_suggestion' }, 1).events, []);
});

test('a usage limit is said in words and as a fact with the time it resets; any other word of the program’s takes it back', () => {
  const t = new ClaudeTranslator();
  const frame = (info: Record<string, unknown>): unknown => ({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u', session_id: 's' });
  const hit = t.feed(frame({ status: 'rejected', resetsAt: 1_800_000_000, rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false }), 1).events;
  assert.deepEqual(hit.map((event) => event.type), ['usage', 'notice', 'limit']);
  assert.deepEqual(hit[2], { type: 'limit', limit: { until: 1_800_000_000_000 } });
  // Each frame also reports the plan's usage (account-level; main keeps it apart from the conversation).
  assert.deepEqual(hit[0], { type: 'usage', usage: { whole: false, windows: [{ key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: null, resetsAt: 1_800_000_000_000, state: 'reached' }] } });
  const others = (events: ReturnType<ClaudeTranslator['feed']>['events']) => events.filter((event) => event.type !== 'usage');
  // Without a reset time it is still a limit, but nothing can wait for it.
  assert.deepEqual(t.feed(frame({ status: 'rejected' }), 1).events.at(-1), { type: 'limit', limit: { until: null } });
  // Rejected, but the account continues on overage: no limit to wait out.
  const spends = t.feed(frame({ status: 'rejected', resetsAt: 1_800_000_000, isUsingOverage: true }), 1).events;
  assert.deepEqual(others(spends), [{ type: 'limit', limit: null }]);
  assert.equal(spends[0]?.type === 'usage' ? spends[0].usage.windows[0]?.state : '', 'ok');
  // The frame as recorded with every turn: no number, not near the limit.
  const recorded = t.feed(frame({ status: 'allowed', rateLimitType: 'seven_day', overageStatus: 'rejected', isUsingOverage: false }), 1).events;
  assert.deepEqual(others(recorded), [{ type: 'limit', limit: null }]);
  assert.deepEqual(recorded[0], { type: 'usage', usage: { whole: false, windows: [{ key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: null, resetsAt: null, state: 'ok' }] } });
  // Near the limit, with usage as a fraction per the program's schema (a value above 1.5 is already a percentage).
  const near = t.feed(frame({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.83, resetsAt: 1_800_000_000 }), 1).events;
  assert.deepEqual(near[0], { type: 'usage', usage: { whole: false, windows: [{ key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 83, resetsAt: 1_800_000_000_000, state: 'warning' }] } });
  const asPercent = t.feed(frame({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 91 }), 1).events;
  assert.equal(asPercent[0]?.type === 'usage' ? asPercent[0].usage.windows[0]?.used : null, 91);
  // Past a cap (a fraction above 1): full, not 1 %.
  assert.equal(claudeUsage({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1.04 }, false).windows[0]?.used, 100);
});

test('every window Claude Code tracks with a turn (`unifiedWindows`, 2.1.319’s schema): each its own numbers and state; the top level says which binds', () => {
  const at = 1_800_000_000;
  const report = claudeUsage(
    {
      status: 'rejected',
      rateLimitType: 'five_hour',
      utilization: 1,
      resetsAt: at,
      overageStatus: 'rejected',
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: 0.97, resetsAt: at, status: 'allowed_warning', surpassedThreshold: 0.9 },
        seven_day: { utilization: 0.41, resetsAt: at + 86_400 },
        seven_day_overage_included: { utilization: 0.12, resetsAt: at + 86_400, status: 'allowed' },
        // An unknown window and one without a number are left out.
        seven_day_cowork: { utilization: 0.5, resetsAt: at },
        seven_day_opus: { resetsAt: at },
      },
    },
    false,
  );
  assert.deepEqual(report, {
    whole: false,
    windows: [
      // The binding window (named at the top level) is reached, with its own numbers.
      { key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 97, resetsAt: at * 1000, state: 'reached' },
      { key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: 41, resetsAt: (at + 86_400) * 1000, state: 'ok' },
      // The program calls it "Fable limit": that model's weekly window, the same as get_usage's model_scoped Fable.
      { key: 'model:Fable', name: 'the week of Fable', short: 'Fable', minutes: 10_080, scoped: true, used: 12, resetsAt: (at + 86_400) * 1000, state: 'ok' },
    ],
  });
  // Rejected but on overage: the window is at its end, the account is not stopped.
  assert.equal(claudeUsage({ status: 'rejected', rateLimitType: 'seven_day', isUsingOverage: true, unifiedWindows: { seven_day: { utilization: 1, resetsAt: at, status: 'rejected' } } }, true).windows[0]?.state, 'reached');
  // An unknown shape gives no window, never an error.
  assert.deepEqual(claudeUsage({ unifiedWindows: 'soon' }, false).windows.map((w) => w.key), ['limit']);
  assert.deepEqual(claudeUsage({ unifiedWindows: { five_hour: 'x', seven_day: [1] } }, false).windows.map((w) => w.used), [null]);
});

test('the plan’s usage asked of Claude Code itself (get_usage, recorded with 2.1.319): the week and a model’s week, the plan; nothing of the account', () => {
  const recorded = fixture('get-usage');
  const t = new ClaudeTranslator('m');
  const events: unknown[] = [];
  let catalog: AgentCatalog | null = null;
  for (const { dir, frame } of recorded) {
    if (dir === 'in') {
      const request = frame['request'] as Record<string, unknown>;
      t.expect(String(frame['request_id']), request['subtype'] === 'initialize' ? 'initialize' : 'usage');
      continue;
    }
    const step = t.feed(frame, 1);
    catalog = step.catalog ?? catalog;
    events.push(...step.events);
  }
  // Mozel writes exactly what was sent in the recording.
  const asked = recorded.find((entry) => entry.dir === 'in' && (entry.frame['request'] as Record<string, unknown>)['subtype'] === 'get_usage')!;
  assert.deepEqual(JSON.parse(claudeLines.usage(String(asked.frame['request_id']))), asked.frame);
  assert.equal(catalog?.version, '2.1.319');
  assert.deepEqual(events, [
    {
      type: 'usage',
      usage: {
        whole: true,
        plan: 'max',
        windows: [
          // No five-hour window (`five_hour: null`: none running), the week at 15 %, and the weekly window of the model the server names.
          { key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: 15, resetsAt: Date.parse('2026-11-25T05:59:59.988Z'), state: 'ok' },
          { key: 'model:Fable', name: 'the week of Fable', short: 'Fable', minutes: 10_080, scoped: true, used: 0, resetsAt: Date.parse('2026-11-25T06:00:00Z'), state: 'ok' },
        ],
      },
    },
  ]);
  // The handshake carries the account (email and organisation); none of it ends up in what Mozel keeps.
  const out = recorded.filter((entry) => entry.dir === 'out').map((entry) => JSON.stringify(entry.frame)).join(' ');
  assert.ok(out.includes('"email"') && out.includes('"organization"'));
  assert.ok(!JSON.stringify(catalog).includes('example.com') && !JSON.stringify(catalog).includes('Example Org'));
  assert.ok(!JSON.stringify(events).includes('example.com') && !JSON.stringify(events).includes('Example Org'));
});

test('Claude Code’s /usage as a command (recorded with 2.1.319): its report comes without a model turn, and spends nothing', () => {
  const recorded = fixture('usage-command');
  const result = recorded.find((entry) => entry.dir === 'out' && entry.frame['type'] === 'result')!.frame;
  assert.deepEqual([result['num_turns'], result['duration_api_ms'], result['total_cost_usd'], result['modelUsage'], result['local_command']], [0, 0, 0, {}, 'usage']);
  const tokens = result['usage'] as Record<string, number>;
  assert.deepEqual([tokens['input_tokens'], tokens['output_tokens'], tokens['cache_creation_input_tokens'], tokens['cache_read_input_tokens']], [0, 0, 0, 0]);
  const answer = recorded.find((entry) => entry.dir === 'out' && entry.frame['type'] === 'assistant')!.frame;
  assert.equal((answer['message'] as Record<string, unknown>)['model'], '<synthetic>');
  // Its structured twin has the same rows as get_usage (Mozel sends get_usage, never /usage, in a user's conversation).
  const rows = ((answer['usage_report'] as Record<string, Record<string, unknown>>)['rate_limits']!['limits'] as Array<Record<string, unknown>>).map((row) => [row['kind'], row['percent']]);
  assert.deepEqual(rows, [['weekly_all', 15], ['weekly_scoped', 0]]);
  // Replayed through the translator as a turn of its own: nothing spent.
  const t = new ClaudeTranslator('m');
  const ended = t.feed(result, 1).events.find((event) => event.type === 'turn-ended');
  assert.deepEqual(ended?.type === 'turn-ended' ? [ended.usage, ended.cost] : null, [{ input: 0, output: 0, cached: 0 }, 0]);
});

test('get_usage’s answer read defensively: unavailable for a sign-in without a plan’s limits; a changed shape gives no numbers, never an error', () => {
  // An API key, Bedrock or Vertex (per the program's schema: rate_limits_available false, rate_limits null).
  assert.deepEqual(claudePlanUsage({ session: {}, subscription_type: null, rate_limits_available: false, rate_limits: null, behaviors: null }), { whole: true, windows: [], plan: null, unavailable: true });
  // A failed read or an unknown shape gives nothing (what was known stays).
  for (const answer of [undefined, null, 'usage', [], {}, { rate_limits_available: true, rate_limits: null }, { rate_limits_available: 'yes', rate_limits: { five_hour: { utilization: 3 } } }, { rate_limits_available: true, rate_limits: { five_hour: { utilization: '15' }, seven_day: 'full' } }]) assert.equal(claudePlanUsage(answer), null, JSON.stringify(answer));
  // Every window it names, Opus and Sonnet once (a model_scoped row of the same name is skipped), values clamped to 0..100.
  const all = claudePlanUsage({
    subscription_type: 'pro',
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 34.4, resets_at: '2026-11-21T20:00:00+00:00' },
      seven_day: { utilization: 120, resets_at: 'not a time' },
      seven_day_opus: { utilization: 3, resets_at: null },
      seven_day_sonnet: null,
      model_scoped: [{ display_name: 'Opus', utilization: 9, resets_at: null }, { display_name: 'A model with a long name', utilization: 0, resets_at: null }, { display_name: 42 }],
    },
  });
  assert.deepEqual(all?.windows.map((w) => [w.key, w.short, w.used, w.resetsAt, w.state]), [
    ['five_hour', '5h', 34, Date.parse('2026-11-21T20:00:00Z'), 'ok'],
    ['seven_day', 'Week', 100, null, 'reached'],
    ['seven_day_opus', 'Opus', 3, null, 'ok'],
    ['model:A model with a long name', 'A model w…', 0, null, 'ok'],
  ]);
  assert.equal(all?.plan, 'pro');
});

test('get_usage is asked as a request of Mozel’s own: a program that does not know it is not asked again, one that failed this time may be; neither says a word in the conversation', () => {
  const t = new ClaudeTranslator('m');
  t.expect('u1', 'usage');
  assert.deepEqual(t.feed({ type: 'control_response', response: { subtype: 'error', request_id: 'u1', error: 'get_usage failed: the server did not answer' } }, 1).events, []);
  assert.equal(t.canAskUsage(), true);
  t.expect('u2', 'usage');
  assert.deepEqual(t.feed({ type: 'control_response', response: { subtype: 'error', request_id: 'u2', error: 'Unknown request: get_usage' } }, 1).events, []);
  assert.equal(t.canAskUsage(), false);
  // An unreadable answer gives no event.
  const u = new ClaudeTranslator('m');
  u.expect('u3', 'usage');
  assert.deepEqual(u.feed({ type: 'control_response', response: { subtype: 'success', request_id: 'u3', response: { rate_limits: 'changed' } } }, 1).events, []);
});

test('Claude Code is told it may read the conversation’s own folder of files (what was attached to answers)', () => {
  const args = claudeArgs({ access: 'supervised', plan: false, model: null, effort: null, resume: null, resumeAt: null, readDirs: ['/profile/agents/files/t1'] });
  const at = args.indexOf('--add-dir');
  assert.ok(at > 0);
  assert.equal(args[at + 1], '/profile/agents/files/t1');
});

test('Claude Code is handed the memory for every agent beside its own instructions', () => {
  const args = claudeArgs({ access: 'supervised', plan: false, model: null, effort: null, resume: null, resumeAt: null, instructions: 'Memory Mozel keeps…\n- use-pnpm: Use pnpm' });
  const at = args.indexOf('--append-system-prompt');
  assert.equal(args[at + 1], 'Memory Mozel keeps…\n- use-pnpm: Use pnpm');
  assert.equal(claudeArgs({ access: 'supervised', plan: false, model: null, effort: null, resume: null, resumeAt: null }).includes('--append-system-prompt'), false);
});

test('what runs in the background (frames as Zeron recorded them from 2.1.312): the roster names it, its call the command, its result the output file; Stop is a request of its own', () => {
  const t = new ClaudeTranslator('m');
  const said = (frame: unknown) => t.feed(frame, 1).events.filter((event) => event.type === 'background');
  const call = (id: string, input: Record<string, unknown>) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
  const result = (id: string, content: string) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  assert.deepEqual(said(call('toolu_1', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true })), []);
  // Its start names the call it came from, which gives the command.
  assert.deepEqual(said({ type: 'system', subtype: 'task_started', task_id: 'bx1', tool_use_id: 'toolu_1', description: 'Start the dev server', is_backgrounded: true, task_type: 'local_bash' }), [
    { type: 'background', tasks: [{ id: 'bx1', command: 'npm run dev', description: 'Start the dev server', output: false }] },
  ]);
  // The roster says the same (a background sub-agent is not a command): nothing new is reported.
  assert.deepEqual(said({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bx1', task_type: 'local_bash', description: 'Start the dev server' }, { task_id: 'ag1', task_type: 'local_agent', description: 'A sub-agent' }] }), []);
  // The result names the file its output goes to.
  const file = '/tmp/agent/tasks/bx1.output';
  assert.deepEqual(said(result('toolu_1', `Command running in background with ID: bx1. Output is being written to: ${file}. You will be notified when it completes.`)), [
    { type: 'background', tasks: [{ id: 'bx1', command: 'npm run dev', description: 'Start the dev server', output: true }] },
  ]);
  assert.equal(t.outputOf('bx1'), file);
  // A foreground command whose own output contains the same words names nothing.
  said(call('toolu_2', { command: 'cat notes.txt' }));
  assert.deepEqual(said(result('toolu_2', 'Command running in background with ID: bx9. Output is being written to: /etc/passwd.output.')), []);
  assert.equal(t.outputOf('bx9'), null);
  // Stop uses the program's own request; a refusal is not reported (Mozel then ends the command itself).
  assert.deepEqual(JSON.parse(claudeLines.stopTask('r1', 'bx1')), { type: 'control_request', request_id: 'r1', request: { subtype: 'stop_task', task_id: 'bx1' } });
  t.expect('r1', 'stop');
  assert.deepEqual(t.feed({ type: 'control_response', response: { subtype: 'error', request_id: 'r1', error: 'No task found' } }, 1).events, []);
  // Its end: the notification, then the emptied roster (reported once).
  assert.deepEqual(said({ type: 'system', subtype: 'task_notification', task_id: 'bx1', status: 'stopped', output_file: file, summary: 'Start the dev server' }), [{ type: 'background', tasks: [] }]);
  assert.deepEqual(said({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }), []);
  // Its output can still be read.
  assert.equal(t.outputOf('bx1'), file);
});

test('where a background command writes, as its result says: an absolute .output file only', () => {
  assert.deepEqual(backgroundOutput('Command running in background with ID: b2. Output is being written to: /tmp/x/b2.output. You will be notified when it completes.'), { id: 'b2', file: '/tmp/x/b2.output' });
  assert.deepEqual(backgroundOutput('Output is being written to: /tmp/x/b3.output'), { id: null, file: '/tmp/x/b3.output' });
  assert.equal(backgroundOutput('Output is being written to: tasks/b4.output.'), null);
  assert.equal(backgroundOutput('Output is being written to: /tmp/x/../../etc/b5.output.'), null);
  assert.equal(backgroundOutput('Output is being written to: /tmp/x/b6.outputs.'), null);
  assert.equal(backgroundOutput('Command running in background with ID: b7'), null);
});

test('the press that lets the like through says what it lets through, and a command’s request carries the agent’s own why', () => {
  const rules = (toolName: string, ruleContent: string) => [{ type: 'addRules', rules: [{ toolName, ruleContent }], behavior: 'allow', destination: 'localSettings' }];
  assert.equal(claudeSessionLabel('command', rules('Bash', 'npm test:*')), 'Allow “npm test …” from here on');
  assert.equal(claudeSessionLabel('command', rules('Bash', 'echo 12 passed')), 'Allow this command from here on');
  assert.equal(claudeSessionLabel('fetch', rules('WebFetch', 'domain:docs.example.com')), 'Allow docs.example.com from here on');
  assert.equal(claudeSessionLabel('edit', [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]), 'Allow edits from here on');
  assert.equal(claudeSessionLabel('read', [{ type: 'addDirectories', directories: ['/Users/ana/shared/specs'], destination: 'session' }]), 'Allow specs from here on');
  assert.equal(claudeSessionLabel('command', rules('Bash', `${'x'.repeat(60)}:*`)), `Allow “${'x'.repeat(39)}… …” from here on`);
  assert.equal(claudeSessionLabel('other', []), 'Allow this from here on');
  // As the real Claude Code asks (recorded): the command's description is the request's reason, and its suggestion, a rule
  // for exactly that command, labels the button.
  const { asked } = play('bash-allow', [{ choice: 'allow' }]);
  const request = asked[0]!;
  assert.deepEqual(request.kind === 'permission' && [request.reason, request.choices.map((choice) => choice.label)], ['Write two lines to lines.txt and count them', ['Allow', 'Allow this command from here on', 'Deny']]);
});

test('a helper agent Claude Code names as a task (task_type local_agent) can be stopped alone while it runs, by the call that started it', () => {
  const t = new ClaudeTranslator('m');
  // What is reported about helpers; the command roster is reported as before (an empty one at the first notification).
  const said = (frame: unknown) => t.feed(frame, 1).events.filter((event) => event.type === 'tool-stoppable' || (event.type === 'background' && event.tasks.length > 0));
  assert.equal(t.helperTaskOf('toolu_9'), null);
  assert.deepEqual(said({ type: 'system', subtype: 'task_started', task_id: 'ag1', tool_use_id: 'toolu_9', description: 'Look into the parser', task_type: 'local_agent' }), [{ type: 'tool-stoppable', id: 'toolu_9', stoppable: true }]);
  assert.equal(t.helperTaskOf('toolu_9'), 'ag1');
  // A task of another kind without its call is neither a stoppable helper nor a command.
  assert.deepEqual(said({ type: 'system', subtype: 'task_started', task_id: 'ag2', description: 'Somewhere', task_type: 'local_agent' }), []);
  assert.deepEqual(said({ type: 'system', subtype: 'task_notification', task_id: 'ag1', status: 'completed' }), [{ type: 'tool-stoppable', id: 'toolu_9', stoppable: false }]);
  assert.equal(t.helperTaskOf('toolu_9'), null);
});

test('a plan approved as the user edited it goes back to Claude Code as the tool’s input, with the mode to build in', () => {
  const t = new ClaudeTranslator('m');
  t.feed({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# The agent’s plan', planFilePath: '/p/plan.md' }, tool_use_id: 'toolu_p' } }, 1);
  const line = t.answer({ requestId: 'r1', choice: 'allow', access: 'accept-edits', plan: '# The user’s plan\n' });
  const frame = JSON.parse(line ?? '{}') as { response: { response: { updatedInput: { plan: string; planFilePath: string } } } };
  assert.deepEqual(frame.response.response.updatedInput, { plan: '# The user’s plan', planFilePath: '/p/plan.md' });
});

// Two real runs of Claude Code 2.1.319 on Haiku: a helper (a sub-agent, which this version starts in the background even
// when an ordinary one is requested) that ends while the conversation is idle, and one that ends while a later user
// message is running. Recorded through Mozel (tests/fixtures/claude, helper-rests and helper-during; hooks, skills, the
// account and local paths removed).
const top = (thread: AgentThread, turn: string): string[] =>
  thread.entries.filter((entry) => entry.turn === turn && (entry.kind === 'user' || entry.kind === 'notice' || entry.parent === null)).map((entry) => (entry.kind === 'user' ? `${entry.origin ?? 'user'}: ${entry.text}` : entry.kind === 'tool' ? `${entry.kind}: ${entry.name}` : entry.kind));
const atRest = (thread: AgentThread): void => {
  assert.equal(thread.status, 'idle');
  assert.deepEqual(thread.requests, []);
  assert.deepEqual(thread.turns.filter((turn) => turn.status === 'running'), []);
  assert.deepEqual(tools(thread).filter((entry) => entry.status === 'running' || entry.stoppable === true).map((entry) => entry.name), []);
  assert.deepEqual(thread.entries.filter((entry) => (entry.kind === 'text' || entry.kind === 'thinking') && entry.streaming).map((entry) => entry.id), []);
};

test('a helper that ends while the conversation rests: Claude Code begins a turn by itself, and it is a turn of its own (a real run)', () => {
  const { thread, timeline } = play('helper-rests');
  assert.deepEqual(thread.turns.map((turn) => turn.status), ['completed', 'completed']);
  const [mine, own] = thread.turns;
  // The user's turn: the call that started the helper answered "launched" at once, and the turn ended on "started".
  assert.deepEqual(top(thread, mine!.id), ["user: Use the Agent tool to start one sub-agent that lists the files in this folder and reports how many there are. Then reply with the single word 'started'.", 'thinking', 'tool: Agent', 'text']);
  // The helper kept working, its notification arrived, and the program answered unprompted: a turn headed by a quiet line
  // saying what ended (not a user message), then the agent's reply.
  assert.deepEqual(top(thread, own!.id), ['behind: The helper “List files in helper-repo folder” finished.', 'thinking', 'text']);
  assert.match(said(thread).at(-1)!, /^バックグラウンド/);
  // The helper's own work stays under its call, in the turn that started it.
  const agent = tools(thread).find((entry) => entry.name === 'Agent')!;
  const under = thread.entries.filter((entry) => entry.kind !== 'user' && entry.kind !== 'notice' && entry.parent === agent.id);
  assert.deepEqual(under.map((entry) => entry.kind), ['thinking', 'tool', 'text']);
  assert.ok(under.every((entry) => entry.turn === mine!.id));
  // The status shows work while the helper runs behind the idle conversation and stops at its end; the program's own turn
  // then works and rests like any other.
  assert.deepEqual(timeline, ['working 0', 'working 1', 'idle 1', 'idle 0', 'working 0', 'idle 0']);
  assert.equal(own!.usage?.output, 254);
  assert.equal(own!.error, null);
  assert.equal(thread.unseen, true);
  atRest(thread);
});

test('a helper that ends while a message of the user’s is at work: Claude Code takes its end into that turn, said where it was taken in (a real run)', () => {
  const { thread, timeline } = play('helper-during');
  // No turn of the program's own: the second message's turn absorbed the helper's end and ended once.
  assert.deepEqual(thread.turns.map((turn) => [turn.id, turn.status]), [['turn-1', 'completed'], ['turn-2', 'completed']]);
  assert.deepEqual(top(thread, 'turn-2'), [
    "user: Run this exact shell command with the Bash tool, in the foreground: python3 -c 'import time; time.sleep(45)' and then reply with the single word 'slept'.",
    'tool: Bash',
    'behind: The helper “Sleep then count folder files” finished.',
    'thinking',
    'text',
  ]);
  // The helper's last words arrived during the second turn; they are drawn under its call, in the first turn.
  const agent = tools(thread).find((entry) => entry.name === 'Agent')!;
  const work = blocksOf(thread.entries).find((block) => block.kind === 'work' && block.tools.some((tool) => tool.id === agent.id));
  assert.ok(work?.kind === 'work');
  assert.deepEqual(work.inside.get(agent.id)?.map((entry) => entry.kind), ['tool', 'tool', 'thinking', 'text']);
  // Claude Code also reports long foreground commands as tasks (a helper's and the turn's own); their ends are not news.
  assert.equal(thread.entries.filter((entry) => entry.kind === 'user' && entry.origin === 'behind').length, 1);
  // The helper counts from its start until its notification, which arrived during the second turn.
  assert.deepEqual(timeline, ['working 0', 'working 1', 'idle 1', 'working 1', 'working 0', 'idle 0']);
  atRest(thread);
});

test('a turn’s cost is what was spent since the result before it, not the whole run of the program (real runs)', () => {
  // In Claude Code 2.1.319 `total_cost_usd` is the run's cumulative cost: the second result includes the first's. A turn's
  // own cost is in `model_usage_since_last_result`.
  assert.deepEqual(play('helper-during').thread.turns.map((turn) => turn.cost?.toFixed(9)), ['0.004181640', '0.003602880']);
  // A turn the program started on its own includes what its helper spent since the previous turn.
  assert.deepEqual(play('helper-rests').thread.turns.map((turn) => turn.cost?.toFixed(9)), ['0.004620270', '0.005368835']);
  // A one-turn run costs the same either way.
  assert.equal(play('text').thread.turns[0]!.cost, 0.00161012);
});

test('no other recording has a turn the program began by itself: every request it makes there names the user’s message', () => {
  for (const name of ['text', 'read', 'resume', 'interrupt', 'ask', 'bash-allow', 'bash-deny', 'edit-allow', 'plan']) {
    const translator = new ClaudeTranslator();
    const own: string[] = [];
    for (const entry of fixture(name)) {
      if (entry.dir === 'in') {
        if (entry.frame['type'] === 'user') translator.began();
        continue;
      }
      for (const event of translator.feed(entry.frame, 1).events) if (event.type === 'turn-started' || (event.type === 'user' && event.origin === 'behind')) own.push(event.type);
    }
    assert.deepEqual(own, [], name);
  }
});
