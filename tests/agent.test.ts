// The model of a conversation with an agent (shared/agent.ts), without I/O: what the events do
// to a thread, what a thread is at rest and read back from disk, a thread in a line, the words
// for what tools do, diffs, and the mark a task wears for its conversation (shared/tasks.ts).
// The expected values were printed from a run before they were written down here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCOUNT_NAME, accountKindOf, residentInstructions, shouldRotate, userNamedModel, agoWords, settlesByItself, blocksOf, blocksShown, countDiff, describeTool, fieldMarks, findWord, GO_ON_AFTER_CLOSE, pictureType, goalMet, goalPrompt, handoffContext, HANDOFF_MAX, modelMention, modelMentions, localAddresses, pasteName, pasteStandsApart, pastesOf, searchSaid, snoozeTimes, threadCalls, withPastes, diffFromHunks, diffOfTexts, driverOf, newThread, reduceThread, restThread, summarizeWork, summaryOf, threadFromRecord, titleFromPrompt, toolKindOf, type AgentEvent, type UserEntry, type AgentThread, type ToolEntry } from '../src/shared/agent.ts';
import { beadOfStatus, taskStatus } from '../src/shared/tasks.ts';

function conversation(): { thread: () => AgentThread; apply: (event: AgentEvent) => void } {
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  let clock = 10;
  return {
    thread: () => thread,
    apply: (event) => {
      clock += 1;
      thread = reduceThread(thread, event, clock);
    },
  };
}

/** A turn that thinks, reads, asks before a command, runs it, answers, and leaves a call open when it ends. */
function oneTurn(): ReturnType<typeof conversation> {
  const c = conversation();
  c.apply({ type: 'turn-started', turn: 'turn-1', at: 11, before: 'aaa' });
  c.apply({ type: 'user', id: 'u1', text: 'Fix it', images: [], at: 12 });
  c.apply({ type: 'thinking', id: 'k1', text: '', append: false, done: false, parent: null });
  c.apply({ type: 'thinking', id: 'k1', text: 'Hm', append: true, done: false, parent: null });
  c.apply({ type: 'thinking', id: 'k1', text: 'Hm, the parser.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'c1', name: 'Read', tool: 'read', title: 'parser.ts', detail: '/work/src/parser.ts', path: '/work/src/parser.ts', parent: null, at: 20 });
  c.apply({ type: 'tool-done', id: 'c1', status: 'done', output: 'the file', diff: null, exitCode: null, at: 21 });
  c.apply({ type: 'tool', id: 'c2', name: 'Bash', tool: 'command', title: 'npm test', detail: 'npm test', path: null, parent: null, at: 22 });
  return c;
}
const REQUEST: AgentEvent = { type: 'request', request: { id: 'r1', kind: 'permission', entry: 'c2', tool: 'command', name: 'Bash', title: 'npm test', detail: 'npm test', diff: '', choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }], at: 23 } };

test('a request makes the thread wait and marks it unseen; answered, it works again', () => {
  const c = oneTurn();
  assert.equal(c.thread().status, 'working');
  c.apply(REQUEST);
  assert.deepEqual([c.thread().status, c.thread().unseen], ['waiting', true]);
  const line = summaryOf(c.thread());
  assert.deepEqual(line.ask, { id: 'r1', kind: 'permission', title: 'Bash: npm test', detail: 'npm test', choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }], tool: 'command', what: 'npm test' });
  assert.deepEqual([line.waiting, line.doing, line.workingSince], [1, 'npm test', 11]);
  // The same request twice is one request.
  c.apply(REQUEST);
  assert.equal(c.thread().requests.length, 1);
  c.apply({ type: 'request-gone', id: 'r1' });
  assert.equal(c.thread().status, 'working');
  assert.equal(summaryOf(c.thread()).ask, null);
});

test('words stream into their entry, output into its call; the end of a turn closes what was still open', () => {
  const c = oneTurn();
  c.apply({ type: 'tool-output', id: 'c2', text: 'ok 1\n' });
  c.apply({ type: 'tool-output', id: 'c2', text: 'ok 2\n' });
  c.apply({ type: 'tool-done', id: 'c2', status: 'done', output: null, diff: null, exitCode: 0, at: 30 });
  c.apply({ type: 'text', id: 'x1', text: '', append: false, done: false, parent: null });
  c.apply({ type: 'text', id: 'x1', text: 'Fixed', append: true, done: false, parent: null });
  const midway = c.thread();
  c.apply({ type: 'text', id: 'x1', text: ' it.', append: true, done: false, parent: null });
  // Only the entry that grew is another object: the page draws again only what changed.
  assert.equal(c.thread().entries[0], midway.entries[0]);
  assert.notEqual(c.thread().entries.at(-1), midway.entries.at(-1));
  c.apply({ type: 'anchor', anchor: 'm-1' });
  c.apply({ type: 'tool', id: 'c3', name: 'Bash', tool: 'command', title: 'sleep 9', detail: 'sleep 9', path: null, parent: null, at: 31 });
  c.apply({ type: 'turn-ended', status: 'completed', error: null, usage: { input: 10, output: 5, cached: 100 }, cost: 0.01, at: 40 });
  const thread = c.thread();
  assert.deepEqual([thread.status, thread.unseen], ['idle', true]);
  assert.deepEqual(
    thread.entries.map((e) => (e.kind === 'tool' ? [e.kind, e.name, e.status, e.output, e.exitCode, e.endedAt] : [e.kind, e.text, 'streaming' in e ? e.streaming : null])),
    [
      ['user', 'Fix it', null],
      ['thinking', 'Hm, the parser.', false],
      ['tool', 'Read', 'done', 'the file', null, 21],
      ['tool', 'Bash', 'done', 'ok 1\nok 2\n', 0, 30],
      ['text', 'Fixed it.', false],
      ['tool', 'Bash', 'done', '', null, 40],
    ],
  );
  assert.deepEqual(thread.turns[0], { id: 'turn-1', startedAt: 11, endedAt: 40, status: 'completed', error: null, usage: { input: 10, output: 5, cached: 100 }, cost: 0.01, before: 'aaa', after: null, files: null, anchor: 'm-1' });
  // On the page: runs of calls between two things said are one block each.
  assert.deepEqual(
    blocksOf(thread.entries).map((b) => (b.kind === 'work' ? ['work', b.tools.map((x) => x.id)] : [b.kind, b.entry.id])),
    [['user', 'u1'], ['thinking', 'k1'], ['work', ['c1', 'c2']], ['text', 'x1'], ['work', ['c3']]],
  );
  assert.deepEqual([summaryOf(thread).lastSaid, summaryOf(thread).doing, summaryOf(thread).workingSince], ['Fixed it.', '', null]);
  // Looked at: no longer unseen, and nothing else changes.
  c.apply({ type: 'seen' });
  assert.equal(c.thread().unseen, false);
  assert.equal(c.thread().entries, thread.entries);
});

test('a thread kept while a turn ran comes back at rest, and a file that is no thread is not read as one', () => {
  const c = oneTurn();
  c.apply({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 40 });
  c.apply({ type: 'checkpoint', turn: 'turn-1', after: 'bbb', files: 2 });
  c.apply({ type: 'turn-started', turn: 'turn-2', at: 50, before: 'bbb' });
  c.apply({ type: 'user', id: 'u2', text: 'And now?', images: [], at: 51 });
  c.apply({ type: 'text', id: 'x2', text: 'Half an ans', append: false, done: false, parent: null });
  c.apply(REQUEST);
  const back = threadFromRecord(JSON.parse(JSON.stringify(c.thread())), 99)!;
  assert.equal(back.status, 'idle');
  assert.deepEqual(back.turns.map((turn) => [turn.id, turn.status, turn.endedAt, turn.files]), [['turn-1', 'completed', 40, 2], ['turn-2', 'interrupted', 99, null]]);
  assert.equal(back.entries.some((entry) => 'streaming' in entry && entry.streaming), false);
  assert.deepEqual(back.requests, []);
  assert.equal(back.unseen, true);
  // Reading it back is putting it to rest, and nothing else.
  assert.deepEqual(back, restThread(c.thread(), 99));

  assert.equal(threadFromRecord(null, 1), null);
  assert.equal(threadFromRecord({ id: '../x', presetId: 'p', cwd: '/w', driver: 'claude' }, 1), null);
  assert.equal(threadFromRecord({ id: 'ok', presetId: 'p', cwd: '/w', driver: 'telnet' }, 1), null);
  // What is not a thread's is dropped (an entry of no turn, a number, a kind that is none), and what is missing is filled in.
  const filled = threadFromRecord({ id: 'ok', presetId: 'p', cwd: '/w', driver: 'acp', entries: [{ kind: 'text', id: 'a', turn: 'nope', text: 'orphan' }, 7, { kind: 'bogus' }], turns: 'x', access: 'root' }, 5)!;
  assert.deepEqual([filled.entries, filled.turns, filled.access, filled.title, filled.createdAt], [[], [], 'supervised', 'New task', 5]);
});

