// What stands in Mozel of the hosts (main/kept-list.ts, main/app/host-list.ts): only what the user took in, whatever the
// host's own list does; what is put away here stays there as it was. The stand-in host records every command it is
// given: these steps must give it none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentHostRegistry } from '../src/main/agent-hosts.ts';
import { createHostList, standingIn } from '../src/main/app/host-list.ts';
import { KeptList } from '../src/main/kept-list.ts';
import { AppState } from '../src/main/state.ts';
import type { AgentHost, AgentHostId, HostLine, HostProject } from '../src/shared/agent-hosts.ts';
import { offerFor, standing } from '../src/shared/host-offer.ts';
import { NO_BOTS, type OrcaBotsView } from '../src/shared/orca-bots.ts';

const folder = (): Promise<string> => mkdtemp(path.join(os.tmpdir(), 'mozel-kept-'));

const project = (id: string, root: string, title = id, more: Partial<HostProject> = {}): HostProject => ({ id, title, root, icon: null, favicon: null, pinned: false, archived: false, updatedAt: 5, defaultModel: null, ...more });
const line = (threadId: string, projectId: string, more: Partial<HostLine> = {}): HostLine =>
  ({ id: threadId.replace(/^(t3|orca)-/, ''), threadId, projectId, title: threadId, providerInstanceId: 'claudeAgent', model: null, runtimeMode: '', interactionMode: '', branch: null, worktreePath: null, status: 'idle', activity: null, pending: null, lastError: null, lastSaid: `${threadId} said`, workingSince: null, lastRunEnded: null, lastVisited: null, settled: null, archived: false, deleted: false, limitedUntil: null, planWaits: false, tags: [], pullRequest: null, createdAt: 0, updatedAt: 1, ...more });

/** A host whose list the test changes, as its own window would; whatever it is told to do is written down. */
function standIn(id: AgentHostId) {
  const at = { on: true, kind: 'connected' as string, projects: [] as HostProject[], lines: [] as HostLine[], bots: new Set<string>(), over: new Set<string>(), gone: new Set<string>() };
  const told: string[] = [];
  const known: Partial<AgentHost> = {
    id,
    name: id === 't3' ? 'T3 Code' : 'Orca',
    state: () => ({ kind: at.kind, origin: null, version: null, label: null, projects: 0, threads: 0, said: '', scopes: [] }) as ReturnType<AgentHost['state']>,
    whyNot: () => (at.on && at.kind === 'connected' ? null : `${id} is away`),
    projectList: () => at.projects.filter((one) => !one.archived),
    archivedProjects: () => at.projects.filter((one) => one.archived),
    projectOfRoot: (root) => at.projects.find((one) => one.root === root && !one.archived) ?? null,
    scratchProject: () => at.projects.find((one) => one.id === 'none') ?? null,
    isScratch: (threadId) => at.lines.find((one) => one.threadId === threadId)?.projectId === 'none',
    projectOfThread: (threadId) => at.projects.find((one) => one.id === at.lines.find((each) => each.threadId === threadId)?.projectId) ?? null,
    threads: () => at.lines.filter((one) => !one.archived && !one.deleted).map((one) => ({ ...one, project: at.projects.find((each) => each.id === one.projectId) ?? null, root: at.projects.find((each) => each.id === one.projectId)?.root ?? '' })),
    line: (threadId) => at.lines.find((one) => one.threadId === threadId) ?? null,
    has: (threadId) => Promise.resolve(!at.gone.has(threadId)),
    holdsElsewhere: (threadId) => at.bots.has(threadId),
    endedElsewhere: (threadId) => at.over.has(threadId),
  };
  const host = new Proxy({} as AgentHost, {
    get: (_target, key: string) => {
      if (key === 'on') return at.on;
      if (key in known) return known[key as keyof AgentHost];
      return (...args: unknown[]) => {
        told.push([key, ...args.filter((one) => typeof one === 'string')].join(' '));
        return Promise.resolve();
      };
    },
  });
  return { host, at, told };
}

