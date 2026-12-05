// Mozel's own AI (shared/mozel-ai.ts, main/mozel-ai.ts): the setting's shape as read from a file or a patch, how a use
// resolves to the default or its own choice, the model a choice names among a provider's, the old Page questions row
// carried over once, T3's catalog as the link reads it from the stand-in's recorded config, a launch that carries the
// chosen instance, model and effort, and a helper's ask as a short thread of a host's.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AI_USES, DEFAULT_AI_CHOICE, aiChoiceFor, choiceWhyNot, choiceWords, mozelAiFrom, pageChoiceFromOld, pickModel, type HostModelCatalog } from '../src/shared/mozel-ai.ts';
import type { AgentHost, HostLaunchOptions } from '../src/shared/agent-hosts.ts';
import type { AgentThread } from '../src/shared/agent.ts';
import { SettingsStore } from '../src/main/settings.ts';
import { AgentHostRegistry } from '../src/main/agent-hosts.ts';
import { HELPER_TAG, hostAgent, MozelAi } from '../src/main/mozel-ai.ts';
import { askOnce, NO_DIRECT_ASK } from '../src/main/agent/once.ts';
import { T3Link, type T3StateView } from '../src/main/t3/link.ts';
import { CredentialStore } from '../src/main/t3/auth.ts';
import { startFakeT3 } from '../e2e/fixtures/t3-fake.mjs';

const until = async (what: () => boolean, ms = 6000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

test('the setting read from a file: the default as it comes where none is written, a use kept only where it is a choice, and a use resolves to its own or the default', () => {
  assert.deepEqual(mozelAiFrom(undefined), { default: DEFAULT_AI_CHOICE, uses: {} });
  assert.deepEqual(mozelAiFrom({ default: 'nonsense', uses: 7 }), { default: DEFAULT_AI_CHOICE, uses: {} });
  const read = mozelAiFrom({
    default: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: '' },
    uses: { page: { hostId: 't3', instanceId: 'claudeAgent', model: null, effort: 'low' }, helpers: { hostId: 'nowhere', instanceId: 'x', model: null, effort: null }, once: null, other: { hostId: 't3', instanceId: 'codex', model: null, effort: null } },
  });
  // An empty effort is none; a host Mozel knows nothing of is no choice; a use that is not one of the four is not read.
  assert.deepEqual(read.default, { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: null });
  assert.deepEqual(Object.keys(read.uses), ['page']);
  assert.deepEqual(aiChoiceFor(read, 'page'), { hostId: 't3', instanceId: 'claudeAgent', model: null, effort: 'low' });
  for (const use of AI_USES.filter((one) => one !== 'page')) assert.deepEqual(aiChoiceFor(read, use), read.default);
});

test('the model a choice names among a provider’s: by its id, one of its other names, or a word of its id; none where nothing matches', () => {
  const models = [
    { id: 'claude-opus-5-5', aliases: ['opus', 'opus-5.5'] },
    { id: 'claude-haiku-5-5', aliases: ['haiku', 'haiku-5.5'] },
    { id: 'claude-haiku-4-5', aliases: ['haiku-4.5'] },
  ];
  assert.equal(pickModel(models, 'claude-haiku-4-5'), 'claude-haiku-4-5');
  assert.equal(pickModel(models, 'haiku'), 'claude-haiku-5-5');
  assert.equal(pickModel(models, 'opus-5.5'), 'claude-opus-5-5');
  assert.equal(pickModel(models, 'sonnet'), null);
  assert.equal(pickModel(models, null), null);
});