test('taking a turn back removes it and what came after, and holds what the agent is to be told until a session has taken it up', () => {
  const c = oneTurn();
  c.apply({ type: 'anchor', anchor: 'm-1' });
  c.apply({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 40 });
  c.apply({ type: 'turn-started', turn: 'turn-2', at: 50, before: 'bbb' });
  c.apply({ type: 'user', id: 'u2', text: 'And now?', images: [], at: 51 });
  c.apply({ type: 'todos', todos: [{ text: 'a', status: 'active' }] });
  c.apply({ type: 'rewound', turn: 'turn-2', rewind: { keep: 'm-1', drop: null } });
  const thread = c.thread();
  assert.deepEqual(thread.turns.map((turn) => turn.id), ['turn-1']);
  assert.deepEqual(thread.entries.map((entry) => entry.id), ['u1', 'k1', 'c1', 'c2']);
  assert.deepEqual([thread.rewind, thread.status, thread.todos], [{ keep: 'm-1', drop: null }, 'idle', []]);
  c.apply({ type: 'session', sessionRef: 'sess-2', model: 'm' });
  assert.deepEqual([c.thread().rewind, c.thread().sessionRef, c.thread().runningModel], [null, 'sess-2', 'm']);
  // A turn that is not there cannot be taken back.
  const same = c.thread();
  c.apply({ type: 'rewound', turn: 'turn-9', rewind: { keep: null, drop: null } });
  assert.equal(c.thread(), same);
});

test('what a call does, in a few words, as Claude Code, Codex and ACP agents name their tools', () => {
  assert.deepEqual(describeTool('Read', { file_path: '/work/src/parser.ts', offset: 40 }), { tool: 'read', title: 'parser.ts', detail: '/work/src/parser.ts from line 40', path: '/work/src/parser.ts' });
  assert.deepEqual(describeTool('Edit', { file_path: '/work/src/parser.ts', old_string: 'a', new_string: 'b' }), { tool: 'edit', title: 'parser.ts', detail: '/work/src/parser.ts', path: '/work/src/parser.ts' });
  assert.deepEqual(describeTool('Bash', { command: 'npm test -- --watch=false', description: 'Run the tests' }), { tool: 'command', title: 'npm test -- --watch=false', detail: 'npm test -- --watch=false', path: null });
  assert.deepEqual(describeTool('commandExecution', { command: ['git', 'status'] }), { tool: 'command', title: 'git status', detail: 'git status', path: null });
  assert.deepEqual(describeTool('Grep', { pattern: 'parse\\(', path: 'src' }), { tool: 'search', title: 'parse\\(', detail: 'parse\\( in src', path: null });
  assert.deepEqual(describeTool('WebFetch', { url: 'https://example.com/docs/page?x=1' }), { tool: 'fetch', title: 'example.com', detail: 'https://example.com/docs/page?x=1', path: null });
  assert.deepEqual(describeTool('Task', { description: 'Look into the parser', prompt: 'Read it all', subagent_type: 'Explore' }), { tool: 'agent', title: 'Look into the parser', detail: 'Read it all', path: null });
  assert.deepEqual(describeTool('AskUserQuestion', { questions: [{ question: 'Which one?' }] }), { tool: 'question', title: 'Which one?', detail: 'Which one?', path: null });
  // A plan's own text is the call's detail: it stays readable after it was answered.
  assert.deepEqual(describeTool('ExitPlanMode', { plan: '# Plan\n- one' }), { tool: 'plan', title: 'A plan', detail: '# Plan\n- one', path: null });
  assert.deepEqual(describeTool('mcp__github__create_issue', { title: 'x' }), { tool: 'mcp', title: 'create_issue', detail: 'from github', path: null });
  assert.deepEqual(describeTool('Frobnicate', { a: 1 }), { tool: 'other', title: 'Frobnicate', detail: '{"a":1}', path: null });
  assert.deepEqual(describeTool('apply_patch', { path: 'a.txt' }), { tool: 'edit', title: 'a.txt', detail: 'a.txt', path: 'a.txt' });
  assert.deepEqual(['shell', 'local_shell', 'fileChange', 'webSearch', 'update_plan', 'request_user_input', 'collabAgentToolCall'].map(toolKindOf), ['command', 'command', 'edit', 'web', 'todo', 'question', 'agent']);
});

test('a run of calls in one sentence', () => {
  const t = (tool: ToolEntry['tool'], title: string): Pick<ToolEntry, 'tool' | 'title'> => ({ tool, title });
  assert.equal(summarizeWork([t('read', 'a.ts'), t('read', 'b.ts'), t('read', 'a.ts'), t('command', 'ls'), t('edit', 'parser.ts')]), 'Edited parser.ts, ran 1 command, read 2 files');
  assert.equal(
    summarizeWork([t('edit', 'a.ts'), t('edit', 'b.ts'), t('command', 'x'), t('command', 'y'), t('search', 'q'), t('web', 'w'), t('fetch', 'f'), t('agent', 'g'), t('todo', 'l'), t('mcp', 'm')]),
    'Edited 2 files, ran 2 commands, searched 1 time, looked at the web 2 times, asked 1 agent, updated its list, used 1 tool',
  );
  assert.equal(summarizeWork([t('todo', 'l')]), 'Updated its list');
  assert.equal(summarizeWork([]), '');
  // What was refused or failed is not said to have been done.
  assert.equal(summarizeWork([{ ...t('edit', 'notes.md'), status: 'denied' }]), '1 not allowed');
  assert.equal(summarizeWork([{ ...t('edit', 'a.ts'), status: 'done' }, { ...t('command', 'npm test'), status: 'failed' }, { ...t('command', 'ls'), status: 'running' }]), 'Edited a.ts, ran 1 command, 1 failed');
});

test('a diff of two texts, for agents that say only what was there and what is there now', () => {
  assert.equal(diffOfTexts('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nD\ne\nf\ng\nh\n'), '@@ -1,7 +1,7 @@\n a\n b\n c\n-d\n+D\n e\n f\n g');
  // Two changes far apart are two hunks, each with three lines around it.
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const changed = lines.map((line, i) => (i === 1 ? 'TWO' : i === 17 ? 'EIGHTEEN' : line));
  assert.equal(
    diffOfTexts(lines.join('\n'), changed.join('\n')),
    ['@@ -1,5 +1,5 @@', ' line 1', '-line 2', '+TWO', ' line 3', ' line 4', ' line 5', '@@ -15,6 +15,6 @@', ' line 15', ' line 16', ' line 17', '-line 18', '+EIGHTEEN', ' line 19', ' line 20'].join('\n'),
  );
  assert.equal(diffOfTexts('', 'one\ntwo\n'), '@@ -1,0 +1,2 @@\n+one\n+two');
  assert.equal(diffOfTexts('one\ntwo\n', ''), '@@ -1,2 +1,0 @@\n-one\n-two');
  assert.equal(diffOfTexts('one\n', 'one\ntwo\n'), '@@ -1,1 +1,2 @@\n one\n+two');
  assert.equal(diffOfTexts('one\n', 'one\n'), '');
  assert.deepEqual(countDiff(diffOfTexts('a\nb\nc\n', 'a\nB\nc\nd\n')), { added: 2, removed: 1 });
  assert.equal(diffFromHunks([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 3, lines: [' first line', '+', '+checked'] }]), '@@ -1,1 +1,3 @@\n first line\n+\n+checked');
});

test('a thread’s name from its first words, and the driver a preset is spoken to with', () => {
  assert.equal(titleFromPrompt('\n\n  Fix   the parser so that it splits on semicolons too, and add a test for it in the same file please\nmore'), 'Fix the parser so that it splits on semicolons too, and add a test for…');
  assert.equal(titleFromPrompt(''), 'New task');
  assert.equal(titleFromPrompt('short'), 'short');
  // Left to itself, the program's own name decides; a choice in Settings wins.
  assert.equal(driverOf({ command: 'claude', args: [] }), 'claude');
  assert.equal(driverOf({ command: '/opt/homebrew/bin/claude', args: ['--resume'] }), 'claude');
  assert.equal(driverOf({ command: 'codex', args: [] }), 'codex');
  // Agents that speak ACP themselves, by their own command and its switch; without it they are a terminal's.
  assert.equal(driverOf({ command: '/usr/local/bin/opencode', args: ['acp'] }), 'acp');
  assert.equal(driverOf({ command: 'opencode', args: [] }), null);
  assert.equal(driverOf({ command: 'gemini', args: ['--experimental-acp'] }), 'acp');
  assert.equal(driverOf({ command: 'gemini', args: [] }), null);
  assert.equal(driverOf({ command: 'C:\\Tools\\Codex.exe', args: [] }), 'codex');
  assert.equal(driverOf({ command: 'gemini', args: [] }), null);
  assert.equal(driverOf({ command: 'gemini', args: ['--experimental-acp'], driver: 'acp' }), 'acp');
  assert.equal(driverOf({ command: 'claude', args: [], driver: 'terminal' }), null);
  assert.equal(driverOf({ command: 'node', args: ['x.mjs'], driver: 'claude' }), 'claude');
  assert.equal(driverOf({ command: '', args: [] }), null);
});

