// The conversation model (shared/agent.ts) without I/O: how events change a thread, a thread at rest and read back from
// disk, a thread as a summary line, tool descriptions, diffs, and a task's mark for its conversation (shared/tasks.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agoWords, settlesByItself, blocksOf, blocksShown, describeTool, fieldMarks, findWord, pictureType, modelMention, modelMentions, pasteName, pasteStandsApart, pastesOf, searchSaid, snoozeTimes, threadCalls, withPastes, driverOf, newThread, reduceThread, restThread, summarizeWork, summaryOf, threadFromRecord, titleFromPrompt, toolKindOf, type AgentEvent, type AgentThread, type ToolEntry } from '../src/shared/agent.ts';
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
  assert.deepEqual(line.ask, { id: 'r1', kind: 'permission', title: 'Bash: npm test', detail: 'npm test', tool: 'command', what: 'npm test' });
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
  const earlier = c.thread();
  c.apply({ type: 'text', id: 'x1', text: ' it.', append: true, done: false, parent: null });
  // Only the entry that grew is a new object, so the page redraws only what changed.
  assert.equal(c.thread().entries[0], earlier.entries[0]);
  assert.notEqual(c.thread().entries.at(-1), earlier.entries.at(-1));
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
  assert.deepEqual(thread.turns[0], { id: 'turn-1', startedAt: 11, endedAt: 40, status: 'completed', error: null, usage: { input: 10, output: 5, cached: 100 }, cost: 0.01, before: 'aaa', after: null, files: null });
  // On the page, consecutive calls between two texts form one block each.
  assert.deepEqual(
    blocksOf(thread.entries).map((b) => (b.kind === 'work' ? ['work', b.tools.map((x) => x.id)] : [b.kind, b.entry.id])),
    [['user', 'u1'], ['thinking', 'k1'], ['work', ['c1', 'c2']], ['text', 'x1'], ['work', ['c3']]],
  );
  assert.deepEqual([summaryOf(thread).lastSaid, summaryOf(thread).doing, summaryOf(thread).workingSince], ['Fixed it.', '', null]);
  // Seen: no longer unseen, and nothing else changes.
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
  // Reading it back equals putting it to rest, nothing more.
  assert.deepEqual(back, restThread(c.thread(), 99));

  assert.equal(threadFromRecord(null, 1), null);
  assert.equal(threadFromRecord({ id: '../x', presetId: 'p', cwd: '/w', driver: 'claude' }, 1), null);
  assert.equal(threadFromRecord({ id: 'ok', presetId: 'p', cwd: '/w', driver: 'telnet' }, 1), null);
  // Invalid parts are dropped (an entry without a turn, a number, an unknown kind) and missing fields are filled in.
  const filled = threadFromRecord({ id: 'ok', presetId: 'p', cwd: '/w', driver: 'acp', entries: [{ kind: 'text', id: 'a', turn: 'nope', text: 'orphan' }, 7, { kind: 'bogus' }], turns: 'x', access: 'root' }, 5)!;
  assert.deepEqual([filled.entries, filled.turns, filled.access, filled.title, filled.createdAt], [[], [], 'supervised', 'New task', 5]);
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
  // A plan's text is the call's detail, so it stays readable after it was answered.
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
  // Denied or failed calls are not reported as done.
  assert.equal(summarizeWork([{ ...t('edit', 'notes.md'), status: 'denied' }]), '1 not allowed');
  assert.equal(summarizeWork([{ ...t('edit', 'a.ts'), status: 'done' }, { ...t('command', 'npm test'), status: 'failed' }, { ...t('command', 'ls'), status: 'running' }]), 'Edited a.ts, ran 1 command, 1 failed');
});