async function world(given: { placed?: string[]; hidden?: string[]; bots?: OrcaBotsView; both?: boolean } = {}) {
  const dir = await folder();
  const state = AppState.createDefault();
  const kept = new KeptList(dir);
  await kept.load();
  const hosts = new AgentHostRegistry({ enabled: () => true, marksDir: '/nowhere', roots: (hostId) => kept.rootsOf(hostId) });
  const t3 = standIn('t3');
  const orca = standIn('orca');
  hosts.add(t3.host);
  if (given.both) hosts.add(orca.host);
  const toasts: Array<{ message: string; undo?: unknown }> = [];
  const list = createHostList({
    state,
    hosts,
    kept,
    send: (channel, payload) => void (channel === 'toast' ? toasts.push(payload as { message: string }) : undefined),
    before: () => ({ placed: new Set(given.placed ?? []), hidden: new Set(given.hidden ?? []) }),
    closeItem: (itemId) => void state.closeItem(itemId),
    botsNow: () => given.bots ?? null,
    changed: () => undefined,
  });
  const rows = (): string[] => state.listItems().flatMap((item) => (item.kind === 'agent' ? [item.threadId] : [])).sort();
  const folders = (): string[] => state.listSpaces().flatMap((space) => space.groups.flatMap((group) => (group.root ? [group.root] : []))).sort();
  return { dir, state, kept, hosts, t3, orca, list, toasts, rows, folders };
}

test('what a host’s own window makes does not come by itself: not a conversation, not a project', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas'), project('none', '/scratch')];
  w.t3.at.lines = [line('t3-a', 'p1'), line('t3-q', 'none')];
  w.list.sync();
  assert.deepEqual([w.rows(), w.folders(), w.kept.rootsOf('t3')], [[], [], []]);
  assert.deepEqual(w.hosts.cards()[0]!.roots, []);
});

test('a conversation taken in stands in its project’s folder, a quick chat among the tabs; both follow their host’s names, and moving there moves here', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas'), project('p2', '/work/lark', 'Lark'), project('none', '/scratch')];
  w.t3.at.lines = [line('t3-a', 'p1'), line('t3-b', 'p1'), line('t3-q', 'none')];
  await w.list.takeIn('t3-a', false);
  await w.list.takeIn('t3-q', false);
  assert.deepEqual([w.rows(), w.folders(), w.kept.rootsOf('t3')], [['t3-a', 't3-q'], ['/work/atlas'], ['/work/atlas']]);
  assert.equal(w.state.findAgentItem('t3-q')!.quick, true);
  assert.equal(w.state.folderOf(w.state.findAgentItem('t3-q')!.id), null);
  w.t3.at.lines = [line('t3-a', 'p1', { title: 'Named there' }), line('t3-b', 'p1'), line('t3-q', 'p2')];
  w.list.sync();
  assert.equal(w.state.findAgentItem('t3-a')!.title, 'Named there');
  assert.deepEqual([w.state.findAgentItem('t3-q')!.quick, w.folders()], [false, ['/work/atlas', '/work/lark']]);
  assert.deepEqual(w.t3.told, []);
});

test('a project’s folder follows its host’s name for it, over a restart too, until the user names it', async () => {
  const w = await world();
  const names = (): string[] => w.state.listSpaces().flatMap((space) => space.groups.map((group) => group.name));
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas')];
  w.t3.at.lines = [line('t3-a', 'p1')];
  await w.list.takeIn('t3-a', false);
  w.list.sync();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Lighthouse')];
  w.list.sync();
  assert.deepEqual(names(), ['Lighthouse']);
  await w.kept.flush();
  const again = new KeptList(w.dir);
  await again.load();
  assert.equal(again.projectTitle('t3', '/work/atlas'), 'Lighthouse');
  w.state.renameGroup(w.state.listSpaces()[0]!.groups[0]!.id, 'My own name');
  w.t3.at.projects = [project('p1', '/work/atlas', 'Lantern')];
  w.list.sync();
  assert.deepEqual(names(), ['My own name']);
});

test('put away here, it is in Mozel’s own archive and its host is told nothing; brought back, it stands where it stood', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas')];
  w.t3.at.lines = [line('t3-a', 'p1', { activity: 'running' })];
  await w.list.takeIn('t3-a', false);
  const folderOfIt = w.state.folderOf(w.state.findAgentItem('t3-a')!.id);
  assert.equal(w.list.putAway(w.state.findAgentItem('t3-a')!.id), true);
  assert.deepEqual([w.rows(), w.kept.archived().map((row) => [row.threadId, row.root, row.lastSaid])], [[], [['t3-a', '/work/atlas', 't3-a said']]]);
  assert.match(w.toasts[0]!.message, /is archived\. T3 Code keeps it$/);
  assert.deepEqual(w.toasts[0]!.undo, { threadId: 't3-a' });
  // The host goes on with it, and its list goes on naming it: it stays away here.
  w.list.sync();
  assert.deepEqual(w.rows(), []);
  await w.list.bringBack('t3-a');
  assert.deepEqual([w.rows(), w.kept.archived()], [['t3-a'], []]);
  assert.equal(w.state.folderOf(w.state.findAgentItem('t3-a')!.id), folderOfIt);
  assert.deepEqual(w.t3.told, []);
});