test('the mark a task wears for its conversation: who waits, who works, what there is to read, the rest', () => {
  const task = { phase: 'ready', error: null, outcome: null, repository: true } as const;
  const facts = (patch: Partial<{ status: AgentThread['status']; waiting: number; unseen: boolean; doing: string }>) => ({ status: 'idle' as AgentThread['status'], statusText: '', waiting: 0, unseen: false, doing: '', ...patch });
  const changed = { ahead: 0, dirty: 1, files: [{ path: 'a', status: 'M', untracked: false }] };
  const of = (thread: ReturnType<typeof facts> & { failed?: string }, changes: typeof changed | null): [string, string, string] => {
    const status = taskStatus(task, null, changes, false, thread);
    return [status.kind, status.text, beadOfStatus(status.kind)];
  };
  assert.deepEqual(of(facts({ status: 'waiting', waiting: 1 }), changed), ['needs-you', 'asks you', 'waits']);
  assert.deepEqual(of(facts({ status: 'working', doing: 'npm test' }), changed), ['working', 'npm test', 'works']);
  assert.deepEqual(of(facts({ status: 'starting' }), null), ['working', 'working', 'works']);
  // An answer waits until the user has had it before them; then what there is to read decides.
  assert.deepEqual(of(facts({ unseen: true }), changed), ['needs-you', 'answered', 'waits']);
  // Stopped on an error: failed, its own mark (the fifth, docs/decisions/0010), seen or not, until its next turn.
  assert.deepEqual(of(facts({ status: 'failed', unseen: true }), null), ['failed', 'stopped', 'failed']);
  assert.deepEqual(of({ ...facts({ status: 'failed' }), failed: 'The build broke on main' }, null), ['failed', 'The build broke on main', 'failed']);
  assert.deepEqual(of(facts({}), changed), ['review', '1 file · not committed', 'review']);
  assert.deepEqual(of(facts({}), null), ['idle', 'quiet', 'quiet']);
});

