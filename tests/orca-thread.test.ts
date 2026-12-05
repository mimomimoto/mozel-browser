// A chat of Orca's as Mozel's conversation (shared/orca-thread.ts), Orca's envelope (shared/orca-wire.ts) and its lists
// (shared/orca-shell.ts), each against the traffic recorded from Orca 1.4.271 (tests/fixtures/orca/).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';
import { ID_PATTERN } from '../src/shared/ipc.ts';
import { OrcaThread, readPage, textOfBlocks } from '../src/shared/orca-thread.ts';
import { canonicalJson, envelope, FINGERPRINT_METHOD, OPERATION_ID, operationId, orcaSessionIdOf, orcaThreadId, payloadFingerprint } from '../src/shared/orca-wire.ts';
import { lineOf, lineOfStatus, projectOf, worktreeOf } from '../src/shared/orca-shell.ts';
import { historyPages, recordedCall, recordedCalls } from './orca-fixtures.ts';

const SESSION = '8433aa1e-4e29-42bc-af37-5384bb3105e3';

function reduceAll(events: AgentEvent[], thread?: AgentThread): AgentThread {
  let out = thread ?? newThread({ id: orcaThreadId(SESSION), presetId: 'orca', driver: 'claude', cwd: '/x', title: 'spike', access: 'supervised' }, 1);
  for (const event of events) out = reduceThread(out, event, 2);
  return out;
}

// ----- names and the envelope ---------------------------------------------------------------------------

test('names: an Orca chat is orca- and its UUID; an operation id is Orca\'s 13 digits, a dash and 32 hex', () => {
  assert.equal(orcaThreadId(SESSION), `orca-${SESSION}`);
  assert.equal(orcaSessionIdOf(`orca-${SESSION}`), SESSION);
  assert.equal(orcaSessionIdOf(`t3-${SESSION}`), null);
  assert.match(orcaThreadId(SESSION), ID_PATTERN);
  assert.match(operationId(), OPERATION_ID);
  assert.match(operationId(1795438974731), /^1795438974731-[0-9a-f]{32}$/);
  // Orca refuses an id of another shape (a plain UUID): the rule is the recording's.
  assert.doesNotMatch('bb80868e-264a-4c67-be88-047356cdcdfd', OPERATION_ID);
});

test('canonical JSON sorts keys at every depth and leaves undefined out', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { z: 2, y: 3 }], c: undefined } }), '{"a":{"d":[1,{"y":3,"z":2}]},"b":1}');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson('x'), '"x"');
});

test('the fingerprint of every recorded mutation is the one Orca took', () => {
  const mutations = recordedCalls().filter((one) => one.params && typeof one.params === 'object' && 'envelope' in (one.params as Record<string, unknown>));
  assert.ok(mutations.length >= 5, 'the recording holds a send, a setOption, two answers and a cancel');
  for (const call of mutations) {
    const params = call.params as Record<string, unknown>;
    const { envelope: recorded, ...fields } = params;
    const env = recorded as Record<string, unknown>;
    const method = FINGERPRINT_METHOD[call.method] ?? call.method;
    assert.equal(payloadFingerprint(method, String(env['sessionId']), fields), env['payloadFingerprint'], call.method);
  }
  // The envelope Mozel sends names the session, a fresh operation, the fence it read, and that fingerprint.
  const made = envelope('agentSession.cancel', SESSION, {}, 4, 1795439186000);
  assert.deepEqual({ ...made, clientOperationId: made.clientOperationId.slice(0, 14) }, { sessionId: SESSION, clientOperationId: '1795439186000-', expectedRuntimeFence: 4, payloadFingerprint: '451ecfffc81bc7cf5af84e4990a1b195552557eff626523990735861ecd16659' });
});

// ----- the pages ----------------------------------------------------------------------------------------------

test('a page is read whole: its cursor, fence, epoch, items and what waits', () => {
  const first = readPage(historyPages()[0]!.result);
  assert.equal(first.reset, null);
  assert.equal(first.epoch, '070a7ef9-8597-4e11-9432-408f76cb1fc3');
  assert.equal(first.fence, 2);
  assert.equal(first.items.length, 1);
  assert.deepEqual(first.liveCursor, { epoch: '070a7ef9-8597-4e11-9432-408f76cb1fc3', sequence: 2 });
  assert.equal(first.submissions[0]?.['dispatchState'], 'pending');
  assert.equal(textOfBlocks(first.items[0]!.body['blocks']), 'Reply with exactly: hello from haiku');
  const reset = historyPages().find((page) => page.result['ok'] === false);
  assert.ok(reset, 'the recording holds a reset');
  assert.equal(readPage(reset.result).reset, 'epoch_changed');
});