test('a thread’s name from its first words, and the driver a preset is spoken to with', () => {
  assert.equal(titleFromPrompt('\n\n  Fix   the parser so that it splits on semicolons too, and add a test for it in the same file please\nmore'), 'Fix the parser so that it splits on semicolons too, and add a test for…');
  assert.equal(titleFromPrompt(''), 'New task');
  assert.equal(titleFromPrompt('short'), 'short');
  // By default the program's name decides; a choice in Settings wins.
  assert.equal(driverOf({ command: 'claude', args: [] }), 'claude');
  assert.equal(driverOf({ command: '/opt/homebrew/bin/claude', args: ['--resume'] }), 'claude');
  assert.equal(driverOf({ command: 'codex', args: [] }), 'codex');
  // Agents that speak ACP themselves, by their command and its argument; without it they run in a terminal.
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
  // An answer counts as waiting until the user has seen it; then the content decides.
  assert.deepEqual(of(facts({ unseen: true }), changed), ['needs-you', 'answered', 'waits']);
  // Stopped on an error: failed, its own mark, seen or not, until its next turn.
  assert.deepEqual(of(facts({ status: 'failed', unseen: true }), null), ['failed', 'stopped', 'failed']);
  assert.deepEqual(of({ ...facts({ status: 'failed' }), failed: 'The build broke on main' }, null), ['failed', 'The build broke on main', 'failed']);
  assert.deepEqual(of(facts({}), changed), ['review', '1 file · not committed', 'review']);
  assert.deepEqual(of(facts({}), null), ['idle', 'quiet', 'quiet']);
});

