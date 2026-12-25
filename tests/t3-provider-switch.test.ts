// Moving a conversation of T3 Code's to another provider from the model's chip: whether the thread
// may move is T3's own rule (client-runtime threadWorkflows.ts `threadSupportsProviderHandoff`), the providers offered are
// the ones T3's picker lets it move to, and the pick waits for the next message as T3's composer holds it
// (useApplyThreadModelPick), then goes with `message.dispatch`'s `modelSelection`. Against the stand-in server built from
// recorded traffic (tests/fixtures/t3-fake.mjs).
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { T3Link } from '../src/main/t3/link.ts';
import { CredentialStore } from '../src/main/t3/auth.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { invokeSchemas } from '../src/shared/ipc.ts';

// ----- T3's rule, on projections -------------------------------------------------------------------

const thread = { id: 'thread-1', title: 't', projectId: 'p', providerInstanceId: 'claudeAgent', modelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' }, activeProviderThreadId: 'pt-1' };
const session = (status: string, handoff: boolean) => ({ id: 's-1', providerInstanceId: 'claudeAgent', status, capabilities: { sessions: { supportsProviderSwitchingViaHandoff: handoff } } });
const providerThread = (over: Record<string, unknown> = {}) => ({ id: 'pt-1', providerInstanceId: 'claudeAgent', providerSessionId: 's-1', appThreadId: 'thread-1', ...over });
const run = (status: string) => ({ id: 'run-1', ordinal: 1, status, providerThreadId: 'pt-1' });
const handoff = (projection: Record<string, unknown>): boolean => {
  const t3 = new T3Thread();
  t3.snapshot({ runs: [], messages: [], turnItems: [], providerSessions: [], providerThreads: [], ...projection }, 1);
  return t3.providerHandoff();
};

test('a thread may move as its session says (supportsProviderSwitchingViaHandoff), and not before its projection came', () => {
  assert.equal(new T3Thread().providerHandoff(), false);
  assert.equal(handoff({ thread, runs: [run('completed')], providerSessions: [session('ready', true)], providerThreads: [providerThread()] }), true);
  assert.equal(handoff({ thread, runs: [run('completed')], providerSessions: [session('ready', false)], providerThreads: [providerThread()] }), false);
  // With no session: never while a run is at work; yes with no runs at all; else only while the active provider thread
  // is of the thread's own provider (T3 hands off from the saved history then).
  assert.equal(handoff({ thread, runs: [run('running')], providerThreads: [providerThread({ providerSessionId: null })] }), false);
  assert.equal(handoff({ thread }), true);
  assert.equal(handoff({ thread, runs: [run('completed')], providerThreads: [providerThread({ providerSessionId: null })] }), true);
  assert.equal(handoff({ thread, runs: [run('completed')], providerThreads: [providerThread({ providerSessionId: null, providerInstanceId: 'codex' })] }), false);
});

test('a session told later counts, a detached one no more; T3’s provider-switched moves the thread’s record', () => {
  const t3 = new T3Thread();
  t3.snapshot({ thread, runs: [run('completed')], messages: [], turnItems: [], providerSessions: [], providerThreads: [providerThread({ providerSessionId: null })] }, 1);
  assert.equal(t3.providerHandoff(), true);
  t3.take({ kind: 'event', sequence: 2, event: { type: 'provider-session.attached', payload: session('ready', false) } });
  t3.take({ kind: 'event', sequence: 3, event: { type: 'provider-thread.updated', payload: providerThread() } });
  assert.equal(t3.providerHandoff(), false);
  t3.take({ kind: 'event', sequence: 4, event: { type: 'provider-session.detached', payload: { providerSessionId: 's-1', detachedAt: '2026-11-27T00:00:00.000Z' } } });
  assert.equal(t3.providerHandoff(), true);
  const told = t3.take({ kind: 'event', sequence: 5, event: { type: 'thread.provider-switched', payload: { ...thread, providerInstanceId: 'codex', modelSelection: { instanceId: 'codex', model: 'gpt-6-astra' } } } });
  assert.equal(t3.thread?.providerInstanceId, 'codex');
  assert.deepEqual(told.find((one) => one.type === 'settings'), { type: 'settings', model: 'gpt-6-astra' });
});

test('a provider thread told later becomes the active one, as T3’s reducer makes it; a queued seat does not', () => {
  // The thread ran on pt-1 (a session that cannot hand off); a new provider thread pt-2 comes on a session that can.
  const t3 = new T3Thread();
  const other = { id: 's-2', providerInstanceId: 'claudeAgent', status: 'ready', capabilities: { sessions: { supportsProviderSwitchingViaHandoff: true } } };
  t3.snapshot({ thread, runs: [run('completed')], messages: [], turnItems: [], providerSessions: [session('ready', false), other], providerThreads: [providerThread()] }, 1);
  assert.equal(t3.providerHandoff(), false);
  // A seat kept for the next run (not loaded, no run, no native ref, no session) is not the active one yet.
  t3.take({ kind: 'event', sequence: 2, event: { type: 'provider-thread.updated', payload: { id: 'pt-2', providerInstanceId: 'claudeAgent', appThreadId: 'thread-1', status: 'not_loaded', firstRunOrdinal: null, nativeThreadRef: null, providerSessionId: null } } });
  assert.equal(t3.providerHandoff(), false);
  t3.take({ kind: 'event', sequence: 3, event: { type: 'provider-thread.updated', payload: { id: 'pt-2', providerInstanceId: 'claudeAgent', appThreadId: 'thread-1', status: 'ready', firstRunOrdinal: 2, nativeThreadRef: 'n-2', providerSessionId: 's-2' } } });
  assert.equal(t3.providerHandoff(), true);
  // Another thread's provider thread changes nothing of this one.
  t3.take({ kind: 'event', sequence: 4, event: { type: 'provider-thread.updated', payload: providerThread({ appThreadId: 'thread-other' }) } });
  assert.equal(t3.providerHandoff(), true);
});

test('the configure request takes a provider instance; the providers request takes a thread', () => {
  assert.deepEqual(invokeSchemas['agent:configure'].parse({ threadId: 't3-x', model: 'gpt-6-astra', instance: 'codex' }), { threadId: 't3-x', model: 'gpt-6-astra', instance: 'codex' });
  assert.throws(() => invokeSchemas['agent:configure'].parse({ threadId: 't3-x', instance: '' }));
  assert.throws(() => invokeSchemas['agent:configure'].parse({ threadId: 't3-x', instance: 'x'.repeat(201) }));
  assert.throws(() => invokeSchemas['agent:configure'].parse({ threadId: 't3-x', instance: 7 }));
  assert.deepEqual(invokeSchemas['agent:providers'].parse({ threadId: 't3-x' }), { threadId: 't3-x' });
  assert.throws(() => invokeSchemas['agent:providers'].parse({}));
});

// ----- the link, against the stand-in -------------------------------------------------------------

const until = async (what: () => boolean, ms = 6000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

async function linked(options: Parameters<typeof startFakeT3>[0] = {}): Promise<{ fake: FakeT3; link: T3Link; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-t3-switch-'));
  const fake = await startFakeT3({ home: path.join(dir, 'home'), delayMs: 2, ...options });
  const link = new T3Link({
    home: () => path.join(dir, 'home'),
    credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => Buffer.from(plain).toString('base64'), open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8') }),
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel test',
    version: '0.0.0',
    stateChanged: () => undefined,
    listChanged: () => undefined,
    event: () => undefined,
    retryMs: 50,
  });
  link.setEnabled(true);
  await until(() => link.state().kind === 'needs-pairing');
  await link.pairWith(fake.pairingLink());
  await until(() => link.state().kind === 'connected');
  return {
    fake,
    link,
    close: async () => {
      link.shutdown();
      await fake.stop();
    },
  };
}

test('the chip offers Codex’s models under Codex; a pick waits for the next message and goes with it as Codex’s', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    const choices = link.providerChoices(a);
    assert.equal(choices.why, null);
    assert.deepEqual(choices.offered.map((one) => [one.instanceId, one.name, one.mark, one.models.length]), [['codex', 'Codex', 'codex', 10]]);
    assert.equal(choices.offered[0]!.models[0]!.name, 'GPT-6.2-Sol');
    assert.deepEqual(choices.offered[0]!.models[0]!.efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    assert.deepEqual(link.view(a)?.catalog.provider, { instanceId: 'claudeAgent', name: 'Claude', mark: 'claudeAgent', pending: false });

    // Picked: nothing is sent (T3 takes another provider with a message), the bar shows Codex's model and its catalog.
    const sentBefore = fake.commands.length;
    await link.configure(a, { model: 'gpt-6.2-sol', instance: 'codex' });
    assert.equal(fake.commands.length, sentBefore);
    assert.equal(link.thread(a)?.model, 'gpt-6.2-sol');
    const view = link.view(a)!;
    assert.deepEqual(view.catalog.provider, { instanceId: 'codex', name: 'Codex', mark: 'codex', pending: true });
    assert.equal(view.catalog.models[0]?.id, 'gpt-6.2-sol');
    // The chip's other providers are then Claude (back), not Codex again.
    assert.deepEqual(link.providerChoices(a).offered.map((one) => one.instanceId), ['claudeAgent']);
    // Its effort goes with the held pick, under Codex's option.
    await link.configure(a, { effort: 'high' });
    assert.equal(fake.commands.length, sentBefore);
    await assert.rejects(link.configure(a, { model: 'claude-haiku-5-5', instance: 'grok' }), /does not offer that provider/);

    await link.send(a, { text: 'Go on in Codex', steer: false });
    const sent = fake.commands.filter((one) => one['type'] === 'message.dispatch').at(-1)!;
    assert.deepEqual(sent['modelSelection'], { instanceId: 'codex', model: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', value: 'high' }] });
    // T3 moves the thread (`thread.provider-switched`): its record and its row are Codex's, and nothing waits any more.
    await until(() => link.line(a)?.providerInstanceId === 'codex' && link.view(a)?.catalog.provider?.pending === false);
    assert.equal(link.thread(a)?.model, 'gpt-6.2-sol');
    assert.equal(link.view(a)?.catalog.provider?.mark, 'codex');
    // The turns before the move keep their model's name: Claude's names stay in the catalog's names.
    assert.equal(link.view(a)?.catalog.names?.['claude-haiku-5-5'], 'Claude Haiku 5.5');
    await until(() => link.thread(a)?.status === 'idle' && (link.thread(a)?.turns.length ?? 0) === 3);
    assert.equal(fake.commands.filter((one) => one['type'] === 'thread.model-selection.set').length, 0);
  } finally {
    await close();
  }
});

test('Default model sets the provider’s own default', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await link.configure(a, { model: null, instance: 'claudeAgent' });
    const set = () => fake.commands.filter((one) => one['type'] === 'thread.model-selection.set').map((one) => (one['modelSelection'] as { model: string }).model);
    assert.deepEqual(set(), ['claude-opus-5-5']);
    await until(() => link.thread(a)?.model === 'claude-opus-5-5');
  } finally {
    await close();
  }
});

test('a pick that waits for the next message is still shown when T3 sends the thread anew', async () => {
  const { fake, link, close } = await linked({ forgetsLog: true });
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await link.configure(a, { model: 'gpt-6-astra', instance: 'codex' });
    await link.configure(a, { effort: 'high' });
    fake.drop();
    await until(() => link.state().kind !== 'connected');
    await until(() => link.state().kind === 'connected');
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual([link.view(a)?.catalog.provider?.instanceId, link.thread(a)?.model, link.thread(a)?.effort], ['codex', 'gpt-6-astra', 'high']);
  } finally {
    await close();
  }
});

test('picked back on the thread’s own provider, the held pick goes and the model is set at once', async () => {
  const { fake, link, close } = await linked();
  try {
    const a = `t3-${fake.threadIds.a}`;
    link.view(a);
    await until(() => (link.thread(a)?.turns.length ?? 0) === 2);
    await link.configure(a, { model: 'gpt-6-astra', instance: 'codex' });
    await link.configure(a, { model: 'claude-opus-5-5', instance: 'claudeAgent' });
    assert.equal(link.view(a)?.catalog.provider?.pending, false);
    await until(() => fake.commands.some((one) => one['type'] === 'thread.model-selection.set'));
    assert.deepEqual((fake.commands.find((one) => one['type'] === 'thread.model-selection.set')!['modelSelection'] as { instanceId: string; model: string }).instanceId, 'claudeAgent');
    await link.send(a, { text: 'Still Claude', steer: false });
    assert.equal(fake.commands.filter((one) => one['type'] === 'message.dispatch').at(-1)!['modelSelection'], undefined);
    await until(() => link.thread(a)?.status === 'idle');
  } finally {
    await close();
  }
});
