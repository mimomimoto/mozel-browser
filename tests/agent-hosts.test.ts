// The hosts of conversations (shared/agent-hosts.ts, main/agent-hosts.ts): the one rule that names a host's thread in
// Mozel (T3's `t3-…` unchanged), and the registry the window, the rows and the intercept go through.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { conversationIdOf, HOST_IDS, HOST_INFO, hostOfConversation, isHostConversation, ownIdOf, QUICK_CHAT_ACCESS, quickChatLaunch, writtenId, type AgentHost, type AgentHostCapabilities, type AgentHostState } from '../src/shared/agent-hosts.ts';
import { AgentHostRegistry, NO_HOST_WORDS } from '../src/main/agent-hosts.ts';
import { ID_PATTERN } from '../src/shared/ipc.ts';
import { isT3Thread, mozelThreadId, t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import type { ThreadSummary } from '../src/shared/agent.ts';

const UUID = 'ba62a9a6-612d-4d49-98dd-5bc99873457a';

test('names: a host prefix and the host\'s own id written; T3\'s rule is the same as before', () => {
  assert.equal(conversationIdOf('t3', UUID), `t3-${UUID}`);
  assert.equal(conversationIdOf('t3', UUID), mozelThreadId(UUID));
  assert.equal(conversationIdOf('t3', `mcp:${UUID}`), `t3-mcp_3a${UUID}`);
  assert.equal(t3ThreadIdOf(`t3-mcp_3a${UUID}`), `mcp:${UUID}`);
  assert.deepEqual(hostOfConversation(`t3-mcp_3a${UUID}`), { hostId: 't3', own: `mcp:${UUID}` });
  // Orca's sessions are UUIDs; an own id with `_` is written `_5f`.
  assert.deepEqual(hostOfConversation(conversationIdOf('orca', '8433aa1e-4f9a-4a3e-9d1e-0b2c3d4e5f60')), { hostId: 'orca', own: '8433aa1e-4f9a-4a3e-9d1e-0b2c3d4e5f60' });
  assert.equal(conversationIdOf('orca', 'wks_90cc234cb576518c'), 'orca-wks_5f90cc234cb576518c');
  assert.deepEqual(hostOfConversation('orca-wks_5f90cc234cb576518c'), { hostId: 'orca', own: 'wks_90cc234cb576518c' });
  // Paseo is no longer a host: a conversation an older profile kept under its prefix names none.
  assert.equal(hostOfConversation('paseo-wks_5f90cc234cb576518c'), null);
  for (const hostId of HOST_IDS) assert.match(conversationIdOf(hostId, 'a/b:c d'), ID_PATTERN);
  assert.equal(writtenId('a/b'), 'a_2fb');
  assert.equal(ownIdOf('a_2fb'), 'a/b');
  assert.equal(ownIdOf('a_2Fb'), null, 'written only one way');
  assert.equal(ownIdOf('a_zz'), null);
  // Not a host's: Mozel's own ids, a prefix Mozel does not know, the wrong case, nothing after the dash, too long.
  assert.equal(hostOfConversation(UUID), null);
  assert.equal(hostOfConversation('zed-abc'), null);
  assert.equal(hostOfConversation('T3-abc'), null);
  assert.equal(hostOfConversation('t3-'), null);
  assert.equal(hostOfConversation(`orca-${'a'.repeat(60)}`), null);
  assert.equal(isHostConversation('t3-abc'), true);
  assert.equal(isT3Thread('t3-abc'), true);
  assert.equal(isHostConversation('orca-abc'), true);
  assert.equal(isT3Thread('orca-abc'), false);
});

test('every host Mozel knows of has a name and a bundled mark, named in the NOTICE', () => {
  const notice = readFileSync(path.join(process.cwd(), 'assets/hosts/NOTICE.md'), 'utf8');
  for (const hostId of HOST_IDS) {
    const info = HOST_INFO[hostId];
    assert.ok(info.name.length > 0);
    assert.ok(notice.includes(`\`${info.mark}\``), `${info.mark} is in the NOTICE`);
    const png = readFileSync(path.join(process.cwd(), 'assets/hosts', info.mark));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${info.mark} is a PNG`);
    // IHDR: width and height at bytes 16..24, 32 × 32 (2× of a 16 px slot).
    assert.equal(png.readUInt32BE(16), 32);
    assert.equal(png.readUInt32BE(20), 32);
  }
});

const CAPS: AgentHostCapabilities = { pairing: 'link', scopes: true, queue: true, steer: true, projects: true, scratch: true, worktree: true, settle: true, snooze: true, pin: true, archive: true, delete: true, fork: true, markUnread: true, rename: true, autoSettle: true, plan: true, model: true, effort: true, access: true, search: true, openApp: true };

/** A host of the test's: what the registry reads of one, the rest refusing. */
function fakeHost(id: AgentHost['id'], given: { on?: boolean; kind?: AgentHostState['kind']; owns?: string[]; summaries?: ThreadSummary[]; roots?: string[] } = {}): AgentHost {
  const no = (): never => {
    throw new Error('not here');
  };
  const state: AgentHostState = { kind: given.kind ?? 'connected', origin: null, version: '1.0', label: null, projects: 0, threads: 0, said: '', scopes: [] };
  const host = {
    id,
    name: HOST_INFO[id].name,
    on: given.on ?? true,
    capabilities: () => CAPS,
    scopesAsked: () => [],
    pairingWords: () => ({ hint: '', placeholder: '' }),
    state: () => state,
    setEnabled: no,
    wake: () => undefined,
    shutdown: () => undefined,
    whyNot: () => (state.kind === 'connected' ? null : 'away'),
    pairWith: no,
    forget: no,
    openApp: () => Promise.resolve(false),
    projectList: () => [],
    projectOfRoot: (root: string) => ((given.roots ?? []).includes(root) ? { id: `${id}-p`, title: 'P', root, icon: null, favicon: null, pinned: false, archived: false, updatedAt: 0, defaultModel: null } : null),
    scratchProject: () => null,
    isScratch: () => false,
    threads: () => [],
    line: () => null,
    owns: (threadId: string) => (given.owns ?? []).includes(threadId),
    summaries: () => given.summaries ?? [],
    tasks: () => [],
    archivedOf: () => [],
    facts: () => undefined,
    thread: () => undefined,
    view: () => null,
    working: () => (given.summaries ?? []).some((one) => one.status === 'working'),
    send: no,
    interrupt: no,
    answer: no,
    configure: no,
    providerChoices: () => ({ offered: [], why: null }),
    rename: no,
    settle: no,
    archive: no,
    unarchive: no,
    remove: no,
    snooze: no,
    snoozeTimes: () => [],
    pin: no,
    markUnread: no,
    autoSettle: no,
    fork: no,
    seen: no,
    draft: no,
    queued: no,
    turnFiles: () => [],
    turnDiff: no,
    launch: no,
    ensureScratch: no,
    createFromThread: no,
    search: () => Promise.resolve([]),
  };
  return host;
}

const summary = (id: string, status: ThreadSummary['status']): ThreadSummary => ({ id, title: id, status, updatedAt: 1, cwd: '/x' }) as unknown as ThreadSummary;

test('the registry: a conversation goes to the host its id names; an id of a host without an adapter goes nowhere', () => {
  const hosts = new AgentHostRegistry({ enabled: (hostId) => hostId === 't3', marksDir: path.join(process.cwd(), 'assets/hosts') });
  const t3 = fakeHost('t3', { owns: ['t3-one'] });
  hosts.add(t3);
  assert.throws(() => hosts.add(fakeHost('t3')), /registered already/);
  assert.equal(hosts.of('t3-one'), t3);
  assert.equal(hosts.of('t3-two'), t3, 'by the prefix: the host may list it later');
  assert.equal(hosts.of('orca-one'), null, 'Orca is known of, not linked');
  assert.equal(hosts.of(UUID), null, 'Mozel\'s own');
  assert.equal(hosts.isHosted('t3-two'), true);
  assert.equal(hosts.isHosted('orca-one'), false);
  assert.equal(hosts.owner('t3-one'), t3);
  assert.equal(hosts.owner('t3-two'), null);
  assert.deepEqual(hosts.all().map((host) => host.id), ['t3']);
  assert.equal(hosts.get('orca'), null);
});

test('the registry: the launcher is the first host that is on and connected; summaries, tasks and work are every host\'s', () => {
  const hosts = new AgentHostRegistry({ enabled: () => true, marksDir: path.join(process.cwd(), 'assets/hosts') });
  const t3 = fakeHost('t3', { kind: 'not-running', summaries: [summary('t3-a', 'idle')], roots: ['/r1'] });
  const orca = fakeHost('orca', { summaries: [summary('orca-b', 'working')], roots: ['/r2'] });
  hosts.add(t3);
  hosts.add(orca);
  assert.equal(hosts.launcher(), orca, 'T3 is on but away; Orca is connected');
  assert.deepEqual(
    hosts.summaries().map((one) => one.id),
    ['t3-a', 'orca-b'],
  );
  assert.equal(hosts.working(), true);
  assert.equal(hosts.projectOfRoot('/r2')?.host, orca);
  assert.equal(hosts.projectOfRoot('/r9'), null);
  const off = new AgentHostRegistry({ enabled: () => false, marksDir: path.join(process.cwd(), 'assets/hosts') });
  off.add(fakeHost('t3', { on: false }));
  assert.equal(off.launcher(), null);
  const away = new AgentHostRegistry({ enabled: () => true, marksDir: path.join(process.cwd(), 'assets/hosts') });
  const t3Away = fakeHost('t3', { kind: 'not-running' });
  away.add(t3Away);
  assert.equal(away.launcher(), t3Away, 'on but away: it says why not');
});

test('the registry: a card per host for Settings, with its mark read from assets/hosts', async () => {
  const hosts = new AgentHostRegistry({ enabled: (hostId) => hostId === 't3', marksDir: path.join(process.cwd(), 'assets/hosts') });
  hosts.add(fakeHost('t3'));
  hosts.add(fakeHost('orca', { on: false, kind: 'off' }));
  assert.equal(hosts.mark('t3'), null, 'not read yet');
  await hosts.readMarks();
  const cards = hosts.cards();
  assert.deepEqual(
    cards.map((card) => [card.hostId, card.name, card.enabled, card.kind, card.mark?.slice(0, 22)]),
    [
      ['t3', 'T3 Code', true, 'connected', 'data:image/png;base64,'],
      ['orca', 'Orca', false, 'off', 'data:image/png;base64,'],
    ],
  );
  assert.equal(cards[0]?.capabilities.pairing, 'link');
  assert.deepEqual(cards[0]?.scopesAsked, []);
  const none = new AgentHostRegistry({ enabled: () => true, marksDir: '/nowhere' });
  none.add(fakeHost('orca'));
  await none.readMarks();
  assert.equal(none.cards()[0]?.mark, null, 'a mark that cannot be read is null, the card stands');
});

test('a quick chat’s launch: no project, no folder, the host’s own root workspace, Supervised; the agent chosen kept', () => {
  assert.equal(QUICK_CHAT_ACCESS, 'supervised');
  // (The quick chat's tag and its hidden context after the words: tests/quick-chat.test.ts.)
  const { text, context, tags, ...plain } = quickChatLaunch({ text: 'Hello' });
  assert.deepEqual(plain, { access: 'supervised', workspace: { type: 'root' } });
  assert.ok(text.startsWith('Hello\n\n') && context !== undefined && tags?.length === 1);
  const chosen = quickChatLaunch({ text: 'Hello', instanceId: 'codex', model: 'gpt-5.5', effort: 'low' });
  assert.deepEqual([chosen.instanceId, chosen.model, chosen.effort, chosen.access, chosen.workspace], ['codex', 'gpt-5.5', 'low', 'supervised', { type: 'root' }]);
  for (const key of ['projectId', 'root', 'plan'] as const) assert.equal(key in chosen, false, key);
});

test('a start with no host to go to names every host Mozel links to, and no other', () => {
  for (const id of HOST_IDS) assert.ok(NO_HOST_WORDS.includes(HOST_INFO[id].name), `${HOST_INFO[id].name} in “${NO_HOST_WORDS}”`);
  assert.match(NO_HOST_WORDS, /Settings › Agents/);
  // Paseo is no longer a host.
  assert.deepEqual([...HOST_IDS], ['t3', 'orca']);
  assert.doesNotMatch(NO_HOST_WORDS, /Paseo/);
});