test('how much of the work is shown: your words, what went wrong and what asks you always are', () => {
  const c = oneTurn();
  // The waiting command was denied; then another runs, with text before and after a failed one.
  c.apply({ type: 'tool-done', id: 'c2', status: 'denied', output: 'No.', diff: null, exitCode: null, at: 23 });
  c.apply({ type: 'text', id: 'x1', text: 'I will try another way.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'c3', name: 'Bash', tool: 'command', title: 'make', detail: 'make', path: null, parent: null, at: 24 });
  c.apply({ type: 'tool-done', id: 'c3', status: 'failed', output: 'no rule', diff: null, exitCode: 2, at: 25 });
  c.apply({ type: 'tool', id: 'c4', name: 'Edit', tool: 'edit', title: 'parser.ts', detail: '/work/src/parser.ts', path: '/work/src/parser.ts', parent: null, at: 26 });
  c.apply({ type: 'notice', id: 'n1', level: 'warn', text: 'A warning.' });
  c.apply({ type: 'text', id: 'x2', text: 'Done.', append: false, done: true, parent: null });
  c.apply({ type: 'tool', id: 'c5', name: 'Read', tool: 'read', title: 'a.ts', detail: '/work/a.ts', path: '/work/a.ts', parent: null, at: 27 });
  const blocks = blocksOf(c.thread().entries);
  // Each block as a string: its kind, and for a work line the calls it holds.
  const word = (block: ReturnType<typeof blocksOf>[number]): string => (block.kind === 'work' ? `work:${block.tools.map((tool) => tool.id).join('+')}` : block.kind === 'text' ? `text:${block.entry.id}` : block.kind);
  const shape = (work: Parameters<typeof blocksShown>[1], asking: string[] = [], running = false): string[] => blocksShown(blocks, work, new Set(asking), running).map(word);
  assert.deepEqual(shape('all'), ['user', 'thinking', 'work:c1+c2', 'text:x1', 'work:c3+c4', 'notice', 'text:x2', 'work:c5']);
  // 'failed': the denied call, the failed one and the two still running; the successful read is dropped from its line.
  assert.deepEqual(shape('failed'), ['user', 'thinking', 'work:c2', 'text:x1', 'work:c3+c4', 'notice', 'text:x2', 'work:c5']);
  // 'hidden': the text and the warning.
  assert.deepEqual(shape('hidden'), ['user', 'text:x1', 'notice', 'text:x2']);
  // 'last': the last answer only; while the turn runs there is none yet.
  assert.deepEqual(shape('last'), ['user', 'notice', 'text:x2']);
  assert.deepEqual(shape('last', [], true), ['user', 'notice']);
  assert.deepEqual(shape('hidden', [], true), ['user', 'text:x1', 'notice', 'text:x2']);
  // A call that asks is shown under every setting, alone in its line.
  assert.deepEqual(shape('hidden', ['c4']), ['user', 'text:x1', 'work:c4', 'notice', 'text:x2']);
  assert.deepEqual(shape('last', ['c4']), ['user', 'work:c4', 'notice', 'text:x2']);
  // A line keeps its id when its first call is hidden, so the page knows it as the same line.
  assert.equal(blocksShown(blocks, 'failed', new Set()).find((block) => block.kind === 'work')?.id, 'c1');
  // The blocks themselves are unchanged.
  assert.deepEqual(blocks.filter((block) => block.kind === 'work').map((block) => block.tools.length), [2, 2, 1]);
  // A message sent into the turn splits it: the agent's earlier text stays, and the running part has no answer yet.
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
  // Case-insensitive, newest first; a line is the text around the first match.
  assert.deepEqual(lines('parser'), ['u2: Good. Now the PARSER tests, please.', 'x1: The parser now splits on commas and semicolons, and trims each part. Nothing else was touched.']);
  assert.deepEqual(lines('parser', 1), ['u2: Good. Now the PARSER tests, please.']);
  // Every word must appear in the same message, in any order.
  assert.deepEqual(lines('semicolons parser'), ['x1: The parser now splits on commas and semicolons, and trims each part. Nothing else was touched.']);
  assert.deepEqual(lines('parser zebra'), []);
  // Thoughts and call output are not searched: "Hm, the parser." and "the parser passes" are not found.
  assert.deepEqual(lines('passes'), []);
  assert.deepEqual(lines('Hm, the'), []);
  // A search without a word of three letters finds nothing (it would match everything); two letters count as a word in Japanese.
  assert.deepEqual(lines('ok no'), []);
  c.apply({ type: 'text', id: 'x2', text: 'テストは全部通りました。', append: false, done: true, parent: null });
  assert.deepEqual(lines('全部'), ['x2: テストは全部通りました。']);
  // A long message is cut around the match, with a mark where it was cut.
  c.apply({ type: 'text', id: 'x3', text: `${'before '.repeat(30)}the needle is here ${'after '.repeat(40)}`, append: false, done: true, parent: null });
  const [long] = lines('needle');
  assert.match(long!, /^x3: …[\s\S]*the needle is here[\s\S]*…$/);
  assert.equal(long!.length < 130, true);
  // Find in the conversation opens with the longest word of the search.
  assert.deepEqual([findWord('fix the semicolons'), findWord(' parser '), findWord('')], ['semicolons', 'parser', '']);
});

test('a long paste stands apart: by its length or its lines, named by them, and fenced so that it cannot close its own fence', () => {
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `row ${i}`).join('\n');
  assert.deepEqual([pasteStandsApart('short'), pasteStandsApart('x'.repeat(1999)), pasteStandsApart('x'.repeat(2000)), pasteStandsApart(rows(29)), pasteStandsApart(rows(30))], [false, false, true, false, true]);
  assert.equal(pasteName('a\nb\nc'), '3 lines');
  assert.equal(pasteName('x'.repeat(2431)), '2,431 characters');
  // Text first, then the paste; a paste alone is a message too, and no paste leaves the text unchanged.
  assert.equal(withPastes('Look at this:  ', ['one\ntwo\n\n']), 'Look at this:\n\n```\none\ntwo\n```');
  assert.equal(withPastes('', ['only']), '```\nonly\n```');
  assert.equal(withPastes('words', []), 'words');
  assert.equal(withPastes('a', ['one', 'two']), 'a\n\n```\none\n```\n\n```\ntwo\n```');
  // A paste containing a fence gets a longer one.
  assert.equal(withPastes('x', ['```js\ncode\n```']), 'x\n\n````\n```js\ncode\n```\n````');
});

test('a sent message is taken apart again into its words and its pastes, as the field had them', () => {
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `row ${i}`).join('\n');
  const long = rows(40);
  const line = 'x'.repeat(2100);
  // The text, then each paste in its own fence, in order; the parts give back the same text.
  assert.deepEqual(pastesOf(withPastes('Look at this:', [long, line])), { words: 'Look at this:', pastes: [long, line] });
  // A thirty-line paste whose last line break the fence consumed is still a paste.
  assert.deepEqual(pastesOf(withPastes('', [`${rows(29)}\n`])), { words: '', pastes: [rows(29)] });
  // A paste containing fences comes back whole, fences included.
  const fenced = `${rows(30)}\n\`\`\`js\ncode\n\`\`\``;
  assert.deepEqual(pastesOf(withPastes('a', [fenced])).pastes, [fenced]);
  // Command output is a paste however short; a short hand-typed fence, or one with a language, stays in the text.
  assert.deepEqual(pastesOf(withPastes('Ran it', ['$ ls\na.txt'])), { words: 'Ran it', pastes: ['$ ls\na.txt'] });
  const typed = 'See:\n\n```\nshort\n```\n\nand\n\n```ts\n' + long + '\n```';
  assert.deepEqual(pastesOf(typed), { words: typed, pastes: [] });
  // Text after the pastes (a whole file, named above its own fence) stays text, after the text before them.
  assert.deepEqual(pastesOf(`${withPastes('Before', [long])}\n\nThe file “a.txt”:\n\`\`\`\n${long}\n\`\`\``), { words: `Before\n\nThe file “a.txt”:\n\`\`\`\n${long}\n\`\`\``, pastes: [long] });
  // A fence inside a line is not its own paragraph.
  assert.deepEqual(pastesOf(`one\n\`\`\`\n${long}\n\`\`\``).pastes, []);
});