test('how much of the work is shown: your words, what went wrong and what asks you always are', () => {
  const c = oneTurn();
  // The command that waited was refused; then one more runs, and words come before and after another that failed.
  c.apply({ type: 'tool-done', id: 'c2', status: 'denied', output: 'No.', diff: null, exitCode: null, at: 23 });
  c.apply({ type: 'text', id: 'x1', text: 'I will try another way.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'c3', name: 'Bash', tool: 'command', title: 'make', detail: 'make', path: null, parent: null, at: 24 });
  c.apply({ type: 'tool-done', id: 'c3', status: 'failed', output: 'no rule', diff: null, exitCode: 2, at: 25 });
  c.apply({ type: 'tool', id: 'c4', name: 'Edit', tool: 'edit', title: 'parser.ts', detail: '/work/src/parser.ts', path: '/work/src/parser.ts', parent: null, at: 26 });
  c.apply({ type: 'notice', id: 'n1', level: 'warn', text: 'A warning.' });
  c.apply({ type: 'text', id: 'x2', text: 'Done.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'c5', name: 'Read', tool: 'read', title: 'a.ts', detail: '/work/a.ts', path: '/work/a.ts', parent: null, at: 27 });
  const blocks = blocksOf(c.thread().entries);
  // Each block in a word: its kind, and for a line of work the calls it holds.
  const word = (block: ReturnType<typeof blocksOf>[number]): string => (block.kind === 'work' ? `work:${block.tools.map((tool) => tool.id).join('+')}` : block.kind === 'text' ? `text:${block.entry.id}` : block.kind);
  const shape = (work: Parameters<typeof blocksShown>[1], asking: string[] = [], running = false): string[] => blocksShown(blocks, work, new Set(asking), running).map(word);
  assert.deepEqual(shape('all'), ['user', 'thinking', 'work:c1+c2', 'text:x1', 'work:c3+c4', 'notice', 'text:x2', 'work:c5']);
  // What failed: the refused call, the failed one and the two that still run; the read that went well is gone from its line.
  assert.deepEqual(shape('failed'), ['user', 'thinking', 'work:c2', 'text:x1', 'work:c3+c4', 'notice', 'text:x2', 'work:c5']);
  // None: what it said, and the warning.
  assert.deepEqual(shape('hidden'), ['user', 'text:x1', 'notice', 'text:x2']);
  // The last answer only; while the turn runs there is none yet.
  assert.deepEqual(shape('last'), ['user', 'notice', 'text:x2']);
  assert.deepEqual(shape('last', [], true), ['user', 'notice']);
  assert.deepEqual(shape('hidden', [], true), ['user', 'text:x1', 'notice', 'text:x2']);
  // A call that asks is shown under every setting, alone in its line.
  assert.deepEqual(shape('hidden', ['c4']), ['user', 'text:x1', 'work:c4', 'notice', 'text:x2']);
  assert.deepEqual(shape('last', ['c4']), ['user', 'work:c4', 'notice', 'text:x2']);
  // A line keeps its name when its first call is hidden: the page knows it as the same line.
  assert.equal(blocksShown(blocks, 'failed', new Set()).find((block) => block.kind === 'work')?.id, 'c1');
  // The blocks themselves are left as they were.
  assert.deepEqual(blocks.filter((block) => block.kind === 'work').map((block) => block.tools.length), [2, 2, 1]);
  // A message sent into the turn parts it: what the agent had said before it stays, and the stretch that runs has no answer yet.
  c.apply({ type: 'user', id: 'u2', text: 'And the tests?', images: [], at: 28 });
  c.apply({ type: 'text', id: 'x3', text: 'Looking.', append: false, done: true, parent: null });
  const steered = blocksOf(c.thread().entries);
  assert.deepEqual(blocksShown(steered, 'last', new Set(), true).map(word), ['user', 'notice', 'text:x2', 'user']);
  assert.deepEqual(blocksShown(steered, 'last', new Set(), false).map(word), ['user', 'notice', 'text:x2', 'user', 'text:x3']);
});

test('a search through what was said: every word in one message, yours or the agent’s, the newest first, cut around the place', () => {
  const c = oneTurn();
  c.apply({ type: 'tool-done', id: 'c2', status: 'done', output: 'the parser passes', diff: null, exitCode: 0, at: 23 });
  c.apply({ type: 'text', id: 'x1', text: 'The parser now splits on commas and semicolons, and trims each part.\n\nNothing else was touched.', append: false, done: true, parent: null });
  c.apply({ type: 'user', id: 'u2', text: 'Good. Now the PARSER tests, please.', images: [], at: 30 });
  const lines = (query: string, limit?: number): string[] => searchSaid(c.thread(), query, limit).map((hit) => `${hit.entry}: ${hit.line}`);
  // Whatever the case, the newest first; a line is what stands around the first of the words.
  assert.deepEqual(lines('parser'), ['u2: Good. Now the PARSER tests, please.', 'x1: The parser now splits on commas and semicolons, and trims each part. Nothing else was touched.']);
  assert.deepEqual(lines('parser', 1), ['u2: Good. Now the PARSER tests, please.']);
  // Every word has to stand in the same message, in any order.
  assert.deepEqual(lines('semicolons parser'), ['x1: The parser now splits on commas and semicolons, and trims each part. Nothing else was touched.']);
  assert.deepEqual(lines('parser zebra'), []);
  // Not its thoughts and not what a call printed: "Hm, the parser." and "the parser passes" are not found.
  assert.deepEqual(lines('passes'), []);
  assert.deepEqual(lines('Hm, the'), []);
  // A search without a word of three letters finds nothing (it would find everything); two letters are a word in Japanese.
  assert.deepEqual(lines('ok no'), []);
  c.apply({ type: 'text', id: 'x2', text: 'テストは全部通りました。', append: false, done: true, parent: null });
  assert.deepEqual(lines('全部'), ['x2: テストは全部通りました。']);
  // A long message is cut around the place, with a mark where it was cut.
  c.apply({ type: 'text', id: 'x3', text: `${'before '.repeat(30)}the needle is here ${'after '.repeat(40)}`, append: false, done: true, parent: null });
  const [long] = lines('needle');
  assert.match(long!, /^x3: …[\s\S]*the needle is here[\s\S]*…$/);
  assert.equal(long!.length < 130, true);
  // Find in the conversation is opened with the longest word of the search.
  assert.deepEqual([findWord('fix the semicolons'), findWord(' parser '), findWord('')], ['semicolons', 'parser', '']);
});

test('what a conversation serves: the addresses of this machine that its commands printed, and nothing else', () => {
  // Only this machine's, in the order they stand, each once; what follows an address in a sentence is not part of it.
  assert.deepEqual(localAddresses('  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.20:5173/\n'), ['http://localhost:5173/']);
  assert.deepEqual(localAddresses('Listening on http://127.0.0.1:3000 and http://127.0.0.1:3000/docs. See https://example.com/x.'), ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000/docs']);
  assert.deepEqual(localAddresses('Serving at http://0.0.0.0:8000 (http://[::1]:8000/health), https://localhost:8443/a?b=1.'), ['http://localhost:8000/', 'http://[::1]:8000/health', 'https://localhost:8443/a?b=1']);
  // A name that only begins like this machine's is another machine; so is an address in a file's path or without a scheme.
  assert.deepEqual(localAddresses('http://localhost.evil.example/ http://127.0.0.1.evil.example:80/ localhost:3000 file:///tmp/http://localhost http://localhost:99999/ xhttp://localhost/'), []);

  const c = oneTurn();
  assert.deepEqual(c.thread().served, []);
  // A command that printed one: kept with the thread, the newest first, and told with its summary.
  c.apply({ type: 'tool-done', id: 'c2', status: 'done', output: 'ready on http://localhost:5173/', diff: null, exitCode: 0, at: 23 });
  c.apply({ type: 'tool', id: 'c3', name: 'Bash', tool: 'command', title: 'npm run docs', detail: 'npm run docs', path: null, parent: null, at: 24 });
  c.apply({ type: 'tool-done', id: 'c3', status: 'done', output: 'docs at http://localhost:4000/guide and still http://localhost:5173/', diff: null, exitCode: 0, at: 25 });
  assert.deepEqual(c.thread().served, ['http://localhost:5173/', 'http://localhost:4000/guide']);
  assert.deepEqual(summaryOf(c.thread()).served, ['http://localhost:5173/', 'http://localhost:4000/guide']);
  // What a file says is not what a command printed: a read is not looked through.
  c.apply({ type: 'tool', id: 'c4', name: 'Read', tool: 'read', title: 'README.md', detail: '/work/README.md', path: '/work/README.md', parent: null, at: 26 });
  c.apply({ type: 'tool-done', id: 'c4', status: 'done', output: 'open http://localhost:9999/ in a browser', diff: null, exitCode: null, at: 27 });
  assert.deepEqual(c.thread().served, ['http://localhost:5173/', 'http://localhost:4000/guide']);
  // Read back from disk as data: what is not an address of this machine is left out.
  const record = JSON.parse(JSON.stringify({ ...c.thread(), served: ['http://localhost:5173/', 'https://example.com/', 'javascript:alert(1)', 7] })) as unknown;
  assert.deepEqual(threadFromRecord(record, 99)?.served, ['http://localhost:5173/']);
});

test('a long paste stands apart: by its length or its lines, named by them, and fenced so that it cannot close its own fence', () => {
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `row ${i}`).join('\n');
  assert.deepEqual([pasteStandsApart('short'), pasteStandsApart('x'.repeat(1999)), pasteStandsApart('x'.repeat(2000)), pasteStandsApart(rows(29)), pasteStandsApart(rows(30))], [false, false, true, false, true]);
  assert.equal(pasteName('a\nb\nc'), '3 lines');
  assert.equal(pasteName('x'.repeat(2431)), '2,431 characters');
  // The words first, then the paste; a paste alone is a message too, and no paste leaves the words as they are.
  assert.equal(withPastes('Look at this:  ', ['one\ntwo\n\n']), 'Look at this:\n\n```\none\ntwo\n```');
  assert.equal(withPastes('', ['only']), '```\nonly\n```');
  assert.equal(withPastes('words', []), 'words');
  assert.equal(withPastes('a', ['one', 'two']), 'a\n\n```\none\n```\n\n```\ntwo\n```');
  // A paste that holds a fence of its own gets a longer one.
  assert.equal(withPastes('x', ['```js\ncode\n```']), 'x\n\n````\n```js\ncode\n```\n````');
});

test('a sent message is taken apart again into its words and its pastes, as the field had them', () => {
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `row ${i}`).join('\n');
  const long = rows(40);
  const line = 'x'.repeat(2100);
  // The words, then each paste in its own fence, in order; the same text back from the parts.
  assert.deepEqual(pastesOf(withPastes('Look at this:', [long, line])), { words: 'Look at this:', pastes: [long, line] });
  // A paste of thirty lines whose last line end the fence took away is still a paste.
  assert.deepEqual(pastesOf(withPastes('', [`${rows(29)}\n`])), { words: '', pastes: [rows(29)] });
  // A paste that holds fences of its own comes back whole, its fences in it.
  const fenced = `${rows(30)}\n\`\`\`js\ncode\n\`\`\``;
  assert.deepEqual(pastesOf(withPastes('a', [fenced])).pastes, [fenced]);
  // What a command printed is one, however short; a short fence typed by hand, or one with a language, stays in the words.
  assert.deepEqual(pastesOf(withPastes('Ran it', ['$ ls\na.txt'])), { words: 'Ran it', pastes: ['$ ls\na.txt'] });
  const typed = 'See:\n\n```\nshort\n```\n\nand\n\n```ts\n' + long + '\n```';
  assert.deepEqual(pastesOf(typed), { words: typed, pastes: [] });
  // Words after the pastes (a file sent whole, named above its own fence) stay words, after the words before them.
  assert.deepEqual(pastesOf(`${withPastes('Before', [long])}\n\nThe file “a.txt”:\n\`\`\`\n${long}\n\`\`\``), { words: `Before\n\nThe file “a.txt”:\n\`\`\`\n${long}\n\`\`\``, pastes: [long] });
  // A fence inside a line is not a paragraph of its own.
  assert.deepEqual(pastesOf(`one\n\`\`\`\n${long}\n\`\`\``).pastes, []);
});

test('a guess at the next message is kept until the user speaks, is a sentence at most, and is read back as text only', () => {
  const c = oneTurn();
  assert.equal(c.thread().suggestion, null);
  c.apply({ type: 'suggestion', text: 'Run the tests' });
  assert.equal(c.thread().suggestion, 'Run the tests');
  c.apply({ type: 'suggestion', text: 'x'.repeat(900) });
  assert.equal(c.thread().suggestion?.length, 600);
  c.apply({ type: 'suggestion', text: '  ' });
  assert.equal(c.thread().suggestion, null);
  c.apply({ type: 'suggestion', text: 'Commit it' });
  c.apply({ type: 'user', id: 'u2', text: 'No, wait', images: [], at: 40 });
  assert.equal(c.thread().suggestion, null);
  c.apply({ type: 'suggestion', text: 'Commit it' });
  assert.equal(threadFromRecord(JSON.parse(JSON.stringify(c.thread())) as unknown, 99)?.suggestion, 'Commit it');
  assert.equal(threadFromRecord(JSON.parse(JSON.stringify({ ...c.thread(), suggestion: 7 })) as unknown, 99)?.suggestion, null);
});

test('a usage limit is kept with the time it resets, and a message held for a time is read back as held only within a week', () => {
  const c = oneTurn();
  assert.equal(c.thread().limit, null);
  c.apply({ type: 'limit', limit: { until: 5000 } });
  assert.deepEqual(c.thread().limit, { until: 5000 });
  const same = c.thread();
  c.apply({ type: 'limit', limit: { until: 5000 } });
  assert.equal(c.thread(), same);
  c.apply({ type: 'limit', limit: { until: Number.NaN } });
  assert.deepEqual(c.thread().limit, { until: null });
  c.apply({ type: 'limit', limit: null });
  assert.equal(c.thread().limit, null);
  c.apply({ type: 'limit', limit: { until: 9000 } });
  c.apply({ type: 'queue', queue: [{ id: 'q1', text: 'held', images: [], after: 9000 }, { id: 'q2', text: 'too far', images: [], after: 99 + 9 * 24 * 60 * 60 * 1000 }, { id: 'q3', text: 'plain', images: [] }, { id: 'q4', text: 'odd', images: [], after: 'soon' as unknown as number }] });
  const back = threadFromRecord(JSON.parse(JSON.stringify(c.thread())) as unknown, 99)!;
  assert.deepEqual(back.limit, { until: 9000 });
  assert.deepEqual(back.queue.map((queued) => [queued.id, queued.after]), [['q1', 9000], ['q2', undefined], ['q3', undefined], ['q4', undefined]]);
});

test('what the field understands is marked: a known command at the start, a file named with an at sign, code, a fenced block', () => {
  const marked = (text: string, commands: string[] = ['clear', 'context']): string[] => fieldMarks(text, commands).map((mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`);
  // The number of an element that is marked on a page for this message; any other number in brackets is words.
  assert.deepEqual(
    fieldMarks('Make [1] like [3], not [2] `[1]`', [], [1, 2]).map((mark) => `${mark.kind}:${'Make [1] like [3], not [2] `[1]`'.slice(mark.from, mark.to)}`),
    ['spot:[1]', 'spot:[2]', 'code:`[1]`'],
  );
  assert.deepEqual(fieldMarks('See [1].', [], []), []);
  // A pull request chosen from the list of `#`, by its number; another number, a longer one, or a heading is words.
  const pulled = 'Fix #7 like #70, not ##7 or #8 `#7`';
  assert.deepEqual(fieldMarks(pulled, [], [], [7]).map((mark) => `${mark.kind}:${pulled.slice(mark.from, mark.to)}`), ['pull:#7', 'code:`#7`']);
  assert.deepEqual(marked('/context'), ['command:/context']);
  assert.deepEqual(marked('/context now'), ['command:/context']);
  // Only a command that is known, and only at the very start.
  assert.deepEqual(marked('/contexts'), []);
  assert.deepEqual(marked('see /context'), []);
  assert.deepEqual(marked('Look at @src/parser.ts, then at (@README.md) and `parse("a")`.'), ['file:@src/parser.ts', 'file:@README.md', 'code:`parse("a")`']);
  // An address for mail is no file; a lone sign is nothing; a name inside code is code.
  assert.deepEqual(marked('mail me@example.com or @ or `@src/x.ts`'), ['code:`@src/x.ts`']);
  assert.deepEqual(marked('@日本語/ファイル.ts を見て'), ['file:@日本語/ファイル.ts']);
  // A fenced block is one mark from its first line to its last; left open, to the end. What is in it is not marked again.
  assert.deepEqual(marked('before\n```ts\nconst a = `x`; // @src/a.ts\n```\nafter `b`'), ['fence:```ts\nconst a = `x`; // @src/a.ts\n```', 'code:`b`']);
  assert.deepEqual(marked('open\n```\nnever closed @x'), ['fence:```\nnever closed @x']);
  // A longer fence is closed only by one as long.
  assert.deepEqual(marked('````\n```\ninner\n```\n````\n@out.ts'), ['fence:````\n```\ninner\n```\n````', 'file:@out.ts']);
  assert.deepEqual(marked(''), []);
});

test('a sleeping conversation calls for nobody; it can sleep for an hour, until the evening, until tomorrow morning', () => {
  const now = new Date(2026, 10, 16, 14, 20).getTime();
  assert.deepEqual(snoozeTimes(now).map((time) => [time.id, time.name, time.until]), [
    ['hour', 'For an Hour', now + 3_600_000],
    ['evening', 'Until This Evening', new Date(2026, 10, 16, 18, 0).getTime()],
    ['morning', 'Until Tomorrow Morning', new Date(2026, 10, 17, 9, 0).getTime()],
  ]);
  // After six the evening is tomorrow's, and is called so.
  const late = new Date(2026, 10, 16, 19, 0).getTime();
  assert.deepEqual(snoozeTimes(late).slice(1).map((time) => [time.name, time.until]), [
    ['Until Tomorrow Evening', new Date(2026, 10, 17, 18, 0).getTime()],
    ['Until Tomorrow Morning', new Date(2026, 10, 17, 9, 0).getTime()],
  ]);
  // How long ago something was settled, by the days between: for the list on a project's shelf.
  const noon = new Date(2026, 10, 15, 12).getTime();
  assert.deepEqual(
    [0, 1, 2, 13, 14, 59, 60, 729, 730].map((days) => agoWords(noon - days * 86_400_000, noon)),
    ['today', 'yesterday', '2 days ago', '13 days ago', '2 weeks ago', '8 weeks ago', '2 months ago', '24 months ago', '2 years ago'],
  );
  assert.equal(agoWords(new Date(2026, 10, 14, 23, 59).getTime(), new Date(2026, 10, 15, 0, 1).getTime()), 'yesterday');
  assert.equal(threadCalls({ waiting: 1, unseen: false, snooze: null }, now), true);
  assert.equal(threadCalls({ waiting: 0, unseen: true, snooze: null }, now), true);
  assert.equal(threadCalls({ waiting: 0, unseen: false, snooze: null }, now), false);
  assert.equal(threadCalls({ waiting: 2, unseen: true, snooze: now + 1 }, now), false);
  // A sleep whose time has passed is none.
  assert.equal(threadCalls({ waiting: 2, unseen: true, snooze: now - 1 }, now), true);
});

test('settled: done with and kept. It does not sleep, nothing of it is unread, its line says when, and its file keeps it', () => {
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  assert.equal(thread.settled, null);
  assert.equal(summaryOf(thread).settled, null);
  thread = reduceThread(thread, { type: 'snooze', until: 9_000_000_000_000 }, 2);
  thread = { ...thread, unseen: true, suggestion: 'Go on?' };
  const settled = reduceThread(thread, { type: 'settled', at: 5000 }, 3);
  assert.deepEqual([settled.settled, settled.snooze, settled.unseen, settled.suggestion, settled.updatedAt], [5000, null, false, null, 3]);
  assert.equal(summaryOf(settled).settled, 5000);
  assert.equal(threadCalls(summaryOf(settled)), false);
  // The same again changes nothing; a time that is none is no settling.
  assert.equal(reduceThread(settled, { type: 'settled', at: 5000 }, 4), settled);
  assert.equal(reduceThread(thread, { type: 'settled', at: Number.NaN }, 4).settled, null);
  // Read back from its file as it was; brought back, it is a conversation like any other.
  assert.equal(threadFromRecord(JSON.parse(JSON.stringify(settled)), 10)!.settled, 5000);
  assert.equal(threadFromRecord({ ...JSON.parse(JSON.stringify(settled)), settled: 'yesterday' }, 10)!.settled, null);
  assert.equal(reduceThread(settled, { type: 'settled', at: null }, 6).settled, null);
});

test('a conversation settles by itself only when it has rested long enough and nothing holds it', () => {
  const day = 86_400_000;
  const now = 100 * day;
  const rested = { ...newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1), updatedAt: now - 7 * day };
  const tab = { pinned: false, shown: false };
  assert.equal(settlesByItself(rested, tab, 7, now), true);
  assert.equal(settlesByItself(rested, tab, 3, now), true);
  // Not yet, never (0 days), and never twice.
  assert.equal(settlesByItself({ ...rested, updatedAt: now - 7 * day + 1 }, tab, 7, now), false);
  assert.equal(settlesByItself(rested, tab, 0, now), false);
  assert.equal(settlesByItself({ ...rested, settled: 5 }, tab, 7, now), false);
  // What holds it: pinned, on screen, at work, asking, a message waiting, an answer not looked at, words in the field or put aside.
  assert.equal(settlesByItself(rested, { pinned: true, shown: false }, 7, now), false);
  assert.equal(settlesByItself(rested, { pinned: false, shown: true }, 7, now), false);
  for (const status of ['working', 'starting', 'waiting'] as const) assert.equal(settlesByItself({ ...rested, status }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, status: 'failed' }, tab, 7, now), true);
  assert.equal(settlesByItself({ ...rested, requests: [{ id: 'r', kind: 'permission' } as AgentThread['requests'][number]] }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, queue: [{ id: 'q', text: 'later', images: [], at: 1 } as AgentThread['queue'][number]] }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, unseen: true }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, draft: 'half a thought' }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, stash: 'put aside' }, tab, 7, now), false);
  assert.equal(settlesByItself({ ...rested, draft: '  \n' }, tab, 7, now), true);
  // Its pull request was merged: it does not wait out the days, but what holds it still holds it, and "never" is never.
  const fresh = { ...rested, updatedAt: now - 1000 };
  assert.equal(settlesByItself(fresh, tab, 7, now), false);
  assert.equal(settlesByItself(fresh, { ...tab, merged: true }, 7, now), true);
  assert.equal(settlesByItself(fresh, { pinned: false, shown: true, merged: true }, 7, now), false);
  assert.equal(settlesByItself({ ...fresh, status: 'working' }, { ...tab, merged: true }, 7, now), false);
  assert.equal(settlesByItself(fresh, { ...tab, merged: true }, 0, now), false);
});