test('the old Page questions row carried over: untouched is no choice; Claude’s preset without a model ran on haiku; Codex’s on its own default; a chosen model is kept', () => {
  const presets = [
    { id: 'claude', command: 'claude', args: [] },
    { id: 'codex', command: '/opt/homebrew/bin/codex', args: [] },
    { id: 'gemini', command: 'gemini', args: ['--acp'] },
  ];
  assert.equal(pageChoiceFromOld({ presetId: null, model: null }, presets), null);
  assert.deepEqual(pageChoiceFromOld({ presetId: 'claude', model: null }, presets), { hostId: 't3', instanceId: 'claudeAgent', model: 'haiku', effort: null });
  assert.deepEqual(pageChoiceFromOld({ presetId: 'codex', model: null }, presets), { hostId: 't3', instanceId: 'codex', model: null, effort: null });
  assert.deepEqual(pageChoiceFromOld({ presetId: 'claude', model: 'claude-sonnet-5-5' }, presets), { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-sonnet-5-5', effort: null });
  // A preset that is gone, with a model chosen: Claude's instance (the row's own fallback) with that model.
  assert.deepEqual(pageChoiceFromOld({ presetId: 'gone', model: 'haiku-4.5' }, presets), { hostId: 't3', instanceId: 'claudeAgent', model: 'haiku-4.5', effort: null });
  // An ACP agent's preset is not Codex: Claude's instance.
  assert.equal(pageChoiceFromOld({ presetId: 'gemini', model: null }, presets)?.instanceId, 'claudeAgent');
});

test('the settings store: a file from before the choice carries its Page questions row into the page’s own choice once; a file with the choice keeps it; a patch drops a use with null', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-ai-settings-'));
  const file = path.join(dir, 'settings.json');
  const presets = [
    { id: 'claude', name: 'Claude Code', command: 'claude', args: [], kind: 'agent' },
    { id: 'codex', name: 'Codex', command: 'codex', args: [], kind: 'agent' },
  ];
  // The older form: the row set to Codex on its default model.
  await writeFile(file, JSON.stringify({ version: 6, agentPresets: presets, pageChat: { presetId: 'codex', model: null } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().mozelAi, { default: DEFAULT_AI_CHOICE, uses: { page: { hostId: 't3', instanceId: 'codex', model: null, effort: null } } });
  // Written in the new form with the next change, and read back as written (the old row does not decide).
  await store.update({ mozelAi: { default: { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: 'low' }, uses: { page: null, helpers: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: null } } } });
  const saved = JSON.parse(await readFile(file, 'utf8')) as { mozelAi: unknown };
  assert.deepEqual(saved.mozelAi, { default: { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: 'low' }, uses: { helpers: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: null } } });
  const again = new SettingsStore(file);
  await again.load();
  assert.deepEqual(again.get().mozelAi, saved.mozelAi);
  // A file that never touched the row: the default alone.
  await writeFile(file, JSON.stringify({ version: 6, agentPresets: presets }));
  const fresh = new SettingsStore(file);
  await fresh.load();
  assert.deepEqual(fresh.get().mozelAi, { default: DEFAULT_AI_CHOICE, uses: {} });
});

test('the words of a choice and why it cannot run: from the catalog where the host lists it, the ids where it does not, the host’s own words where it is away', () => {
  const catalogs: HostModelCatalog[] = [
    { hostId: 't3', name: 'T3 Code', why: null, providers: [{ instanceId: 'claudeAgent', name: 'Claude', models: [{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', aliases: ['haiku'], isDefault: false, efforts: [] }] }] },
  ];
  assert.equal(choiceWords(catalogs, DEFAULT_AI_CHOICE), 'Claude · Claude Haiku 5.5');
  assert.equal(choiceWords(catalogs, { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: 'low' }), 'Claude · claude-opus-5-5 · low');
  assert.equal(choiceWords(catalogs, { hostId: 't3', instanceId: 'codex', model: null, effort: null }), 'codex · its default model');
  assert.equal(choiceWhyNot(catalogs, DEFAULT_AI_CHOICE), null);
  assert.match(choiceWhyNot(catalogs, { hostId: 't3', instanceId: 'codex', model: null, effort: null }) ?? '', /no provider “codex” ready/);
  assert.equal(choiceWhyNot([{ hostId: 't3', name: 'T3 Code', why: 'T3 Code is not running', providers: [] }], DEFAULT_AI_CHOICE), 'T3 Code is not running');
  assert.equal(choiceWhyNot([], { hostId: 'orca', instanceId: 'x', model: null, effort: null }), 'Orca is not linked yet');
});

/** A T3 link paired with the stand-in, as tests/t3-link.test.ts makes one. */
async function linked(options: Parameters<typeof startFakeT3>[0] = {}): Promise<{ fake: Awaited<ReturnType<typeof startFakeT3>>; link: T3Link; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-ai-t3-'));
  const fake = await startFakeT3({ home: path.join(dir, 'home'), delayMs: 2, ...options });
  const states: T3StateView[] = [];
  const link = new T3Link({
    home: () => path.join(dir, 'home'),
    credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => Buffer.from(plain).toString('base64'), open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8') }),
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel test',
    version: '0.0.0',
    stateChanged: (state) => states.push(state),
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

test('T3’s catalog as the link reads it: the providers that are enabled and ready with their models, names, other names and efforts; the registry says why for a host that is off', async () => {
  const { fake, link, close } = await linked();
  try {
    const catalog = link.modelCatalog();
    assert.deepEqual([catalog.hostId, catalog.name, catalog.why], ['t3', 'T3 Code', null]);
    // The recorded config (tests/fixtures/t3/server-config.json) has ten providers; two are enabled and ready.
    assert.deepEqual(catalog.providers.map((one) => [one.instanceId, one.name, one.models.length]), [['codex', 'Codex', 10], ['claudeAgent', 'Claude', 13]]);
    const claude = catalog.providers.find((one) => one.instanceId === 'claudeAgent')!;
    const haiku = claude.models.find((one) => one.id === 'claude-haiku-5-5')!;
    assert.deepEqual([haiku.name, haiku.aliases, haiku.isDefault, haiku.efforts], ['Claude Haiku 5.5', ['haiku', 'haiku-5.5', 'claude-haiku-5.5'], false, ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink']]);
    // The default of the provider; a model whose options hold no effort (Haiku 4.5's `thinking` switch) lists none.
    assert.equal(claude.models.find((one) => one.id === 'claude-opus-5-5')!.isDefault, true);
    assert.deepEqual(claude.models.find((one) => one.id === 'claude-haiku-4-5')!.efforts, []);
    assert.deepEqual(catalog.providers[0]!.models.find((one) => one.id === 'gpt-6-sol')!.efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    assert.equal(pickModel(claude.models, 'haiku'), 'claude-haiku-5-5');
    // Through the registry: the catalog while the host is on and connected; why not, in words, once it is off.
    let on = true;
    const hosts = new AgentHostRegistry({ enabled: () => on, marksDir: '/nowhere' });
    hosts.add(link);
    assert.equal(hosts.catalogs()[0]?.providers.length, 2);
    // A launch for Mozel's own AI carries the instance, the model the alias names, and the effort as the model's own option.
    const ai = new MozelAi({ settings: () => ({ default: { hostId: 't3', instanceId: 'claudeAgent', model: 'opus', effort: 'low' }, uses: { page: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: 'high' } } }), hosts });
    assert.equal(ai.whyNot('page'), null);
    assert.equal(ai.words('helpers'), 'Claude · Claude Opus 5.5 · low');
    assert.equal(ai.modelIdOf('helpers'), 'claude-opus-5-5');
    const { host, choice } = ai.hostFor('helpers');
    await host.launch({ text: 'x', title: 'carried', instanceId: choice.instanceId, model: choice.model, effort: choice.effort });
    const launched = fake.commands.filter((one) => one['type'] === 'launchThread').at(-1)!;
    assert.deepEqual(launched['modelSelection'], { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'low' }] });
    // Codex names its effort option otherwise (`reasoningEffort`): the option carries that id.
    const page = ai.hostFor('page');
    await host.launch({ text: 'y', title: 'codex', instanceId: page.choice.instanceId, model: page.choice.model, effort: page.choice.effort });
    assert.deepEqual(fake.commands.filter((one) => one['type'] === 'launchThread').at(-1)!['modelSelection'], { instanceId: 'codex', model: 'gpt-6-sol', options: [{ id: 'reasoningEffort', value: 'high' }] });
    // A model without an effort option takes none, whatever was asked.
    await host.launch({ text: 'z', title: 'old haiku', instanceId: 'claudeAgent', model: 'haiku-4.5', effort: 'low' });
    assert.deepEqual(fake.commands.filter((one) => one['type'] === 'launchThread').at(-1)!['modelSelection'], { instanceId: 'claudeAgent', model: 'claude-haiku-4-5', options: [] });
    link.setEnabled(false);
    on = false;
    assert.equal(hosts.catalogs()[0]?.why, 'T3 Code is off: turn it on above');
    assert.match(ai.whyNot('helpers') ?? '', /^T3 Code is off/);
    await assert.rejects(() => ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /T3 Code is off: turn it on above\. Mozel’s own AI for its helpers is set in Settings › Agents/);
  } finally {
    await close();
  }
});

/**
 * A host of a test's own: records launches, answers each with the text given once its thread is looked at. A shape that
 * asks puts a request on the thread first; once answered, the thread is idle with the text (`asks-many` asks for an edit
 * again after every answer, as an agent that will not take no).
 */
function hostThatAnswers(answer: string, says: { launched: HostLaunchOptions[]; settled: string[]; archived: string[]; interrupted: string[]; answered: Array<{ requestId: string; choice?: string; text?: string }> }, shape: 'idle' | 'failed' | 'asks-read' | 'asks-edit' | 'asks-web' | 'asks-question' | 'asks-many' = 'idle'): AgentHost {
  let n = 0;
  const threads = new Map<string, AgentThread>();
  const request = (id: string, tool: string): Record<string, unknown> => ({ id, kind: 'permission', entry: null, tool, name: tool === 'read' ? 'Read' : tool === 'web' ? 'WebSearch' : 'Edit', title: 'x', detail: '', diff: '', choices: [], at: 1 });
  const threadOf = (id: string, asks: number): AgentThread =>
    ({
      id,
      status: shape === 'failed' ? 'failed' : asks > 0 ? 'waiting' : 'idle',
      requests: asks === 0 ? [] : shape === 'asks-question' ? [{ id: `q${asks}`, kind: 'question', questions: [] }] : [request(`r${asks}`, shape === 'asks-read' ? 'read' : shape === 'asks-web' ? 'web' : 'edit')],
      turns: [{ id: 't1', startedAt: 1, endedAt: 2, status: shape === 'failed' ? 'failed' : asks > 0 ? 'running' : 'completed', error: shape === 'failed' ? 'the provider refused' : null, usage: null, cost: null, before: null, after: null, files: null, anchor: null }],
      entries: [
        { kind: 'user', id: 'u', turn: 't1', text: 'asked', images: [], at: 1 },
        ...(asks > 0 ? [] : [{ kind: 'text', id: 'a', turn: 't1', text: `Here you are:\n${answer}`, streaming: false, parent: null }]),
      ],
    }) as unknown as AgentThread;
  const asksOf = new Map<string, number>();
  return {
    id: 't3',
    name: 'T3 Code',
    on: true,
    projectOfRoot: (root: string) => (root === '/proj' ? { id: 'p1', title: 'proj', root, icon: null, favicon: null, pinned: false, archived: false, updatedAt: 0, defaultModel: null } : null),
    launch: (options: HostLaunchOptions) => {
      says.launched.push(options);
      const id = `t3-h${(n += 1)}`;
      asksOf.set(id, shape.startsWith('asks') ? 1 : 0);
      threads.set(id, threadOf(id, asksOf.get(id)!));
      return Promise.resolve(id);
    },
    thread: (id: string) => threads.get(id),
    view: (id: string) => (threads.has(id) ? { thread: threads.get(id)!, seq: 1, capabilities: {}, catalog: {}, agent: 'x' } : null),
    answer: (id: string, given: { requestId: string; choice?: string; text?: string }) => {
      says.answered.push(given);
      // Answered: the agent goes on and answers, or (asks-many) asks for an edit once more under a new id.
      const next = shape === 'asks-many' ? (asksOf.get(id) ?? 0) + 1 : 0;
      asksOf.set(id, next);
      threads.set(id, threadOf(id, next));
      return Promise.resolve();
    },
    settle: (id: string) => Promise.resolve(void says.settled.push(id)),
    archive: (id: string) => Promise.resolve(void says.archived.push(id)),
    interrupt: (id: string) => Promise.resolve(void says.interrupted.push(id)),
    whyNot: () => null,
    modelCatalog: () => ({ hostId: 't3', name: 'T3 Code', why: null, providers: [{ instanceId: 'claudeAgent', name: 'Claude', models: [{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', aliases: ['haiku'], isDefault: false, efforts: [] }] }] }),
  } as unknown as AgentHost;
}

test('a helper’s ask: one short thread of the host’s in the folder’s project, titled, never named by the host, tagged, with the shape asked for; its one JSON object comes back; settled and archived however it ends', async () => {
  const empty = () => ({ launched: [] as HostLaunchOptions[], settled: [] as string[], archived: [] as string[], interrupted: [] as string[], answered: [] as Array<{ requestId: string; choice?: string; text?: string }> });
  const says = empty();
  const hosts = { get: () => hostThatAnswers('```json\n{"tasks":[{"title":"Write the tests"}]}\n```', says), catalogs: () => [hostThatAnswers('', says).modelCatalog!()] };
  const ai = new MozelAi({ settings: () => ({ default: DEFAULT_AI_CHOICE, uses: {} }), hosts, pollMs: 5 });
  const value = await ai.ask('helpers', { title: 'Mozel asks: suggestions for proj', prompt: 'Suggest tasks.', shape: { type: 'object' }, what: 'a list of tasks', root: '/proj' });
  assert.deepEqual(value, { tasks: [{ title: 'Write the tests' }] });
  const launched = says.launched[0]!;
  assert.deepEqual([launched.projectId, launched.title, launched.generateTitle, launched.instanceId, launched.model, launched.effort, launched.access, launched.tags], ['p1', 'Mozel asks: suggestions for proj', false, 'claudeAgent', 'haiku', null, 'supervised', [HELPER_TAG]]);
  assert.match(launched.text, /^Suggest tasks\.\n\nAnswer with one JSON object and nothing else, of this shape:\n\{"type":"object"\}\nRead only: change nothing and run nothing\.$/);
  assert.deepEqual([says.settled, says.archived, says.interrupted, says.answered], [['t3-h1'], ['t3-h1'], [], []]);
  // A folder the host does not know: no project (the host's own "no project").
  await ai.ask('helpers', { title: 'elsewhere', prompt: 'p', shape: {}, what: 'a note' });
  assert.equal(says.launched[1]!.projectId, undefined);
  const on = (shape: Parameters<typeof hostThatAnswers>[2], answer = '{}'): { ai: MozelAi; says: ReturnType<typeof empty> } => {
    const record = empty();
    return { ai: new MozelAi({ settings: () => ({ default: DEFAULT_AI_CHOICE, uses: {} }), hosts: { get: () => hostThatAnswers(answer, record, shape), catalogs: hosts.catalogs }, pollMs: 5 }), says: record };
  };
  // An answer without a JSON object, and a run that failed: each refused in words, the thread still settled and archived.
  const noJson = on('idle', 'nothing of the kind');
  await assert.rejects(() => noJson.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /gave no a note in its shape/);
  const failed = on('failed');
  await assert.rejects(() => failed.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /could not answer: the provider refused/);
  // A reading tool is allowed and the answer read; an edit is refused with the word to answer without it, and the answer read.
  const reads = on('asks-read', '{"note":"read"}');
  assert.deepEqual(await reads.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), { note: 'read' });
  assert.deepEqual(reads.says.answered, [{ requestId: 'r1', choice: 'allow' }]);
  const edits = on('asks-edit', '{"note":"without"}');
  assert.deepEqual(await edits.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), { note: 'without' });
  assert.deepEqual(edits.says.answered, [{ requestId: 'r1', choice: 'deny', text: 'Not here: answer with a note from what you have, without that tool.' }]);
  // The web: refused for an ask that does not say `web`, allowed for one that does (stock prices).
  const webNo = on('asks-web', '{"note":"without"}');
  await webNo.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' });
  assert.deepEqual(webNo.says.answered, [{ requestId: 'r1', choice: 'deny', text: 'Not here: answer with a note from what you have, without that tool.' }]);
  const webYes = on('asks-web', '{"quotes":[]}');
  assert.deepEqual(await webYes.ai.ask('dashboard', { title: 't', prompt: 'p', shape: {}, what: 'prices', web: true }), { quotes: [] });
  assert.deepEqual(webYes.says.answered, [{ requestId: 'r1', choice: 'allow' }]);
  // A question, or an agent that keeps asking for edits: the run is stopped and the ask refused in words.
  const question = on('asks-question');
  await assert.rejects(() => question.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /asked a question instead of answering/);
  const many = on('asks-many');
  await assert.rejects(() => many.ai.ask('helpers', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /kept asking for tools \(Edit\) instead of answering/);
  assert.deepEqual([many.says.answered.length, many.says.interrupted, question.says.interrupted], [6, ['t3-h1'], ['t3-h1']]);
  for (const one of [noJson, failed, reads, edits, question, many]) assert.deepEqual([one.says.settled, one.says.archived], [['t3-h1'], ['t3-h1']]);
});

test('a one-shot ask (the terminal’s command, the wiki, a review, a guide) goes to the host as Mozel’s own AI: the once choice, in the folder’s project; a reviewer’s provider of its own where the host has it ready; never a program', async () => {
  const says = { launched: [] as HostLaunchOptions[], settled: [] as string[], archived: [] as string[], interrupted: [] as string[], answered: [] as Array<{ requestId: string; choice?: string; text?: string }> };
  const host = hostThatAnswers('{"command":"ls src | wc -l","explanation":"Counts the files there."}', says);
  const own = host.modelCatalog!();
  const catalog = { ...own, providers: [...own.providers, { instanceId: 'codex', name: 'Codex', models: [{ id: 'gpt-6-sol', name: 'GPT-6-Sol', aliases: [], isDefault: true, efforts: [] }] }] };
  const settings = { default: DEFAULT_AI_CHOICE, uses: { once: { ...DEFAULT_AI_CHOICE, model: 'claude-haiku-5-5', effort: 'low' } } };
  const ai = new MozelAi({ settings: () => settings, hosts: { get: () => host, catalogs: () => [catalog] }, pollMs: 5 });
  const agent = hostAgent(ai, 'once', 'Mozel asks: a command for atlas', '/proj');
  // What it carries: no program, no arguments, no environment; only the host's way and the words for the answer's line.
  assert.deepEqual(Object.keys(agent).sort(), ['by', 'driver', 'model', 'name', 'via']);
  assert.deepEqual([agent.driver, agent.model, agent.by], ['claude', 'claude-haiku-5-5', 'Claude · Claude Haiku 5.5 · low']);
  const answer = await askOnce(agent, { cwd: '/proj', prompt: 'One command line that counts the files in src.', shape: { type: 'object' }, what: 'a command', timeoutMs: 5_000 });
  assert.deepEqual(answer, { command: 'ls src | wc -l', explanation: 'Counts the files there.' });
  const first = says.launched[0]!;
  assert.deepEqual([first.projectId, first.title, first.instanceId, first.model, first.effort, first.access, first.tags], ['p1', 'Mozel asks: a command for atlas', 'claudeAgent', 'claude-haiku-5-5', 'low', 'supervised', [HELPER_TAG]]);
  // A chosen reviewer (Codex reading Claude's work): its own provider and model on the same host; the use's effort does
  // not go with another model.
  const reviewer = hostAgent(ai, 'once', 'Mozel asks: a review by Codex', null, { instanceId: 'codex', model: 'gpt-6-sol' });
  assert.equal(reviewer.driver, 'codex');
  await askOnce(reviewer, { cwd: '/elsewhere', prompt: 'Review.', shape: {}, what: 'review', timeoutMs: 5_000 });
  const second = says.launched[1]!;
  assert.deepEqual([second.projectId, second.instanceId, second.model, second.effort], [undefined, 'codex', 'gpt-6-sol', null]);
  // A provider the host does not have ready: said, and nothing launched.
  const gone = hostAgent(ai, 'once', 'Mozel asks: a review by Gemini', null, { instanceId: 'gemini', model: null });
  await assert.rejects(askOnce(gone, { cwd: '/proj', prompt: 'Review.', shape: {}, what: 'review', timeoutMs: 5_000 }), /T3 Code has no provider “gemini” ready/);
  assert.equal(says.launched.length, 2);
  // The host away: the use's words, nothing launched.
  const off = new MozelAi({ settings: () => settings, hosts: { get: () => host, catalogs: () => [{ ...catalog, why: 'T3 Code is off: turn it on above' }] }, pollMs: 5 });
  await assert.rejects(askOnce(hostAgent(off, 'once', 't', '/proj'), { cwd: '/proj', prompt: 'p', shape: {}, what: 'a command', timeoutMs: 5_000 }), /^Error: T3 Code is off: turn it on above\. Mozel’s own AI for one-shot asks is set in Settings › Agents$/);
  await assert.rejects(off.ask('boards', { title: 't', prompt: 'p', shape: {}, what: 'a note' }), /Mozel’s own AI for boards is set in Settings › Agents$/);
  assert.equal(says.launched.length, 2);
  // Without the host's way an ask is refused in words: Mozel starts no program of its own for it.
  await assert.rejects(askOnce({ driver: 'claude', model: 'haiku' }, { cwd: '/proj', prompt: 'p', shape: {}, what: 'a command', timeoutMs: 5_000 }), (error: Error) => error.message === NO_DIRECT_ASK);
});