test('settled or archived at its host, a row stays; deleted there, it goes; away or turned off, nothing changes', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas')];
  w.t3.at.lines = [line('t3-a', 'p1'), line('t3-b', 'p1'), line('t3-c', 'p1')];
  for (const id of ['t3-a', 't3-b', 't3-c']) await w.list.takeIn(id, false);
  w.t3.at.lines = [line('t3-a', 'p1', { settled: 9 }), line('t3-b', 'p1', { archived: true }), line('t3-c', 'p1')];
  w.list.sync();
  assert.deepEqual(w.rows(), ['t3-a', 't3-b', 't3-c']);
  for (const away of [{ on: false }, { on: true, kind: 'not-running' }]) {
    Object.assign(w.t3.at, away, { lines: [] });
    w.list.sync();
    assert.deepEqual(w.rows(), ['t3-a', 't3-b', 't3-c']);
  }
  // Back, and its lists do not name two of them: the host is asked, and one of them is there no more.
  Object.assign(w.t3.at, { on: true, kind: 'connected', lines: [line('t3-a', 'p1')], gone: new Set(['t3-c']) });
  w.list.sync();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(w.rows(), ['t3-a', 't3-b']);
  w.t3.at.lines = [line('t3-a', 'p1', { deleted: true })];
  w.list.sync();
  assert.deepEqual([w.rows(), w.kept.archived()], [['t3-b'], []]);
});

test('a bot’s chat keeps its tab though its host lists it in no project, and loses it when the host ends the chat', async () => {
  const w = await world({ both: true });
  w.orca.at.bots = new Set(['orca-home', 'orca-side']);
  const spaceId = w.state.getActiveSpace().id;
  for (const threadId of ['orca-home', 'orca-side']) w.state.createAgentItem({ threadId, title: threadId, presetId: 'orca', cwd: '' }, { background: true, spaceId });
  w.list.sync();
  assert.deepEqual(w.rows(), ['orca-home', 'orca-side']);
  // A new Home Chat: the one before is over, and is kept at the host (nothing is asked of it, nothing told).
  w.orca.at.bots = new Set(['orca-side']);
  w.orca.at.over = new Set(['orca-home']);
  w.list.sync();
  assert.deepEqual([w.rows(), w.kept.archived(), w.orca.told], [['orca-side'], [], []]);
});

test('the sub-agents of what stands here come with their work and go with it, and never bring an archived project back', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas')];
  w.t3.at.lines = [line('t3-lead', 'p1'), line('t3-other', 'p1')];
  await w.list.takeIn('t3-lead', false);
  w.state.archiveProject('/work/atlas', 'Atlas', 1, 't3');
  const team = [line('t3-kid', 'p1', { subagentOf: 't3-lead' }), line('t3-kid2', 'p1', { subagentOf: 't3-kid' }), line('t3-stranger', 'p1', { subagentOf: 't3-other' })];
  w.t3.at.lines = [line('t3-lead', 'p1'), line('t3-other', 'p1'), ...team];
  w.list.sync();
  assert.deepEqual(w.rows(), ['t3-kid', 't3-kid2', 't3-lead']);
  assert.equal(w.state.isProjectArchived('/work/atlas', 't3'), true);
  w.t3.at.lines = [line('t3-lead', 'p1'), line('t3-other', 'p1'), { ...team[0]!, settled: 4 }, team[1]!, team[2]!];
  w.list.sync();
  assert.deepEqual(w.rows(), ['t3-kid2', 't3-lead']);
  w.list.putAway(w.state.findAgentItem('t3-lead')!.id);
  w.list.sync();
  assert.deepEqual(w.rows(), []);
});