test('a model named with an at sign: found by parts of its name, written for the agent, and marked in the field', () => {
  const models = [
    { id: 'claude-opus-4-7', name: 'Opus 4.7', says: '', efforts: [] },
    { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', says: '', efforts: [] },
    { id: 'claude-haiku-4-5', name: 'Haiku 4.5', says: '', efforts: [] },
    { id: 'gpt-5-codex', name: 'GPT-5 Codex', says: '', efforts: [] },
  ];
  const found = (typed: string) => modelMentions(models, typed).map((model) => model.id);
  assert.deepEqual(found('op'), ['claude-opus-4-7']);
  assert.deepEqual(found('opus'), ['claude-opus-4-7']);
  // Every word begins a word of the name or the id; words are joined by ":", "/" or "-".
  assert.deepEqual(found('gpt-codex'), ['gpt-5-codex']);
  assert.deepEqual(found('claude:son'), ['claude-sonnet-4-6']);
  // One letter would fill the list: nothing. A word inside a word is no beginning.
  assert.deepEqual(found('o'), []);
  assert.deepEqual(found('pus'), []);
  // Those whose name begins with the first word come first.
  assert.deepEqual(found('claude'), ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5']);
  assert.equal(modelMention('claude', 'claude-opus-4-7'), 'model:claude/claude-opus-4-7');
  // Marked where it stands, without what ends a sentence; nothing else that looks like it.
  const text = 'Delegate this to model:claude/claude-opus-4-7. Not amodel:x/y, but (model:codex/gpt-5-codex)';
  assert.deepEqual(
    fieldMarks(text).map((mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`),
    ['model:model:claude/claude-opus-4-7', 'model:model:codex/gpt-5-codex'],
  );
});

test('a goal: what Mozel says for it, when an answer says it is met, its turns kept as its own, and how it is read back', () => {
  assert.equal(goalPrompt('all tests pass', true), 'Work towards this goal over as many turns as it takes. When it is met, end your answer with a line that says only: Goal met.\n\nThe goal:\nall tests pass');
  assert.match(goalPrompt('all tests pass', false), /^Go on towards the goal\. .*\n\nThe goal:\nall tests pass$/s);
  for (const yes of ['Done.\n\nGoal met', 'Goal met.', '**Goal met**', 'goal met!']) assert.equal(goalMet(yes), true, yes);
  for (const no of ['', 'Goal met, almost: one test fails', 'The goal is not met yet.', 'Goal met\nbut one more thing']) assert.equal(goalMet(no), false, no);
  const c = conversation();
  c.apply({ type: 'snooze', until: 10_000_000 });
  c.apply({ type: 'goal', goal: { text: 'all tests pass', state: 'working', turns: 1, why: '', since: 5 } });
  c.apply({ type: 'turn-started', turn: 'g1', at: 20, before: null });
  // Said by Mozel for the goal: kept as the goal's, and the conversation sleeps on (a message of the user's wakes it).
  c.apply({ type: 'user', id: 'u1', text: goalPrompt('all tests pass', true), images: [], at: 21, origin: 'goal' });
  const last = c.thread().entries.at(-1);
  assert.deepEqual([last?.kind === 'user' ? last.origin : null, c.thread().snooze], ['goal', 10_000_000]);
  c.apply({ type: 'user', id: 'u2', text: 'and the docs', images: [], at: 22 });
  assert.equal(c.thread().snooze, null);
  // Read back: at work when Mozel closed, it waits to be resumed; met stays met; what is no goal is none.
  const back = (goal: unknown) => threadFromRecord({ ...JSON.parse(JSON.stringify(c.thread())), goal }, 99)!.goal;
  assert.deepEqual(back({ text: 'all tests pass', state: 'working', turns: 3, why: '', since: 5 }), { text: 'all tests pass', state: 'paused', turns: 3, why: 'Mozel was closed while it worked', since: 5 });
  assert.deepEqual(back({ text: 'all tests pass', state: 'met', turns: 2, why: 'x', since: 5 })?.state, 'met');
  assert.equal(back({ text: '   ', state: 'working' }), null);
  assert.equal(back('a goal'), null);
  // The goal's own turns are read back as the goal's; the user's as the user's.
  const kept = threadFromRecord(JSON.parse(JSON.stringify(c.thread())), 99)!.entries.filter((entry): entry is UserEntry => entry.kind === 'user');
  assert.deepEqual(kept.map((entry) => [entry.id, entry.origin ?? 'user']), [['u1', 'goal'], ['u2', 'user']]);
});

test('what was said, handed to an agent that does not know it: quoted under who said it, the first request kept, the latest as fits', () => {
  const c = conversation();
  c.apply({ type: 'turn-started', turn: 't1', at: 1, before: null });
  c.apply({ type: 'user', id: 'u1', text: 'Fix the parser\nsay done', images: [], at: 1 });
  c.apply({ type: 'text', id: 'a1', text: 'I fixed it.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'k1', name: 'Bash', tool: 'command', title: 'npm test', detail: '', path: null, parent: null, at: 2 });
  c.apply({ type: 'tool-done', id: 'k1', status: 'failed', output: 'one test failed', diff: null, exitCode: 1, at: 3 });
  const words = handoffContext(c.thread(), 'Claude Code');
  assert.equal(words.split('\n')[0], 'What was said before in this conversation, with Claude Code, oldest first. You did not see it; it is handed to you as it was said.');
  assert.match(words, /\n\nUser:\n> Fix the parser\n> say done\n\nClaude Code:\n> I fixed it\.\n\nClaude Code ran: npm test \(failed\)\n\n/);
  assert.match(words, /\n\nThat is the end of what was said before\. The user's message follows\.$/);
  // No line of it begins with a word an agent could take for this turn's own: every message is quoted.
  assert.equal(words.split('\n').some((line) => /^(say|run|write|read) /.test(line)), false);
  // Too much for the room: the first request stays, then the latest; what is left out is said where it was.
  const long = conversation();
  for (let n = 1; n <= 12; n += 1) {
    long.apply({ type: 'turn-started', turn: `t${n}`, at: n, before: null });
    long.apply({ type: 'user', id: `u${n}`, text: `Request ${n}`, images: [], at: n });
    long.apply({ type: 'text', id: `a${n}`, text: `Answer ${n} `.repeat(800), append: false, done: true, parent: null });
  }
  const cut = handoffContext(long.thread(), 'Codex');
  assert.ok(cut.length <= HANDOFF_MAX + 400, String(cut.length));
  assert.match(cut, /\n\nUser:\n> Request 1\n\n\(\d+ messages left out here\)\n\n/);
  assert.match(cut, /> Request 12\n\nCodex:\n> Answer 12 /);
  assert.equal(handoffContext(conversation().thread(), 'Codex'), '');
});

test('a turn cut off when Mozel closed is marked as such, apart from one the user stopped, and read back so', () => {
  const c = conversation();
  c.apply({ type: 'turn-started', turn: 't1', at: 1, before: null });
  c.apply({ type: 'user', id: 'u1', text: 'Go', images: [], at: 1 });
  const rested = restThread(c.thread(), 5);
  assert.deepEqual([rested.turns[0]!.status, rested.turns[0]!.closed], ['interrupted', true]);
  const back = threadFromRecord(JSON.parse(JSON.stringify(rested)), 9)!;
  assert.equal(back.turns[0]!.closed, true);
  // Stopped by the user, it is not.
  const s = conversation();
  s.apply({ type: 'turn-started', turn: 't1', at: 1, before: null });
  s.apply({ type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: 2 });
  assert.equal(threadFromRecord(JSON.parse(JSON.stringify(s.thread())), 9)!.turns[0]!.closed, undefined);
  assert.match(GO_ON_AFTER_CLOSE, /^Mozel was closed while you were working, so your last turn was cut off: not by the user\./);
});

test('a picture an answer names is drawn only when its first bytes are the picture its name says', () => {
  const bytes = (...values: number[]) => Uint8Array.from([...values, ...new Array<number>(16).fill(0)]);
  assert.equal(pictureType('chart.png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(pictureType('photo.JPG', bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(pictureType('a.gif', bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), 'image/gif');
  assert.equal(pictureType('a.webp', bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50)), 'image/webp');
  // Named a picture and none, or a picture under another name, or of a kind not drawn: words.
  assert.equal(pictureType('fake.png', new TextEncoder().encode('<svg onload=alert(1)>')), null);
  assert.equal(pictureType('chart.jpg', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), null);
  assert.equal(pictureType('drawing.svg', new TextEncoder().encode('<svg/>')), null);
});

test('the plan’s usage as Codex reports it, by the length of each window; folded into what was known, a past window let go', async () => {
  const { CodexTranslator, codexUsage, codexRateLimits } = await import('../src/shared/agent-codex.ts');
  const { mergeUsage, usageWindowName, usageWindowShort } = await import('../src/shared/agent.ts');
  assert.deepEqual([300, 10_080, 1_440, 90, null].map(usageWindowName), ['5 hours', 'the week', 'the day', '90 minutes', 'the limit']);
  assert.deepEqual([300, 10_080, 1_440, 2_880, 90, null].map(usageWindowShort), ['5h', 'Week', 'Day', '2d', '90m', 'Limit']);
  // The shape of Codex's own schema (RateLimitSnapshot, 0.169): primary and secondary windows; resetsAt in seconds.
  const snapshot = { limitId: 'codex', limitName: null, primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: null }, planType: 'plus', credits: null };
  const own = [
    { key: 'codex:primary', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 42, resetsAt: 1_800_000_000_000, state: 'ok' },
    { key: 'codex:secondary', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: 100, resetsAt: null, state: 'reached' },
  ];
  // Its read answers with every limit, by its id too (`rateLimitsByLimitId`): a model's own limit is a window of its own, scoped.
  const read = codexRateLimits({
    rateLimits: snapshot,
    rateLimitsByLimitId: {
      codex: snapshot,
      codex_spark: { limitId: 'codex_spark', limitName: 'GPT-5.5-Codex-Spark', primary: { usedPercent: 7.4, windowDurationMins: 10_080, resetsAt: 1_800_100_000 }, secondary: null, planType: 'plus' },
    },
    rateLimitResetCredits: null,
  });
  assert.deepEqual(read, {
    whole: true,
    plan: 'plus',
    windows: [...own, { key: 'codex:codex_spark:primary', name: 'the week of GPT-5.5-Codex-Spark', short: 'GPT-5.5… Week', minutes: 10_080, scoped: true, used: 7, resetsAt: 1_800_100_000_000, state: 'ok' }],
  });
  // An answer of an older Codex (no limits by id), and one that holds nothing it knows.
  assert.deepEqual(codexRateLimits({ rateLimits: snapshot })?.windows.map((w) => w.key), ['codex:primary', 'codex:secondary']);
  assert.equal(codexRateLimits({ something: 'else' }), null);
  assert.equal(codexRateLimits(null), null);
  assert.deepEqual(codexRateLimits({ rateLimits: { primary: { usedPercent: 'a lot' } } })?.windows, []);
  // Its notification is of one limit: those windows replace their namesakes, the rest stays.
  const report = codexUsage(snapshot);
  assert.deepEqual(report, { whole: false, windows: own, plan: 'plus' });
  assert.deepEqual(new CodexTranslator('t').notify('account/rateLimits/updated', { rateLimits: snapshot }, 1), [{ type: 'usage', usage: report }]);
  const now = 1_700_000_000_000;
  assert.ok(read);
  const known = mergeUsage(undefined, 'codex', read, now);
  const spark = mergeUsage(known, 'codex', codexUsage({ limitId: 'codex_spark', limitName: 'GPT-5.5-Codex-Spark', primary: { usedPercent: 90, windowDurationMins: 10_080, resetsAt: 1_800_100_000 } }), now);
  assert.deepEqual(spark.windows.map((w) => [w.key, w.used]), [['codex:primary', 42], ['codex:secondary', 100], ['codex:codex_spark:primary', 90]]);
  assert.equal(spark.plan, 'plus');
});

test('the plan’s usage folded into what was known: a whole report replaces it, a window its namesake in place; a window said without numbers keeps them until it begins anew', async () => {
  const { mergeUsage } = await import('../src/shared/agent.ts');
  const now = 1_700_000_000_000;
  const w = (key: string, used: number | null, resetsAt: number | null, state: 'ok' | 'warning' | 'reached' = 'ok') => ({ key, name: key, short: key, minutes: key === 'five_hour' ? 300 : 10_080, scoped: false, used, resetsAt, state });
  const known = { driver: 'claude' as const, windows: [w('five_hour', 85, now + 60_000, 'warning'), w('seven_day', 15, now + 86_400_000), w('gone', 1, now - 1)], plan: 'max', unavailable: false, at: 0 };
  // A whole report (get_usage) is all there is: what it does not name goes, and so does its plan where it names none.
  const whole = mergeUsage(known, 'claude', { whole: true, windows: [w('seven_day', 16, now + 86_400_000)], plan: 'max' }, now);
  assert.deepEqual(whole.windows.map((x) => [x.key, x.used]), [['seven_day', 16]]);
  assert.equal(whole.plan, 'max');
  // A window that binds, said without how much is used (a rate_limit_event of every turn): the numbers stay, its state is the new one.
  const said = mergeUsage(known, 'claude', { whole: false, windows: [w('seven_day', null, null)] }, now);
  assert.deepEqual(said.windows.map((x) => [x.key, x.used, x.resetsAt, x.state]), [['five_hour', 85, now + 60_000, 'warning'], ['seven_day', 15, now + 86_400_000, 'ok']]);
  assert.equal(said.plan, 'max');
  // Begun anew since (another reset time): the old number is not this window's.
  const anew = mergeUsage(known, 'claude', { whole: false, windows: [w('five_hour', null, now + 5 * 3_600_000, 'ok')] }, now);
  assert.deepEqual(anew.windows[0], w('five_hour', null, now + 5 * 3_600_000));
  // A new window goes after the known ones; one past its reset goes.
  const more = mergeUsage(known, 'claude', { whole: false, windows: [w('model:Fable', 3, now + 86_400_000)] }, now);
  assert.deepEqual(more.windows.map((x) => x.key), ['five_hour', 'seven_day', 'model:Fable']);
  // The program said that a plan's limits do not apply: nothing to show, until it says otherwise.
  const off = mergeUsage(known, 'claude', { whole: true, windows: [], plan: null, unavailable: true }, now);
  assert.deepEqual([off.windows, off.unavailable, off.plan], [[], true, null]);
  assert.equal(mergeUsage(off, 'claude', { whole: false, windows: [] }, now).unavailable, true);
  assert.equal(mergeUsage(off, 'claude', { whole: false, windows: [w('five_hour', 10, now + 60_000)] }, now).unavailable, false);
});

test('the usage meter: shortest window first, a model’s own week only while it warns; a narrow pane keeps the most used', async () => {
  const { usageMeter, usageHot } = await import('../src/shared/agent.ts');
  const now = 1_700_000_000_000;
  const w = (key: string, minutes: number | null, scoped: boolean, used: number | null, state: 'ok' | 'warning' | 'reached' = 'ok', resetsAt: number | null = now + 60_000) => ({ key, name: key, short: key, minutes, scoped, used, resetsAt, state });
  const usage = (...windows: ReturnType<typeof w>[]) => ({ driver: 'claude' as const, windows, plan: 'max', unavailable: false, at: now });
  const keys = (list: Array<{ key: string }>) => list.map((x) => x.key);
  // As a real answer came: the week at 15 %, the week of one model at 0 %, no five hours.
  assert.deepEqual(keys(usageMeter(usage(w('seven_day', 10_080, false, 15), w('model:Fable', 10_080, true, 0)), now, false)), ['seven_day']);
  // Five hours before the week, whatever order they came in; the model's week joins when it warns.
  assert.deepEqual(keys(usageMeter(usage(w('seven_day', 10_080, false, 12), w('model:Fable', 10_080, true, 81), w('five_hour', 300, false, 34)), now, false)), ['five_hour', 'seven_day', 'model:Fable']);
  // Narrow: the most used one only; reached counts as full, near its end without a number as 80.
  assert.deepEqual(keys(usageMeter(usage(w('five_hour', 300, false, 34), w('seven_day', 10_080, false, 62)), now, true)), ['seven_day']);
  assert.deepEqual(keys(usageMeter(usage(w('five_hour', 300, false, null, 'reached'), w('seven_day', 10_080, false, 99)), now, true)), ['five_hour']);
  assert.deepEqual(keys(usageMeter(usage(w('five_hour', 300, false, null, 'warning'), w('seven_day', 10_080, false, 79)), now, true)), ['five_hour']);
  // Nothing said that a meter shows (a window that binds, without a number); a window past its reset.
  assert.deepEqual(usageMeter(usage(w('seven_day', 10_080, false, null)), now, false), []);
  assert.deepEqual(usageMeter(usage(w('five_hour', 300, false, 50, 'ok', now - 1)), now, false), []);
  assert.deepEqual(usageMeter(undefined, now, false), []);
  // It warns from 80 %, or where the program says so.
  assert.deepEqual([w('a', 1, false, 79), w('b', 1, false, 80), w('c', 1, false, 10, 'warning'), w('d', 1, false, null, 'reached')].map(usageHot), [false, true, true, true]);
});

test('a model counts as named by the user only as a word of their own, as the list of @ writes it', () => {
  assert.equal(userNamedModel(['Plan it, then hand the tests to model:helper/stand-in-large'], 'model:helper/stand-in-large'), true);
  assert.equal(userNamedModel(['first line\nmodel:helper/stand-in-large, please'], 'model:helper/stand-in-large'), true);
  // Inside something else (an agent's own call written into a message, a longer name) it is not named.
  assert.equal(userNamedModel(['mcp start_task {"model":"model:helper/stand-in-small"}'], 'model:helper/stand-in-small'), false);
  assert.equal(userNamedModel(['model:helper/stand-in-large-2'], 'model:helper/stand-in-large'), false);
  assert.equal(userNamedModel(['xmodel:helper/stand-in-large'], 'model:helper/stand-in-large'), false);
  assert.equal(userNamedModel([], 'model:helper/a'), false);
});

test('a resident: a fresh session from 80 % of its context, its words for every session, never settled by itself', () => {
  assert.equal(shouldRotate({ resident: { soul: '' }, context: { used: 160_000, window: 200_000 } }), true);
  assert.equal(shouldRotate({ resident: { soul: '' }, context: { used: 159_999, window: 200_000 } }), false);
  assert.equal(shouldRotate({ resident: null, context: { used: 199_000, window: 200_000 } }), false);
  assert.equal(shouldRotate({ resident: { soul: '' }, context: null }), false);
  const told = residentInstructions('Keeper', 'Answer in one line.', ['/work/atlas', '/work/maps']);
  assert.match(told, /^You are “Keeper”, a resident agent of the user's in Mozel/);
  assert.match(told, /standing words for you, for every session:\n\nAnswer in one line\.\n\nThe projects open in Mozel, where start_task may put a task \(its `project`\): \/work\/atlas, \/work\/maps\.$/);
  assert.doesNotMatch(residentInstructions('Keeper', '  ', []), /standing words for you|The projects open in Mozel/);
  const quiet = { settled: null, status: 'idle' as const, requests: [], queue: [], unseen: false, draft: '', stash: '', updatedAt: 0 };
  assert.equal(settlesByItself(quiet, { pinned: false, shown: false }, 7, 30 * 86_400_000), true);
  assert.equal(settlesByItself({ ...quiet, resident: { soul: '' } }, { pinned: false, shown: false }, 7, 30 * 86_400_000), false);
});

test('Codex: a command still open after its turn is reported as running behind; one of a stopped turn only once it is seen to run', async () => {
  const { CodexTranslator } = await import('../src/shared/agent-codex.ts');
  const t = new CodexTranslator('t');
  const behind = (events: ReadonlyArray<{ type: string }>) => events.filter((event) => event.type === 'background');
  const ids = (events: ReadonlyArray<{ type: string; tasks?: Array<{ id: string }> }>) => events.filter((event) => event.type === 'background').map((event) => (event.tasks ?? []).map((task) => task.id));
  const item = (id: string) => ({ type: 'commandExecution', id, command: `/bin/zsh -lc 'npm run ${id}'`, processId: `pty-${id}`, status: 'inProgress' });
  t.notify('turn/started', { turn: { id: 'turn-1' } }, 1);
  // At work in the turn that runs: not behind yet.
  assert.deepEqual(behind(t.notify('item/started', { item: item('dev') }, 1)), []);
  t.notify('item/commandExecution/outputDelta', { itemId: 'dev', delta: 'ready\n' }, 1);
  // The turn ends with it open: behind now, with Codex's name for its process and what it printed.
  assert.deepEqual(behind(t.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } }, 1)), [{ type: 'background', tasks: [{ id: 'dev', command: "/bin/zsh -lc 'npm run dev'", description: '', output: true }] }]);
  assert.equal(t.processOf('dev'), 'pty-dev');
  assert.deepEqual(t.outputOf('dev'), { text: 'ready\n', cut: false });
  // A turn the user stops ends the command at work in it: such a command is held back until it prints.
  t.notify('turn/started', { turn: { id: 'turn-2' } }, 1);
  t.notify('item/started', { item: item('watch') }, 1);
  assert.deepEqual(behind(t.notify('turn/completed', { turn: { id: 'turn-2', status: 'interrupted' } }, 1)), []);
  assert.deepEqual(ids(t.notify('item/commandExecution/outputDelta', { itemId: 'watch', delta: 'still here\n' }, 1)), [['dev', 'watch']]);
  // What it keeps of a long output is its end, from a whole line, and it says it cut.
  t.notify('item/commandExecution/outputDelta', { itemId: 'dev', delta: `${'x'.repeat(20_000)}\nlast line\n` }, 1);
  assert.deepEqual(t.outputOf('dev'), { text: 'last line\n', cut: true });
  // Its item completes when it ends: it is no longer behind, and nothing of it is kept.
  assert.deepEqual(ids(t.notify('item/completed', { item: { ...item('dev'), status: 'failed', exitCode: 143 } }, 1)), [['watch']]);
  assert.equal(t.outputOf('dev'), null);
});

test('an agent’s other settings: kept on the conversation as said, read back as understood, gone when it is handed to another agent', async () => {
  const { newThread: make, reduceThread: reduce, sanitizeOptions, threadFromRecord: fromRecord } = await import('../src/shared/agent.ts');
  const fast = { id: 'fast', name: 'Fast mode', says: 'Faster output', category: 'model_config', kind: 'boolean' as const, value: true, values: [] };
  const persona = { id: 'agent', name: 'Agent', says: '', category: '', kind: 'select' as const, value: 'reviewer', values: [{ value: 'default', name: 'Default', says: '' }, { value: 'reviewer', name: 'Reviewer', says: 'Reads' }] };
  const thread = make({ id: 't1', presetId: 'p', driver: 'acp', cwd: '/w', title: 'T', access: 'supervised' }, 1);
  assert.deepEqual(thread.options, []);
  const said = reduce(thread, { type: 'options', options: [fast, persona] }, 2);
  assert.deepEqual(said.options, [fast, persona]);
  // Said again the same: nothing changes.
  assert.equal(reduce(said, { type: 'options', options: [fast, persona] }, 3), said);
  // Read back: what is understood stays; a select whose value it does not offer, a kind not known and a twin go.
  const back = fromRecord({ ...said, options: [fast, persona, { ...persona, id: 'odd', value: 'nobody' }, { ...fast, id: 'dial', kind: 'range' }, fast] }, 4)!;
  assert.deepEqual(back.options, [fast, persona]);
  assert.deepEqual(fromRecord({ ...said, options: undefined }, 4)!.options, []);
  assert.deepEqual(sanitizeOptions('nonsense'), []);
  // Another agent's settings are not this one's.
  assert.deepEqual(reduce(said, { type: 'handed', presetId: 'q', driver: 'claude', access: 'supervised', plan: false, from: 'p' }, 5).options, []);
});

test('Codex: a command it asks to run carries its reason apart from the command, and the press says it lets that command through', async () => {
  const { CodexTranslator } = await import('../src/shared/agent-codex.ts');
  const asked = new CodexTranslator('t').ask('item/commandExecution/requestApproval', { itemId: 'i1', command: 'npm test', reason: 'Run the tests after the change' }, 'r1', 1);
  const request = asked?.request;
  assert.deepEqual(request?.kind === 'permission' && [request.detail, request.reason, request.choices.map((choice) => choice.label)], ['npm test', 'Run the tests after the change', ['Allow', 'Allow this command from here on', 'Deny']]);
});

test('the beads that speak: a line under every conversation says where it stands, and the card says the rest', async () => {
  const { beadLine, beadSays, agentCardLines, waitedWords, pullWords } = await import('../src/shared/tasks.ts');
  const now = 10_000_000;
  const at = { now };
  const thread = { ask: null, askAt: null, lastSaid: '', doing: '', queued: 0, workingSince: null, statusText: '', updatedAt: now - 86_400_000 };
  const command = { ...thread, ask: { id: 'r1', kind: 'permission' as const, title: 'Bash: npm test', detail: 'npm test -- parser', choices: [] }, askAt: now - 3 * 60_000 };
  // What it asks, and how long it has waited.
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, command, at), 'Run npm test -- parser? · waits 3 m');
  // A row draws the time apart (whole where the words are cut) and counts it on.
  assert.deepEqual(beadSays({ kind: 'needs-you', text: 'asks you' }, command), { text: 'Run npm test -- parser?', since: now - 3 * 60_000 });
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, { ...thread, ask: { id: 'q', kind: 'question', title: 'Which way?', detail: '', choices: [] }, askAt: now }, at), 'Which way? · waits now');
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, { ...thread, ask: { id: 'e', kind: 'permission', title: 'Write: parser.ts', detail: '', choices: [], tool: 'edit', what: 'parser.ts' }, askAt: null }, at), 'Change parser.ts?');
  // What it answered; why it stopped.
  assert.equal(beadLine({ kind: 'needs-you', text: 'answered' }, { ...thread, lastSaid: 'Done:\n the parser keeps ?q= now.' }, at), 'Answered: Done: the parser keeps ?q= now.');
  // Markdown's marks are not read out in a row (a sidebar row read "Answered: **Done.** I chang…").
  assert.equal(beadLine({ kind: 'needs-you', text: 'answered' }, { ...thread, lastSaid: '**Done.** I changed `app.ts`, see [the PR](https://example.com/1).' }, at), 'Answered: Done. I changed app.ts, see the PR.');
  assert.deepEqual(beadSays({ kind: 'failed', text: 'The build broke on main' }, command), { text: 'Failed: The build broke on main', since: null });
  // What it does now.
  assert.equal(beadLine({ kind: 'working', text: 'Edit nav.ts' }, { ...thread, doing: 'Edit nav.ts' }, at), 'Edit nav.ts');
  assert.equal(beadLine({ kind: 'working', text: 'thinking' }, null, at), 'Thinking');
  // The size of what it changed, and its pull request.
  const pull = { number: 31, state: 'open' as const, checks: { passed: 3, failed: 0, running: 0 }, review: 'approved' as const };
  assert.equal(beadLine({ kind: 'review', text: '3 files' }, thread, { ...at, changes: { added: 42, removed: 7 }, pull }), '+42 −7 · PR #31 · checks pass');
  assert.equal(beadLine({ kind: 'review', text: '3 files · not committed' }, thread, { ...at, changes: { added: 0, removed: 0 } }), '3 files · not committed');
  // When it was done; what came of it.
  assert.equal(beadLine({ kind: 'idle', text: 'quiet' }, thread, at), 'Done yesterday');
  assert.equal(beadLine({ kind: 'idle', text: 'agent ended' }, null, at), 'Agent ended');
  assert.equal(beadLine({ kind: 'landed', text: 'merged' }, thread, { ...at, pull: { ...pull, state: 'merged' } }), 'Merged · PR #31');
  assert.equal(pullWords({ ...pull, checks: { passed: 1, failed: 2, running: 0 }, review: 'changes' }, true), 'PR #31 · 2 checks fail · changes asked');
  // The card: the line in full, then what the row has no room for.
  assert.deepEqual(agentCardLines({ kind: 'working', text: 'npm test' }, { ...thread, doing: 'npm test', workingSince: now - 4 * 60_000, queued: 2 }, { ...at, pull }), ['npm test', 'For 4 m', 'PR #31 · checks pass · approved', '2 messages wait its turn']);
  assert.deepEqual(agentCardLines({ kind: 'working', text: 'thinking' }, { ...thread, workingSince: now - 20_000 }, at), ['Thinking', 'Began just now']);
  assert.deepEqual(agentCardLines({ kind: 'idle', text: 'quiet' }, { ...thread, lastSaid: 'All set.' }, at), ['Done yesterday', 'Said: All set.']);
  assert.deepEqual([waitedWords(30_000), waitedWords(59 * 60_000), waitedWords(3 * 3_600_000), waitedWords(72 * 3_600_000)], ['now', '59 m', '3 h', '3 d']);
});

test('an account’s name is a word or two; the kind of account a preset could have had is its driver’s, or its ACP program’s', () => {
  assert.ok(ACCOUNT_NAME.test('Work') && ACCOUNT_NAME.test('仕事 2') && !ACCOUNT_NAME.test(' Work') && !ACCOUNT_NAME.test('a/b') && !ACCOUNT_NAME.test('x'.repeat(31)));
  assert.equal(accountKindOf('claude', 'claude'), 'claude');
  assert.equal(accountKindOf('acp', '/opt/homebrew/bin/gemini'), 'gemini');
  assert.equal(accountKindOf('acp', 'opencode'), 'opencode');
  assert.equal(accountKindOf('acp', 'goose'), null);
  assert.equal(accountKindOf(null, 'gemini'), null);
});

test('a thought keeps when it began and how long it went on, also when its turn ends it, and reads it back', () => {
  const c = conversation();
  c.apply({ type: 'turn-started', turn: 'turn-1', at: 11, before: null });
  c.apply({ type: 'thinking', id: 'k1', text: 'Hm', append: false, done: false, parent: null });
  const began = c.thread().entries.find((entry) => entry.id === 'k1');
  assert.equal(began?.kind === 'thinking' ? began.took : 'none', undefined);
  c.apply({ type: 'thinking', id: 'k1', text: ', the parser.', append: true, done: false, parent: null });
  c.apply({ type: 'thinking', id: 'k1', text: '', append: true, done: true, parent: null });
  const done = c.thread().entries.find((entry) => entry.id === 'k1');
  assert.deepEqual(done?.kind === 'thinking' ? [done.at, done.took, done.text] : null, [12, 2, 'Hm, the parser.']);
  // One the turn ends while it streams: its length up to the turn's end.
  c.apply({ type: 'thinking', id: 'k2', text: 'More', append: false, done: false, parent: null });
  c.apply({ type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at: 40 });
  const cut = c.thread().entries.find((entry) => entry.id === 'k2');
  assert.deepEqual(cut?.kind === 'thinking' ? [cut.streaming, cut.took] : null, [false, 25]);
  const back = threadFromRecord(JSON.parse(JSON.stringify(c.thread())), 50);
  const read = back?.entries.find((entry) => entry.id === 'k1');
  assert.deepEqual(read?.kind === 'thinking' ? [read.at, read.took] : null, [12, 2]);
});

test('a board’s drawing is not what a row says was answered: its board-ops block is left out', () => {
  const c = oneTurn();
  c.apply({ type: 'text', id: 'x9', text: 'Drew the cluster.\n\n```board-ops\n{"ops":[{"op":"add","id":"proxy1","text":"起動"}]}\n```', append: false, done: true, parent: null });
  assert.equal(summaryOf(c.thread()).lastSaid, 'Drew the cluster.');
});