/** One page applied as the link applies it: a reset builds the thread anew from the events, a later page adds to it. */
function follow(orca: OrcaThread, thread: AgentThread | undefined, result: unknown): AgentThread {
  if (thread === undefined) return reduceAll(orca.reset(result));
  const got = orca.take(result);
  return got.reset ? reduceAll(got.events) : reduceAll(got.events, thread);
}

/** Every page of the recording applied in order. */
function followAll(): { thread: AgentThread; orca: OrcaThread } {
  const orca = new OrcaThread();
  let thread: AgentThread | undefined;
  for (const page of historyPages()) thread = follow(orca, thread, page.result);
  return { thread: thread!, orca };
}

test('the whole chat, followed page by page: the user\'s ten messages, each run a turn, the answers in their turns', () => {
  const { thread, orca } = followAll();
  const users = thread.entries.filter((entry) => entry.kind === 'user').map((entry) => (entry as { text: string }).text);
  // Ten messages reached the chat in the recording (eight sends, a follow-up queued during a run, and one typed in
  // Orca's own window), each once.
  assert.equal(users.length, 10);
  assert.equal(users[0], 'Reply with exactly: hello from haiku');
  assert.equal(users.at(-1), 'Reply with the single word orange, in English.');
  assert.equal(new Set(users).size, 10, 'a message told again at a reset is not doubled');
  // Each message was answered in a turn of its own (the queued follow-up too).
  assert.equal(thread.turns.length, 10);
  assert.ok(thread.turns.every((turn) => turn.status !== 'running'), 'every turn ended');
  assert.equal(thread.turns.filter((turn) => turn.status === 'interrupted').length, 1, 'the stop test interrupted one turn');
  // The user's message of a turn stands in that turn, as Mozel's own engine orders them.
  for (const turn of thread.turns) assert.ok(thread.entries.some((entry) => entry.kind === 'user' && entry.turn === turn.id), `turn ${turn.id} has its message`);
  // The answer said hello.
  const texts = thread.entries.filter((entry) => entry.kind === 'text').map((entry) => (entry as { text: string }).text);
  assert.ok(texts.some((text) => text.includes('hello from haiku')));
  assert.ok(texts.some((text) => text.trim() === 'orange' || text.includes('orange')));
  // The Write calls ran; the one that was denied says so.
  const tools = thread.entries.filter((entry) => entry.kind === 'tool') as Array<{ name: string; status: string; output: string }>;
  assert.ok(tools.filter((tool) => tool.name === 'Write' && tool.status === 'done').length >= 2);
  assert.equal(tools.filter((tool) => tool.status === 'denied').length, 1);
  // Nothing waits at the end; the context meter was read from the turns; the model is Orca's word.
  assert.deepEqual(thread.requests, []);
  assert.equal(thread.status, 'idle');
  assert.ok(thread.context && thread.context.window === 1_000_000 && thread.context.used > 40_000);
  assert.equal(thread.runningModel, 'claude-haiku-5-5');
  assert.equal(orca.activeTurn(), null);
  assert.equal(orca.fence, 6);
  assert.ok(orca.cursor && orca.cursor.sequence > 180);
  assert.ok(orca.lastEnded !== null);
});

test('an approval stands as a permission with Orca\'s options while it is pending, and leaves when Orca resolves it', () => {
  const orca = new OrcaThread();
  let thread: AgentThread | undefined;
  let waited: AgentThread | null = null;
  let answerOf: ReturnType<OrcaThread['requestOf']> = null;
  let allowOption: string | null = null;
  for (const page of historyPages()) {
    thread = follow(orca, thread, page.result);
    const request = thread.requests.find((one) => one.kind === 'permission');
    if (request && !waited) {
      waited = thread;
      answerOf = orca.requestOf(request.id);
      allowOption = orca.optionFor(request.id, 'allow');
      assert.equal(orca.optionFor(request.id, 'allow-session'), 'allowForSession');
      assert.equal(orca.optionFor(request.id, 'deny'), 'deny');
      assert.equal(orca.optionFor(request.id, 'allow', 'deny'), 'deny', 'Orca\'s own option wins where it is named');
    }
  }
  assert.ok(waited, 'an approval was asked');
  const request = waited.requests[0]!;
  assert.equal(request.kind, 'permission');
  if (request.kind !== 'permission') return;
  assert.equal(waited.status, 'waiting');
  assert.equal(request.name, 'Write');
  assert.equal(request.tool, 'edit');
  assert.equal(request.title, 'second.txt');
  assert.match(request.detail, /second\.txt/);
  assert.deepEqual(
    request.choices.map((choice) => [choice.id, choice.label, choice.option]),
    [
      ['allow', 'Allow', 'allow'],
      ['allow-session', 'Allow for this session', 'allowForSession'],
      ['deny', 'Deny', 'deny'],
    ],
  );
  assert.match(request.id, ID_PATTERN);
  assert.equal(answerOf?.itemId, 'orca:claude-prompt%3A8433aa1e-4e29-42bc-af37-5384bb3105e3%3A5edbe923-c5e0-4bf7-9d58-ba121d7fe7a3');
  assert.equal(answerOf?.revision, 1, 'the answer names the revision it saw');
  assert.equal(allowOption, 'allow');
  assert.equal(orca.requestOf(request.id), null, 'resolved: no longer open');
});