test('the chooser: everything of the user’s with what stands here; a project brings what is open in it, and goes with its rows', async () => {
  const w = await world();
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas'), project('p2', '/work/lark', 'Lark'), project('p3', '/work/old', 'Old', { archived: true }), project('none', '/scratch')];
  w.t3.at.lines = [
    line('t3-a', 'p1', { updatedAt: 10 }),
    line('t3-b', 'p1', { updatedAt: 30 }),
    line('t3-done', 'p1', { updatedAt: 20, settled: 20 }),
    line('t3-kid', 'p1', { subagentOf: 't3-a' }),
    line('t3-page', 'none', { tags: ['mozel:page'] }),
    line('t3-ask', 'none', { tags: ['mozel:helper'] }),
    line('t3-q', 'none', { updatedAt: 40 }),
    line('t3-l', 'p2', { updatedAt: 5 }),
  ];
  const first = w.list.offer('t3');
  assert.deepEqual(first.projects.map((one) => [one.name, one.here, one.chats.map((chat) => chat.threadId)]), [['Atlas', false, ['t3-b', 't3-done', 't3-a']], ['Lark', false, ['t3-l']]]);
  assert.deepEqual(first.loose.map((chat) => chat.threadId), ['t3-q']);
  assert.deepEqual(w.list.newestElsewhere('t3', null, 2).map((chat) => chat.threadId), ['t3-q', 't3-b']);
  w.list.take({ hostId: 't3', on: true, root: '/work/atlas' });
  assert.deepEqual(w.rows(), ['t3-a', 't3-b']);
  let atlas = w.list.offer('t3').projects[0]!;
  assert.deepEqual([atlas.here, standing(atlas)], [true, 'all'], 'what is done with there does not count');
  w.list.take({ hostId: 't3', on: false, threadId: 't3-b' });
  atlas = w.list.offer('t3').projects[0]!;
  assert.equal(standing(atlas), 'some');
  assert.deepEqual(w.kept.archived(), [], 'taken out, not archived');
  w.list.take({ hostId: 't3', on: false, root: '/work/atlas' });
  assert.deepEqual([w.rows(), w.folders(), w.kept.rootsOf('t3')], [[], [], []]);
  // Found by its words, one that is done with too.
  assert.deepEqual(offerFor(w.list.offer('t3'), 'done').projects.map((one) => one.chats.map((chat) => chat.threadId)), [['t3-done']]);
  assert.throws(() => w.list.take({ hostId: 'orca', on: true, threadId: 't3-a' }), /not one of this host/);
  assert.deepEqual(w.t3.told, []);
  w.t3.at.kind = 'not-running';
  assert.deepEqual([w.list.offer('t3').why, w.list.offer('t3').projects], ['t3 is away', []]);
});

test('a folder taken in from two hosts stays while one of them has it here', async () => {
  const w = await world({ both: true });
  w.t3.at.projects = [project('p1', '/work/atlas', 'Atlas')];
  w.orca.at.projects = [project('o1', '/work/atlas', 'atlas')];
  w.t3.at.lines = [line('t3-a', 'p1')];
  w.orca.at.lines = [line('orca-b', 'o1')];
  w.list.take({ hostId: 't3', on: true, root: '/work/atlas' });
  w.list.take({ hostId: 'orca', on: true, root: '/work/atlas' });
  assert.deepEqual([w.rows(), w.folders()], [['orca-b', 't3-a'], ['/work/atlas']]);
  w.list.take({ hostId: 't3', on: false, root: '/work/atlas' });
  assert.deepEqual([w.rows(), w.folders(), w.kept.hostsOf('/work/atlas')], [['orca-b'], ['/work/atlas'], ['orca']]);
  assert.deepEqual([...w.t3.told, ...w.orca.told], []);
});

test('the first start of a list of its own: what an earlier build showed stands here; its host’s archived project in Mozel’s Archived; what was taken out of that stays out', async () => {
  const w = await world({ placed: ['p1', 'p2', 'p9'], hidden: ['t3|/work/hidden'] });
  for (const [root, name] of [['/work/atlas', 'Atlas'], ['/work/old', 'Old'], ['/work/lark', 'Lark']] as const) w.state.sharedProjectGroup(root, name);
  const row = w.state.createAgentItem({ threadId: 't3-l', title: 'l', presetId: 't3', cwd: '/work/lark' });
  w.state.addToGroup(row.id, w.state.sharedProjectGroup('/work/lark', 'Lark')!.group.id);
  w.t3.at.projects = [project('p1', '/work/atlas'), project('p5', '/work/lark'), project('p6', '/work/new'), project('p7', '/work/old', 'Old', { archived: true, updatedAt: 77 }), project('p8', '/work/hidden', 'Hidden', { archived: true })];
  w.t3.at.lines = [line('t3-l', 'p5'), line('t3-new', 'p6')];
  w.list.sync();
  assert.deepEqual(w.kept.rootsOf('t3').sort(), ['/work/atlas', '/work/lark', '/work/old']);
  assert.deepEqual(w.state.listArchivedProjects().map((one) => [one.root, one.hostId, one.archivedAt]), [['/work/old', 't3', 77]]);
  assert.deepEqual(w.rows(), ['t3-l']);
  // Once only: a project of the host's that gets a folder here by another way is not taken in by it.
  w.state.sharedProjectGroup('/work/new', 'New');
  w.list.sync();
  assert.equal(w.kept.hasProject('t3', '/work/new'), false);
});