test('what the field understands is marked: a known command at the start, a file named with an at sign, code, a fenced block', () => {
  const marked = (text: string, commands: string[] = ['clear', 'context']): string[] => fieldMarks(text, commands).map((mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`);
  // The number of an element marked on a page for this message; any other number in brackets is text.
  assert.deepEqual(
    fieldMarks('Make [1] like [3], not [2] `[1]`', [], [1, 2]).map((mark) => `${mark.kind}:${'Make [1] like [3], not [2] `[1]`'.slice(mark.from, mark.to)}`),
    ['spot:[1]', 'spot:[2]', 'code:`[1]`'],
  );
  assert.deepEqual(fieldMarks('See [1].', [], []), []);
  // A pull request chosen from the `#` list, by number; another number, a longer one, or a heading is text.
  const pulled = 'Fix #7 like #70, not ##7 or #8 `#7`';
  assert.deepEqual(fieldMarks(pulled, [], [], [7]).map((mark) => `${mark.kind}:${pulled.slice(mark.from, mark.to)}`), ['pull:#7', 'code:`#7`']);
  assert.deepEqual(marked('/context'), ['command:/context']);
  assert.deepEqual(marked('/context now'), ['command:/context']);
  // Only a known command, and only at the very start.
  assert.deepEqual(marked('/contexts'), []);
  assert.deepEqual(marked('see /context'), []);
  assert.deepEqual(marked('Look at @src/parser.ts, then at (@README.md) and `parse("a")`.'), ['file:@src/parser.ts', 'file:@README.md', 'code:`parse("a")`']);
  // An email address is not a file; a lone sign is nothing; a name inside code is code.
  assert.deepEqual(marked('mail me@example.com or @ or `@src/x.ts`'), ['code:`@src/x.ts`']);
  assert.deepEqual(marked('@日本語/ファイル.ts を見て'), ['file:@日本語/ファイル.ts']);
  // A fenced block is one mark from its first line to its last, or to the end if unclosed. Its content is not marked again.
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
  // After six, "this evening" becomes tomorrow's and is labelled so.
  const late = new Date(2026, 10, 16, 19, 0).getTime();
  assert.deepEqual(snoozeTimes(late).slice(1).map((time) => [time.name, time.until]), [
    ['Until Tomorrow Evening', new Date(2026, 10, 17, 18, 0).getTime()],
    ['Until Tomorrow Morning', new Date(2026, 10, 17, 9, 0).getTime()],
  ]);
  // How long ago something was settled, by calendar days: for the list on a project's shelf.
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
  // A snooze whose time has passed is none.
  assert.equal(threadCalls({ waiting: 2, unseen: true, snooze: now - 1 }, now), true);
});

test('settled: done with and kept. It does not sleep, nothing of it is unread, its line says when, and its file keeps it', () => {
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'A task', access: 'supervised' }, 1);
  assert.equal(thread.settled, null);
  assert.equal(summaryOf(thread).settled, null);
  thread = reduceThread(thread, { type: 'snooze', until: 9_000_000_000_000 }, 2);
  thread = { ...thread, unseen: true };
  const settled = reduceThread(thread, { type: 'settled', at: 5000 }, 3);
  assert.deepEqual([settled.settled, settled.snooze, settled.unseen, settled.updatedAt], [5000, null, false, 3]);
  assert.equal(summaryOf(settled).settled, 5000);
  assert.equal(threadCalls(summaryOf(settled)), false);
  // Repeating it changes nothing; an invalid time does not settle.
  assert.equal(reduceThread(settled, { type: 'settled', at: 5000 }, 4), settled);
  assert.equal(reduceThread(thread, { type: 'settled', at: Number.NaN }, 4).settled, null);
  // Read back from its file unchanged; unsettled, it is an ordinary conversation.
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
  // What keeps it: pinned, on screen, working, asking, a queued message, an unseen answer, a draft in the field or stashed.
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
  // Its pull request was merged: it does not wait out the days, but what keeps it still does, and "never" stays never.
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
  // Each word must start a word of the name or id; words are separated by ":", "/" or "-".
  assert.deepEqual(found('gpt-codex'), ['gpt-5-codex']);
  assert.deepEqual(found('claude:son'), ['claude-sonnet-4-6']);
  // One letter would match too much: nothing. A match inside a word is not a start.
  assert.deepEqual(found('o'), []);
  assert.deepEqual(found('pus'), []);
  // Names that start with the first word come first.
  assert.deepEqual(found('claude'), ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5']);
  assert.equal(modelMention('claude', 'claude-opus-4-7'), 'model:claude/claude-opus-4-7');
  // Marked where it stands, without sentence punctuation; nothing else that looks similar.
  const text = 'Delegate this to model:claude/claude-opus-4-7. Not amodel:x/y, but (model:codex/gpt-5-codex)';
  assert.deepEqual(
    fieldMarks(text).map((mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`),
    ['model:model:claude/claude-opus-4-7', 'model:model:codex/gpt-5-codex'],
  );
});

test('a turn cut off when Mozel closed is marked as such, apart from one the user stopped, and read back so', () => {
  const c = conversation();
  c.apply({ type: 'turn-started', turn: 't1', at: 1, before: null });
  c.apply({ type: 'user', id: 'u1', text: 'Go', images: [], at: 1 });
  const rested = restThread(c.thread(), 5);
  assert.deepEqual([rested.turns[0]!.status, rested.turns[0]!.closed], ['interrupted', true]);
  const back = threadFromRecord(JSON.parse(JSON.stringify(rested)), 9)!;
  assert.equal(back.turns[0]!.closed, true);
  // A turn the user stopped is not.
  const s = conversation();
  s.apply({ type: 'turn-started', turn: 't1', at: 1, before: null });
  s.apply({ type: 'turn-ended', status: 'interrupted', error: null, usage: null, cost: null, at: 2 });
  assert.equal(threadFromRecord(JSON.parse(JSON.stringify(s.thread())), 9)!.turns[0]!.closed, undefined);
});

test('a picture an answer names is drawn only when its first bytes are the picture its name says', () => {
  const bytes = (...values: number[]) => Uint8Array.from([...values, ...new Array<number>(16).fill(0)]);
  assert.equal(pictureType('chart.png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(pictureType('photo.JPG', bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(pictureType('a.gif', bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), 'image/gif');
  assert.equal(pictureType('a.webp', bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50)), 'image/webp');
  // Named as an image without being one, an image under another type's name, or an undrawn type: text.
  assert.equal(pictureType('fake.png', new TextEncoder().encode('<svg onload=alert(1)>')), null);
  assert.equal(pictureType('chart.jpg', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), null);
  assert.equal(pictureType('drawing.svg', new TextEncoder().encode('<svg/>')), null);
});

test('the beads that speak: a line under every conversation says where it stands, and the card says the rest', async () => {
  const { beadLine, beadSays, agentCardLines, waitedWords, pullWords } = await import('../src/shared/tasks.ts');
  const now = 10_000_000;
  const at = { now };
  const thread = { ask: null, askAt: null, lastSaid: '', doing: '', queued: 0, workingSince: null, statusText: '', updatedAt: now - 86_400_000 };
  const command = { ...thread, ask: { id: 'r1', kind: 'permission' as const, title: 'Bash: npm test', detail: 'npm test -- parser' }, askAt: now - 3 * 60_000 };
  // What it asks, and how long it has waited.
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, command, at), 'Run npm test -- parser? · waits 3 m');
  // A row draws the time separately (whole even when the text is cut) and keeps counting.
  assert.deepEqual(beadSays({ kind: 'needs-you', text: 'asks you' }, command), { text: 'Run npm test -- parser?', since: now - 3 * 60_000 });
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, { ...thread, ask: { id: 'q', kind: 'question', title: 'Which way?', detail: '' }, askAt: now }, at), 'Which way? · waits now');
  assert.equal(beadLine({ kind: 'needs-you', text: 'asks you' }, { ...thread, ask: { id: 'e', kind: 'permission', title: 'Write: parser.ts', detail: '', tool: 'edit', what: 'parser.ts' }, askAt: null }, at), 'Change parser.ts?');
  // What it answered; why it stopped.
  assert.equal(beadLine({ kind: 'needs-you', text: 'answered' }, { ...thread, lastSaid: 'Done:\n the parser keeps ?q= now.' }, at), 'Answered: Done: the parser keeps ?q= now.');
  // Markdown syntax is stripped from a row's text.
  assert.equal(beadLine({ kind: 'needs-you', text: 'answered' }, { ...thread, lastSaid: '**Done.** I changed `app.ts`, see [the PR](https://example.com/1).' }, at), 'Answered: Done. I changed app.ts, see the PR.');
  assert.deepEqual(beadSays({ kind: 'failed', text: 'The build broke on main' }, command), { text: 'Failed: The build broke on main', since: null });
  // What it does now.
  assert.equal(beadLine({ kind: 'working', text: 'Edit nav.ts' }, { ...thread, doing: 'Edit nav.ts' }, at), 'Edit nav.ts');
  assert.equal(beadLine({ kind: 'working', text: 'thinking' }, null, at), 'Thinking');
  // The size of its changes, and its pull request.
  const pull = { number: 31, state: 'open' as const, checks: { passed: 3, failed: 0, running: 0 }, review: 'approved' as const };
  assert.equal(beadLine({ kind: 'review', text: '3 files' }, thread, { ...at, changes: { added: 42, removed: 7 }, pull }), '+42 −7 · PR #31 · checks pass');
  assert.equal(beadLine({ kind: 'review', text: '3 files · not committed' }, thread, { ...at, changes: { added: 0, removed: 0 } }), '3 files · not committed');
  // When it finished; what came of it.
  assert.equal(beadLine({ kind: 'idle', text: 'quiet' }, thread, at), 'Done yesterday');
  assert.equal(beadLine({ kind: 'idle', text: 'agent ended' }, null, at), 'Agent ended');
  assert.equal(beadLine({ kind: 'landed', text: 'merged' }, thread, { ...at, pull: { ...pull, state: 'merged' } }), 'Merged · PR #31');
  assert.equal(pullWords({ ...pull, checks: { passed: 1, failed: 2, running: 0 }, review: 'changes' }, true), 'PR #31 · 2 checks fail · changes asked');
  // The card: the full line, then what the row has no room for.
  assert.deepEqual(agentCardLines({ kind: 'working', text: 'npm test' }, { ...thread, doing: 'npm test', workingSince: now - 4 * 60_000, queued: 2 }, { ...at, pull }), ['npm test', 'For 4 m', 'PR #31 · checks pass · approved', '2 messages wait its turn']);
  assert.deepEqual(agentCardLines({ kind: 'working', text: 'thinking' }, { ...thread, workingSince: now - 20_000 }, at), ['Thinking', 'Began just now']);
  assert.deepEqual(agentCardLines({ kind: 'idle', text: 'quiet' }, { ...thread, lastSaid: 'All set.' }, at), ['Done yesterday', 'Said: All set.']);
  assert.deepEqual([waitedWords(30_000), waitedWords(59 * 60_000), waitedWords(3 * 3_600_000), waitedWords(72 * 3_600_000)], ['now', '59 m', '3 h', '3 d']);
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
  // A thought still streaming when the turn ends: its duration runs to the turn's end.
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

test('each turn keeps the model it ran on, also after the model changed', () => {
  const later = 1_000;
  let thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work/atlas', title: 'A task', access: 'supervised' }, 1);
  // The first turn begins before the agent has said its model: it takes the one the session says.
  thread = reduceThread(thread, { type: 'turn-started', turn: 'a', at: 10, before: null }, 10);
  assert.equal(thread.turns[0]!.model, undefined);
  thread = reduceThread(thread, { type: 'session', sessionRef: 's', model: 'claude-sonnet' }, 11);
  assert.equal(thread.turns[0]!.model, 'claude-sonnet');
  thread = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: { input: 100, output: 0, cached: 0 }, cost: null, at: 12 }, 12);
  // The user picks another: the next turn runs on it; the first keeps its own.
  thread = { ...thread, model: 'opus' };
  thread = reduceThread(thread, { type: 'turn-started', turn: 'b', at: later, before: null }, later);
  thread = reduceThread(thread, { type: 'turn-ended', status: 'completed', error: null, usage: { input: 40, output: 0, cached: 0 }, cost: null, at: later }, later);
  assert.deepEqual(thread.turns.map((one) => one.model), ['claude-sonnet', 'opus']);
  const back = threadFromRecord(JSON.parse(JSON.stringify(thread)), later + 1);
  assert.deepEqual(back?.turns.map((one) => one.model), ['claude-sonnet', 'opus']);
});