test('a question stands with its options and takes an answer by label; a plan review is a plan with its words', () => {
  const orca = new OrcaThread();
  let thread: AgentThread | undefined;
  let question: AgentThread['requests'][number] | null = null;
  let answer: ReturnType<OrcaThread['answerOf']> | null = null;
  let plan: AgentThread['requests'][number] | null = null;
  for (const page of historyPages()) {
    thread = follow(orca, thread, page.result);
    const q = thread.requests.find((one) => one.kind === 'question');
    if (q && !question) {
      question = q;
      answer = orca.answerOf(q.id, 'q1', ['Blue']);
      assert.deepEqual(orca.answerOf(q.id, 'q1', ['Purple']), { questionId: 'q1', optionIds: [], other: 'Purple' }, 'words of the user\'s own');
    }
    const p = thread.requests.find((one) => one.kind === 'plan');
    if (p && !plan) plan = p;
  }
  assert.ok(question && question.kind === 'question');
  if (!question || question.kind !== 'question') return;
  assert.deepEqual(question.questions, [{ id: 'q1', header: 'Color', question: 'Which color do you prefer?', options: [{ label: 'Red', description: 'Choose Red' }, { label: 'Blue', description: 'Choose Blue' }], multi: false, custom: true }]);
  assert.deepEqual(answer, { questionId: 'q1', optionIds: ['q1:choice-2'] });
  assert.ok(plan && plan.kind === 'plan');
  if (!plan || plan.kind !== 'plan') return;
  assert.match(plan.plan, /CONTRIBUTING\.md/);
  assert.deepEqual(plan.choices?.map((choice) => choice.id), ['allow', 'deny']);
  assert.deepEqual(thread!.requests, [], 'both answered by the end');
});

test('a queued message waits in the queue until Orca takes it up', () => {
  const orca = new OrcaThread();
  let thread: AgentThread | undefined;
  let queuedOnce = false;
  for (const page of historyPages()) {
    thread = follow(orca, thread, page.result);
    if (thread.queue.length > 0) {
      queuedOnce = true;
      assert.equal(thread.queue[0]!.text, 'After that, reply with the single word done.');
      assert.match(thread.queue[0]!.id, ID_PATTERN);
    }
  }
  assert.ok(queuedOnce, 'the queue was seen');
  assert.deepEqual(thread!.queue, []);
});

test('a reset tells the chat again from its page, and the thread read that way is the one followed page by page', () => {
  const followed = followAll().thread;
  // The last page that is a whole tail (a reset) and every page after it, applied to a fresh translation.
  const pages = historyPages();
  const at = pages.map((page) => page.result['ok'] === false).lastIndexOf(true);
  assert.ok(at > 0);
  const orca = new OrcaThread();
  let thread = reduceAll(orca.reset(pages[at]!.result));
  for (const page of pages.slice(at + 1)) thread = follow(orca, thread, page.result);
  const facts = (one: AgentThread) => ({ users: one.entries.filter((e) => e.kind === 'user').length, turns: one.turns.map((t) => [t.id, t.status]), requests: one.requests.length, queue: one.queue.length, status: one.status });
  assert.deepEqual(facts(thread), facts(followed));
  // A page of another epoch read with `take` is taken for a reset too.
  const again = new OrcaThread();
  again.reset(pages[0]!.result);
  const foreign = JSON.parse(JSON.stringify(pages[at]!.result).replaceAll('070a7ef9-8597-4e11-9432-408f76cb1fc3', 'ffffffff-0000-4000-8000-000000000000')) as Record<string, unknown>;
  const taken = again.take({ ...foreign, ok: true, reset: undefined });
  assert.equal(taken.reset, true);
  assert.ok(taken.events.some((event) => event.type === 'turn-started'));
  assert.equal(again.epoch, 'ffffffff-0000-4000-8000-000000000000');
});