test('Orca’s bots are offered with the rest, taken in and out by their ids', async () => {
  const bot = { id: 'b1', name: 'Nightly' } as OrcaBotsView['bots'][number];
  const group = { id: 'g1', name: 'Crew', botIds: ['b1'] } as unknown as OrcaBotsView['groups'][number];
  const w = await world({ both: true, bots: { ...NO_BOTS, on: true, enabled: true, bots: [bot], groups: [group] } });
  assert.deepEqual(w.list.offer('orca').bots, [{ id: 'g1', name: 'Crew', kind: 'group', here: false }, { id: 'b1', name: 'Nightly', kind: 'bot', here: false }]);
  w.list.take({ hostId: 'orca', on: true, bot: 'b1', kind: 'bot' });
  assert.deepEqual(w.list.offer('orca').bots.map((one) => one.here), [false, true]);
  assert.deepEqual(w.list.offer('t3').bots, []);
  assert.deepEqual(w.orca.told, []);
});

test('the list is kept in the profile and read again, only its own words; the oldest archived make room', async () => {
  const w = await world();
  w.kept.begin('t3');
  w.kept.addProject('t3', '/work/atlas');
  w.kept.addBot('bot:b1');
  w.kept.archive({ threadId: 't3-a', hostId: 't3', title: 'A', root: null, lastSaid: ' two\n words ', at: 3 });
  w.kept.sleep('t3-b', Date.now() + 60_000);
  assert.throws(() => w.kept.sleep('t3-c', Date.now() - 1), /after now/);
  await w.kept.flush();
  const again = new KeptList(w.dir);
  await again.load();
  assert.deepEqual([again.begun('t3'), again.begun('orca'), again.rootsOf('t3'), again.hasBot('bot:b1'), again.archived()], [true, false, ['/work/atlas'], true, [{ threadId: 't3-a', hostId: 't3', title: 'A', root: null, lastSaid: 'two words', at: 3 }]]);
  assert.ok((again.sleepsUntil('t3-b') ?? 0) > Date.now());
  assert.equal(again.sleepsUntil('t3-b', Date.now() + 120_000), null, 'awake once the time has come');
  // (Archived, it does not sleep.)
  again.archive({ threadId: 't3-b', hostId: 't3', title: 'B', root: '/work/atlas', lastSaid: '', at: 4 });
  assert.equal(again.sleepsUntil('t3-b'), null);
  await again.flush();
  const file = path.join(w.dir, 'agents-list.json');
  const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...raw, projects: [{ hostId: 'nobody', root: '/x' }, { hostId: 't3', root: 'relative' }, { hostId: 't3', root: '/good' }], bots: ['cat:1', 7], archived: [{ threadId: 5 }] }));
  const odd = new KeptList(w.dir);
  await odd.load();
  assert.deepEqual([odd.rootsOf('t3'), odd.archived(), odd.hasBot('bot:b1')], [['/good'], [], false]);
  for (let at = 0; at < 1_010; at += 1) odd.archive({ threadId: `t3-${at}`, hostId: 't3', title: '', root: null, lastSaid: '', at });
  assert.deepEqual([odd.archived().length, odd.archived().at(-1)!.threadId], [1_000, 't3-10']);
});

test('what stands beside a page or a board stands in Mozel, and is no row', async () => {
  const w = await world();
  const page = w.state.createWebItem('https://example.com/');
  w.state.updateItem(page.id, { pageChat: { threadId: 't3-page', open: true } } as never);
  w.t3.at.projects = [project('none', '/scratch')];
  w.t3.at.lines = [line('t3-page', 'none')];
  w.list.sync();
  assert.deepEqual([[...standingIn(w.state)], w.rows()], [['t3-page'], []]);
});
