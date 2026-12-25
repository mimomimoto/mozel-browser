// The link to Orca (main/orca/link.ts) against the stand-in built from recorded traffic (tests/fixtures/orca-fake.mjs): the
// pairing with an access link (this computer only), the sealed socket, Orca's lists as projects and lines, a chat followed
// through Orca's push, a message sent and queued, an approval and a question answered with Orca's envelope, a stop, a
// rename, a close, a launch in the access chosen, a lost socket caught up, and a revoked device.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import type { AgentEvent, AgentThread } from '../src/shared/agent.ts';
import { quickChatLaunch, type AgentHostState } from '../src/shared/agent-hosts.ts';
import { OrcaLink } from '../src/main/orca/link.ts';
import { OrcaCredentialStore } from '../src/main/orca/credential.ts';
import { orcaThreadId } from '../src/shared/orca-wire.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

const sealer = { available: () => true, seal: (plain: string) => Buffer.from(plain).toString('base64'), open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8') };

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, ms = 8_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() - started > ms) throw new Error(`waited in vain for ${what}: ${JSON.stringify(value)?.slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

interface World {
  fake: FakeOrca;
  link: OrcaLink;
  states: AgentHostState[];
  events: Array<{ threadId: string; seq: number; event: AgentEvent }>;
  listChanges: number;
  attention: Array<{ threadId: string; why: string }>;
  dir: string;
}

/**
 * Every stand-in and link a test opened, closed after it however it ended: a socket or listening server left open
 * keeps node --test from ending the file.
 */
const opened: Array<{ fake: FakeOrca; link: OrcaLink }> = [];
afterEach(async () => {
  for (const { fake, link } of opened.splice(0)) {
    link.shutdown();
    await fake.stop();
  }
});

async function world(options: { pair?: boolean; delayMs?: number; providerSessions?: Parameters<typeof startFakeOrca>[0]['providerSessions']; scratch?: boolean } = {}): Promise<World> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: options.delayMs ?? 10, ...(options.providerSessions ? { providerSessions: options.providerSessions } : {}) });
  const w: World = { fake, link: null as unknown as OrcaLink, states: [], events: [], listChanges: 0, attention: [], dir };
  w.link = new OrcaLink({
    dataDir: () => path.join(dir, 'orca'),
    credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer),
    socket: (url) => new WebSocket(url),
    label: 'Mozel',
    version: '0.0.0',
    stateChanged: (state) => w.states.push(state),
    listChanged: () => (w.listChanges += 1),
    event: (threadId, seq, event) => w.events.push({ threadId, seq, event }),
    attention: (threadId, _title, why) => w.attention.push({ threadId, why }),
    retryMs: 100,
    ...(options.scratch ? { scratchDir: () => path.join(dir, 'profile', 'orca-quick-chats') } : {}),
  });
  opened.push(w);
  if (options.pair !== false) {
    w.link.setEnabled(true);
    await until(() => w.link.state().kind, (kind) => kind === 'needs-pairing', 'needs-pairing');
    await w.link.pairWith(fake.accessLink());
    await until(() => w.link.state().kind, (kind) => kind === 'connected', 'connected');
  }
  return w;
}

const threadOf = (w: World, sessionId: string): AgentThread => w.link.view(orcaThreadId(sessionId))!.thread;

test('pairing: a link for this computer is taken and sealed; one for another device is refused; connected, the lists stand', async () => {
  const w = await world({ pair: false });
  const { fake, link } = w;
  link.setEnabled(true);
  await until(() => link.state().kind, (kind) => kind === 'needs-pairing', 'needs-pairing');
  await assert.rejects(link.pairWith(fake.accessLink('network', '192.168.1.20')), /this computer/);
  await assert.rejects(link.pairWith('hello'), /not an access link/);
  await link.pairWith(fake.accessLink());
  const state = await until(() => link.state(), (one) => one.kind === 'connected', 'connected');
  assert.equal(state.version, '1.4.271');
  assert.equal(state.label, 'fake-mac');
  assert.equal(state.origin, `127.0.0.1:${fake.port}`);
  assert.deepEqual(state.scopes, ['workspace']);
  assert.equal(state.projects, 1);
  assert.equal(state.threads, 2);
  // The handshake carried Mozel's capabilities and nothing was asked of Orca but the structured chats; the device is seen.
  assert.deepEqual(fake.devices().map((d) => d.seen), [false, true]);
  assert.ok(fake.commands.some((one) => one.method === 'status.get'));
  assert.ok(fake.commands.some((one) => one.method === 'host.declareAccount'));
  assert.ok(!fake.commands.some((one) => one.method === 'pairing.createOffer'), 'Mozel never makes offers (that widens Orca\'s listener)');
  // The lists: Orca's repository as a project, its chats as lines in it, with the agent's name, model and access.
  const projects = link.projectList();
  assert.equal(projects[0]?.root, fake.projectRoot);
  assert.equal(projects[0]?.id, fake.repoId);
  const lines = link.threads();
  assert.deepEqual(lines.map((line) => line.title).sort(), ['second chat', 'trial chat']);
  const a = lines.find((line) => line.id === fake.sessionIds.a)!;
  assert.equal(a.threadId, orcaThreadId(fake.sessionIds.a));
  assert.equal(a.agentName, 'claude');
  assert.equal(a.model, 'claude-haiku-5-5');
  assert.equal(a.runtimeMode, 'ask');
  assert.equal(a.activity, null);
  assert.equal(a.root, fake.projectRoot);
  assert.equal(a.lastSaid, 'orange');
  assert.equal(link.summaries().find((one) => one.id === a.threadId)?.status, 'idle');
  assert.equal(link.tasks(() => null).find((one) => one.threadId === a.threadId)?.root, fake.projectRoot);
  assert.equal(link.whyNot(), null);
  // The credential came back sealed, and a new link starts paired.
  const store = new OrcaCredentialStore(path.join(w.dir, 'orca-link.json'), sealer);
  assert.equal((await store.read())?.link.endpoint, fake.endpoint);
  link.shutdown();
  await fake.stop();
});

test('a chat opens with its recorded history; a message typed in Orca and its answer come live; one sent from Mozel reaches Orca stamped as this device\'s', async () => {
  const w = await world();
  const { fake, link } = w;
  const id = orcaThreadId(fake.sessionIds.a);
  const view = link.view(id);
  assert.ok(view);
  assert.equal(view.agent, 'Claude Code · Orca');
  const thread = await until(() => threadOf(w, fake.sessionIds.a), (one) => one.turns.length === 10, 'the history');
  assert.equal(thread.entries.filter((e) => e.kind === 'user').length, 10);
  assert.equal(thread.status, 'idle');
  assert.equal(thread.unseen, false, 'opened now: nothing is unread');
  assert.equal(thread.access, 'supervised');
  assert.equal(thread.model, 'claude-haiku-5-5');
  assert.equal(link.view(id)?.catalog.models.map((m) => m.id).join(','), 'claude-opus-5-5,claude-haiku-5-5');
  // Followed, its summary still says what it runs on (the sidebar's host sections read it).
  assert.deepEqual(link.summaries().find((one) => one.id === id)?.runsOn, { agent: 'claude', model: 'claude-haiku-5-5' });
  // Typed in Orca's own window: the line and its answer arrive by Orca's push, as a turn of its own.
  await fake.typedInOrca(fake.sessionIds.a, 'Typed in Orca', { kind: 'answer', text: 'Heard in Orca' });
  const after = await until(() => threadOf(w, fake.sessionIds.a), (one) => one.turns.length === 11 && one.turns[10]!.status === 'completed', 'the eleventh turn');
  const users = after.entries.filter((e) => e.kind === 'user') as Array<{ text: string; turn: string }>;
  assert.equal(users.at(-1)?.text, 'Typed in Orca');
  assert.equal(users.at(-1)?.turn, after.turns[10]!.id, 'the message stands in its own turn');
  assert.equal((after.entries.at(-1) as { text?: string }).text, 'Heard in Orca');
  assert.ok(w.events.some((e) => e.threadId === id && e.event.type === 'turn-started'));
  // Sent from Mozel: Orca's envelope (an operation id of its shape, the fingerprint it recomputes, the fence), the
  // message journaled as typed by this device, answered.
  fake.nextRun({ kind: 'answer', text: 'Heard from Mozel' });
  await link.send(id, { text: 'Sent from Mozel', steer: false });
  const sent = fake.commands.find((one) => one.method === 'agentSession.send')!;
  assert.match(String((sent.params as Record<string, Record<string, unknown>>)['envelope']!['clientOperationId']), /^\d{13}-[0-9a-f]{32}$/);
  const done = await until(() => threadOf(w, fake.sessionIds.a), (one) => one.turns.length === 12 && one.turns[11]!.status === 'completed', 'the twelfth turn');
  assert.equal((done.entries.at(-1) as { text?: string }).text, 'Heard from Mozel');
  assert.deepEqual(fake.userTexts(fake.sessionIds.a).slice(-2).map((one) => [one.text, one.typedBy?.by]), [['Typed in Orca', 'host'], ['Sent from Mozel', 'device']]);
  link.shutdown();
  await fake.stop();
});

test('an approval asked in Orca stands in the turn and on the row; Allow from Mozel names Orca\'s option and the run goes on; one answered in Orca leaves here', async () => {
  const w = await world();
  const { fake, link } = w;
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  // Followed (its page came: the first event numbers it) before Orca's window acts.
  await until(() => w.events.some((e) => e.threadId === id), (yes) => yes, 'the chat is followed');
  await fake.approvalWaits(fake.sessionIds.b, 'Write hello.txt', 'hello.txt');
  const asked = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.requests.length === 1, 'the approval');
  const request = asked.requests[0]!;
  assert.equal(request.kind, 'permission');
  if (request.kind !== 'permission') return;
  assert.equal(request.name, 'Write');
  assert.equal(request.title, 'hello.txt');
  assert.deepEqual(request.choices.map((c) => c.option), ['allow', 'allowForSession', 'deny']);
  assert.equal(asked.status, 'waiting');
  // The row, from Orca's status feed: it waits with an approval.
  const line = await until(() => link.line(id), (one) => one?.pending !== null, 'the line waits');
  assert.equal(line?.pending?.kind, 'permission');
  assert.ok(w.attention.some((one) => one.threadId === id && one.why === 'request'));
  await link.answer(id, { requestId: request.id, choice: 'allow' });
  const answered = fake.commands.find((one) => one.method === 'agentSession.respondToApproval')!;
  assert.equal((answered.params as Record<string, unknown>)['optionId'], 'allow');
  assert.equal((answered.params as Record<string, unknown>)['expectedRevision'], 1);
  const went = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns[0]?.status === 'completed', 'the run went on');
  assert.deepEqual(went.requests, []);
  const tool = went.entries.find((e) => e.kind === 'tool') as { status: string; name: string } | undefined;
  assert.equal(tool?.status, 'done');
  assert.equal((went.entries.at(-1) as { text?: string }).text, 'Wrote hello.txt.');
  // A second approval, answered in Orca's own window: the card leaves Mozel by Orca's push.
  await fake.approvalWaits(fake.sessionIds.b, 'Write two.txt', 'two.txt');
  await until(() => threadOf(w, fake.sessionIds.b), (one) => one.requests.length === 1, 'the second approval');
  await fake.answeredElsewhere(fake.sessionIds.b, 'deny');
  const denied = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns.length === 2 && one.turns[1]?.status === 'completed', 'the second run ended');
  assert.deepEqual(denied.requests, []);
  assert.equal((denied.entries.find((e) => e.kind === 'tool' && (e as { status: string }).status === 'denied') as { status: string } | undefined)?.status, 'denied');
  link.shutdown();
  await fake.stop();
});

test('a question is answered by label; a plan review is a plan whose Build answers Orca\'s approval; a stop interrupts the turn', async () => {
  const w = await world();
  const { fake, link } = w;
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => w.events.some((e) => e.threadId === id), (yes) => yes, 'the chat is followed');
  await fake.questionWaits(fake.sessionIds.b);
  const asked = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.requests.length === 1, 'the question');
  const question = asked.requests[0]!;
  assert.equal(question.kind, 'question');
  if (question.kind !== 'question') return;
  assert.deepEqual(question.questions[0]?.options.map((o) => o.label), ['Red', 'Blue']);
  await link.answer(id, { requestId: question.id, answers: { q1: ['Blue'] } });
  const sent = fake.commands.find((one) => one.method === 'agentSession.respondToQuestion')!;
  assert.deepEqual((sent.params as Record<string, unknown>)['answers'], [{ questionId: 'q1', optionIds: ['q1:choice-2'] }]);
  const chosen = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns[0]?.status === 'completed', 'the answer');
  assert.equal((chosen.entries.at(-1) as { text?: string }).text, 'You chose Blue.');
  // A plan: Orca's "Review proposed plan" approval, with the plan call's words.
  await fake.planWaits(fake.sessionIds.b);
  const planned = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.requests.length === 1, 'the plan');
  const plan = planned.requests[0]!;
  assert.equal(plan.kind, 'plan');
  if (plan.kind !== 'plan') return;
  assert.match(plan.plan, /CONTRIBUTING/);
  await link.answer(id, { requestId: plan.id, choice: 'allow' });
  const built = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns[1]?.status === 'completed', 'the plan built');
  assert.equal((built.entries.at(-1) as { text?: string }).text, 'Plan approved. Building it now.');
  // A stop: Orca's cancel, the turn interrupted.
  fake.nextRun({ kind: 'story' });
  await link.send(id, { text: 'Tell a long story', steer: false });
  await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns.length === 3 && one.turns[2]!.status === 'running' && one.entries.some((e) => e.kind === 'text' && e.turn === one.turns[2]!.id), 'the story runs');
  await link.interrupt(id);
  const stopped = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns[2]?.status === 'interrupted', 'interrupted');
  assert.ok(fake.commands.some((one) => one.method === 'agentSession.cancel'));
  assert.equal(stopped.status, 'idle');
  link.shutdown();
  await fake.stop();
});

test('a message sent while a run works waits in the queue and runs after; the mode, the model and a rename are Orca\'s; close and delete', async () => {
  const w = await world();
  const { fake, link } = w;
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => w.events.some((e) => e.threadId === id), (yes) => yes, 'the chat is followed');
  fake.nextRun({ kind: 'story' });
  await link.send(id, { text: 'A story', steer: false });
  await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns.length === 1 && one.turns[0]!.status === 'running', 'the story runs');
  // Return (not Send Now, which is Orca's steer: tests/orca-interrupt.test.ts): the message waits.
  await link.send(id, { text: 'And then', steer: false });
  const queued = fake.commands.filter((one) => one.method === 'agentSession.send').at(-1)!;
  assert.equal((queued.params as Record<string, unknown>)['delivery'], 'queue-if-active', 'the message waits');
  const waiting = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.queue.length === 1, 'the queue');
  assert.equal(waiting.queue[0]?.text, 'And then');
  await link.interrupt(id);
  const ran = await until(() => threadOf(w, fake.sessionIds.b), (one) => one.turns.length === 2 && one.turns[1]!.status === 'completed', 'the queued message ran');
  assert.deepEqual(ran.queue, []);
  assert.equal((ran.entries.filter((e) => e.kind === 'user').at(-1) as { text: string }).text, 'And then');
  // Access, plan, model: Orca's options of the chat.
  await link.configure(id, { access: 'full', plan: true, model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(fake.sessionOf(fake.sessionIds.b)?.options, { model: 'claude-opus-5-5', effort: 'high', permissionMode: 'full-access', interactionMode: 'plan' });
  const configured = threadOf(w, fake.sessionIds.b);
  assert.equal(configured.access, 'full');
  assert.equal(configured.plan, true);
  assert.equal(configured.model, 'claude-opus-5-5');
  await link.rename(id, 'Named in Mozel');
  assert.equal(fake.sessionOf(fake.sessionIds.b)?.title, 'Named in Mozel');
  assert.equal(link.line(id)?.title, 'Named in Mozel');
  fake.renameElsewhere(fake.sessionIds.b, 'Named in Orca');
  await until(() => link.line(id)?.title, (title) => title === 'Named in Orca', 'the rename from Orca');
  // The two ways Mozel puts away what it made for itself: Orca's close (it keeps the chat), and its delete.
  await link.archive(id);
  assert.equal(fake.sessionOf(fake.sessionIds.b)?.closed, true);
  assert.equal(link.line(id), null);
  await link.remove(orcaThreadId(fake.sessionIds.a));
  assert.equal(fake.sessionOf(fake.sessionIds.a), null);
  await until(() => link.threads().length, (n) => n === 0, 'no lines');
  link.shutdown();
  await fake.stop();
});

test('a chat launched from Mozel begins in the access chosen, never Orca\'s full-access default unasked, and its words are sent after', async () => {
  const w = await world();
  const { fake, link } = w;
  fake.nextRun({ kind: 'answer', text: 'hello from the fake' });
  const id = await link.launch({ root: fake.projectRoot, text: 'Say hello', model: 'claude-haiku-5-5', access: 'supervised', title: 'Launched from Mozel', instanceId: 'claudeAgent' });
  const launched = fake.commands.find((one) => one.method === 'agent.launch')!;
  assert.equal((launched.params as Record<string, unknown>)['agent'], 'claude', 'T3\'s instance id is Orca\'s agent id');
  assert.deepEqual((launched.params as Record<string, unknown>)['sessionOptions'], { permissionMode: 'ask', model: 'claude-haiku-5-5' });
  assert.equal((launched.params as Record<string, unknown>)['prompt'], undefined, 'no prompt at launch: the access is set first');
  const order = fake.commands.filter((one) => ['agent.launch', 'agentSession.setOption', 'agentSession.send'].includes(one.method)).map((one) => one.method);
  assert.deepEqual(order, ['agent.launch', 'agentSession.setOption', 'agentSession.send']);
  const session = fake.sessions().find((one) => one.title === 'Launched from Mozel')!;
  assert.equal(session.options['permissionMode'], 'ask');
  assert.equal(session.options['model'], 'claude-haiku-5-5');
  assert.ok(link.line(id), 'the line stands at once');
  link.view(id);
  const thread = await until(() => link.thread(id), (one) => one !== undefined && one.turns[0]?.status === 'completed', 'the first answer');
  assert.equal((thread!.entries.at(-1) as { text?: string }).text, 'hello from the fake');
  await assert.rejects(link.launch({ root: '/nowhere', text: 'x' }), /does not know this folder/);
  await assert.rejects(link.launch({ text: 'x' }), /needs a project/);
  link.shutdown();
  await fake.stop();
});

test('a past session of Codex’s taken in as Orca’s own resume: agentSession.create with resumeFrom, the id alone, fingerprinted as Orca does; the chat holds its history; an unknown one is refused in Orca’s words', async () => {
  const providerSessionId = '019a0000-1111-4222-8333-444455556666';
  const w = await world({ providerSessions: [{ agent: 'codex', providerSessionId, title: 'Codex, earlier', said: [{ role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'An earlier answer.' }] }] });
  const { fake, link } = w;
  const made = await link.importSession({ program: 'codex', sessionId: providerSessionId, cwd: fake.projectRoot, roots: [fake.projectRoot], at: Date.now() });
  const asked = fake.commands.find((one) => one.method === 'agentSession.create')!.params as Record<string, unknown>;
  assert.deepEqual(Object.keys(asked).sort(), ['agent', 'envelope', 'resumeFrom', 'worktree']);
  assert.deepEqual([asked['worktree'], asked['agent'], asked['resumeFrom']], [`path:${fake.projectRoot}`, 'codex', { providerSessionId }]);
  const envelope = asked['envelope'] as Record<string, unknown>;
  assert.equal(envelope['expectedRuntimeFence'], null);
  assert.equal(made.threadId, orcaThreadId(String(envelope['sessionId'])));
  assert.equal(made.brought, 1);
  await until(() => link.line(made.threadId)?.title, (title) => title === 'Codex, earlier', 'the chat’s line');
  link.view(made.threadId);
  const thread = await until(() => link.thread(made.threadId), (one) => (one?.entries.length ?? 0) >= 2, 'the history');
  assert.deepEqual(thread!.entries.map((entry) => (entry.kind === 'user' || entry.kind === 'text' ? entry.text : entry.kind)), ['Earlier question', 'An earlier answer.']);
  await assert.rejects(link.importSession({ program: 'claude', sessionId: '11111111-2222-4333-8444-555555555555', cwd: fake.projectRoot, roots: [fake.projectRoot], at: Date.now() }), /transcriptUnreadable/);
  await assert.rejects(link.importSession({ program: 'codex', sessionId: providerSessionId, cwd: '/nowhere', roots: ['/nowhere'], at: Date.now() }), /does not know this folder/);
  link.shutdown();
  await fake.stop();
});

test('a quick chat on Orca without a folder for it (a link given none): none begins and nothing is launched', async () => {
  const w = await world();
  const { fake, link } = w;
  await assert.rejects(link.launch(quickChatLaunch({ text: 'What are Orca bots?', instanceId: 'claudeAgent' })), /needs a project/);
  assert.equal(fake.commands.filter((one) => one.method === 'agent.launch').length, 0);
  assert.equal(link.scratchProject(), null);
  link.shutdown();
  await fake.stop();
});

test('a quick chat on Orca: Mozel’s folder made a repository with one empty commit, added to Orca once as "Mozel Quick Chats"; the chat begins there, Supervised; a second one goes there too', async () => {
  const w = await world({ scratch: true });
  const { fake, link } = w;
  assert.equal(link.scratchProject(), null, 'nothing before the first quick chat');
  const first = await link.launch(quickChatLaunch({ text: 'What are Orca bots?', instanceId: 'claudeAgent' }));
  const root = await realpath(path.join(w.dir, 'profile', 'orca-quick-chats'));
  assert.deepEqual(fake.commands.filter((one) => one.method === 'repo.add').map((one) => one.params), [{ path: root, kind: 'git', displayName: 'Mozel Quick Chats' }]);
  const launched = fake.commands.filter((one) => one.method === 'agent.launch').map((one) => one.params as { target: { worktree: string }; sessionOptions: Record<string, string> });
  assert.deepEqual(launched.map((one) => [one.target.worktree, one.sessionOptions['permissionMode']]), [[`path:${root}`, 'ask']]);
  // The folder: git's and nothing else, one commit holding nothing.
  assert.deepEqual(await readdir(root), ['.git']);
  const head = await new Promise<string>((resolve, reject) => execFile('git', ['log', '--format=%an|%s|%T'], { cwd: root }, (error, out) => (error ? reject(new Error(error.message)) : resolve(out.trim()))));
  assert.equal(head, 'Mozel|Mozel quick chats|4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  // Its project is the host's "no project": its chats are quick chats, and it is no project of the lists.
  const scratch = link.scratchProject();
  assert.equal(scratch?.title, 'Mozel Quick Chats');
  assert.equal(scratch?.root, root);
  assert.equal(link.isScratch(first), true);
  // The words as typed: the link to Mozel's own context (T3 Code's records, which Orca keeps none of) left out.
  assert.deepEqual(fake.userTexts(first.replace(/^orca-/, '')).map((one) => one.text), ['What are Orca bots?']);
  assert.equal(link.isScratch(orcaThreadId(fake.sessionIds.a)), false);
  const second = await link.launch(quickChatLaunch({ text: 'And another', instanceId: 'claudeAgent' }));
  assert.notEqual(second, first);
  assert.equal(fake.commands.filter((one) => one.method === 'repo.add').length, 1, 'added once');
  assert.equal(link.isScratch(second), true);
  // A launch in a folder Orca does not know is still refused (no quick chat by accident).
  await assert.rejects(link.launch({ root: '/nowhere', text: 'x' }), /does not know this folder/);
  link.shutdown();
  await fake.stop();
});

test('a lost socket is caught up; Orca quit and back is found again; a device revoked in Orca asks for a new pairing', async () => {
  const w = await world();
  const { fake, link } = w;
  const id = orcaThreadId(fake.sessionIds.a);
  link.view(id);
  await until(() => link.thread(id), (one) => one !== undefined && one.turns.length === 10, 'the history');
  fake.drop();
  await until(() => link.state().kind, (kind) => kind === 'connecting', 'connecting again');
  await until(() => link.state().kind, (kind) => kind === 'connected', 'connected again');
  await fake.typedInOrca(fake.sessionIds.a, 'After the drop', { kind: 'answer', text: 'Still here' });
  await until(() => link.thread(id), (one) => one?.turns.length === 11 && one.turns[10]!.status === 'completed', 'the chat is followed again');
  fake.quit();
  await until(() => link.state().kind, (kind) => kind === 'not-running', 'not running');
  assert.match(link.whyNot() ?? '', /not running/);
  fake.restart();
  await until(() => link.state().kind, (kind) => kind === 'connected', 'connected after the restart');
  const device = fake.devices().find((one) => one.seen)!;
  fake.revoke(device.deviceId);
  const state = await until(() => link.state(), (one) => one.kind === 'needs-pairing', 'needs pairing after the revocation', 12_000);
  assert.match(state.said, /pair again/i);
  assert.equal(await new OrcaCredentialStore(path.join(w.dir, 'orca-link.json'), sealer).read(), null, 'the credential is dropped');
  link.shutdown();
  await fake.stop();
});

test('a link pasted while a connect is under way (a retry after a drop) connects with it, and does not stand at connecting', async () => {
  // Orca slow to answer, so that a retry's connect is still under way when the user pastes a new link.
  const w = await world({ delayMs: 300 });
  const { fake, link } = w;
  try {
    const before = w.states.length;
    fake.drop();
    // The retry's own connect (its "connecting" says nothing; the drop's says the connection was lost).
    await until(() => w.states.slice(before), (states) => states.some((one) => one.kind === 'connecting' && one.said === ''), 'a retry under way', 12_000);
    await link.pairWith(fake.accessLink());
    await until(() => link.state().kind, (kind) => kind === 'connected', 'connected with the pasted link', 12_000);
  } finally {
    link.shutdown();
    await fake.stop();
  }
});

/** A link over the credential another one left (Mozel started again), not turned on yet. */
function startedAgain(w: World): { link: OrcaLink; states: AgentHostState[] } {
  w.link.shutdown();
  const states: AgentHostState[] = [];
  const link = new OrcaLink({ dataDir: () => path.join(w.dir, 'orca'), credentials: new OrcaCredentialStore(path.join(w.dir, 'orca-link.json'), sealer), socket: (url) => new WebSocket(url), label: 'Mozel', version: '0.0.0', stateChanged: (state) => states.push(state), listChanged: () => undefined, event: () => undefined, retryMs: 100 });
  opened.push({ fake: w.fake, link });
  return { link, states };
}

test('the line drops while Orca’s lists are being read: it tries again, and is connected only with the chats there', async () => {
  const w = await world({ delayMs: 200 });
  const { link, states } = startedAgain(w);
  const asked = (): number => w.fake.commands.filter((one) => one.method === 'agent.list').length;
  const before = asked();
  link.setEnabled(true);
  await until(asked, (count) => count > before, 'the lists asked for');
  w.fake.drop();
  await until(() => link.state(), (state) => state.kind === 'connected' && link.threads().length === 2, 'connected again with its chats');
  assert.ok(states.every((state) => state.kind !== 'connected' || state.threads === 2), 'never connected without them');
  await link.rename(orcaThreadId(w.fake.sessionIds.a), 'Asked over the new line');
});

test('Orca fails to give its lists to a link that starts: it is not connected without them (no chat is taken for gone), and asks again', async () => {
  const w = await world();
  const { link, states } = startedAgain(w);
  w.fake.refuses('agent.list');
  link.setEnabled(true);
  const said = await until(() => link.state(), (state) => state.kind === 'error' || state.kind === 'connected', 'what became of it');
  assert.equal(said.kind, 'error');
  assert.match(said.said, /busy/);
  w.fake.refuses(null);
  await until(() => link.state().kind, (kind) => kind === 'connected', 'connected');
  assert.deepEqual(states.filter((state) => state.kind === 'connected').map((state) => state.threads), [2]);
  // Once they are known, a list that fails leaves the chats as they were.
  w.fake.refuses('agent.list');
  w.fake.drop();
  await until(() => link.state().kind, (kind) => kind === 'connecting', 'the drop');
  await until(() => link.state().kind, (kind) => kind === 'connected', 'connected again');
  assert.equal(link.threads().length, 2);
});

test('off and on in one breath while it connects: the link connects', async () => {
  const w = await world({ delayMs: 60 });
  const { link } = startedAgain(w);
  link.setEnabled(true);
  link.setEnabled(false);
  link.setEnabled(true);
  await until(() => link.state(), (state) => state.kind === 'connected' && link.threads().length === 2, 'connected with its chats');
  link.setEnabled(false);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(link.state().kind, 'off');
});

test('a protocol Mozel does not speak is said in words, and nothing is asked of the chats', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: 10, protocol: 4 });
  const states: AgentHostState[] = [];
  const link = new OrcaLink({ dataDir: () => path.join(dir, 'orca'), credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer), socket: (url) => new WebSocket(url), label: 'Mozel', version: '0', stateChanged: (state) => states.push(state), listChanged: () => undefined, event: () => undefined, retryMs: 100 });
  opened.push({ fake, link });
  link.setEnabled(true);
  await until(() => link.state().kind, (kind) => kind === 'needs-pairing', 'needs-pairing');
  await assert.rejects(link.pairWith(fake.accessLink()), /protocol 4/);
  assert.equal(link.state().kind, 'protocol');
  assert.ok(!fake.commands.some((one) => one.method.startsWith('agentSession.')));
  link.shutdown();
  await fake.stop();
});

test('Orca offers its own agents and their models to a new chat, as its pickers list them', async () => {
  const w = await world();
  const { fake, link } = w;
  const catalog = await until(() => link.modelCatalog(), (one) => one.providers.length > 0, 'the catalog read');
  assert.equal(catalog.hostId, 'orca');
  assert.equal(catalog.why, null);
  const claude = catalog.providers.find((one) => one.instanceId === 'claude');
  assert.ok(claude, 'Claude Code is among Orca’s agents');
  assert.equal(claude.name, 'Claude Code');
  assert.deepEqual(claude.models.map((one) => [one.id, one.name, one.isDefault]).slice(0, 2), [['claude-opus-5-5', 'Opus 5.5', true], ['claude-sonnet-5-5', 'Sonnet 5.5', false]]);
  assert.ok(fake.commands.some((one) => one.method === 'bots.agentChoices'), 'the agents asked of Orca itself');
  link.shutdown();
  assert.match(link.modelCatalog().why ?? '', /Orca/, 'off, it says why in words');
  await fake.stop();
});

test('a shutdown while a connect reads the credential ends that connect: the link stays off and opens no socket', async () => {
  const w = await world();
  const credentials = new OrcaCredentialStore(path.join(w.dir, 'orca-link.json'), sealer);
  w.link.shutdown();
  const connects = (): number => w.fake.commands.filter((one) => one.method === 'status.get').length;
  const asked = connects();
  // A second link over the same credential (Mozel started again), turned off while its connect is under way.
  const second = new OrcaLink({ dataDir: () => path.join(w.dir, 'orca'), credentials, socket: (url) => new WebSocket(url), label: 'Mozel', version: '0.0.0', stateChanged: () => undefined, listChanged: () => undefined, event: () => undefined, retryMs: 100 });
  opened.push({ fake: w.fake, link: second });
  second.setEnabled(true);
  second.shutdown();
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.equal(second.state().kind, 'off');
  assert.equal(connects(), asked, 'no connect to Orca after the shutdown');
});

test('a chat longer than Orca’s tail is read to its first message behind what is shown at once, and stays whole over a dropped line', async () => {
  const w = await world();
  const { b } = w.fake.sessionIds;
  const id = orcaThreadId(b);
  // 450 items: a tail of 200, then 200 and 50 before it.
  w.fake.talkedBefore(b, 150);
  threadOf(w, b);
  await until(() => w.link.thread(id)?.turns.length ?? 0, (count) => count === 150, 'every turn');
  const words = (kind: 'user' | 'text') => w.link.thread(id)!.entries.flatMap((entry) => (entry.kind === kind ? [entry.text] : []));
  assert.deepEqual(words('user'), Array.from({ length: 150 }, (_, i) => `Question ${i}`));
  assert.deepEqual(words('text'), Array.from({ length: 150 }, (_, i) => `Answer ${i}`));
  const asked = () => w.fake.histories().filter((one) => one.sessionId === b).map((one) => one.direction);
  assert.deepEqual(asked(), ['tail', 'before', 'before']);
  // The page reads the chat again twice: for its tail, and once for all that lay before it.
  assert.equal(w.events.filter((one) => one.threadId === id && one.event.type === 'reread').length, 2);
  // It goes on from there.
  await w.fake.typedInOrca(b, 'One more', { kind: 'answer', text: 'And one more answer' });
  await until(() => words('text').at(-1), (said) => said === 'And one more answer', 'the new answer');
  assert.equal(w.link.thread(id)!.turns.length, 151);
  // The line drops: while the chat is read again, nothing goes from what the page shows.
  let least = 151;
  const watch = setInterval(() => (least = Math.min(least, w.link.thread(id)?.turns.length ?? 0)), 0);
  w.fake.drop();
  await until(() => asked().length, (count) => count === 6, 'the chat read again');
  await until(() => w.events.filter((one) => one.threadId === id && one.event.type === 'reread').length, (count) => count === 3, 'the page told');
  clearInterval(watch);
  assert.equal(least, 151);
  assert.equal(words('user')[0], 'Question 0');
});