test('the push of agentSession.subscribe (a snapshot, batches, a reset) reads as the pages do', () => {
  const pages = historyPages();
  const asBatch = (page: Record<string, unknown>, withQueue: boolean): Record<string, unknown> => {
    const p = page['page'] as Record<string, unknown>;
    return { type: 'batch', sessionId: SESSION, batch: { cursor: (p['window'] as Record<string, unknown>)['nextCursor'], items: p['items'], removedItemIds: p['removedItemIds'], submissions: p['submissions'] }, fence: p['fence'], ...(withQueue ? { queuedMessages: p['queuedMessages'] } : {}) };
  };
  const orca = new OrcaThread();
  const opened = orca.stream({ type: 'snapshot', sessionId: SESSION, page: pages[0]!.result['page'], fence: 2 });
  assert.equal(opened.reset, true);
  let thread = reduceAll(opened.events);
  let queuedSeen = false;
  let resets = 0;
  for (const page of pages.slice(1)) {
    const result = page.result;
    const got = result['ok'] === false ? orca.stream({ type: 'reset', sessionId: SESSION, reset: result['reset'], page: result['page'], fence: (result['page'] as Record<string, unknown>)['fence'] }) : orca.stream(asBatch(result, (result['page'] as Record<string, unknown>)['queuedMessages'] !== undefined));
    if (got.reset) resets += 1;
    thread = got.reset ? reduceAll(got.events) : reduceAll(got.events, thread);
    if (thread.queue.length > 0) queuedSeen = true;
  }
  assert.ok(resets >= 1);
  assert.ok(queuedSeen);
  const followed = followAll().thread;
  assert.equal(thread.entries.filter((e) => e.kind === 'user').length, followed.entries.filter((e) => e.kind === 'user').length);
  assert.deepEqual(thread.turns.map((t) => t.status), followed.turns.map((t) => t.status));
  // A batch that says nothing of the queue keeps the last list; `end` ends.
  const quiet = new OrcaThread();
  quiet.reset({ ok: true, page: { epoch: 'e', items: [], removedItemIds: [], submissions: [], queuedMessages: [{ messageId: 'm1', position: 1, body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'later' }] }, state: 'waiting' }], window: { nextCursor: { epoch: 'e', sequence: 1 } }, fence: 1 } });
  const kept = quiet.stream({ type: 'batch', sessionId: SESSION, batch: { cursor: { epoch: 'e', sequence: 2 }, items: [], removedItemIds: [], submissions: [] } });
  assert.deepEqual(kept.events, []);
  const cleared = quiet.stream({ type: 'batch', sessionId: SESSION, batch: { cursor: { epoch: 'e', sequence: 3 }, items: [], removedItemIds: [], submissions: [] }, queuedMessages: null });
  assert.deepEqual(cleared.events, [{ type: 'queue', queue: [] }]);
  assert.equal(quiet.stream({ type: 'end' }).ended, true);
});

test('a send Orca has not taken up says "Sending"; refused, the chat is at rest again and says why', () => {
  const orca = new OrcaThread();
  let thread = reduceAll(orca.reset({ ok: true, page: { epoch: 'e', items: [], removedItemIds: [], submissions: [], window: { nextCursor: { epoch: 'e', sequence: 1 } }, fence: 1 } }));
  const batch = (sequence: number, dispatchState: string, reason: string | null = null): Record<string, unknown> => ({ type: 'batch', sessionId: SESSION, batch: { cursor: { epoch: 'e', sequence }, items: [], removedItemIds: [], submissions: [{ clientMessageId: 'm1', dispatchState, reason }] } });
  thread = reduceAll(orca.stream(batch(2, 'pending')).events, thread);
  assert.deepEqual([thread.status, thread.statusText], ['working', 'Sending']);
  const refused = orca.stream(batch(3, 'rejected', 'providerUnavailable')).events;
  assert.deepEqual(refused, [
    { type: 'notice', id: 's-m1', level: 'error', text: 'Orca did not take the message: providerUnavailable' },
    { type: 'status', status: 'idle' },
  ]);
  thread = reduceAll(refused, thread);
  assert.deepEqual([thread.status, thread.statusText], ['idle', '']);
});

// ----- the lists --------------------------------------------------------------------------------------------

test('Orca\'s repositories are projects, its worktrees their folders, its chats lines in them', () => {
  const repos = (recordedCall('repo.list').result['repos'] as unknown[]).map(projectOf);
  assert.equal(repos.length, 1);
  const project = repos[0]!;
  assert.equal(project.id, 'ad4c1ac0-60dd-4861-a454-83aa5f4488e8');
  assert.equal(project.title, 'orca-scratch-project');
  assert.match(project.root, /orca-scratch-project$/);
  assert.deepEqual(project.icon, { kind: 'monogram', value: 'O', colour: '#737373' });
  const worktrees = new Map((recordedCall('worktree.list').result['worktrees'] as unknown[]).map(worktreeOf).filter((one) => one !== null).map((one) => [one.id, one]));
  assert.equal(worktrees.size, 1);
  const worktree = [...worktrees.values()][0]!;
  assert.equal(worktree.branch, 'main');
  assert.equal(worktree.isMain, true);
  const agents = recordedCalls().find((one) => one.method === 'agent.list' && Array.isArray((one.result as Record<string, unknown> | undefined)?.['agents']) && ((one.result as Record<string, unknown>)['agents'] as unknown[]).length > 0)!;
  const line = lineOf(((agents.result as Record<string, unknown>)['agents'] as unknown[])[0], worktrees);
  assert.ok(line);
  assert.equal(line.id, SESSION);
  assert.equal(line.threadId, `orca-${SESSION}`);
  assert.equal(line.projectId, project.id);
  // The title Orca gave the chat from its first words (it was renamed later in the recording).
  assert.equal(line.title, 'Haiku からの挨拶を返信');
  assert.equal(line.providerInstanceId, 'claude');
  assert.equal(line.agentName, 'claude');
  assert.equal(line.activity, null, 'done: no run at work');
  assert.equal(line.worktreePath, null, 'the main worktree is the project\'s own root');
  assert.equal(line.branch, 'main');
  assert.match(line.lastSaid, /hello from haiku/);
  const working = lineOf({ orcaSessionId: SESSION, agent: 'codex', state: 'working', worktreeId: worktree.id, updatedAt: 5 }, worktrees);
  assert.equal(working?.activity, 'running');
  assert.equal(working?.agentName, 'codex');
  const blocked = lineOf({ orcaSessionId: SESSION, agent: 'claude', state: 'blocked', worktreeId: worktree.id, updatedAt: 5 }, worktrees);
  assert.equal(blocked?.pending?.blocking, true);
  assert.equal(blocked?.pending?.kind, 'permission');
  const asking = lineOf({ orcaSessionId: SESSION, agent: 'claude', state: 'waiting', worktreeId: worktree.id, updatedAt: 5 }, worktrees);
  assert.equal(asking?.pending?.kind, 'user_input', 'Orca\'s waiting: a question waits for the user');
  // The status feed's summary: the model and modes with it, what waits named.
  const summary = lineOfStatus({ sessionId: SESSION, workspaceId: worktree.id, agent: 'claude', status: 'attention', latestPrompt: 'Write hello.txt\nplease', model: 'claude-haiku-5-5', permissionMode: 'ask', interactionMode: 'plan', awaitsApproval: { tool: 'Write', input: 'hello.txt' }, updatedAt: 9, statusStartedAt: 8 }, worktrees);
  assert.equal(summary?.title, 'Write hello.txt');
  assert.equal(summary?.model, 'claude-haiku-5-5');
  assert.equal(summary?.runtimeMode, 'ask');
  assert.equal(summary?.interactionMode, 'plan');
  assert.deepEqual(summary?.pending, { id: `${SESSION}-asks`, kind: 'permission', blocking: true, at: 8 });
  assert.equal(summary?.projectId, project.id);
  const asked = lineOfStatus({ sessionId: SESSION, workspaceId: worktree.id, agent: 'codex', status: 'attention', attentionAsksOnlyQuestions: true, awaitsBlockingQuestion: { text: 'Which?' }, conversationName: 'Named in Orca', updatedAt: 9 }, worktrees);
  assert.equal(asked?.pending?.kind, 'user_input');
  assert.equal(asked?.title, 'Named in Orca');
  const busy = lineOfStatus({ sessionId: SESSION, workspaceId: worktree.id, agent: 'claude', status: 'working', latestPrompt: 'go', updatedAt: 9 }, worktrees);
  assert.equal(busy?.activity, 'running');
  assert.equal(busy?.pending, null);
});
